import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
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
    get(name) {
      if (name === 'configEditor') return editor
      if (name === 'credentials') return store.__credentials
      return undefined
    },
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

test('Fish with U strict tags default off and round-trip independently of the script switch', async (t) => {
  const host = harness(t, { petBackend: 'fish-withu', fishWithUScript: false })
  try {
    assert.equal(host.config.parameters.properties.fishWithURequireTag.type, 'boolean')
    assert.equal((await host.config.execute({ action: 'status' })).values.fishWithURequireTag, false)
    for (const enable of [true, false]) {
      const written = await host.config.execute({ action: 'set', fishWithURequireTag: enable })
      assert.equal(written.applied, true)
      assert.equal((await host.config.execute({ action: 'status' })).values.fishWithURequireTag, enable)
      assert.deepEqual(host.writes.at(-1), ['fishWithURequireTag'])
      assert.equal(host.store.fishWithUScript, false)
    }
  } finally {
    host.cleanup()
  }
})

test('an explicit broadcast mode supersedes the legacy Fish with U filter independently of gestures', async (t) => {
  const host = harness(t, { petBackend: 'fish-withu', petOnlyMarked: false, fishWithURequireTag: true })
  t.after(() => host.cleanup())
  assert.equal((await host.config.execute({ action: 'status' })).values.petOnlyMarked, true)
  await host.config.execute({ action: 'set', petAnimations: false })
  assert.equal(host.store.fishWithURequireTag, true)
  const all = await host.config.execute({ action: 'set', petOnlyMarked: false })
  assert.equal(host.store.fishWithURequireTag, false)
  assert.equal(all.values.petOnlyMarked, false)
  assert.equal(all.values.petAnimations, false)
  const marked = await host.config.execute({ action: 'set', petOnlyMarked: true })
  assert.equal(marked.values.petOnlyMarked, true)
  assert.equal(marked.values.petAnimations, false)
})

test('live branch options round-trip and reach runtime.start under their profile keys', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'fixture', audioChannels: 'off' })
  t.after(() => host.cleanup())
  // No real capture, worker or sidecar: music waits for a verified window; action stays off.
  t.mock.method(CaptureAgent.prototype, 'start', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  const defaults = (await host.config.execute({ action: 'status' })).values
  assert.equal(defaults.actionMode, 'off')
  assert.equal(defaults.musicMode, 'off')
  assert.equal(defaults.actionQueueBlocks, 2)
  const options = {
    actionMode: 'off', actionModel: 'movinet_a2', actionFps: 7, actionWindowMs: 4800,
    actionStrideMs: 1200, actionQueueBlocks: 5, actionRetainDebugFrames: true, actionWorkerTimeoutMs: 8100,
    musicMode: 'shadow', musicModel: 'baseline_mfcc', musicWindowMs: 7000, musicStrideMs: 3100,
    musicServicePort: 9281, musicMinScore: 0, musicLabels: 'ambient,strings',
  }
  await host.config.execute({ action: 'set', ...options })
  // Cordis volatile fields can be live getters, not plain JSON values.
  for (const [key, value] of Object.entries(options)) {
    assert.equal(host.store[key], value, 'persisted ' + key)
    host.store[key] = { get: () => value }
  }
  const echo = (await host.config.execute({ action: 'status' })).values
  for (const [key, value] of Object.entries(options)) assert.equal(echo[key], value, key)
  const toggle = host.routes.get('/dsh-game-companion/watch-toggle')
  try {
    const { value: on } = await reply(toggle, 'POST', { enabled: true })
    assert.equal(on.branches.running, true)
    for (const [key, value] of Object.entries(options)) {
      assert.equal(on.branches.settings[key === 'actionQueueBlocks' ? 'maxQueueBlocks' : key], value, key)
    }
    assert.equal(on.branches.worker, false)
    assert.equal(on.branches.sidecar, false)
  } finally {
    await reply(toggle, 'POST', { enabled: false })
  }
  await host.config.execute({ action: 'set', musicLabels: '' })
  assert.equal(host.store.musicLabels, '', 'empty labels restore probe mode')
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

test('a WGC-configured watch without components fails loudly instead of running BitBlt', async (t) => {
  // The page cannot pick WGC while the probe says unavailable, but game_config
  // can still persist it. Switching 盯屏 on must then say why nothing can be
  // sampled, not quietly sample through the other backend under a WGC label.
  //
  // The probe is made unavailable with env overrides (a temp path that does not
  // exist), so the bundled components can never be picked up by accident and
  // the test never spawns PowerShell.
  const missingRoot = join(tmpdir(), 'dsh-wgc-missing-' + process.pid + '-' + Date.now())
  const envKeys = ['DSH_GAME_COMPANION_WGC_SCRIPT', 'DSH_GAME_COMPANION_WGC_DLL', 'DSH_GAME_COMPANION_WGC_RUNTIME_DIR']
  const previous = envKeys.map((key) => [key, process.env[key]])
  process.env.DSH_GAME_COMPANION_WGC_SCRIPT = join(missingRoot, 'wgc-capture.ps1')
  process.env.DSH_GAME_COMPANION_WGC_DLL = join(missingRoot, 'WgcPs.dll')
  process.env.DSH_GAME_COMPANION_WGC_RUNTIME_DIR = join(missingRoot, 'stage')
  t.after(() => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  let bitbltStarts = 0
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { return this })
  t.mock.method(CaptureAgent.prototype, 'start', async function () { bitbltStarts += 1; return {} })
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  // A regression in the gate must fail the test, not launch a real capture host.
  t.mock.method(WgcAgent.prototype, 'start', async () => { throw new Error('WGC start must not run without components') })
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
    assert.match(on.value.error, /缺少窗口采集脚本/u)
    assert.doesNotMatch(on.value.error, /native_unavailable/u)
    assert.equal(bitbltStarts, 0, 'a blocked WGC watch must not fall back to the BitBlt agent')
    const off = await reply(toggle, 'POST', { enabled: false })
    assert.equal(off.value.running, false)
    assert.equal(off.value.capture.status, 'idle')
    assert.equal(off.value.capture.backend, '')
  } finally {
    host.cleanup()
  }
})

test('a legacy pet config still reads off with the standalone defaults', async (t) => {
  const host = harness(t, { captureMode: 'screen' })
  try {
    assert.equal(host.store.petBackend, undefined)
    const status = await host.config.execute({ action: 'status' })
    assert.equal(status.values.petBackend, 'off')
    assert.equal(status.values.standalonePort, 17890)
    assert.equal(status.values.standaloneToken, '')
  } finally {
    host.cleanup()
  }
})

test('petBackend accepts all four values and keeps standalone settings independent', async (t) => {
  const host = harness(t, { captureMode: 'screen' })
  try {
    for (const kind of ['dsh-pet', 'webhook', 'standalone', 'off']) {
      const written = await host.config.execute({ action: 'set', petBackend: kind })
      assert.equal(written.values.petBackend, kind)
      assert.equal(host.store.petBackend, kind)
    }
    const withStandalone = await host.config.execute({ action: 'set', petBackend: 'standalone', standalonePort: 19000, standaloneToken: 'a'.repeat(48) })
    assert.equal(withStandalone.values.petBackend, 'standalone')
    assert.equal(withStandalone.values.standalonePort, 19000)
    assert.equal(withStandalone.values.standaloneToken, 'a'.repeat(48))
    // Changing only the port/token must not move petBackend, and vice versa.
    const portOnly = await host.config.execute({ action: 'set', standalonePort: 19001 })
    assert.equal(portOnly.values.petBackend, 'standalone')
    assert.equal(portOnly.values.standalonePort, 19001)
    assert.equal(portOnly.values.standaloneToken, 'a'.repeat(48))
    const backendOnly = await host.config.execute({ action: 'set', petBackend: 'webhook' })
    assert.equal(backendOnly.values.petBackend, 'webhook')
    assert.equal(backendOnly.values.standalonePort, 19001)
    assert.equal(backendOnly.values.standaloneToken, 'a'.repeat(48))
    const echoed = await host.config.execute({ action: 'status' })
    assert.equal(echoed.values.petBackend, 'webhook')
    assert.equal(echoed.values.standalonePort, 19001)
    assert.equal(echoed.values.standaloneToken, 'a'.repeat(48))
  } finally {
    host.cleanup()
  }
})

test('illegal petBackend / standalonePort / standaloneToken are rejected with readable errors', async (t) => {
  const host = harness(t, { captureMode: 'screen', petBackend: 'dsh-pet' })
  try {
    await assert.rejects(
      host.config.execute({ action: 'set', petBackend: 'standalone-pet' }),
      /petBackend 不合法：需要 off \/ dsh-pet \/ webhook \/ standalone/u,
    )
    for (const value of [80, 70000, 17890.5, 'abc']) {
      await assert.rejects(
        host.config.execute({ action: 'set', standalonePort: value }),
        /standalonePort 不合法：需要 1024–65535 的整数/u,
      )
    }
    await assert.rejects(
      host.config.execute({ action: 'set', standaloneToken: 123 }),
      /standaloneToken 不合法：需要字符串/u,
    )
    await assert.rejects(
      host.config.execute({ action: 'set', standaloneToken: 'x'.repeat(300) }),
      /standaloneToken 过长/u,
    )
    assert.equal(host.store.petBackend, 'dsh-pet', 'rejected writes must not change the store')
    assert.equal(host.writes.length, 0)
  } finally {
    host.cleanup()
  }
})

test('minGapMs is configurable, clamped, and reported as the frame throttle', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge' })
  try {
    const statusBefore = await host.config.execute({ action: 'status' })
    assert.equal(statusBefore.values.minGapMs, 3000, 'default cadence cap is 3 s')

    const written = await host.config.execute({ action: 'set', minGapMs: 800 })
    assert.equal(written.applied, true)
    assert.equal(written.values.minGapMs, 800)
    assert.equal(host.store.minGapMs, 800, 'the live config row carries the new value')
    assert.deepEqual(host.writes.at(-1), ['minGapMs'])

    const clampedLow = await host.config.execute({ action: 'set', minGapMs: -5 })
    assert.equal(clampedLow.values.minGapMs, 0, '0 means no minimum gap')
    const clampedHigh = await host.config.execute({ action: 'set', minGapMs: 999999 })
    assert.equal(clampedHigh.values.minGapMs, 600000)

    const echoed = await host.config.execute({ action: 'status' })
    assert.equal(echoed.values.minGapMs, 600000)
  } finally {
    host.cleanup()
  }
})
test('sampling and delivery switches expose their intended defaults', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge' })
  try {
    const before = await host.config.execute({ action: 'status' })
    assert.equal(before.values.sheetColumnsPolicy, 'legibility', 'two-column readability is the default')
    assert.deepEqual(
      [before.values.wakeSheet, before.values.screenProbeAgent, before.values.requireLook],
      [false, true, false],
      'screen capture defaults to its persistent agent; wake experiments are opt-in',
    )

    const on = await host.config.execute({
      action: 'set',
      wakeSheet: true,
      screenProbeAgent: true,
      requireLook: true,
      sheetColumnsPolicy: 'legibility',
    })
    assert.equal(on.applied, true)
    assert.equal(on.values.wakeSheet, true)
    assert.equal(on.values.screenProbeAgent, true)
    assert.equal(on.values.requireLook, true)
    assert.equal(on.values.sheetColumnsPolicy, 'legibility')
    assert.equal(host.store.wakeSheet, true, 'the live config row carries the value')
    assert.equal(host.writes.at(-1).length, 4, 'one write carrying the four switches')

    await assert.rejects(
      () => host.config.execute({ action: 'set', sheetColumnsPolicy: 'biggest' }),
      /sheetColumnsPolicy 不合法/,
      'a typo must be rejected, not stored as a silent default',
    )

    const back = await host.config.execute({
      action: 'set',
      wakeSheet: false,
      screenProbeAgent: false,
      requireLook: false,
      sheetColumnsPolicy: 'count',
    })
    assert.equal(back.values.wakeSheet, false)
    assert.equal(back.values.sheetColumnsPolicy, 'count')
  } finally {
    host.cleanup()
  }
})
test('retention status and endpoint use the same updated gap and disk estimate', async (t) => {
  const host = harness(t, { captureMode: 'window', retentionPreset: '15m', keepFrames: 77, minGapMs: 800 })
  try {
    const status = await host.config.execute({ action: 'status' })
    assert.equal(status.values.keepFrames, 500)
    assert.equal(status.values.frameHistory, 500)
    assert.equal(status.values.frameDisk.plannedFrameSeconds, 1.8)
    assert.ok(status.values.frameDisk.estimatedRingBytes > 0)
    const response = await reply(host.routes.get('/dsh-game-companion/retention'), 'GET')
    assert.equal(response.status, 200)
    assert.equal(response.value.plans['15m'].keepFrames, 500)
    assert.equal(response.value.frameDisk.estimatedRingBytes, status.values.frameDisk.estimatedRingBytes)
    assert.equal(host.store.keepFrames, 77)
    const custom = await host.config.execute({ action: 'set', retentionPreset: 'custom' })
    assert.equal(custom.values.keepFrames, 77)
  } finally {
    host.cleanup()
  }
})

test('the small-VLM timeout is configurable, clamped and reported', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge' })
  try {
    const before = await host.config.execute({ action: 'status' })
    assert.equal(before.values.visionVlmTimeoutMs, 12000, 'the shipped default is 12 s, not the module 4 s that timed out 129/129')

    const raised = await host.config.execute({ action: 'set', visionVlmTimeoutMs: 20000 })
    assert.equal(raised.values.visionVlmTimeoutMs, 20000)
    assert.equal(host.store.visionVlmTimeoutMs, 20000, 'the live config row carries the value')

    const low = await host.config.execute({ action: 'set', visionVlmTimeoutMs: 10 })
    assert.equal(low.values.visionVlmTimeoutMs, 1000, 'a sub-second budget is clamped up, never stored')
    const high = await host.config.execute({ action: 'set', visionVlmTimeoutMs: 999999 })
    assert.equal(high.values.visionVlmTimeoutMs, 60000)
  } finally {
    host.cleanup()
  }
})

test('the tone layer is opt-in and only accepts the two documented strengths', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge' })
  try {
    const before = await host.config.execute({ action: 'status' })
    assert.equal(before.values.toneEnabled, false, '人味默认关')
    assert.equal(before.values.toneStrength, 'light')

    const on = await host.config.execute({ action: 'set', toneEnabled: true })
    assert.equal(on.values.toneEnabled, true)
    assert.equal(host.store.toneEnabled, true, 'the live config row carries the value')

    const normal = await host.config.execute({ action: 'set', toneStrength: 'normal' })
    assert.equal(normal.values.toneStrength, 'normal')
    assert.deepEqual(host.writes.at(-1), ['toneStrength'], '写法只动这一个键')

    // 认不出的档位不写入，也不能被当成一个空 patch 悄悄成功。
    await assert.rejects(
      host.config.execute({ action: 'set', toneStrength: 'max' }),
      /nothing to set/,
      'max 不在气泡档位里，必须报错而不是静默存储',
    )
    assert.equal(host.store.toneStrength, 'normal', '值保持原样')
  } finally {
    host.cleanup()
  }
})

test('the status reports attempts next to successes, so "never called" is distinguishable', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge' })
  try {
    const status = await host.config.execute({ action: 'status' })
    assert.deepEqual(
      [status.values.visionCalls, status.values.visionStatsOk, status.values.visionStatsTimeout, status.values.visionStatsSkipped],
      [0, 0, 0, 0],
      'a fresh session reports four zeroes, not a missing field',
    )
    assert.equal(status.values.visionLastError, '')
    assert.equal(status.values.sheetColumnsPolicy, 'legibility', 'the P0 switches are visible in the same payload')
  } finally {
    host.cleanup()
  }
})

test('OCR read range round-trips, defaults to the band and rejects a typo', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge' })
  try {
    // A legacy row has no field: status must report today's behaviour.
    assert.equal(host.store.ocrFrameMode, undefined, 'the fixture really is a legacy row')
    const before = await host.config.execute({ action: 'status' })
    assert.equal(before.values.ocrFrameMode, 'band')
    assert.equal(before.values.ocrFrameSweepSec, 20)
    assert.equal(before.values.ocrFrameDedupe, true)
    assert.equal(before.values.ocrFrameStats.mode, 'band')
    assert.equal(before.values.ocrFrameStats.passes, 0)

    const full = await host.config.execute({ action: 'set', ocrFrameMode: 'full', ocrFrameSweepSec: 40, ocrFrameDedupe: false })
    assert.equal(full.applied, true)
    assert.equal(full.values.ocrFrameMode, 'full')
    assert.equal(full.values.ocrFrameSweepSec, 40)
    assert.equal(full.values.ocrFrameDedupe, false)
    assert.deepEqual(host.writes.at(-1).sort(), ['ocrFrameDedupe', 'ocrFrameMode', 'ocrFrameSweepSec'])

    const change = await host.config.execute({ action: 'set', ocrFrameMode: 'change', ocrFrameSweepSec: 5000 })
    assert.equal(change.values.ocrFrameMode, 'change')
    assert.equal(change.values.ocrFrameSweepSec, 300, 'sweep is clamped to the schema maximum')

    // The status renderer is what a player actually sees; a mode it cannot
    // format would only fail in the UI, not in the JSON above.
    const rendered = host.config.output.render({ action: 'status' }, change)
      .map((part) => part.text || '').join('\n')
    assert.match(rendered, /文字读取：变化区域 · 补扫 300 秒 · 文字\+位置去重 关/)
    const bandRendered = host.config.output.render({ action: 'status' }, before)
      .map((part) => part.text || '').join('\n')
    assert.match(bandRendered, /文字读取：字幕条带（默认）/)

    await assert.rejects(
      host.config.execute({ action: 'set', ocrFrameMode: 'frame' }),
      /ocrFrameMode 不合法/,
      'a typo must fail loudly instead of silently keeping the band',
    )
    assert.equal(host.store.ocrFrameMode, 'change', 'a rejected value must not rewrite the row')
  } finally {
    host.cleanup()
  }
})

test('whole-picture cloud consent is opt-in, reported and clamped', async (t) => {
  const host = harness(t, {
    captureMode: 'window', processName: 'msedge',
    ocrEngine: 'deepseek-flash', ocrFrameMode: 'full',
  })
  const statusText = (value) => host.config.output.render({ action: 'status' }, value)
    .map((part) => part.text || '').join('\n')
  try {
    const before = await host.config.execute({ action: 'status' })
    assert.equal(before.values.ocrFrameCloudConsent, false, 'never on by default')
    assert.equal(before.values.ocrFrameCloudMaxPer10Min, 6)
    assert.match(statusText(before), /整帧上云未同意/)

    const on = await host.config.execute({ action: 'set', ocrFrameCloudConsent: true, ocrFrameCloudMaxPer10Min: 3 })
    assert.equal(on.applied, true)
    assert.equal(on.values.ocrFrameCloudConsent, true)
    assert.equal(on.values.ocrFrameCloudMaxPer10Min, 3)
    assert.match(statusText(on), /云端 DeepSeek 整帧（≤3 次\/10 分钟）/)

    const clamped = await host.config.execute({ action: 'set', ocrFrameCloudMaxPer10Min: 999 })
    assert.equal(clamped.values.ocrFrameCloudMaxPer10Min, 60)
    const unlimited = await host.config.execute({ action: 'set', ocrFrameCloudMaxPer10Min: 0 })
    assert.equal(unlimited.values.ocrFrameCloudMaxPer10Min, 0, '0 means unlimited, not a fallback')

    const off = await host.config.execute({ action: 'set', ocrFrameCloudConsent: false })
    assert.equal(off.values.ocrFrameCloudConsent, false)
    assert.match(statusText(off), /整帧上云未同意/, 'revoking consent returns to the band fallback')
    assert.equal(host.store.ocrFrameMode, 'full', 'revoking consent does not rewrite the read range')
  } finally {
    host.cleanup()
  }
})

test('Qwen cloud ASR reports DashScope defaults and key presence without exposing the key', async (t) => {
  const host = harness(t, { captureMode: 'window', processName: 'msedge', asrEngine: 'qwen-cloud' })
  try {
    const status = await host.config.execute({ action: 'status' })
    assert.equal(status.values.asrEngine, 'qwen-cloud')
    assert.equal(status.values.asrQwenCloudBaseUrl, 'https://maas.qianwenaiapi.com/api/v1')
    assert.equal(status.values.asrQwenCloudKeySet, false)
    assert.equal(status.values.asrQwenCloudKeySource, '')
    assert.equal(status.values.asrQwenCloudKeyRef, 'DASHSCOPE_API_KEY')
    assert.equal(status.values.asrQwenCloudModel, 'qwen-audio-3.1-asr-flash')
    const text = host.config.output.render({ action: 'status' }, status)
      .map((part) => part.text || '').join('\n')
    assert.match(text, /语音转写：千问云 ASR（qwen-audio-3\.1-asr-flash）/)
    assert.match(text, /API Key 未配置/)
    assert.match(text, /热词 0 个（即时热词）/)

    // The host this engine shipped with first must not survive as a saved value.
    host.store.asrQwenCloudBaseUrl = 'https://dashscope.aliyuncs.com/api/v1'
    assert.equal((await host.config.execute({ action: 'status' })).values.asrQwenCloudBaseUrl,
      'https://maas.qianwenaiapi.com/api/v1')
    delete host.store.asrQwenCloudBaseUrl

    // Legacy plaintext value: readable, but labelled as legacy and never echoed.
    host.store.asrQwenCloudApiKey = 'sk-secret-value'
    const legacy = await host.config.execute({ action: 'status' })
    assert.equal(legacy.values.asrQwenCloudKeySet, true)
    assert.equal(legacy.values.asrQwenCloudKeySource, 'config')
    assert.ok(!JSON.stringify(legacy.values).includes('sk-secret-value'), 'the key must not appear in status values')
    assert.match(host.config.output.render({ action: 'status' }, legacy)
      .map((part) => part.text || '').join('\n'), /旧版配置内明文/)
    host.store.asrQwenCloudApiKey = ''

    // A key saved in the DSH credential store is reported as stored, still without the value.
    const credential = {
      value: 'sk-credential-value',
      describe: async () => ({ configured: true, source: 'file', writable: true }),
      resolve: async () => ({ value: 'sk-credential-value', source: 'file' }),
    }
    host.store.__credentials = credential
    const stored = await host.config.execute({ action: 'status' })
    assert.equal(stored.values.asrQwenCloudKeySet, true)
    assert.equal(stored.values.asrQwenCloudKeyStored, true)
    assert.equal(stored.values.asrQwenCloudKeySource, 'credential')
    assert.equal(stored.values.asrQwenCloudKeyWritable, true)
    assert.ok(!JSON.stringify(stored.values).includes('sk-credential-value'))
    assert.match(host.config.output.render({ action: 'status' }, stored)
      .map((part) => part.text || '').join('\n'), /已存 DSH 凭据库/)
  } finally {
    host.cleanup()
  }
})

test('the qwen-key route stores into the DSH credential store and clears the legacy plaintext', async (t) => {
  const host = harness(t, { asrEngine: 'qwen-cloud', asrQwenCloudApiKey: 'sk-old-plaintext' })
  const stored = { value: undefined, sets: [], unsets: [] }
  host.store.__credentials = {
    describe: async () => stored.value === undefined
      ? { configured: false, writable: true }
      : { configured: true, source: 'file', writable: true },
    resolve: async () => stored.value === undefined ? undefined : { value: stored.value, source: 'file' },
    set: async (ref, value) => { stored.sets.push([ref, value]); stored.value = value },
    unset: async (ref) => { stored.unsets.push(ref); stored.value = undefined },
  }
  try {
    const route = host.routes.get('/dsh-game-companion/qwen-key')
    assert.ok(route, 'the qwen-key route is registered')
    const saved = await reply(route, 'POST', { action: 'save', key: 'sk-new-stored' })
    assert.equal(saved.status, 200)
    assert.equal(saved.value.ok, true)
    assert.equal(saved.value.configured, true)
    assert.equal(saved.value.source, 'file')
    assert.deepEqual(stored.sets, [['DASHSCOPE_API_KEY', 'sk-new-stored']])
    assert.equal(host.store.asrQwenCloudApiKey, '', 'the legacy plaintext copy is cleared')
    assert.ok(!JSON.stringify(saved.value).includes('sk-new-stored'), 'the route never echoes the key')

    const cleared = await reply(route, 'POST', { action: 'clear' })
    assert.equal(cleared.status, 200)
    assert.equal(cleared.value.ok, true)
    assert.equal(cleared.value.configured, false)
    assert.deepEqual(stored.unsets, ['DASHSCOPE_API_KEY'])

    const bad = await reply(route, 'POST', { action: 'save', key: 'short' })
    assert.equal(bad.status, 400)
    assert.equal(bad.value.ok, false)
    assert.deepEqual(stored.sets.length, 1, 'a malformed key is not stored')
  } finally {
    host.cleanup()
  }
})
