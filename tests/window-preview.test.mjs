import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { access, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import test from 'node:test'
import { captureWindowPreview, createWindowPreviewRoute } from '../lib/window-preview.js'
import { CaptureAgent } from '../lib/agent-client.js'
import { WgcAgent } from '../lib/wgc-agent.js'
import { apply } from '../index.js'

const headers = { host: '127.0.0.1:4321', origin: 'http://127.0.0.1:4321',
  'sec-fetch-site': 'same-origin', cookie: 'mock-owner', 'x-fgc-preview': '1', 'content-type': 'application/json' }
const draft = { windowTitle: '^Game', processName: 'game.exe', windowCaptureBackend: 'bitblt',
  captureRect: '.1,.2,.5,.5', autoVideoBox: true }
const image = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aakUAAAAASUVORK5CYII=', 'base64')
function deferred() {
  let resolve, reject
  const promise = new Promise((ok, no) => { resolve = ok; reject = no })
  return { promise, resolve, reject }
}
function call(handler, { method = 'POST', body = draft, raw, requestHeaders, peer, holdBody = false } = {}) {
  const done = deferred()
  const req = Object.assign(new EventEmitter(), { method, headers: { ...headers, ...requestHeaders },
    socket: { remoteAddress: peer || '127.0.0.1', localPort: 4321 } })
  const res = Object.assign(new EventEmitter(), {
    writeHead(status, responseHeaders) { this.code = status; this.headers = responseHeaders },
    end(value) { this.writableEnded = true; done.resolve({ status: this.code, headers: this.headers, value: JSON.parse(value) }) },
  })
  const settled = Promise.resolve(handler(req, res))
  if (!holdBody && method === 'POST') {
    req.emit('data', raw ?? JSON.stringify(body))
    req.readableEnded = true
    req.emit('end')
  }
  return { req, res, done: done.promise, settled }
}
const admitted = req => req.headers.cookie === 'mock-owner'
const options = { ...draft, backend: 'bitblt' }
const metadata = () => ({ sourceMode: 'window', captureStatus: 'ok', hwnd: 23, pid: 47, proc: 'game',
  title: 'Game #5', w: 2000, h: 1000, sampleId: 1, sampledAt: Date.now() })
// Synthetic IHDR of the requested dimensions; captureWindowPreview only reads PNG metadata.
async function savePng(path, width, height) {
  const png = Buffer.from(image)
  png.writeUInt32BE(width, 16); png.writeUInt32BE(height, 20)
  await writeFile(path, png)
}

test('preview accepts the same-origin browser and authenticated Desktop-forwarded shape only', async () => {
  let captures = 0
  const route = createWindowPreviewRoute({ admit: admitted, generation: () => 1,
    capture: async () => ({ mock: ++captures }) })
  for (const config of [{}, { requestHeaders: { origin: undefined, 'sec-fetch-site': undefined } }]) {
    const run = call(route.handler, config)
    assert.equal((await run.done).status, 200)
    await run.settled
  }
  const invalid = [
    [{ method: 'GET' }, 405], [{ method: 'OPTIONS' }, 405],
    [{ peer: '10.0.0.1' }, 403], [{ requestHeaders: { host: 'evil.test:4321' } }, 403],
    [{ requestHeaders: { origin: 'http://localhost:4321' } }, 403],
    [{ requestHeaders: { host: '127.0.0.1:999', origin: 'http://127.0.0.1:999' } }, 403],
    [{ requestHeaders: { origin: 'null' } }, 403], [{ requestHeaders: { 'sec-fetch-site': 'cross-site' } }, 403],
    [{ requestHeaders: { cookie: '' } }, 403], [{ requestHeaders: { origin: undefined, cookie: '' } }, 403],
    [{ requestHeaders: { 'x-fgc-preview': undefined } }, 403], [{ requestHeaders: { 'content-type': 'text/plain' } }, 415],
    [{ requestHeaders: { 'content-length': '100000' } }, 413], [{ raw: 'x'.repeat(4097) }, 413],
    [{ raw: 'null' }, 400], [{ raw: '{' }, 400], [{ body: { ...draft, windowTitle: '', processName: ' ' } }, 400],
    [{ body: { ...draft, windowCaptureBackend: 'screen' } }, 400],
  ]
  for (const [config, expected] of invalid) {
    const response = await call(route.handler, config).done
    assert.equal(response.status, expected, JSON.stringify(config))
    assert.deepEqual(Object.keys(response.value), ['error'])
    assert.equal(response.headers['cache-control'], 'no-store')
  }
  assert.equal(captures, 2)
})

test('body and native work share one admission, cancellation and deadline', async () => {
  let generation = null, calls = 0
  const started = deferred(), finishing = deferred()
  const route = createWindowPreviewRoute({ admit: admitted, generation: () => generation, timeoutMs: 50,
    capture: async (_, signal) => { calls++; started.resolve(signal); await finishing.promise; return { image: 'late' } } })
  assert.equal((await call(route.handler).done).status, 409)
  generation = 1
  const stalled = call(route.handler, { holdBody: true })
  assert.equal((await call(route.handler).done).status, 429)
  assert.equal((await stalled.done).status, 504)
  await stalled.settled
  assert.equal(calls, 0)
  const work = call(route.handler)
  const signal = await started.promise
  assert.equal((await work.done).status, 504)
  assert.equal(signal.aborted, true)
  assert.equal((await call(route.handler).done).status, 429)
  finishing.resolve()
  await work.settled
  const previous = call(route.handler)
  generation++
  assert.equal((await previous.done).status, 409)
  await previous.settled
  const waiting = call(route.handler, { holdBody: true })
  route.cancel()
  assert.equal((await waiting.done).status, 409)
  assert.equal(waiting.req.listenerCount('data'), 0)
  await waiting.settled
  const disconnected = call(route.handler, { holdBody: true })
  disconnected.res.destroyed = true
  disconnected.res.emit('close')
  await disconnected.settled
  assert.equal(disconnected.req.listenerCount('data'), 0)
})

for (const backend of ['bitblt', 'wgc']) {
  test(`${backend} binds the selected window, pins one full-size sample, and cleans up`, async () => {
    const bound = { hwnd: 23, pid: 47 }, mask = [{ proc: 'private' }]
    let listener, frame, savedPath, disposals = 0
    const agent = {
      onFrame(fn) { listener = fn; return () => { listener = null } },
      async start(startOptions) {
        assert.deepEqual(startOptions, { title: draft.windowTitle, proc: draft.processName, mode: 'window',
          lock: true, once: true, preview: true, fps: 8, ...bound, mask })
        frame = metadata()
        if (backend === 'bitblt') return frame
        frame.backend = 'wgc'; frame.seq = 42; delete frame.sampleId
        listener(frame)
        return { ...frame, sampledAt: undefined, w: 2900, h: 900 }
      },
      async save(path, maxWidth, crop, { sampleId, ...other }) {
        assert.equal(crop, false); assert.deepEqual(other, {}); assert.equal(maxWidth, 1000)
        assert.equal(sampleId, backend === 'wgc' ? 42 : 1)
        savedPath = path; await savePng(path, 1000, 500)
        return { ok: true, ...frame, sampleId, w: 1000, h: 500 }
      },
      async dispose({ force }) { assert.equal(force, true); disposals++ },
    }
    const result = await captureWindowPreview({ ...options, backend }, { signal: new AbortController().signal,
      createAgent(kind) { assert.equal(kind, backend); return agent }, context: { mask, bound },
      cropContext: () => ({ autoRect: backend === 'wgc' ? [100, 100, 200, 100] : null }) })
    assert.deepEqual({ ...result, image: Boolean(result.image.startsWith('data:image/png;base64,')) }, {
      image: true, backend, processName: 'game', title: 'Game #5', sampledAt: frame.sampledAt, width: 2000, height: 1000,
      crop: backend === 'wgc' ? [100,100,200,100] : [200,200,1000,500], cropSource: backend === 'wgc' ? 'auto' : 'manual' })
    await assert.rejects(access(savedPath), { code: 'ENOENT' }); assert.equal(disposals, 1)
    assert.ok(!listener)
  })
}

test('capture refuses stale, replaced, blocked or screen samples before publishing bytes', async () => {
  for (const bad of [{ sampledAt: 1 }, { sourceMode: 'screen' }, { hwnd: 0 }, { backend: 'wgc' },
    { captureStatus: 'blocked', captureReason: 'obscured_window_use_wgc' }, { sampleId: 0 }]) {
    let disposed = 0
    await assert.rejects(captureWindowPreview(options, { signal: new AbortController().signal, context: {},
      createAgent: () => ({ start: async () => ({ ...metadata(), ...bad }),
        save() { assert.fail('bad provenance must not be saved') }, async dispose() { disposed++ } }) }), err => !!err.status)
    assert.equal(disposed, 1)
  }
  for (const corrupt of [{ hwnd: 55 }, { sampleId: 99 }, { sampledAt: 0 }, { sourceMode: 'screen' }]) {
    let frame
    await assert.rejects(captureWindowPreview(options, { signal: new AbortController().signal, context: {},
      createAgent: () => ({ start: async () => (frame = metadata()), save: async () => ({ ...frame, ...corrupt, ok: true }),
        async dispose() {} }) }), err => !!err.status)
  }
})

test('Host previews a draft independently of the mock watcher and cancels on switch-off', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mock-preview-watch-'))
  const routes = new Map(), unload = [], browserPeer = {}, agents = []
  let watcherAgent, sample, delayed, previewStarts = 0
  const connection = { browserPeer, admit(req) { return { peer: admitted(req) ? browserPeer : {} } } }
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { watcherAgent = this; return this })
  t.mock.method(CaptureAgent.prototype, 'start', async function (opts) {
    agents.push(this)
    if (!opts.preview) return metadata()
    previewStarts++
    assert.notEqual(watcherAgent, this)
    assert.deepEqual(opts.mask, [{ proc: 'private' }]); assert.equal(opts.hwnd, 23); assert.equal(opts.pid, 47)
    sample = metadata()
    return sample
  })
  t.mock.method(CaptureAgent.prototype, 'save', async function (path) {
    if (delayed) { delayed.saving.resolve(); await delayed.hold.promise }
    await savePng(path, 1000, 500); return { ...sample, ok: true, w: 1000, h: 500 }
  })
  t.mock.method(CaptureAgent.prototype, 'dispose', async function () { if (delayed && this !== watcherAgent) delayed.hold.reject(new Error('mock helper killed')) })
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(WgcAgent.prototype, 'start', async () => { throw new Error('missing DLL') })
  const ctx = { on() {}, get(key) { return key === 'connection' ? connection : undefined },
    systemPrompt: { section() {} }, tools: { register() {} }, effect(fn) { unload.push(fn()) },
    inject(deps, fn) { if (deps.includes('webServer')) fn({ effect(f) { f() }, webServer: { register(r) { routes.set(r.path, r.handler) } } }) } }
  apply(ctx, { captureMode: 'window', processName: draft.processName, windowTitle: draft.windowTitle,
    maskWindows: 'private', ocrEngine: 'off', outDir: dir, decisionLog: false })
  const preview = routes.get('/dsh-game-companion/window-preview')
  const toggle = routes.get('/dsh-game-companion/watch-toggle')
  const state = () => call(routes.get('/dsh-game-companion/watch-state'), { method: 'GET' }).done
  try {
    assert.equal((await call(preview).done).status, 409); assert.equal(previewStarts, 0)
    await call(toggle, { body: { enabled: true } }).done
    const before = (await state()).value
    const run = call(preview); const { value, status } = await run.done; await run.settled
    assert.equal(status, 200); assert.equal(value.title, 'Game #5'); assert.equal(previewStarts, 1)
    assert.notEqual(agents[0], agents[1])
    const after = (await state()).value
    for (const name of ['mode','target','samples','changes','lastPath','capture','backend','running']) assert.deepEqual(after[name], before[name])
    const wgc = call(preview, { body: { ...draft, windowCaptureBackend: 'wgc' } })
    const failed = await wgc.done; await wgc.settled
    assert.equal(failed.status, 502); assert.match(failed.value.error, /组件/); assert.equal(previewStarts, 1)
    delayed = { saving: deferred(), hold: deferred() }
    const discard = call(preview); await delayed.saving.promise
    await call(toggle, { body: { enabled: false } }).done
    assert.equal((await discard.done).status, 409); await discard.settled
    assert.equal((await call(preview).done).status, 409)
  } finally {
    for (const off of unload) if (typeof off === 'function') off()
    await rm(dir, { force: true, recursive: true })
  }
})
