'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { check } = require('./index')

const env = { INPUT_DOMAIN: 'Example.com', INPUT_MODE: 'live', 'INPUT_API-KEY': 'fixture' }
const body = (risk_level = 'Safe', extra = {}) => ({ risk_level, score: 12, flags: [], flag_details: [], ...extra })
const reply = (payload, status = 200) => async () => ({ status, json: async () => payload })
const noPause = async () => {}
const run = (send, extra = {}) => check({ ...env, ...extra }, send, noPause)

// Answers each call with the next reply and records how often it was called.
function sequence(...replies) {
  const send = async (...args) => {
    const next = replies[Math.min(send.calls++, replies.length - 1)]
    return next(...args)
  }
  send.calls = 0
  return send
}

test('demo is offline and labelled', async () => {
  const send = sequence(reply(body()))
  const result = await check({ INPUT_DOMAIN: 'example.com', INPUT_MODE: 'demo' }, send)
  assert.equal(send.calls, 0)
  assert.deepEqual([result.mode, result.verdict, result.score, result.fail], ['demo', 'Caution', 42, false])
})
test('demo refuses a real hostname', () =>
  assert.rejects(run(reply(body()), { INPUT_MODE: 'demo', INPUT_DOMAIN: 'dralvia.tech' }), /Demo/))

test('sends the hostname only, to the versioned endpoint, without following redirects', () =>
  run(async (url, options) => {
    assert.equal(url, 'https://dralvia.tech/api/tenant/v1/scan')
    assert.equal(options.method, 'POST')
    assert.equal(options.redirect, 'error')
    assert.equal(options.headers.Authorization, 'Api-Key fixture')
    assert.deepEqual(JSON.parse(options.body), { domain: 'example.com' })
    return reply(body())()
  }))

for (const [verdict, policy, fail] of [
  ['Safe', 'caution', false], ['Caution', 'avoid', false], ['Caution', 'caution', true],
  ['Avoid', 'avoid', true], ['Avoid', 'caution', true],
]) {
  test(`${verdict} with fail-on ${policy}`, async () =>
    assert.equal((await run(reply(body(verdict)), { 'INPUT_FAIL-ON': policy })).fail, fail))
}
test('empty optional inputs use the defaults', async () =>
  assert.equal((await run(reply(body('Avoid')), { INPUT_MODE: '', 'INPUT_FAIL-ON': '' })).fail, true))

for (const domain of ['', 'localhost', 'lan.home', 'a.internal', '127.0.0.1', 'x.com/path', 'x.com?key=1',
  'https://x.com', 'acct@x.com', 'a..net', 'x.com:443', 'x.com\n::add-mask::a']) {
  test(`rejects ${JSON.stringify(domain)}`, () => assert.rejects(run(reply(body()), { INPUT_DOMAIN: domain }), /ASCII/))
}
test('accepts an internationalized top-level domain', async () =>
  assert.equal((await run(reply(body()), { INPUT_DOMAIN: 'xn--e1afmkfd.xn--p1ai' })).verdict, 'Safe'))

// Phishing sites block scanners. The API still returns Avoid on its other evidence.
for (const flag of ['content:scanner_blocked', 'headers:fetch_failed']) {
  for (const verdict of ['Avoid', 'Caution']) {
    test(`${verdict} stands when ${flag}`, async () =>
      assert.equal((await run(reply(body(verdict, { flags: [flag] })))).verdict, verdict))
  }
}
test('Safe is refused when the site blocked the scan', () =>
  assert.rejects(run(reply(body('Safe', { flags: ['content:scanner_blocked'] }))), /blocked/))
test('Safe stands when only the header check failed, as the API decided', async () =>
  assert.equal((await run(reply(body('Safe', { flags: ['headers:fetch_failed'] })))).verdict, 'Safe'))

const unfinished = reason => reply(body('unknown', { score: null, score_unavailable: true, score_unavailable_reason: reason }))
test('an unfinished scan says why', () => assert.rejects(run(unfinished('dns_failed')), /did not finish \(dns_failed\)/))
test('a scan that ran out of time is tried once more', async () => {
  const send = sequence(unfinished('timeout'), reply(body('Avoid')))
  assert.equal((await run(send)).verdict, 'Avoid')
  assert.equal(send.calls, 2)
})
test('retries stop after one', async () => {
  const send = sequence(unfinished('timeout'))
  await assert.rejects(run(send), /did not finish/)
  assert.equal(send.calls, 2)
})
for (const status of [502, 503, 504]) {
  test(`HTTP ${status} is tried once more`, async () =>
    assert.equal((await run(sequence(reply({}, status), reply(body())))).verdict, 'Safe'))
}
test('a rate limit waits for the time the API gives', async () => {
  const waits = []
  await check(env, sequence(reply({ error: 'rate_limited', retry_after_seconds: 37 }, 429), reply(body())), async ms => waits.push(ms))
  assert.deepEqual(waits, [37000])
})

for (const [status, payload, message] of [
  [401, { error: 'not_found' }, /did not accept the API key/],
  [403, { reason: 'api_key_scope_missing', required_scope: 'scan' }, /missing the "scan" permission/],
  [429, { error: 'usage_limit', detail: 'Monthly scans used' }, /Plan limit reached.*Monthly scans used/],
  [402, { error: 'force_scan_not_allowed' }, /Plan limit/],
  [400, { error: 'Invalid domain name' }, /refused/],
  [301, null, /refused/],
  [202, {}, /refused/],
  [500, null, /could not complete/],
]) {
  test(`HTTP ${status} gives a useful message and is not repeated`, async () => {
    const send = sequence(reply(payload, status))
    await assert.rejects(run(send), message)
    assert.equal(send.calls, 1)
  })
}

for (const [name, payload] of [
  ['no body', null], ['unexpected verdict', body('Fine')], ['missing score', body('Safe', { score: null })],
  ['score over 100', body('Safe', { score: 101 })], ['missing flags', body('Safe', { flags: null })],
]) {
  test(`refuses a result with ${name}`, () => assert.rejects(run(reply(payload)), /expected format/))
}
test('transport errors are not printed', () =>
  assert.rejects(run(async () => { throw new Error('fixture') }), error => !error.message.includes('fixture')))
test('a missing key points to the free account', () => assert.rejects(run(reply(body()), { 'INPUT_API-KEY': '' }), /signup/))
test('a key with a line break inside is refused', () =>
  assert.rejects(run(reply(body()), { 'INPUT_API-KEY': 'a\nb' }), /characters/))
test('findings are listed by severity, and cannot carry markup or commands', async () => {
  const result = await run(reply(body('Avoid', {
    cached: true,
    flag_details: [
      { flag: 'headers:hsts_missing', severity: 'info' },
      { flag: 'content:login_form', severity: 'medium' },
      { flag: 'brand:typo\n::error::<b>', severity: 'high' },
    ],
  })))
  assert.deepEqual(result.findings, ['brand:typo ::error::b (high)', 'content:login_form (medium)'])
  assert.equal(result.cached, true)
})
