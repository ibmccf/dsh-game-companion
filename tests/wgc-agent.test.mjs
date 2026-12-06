import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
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
    dllPath: 'C:\\plugin\\lib\\WgcInterop.dll',
    platform: 'win32',
    startupTimeoutMs: 2000,
    statusWaitMs: 300,
    commandTimeoutMs: 2000,
    grid: [4, 2],
    prepareRuntime: async () => {
      calls.prepares += 1
      return { ok: true, path: 'C:\\stage\\WgcInterop.dll' }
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

const grid = (cells) => cells

test('ensure stages the DLL but does not spawn the host', async () => {
  const { agent, calls } = makeAgent()
  await agent.ensure()
  assert.equal(calls.prepares, 1)
  assert.equal(calls.spawns.length, 0, 'ensure is preparation only')
  assert.equal(agent.runtimeDll, 'C:\\stage\\WgcInterop.dll')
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
      return { ok: true, path: 'C:\\stage\\WgcInterop.dll' }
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
  assert.deepEqual(calls.spawns[0].args.slice(-10), [
    '-Hwnd', '0', '-Title', 'Fake Game', '-Proc', 'fake.exe', '-Fps', '5', '-Dll', 'C:\\stage\\WgcInterop.dll',
  ])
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
  assert.deepEqual(context.calls.spawns[0].args.slice(-10), [
    '-Hwnd', '4242', '-Title', '', '-Proc', '', '-Fps', '3', '-Dll', 'C:\\stage\\WgcInterop.dll',
  ])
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

test('frames are normalized into the watch-loop shape and labelled WGC', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  const first = grid(['000000', '000000', '000000', '000000', '000000', '000000', '000000', '000000'])
  const second = grid(['ffffff', '000000', '000000', '000000', '000000', '000000', '000000', '000000'])
  const third = grid(['ffffff', 'ffffff', '000000', '000000', '000000', '000000', '000000', '000000'])
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 320, h: 180, mean: first, hash: 'h1' })
  context.child.emitLine({ ev: 'frame', seq: 2, t: 1200, w: 320, h: 180, mean: second, hash: 'h2' })
  context.child.emitLine({ ev: 'frame', seq: 3, t: 1300, w: 320, h: 180, mean: third, hash: 'h3' })
  assert.equal(frames.length, 3)
  assert.equal(frames[0].i, 1)
  assert.equal(frames[0].sampledAt, 1100)
  assert.equal(frames[0].diff, 0, 'the first frame has nothing to compare against')
  assert.equal(frames[0].captureStatus, 'ok', 'the current capture status is attached')
  assert.equal(frames[0].backend, 'wgc')
  assert.equal(frames[0].sourceMode, 'window')
  assert.equal(frames[0].hwnd, 42)
  assert.equal(frames[1].diff, 0.125, 'one of eight cells changed')
  assert.deepEqual(frames[1].rows, [1, 0], 'row profile uses the 4x2 grid')
  assert.equal(frames[1].cols, 4)
  assert.equal(frames[1].back, null, 'there is no frame two back yet')
  assert.equal(frames[2].diff, 0.125)
  assert.equal(frames[2].back, 0.25, 'frame 0 vs frame 2 changed two cells')
})

test('save sends the contract command and annotates the reply with provenance', async () => {
  const context = await startFake()
  const frames = []
  context.agent.onFrame((frame) => frames.push(frame))
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 320, h: 180, mean: ['000000', '000000', '000000', '000000', '000000', '000000', '000000', '000000'] })
  const saving = context.agent.save('C:\\tmp\\frame.png', 640, false, { rect: [0, 0, 10, 10], sampleId: 9 })
  await new Promise((resolve) => setImmediate(resolve))
  const command = context.child.received[0]
  assert.equal(command.cmd, 'save')
  assert.equal(command.path, 'C:\\tmp\\frame.png')
  assert.equal(command.maxWidth, 640)
  assert.equal(command.crop, false)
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
  context.child.emitLine({ ev: 'frame', seq: 1, t: 1100, w: 320, h: 180, mean: ['000000', '000000', '000000', '000000', '000000', '000000', '000000', '000000'] })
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
  const agent = createWgcAgent({ scriptPath: 'C:\\plugin\\lib\\wgc-capture.ps1', dllPath: 'C:\\plugin\\lib\\WgcInterop.dll' })
  assert.equal(agent.command, 'powershell.exe')
  assert.deepEqual(agent.baseArgs, [
    '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', 'C:\\plugin\\lib\\wgc-capture.ps1',
  ])
  assert.equal(agent.scriptPath, 'C:\\plugin\\lib\\wgc-capture.ps1')
  assert.equal(agent.dllPath, 'C:\\plugin\\lib\\WgcInterop.dll')
})

test('the real spawn path speaks the JSONL protocol to a fake host', async () => {
  const helper = fileURLToPath(new URL('./helpers/wgc-fake-helper.mjs', import.meta.url))
  const agent = new WgcAgent({
    command: process.execPath,
    args: [helper],
    scriptPath: '',
    dllPath: 'C:\\plugin\\WgcInterop.dll',
    platform: 'win32',
    startupTimeoutMs: 5000,
    statusWaitMs: 3000,
    commandTimeoutMs: 5000,
    prepareRuntime: async () => ({ ok: true, path: 'C:\\stage\\WgcInterop.dll' }),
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
    assert.equal(started.fakeArgs.dll, 'C:\\stage\\WgcInterop.dll')

    const framePromise = new Promise((resolve) => { agent.onFrame(resolve) })
    await agent.send({ cmd: 'frame' })
    const frame = await framePromise
    assert.equal(frame.backend, 'wgc')
    assert.equal(frame.sourceMode, 'window')
    assert.equal(frame.captureStatus, 'ok')
    assert.equal(frame.i, 1)
    assert.ok(Number(frame.sampledAt) > 0)

    const saved = await agent.save('C:\\tmp\\fake-frame.png', 640)
    assert.equal(saved.ok, true)
    assert.equal(saved.bytes, 1234)
    assert.equal(saved.captureStatus, 'ok')
  } finally {
    await agent.dispose()
  }
})
