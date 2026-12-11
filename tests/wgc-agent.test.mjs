import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { classifyChange } from '../lib/change-classify.js'
import { createWgcAgent, WgcAgent } from '../lib/wgc-agent.js'

/** A child whose streams the test drives, so protocol behaviour is deterministic. */
class FakeChild extends EventEmitter {
  constructor() {
    super()
    this.stdout = new PassThrough()
    this.stderr = new PassThrough()
    this.stdin = new PassThrough()
    this.stdin.setEncoding('utf8')
    this.killed = false
    this.received = []
    this.stdinBuffer = ''
    this.stdin.on('data', (chunk) => {
      this.stdinBuffer += chunk
      let index = this.stdinBuffer.indexOf('\n')
      while (index !== -1) {
        const line = this.stdinBuffer.slice(0, index).trim()
        this.stdinBuffer = this.stdinBuffer.slice(index + 1)
        if (line !== '') this.received.push(JSON.parse(line))
        index = this.stdinBuffer.indexOf('\n')
      }
    })
  }
  kill() { this.killed = true }
  emitLine(value) { this.stdout.write(typeof value === 'string' ? value : JSON.stringify(value) + '\n') }
}

function makeAgent(overrides = {}) {
  const child = new FakeChild()
  const calls = { spawns: [], prepares: 0 }
  const agent = new WgcAgent({
    command: 'powershell.exe',
    args: ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\plugin\\lib\\wgc-capture.ps1'],
    scriptPath: '',
    dllPath: 'C:\\plugin\\lib\\native\\wgc\\WgcPs.dll',
    platform: 'win32',
    startupTimeoutMs: 2000,
    statusWaitMs: 300,
    commandTimeoutMs: 2000,
    prepareRuntime: async () => {
      calls.prepares += 1
      return { ok: true, path: 'C:\\stage\\WgcPs.dll' }
    },
    spawnImpl: (command, args, options) => {
      calls.spawns.push({ command, args, options })
      return child
    },
    ...overrides,
  })
  return { agent, child, calls }
}

const READY = {
  ev: 'ready', protocol: 'wgc-jsonl/1', backend: 'wgc', hwnd: 42, pid: 7, thread: 0,
  title: 'Fake Game', proc: 'fake.exe', w: 320, h: 180,
}
const STATUS_OK = {
  ev: 'captureStatus', captureStatus: 'ok', captureReason: '', backend: 'wgc', sourceMode: 'window',
  hwnd: 42, pid: 7, title: 'Fake Game', proc: 'fake.exe', sampledAt: 1000,
}

/** Start the fake host and let the spawned child answer ready + status. */
async function startFake(overrides = {}, startOptions = {}) {
  const context = makeAgent(overrides)
  const starting = context.agent.start({ mode: 'window', windowTitle: 'Fake Game', processName: 'fake.exe', fps: 5, ...startOptions })
  await new Promise((resolve) => setImmediate(resolve))
  context.child.emitLine(READY)
  context.child.emitLine(STATUS_OK)
  context.started = await starting
  return context
}

test('raw frames opt in only on a non-preview session, isolate errors and stop synchronously', async () => {
  for (const start of [{}, { preview: true, rawFrameDir: 'ring' }]) {
    const { agent, calls, child } = await startFake({}, start)
    assert.ok(!calls.spawns[0].args.includes('-RawFrameConfig'))
    let count = 0
    agent.onRawFrame(() => count++)
    child.emitLine({ ev: 'rawframe' })
    assert.equal(count, 0)
    await agent.dispose({ force: true })
  }
  const { agent, calls, child } = await startFake({}, { rawFrameDir: 'ring', rawFrameMaxW: 999, rawFrameFps: 5,
    rawFrameRect: '0.2,0.1,0.5,0.8', mask: [{ proc: 'mail' }], cropRev: 3 })
  const args = calls.spawns[0].args
  const cfg = JSON.parse(Buffer.from(args[args.indexOf('-RawFrameConfig') + 1], 'base64'))
  assert.equal(cfg.maxW, 480)
  assert.equal(cfg.rect.mode, 'fraction')
  assert.deepEqual(cfg.mask, [{ proc: 'mail' }])
  assert.equal(cfg.cropRev, 3)
  assert.match(cfg.dir, /wgc-[0-9a-f-]{36}$/)
  const seen = []
  agent.onRawFrame(() => { throw new Error('bad consumer') })
  const off = agent.onRawFrame(line => seen.push(line.ev))
  child.emitLine({ ev: 'rawframe' }); child.emitLine({ ev: 'rawframe-error' })
  off(); child.emitLine({ ev: 'rawframe' })
  agent.onRawFrame(line => seen.push(line.ev))
  const stop = agent.stop(); child.emitLine({ ev: 'rawframe' })
  await new Promise(resolve => setImmediate(resolve))
  child.emitLine({ ev: 'ok', id: child.received.at(-1).id }); await stop
  child.emitLine({ ev: 'rawframe' })
  assert.deepEqual(seen, ['rawframe', 'rawframe-error'])
})

test('ensure stages the DLL but does not spawn the host', async () => {
  const { agent, calls } = makeAgent()
  await agent.ensure()
  assert.equal(calls.prepares, 1)
  assert.equal(calls.spawns.length, 0, 'ensure is preparation only')
  assert.equal(agent.runtimeDll, 'C:\\stage\\WgcPs.dll')
  assert.equal(agent.prepared, true)
})

test('a missing script fails ensure with script_missing and no preparation', async () => {
  let prepared = 0
  const agent = new WgcAgent({
    command: 'node',
    args: ['fake-helper.mjs'],
    scriptPath: 'C:\\plugin\\lib\\wgc-capture.ps1',
    platform: 'win32',
    existsImpl: () => false,
    prepareRuntime: async () => {
      prepared += 1
      return { ok: true, path: 'C:\\stage\\WgcPs.dll' }
    },
  })
  await assert.rejects(agent.ensure(), (error) => error.code === 'script_missing' && /缺少窗口采集脚本/u.test(error.message))
  assert.equal(prepared, 0)
})

test('a staging failure surfaces its readable reason from ensure', async () => {
  const agent = new WgcAgent({
    command: 'node',
    args: ['fake-helper.mjs'],
    scriptPath: '',
    platform: 'win32',
    prepareRuntime: async () => ({ ok: false, code: 'copy_failed', reason: '复制窗口采集组件失败：EACCES' }),
  })
  await assert.rejects(agent.ensure(), (error) => error.code === 'copy_failed' && /EACCES/u.test(error.message))
})

test('start spawns the PowerShell host with the agreed command line', async () => {
  const context = await startFake()
  const { calls, started } = context
  assert.equal(calls.spawns.length, 1)
  assert.equal(calls.spawns[0].command, 'powershell.exe')
  // The delivered CLI takes -Hwnd OR -Title/-Proc: with a title/process match
  // no handle is passed and the script finds the window itself.
  assert.deepEqual(calls.spawns[0].args.slice(-8), [
    '-Title', 'Fake Game', '-Proc', 'fake.exe', '-Fps', '5', '-Dll', 'C:\\stage\\WgcPs.dll',
  ])
  assert.equal(calls.spawns[0].args.includes('-Duration'), false, 'no -Duration keeps the host resident')
  assert.equal(started.ok, true)
  assert.equal(started.backend, 'wgc')
  assert.equal(started.sourceMode, 'window')
  assert.equal(started.captureStatus, 'ok')
  assert.equal(started.hwnd, 42)
  assert.equal(started.w, 320)
  assert.equal(started.h, 180)
})

test('start passes a known hwnd through and refuses screen mode before spawning', async () => {
  const context = makeAgent()
  await assert.rejects(
    context.agent.start({ mode: 'screen', hwnd: 42 }),
    /only supports the window range/u,
  )
  assert.equal(context.calls.spawns.length, 0)

  const starting = context.agent.start({ mode: 'window', hwnd: 4242, fps: 3 })
  await new Promise((resolve) => setImmediate(resolve))
  context.child.emitLine(READY)
  context.child.emitLine(STATUS_OK)
  await starting
  assert.deepEqual(context.calls.spawns[0].args.slice(-6), [
    '-Hwnd', '4242', '-Fps', '3', '-Dll', 'C:\\stage\\WgcPs.dll',
  ])
  assert.equal(context.calls.spawns[0].args.includes('-Title'), false, 'a known handle must not also carry a title match')
})

test('a host that never reports a status yields an explicit status_timeout', async () => {
  const context = makeAgent({ statusWaitMs: 40 })
  const starting = context.agent.start({ mode: 'window', windowTitle: 'Fake Game', fps: 5 })
  await new Promise((resolve) => setImmediate(resolve))
  context.child.emitLine(READY)
  const started = await starting
  assert.equal(started.captureStatus, 'error')
  assert.equal(started.captureReason, 'status_timeout')
})

const FRAME_IDENTITY = { backend: 'wgc', sourceMode: 'window', hwnd: 42, pid: 7, title: 'Fake Game', proc: 'fake.exe' }
const round3 = (value) => Math.round(Number(value) * 1000) / 1000

/** 336 [r,g,b] cells, the delivered 24x14 grid; overrides are cell index -> cell. */
function makeGrid(overrides = {}) {
  const cells = []
  for (let index = 0; index < 24 * 14; index += 1) {
    cells.push(overrides[index] ? [...overrides[index]] : [10, 20, 30])
  }
  return cells
}

test('frames without a grid fall back to the mean/hash approximation', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 482, h: 379, mean: [10, 20, 30], hash: 'H1', ...FRAME_IDENTITY, sampledAt: 1100 })
  context.child.emitLine({ ev: 'frame', seq: 2, t: 1200, w: 482, h: 379, mean: [10, 20, 30], hash: 'H1', ...FRAME_IDENTITY, sampledAt: 1200 })
  context.child.emitLine({ ev: 'frame', seq: 3, t: 1300, w: 482, h: 379, mean: [12, 20, 30], hash: 'H2', ...FRAME_IDENTITY, sampledAt: 1300 })
  context.child.emitLine({ ev: 'frame', seq: 4, t: 1400, w: 482, h: 379, mean: [200, 20, 30], hash: 'H3', ...FRAME_IDENTITY, sampledAt: 1400 })
  assert.equal(frames.length, 4)
  assert.equal(frames[0].i, 1)
  assert.equal(frames[0].sampledAt, 1100)
  assert.equal(frames[0].diff, 1, 'the first sample is a full change, like BitBlt')
  assert.equal(frames[0].back, 1)
  assert.equal(frames[0].captureStatus, 'ok', 'the current capture status is attached')
  assert.equal(frames[0].backend, 'wgc')
  assert.equal(frames[0].sourceMode, 'window')
  assert.equal(frames[0].hwnd, 42)
  assert.equal(frames[0].rows, null, 'no grid means no row profile')
  assert.equal(frames[1].diff, 0, 'an unchanged hash is no change even when the frame is re-sent')
  assert.equal(frames[1].back, 1, 'there is no frame two samples back yet')
  assert.equal(frames[2].diff, 0.05, 'a changed hash with a small mean delta takes the local-change floor')
  assert.equal(frames[2].back, 0.05, 'two-sample comparison uses the same floor')
  assert.equal(round3(frames[3].diff), round3(188 / 255), 'a large mean delta scales the magnitude')
  assert.equal(round3(frames[3].back), round3(190 / 255))
})

test('a hash that returns to the previous grid marks the middle frame as a flash candidate', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 482, h: 379, mean: [10, 20, 30], hash: 'A', ...FRAME_IDENTITY, sampledAt: 1100 })
  context.child.emitLine({ ev: 'frame', seq: 2, t: 1200, w: 482, h: 379, mean: [250, 250, 250], hash: 'B', ...FRAME_IDENTITY, sampledAt: 1200 })
  context.child.emitLine({ ev: 'frame', seq: 3, t: 1300, w: 482, h: 379, mean: [10, 20, 30], hash: 'A', ...FRAME_IDENTITY, sampledAt: 1300 })
  assert.equal(frames[2].back, 0, 'the identical grid two samples back is what a flash returns to')
  assert.ok(frames[2].diff > 0.5, 'the intervening white frame still reads as a large change')
})

test('a grid change confined to the dialogue band classifies as overlay', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  const baseline = makeGrid()
  // Two cells in row 10 (inside the default 0.55-0.90 band of 14 rows).
  const subtitle = makeGrid({
    [10 * 24 + 3]: [250, 20, 30],
    [10 * 24 + 4]: [250, 20, 30],
  })
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 482, h: 379, mean: [10, 20, 30], hash: 'G1', grid: baseline, ...FRAME_IDENTITY, sampledAt: 1100 })
  context.child.emitLine({ ev: 'frame', seq: 2, t: 1200, w: 482, h: 379, mean: [11, 20, 30], hash: 'G2', grid: subtitle, ...FRAME_IDENTITY, sampledAt: 1200 })
  const first = frames[0]
  const second = frames[1]
  assert.equal(first.diff, 1, 'the first grid sample is a full change like BitBlt')
  assert.deepEqual(first.rows, new Array(14).fill(0))
  assert.equal(second.rows.length, 14)
  assert.equal(second.rows[10], 2, 'only the band row has changed cells')
  assert.equal(second.cols, 24)
  assert.equal(second.diff, 0.006, '2 changed cells out of 336')
  assert.equal(second.back, 1, 'still no frame two samples back')
  const change = classifyChange({
    ratio: second.diff,
    rowCounts: second.rows,
    cols: second.cols,
    rows: second.rows.length,
    bandTop: 0.55,
    bandBottom: 0.9,
    back: second.back,
  })
  assert.equal(change.kind, 'overlay')
})

test('a full-frame grid change classifies as cut', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  const baseline = makeGrid()
  const scene = makeGrid(Object.fromEntries(Array.from({ length: 24 * 14 }, (_, index) => [index, [250, 250, 250]])))
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 482, h: 379, mean: [10, 20, 30], hash: 'C1', grid: baseline, ...FRAME_IDENTITY, sampledAt: 1100 })
  context.child.emitLine({ ev: 'frame', seq: 2, t: 1200, w: 482, h: 379, mean: [250, 250, 250], hash: 'C2', grid: scene, ...FRAME_IDENTITY, sampledAt: 1200 })
  const second = frames[1]
  assert.equal(second.diff, 1, 'every cell changed')
  assert.deepEqual(second.rows, new Array(14).fill(24))
  const change = classifyChange({
    ratio: second.diff,
    rowCounts: second.rows,
    cols: second.cols,
    rows: second.rows.length,
    bandTop: 0.55,
    bandBottom: 0.9,
    back: second.back,
  })
  assert.equal(change.kind, 'cut')
})

test('a frame follows the host title and pid refresh', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 482, h: 379, mean: [10, 20, 30], hash: 'T1', ...FRAME_IDENTITY, sampledAt: 1100 })
  context.child.emitLine({
    ev: 'frame', seq: 2, t: 1200, w: 482, h: 379, mean: [10, 20, 30], hash: 'T1',
    backend: 'wgc', sourceMode: 'window', hwnd: 42, pid: 99, title: 'Fake Game RENAMED', proc: 'fake.exe', sampledAt: 1200,
  })
  assert.equal(frames[0].title, 'Fake Game')
  assert.equal(frames[1].title, 'Fake Game RENAMED')
  assert.equal(frames[1].pid, 99)
})

test('save sends the contract command and annotates the reply with provenance', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 482, h: 379, mean: [10, 20, 30], hash: 'H1', ...FRAME_IDENTITY, sampledAt: 1100 })
  const saving = context.agent.save('C:\\tmp\\frame.png', 640, false, { rect: [0, 0, 10, 10], sampleId: 9 })
  await new Promise((resolve) => setImmediate(resolve))
  const command = context.child.received[0]
  assert.equal(command.cmd, 'save')
  assert.equal(command.path, 'C:\\tmp\\frame.png')
  assert.equal(command.maxWidth, 640)
  assert.equal(command.crop, true, 'the delivered SavePng only applies a rect when crop is true')
  assert.deepEqual(command.rect, [0, 0, 10, 10])
  assert.equal(command.sampleId, 9)
  context.child.emitLine({ id: command.id, ev: 'ok', bytes: 1234, w: 320, h: 180, sampleId: 9 })
  const saved = await saving
  assert.equal(saved.ok, true)
  assert.equal(saved.bytes, 1234)
  assert.equal(saved.backend, 'wgc')
  assert.equal(saved.sourceMode, 'window')
  assert.equal(saved.captureStatus, 'ok')
  assert.equal(saved.sampledAt, 1100)
  assert.equal(saved.hwnd, 42)
  assert.equal(saved.title, 'Fake Game')
})

test('saveBand converts band fractions into a pixel rect from the reported size', async () => {
  const context = await startFake()
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 320, h: 180, mean: [10, 20, 30], hash: 'H1', ...FRAME_IDENTITY, sampledAt: 1100 })
  const saving = context.agent.saveBand('C:\\tmp\\band.png', { top: 0.5, bottom: 1, maxWidth: 1280 })
  await new Promise((resolve) => setImmediate(resolve))
  const command = context.child.received[0]
  assert.equal(command.cmd, 'save')
  assert.deepEqual(command.rect, [0, 90, 320, 90])
  assert.equal(command.maxWidth, 1280)
  context.child.emitLine({ id: command.id, ev: 'ok', bytes: 88, w: 320, h: 90 })
  const saved = await saving
  assert.equal(saved.ok, true)
  assert.equal(saved.captureStatus, 'ok')
  assert.equal(saved.sampledAt, 1100)
})

test('saveBand crops against the content-sized saved image', async () => {
  const context = await startFake()
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 604, h: 458, mean: [10, 20, 30], hash: 'H1', grid: makeGrid(), ...FRAME_IDENTITY, sampledAt: 1100 })
  const full = context.agent.save('C:\\tmp\\full.png', 640)
  await new Promise((resolve) => setImmediate(resolve))
  const fullCommand = context.child.received[0]
  assert.equal(fullCommand.rect, undefined)
  context.child.emitLine({ id: fullCommand.id, ev: 'ok', bytes: 6458, w: 604, h: 458 })
  const saved = await full
  // The delivered SavePng crops the surface to ContentSize: saved size == frame w/h.
  assert.equal(saved.w, 604)
  assert.equal(saved.h, 458)

  const band = context.agent.saveBand('C:\\tmp\\band2.png', { top: 0.5, bottom: 1, maxWidth: 1280 })
  await new Promise((resolve) => setImmediate(resolve))
  const bandCommand = context.child.received[1]
  assert.deepEqual(bandCommand.rect, [0, 229, 604, 229])
  context.child.emitLine({ id: bandCommand.id, ev: 'ok', bytes: 10, w: 604, h: 229 })
  await band
})

test('an error reply rejects only its own command', async () => {
  const context = await startFake()
  const first = context.agent.save('C:\\tmp\\a.png', 640)
  const second = context.agent.save('C:\\tmp\\b.png', 640)
  await new Promise((resolve) => setImmediate(resolve))
  const [commandA, commandB] = context.child.received
  context.child.emitLine({ id: commandA.id, ev: 'error', msg: 'sample replaced', code: 'sample_replaced' })
  context.child.emitLine({ id: commandB.id, ev: 'ok', bytes: 10, w: 1, h: 1 })
  await assert.rejects(first, (error) => error.captureReason === 'sample_replaced')
  assert.equal((await second).ok, true)
})

test('stop sends the stop command, releases the process and refuses later commands', async () => {
  const context = await startFake()
  const stopping = context.agent.stop()
  await new Promise((resolve) => setImmediate(resolve))
  const command = context.child.received.find((entry) => entry.cmd === 'stop')
  assert.ok(command, 'stop command missing')
  context.child.emitLine({ id: command.id, ev: 'ok', ok: true, stopped: true })
  const reply = await stopping
  assert.equal(reply.ok, true)
  assert.equal(context.child.killed, true)
  assert.equal(context.agent.child, null)
  await assert.rejects(context.agent.save('C:\\tmp\\after.png', 640), /not running/u)
})

test('dispose stops the host and makes the instance unusable', async () => {
  const context = await startFake({ commandTimeoutMs: 100 })
  await context.agent.dispose()
  assert.equal(context.child.killed, true)
  await assert.rejects(context.agent.ensure(), /disposed/u)
})

test('the factory builds the PowerShell command line for production', () => {
  const agent = createWgcAgent({ scriptPath: 'C:\\plugin\\lib\\wgc-capture.ps1', dllPath: 'C:\\plugin\\lib\\native\\wgc\\WgcPs.dll' })
  assert.equal(agent.command, 'powershell.exe')
  assert.deepEqual(agent.baseArgs, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\plugin\\lib\\wgc-capture.ps1',
  ])
  assert.equal(agent.scriptPath, 'C:\\plugin\\lib\\wgc-capture.ps1')
  assert.equal(agent.dllPath, 'C:\\plugin\\lib\\native\\wgc\\WgcPs.dll')
})

test('a preview keeps selectors in one argument and force-dispose aborts pending native calls', async () => {
  const draft = { preview: true, proc: 'Game', title: '-特殊窗口', hwnd: 42, pid: 7, mask: [{ proc: 'pet' }] }
  const { agent, calls, child } = makeAgent()
  const start = agent.start(draft)
  await new Promise(resolve => setImmediate(resolve))
  const args = calls.spawns[0].args
  const position = args.indexOf('-PreviewWindow')
  assert.ok(position >= 0)
  assert.deepEqual(JSON.parse(Buffer.from(args[position + 1], 'base64').toString()), {
    title: draft.title, proc: draft.proc, hwnd: 42, pid: 7, mask: draft.mask,
  })
  await agent.dispose({ force: true })
  await assert.rejects(start, /stopped/)
  assert.equal(child.killed, true)
  const saving = await startFake({}, draft)
  const save = saving.agent.save('synthetic.png', 400, false, { sampleId: 1 })
  await new Promise(resolve => setImmediate(resolve))
  await saving.agent.dispose({ force: true })
  await assert.rejects(save, /stopped/)
  assert.equal(saving.child.killed, true)
})

test('the real spawn path speaks the JSONL protocol to a fake host', async () => {
  const helper = fileURLToPath(new URL('./helpers/wgc-fake-helper.mjs', import.meta.url))
  const agent = new WgcAgent({
    command: process.execPath,
    args: [helper],
    scriptPath: '',
    dllPath: 'C:\\plugin\\WgcPs.dll',
    platform: 'win32',
    startupTimeoutMs: 5000,
    statusWaitMs: 3000,
    commandTimeoutMs: 5000,
    prepareRuntime: async () => ({ ok: true, path: 'C:\\stage\\WgcPs.dll' }),
  })
  try {
    const started = await agent.start({ mode: 'window', windowTitle: 'Fake Game', processName: 'fake.exe', fps: 4 })
    assert.equal(started.captureStatus, 'ok')
    assert.equal(started.backend, 'wgc')
    assert.equal(started.sourceMode, 'window')
    assert.equal(started.hwnd, 4242)
    assert.equal(started.fakeArgs.title, 'Fake Game')
    assert.equal(started.fakeArgs.proc, 'fake.exe')
    assert.equal(started.fakeArgs.fps, 4)
    assert.equal(started.fakeArgs.dll, 'C:\\stage\\WgcPs.dll')

    const framePromise = new Promise((resolve) => { agent.onFrame(resolve) })
    await agent.send({ cmd: 'frame' })
    const frame = await framePromise
    assert.equal(frame.backend, 'wgc')
    assert.equal(frame.sourceMode, 'window')
    assert.equal(frame.captureStatus, 'ok')
    assert.equal(frame.i, 1)
    assert.ok(Number(frame.sampledAt) > 0)
    assert.equal(Array.isArray(frame.grid), true, 'the real grid survives parsing')
    assert.equal(frame.rows.length, 14, 'the grid produces a BitBlt-shaped row profile')
    assert.equal(frame.diff, 1, 'the first grid sample is a full change')

    const saved = await agent.save('C:\\tmp\\fake-frame.png', 640)
    assert.equal(saved.ok, true)
    assert.equal(saved.bytes, 1234)
    assert.equal(saved.captureStatus, 'ok')
  } finally {
    await agent.dispose()
  }
})


test('a slow fade that never crosses the pairwise threshold is recovered by the long baseline', async () => {
  // The 2026-12-07 《星期一》 run lost the first seconds of a black-to-lit
  // transition: each 125 ms sample moved every cell by a couple of levels, which
  // is under the per-channel tolerance, so the pairwise diff stayed 0 for as long
  // as the fade lasted. The long baseline compares with a sample from seconds ago.
  const context = await startFake({}, { longBaselineMs: 3000 })
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  let at = 1000
  for (let step = 0; step < 32; step += 1) {
    const level = 10 + step * 2
    const grid = makeGrid(Object.fromEntries(Array.from({ length: 24 * 14 }, (_, index) => [index, [level, level, level]])))
    context.child.emitLine({ ev: 'frame', seq: step + 1, t: at, w: 320, h: 180, mean: [level, level, level], hash: 'S' + step, grid, ...FRAME_IDENTITY, sampledAt: at })
    at += 125
  }
  const quiet = frames.filter((frame) => frame.diff === 0)
  assert.ok(quiet.length >= 20, 'the pairwise diff really stays quiet')
  const drifted = frames.filter((frame) => typeof frame.longDiff === 'number' && frame.longDiff > 0.9)
  assert.ok(drifted.length > 0, 'the long baseline sees the fade')
  assert.ok(drifted[0].longAgeMs >= 2900, 'the baseline sample is at least the configured age')
  assert.ok(drifted[0].longRows.length === 14, 'the long diff carries the same row profile')
})
