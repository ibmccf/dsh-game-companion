import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { createServer } from 'node:http'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
import { WgcAgent } from '../lib/wgc-agent.js'
import { apply } from '../index.js'

function reply(handler, method, body) {
  return new Promise((resolve, reject) => {
    const req = Object.assign(new EventEmitter(), { method, socket: { remoteAddress: '127.0.0.1' } })
    let status
    try {
      handler(req, { writeHead(code) { status = code }, end(value) { resolve({ status, value: JSON.parse(value) }) } })
      if (body) { req.emit('data', JSON.stringify(body)); req.emit('end') }
    } catch (error) { reject(error) }
  })
}

async function stopWatch(host) {
  const toggle = host.routes.get('/dsh-game-companion/watch-toggle')
  if (!toggle) return
  try { await reply(toggle, 'POST', { enabled: false }) } catch { /* teardown must not mask the test result */ }
}

async function wgcFixtures() {
  const root = await mkdtemp(join(tmpdir(), 'wgc-start-test-'))
  const script = join(root, 'wgc-capture.ps1')
  const dll = join(root, 'WgcInterop.dll')
  await writeFile(script, '# fake WGC host script')
  await writeFile(dll, 'fake projection dll')
  return { root, script, dll }
}

function useWgcEnv(t, fixtures) {
  const previous = {
    script: process.env.DSH_GAME_COMPANION_WGC_SCRIPT,
    dll: process.env.DSH_GAME_COMPANION_WGC_DLL,
    runtime: process.env.DSH_GAME_COMPANION_WGC_RUNTIME_DIR,
  }
  process.env.DSH_GAME_COMPANION_WGC_SCRIPT = fixtures.script
  process.env.DSH_GAME_COMPANION_WGC_DLL = fixtures.dll
  process.env.DSH_GAME_COMPANION_WGC_RUNTIME_DIR = join(fixtures.root, 'stage')
  t.after(() => {
    for (const [key, value] of [
      ['DSH_GAME_COMPANION_WGC_SCRIPT', previous.script],
      ['DSH_GAME_COMPANION_WGC_DLL', previous.dll],
      ['DSH_GAME_COMPANION_WGC_RUNTIME_DIR', previous.runtime],
    ]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    void rm(fixtures.root, { recursive: true, force: true })
  })
}

/**
 * Host-shaped harness. The route/tool wiring is the same as p0-host.test.mjs;
 * only the agent classes are mocked so no window is captured.
 */
async function harness(t, initial) {
  const outDir = await mkdtemp(join(tmpdir(), 'wgc-start-frames-'))
  const tools = new Map()
  const routes = new Map()
  const unload = []
  const store = { decisionLog: false, ocrEngine: 'off', outDir, ...initial }
  const editor = {
    async edit(entry, update) { Object.assign(store, update({ ...store })) },
  }
  apply({
    tools: { register: (tool) => tools.set(tool.name, tool) },
    systemPrompt: { section() {} },
    on() {},
    effect(register) { unload.push(register()) },
    inject(dependencies, register) {
      if (!dependencies.includes('webServer')) return
      register({ effect(fn) { fn() }, webServer: { register(route) { routes.set(route.path, route.handler) } } })
    },
    get(name) { return name === 'configEditor' ? editor : undefined },
    fiber: { entry: { id: 'game-companion' } },
  }, store)
  return {
    store,
    routes,
    cleanup() {
      for (const off of unload) if (typeof off === 'function') off()
      void rm(outDir, { recursive: true, force: true })
    },
  }
}

function mockWgc(t, options = {}) {
  const calls = { starts: [], options: [], saves: [], stops: 0, disposes: 0 }
  const statusListeners = []
  const frameListeners = []
  t.mock.method(WgcAgent.prototype, 'ensure', async function () { return this })
  t.mock.method(WgcAgent.prototype, 'start', async function (startOptions) {
    calls.options.push(startOptions)
    if (options.failStart) throw new Error(options.failStart)
    const started = {
      ok: true, backend: 'wgc', sourceMode: 'window', hwnd: 77, pid: 88,
      thread: 0, title: 'WGC Game', proc: 'game.exe', w: 640, h: 360,
      captureStatus: 'ok', captureReason: '', ...(options.started ?? {}),
    }
    calls.starts.push(started)
    return started
  })
  t.mock.method(WgcAgent.prototype, 'onCaptureStatus', function (listener) {
    statusListeners.push(listener)
    return () => {}
  })
  t.mock.method(WgcAgent.prototype, 'onFrame', function (listener) {
    frameListeners.push(listener)
    return () => {}
  })
  t.mock.method(WgcAgent.prototype, 'save', async function (path, maxWidth, crop, saveOptions) {
    calls.saves.push({ path, maxWidth, crop, saveOptions })
    const at = options.saveAt ?? Date.now()
    return {
      ok: true, bytes: 100, w: 640, h: 360, path, sampleId: saveOptions?.sampleId,
      capturedAt: at, sampledAt: at, captureStatus: 'ok', captureReason: '',
      backend: 'wgc', sourceMode: 'window', hwnd: 77, pid: 88, title: 'WGC Game', proc: 'game.exe',
    }
  })
  t.mock.method(WgcAgent.prototype, 'stop', async function () { calls.stops += 1; return { ok: true, stopped: true } })
  t.mock.method(WgcAgent.prototype, 'dispose', async function () { calls.disposes += 1 })
  if (options.saveBand) t.mock.method(WgcAgent.prototype, 'saveBand', options.saveBand)
  return { calls, statusListeners, frameListeners }
}

test('a WGC watch starts WgcAgent, keeps the BitBlt agent out, and freezes the backend', async (t) => {
  const fixtures = await wgcFixtures()
  useWgcEnv(t, fixtures)
  const wgc = mockWgc(t)
  let bitbltStarts = 0
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  t.mock.method(CaptureAgent.prototype, 'start', async function () { bitbltStarts += 1; return {} })
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  // Mocks must exist before apply(): its pre-warm calls getAgent() right away.
  const host = await harness(t, { captureMode: 'window', windowCaptureBackend: 'wgc', windowTitle: '', processName: 'game.exe', fps: 6 })
  try {
    const on = await reply(host.routes.get('/dsh-game-companion/watch-toggle'), 'POST', { enabled: true })
    assert.equal(on.status, 200)
    assert.equal(on.value.running, true)
    assert.equal(on.value.mode, 'window')
    assert.equal(on.value.engine, 'wgc')
    assert.equal(on.value.capture.status, 'ok')
    assert.equal(on.value.capture.backend, 'wgc')
    assert.equal(on.value.capture.source, 'wgc')
    assert.equal(bitbltStarts, 0, 'WGC must never fall through to the BitBlt agent')
    assert.equal(wgc.calls.starts.length, 1)
    const startedOptions = wgc.calls.options[0]
    assert.equal(startedOptions.mode, 'window')
    assert.equal(startedOptions.title, '')
    assert.equal(startedOptions.proc, 'game.exe')
    assert.equal(startedOptions.fps, 6)
    assert.deepEqual(startedOptions.grid, [24, 14])
    assert.equal(wgc.statusListeners.length, 1)
    assert.equal(wgc.frameListeners.length, 1)

    // One WGC frame flows through the same noteCapture/onAgentFrame path.
    const frameAt = Date.now() + 2
    wgc.frameListeners[0]({
      ev: 'frame', seq: 3, i: 3, sampledAt: frameAt, t: frameAt, w: 640, h: 360,
      mean: ['000000'], diff: 0.5, rows: null, back: null,
      backend: 'wgc', sourceMode: 'window', captureStatus: 'ok', captureReason: '',
      hwnd: 77, pid: 88, title: 'WGC Game', proc: 'game.exe',
    })
    // onAgentFrame awaits mkdir/save, so the assertion must wait for the async
    // path instead of a single setImmediate tick.
    let state = null
    for (let attempt = 0; attempt < 100; attempt += 1) {
      await new Promise((resolve) => setTimeout(resolve, 20))
      state = await reply(host.routes.get('/dsh-game-companion/watch-state'), 'GET')
      if (state.value.changes > 0) break
    }
    assert.equal(wgc.calls.saves.length, 1, 'the frame must reach WgcAgent.save')
    assert.equal(state.value.samples, 3)
    assert.equal(state.value.changes, 1, 'a WGC frame must be able to save through saveFromAgent; error=' + state.value.error)
    assert.equal(state.value.engine, 'wgc')
    assert.equal(state.value.capture.backend, 'wgc')
    assert.equal(state.value.error, undefined)

    const off = await reply(host.routes.get('/dsh-game-companion/watch-toggle'), 'POST', { enabled: false })
    assert.equal(off.value.running, false)
    assert.equal(off.value.capture.status, 'idle')
    assert.equal(off.value.capture.backend, '')
    assert.ok(wgc.calls.disposes >= 1, 'stopping a WGC watch must release the host process')
  } finally {
    await stopWatch(host)
    host.cleanup()
  }
})

test('a failed WGC start reports wgc_unavailable and never runs BitBlt instead', async (t) => {
  const fixtures = await wgcFixtures()
  useWgcEnv(t, fixtures)
  const wgc = mockWgc(t, { failStart: '缺少窗口采集组件（WgcInterop.dll）' })
  let bitbltStarts = 0
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  t.mock.method(CaptureAgent.prototype, 'start', async function () { bitbltStarts += 1; return {} })
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  const host = await harness(t, { captureMode: 'window', windowCaptureBackend: 'wgc', processName: 'game.exe' })
  try {
    const on = await reply(host.routes.get('/dsh-game-companion/watch-toggle'), 'POST', { enabled: true })
    assert.equal(on.status, 200)
    assert.equal(on.value.running, true)
    assert.equal(on.value.capture.status, 'error')
    assert.equal(on.value.capture.reason, 'wgc_unavailable')
    assert.equal(on.value.capture.backend, 'wgc')
    assert.match(on.value.error, /缺少窗口采集组件/u)
    assert.equal(bitbltStarts, 0, 'a failed WGC start must not silently sample BitBlt')
    assert.equal(wgc.calls.starts.length, 0)
  } finally {
    await stopWatch(host)
    host.cleanup()
  }
})

test('the BitBlt backend still starts CaptureAgent and is labelled native', async (t) => {
  let captureStarts = 0
  let wgcStarts = 0
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  t.mock.method(CaptureAgent.prototype, 'start', async function () {
    captureStarts += 1
    return {
      ok: true, captureStatus: 'ok', sourceMode: 'window', hwnd: 11, pid: 22,
      title: 'Game', proc: 'game.exe', w: 640, h: 360, sampledAt: Date.now(),
    }
  })
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  t.mock.method(WgcAgent.prototype, 'ensure', async function () { return this })
  t.mock.method(WgcAgent.prototype, 'start', async function () { wgcStarts += 1; return {} })
  const host = await harness(t, { captureMode: 'window', windowCaptureBackend: 'bitblt', processName: 'game.exe' })
  try {
    const on = await reply(host.routes.get('/dsh-game-companion/watch-toggle'), 'POST', { enabled: true })
    assert.equal(on.value.engine, 'native')
    assert.equal(on.value.capture.backend, 'bitblt')
    assert.equal(on.value.capture.source, 'bitblt')
    assert.equal(captureStarts, 1)
    assert.equal(wgcStarts, 0)
  } finally {
    await stopWatch(host)
    host.cleanup()
  }
})

test('live Xiaomi OCR submits one subtitle crop and records it through WGC', { timeout: 12000 }, async (t) => {
  const requests = []
  const server = createServer(async (req, res) => {
    const chunks = []
    for await (const chunk of req) chunks.push(chunk)
    requests.push({ path: req.url, payload: JSON.parse(Buffer.concat(chunks)) })
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify(req.url === '/api/show'
      ? { capabilities: ['vision', 'completion'] }
      : { done: true, done_reason: 'stop', response: '窗外下着小雨。' }))
  })
  await new Promise((resolve, reject) => server.listen(0, '127.0.0.1', resolve).once('error', reject))
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve) }))
  useWgcEnv(t, await wgcFixtures())
  const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a0xkAAAAASUVORK5CYII=', 'base64')
  let cropCount = 0
  const wgc = mockWgc(t, {
    async saveBand(path) {
      cropCount++
      await writeFile(path, png)
      return { ok: true, sampledAt: Date.now(), backend: 'wgc', sourceMode: 'window', hwnd: 77, pid: 88,
        title: 'WGC Game', proc: 'game.exe', captureStatus: 'ok' }
    },
  })
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  const host = await harness(t, { captureMode: 'window', windowCaptureBackend: 'wgc', processName: 'game.exe',
    ocrEngine: 'xiaomi-ocr', ocrXiaomiPort: server.address().port })
  const route = (name) => host.routes.get(`/dsh-game-companion/${name}`)
  try {
    const preflight = await reply(route('selfcheck'), 'GET')
    assert.match(preflight.value.checks.find(({ id }) => id === 'ocr').detail, /Xiaomi-OCR-0.*盯屏关闭/u)
    await reply(route('watch-toggle'), 'POST', { enabled: true })
    host.store.ocrXiaomiPort = 1024
    const frameAt = Date.now() + 2
    wgc.frameListeners[0]({ ev: 'frame', seq: 3, i: 3, sampledAt: frameAt, t: frameAt, w: 640, h: 360,
      mean: ['000000'], diff: 0.5, rows: null, back: null, backend: 'wgc', sourceMode: 'window',
      captureStatus: 'ok', hwnd: 77, pid: 88, title: 'WGC Game', proc: 'game.exe' })
    let result
    for (let attempt = 0; attempt < 80; attempt++) {
      result = (await reply(route('watch-state'), 'GET')).value
      if (requests.some(({ path }) => path === '/api/generate') || result.error) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.equal(result.error, undefined)
    assert.equal(cropCount, 1)
    assert.deepEqual(requests.map(({ path }) => path), ['/api/show', '/api/generate'])
    assert.deepEqual(requests[1].payload.images, [png.toString('base64')])
    host.store.ocrEngine = 'rapidocr'
    let ocrDetail = ''
    for (let attempt = 0; attempt < 20; attempt++) {
      const pending = await reply(route('selfcheck'), 'GET')
      ocrDetail = pending.value.checks.find(({ id }) => id === 'ocr').detail
      if (ocrDetail.includes('窗外下着小雨。')) break
      await new Promise((resolve) => setTimeout(resolve, 20))
    }
    assert.match(ocrDetail, /Xiaomi-OCR-0.*重新开启盯屏.*窗外下着小雨。/u)
    host.store.ocrEngine = 'off'
    const off = await reply(route('selfcheck'), 'GET')
    assert.equal(off.value.checks.find(({ id }) => id === 'ocr').status, 'off')
  } finally {
    await stopWatch(host)
    host.cleanup()
  }
})
