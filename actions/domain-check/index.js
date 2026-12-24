'use strict'

const fs = require('node:fs')

const ENDPOINT = 'https://dralvia.tech/api/tenant/v1/scan'
const SIGN_UP = 'https://dralvia.tech/#/signup'
const REQUEST_TIMEOUT_MS = 120000
const RETRY_DELAY_MS = 10000
const MAX_RETRY_DELAY_MS = 60000
const VERDICTS = ['Safe', 'Caution', 'Avoid']
const BLOCKING_SEVERITIES = ['critical', 'high', 'medium', 'low']
// Names that never resolve on the public internet.
const RESERVED_SUFFIXES = new Set([
  'localhost', 'local', 'lan', 'internal', 'localdomain', 'home', 'corp', 'arpa',
  'alt', 'onion', 'invalid', 'example', 'test',
])

const wait = ms => new Promise(resolve => setTimeout(resolve, ms))

function requireThat(valid, message) {
  if (!valid) throw new Error(message)
}

function isPublicHostname(domain) {
  const labels = domain.split('.')
  const suffix = labels.at(-1)
  return domain.length <= 253 && labels.length > 1 &&
    labels.every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)) &&
    /^(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})$/.test(suffix) &&
    !RESERVED_SUFFIXES.has(suffix)
}

// One line of plain text, so a response can never add a workflow command or markup.
function plain(value) {
  return typeof value === 'string'
    ? value.replace(/[^\x20-\x7e]+/g, ' ').replace(/[<>|[\]]/g, '').trim().slice(0, 240)
    : ''
}

function httpFailure(status, body) {
  const detail = plain(body?.detail)
  if (status === 401) {
    return `Dralvia did not accept the API key (HTTP 401). Check the secret, or create a key with a free account at ${SIGN_UP}`
  }
  if (body?.required_scope) {
    return `The API key is missing the "${plain(body.required_scope)}" permission (HTTP ${status}).`
  }
  if (status === 429 && body?.error === 'rate_limited') return 'Too many requests in one minute (HTTP 429). Run the check again shortly.'
  if (status === 429 || status === 402) return `Plan limit reached (HTTP ${status}). ${detail}`.trim()
  if (status >= 500) return `Dralvia could not complete the request (HTTP ${status}). Status: https://status.dralvia.tech/`
  return `Dralvia refused the request (HTTP ${status}). ${detail}`.trim()
}

// Returns {result}, or {failure, retry, delay} when there is no verdict to use.
async function requestScan(domain, key, send) {
  let response
  try {
    response = await send(ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      headers: {
        Authorization: `Api-Key ${key}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
        'User-Agent': 'dralvia-domain-check-action',
        'X-Actor': 'github-domain-check',
      },
      body: JSON.stringify({ domain }),
    })
  } catch {
    return { failure: 'The request to Dralvia failed or timed out.', retry: true }
  }
  let body = null
  try {
    body = await response.json()
  } catch {
    // Handled below: an error status still has its own message.
  }
  if (response.status !== 200) {
    const paced = response.status === 429 && body?.error === 'rate_limited'
    const delay = paced ? Number(body.retry_after_seconds) * 1000 : undefined
    return {
      failure: httpFailure(response.status, body),
      retry: [502, 503, 504].includes(response.status) || (paced && delay <= MAX_RETRY_DELAY_MS),
      delay,
    }
  }
  return interpret(body)
}

function interpret(body) {
  const { risk_level: verdict, score, flags } = body || {}
  if (body?.score_unavailable || verdict === 'unknown') {
    const reason = plain(body.score_unavailable_reason) || 'a check did not finish'
    return { failure: `The scan did not finish (${reason}), so there is no verdict.`, retry: reason === 'timeout' }
  }
  if (!VERDICTS.includes(verdict) || !Number.isFinite(score) || score < 0 || score > 100 || !Array.isArray(flags)) {
    return { failure: 'The scan result was not in the expected format, so there is no verdict.' }
  }
  // Phishing sites often block scanners. Caution and Avoid rest on other evidence and
  // stand; only a Safe verdict is worthless when the page itself was never seen.
  if (verdict === 'Safe' && flags.includes('content:scanner_blocked')) {
    return { failure: 'The site blocked the scan, so a Safe result cannot be trusted.' }
  }
  return { result: body }
}

async function check(env, send = fetch, pause = wait) {
  const domain = (env.INPUT_DOMAIN || '').trim().toLowerCase()
  requireThat(isPublicHostname(domain),
    'Use one public hostname in ASCII, such as www.example.com, without a scheme, port, path or query. To scan a full URL use Dralvia/dralvia-sdk/actions/scan-url.')
  const mode = (env.INPUT_MODE || 'live').trim().toLowerCase()
  const policy = (env['INPUT_FAIL-ON'] || 'avoid').trim().toLowerCase()
  requireThat(['demo', 'live'].includes(mode), 'mode must be demo or live.')
  requireThat(['avoid', 'caution'].includes(policy), 'fail-on must be avoid or caution.')

  let result
  if (mode === 'demo') {
    requireThat(domain === 'example.com', 'Demo mode accepts example.com only. Set mode to live for a real check.')
    result = { risk_level: 'Caution', score: 42, flags: [] }
  } else {
    const key = (env['INPUT_API-KEY'] || '').trim()
    requireThat(key, `api-key is empty. Create a key with a free account at ${SIGN_UP} and pass it from a repository secret. Pull requests from forks do not receive secrets.`)
    requireThat(/^[\x21-\x7e]+$/.test(key), 'api-key contains characters an API key never has. Check the secret.')
    let attempt = await requestScan(domain, key, send)
    if (attempt.failure && attempt.retry) {
      await pause(attempt.delay || RETRY_DELAY_MS)
      attempt = await requestScan(domain, key, send)
    }
    requireThat(!attempt.failure, attempt.failure)
    result = attempt.result
  }

  const { risk_level: verdict, score } = result
  const findings = (Array.isArray(result.flag_details) ? result.flag_details : [])
    .filter(item => BLOCKING_SEVERITIES.includes(item?.severity))
    .sort((a, b) => BLOCKING_SEVERITIES.indexOf(a.severity) - BLOCKING_SEVERITIES.indexOf(b.severity))
    .slice(0, 5)
    .map(item => `${plain(item.flag)} (${item.severity})`)
  return {
    mode,
    domain,
    verdict,
    score,
    findings,
    cached: result.cached === true,
    fail: verdict === 'Avoid' || (policy === 'caution' && verdict === 'Caution'),
  }
}

function report({ mode, domain, verdict, score, findings, cached, fail }) {
  const line = mode === 'demo'
    ? `Dralvia DEMO (made-up result, nothing was scanned): ${verdict}, score ${score} of 100`
    : `Dralvia verdict for ${domain}: ${verdict}, score ${score} of 100`
  const lines = [line]
  if (cached) lines.push('This is a recent saved result, not a new scan.')
  if (findings.length && verdict !== 'Safe') lines.push(`Main findings: ${findings.join(', ')}`)
  console.log(lines.join('\n'))
  if (mode === 'demo') console.log('::warning::Demo mode. No domain was assessed.')
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n\n') + '\n')
  if (process.env.GITHUB_OUTPUT) {
    fs.appendFileSync(process.env.GITHUB_OUTPUT, `mode=${mode}\nverdict=${verdict}\nscore=${score}\ncached=${cached}\n`)
  }
  if (fail) {
    console.log(`::error::Dralvia verdict ${verdict} reached the fail-on setting.`)
    process.exitCode = 3
  }
}

async function main() {
  try {
    report(await check(process.env))
  } catch (error) {
    // Escaped so a message can never start another workflow command.
    const message = String(error.message).replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A')
    console.log(`::error::${message}`)
    process.exitCode = 1
  }
}

if (require.main === module) main()

module.exports = { check }
