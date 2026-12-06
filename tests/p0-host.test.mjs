import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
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

test('Host integration pauses without desktop fallback and rebinds only after native verification', async (t) => {
  let native
  const start = Date.now()
  const sample = { captureStatus: 'ok', sourceMode: 'window', title: 'Sample - Microsoft Edge', proc: 'msedge', hwnd: 41,
    foreground: 41, pid: 31, w: 800, h: 600, sampleId: 1, sampledAt: start }
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { native = this; return this })
  t.mock.method(CaptureAgent.prototype, 'start', async function () {
    return { ...sample, captureStatus: 'blocked', captureReason: 'foreground_mismatch', foreground: 10, sampledAt: 0 }
  })
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  const routes = new Map()
  const tools = new Map()
  const unload = []
  apply({
    tools: { register: (value) => tools.set(value.name, value) },
    systemPrompt: { section() {} },
    on() {},
    effect(register) { unload.push(register()) },
    inject(dependencies, register) {
      if (!dependencies.includes('webServer')) return
      register({ effect(fn) { fn() }, webServer: { register(route) { routes.set(route.path, route.handler) } } })
    },
  }, { captureMode: 'window', processName: 'msedge', memoryByVideoTitle: true, decisionLog: false, ocrEngine: 'off' })
  const toggle = routes.get('/dsh-game-companion/watch-toggle')
  const get = routes.get('/dsh-game-companion/watch-state')
  try {
    const on = await reply(toggle, 'POST', { enabled: true })
    assert.equal(on.status, 200)
    assert.equal(on.value.capture.status, 'blocked')
    assert.equal(on.value.memoryIdentity.space, '')
    assert.equal((await tools.get('game_memory').execute({ action: 'remember', summary: 'wrong' })).ok, false)
    native.handleMessage(JSON.stringify({ ev: 'frame', ...sample, i: 1, diff: 0 }))
    const recovered = (await reply(get, 'GET')).value
    assert.equal(recovered.capture.status, 'ok')
    assert.equal(recovered.memoryIdentity.basis, 'title')
    assert.match(recovered.memoryIdentity.space, /^sample_/)
    native.handleMessage(JSON.stringify({ ev: 'captureStatus', ...sample, captureStatus: 'blocked', captureReason: 'occluded' }))
    assert.equal((await reply(get, 'GET')).value.memoryIdentity.space, '')
    assert.equal((await tools.get('game_watch').execute({ action: 'status' }, {})).capture.reason, 'occluded')
  } finally {
    // Do not run a cleanup that traverses a user's existing frame directory.
    for (const dispose of unload) if (typeof dispose === 'function') dispose()
  }
})
