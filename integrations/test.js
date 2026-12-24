'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const vm = require('node:vm')

const read = file => JSON.parse(fs.readFileSync(path.join(__dirname, file), 'utf8'))
const workflow = read('n8n/phishing-triage.json')
const collection = read('postman/Dralvia-Workspace.postman_collection.json')
const API = 'https://dralvia.tech/api/tenant/v1'

const node = name => workflow.nodes.find(item => item.name === name)
// JSON round trip: objects made inside the vm have another prototype.
const execute = (name, globals) => JSON.parse(JSON.stringify(
  vm.runInNewContext(`(function(){${node(name).parameters.jsCode}\n})()`, globals)))[0].json
const prepare = reported => execute('Prepare hostname', { $input: { first: () => ({ json: { reported } }) } }).domain
const note = response => execute('Write ticket note', {
  $input: { first: () => ({ json: response }) },
  $: () => ({ first: () => ({ json: { domain: 'example.com' } }) }),
})
const scan = (risk_level = 'Safe', extra = {}) => ({
  statusCode: 200, body: { risk_level, score: 18, flags: [], flag_details: [], ...extra },
})

test('n8n: started by hand, inactive, keeps no data and has no credentials', () => {
  assert.equal(workflow.active, false)
  assert.equal(workflow.nodes[0].type, 'n8n-nodes-base.manualTrigger')
  assert.equal(workflow.nodes.some(item => item.credentials || item.retryOnFail), false)
  assert.deepEqual(workflow.pinData, {})
  assert.equal(workflow.settings.saveManualExecutions, false)
  assert.equal(workflow.settings.saveDataSuccessExecution, 'none')
  assert.equal(workflow.settings.saveDataErrorExecution, 'none')
})
test('n8n: the notes follow the template library rules', () => {
  const words = item => item.parameters.content.split(/\s+/).length
  const [main, ...sections] = workflow.nodes.filter(item => item.type.endsWith('stickyNote'))
  assert.equal(main.parameters.color, undefined) // The default is yellow.
  assert.ok(words(main) >= 100 && words(main) <= 300, `${words(main)} words`)
  assert.match(main.parameters.content, /^### How it works\n[^]+\n### Setup\n[^]+\n### Customization\n/)
  assert.ok(workflow.nodes.every(item => item === main || item.position[0] > main.position[0] + main.parameters.width))
  assert.equal(sections.length, 2)
  for (const item of sections) {
    assert.equal(item.parameters.color, 7) // White.
    assert.ok(words(item) < 50, `${words(item)} words`)
  }
})
test('n8n: every step is connected, in order', () => {
  const steps = workflow.nodes.filter(item => !item.type.endsWith('stickyNote')).map(item => item.name)
  const path = [steps[0]]
  while (workflow.connections[path.at(-1)]) path.push(workflow.connections[path.at(-1)].main[0][0].node)
  assert.deepEqual(path, steps)
})
test('n8n: the request goes to the fixed endpoint and holds the hostname only', () => {
  const { url, method, genericAuthType, options, jsonBody } = node('Scan with Dralvia').parameters
  assert.equal(url, `${API}/scan`)
  assert.equal(method, 'POST')
  assert.equal(genericAuthType, 'httpHeaderAuth')
  assert.equal(options.redirect.redirect.followRedirects, false)
  assert.deepEqual(options.response.response, { fullResponse: true, neverError: true, responseFormat: 'json' })
  const sent = vm.runInNewContext(jsonBody.slice(3, -2).trim(), { $json: { domain: 'example.com', secret: 'x' } })
  assert.deepEqual(JSON.parse(sent), { domain: 'example.com' })
})
for (const [reported, hostname] of [
  ['example.com', 'example.com'], [' WWW.Example.com ', 'www.example.com'],
  ['https://example.com/reset?token=abc#x', 'example.com'], ['hxxps://login[.]example[.]com/a', 'login.example.com'],
  ['http://example.com:8080/', 'example.com'],
  // Tricks that make a link look like another site must resolve to the real one.
  ['https://bank.com@evil.com/login', 'evil.com'], ['https://evil.com\\@bank.com', 'evil.com'],
  ['https://evil.com/@bank.com', 'evil.com'], ['https://evil.com?u=@bank.com', 'evil.com'],
]) {
  test(`n8n: ${JSON.stringify(reported)} checks ${hostname}`, () => assert.equal(prepare(reported), hostname))
}
for (const reported of ['', '127.0.0.1', 'foo.internal', 'localhost', 'http://[::1]/', 'not a link']) {
  test(`n8n: refuses ${JSON.stringify(reported)}`, () => assert.throws(() => prepare(reported), /public hostname/))
}
for (const verdict of ['Safe', 'Caution', 'Avoid']) {
  test(`n8n: ${verdict} becomes a note without a live link`, () => {
    const result = note(scan(verdict))
    assert.equal(result.verdict, verdict)
    assert.equal(result.hostname, 'example[.]com')
    assert.ok(!result.note.includes('example.com'))
    assert.match(result.note, /Only the hostname was checked/)
  })
}
for (const flag of ['content:scanner_blocked', 'headers:fetch_failed']) {
  test(`n8n: Avoid stands when ${flag}`, () => assert.equal(note(scan('Avoid', { flags: [flag] })).verdict, 'Avoid'))
}
for (const [name, response] of [
  ['an unfinished scan', scan('unknown', { score: null, score_unavailable: true })],
  ['a Safe result from a site that blocked the scan', scan('Safe', { flags: ['content:scanner_blocked'] })],
  ['a missing score', scan('Safe', { score: null })],
  ['an empty answer', { statusCode: 200, body: {} }],
]) {
  test(`n8n: ${name} is never shown as clean`, () => {
    const result = note(response)
    assert.deepEqual([result.verdict, result.score], ['No verdict', null])
    assert.match(result.note, /not a clean result/)
  })
}
for (const [status, body, message] of [
  [401, {}, /did not accept the API key/], [403, { required_scope: 'scan' }, /missing the "scan"/],
  [429, { detail: 'Monthly scans used' }, /Monthly scans used/], [504, null, /HTTP 504/],
]) {
  test(`n8n: HTTP ${status} stops with a useful message`, () =>
    assert.throws(() => note({ statusCode: status, body }), message))
}

test('Postman: fixed endpoints, and the key comes from the Vault on each request', () => {
  assert.deepEqual(collection.item.map(({ request }) => [request.method, request.url]), [
    ['GET', `${API}/usage/summary`], ['POST', `${API}/scan`], ['POST', `${API}/swg/evaluate`],
  ])
  for (const { request, protocolProfileBehavior, response } of collection.item) {
    // Postman applies a secret's allowed domains to request level authorization.
    const auth = Object.fromEntries(request.auth.apikey.map(({ key, value }) => [key, value]))
    assert.deepEqual(auth, { key: 'Authorization', value: 'Api-Key {{vault:dralvia-api-key}}', in: 'header' })
    assert.equal(protocolProfileBehavior.followRedirects, false)
    assert.deepEqual(response, [])
  }
})
test('Postman: scripts compile and bodies are JSON', () => {
  for (const { event, request } of collection.item) {
    new vm.Script(event[0].script.exec.join('\n'))
    if (request.body) JSON.parse(request.body.raw)
  }
})
