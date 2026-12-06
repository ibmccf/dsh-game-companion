import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { test } from 'node:test'
import { PassThrough } from 'node:stream'
import { WgcAgent } from '../lib/wgc-agent.js'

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

function makeAgent(options = {}) {
  const child = new FakeChild()
  const agent = new WgcAgent({
    helperPath: 'C:\\fake\\wgc-helper.exe',
    hwnd: 4242,
    fps: 4,
    startupTimeoutMs: 2000,
    commandTimeoutMs: 2000,
    spawnImpl: () => child,
    ...options,
  })
  return { agent, child }
}

test('ensure waits for the ready event and reports the helper identity', async () => {
  const { agent, child } = makeAgent()
  const pending = agent.ensure()
  child.emitLine({ ev: 'ready', protocol: 'wgc-jsonl/1', hwnd: 4242, pid: 99, w: 640, h: 360, backend: 'wgc' })
  const ready = await pending
  assert.equal(ready.readyState.hwnd, 4242)
  assert.equal(ready.readyState.protocol, 'wgc-jsonl/1')
})

test('a frame split across chunks is reassembled once', async () => {
  const { agent, child } = makeAgent()
  const frames = []
  agent.onFrame((frame) => frames.push(frame))
  const pending = agent.ensure()
  child.emitLine({ ev: 'ready', hwnd: 4242 })
  await pending
  child.stdout.write('{"ev":"frame","seq":1,"w":6')
  child.stdout.write('40,"h":360,"mean":[1,2,3]}\n')
  child.emitLine({ ev: 'frame', seq: 2, w: 640, h: 360 })
  assert.deepEqual(frames.map((f) => f.seq), [1, 2])
})

test('save sends one command and resolves with its reply', async () => {
  const { agent, child } = makeAgent()
  const pending = agent.ensure()
  child.emitLine({ ev: 'ready', hwnd: 4242 })
  await pending
  const saving = agent.save('C:\\tmp\\frame.png', { maxWidth: 640, rect: [0, 0, 10, 10] })
  await new Promise((resolve) => setImmediate(resolve))
  const command = child.received[0]
  assert.equal(command.cmd, 'save')
  assert.equal(command.path, 'C:\\tmp\\frame.png')
  assert.deepEqual(command.rect, [0, 0, 10, 10])
  child.emitLine({ id: command.id, ev: 'ok', bytes: 1234, w: 640, h: 360, sampleId: 7 })
  const reply = await saving
  assert.equal(reply.bytes, 1234)
  assert.equal(reply.backend, 'wgc')
  assert.equal(reply.sourceMode, 'window')
})

test('an error reply rejects only its own command', async () => {
  const { agent, child } = makeAgent()
  const pending = agent.ensure()
  child.emitLine({ ev: 'ready', hwnd: 4242 })
  await pending
  const saving = agent.save('C:\\tmp\\frame.png')
  await new Promise((resolve) => setImmediate(resolve))
  child.emitLine({ id: child.received[0].id, ev: 'error', msg: 'sample replaced', code: 'sample_replaced' })
  await assert.rejects(saving, (error) => error.captureReason === 'sample_replaced')
})

test('a terminal status stops further sends', async () => {
  const { agent, child } = makeAgent()
  const statuses = []
  agent.onStatus((status) => statuses.push(status))
  const pending = agent.ensure()
  child.emitLine({ ev: 'ready', hwnd: 4242 })
  await pending
  child.emitLine({ ev: 'status', status: 'closed', reason: 'item_closed' })
  assert.equal(statuses.length, 1)
  await assert.rejects(agent.save('C:\\tmp\\frame.png'), /not running/)
})

test('a helper that exits before ready rejects ensure', async () => {
  const { agent, child } = makeAgent()
  const pending = agent.ensure()
  child.emit('close', 3)
  await assert.rejects(pending, /exited with code 3/)
})

test('dispose stops the helper and refuses later commands', async () => {
  const { agent, child } = makeAgent()
  const pending = agent.ensure()
  child.emitLine({ ev: 'ready', hwnd: 4242 })
  await pending
  await agent.dispose()
  assert.equal(child.killed, true)
  await assert.rejects(agent.save('C:\\tmp\\frame.png'), /not running/)
})
