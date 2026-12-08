/**
 * The small VLM switch: defaults, refusal order, request shape, reply parser.
 *
 * The refusal reasons are the point of this file. Every no the gate returns is a
 * line the degradation log can show instead of "nothing happened", so a later
 * change has to keep the reason, the budget boundary and the 8 s frame window
 * exactly where the spec put them.
 */

import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import {
  BUDGET_WINDOW_MS,
  MAX_FRAME_AGE_MS,
  VISION_DEFAULTS,
  VISION_TRIGGERS,
  buildCaptionRequest,
  fallbackLine,
  normalizeVisionConfig,
  parseCaptionResponse,
  probeOllamaModel,
  requestOllamaCaption,
  shouldCaption,
  warmOllamaModel,
} from '../lib/vision-client.js'

const DEFAULT_CONFIG = { enabled: false, model: '', maxPer10Min: 6, timeoutMs: 4000, port: 8768, warnings: [] }
const enabledConfig = (overrides = {}) => normalizeVisionConfig({ enabled: true, model: 'qwen2.5-vl-3b', ...overrides })

test('an empty config is a switch that is off, with every documented default', () => {
  for (const input of [undefined, null, {}, { enabled: 'no' }, []]) {
    assert.deepEqual(normalizeVisionConfig(input), DEFAULT_CONFIG, String(input))
  }
  assert.deepEqual(VISION_DEFAULTS, { enabled: false, model: '', maxPer10Min: 6, timeoutMs: 4000, port: 8768 })
  assert.equal(BUDGET_WINDOW_MS, 10 * 60 * 1000)
  assert.equal(MAX_FRAME_AGE_MS, 8000)
})

test('an enabled switch without a model stays off and says missing-model', () => {
  for (const input of [{ enabled: true }, { enabled: true, model: '' }, { enabled: 'true', model: '   ' }, { enabled: true, model: 42 }]) {
    const config = normalizeVisionConfig(input)
    assert.equal(config.enabled, false, JSON.stringify(input))
    assert.deepEqual(config.warnings, ['missing-model'], JSON.stringify(input))
  }
  const ready = enabledConfig()
  assert.equal(ready.enabled, true)
  assert.equal(ready.model, 'qwen2.5-vl-3b')
  assert.deepEqual(ready.warnings, [])
})

test('usable settings survive, and a mistyped one falls back with a warning naming it', () => {
  assert.deepEqual(enabledConfig({ maxPer10Min: '3', timeoutMs: 2500, port: 9000 }), {
    ...DEFAULT_CONFIG,
    enabled: true,
    model: 'qwen2.5-vl-3b',
    maxPer10Min: 3,
    timeoutMs: 2500,
    port: 9000,
  })
  // 0 是“先别花预算”的有效设置，不是错误。
  assert.equal(enabledConfig({ maxPer10Min: 0 }).maxPer10Min, 0)
  assert.deepEqual(enabledConfig({ maxPer10Min: 0 }).warnings, [])
  assert.equal(enabledConfig({ maxPer10Min: 3.7 }).maxPer10Min, 3)

  const broken = normalizeVisionConfig({ enabled: true, model: 'm', maxPer10Min: -2, timeoutMs: 'soon', port: 70000 })
  assert.deepEqual(broken, {
    enabled: true,
    model: 'm',
    maxPer10Min: 6,
    timeoutMs: 4000,
    port: 8768,
    warnings: ['bad-max-per-10-min', 'bad-timeout', 'bad-port'],
  })
})

test('only the three shipped triggers may spend a caption', () => {
  const config = enabledConfig()
  for (const trigger of VISION_TRIGGERS) {
    assert.deepEqual(shouldCaption({ config, trigger }), { use: true, reason: trigger })
  }
  for (const trigger of ['scene-cut', 'subtitle', 'CLUE-SCAN', '', undefined]) {
    assert.deepEqual(shouldCaption({ config, trigger }), { use: false, reason: 'trigger-not-allowed' }, String(trigger))
  }
})

test('the switch is checked before the budget or the frame age', () => {
  assert.deepEqual(
    shouldCaption({ config: normalizeVisionConfig({}), trigger: 'player-ask', callsInWindow: 99, frameAgeMs: 60000 }),
    { use: false, reason: 'off' },
  )
  assert.deepEqual(shouldCaption(), { use: false, reason: 'off' })
})

test('the ten-minute budget stops the sixth call, not the fifth', () => {
  const config = enabledConfig()
  assert.deepEqual(shouldCaption({ config, trigger: 'clue-scan', callsInWindow: 5 }), { use: true, reason: 'clue-scan' })
  assert.deepEqual(shouldCaption({ config, trigger: 'clue-scan', callsInWindow: 6 }), { use: false, reason: 'budget' })
  assert.deepEqual(shouldCaption({ config, trigger: 'clue-scan', callsInWindow: 99 }), { use: false, reason: 'budget' })
  const tight = enabledConfig({ maxPer10Min: 2 })
  assert.deepEqual(shouldCaption({ config: tight, trigger: 'player-ask', callsInWindow: 2 }), { use: false, reason: 'budget' })
  // 预算是玩家设的 0：开着也一张都不看。
  const muted = enabledConfig({ maxPer10Min: 0 })
  assert.deepEqual(shouldCaption({ config: muted, trigger: 'player-ask', callsInWindow: 0 }), { use: false, reason: 'budget' })
})

test('an eight-second-old frame is stale, and staleness outranks the trigger', () => {
  const config = enabledConfig()
  assert.deepEqual(shouldCaption({ config, trigger: 'clue-scan', frameAgeMs: MAX_FRAME_AGE_MS }), { use: true, reason: 'clue-scan' })
  assert.deepEqual(shouldCaption({ config, trigger: 'clue-scan', frameAgeMs: MAX_FRAME_AGE_MS + 1 }), { use: false, reason: 'stale' })
  assert.deepEqual(shouldCaption({ config, trigger: 'scene-cut', frameAgeMs: 9000 }), { use: false, reason: 'stale' })
  // 预算的优先级更高：两者都拦，但预算是玩家自己设的。
  assert.deepEqual(
    shouldCaption({ config, trigger: 'clue-scan', frameAgeMs: 9000, callsInWindow: 6 }),
    { use: false, reason: 'budget' },
  )
  assert.deepEqual(shouldCaption({ config, trigger: 'clue-scan', frameAgeMs: Number.NaN }), { use: false, reason: 'stale' })
})

test('no-text-change is only for a picture OCR could not read', () => {
  const config = enabledConfig()
  assert.deepEqual(shouldCaption({ config, trigger: 'no-text-change' }), { use: true, reason: 'no-text-change' })
  assert.deepEqual(shouldCaption({ config, trigger: 'no-text-change', ocrLines: [] }), { use: true, reason: 'no-text-change' })
  assert.deepEqual(
    shouldCaption({ config, trigger: 'no-text-change', ocrLines: [{ text: '钥匙在桌上' }] }),
    { use: false, reason: 'has-text' },
  )
  assert.deepEqual(shouldCaption({ config, trigger: 'no-text-change', ocrLines: ['第 3 格'] }), { use: false, reason: 'has-text' })
  // 空串不是文字：OCR 读到了空行，画面仍然值得看。
  assert.deepEqual(shouldCaption({ config, trigger: 'no-text-change', ocrLines: ['', '   '] }), { use: true, reason: 'no-text-change' })
  // has-text 只按 no-text-change 查：线索帧本来就该在 OCR 之后再看一眼图。
  assert.deepEqual(shouldCaption({ config, trigger: 'clue-scan', ocrLines: ['门牌 304'] }), { use: true, reason: 'clue-scan' })
  // 不是数组就当没读到字。
  assert.deepEqual(
    shouldCaption({ config, trigger: 'no-text-change', ocrLines: '门牌 304' }),
    { use: true, reason: 'no-text-change' },
  )
})

test('the caption request is JSON carrying the frame path, never the frame itself', () => {
  assert.deepEqual(buildCaptionRequest({ framePath: 'C:/frames/0001.png', prompt: '这一帧有什么可以抄的？' }), {
    body: {
      image: 'C:/frames/0001.png',
      mime: 'image/png',
      prompt: '这一帧有什么可以抄的？',
      maxTokens: 120,
    },
    headers: { 'content-type': 'application/json' },
  })
  const custom = buildCaptionRequest({ framePath: '  C:/frames/0002.jpg  ', mime: 'IMAGE/JPEG', prompt: '', maxTokens: 300 })
  assert.deepEqual(custom.body, { image: 'C:/frames/0002.jpg', mime: 'image/jpeg', prompt: '', maxTokens: 300 })
  // 请求里只有路径：序列化后不会出现图片字节。
  assert.equal(JSON.parse(JSON.stringify(custom.body)).image, 'C:/frames/0002.jpg')
  for (const maxTokens of [undefined, 0, -5, 'many']) {
    assert.equal(buildCaptionRequest({ framePath: 'f.png', prompt: 'p', maxTokens }).body.maxTokens, 120)
  }
  assert.equal(buildCaptionRequest({ framePath: 'f.png', prompt: 'p', maxTokens: 5000 }).body.maxTokens, 1024)
  assert.equal(buildCaptionRequest({ framePath: 'f.png', prompt: 'p', maxTokens: 1 }).body.maxTokens, 16)
  assert.deepEqual(buildCaptionRequest({}).body, { image: '', mime: 'image/png', prompt: '', maxTokens: 120 })
})

test('a caption without words is a failure, and confidence is clamped', () => {
  const empty = { caption: '', confidence: 0, regions: [], ok: false, reason: 'empty' }
  for (const reply of [undefined, null, {}, { caption: '' }, { caption: '   ' }, 'not an object']) {
    assert.deepEqual(parseCaptionResponse(reply), empty, String(reply))
  }
  assert.deepEqual(
    parseCaptionResponse({ caption: ' 门牌上写着 304 ', confidence: 0.82, regions: [{ x: 1 }] }),
    { caption: '门牌上写着 304', confidence: 0.82, regions: [{ x: 1 }], ok: true, reason: 'ok' },
  )
  assert.equal(parseCaptionResponse({ caption: 42 }).caption, '42')
  assert.equal(parseCaptionResponse({ caption: 'x', confidence: 1.4 }).confidence, 1)
  assert.equal(parseCaptionResponse({ caption: 'x', confidence: -0.2 }).confidence, 0)
  assert.equal(parseCaptionResponse({ caption: 'x', confidence: '0.4' }).confidence, 0.4)
  assert.equal(parseCaptionResponse({ caption: 'x', confidence: 'high' }).confidence, 0)
  assert.equal(parseCaptionResponse({ caption: 'x' }).confidence, 0)
  assert.deepEqual(parseCaptionResponse({ caption: 'x', regions: 'nope' }).regions, [])
  assert.deepEqual(parseCaptionResponse({ caption: 'x', regions: { 0: { x: 1 } } }).regions, [])
  // 返回的是拷贝：调用方改 regions 不会改到原始回复。
  const regions = [{ x: 1 }]
  const copy = parseCaptionResponse({ caption: 'x', regions })
  copy.regions.push({ x: 2 })
  assert.deepEqual(regions, [{ x: 1 }])
})

test('every degradation reason has a line a human can read', () => {
  assert.equal(fallbackLine('empty'), '看不清就先不猜')
  for (const reason of ['off', 'missing-model', 'budget', 'stale', 'has-text', 'trigger-not-allowed', 'no-model', 'timeout', 'offline']) {
    const line = fallbackLine(reason)
    assert.equal(typeof line, 'string', reason)
    assert.ok(line.trim().length > 0, reason)
    assert.notEqual(line, 'undefined', reason)
  }
  assert.equal(fallbackLine('a-reason-from-the-future'), '看不清就先不猜')
  assert.equal(fallbackLine('constructor'), '看不清就先不猜')
  assert.equal(fallbackLine(undefined), '看不清就先不猜')
})

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jv1sAAAAASUVORK5CYII=', 'base64')
const ollamaFailure = (reason) => ({ ok: false, caption: '', reason })
const localVision = { capabilities: ['completion', 'vision'] }

async function ollamaFixture(t, onRequest) {
  const directory = await mkdtemp(join(tmpdir(), 'dsh-ollama-vision-'))
  t.after(() => rm(directory, { recursive: true, force: true }))
  const framePath = join(directory, 'game.png')
  await writeFile(framePath, PNG)
  const calls = []
  const server = createServer(async (req, res) => {
    try {
      const chunks = []
      for await (const chunk of req) chunks.push(chunk)
      const call = { path: req.url, method: req.method, body: JSON.parse(Buffer.concat(chunks).toString('utf8')) }
      calls.push(call)
      const answer = onRequest ? await onRequest(call, res) : call.path === '/api/show' ? localVision : { message: { content: '  门上有白色标记。  ' } }
      if (answer !== undefined) res.end(JSON.stringify(answer))
    } catch {
      res.statusCode = 500
      res.end()
    }
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise((resolve) => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  const { port } = server.address()
  const prompt = '只描述看得清的画面。'
  const caption = (options = {}) => requestOllamaCaption({
    model: 'qwen3.5:0.8b', port, framePath, prompt, signal: AbortSignal.timeout(2000), ...options,
  })
  return { caption, calls, directory, framePath, prompt, port, server }
}

for (const model of ['qwen3.5:0.8b', 'qwen3-vl:2b-instruct']) {
  test(`Ollama sends ${model} one base64 image with bounded context and generation`, async (t) => {
    const fixture = await ollamaFixture(t)
    assert.deepEqual(await fixture.caption({ model }), { ok: true, caption: '门上有白色标记。', reason: 'ok' })
    assert.deepEqual(fixture.calls, [
      { path: '/api/show', method: 'POST', body: { model } },
      {
        path: '/api/chat', method: 'POST', body: {
          model,
          messages: [{ role: 'user', content: fixture.prompt, images: [PNG.toString('base64')] }],
          stream: false,
          think: false,
          keep_alive: '30m',
          options: { num_ctx: 2048, num_predict: 96, temperature: 0.2 },
        },
      },
    ])
  })
}

test('warming loads the vision encoder with a tiny image so the first caption is fast', async (t) => {
  const fixture = await ollamaFixture(t)
  assert.deepEqual(await warmOllamaModel({ model: 'qwen3-vl:2b-instruct', port: fixture.port, signal: AbortSignal.timeout(2000) }),
    { ok: true, reason: 'ok' })
  assert.deepEqual(fixture.calls.map((call) => call.path), ['/api/show', '/api/chat'])
  const chat = fixture.calls[1].body
  assert.equal(chat.model, 'qwen3-vl:2b-instruct')
  assert.equal(chat.keep_alive, '30m', 'weights stay resident between wakes')
  assert.equal(chat.messages[0].images.length, 1, 'an image warms the vision encoder too')
  assert.equal(chat.options.num_predict, 1)
  // A hosted alias must be refused before any request is made.
  assert.deepEqual(await warmOllamaModel({ model: 'qwen3-vl:235b-cloud', port: fixture.port }),
    { ok: false, reason: 'nonlocal-model' })
})

test('the self-check probe reads capabilities without loading weights', async (t) => {
  const fixture = await ollamaFixture(t)
  assert.deepEqual(await probeOllamaModel({ model: 'qwen3-vl:2b-instruct', port: fixture.port, signal: AbortSignal.timeout(2000) }),
    { ok: true, reason: 'ok' })
  assert.deepEqual(fixture.calls.map((call) => call.path), ['/api/show'], 'no chat call: the probe never runs inference')
  assert.deepEqual(await probeOllamaModel({ model: 'qwen3-vl:235b-cloud', port: fixture.port }), { ok: false, reason: 'nonlocal-model' })
})

test('Ollama rejects invalid configuration and explicit hosted tags before any request', async (t) => {
  const { caption, calls } = await ollamaFixture(t)
  for (const model of ['qwen3-vl:235b-cloud', 'x:Cloud', 'cloud/model', 'x:small-hosted']) {
    assert.deepEqual(await caption({ model }), ollamaFailure('nonlocal-model'), model)
  }
  assert.deepEqual(await caption({ model: 'https://ollama.com/model' }), ollamaFailure('bad-model'))
  assert.deepEqual(await caption({ model: '' }), ollamaFailure('missing-model'))
  assert.deepEqual(await caption({ port: '11434@outside.example' }), ollamaFailure('bad-port'))
  assert.deepEqual(await caption({ prompt: '门'.repeat(2000) }), ollamaFailure('bad-prompt'))
  assert.deepEqual(await caption({ signal: {} }), ollamaFailure('bad-signal'))
  const controller = new AbortController()
  controller.abort()
  assert.deepEqual(await caption({ signal: controller.signal }), ollamaFailure('aborted'))
  assert.deepEqual(calls, [])
})

test('Ollama preflight rejects remote aliases, text-only models and absent models before sending an image', async (t) => {
  const { caption, calls } = await ollamaFixture(t, (call, res) => {
    if (call.body.model === 'aliased-host') return { ...localVision, remote_host: 'https://ollama.com' }
    if (call.body.model === 'aliased-model') return { ...localVision, remote_model: 'x:cloud' }
    if (call.body.model === 'text') return { capabilities: ['completion'] }
    res.statusCode = 404
    return { error: 'model not found' }
  })
  for (const model of ['aliased-host', 'aliased-model']) {
    assert.deepEqual(await caption({ model }), ollamaFailure('nonlocal-model'))
  }
  assert.deepEqual(await caption({ model: 'text' }), ollamaFailure('not-vision'))
  assert.deepEqual(await caption({ model: 'missing' }), ollamaFailure('no-model'))
  assert.deepEqual(calls.map(({ path }) => path), Array(4).fill('/api/show'))
})

test('Ollama rejects missing, empty, non-file and oversized frames before chat', async (t) => {
  const { caption, calls, directory, framePath } = await ollamaFixture(t)
  assert.deepEqual(await caption({ framePath: join(directory, 'missing.png') }), ollamaFailure('bad-frame'))
  assert.deepEqual(await caption({ framePath: directory }), ollamaFailure('bad-frame'))
  await writeFile(framePath, '')
  assert.deepEqual(await caption(), ollamaFailure('bad-frame'))
  await writeFile(framePath, Buffer.alloc(4 * 1024 * 1024 + 1))
  assert.deepEqual(await caption(), ollamaFailure('frame-too-large'))
  assert.deepEqual(calls.map(({ path }) => path), Array(4).fill('/api/show'))
})

test('Ollama refuses redirects, bounded overflow, malformed and blank chat responses', async (t) => {
  let responseMode
  const { caption, calls } = await ollamaFixture(t, (call, res) => {
    if (call.path === '/api/show') return localVision
    if (responseMode === 'redirect') {
      res.writeHead(307, { location: '/followed' })
      res.end()
    } else if (responseMode === 'response-too-large') {
      res.write(' '.repeat(256 * 1024))
      res.end(' ')
    } else if (responseMode === 'bad-response') {
      res.end('not json')
    } else if (responseMode === 'empty') {
      return { message: { content: ' ', thinking: 'Private reasoning must be ignored.' } }
    } else {
      res.statusCode = 503
      res.end()
    }
  })
  for (const reason of ['redirect', 'response-too-large', 'bad-response', 'empty', 'http-503']) {
    responseMode = reason
    assert.deepEqual(await caption(), ollamaFailure(reason))
  }
  assert.deepEqual(calls.map(({ path }) => path), Array.from({ length: 5 }, () => ['/api/show', '/api/chat']).flat())
})

test('Ollama honors abort and timeout while waiting for a response body', async (t) => {
  const controller = new AbortController()
  const { caption, calls } = await ollamaFixture(t, (call, res) => {
    if (call.path === '/api/show') return localVision
    res.write('{')
    if (call.body.model === 'cancel') setImmediate(() => controller.abort())
  })
  assert.deepEqual(await caption({ model: 'cancel', signal: controller.signal }), ollamaFailure('aborted'))
  assert.deepEqual(await caption({ signal: AbortSignal.timeout(150) }), ollamaFailure('timeout'))
  assert.deepEqual(calls.map(({ path }) => path), ['/api/show', '/api/chat', '/api/show', '/api/chat'])
})

test('Ollama reports a closed local port as offline', async (t) => {
  const { caption, server } = await ollamaFixture(t)
  await new Promise((resolve) => server.close(resolve))
  assert.deepEqual(await caption(), ollamaFailure('offline'))
})
