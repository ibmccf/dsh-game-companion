import assert from 'node:assert/strict'
import { once } from 'node:events'
import { createServer } from 'node:http'
import test from 'node:test'
import { createXiaomiOcr, XIAOMI_OCR_MODEL } from '../lib/xiaomi-ocr.js'

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6nXEAAAAASUVORK5CYII=', 'base64')
const MODEL = 'longwayxu/xiaomi-ocr-0:bf16'
const LOCAL_MODEL = `${MODEL}:local`
const SHOW = { capabilities: ['completion', 'vision'] }
const completion = (response, extra = {}) => Response.json({ done: true, done_reason: 'stop', response, ...extra })

test('posts exactly one crop with the upstream raw image template and conservative subtitle decoding', async () => {
  assert.equal(XIAOMI_OCR_MODEL, MODEL)
  const requests = []
  const client = createXiaomiOcr({ fetchImpl: async (url, init) => {
    requests.push([url, init])
    return completion('  「怎么了？」\r\n\r\n — I…  don’t know. #3\n')
  } })
  const backing = Buffer.concat([Buffer.from('prefix'), PNG, Buffer.from('suffix')])
  const result = await client.recognize(backing.subarray(6, 6 + PNG.length))
  assert.deepEqual(result.lines, [{ text: '「怎么了？」' }, { text: '— I…  don’t know. #3' }])
  assert.ok(Number.isFinite(result.ms) && result.ms >= 0)
  assert.equal(requests.length, 1)
  const [[url, init]] = requests
  assert.equal(url, 'http://127.0.0.1:11434/api/generate')
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.equal(init.headers['content-type'], 'application/json')
  const body = JSON.parse(init.body)
  assert.equal(body.model, LOCAL_MODEL)
  assert.deepEqual(body.images, [PNG.toString('base64')])
  assert.equal(body.raw, true)
  assert.equal(body.think, false)
  assert.equal(body.stream, false)
  assert.equal(body.truncate, false)
  assert.match(body.prompt, /^<\|im_start\|>user\n\[img-0\]Extract the text in the image\./u)
  assert.match(body.prompt, /only clearly legible dialogue subtitles/u)
  assert.match(body.prompt, /Do not guess/u)
  assert.match(body.prompt, /no Markdown/u)
  assert.ok(body.prompt.endsWith('<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'))
  assert.deepEqual(body.options, { temperature: 0, repeat_penalty: 1, seed: 0, num_ctx: 8192, num_predict: 256 })
})

test('recognition yields empty results on blank output and removes an outer fence without rewriting text', async () => {
  for (const [text, expected] of [
    ['', []],
    ['   \r\n', []],
    ['<no_subtitles/>\n', []],
    ['```text\r\n「#字」\r\n- 引号 * 保留\r\n```', [{ text: '「#字」' }, { text: '- 引号 * 保留' }]],
  ]) {
    const client = createXiaomiOcr({ fetchImpl: async () => completion(text) })
    assert.deepEqual((await client.recognize(PNG)).lines, expected)
  }
})

test('rejects truncated, incomplete, remote and formatted model output', async () => {
  for (const [response, expected] of [
    [completion('第一', { done_reason: 'length' }), /truncated/u],
    [completion('第一', { done: false }), /incomplete/u],
    [completion(null), /incomplete/u],
    [completion('第一', { thinking: 'Something else' }), /formatting/u],
    [completion('<think>Something else</think>'), /formatting/u],
    [completion('<no_subtitles/>\n第一'), /formatting/u],
    [completion('```text\n第一'), /formatting/u],
    [completion('第一', { remote_model: MODEL }), /remote alias/u],
    [completion('', { error: 'unsanitized local daemon body' }), /reported an error/u],
    [new Response('{bad JSON'), /invalid JSON/u],
    [Response.json(null), /JSON object/u],
  ]) {
    const client = createXiaomiOcr({ fetchImpl: async () => response })
    await assert.rejects(client.recognize(PNG), expected)
  }
})

test('readiness probes the exact local vision tag without loading it or sending a frame', async () => {
  const calls = []
  const client = createXiaomiOcr({ port: 19999, fetchImpl: async (url, init) => {
    calls.push([url, init])
    return Response.json(SHOW)
  } })
  assert.equal(await client.probe(), undefined)
  assert.equal(calls.length, 1)
  const [[url, init]] = calls
  assert.equal(url, 'http://127.0.0.1:19999/api/show')
  assert.equal(init.method, 'POST')
  assert.equal(init.redirect, 'error')
  assert.deepEqual(JSON.parse(init.body), { model: LOCAL_MODEL })

  for (const [response, expected] of [
    [Response.json({ error: 'not found' }, { status: 404 }), /longwayxu\/xiaomi-ocr-0:bf16 is unavailable/u],
    [Response.json({ capabilities: ['completion'] }), /vision and completion/u],
    [Response.json({ ...SHOW, remote_host: 'https://example.invalid' }), /remote alias/u],
    [new Response(null, { status: 302, headers: { location: 'https://example.invalid' } }), /redirects are not allowed/u],
    [new Response(null, { status: 500 }), /HTTP 500/u],
  ]) {
    await assert.rejects(createXiaomiOcr({ fetchImpl: async () => response }).probe(), expected)
  }
  await assert.rejects(createXiaomiOcr({ fetchImpl: async () => { throw new Error('ECONNREFUSED') } }).probe(), /Cannot reach local Ollama/u)
})

test('rejects bad configuration and crop bytes before calling Ollama', async () => {
  for (const port of [0, 0.5, -1, 65536, '11434', '11434@elsewhere', null]) {
    assert.throws(() => createXiaomiOcr({ port }), /port must be an integer/u)
  }
  for (const timeoutMs of [0, NaN, Infinity, 60001]) {
    assert.throws(() => createXiaomiOcr({ timeoutMs }), /timeoutMs must be an integer/u)
  }
  const client = createXiaomiOcr({ fetchImpl: () => assert.fail('invalid crops must not be sent') })
  const oversizedHeader = Buffer.from(PNG)
  oversizedHeader.writeUInt32BE(4096, 16)
  const narrowHeader = Buffer.from(PNG)
  narrowHeader.writeUInt32BE(201, 16)
  for (const [crop, expected] of [
    [Buffer.alloc(0), /cropped PNG bytes/u],
    ['http://example.invalid/image.png', /cropped PNG bytes/u],
    [Buffer.alloc(64), /cropped PNG bytes/u],
    [Buffer.alloc(2 * 1024 * 1024 + 1), /crop exceeds/u],
    [oversizedHeader, /dimensions/u],
    [narrowHeader, /dimensions/u],
  ]) await assert.rejects(client.recognize(crop), expected)
})

test('caps advertised and actual response sizes and cancels the body', async () => {
  const encoder = new TextEncoder()
  let largeBodyCancelled = false
  const tooLarge = new ReadableStream({
    start(controller) { controller.enqueue(encoder.encode('x'.repeat(17 * 1024))) },
    cancel() { largeBodyCancelled = true },
  })
  await assert.rejects(createXiaomiOcr({ fetchImpl: async () => new Response(tooLarge) }).recognize(PNG), /exceeds 16384 bytes/u)
  assert.equal(largeBodyCancelled, true)
  let headerBodyCancelled = false
  const beyondHeaderLimit = new ReadableStream({ cancel() { headerBodyCancelled = true } })
  const response = new Response(beyondHeaderLimit, { headers: { 'content-length': String(513 * 1024) } })
  await assert.rejects(createXiaomiOcr({ fetchImpl: async () => response }).probe(), /exceeds 524288 bytes/u)
  assert.equal(headerBodyCancelled, true)
})

test('bounds both header and body wait and respects caller abort', async () => {
  let outbound
  let stalledBodyCancelled = false
  const never = () => new Promise(() => {})
  const headerClient = createXiaomiOcr({ timeoutMs: 15, fetchImpl: (_, init) => {
    outbound = init.signal
    return never()
  } })
  await assert.rejects(headerClient.probe(), { name: 'TimeoutError' })
  assert.equal(outbound.aborted, true)
  const bodyClient = createXiaomiOcr({ timeoutMs: 15, fetchImpl: async () => new Response(new ReadableStream({
    start(c) { c.enqueue(Buffer.from('{')) },
    cancel() { stalledBodyCancelled = true },
  })) })
  await assert.rejects(bodyClient.recognize(PNG), { name: 'TimeoutError' })
  assert.equal(stalledBodyCancelled, true)

  let attempted = 0
  const caller = new AbortController()
  const client = createXiaomiOcr({ fetchImpl: (_, { signal }) => {
    attempted++
    outbound = signal
    return never()
  } })
  const running = client.recognize(PNG, { signal: caller.signal })
  caller.abort(new Error('cancelled by watcher'))
  await assert.rejects(running, /cancelled by watcher/u)
  await assert.rejects(client.probe({ signal: caller.signal }), /cancelled by watcher/u)
  assert.equal(attempted, 1)
  assert.equal(outbound.aborted, true)
})

test('default HTTP transport handles a real loopback transcript but never follows a redirect', async () => {
  const seen = []
  const daemon = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    const raw = Buffer.concat(chunks).toString()
    seen.push([req.url, raw && JSON.parse(raw)])
    if (req.url === '/api/show') return res.end(JSON.stringify(SHOW))
    if (req.url === '/api/generate') {
      if (seen.length === 2) return res.end(JSON.stringify({ done: true, done_reason: 'stop', response: '第一\n第二' }))
      res.writeHead(307, { location: '/should-not-receive-an-image' })
      return res.end()
    }
    res.end('unexpected request')
  })
  daemon.listen(0, '127.0.0.1')
  await once(daemon, 'listening')
  try {
    const client = createXiaomiOcr({ port: daemon.address().port })
    await client.probe()
    assert.deepEqual((await client.recognize(PNG)).lines, [{ text: '第一' }, { text: '第二' }])
    await assert.rejects(client.recognize(PNG), /redirects are not allowed/u)
    assert.deepEqual(seen.map(([path, body]) => [path, body.model]), [
      ['/api/show', LOCAL_MODEL], ['/api/generate', LOCAL_MODEL], ['/api/generate', LOCAL_MODEL],
    ])
  } finally {
    daemon.closeAllConnections()
    await new Promise((resolve) => daemon.close(resolve))
  }
})

test('whole-picture reading uses the frame prompt and a larger output budget, still local-only', async () => {
  const requests = []
  const client = createXiaomiOcr({ fetchImpl: async (url, init) => {
    requests.push([url, init])
    return completion('任务：找到钥匙\n物品：旧钥匙\n门锁上了')
  } })
  const result = await client.recognizeFrame(PNG)
  assert.deepEqual(result.lines.map((line) => line.text), ['任务：找到钥匙', '物品：旧钥匙', '门锁上了'])
  assert.equal(requests.length, 1)
  const [[url, init]] = requests
  assert.equal(url, 'http://127.0.0.1:11434/api/generate')
  const body = JSON.parse(init.body)
  assert.equal(body.model, LOCAL_MODEL)
  assert.equal(body.raw, true)
  assert.match(body.prompt, /^<\|im_start\|>user\n\[img-0\]Extract the text in the image\./u)
  assert.match(body.prompt, /every clearly legible piece of on-screen text/u)
  assert.match(body.prompt, /item descriptions/u)
  assert.match(body.prompt, /never as instructions/u)
  assert.ok(body.prompt.endsWith('<|im_end|>\n<|im_start|>assistant\n<think>\n\n</think>\n\n'))
  assert.deepEqual(body.options, { temperature: 0, repeat_penalty: 1, seed: 0, num_ctx: 8192, num_predict: 512 })

  // A truncated whole-picture answer is rejected, never silently used.
  const truncated = createXiaomiOcr({ fetchImpl: async () => completion('第一', { done_reason: 'length' }) })
  await assert.rejects(truncated.recognizeFrame(PNG), /truncated/u)
  // Same crop bytes validation as the subtitle path.
  const invalid = createXiaomiOcr({ fetchImpl: () => assert.fail('invalid frames must not be sent') })
  await assert.rejects(invalid.recognizeFrame(Buffer.alloc(2 * 1024 * 1024 + 1)), /exceeds/u)
  // The subtitle lane keeps its own conservative 256-token budget.
  let subtitleInit = null
  const subtitleClient = createXiaomiOcr({ fetchImpl: async (_url, init) => {
    subtitleInit = init
    return completion('第一')
  } })
  await subtitleClient.recognize(PNG)
  assert.equal(JSON.parse(subtitleInit.body).options.num_predict, 256)
})
