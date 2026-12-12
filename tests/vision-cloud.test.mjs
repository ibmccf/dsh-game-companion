/**
 * Cloud vision client gates: consent/crop/config refusals send zero bytes,
 * failures are classified once and never retried, only the strip is sent.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import { cloudEndpoint, createVisionCloud, extractJsonObject } from '../lib/vision-cloud.js'

function fakeResponse(status, json) {
  const body = JSON.stringify(json)
  return {
    ok: status >= 200 && status < 300,
    status,
    arrayBuffer: async () => new TextEncoder().encode(body).buffer,
  }
}

function harness({ reply, settings = {}, env = { TEST_VLM_KEY: 'sk-test' } } = {}) {
  const calls = []
  const logs = []
  const client = createVisionCloud({
    env,
    logger: (record) => logs.push(record),
    fetchImpl: async (url, init) => {
      calls.push({ url, init })
      return typeof reply === 'function' ? reply(url, init) : reply
    },
  })
  const base = {
    url: 'https://api.example.com/v1',
    model: 'vision-model-1',
    keyEnv: 'TEST_VLM_KEY',
    timeoutMs: 5000,
    consent: true,
    allowUncropped: false,
    ...settings,
  }
  return { client, calls, logs, base }
}

function describe(client, base, extra = {}) {
  return client.describeStrip({
    imageBase64: 'AAAA',
    bytes: 3,
    prompt: 'describe',
    capture: { captureMode: 'window', hasCaptureRect: false },
    settings: base,
    ...extra,
  })
}

test('endpoint accepts https bases and appends the fixed path; rejects http and decorated URLs', () => {
  assert.equal(cloudEndpoint('https://api.example.com/v1'), 'https://api.example.com/v1/chat/completions')
  assert.equal(cloudEndpoint('https://api.example.com/v1/chat/completions'), 'https://api.example.com/v1/chat/completions')
  assert.equal(cloudEndpoint('http://api.example.com/v1'), null)
  assert.equal(cloudEndpoint('https://user:pass@api.example.com/v1'), null)
  assert.equal(cloudEndpoint('https://api.example.com/v1?x=1'), null)
  assert.equal(cloudEndpoint(''), null)
})

test('without consent nothing is sent', async () => {
  const { client, calls, base } = harness({ settings: { consent: false } })
  const result = await describe(client, base)
  assert.equal(result.status, 'refused:consent')
  assert.equal(calls.length, 0)
})

test('screen mode without a crop is refused unless explicitly allowed', async () => {
  const refused = harness()
  const r1 = await describe(refused.client, refused.base, { capture: { captureMode: 'screen', hasCaptureRect: false } })
  assert.equal(r1.status, 'refused:no-crop')
  assert.equal(refused.calls.length, 0)
  const allowed = harness({ settings: { allowUncropped: true }, reply: fakeResponse(200, { choices: [{ message: { content: '{"person":false}' } }] }) })
  const r2 = await describe(allowed.client, allowed.base, { capture: { captureMode: 'screen', hasCaptureRect: false } })
  assert.equal(r2.ok, true, 'explicitly allowed uncropped screen strips reach the network stage')
  assert.equal(allowed.calls.length, 1)
})

test('missing key env sends nothing and reports cloud-config', async () => {
  const { client, calls, base } = harness({ env: {} })
  const result = await describe(client, base)
  assert.equal(result.status, 'unavailable:cloud-config')
  assert.equal(calls.length, 0)
})

test('401 is cloud-auth, sent exactly once; 429 is skipped:network, also once', async () => {
  const auth = harness({ reply: fakeResponse(401, { error: 'bad key' }) })
  assert.equal((await describe(auth.client, auth.base)).status, 'unavailable:cloud-auth')
  assert.equal(auth.calls.length, 1)
  const limited = harness({ reply: fakeResponse(429, { error: 'slow down' }) })
  assert.equal((await describe(limited.client, limited.base)).status, 'skipped:network')
  assert.equal(limited.calls.length, 1)
})

test('ok reply returns content and usage; request carries only the strip data URL', async () => {
  const { client, calls, logs, base } = harness({
    reply: fakeResponse(200, {
      choices: [{ message: { content: JSON.stringify({ person: true, who: '女孩', verb: '走路' }) } }],
      usage: { total_tokens: 42 },
    }),
  })
  const result = await describe(client, base)
  assert.equal(result.ok, true)
  assert.match(result.content, /女孩/)
  assert.equal(result.usage.total_tokens, 42)
  assert.equal(calls[0].url, 'https://api.example.com/v1/chat/completions')
  const body = JSON.parse(calls[0].init.body)
  const imagePart = body.messages[0].content.find((part) => part.type === 'image_url')
  assert.equal(imagePart.image_url.url, 'data:image/png;base64,AAAA')
  assert.equal(JSON.stringify(logs).includes('AAAA'), false, 'logs record bytes/status only, never the image')
})

test('oversized strip is refused before sending', async () => {
  const { client, calls, base } = harness({ reply: fakeResponse(200, {}) })
  const result = await describe(client, base, { bytes: 3 * 1024 * 1024 })
  assert.equal(result.status, 'skipped:too-large')
  assert.equal(calls.length, 0)
})

test('extractJsonObject repairs fenced/prose-wrapped replies once', () => {
  assert.deepEqual(extractJsonObject('```json\n{"a":1}\n```'), { a: 1 })
  assert.deepEqual(extractJsonObject('here: {"person":false} done'), { person: false })
  assert.equal(extractJsonObject('no json here'), null)
})
