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

/**
 * Host-shaped harness for game_config. The real plugin reads the live config
 * row through readOption(), so mutating the same object the editor wrote is
 * exactly what the Host does on save.
 */
function harness(t, initial) {
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  const tools = new Map()
  const routes = new Map()
  const unload = []
  const store = { decisionLog: false, ...initial }
  const writes = []
  const editor = {
    async edit(entry, update) {
      const before = { ...store }
      const next = update(before)
      Object.assign(store, next)
      writes.push(Object.keys(next).filter((key) => next[key] !== before[key]))
    },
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
    writes,
    routes,
    config: tools.get('game_config'),
    cleanup() { for (const off of unload) if (typeof off === 'function') off() },
  }
}

test('a legacy config with only captureMode keeps today\'s BitBlt behavior', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge', windowTitle: '' })
  try {
    assert.equal(host.store.windowCaptureBackend, undefined, 'the fixture really is a legacy row')
    const status = await host.config.execute({ action: 'status' })
    assert.equal(status.values.captureMode, 'window')
    assert.equal(status.values.windowCaptureBackend, 'bitblt')
  } finally {
    host.cleanup()
  }
})

test('windowCaptureBackend round-trips and never clobbers captureMode', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge', windowTitle: '' })
  try {
    const written = await host.config.execute({ action: 'set', windowCaptureBackend: 'wgc' })
    assert.equal(written.applied, true)
    assert.equal(written.values.windowCaptureBackend, 'wgc')
    assert.equal(written.values.captureMode, 'window')
    assert.equal(host.store.windowCaptureBackend, 'wgc')
    assert.equal(host.store.captureMode, 'window', 'setting the backend alone must not move captureMode')

    const echoed = await host.config.execute({ action: 'status' })
    assert.equal(echoed.values.windowCaptureBackend, 'wgc')
    assert.equal(echoed.values.captureMode, 'window')
  } finally {
    host.cleanup()
  }
})

test('changing captureMode leaves a configured backend alone', async (t) => {
  const host = harness(t, { captureMode: 'window', windowCaptureBackend: 'wgc', processName: 'msedge' })
  try {
    const written = await host.config.execute({ action: 'set', captureMode: 'screen' })
    assert.equal(written.values.captureMode, 'screen')
    assert.equal(written.values.windowCaptureBackend, 'wgc')
    assert.equal(host.store.windowCaptureBackend, 'wgc', 'screen mode must not rewrite the window backend')
    assert.deepEqual(host.writes.at(-1), ['captureMode'])
  } finally {
    host.cleanup()
  }
})

test('an illegal backend is rejected with a readable error and no write', async (t) => {
  const host = harness(t, { captureMode: 'window', windowCaptureBackend: 'wgc', processName: 'msedge' })
  try {
    for (const value of ['gdi', 'wgc2', '', 7]) {
      await assert.rejects(
        host.config.execute({ action: 'set', windowCaptureBackend: value }),
        /windowCaptureBackend 不合法：需要 bitblt 或 wgc/u,
      )
    }
    assert.equal(host.store.windowCaptureBackend, 'wgc')
    assert.equal(host.writes.length, 0)
  } finally {
    host.cleanup()
  }
})

test('a WGC-configured watch without the helper fails loudly instead of running BitBlt', async (t) => {
  // The page cannot pick WGC while the probe says unavailable, but game_config
  // can still persist it. Switching 盯屏 on must then say why nothing can be
  // sampled, not quietly sample through the other backend under a WGC label.
  const host = harness(t, { captureMode: 'window', windowCaptureBackend: 'wgc', processName: 'msedge' })
  try {
    const toggle = host.routes.get('/dsh-game-companion/watch-toggle')
    assert.ok(toggle, 'watch-toggle route missing')
    const on = await reply(toggle, 'POST', { enabled: true })
    assert.equal(on.status, 200)
    assert.equal(on.value.running, true)
    assert.equal(on.value.mode, 'window')
    assert.equal(on.value.capture.status, 'error')
    assert.equal(on.value.capture.reason, 'wgc_unavailable')
    assert.equal(on.value.capture.backend, 'wgc')
    assert.match(on.value.error, /指定窗口（WGC）不可用：/u)
    assert.doesNotMatch(on.value.error, /native_unavailable/u)
    const off = await reply(toggle, 'POST', { enabled: false })
    assert.equal(off.value.running, false)
    assert.equal(off.value.capture.status, 'idle')
    assert.equal(off.value.capture.backend, '')
  } finally {
    host.cleanup()
  }
})
