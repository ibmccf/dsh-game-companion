import assert from 'node:assert/strict'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
import { apply } from '../index.js'

/**
 * Host-shaped harness for game_config. The real plugin reads the live config
 * row through readOption(), so mutating the same object the editor wrote is
 * exactly what the Host does on save.
 */
function harness(t, initial) {
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  const tools = new Map()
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
    inject() {},
    get(name) { return name === 'configEditor' ? editor : undefined },
    fiber: { entry: { id: 'game-companion' } },
  }, store)
  return {
    store,
    writes,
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
