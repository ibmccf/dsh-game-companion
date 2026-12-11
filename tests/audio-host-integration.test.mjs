import assert from 'node:assert/strict'
import cp from 'node:child_process'
import { EventEmitter } from 'node:events'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import test from 'node:test'
import { CaptureAgent } from '../lib/agent-client.js'
import { apply } from '../index.js'

function request(handler, method, data) {
  return new Promise((resolve) => {
    const req = Object.assign(new EventEmitter(), { method, socket: { remoteAddress: '127.0.0.1' } })
    handler(req, { writeHead() {}, end(payload) { resolve(JSON.parse(payload)) } })
    if (data) { req.emit('data', JSON.stringify(data)); req.emit('end') }
  })
}

test('the Host retains all three ASR sources but only game can become story input', async (t) => {
  let native
  const frame = () => ({ captureStatus: 'ok', sourceMode: 'window', title: 'Fixture', proc: 'game',
    hwnd: 41, foreground: 41, pid: 31, w: 800, h: 600, sampleId: 1, sampledAt: Date.now() })
  t.mock.method(CaptureAgent.prototype, 'ensure', async function () { native = this; return this })
  t.mock.method(CaptureAgent.prototype, 'start', async () => frame())
  t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
  t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
  t.mock.method(cp, 'spawn', () => Object.assign(new EventEmitter(), { kill() {} }))
  syncBuiltinESMExports()
  let capturedAt = 0
  let transcriptBatchCount = 0
  const calls = []
  const channels = ['game', 'desktop', 'player']
  const textByChannel = { game: '这是隔离后的游戏对白', desktop: '这是桌面播放的通知', player: '这是玩家在说话' }
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    const path = new URL(url).pathname
    const body = options?.body ? JSON.parse(options.body) : null
    calls.push({ path, body })
    if (path === '/health') return Response.json({ audioProtocol: 2 })
    if (path === '/devices') return Response.json({ loopback: [], input: [{ index: 7, name: 'CABLE Output' }], defaults: { input: 9 } })
    if (path === '/channels/start') return Response.json({ ok: true, results: channels.map((channel) => ({ ok: true, channel })) })
    if (path === '/events') return Response.json({ events: [], channels: channels.map((channel) => ({ channel, running: true })) })
    if (path === '/asr/events' && capturedAt && transcriptBatchCount++ === 0) return Response.json({ events: channels.map((channel, i) => ({
      id: i + 1, channel, t: capturedAt + 2 - i, captureStartMs: capturedAt + 2 - i,
      captureEndMs: capturedAt + 100 + 2 - i, confidence: 0.9, text: textByChannel[channel],
    })) })
    return Response.json({ ok: true, events: [] })
  })
  const routes = new Map(), tools = new Map(), unload = []
  const config = { captureMode: 'window', processName: 'game', ocrEngine: 'off', asrEngine: 'faster-whisper',
    decisionLog: false, memoryEnabled: false, autoNotify: false, trustAudioSource: true, gameMode: 'watch',
    // Test uses the production Host event path; no screen or audio device is opened.
    audioChannels: JSON.stringify([
      { channel: 'game', source: '7', deviceName: 'CABLE Output', confirmed: true, enabled: true },
      { channel: 'desktop', source: 'loopback', enabled: true },
      { channel: 'player', source: 'default', enabled: true },
    ]) }
  apply({ tools: { register: (value) => tools.set(value.name, value) }, systemPrompt: { section() {} }, on() {},
    effect(register) { unload.push(register()) }, inject(deps, run) {
      if (deps.includes('webServer')) run({ effect(fn) { fn() }, webServer: { register(route) { routes.set(route.path, route.handler) } } })
    } }, config)
  try {
    const toggle = routes.get('/dsh-game-companion/watch-toggle')
    await request(toggle, 'POST', { enabled: true })
    native.handleMessage(JSON.stringify({ ev: 'frame', ...frame(), i: 1, diff: 0 }))
    capturedAt = Date.now()
    assert.deepEqual(calls.find(({ path }) => path === '/asr/start').body.channels, channels)
    let heard = []
    for (let i = 0; i < 25 && heard.length === 0; i++) {
      await new Promise((done) => setTimeout(done, 100))
      const page = await tools.get('game_events').execute({ lastSec: 10 })
      heard = page.events.filter((event) => event.kind === 'speech')
    }
    assert.deepEqual(heard.map(({ channel, storyEligible, captureMethod }) => [channel, storyEligible, captureMethod]), [
      ['player', false, 'microphone'], ['desktop', false, 'endpoint-loopback'], ['game', true, 'virtual-input'],
    ])
    assert.deepEqual(heard.map(({ channel, text }) => text === textByChannel[channel]), [true, true, true])

    config.asrEngine = 'http-api'
    config.asrApiUrl = 'https://unused.example/v1/audio/transcriptions'
    config.audioChannels = JSON.stringify(JSON.parse(config.audioChannels).map((route) => ({ ...route, allowCloud: route.channel === 'desktop' })))
    await tools.get('game_audio').execute({ action: 'start' })
    assert.deepEqual(calls.filter(({ path }) => path === '/asr/start').at(-1).body.channels, ['desktop'])

    const count = calls.filter(({ path }) => path === '/asr/start').length
    config.audioChannels = JSON.stringify(JSON.parse(config.audioChannels).map((route) => ({ ...route, allowCloud: false })))
    await tools.get('game_audio').execute({ action: 'start' })
    assert.equal(calls.filter(({ path }) => path === '/asr/start').length, count)
    await request(toggle, 'POST', { enabled: false })
    assert.equal((await tools.get('game_audio').execute({ action: 'status' })).running, false)
  } finally {
    for (const off of unload) if (typeof off === 'function') off()
    t.mock.restoreAll()
    syncBuiltinESMExports()
  }
})

const eventually = async (predicate) => {
  const until = Date.now() + 4000
  while (Date.now() < until) {
    const value = await predicate()
    if (value) return value
    await new Promise((done) => setTimeout(done, 25))
  }
  assert.fail('Timed out waiting for audio binding')
}

test('window-only audio waits for verified HWND, rejects old results and rebinds without resetting ASR', { skip: process.platform !== 'win32' }, async (t) => {
  const root = await mkdtemp(join(tmpdir(), 'fgc-window-audio-host-'))
  const helper = join(root, 'WindowAudioProbe.dll')
  const envKey = 'DSH_GAME_COMPANION_WINDOW_AUDIO_HELPER'
  const previousHelper = process.env[envKey]
  const routes = new Map(), tools = new Map(), unload = []
  let native
  let currentGame = null
  let nextSpeech = []
  const starts = [], stops = [], asrStarts = []
  const blocked = () => ({ sourceMode: 'window', captureStatus: 'error', captureReason: 'not_found' })
  const target = (hwnd, pid) => ({ sourceMode: 'window', captureStatus: 'ok', hwnd, pid,
    title: 'Fixture', proc: 'game', w: 640, h: 360, sampledAt: Date.now() })
  let toggle
  try {
    await writeFile(helper, 'mock')
    process.env[envKey] = helper
    t.mock.method(CaptureAgent.prototype, 'ensure', async function () { native = this; return this })
    t.mock.method(CaptureAgent.prototype, 'start', async () => blocked())
    t.mock.method(CaptureAgent.prototype, 'stop', async () => ({}))
    t.mock.method(CaptureAgent.prototype, 'dispose', async () => {})
    t.mock.method(cp, 'spawn', (_python, args) => {
      const at = (flag) => args[args.indexOf(flag) + 1]
      assert.equal(at('--window-audio-helper'), helper)
      assert.ok(at('--window-audio-dotnet').toLowerCase().endsWith('dotnet.exe'))
      return Object.assign(new EventEmitter(), { kill() {} })
    })
    syncBuiltinESMExports()
    t.mock.method(globalThis, 'fetch', async (url, options) => {
      const path = new URL(url).pathname
      const body = options?.body ? JSON.parse(options.body) : null
      if (path === '/health') return Response.json({ audioProtocol: 2 })
      if (path === '/channels/start') {
        starts.push(body.channels)
        assert.equal(body.channels.length, 1)
        const [route] = body.channels
        currentGame = { ...route, running: true }
        return Response.json({ ok: true, results: [{ ...route, ok: true }] })
      }
      if (path === '/channels/stop') {
        stops.push(body?.channels || [])
        currentGame = null
      }
      if (path === '/asr/start') asrStarts.push(body.channels)
      if (path === '/events') return Response.json({ channels: currentGame ? [currentGame] : [], events: [] })
      if (path === '/asr/events') return Response.json({ events: nextSpeech.splice(0) })
      return Response.json({ ok: true })
    })
    apply({ tools: { register: (value) => tools.set(value.name, value) }, systemPrompt: { section() {} }, on() {},
      effect(register) { unload.push(register()) }, inject(deps, run) {
        if (deps.includes('webServer')) run({ effect(fn) { fn() }, webServer: { register(route) { routes.set(route.path, route.handler) } } })
      } }, { captureMode: 'window', processName: 'game', ocrEngine: 'off', asrEngine: 'faster-whisper',
      decisionLog: false, autoNotify: false, memoryEnabled: false, outDir: root,
      audioChannels: '[{"channel":"game","source":"window","enabled":true,"confirmed":true}]' })
    toggle = routes.get('/dsh-game-companion/watch-toggle')
    await request(toggle, 'POST', { enabled: true })
    const gameRoute = async () => (await tools.get('game_audio').execute({ action: 'status' })).routing?.routes[0]
    assert.equal((await gameRoute()).reason, 'window-target-pending')
    assert.deepEqual(starts, [])
    const status = (frame) => native.handleMessage(JSON.stringify({ ev: 'captureStatus', ...frame }))
    status(target(41, 31))
    const first = await eventually(async () => { const route = await gameRoute(); return route?.ready && route })
    assert.equal(first.hwnd, '0x29')
    status(blocked())
    assert.equal((await gameRoute()).ready, false)
    await eventually(() => currentGame === null)
    status(target(50, 32))
    const second = await eventually(async () => { const route = await gameRoute(); return route?.pid === 32 && route.ready && route })
    assert.notEqual(first.bindingId, second.bindingId)
    assert.deepEqual(starts.map(([row]) => [row.channel, row.source, row.hwnd, row.pid]), [['game', 'window', '0x29', 31], ['game', 'window', '0x32', 32]])
    assert.ok(stops.slice(1).every((rows) => rows.length === 1 && rows[0] === 'game'))
    assert.deepEqual(asrStarts, [['game']])
    const entry = (route, id, text) => ({ ...route, id, text, t: Date.now(), confidence: 0.95 })
    nextSpeech = [entry(first, 1, '旧绑定不应写入'), entry(second, 2, '新绑定的游戏台词')]
    const heard = await eventually(async () => {
      const page = await tools.get('game_events').execute({ lastSec: 10 })
      const speech = page.events.filter((event) => event.kind === 'speech')
      return speech.length && speech
    })
    assert.deepEqual(heard.map(({ text, captureMethod, storyEligible }) => [text, captureMethod, storyEligible]),
      [['新绑定的游戏台词', 'window-process-loopback', true]])
    await request(toggle, 'POST', { enabled: false })
    assert.equal((await tools.get('game_audio').execute({ action: 'status' })).running, false)
  } finally {
    for (const off of unload) if (typeof off === 'function') off()
    if (previousHelper === undefined) delete process.env[envKey]; else process.env[envKey] = previousHelper
    t.mock.restoreAll()
    syncBuiltinESMExports()
    await rm(root, { recursive: true, force: true })
  }
})
