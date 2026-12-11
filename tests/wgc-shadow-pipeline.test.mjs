import test from 'node:test'
import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises'
import { WgcAgent } from '../lib/wgc-agent.js'
import { createBranchRuntime } from '../lib/branch-runtime.js'

async function waitFor(predicate, timeoutMs = 2000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (predicate()) return
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  throw new Error('timed out waiting for condition')
}

// Only the PowerShell capture process and Python worker are simulated. The WGC
// protocol parser, listeners, shadow runtime and worker protocol are real.
test('WGC shadow routes successive raw samples to the worker without change events', async (t) => {
  function fakeChild() {
    const child = new EventEmitter()
    for (const name of ['stdin', 'stdout', 'stderr']) child[name] = new PassThrough()
    child.kill = () => child.emit('close', 0)
    return child
  }
  const helper = fakeChild(), worker = fakeChild(), logs = [], commands = []
  const emit = (child, message) => child.stdout.write(JSON.stringify(message) + '\n')
  worker.stdin.on('data', b => commands.push(JSON.parse(b.toString())))
  const agent = new WgcAgent({ command: 'fake', args: ['fake-host'],  scriptPath: '', dllPath: 'fake.dll', platform: 'win32',
    prepareRuntime: async () => ({ok:true, path:'fake.dll'}), spawnImpl: () => helper })
  const runtime = createBranchRuntime({ spawnImpl: () => worker, log: (kind, data) => logs.push({kind, ...data}) })
  t.after(async () => { await runtime.stop('test'); helper.emit('close', 0) })
  const starting = agent.start({ mode: 'window', hwnd: 42, rawFrameDir: join(tmpdir(), 'fake-wgc-ring') })
  await new Promise(resolve => setImmediate(resolve))
  emit(helper, { ev:'ready', hwnd:42, pid:7, w:320, h:180 })
  emit(helper, { ev:'captureStatus', captureStatus:'ok', hwnd:42, pid:7 })
  await starting
  agent.onRawFrame(line => runtime.onRawFrame(line))
  await runtime.start({ actionMode:'shadow' }, { hwnd:42, pid:7 })
  assert.ok(logs.some(x => x.kind === 'branch-state' && x.state === 'starting'))
  assert.equal(commands[0].cmd, 'init')
  emit(worker, { ok:true, model:'baseline' })
  for (const seq of [1, 2]) emit(helper, {ev:'rawframe', seq, ms:seq*200, path:`test-${seq}.jpg`, streamId:'0x2A', cropRev:0})
  assert.deepEqual(commands.filter(x => x.cmd === 'frame').map(x => [x.seq, x.ms]), [[1,200],[2,400]])
  assert.equal(runtime.snapshot().action.sent, 2)
  assert.ok(logs.some(x => x.kind === 'action-frame-receipt' && x.previousSeq === 1 && x.seq === 2))
})

test('debug retention seals the ring with a 10-minute manifest only after close', async (t) => {
  function fakeChild() {
    const child = new EventEmitter()
    for (const name of ['stdin', 'stdout', 'stderr']) child[name] = new PassThrough()
    child.kill = () => child.emit('close', 0)
    return child
  }
  const helper = fakeChild(), spawns = [], events = []
  const base = await mkdtemp(join(tmpdir(), 'wgc-retain-'))
  const agent = new WgcAgent({ command: 'fake', args: ['fake-host'], scriptPath: '', dllPath: 'fake.dll', platform: 'win32',
    prepareRuntime: async () => ({ok:true, path:'fake.dll'}), spawnImpl: (command,args) => { spawns.push(args); return helper } })
  t.after(async () => { helper.emit('close', 0); await rm(base, { recursive: true, force: true }) })
  const start = agent.start({ mode:'window', hwnd:42, rawFrameDir:base, rawFrameRetainDebug:true, rawFrameFps:5, rawFrameKeepSec:30 })
  await new Promise(resolve => setImmediate(resolve))
  helper.stdout.write(JSON.stringify({ev:'ready',hwnd:42,pid:7,w:320,h:180})+'\n')
  helper.stdout.write(JSON.stringify({ev:'captureStatus',captureStatus:'ok',hwnd:42,pid:7})+'\n')
  await start
  const rawConfig = JSON.parse(Buffer.from(spawns[0][spawns[0].indexOf('-RawFrameConfig') + 1], 'base64').toString())
  assert.equal(rawConfig.retainDebugFrames, true)
  const off = agent.onRawDebug(event => events.push(event))
  const ring = spawns[0][spawns[0].indexOf('-RawFrameConfig') + 1]
  assert.ok(ring.length > 0)
  // The host pretends to have written a bounded ring; close is what seals it.
  const raw = JSON.parse(Buffer.from(ring, 'base64').toString())
  await mkdir(raw.dir, { recursive: true })
  for (const seq of [1, 2, 3]) await writeFile(join(raw.dir, `raw-${String(seq).padStart(6, '0')}.jpg`), 'jpeg')
  assert.equal(existsSync(join(raw.dir, 'debug-manifest.json')), false)
  helper.emit('close', 0)
  await waitFor(() => existsSync(join(raw.dir, 'debug-manifest.json')))
  const manifest = JSON.parse(await readFile(join(raw.dir, 'debug-manifest.json'), 'utf8'))
  assert.equal(manifest.count, 3)
  assert.ok(Date.parse(manifest.expiresAt) > Date.now() + 9 * 60 * 1000)
  assert.equal(events.length, 1)
  assert.equal(events[0].count, 3)
  off()
  // Before expiry it is untouched; after expiry the same manifest authorises removal.
  assert.deepEqual(await agent.cleanupExpiredRawFrames(base), { ok: true, removed: 0 })
  assert.ok(existsSync(raw.dir))
  assert.deepEqual(await agent.cleanupExpiredRawFrames(base, Date.parse(manifest.expiresAt) + 1), { ok: true, removed: 1 })
  assert.equal(existsSync(raw.dir), false)
})

test('cleanup removes only rings its evidence authorises', async (t) => {
  const base = await mkdtemp(join(tmpdir(), 'wgc-cleanup-'))
  t.after(() => rm(base, { recursive: true, force: true }))
  const ring = async (name) => {
    const dir = join(base, name)
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'raw-000001.jpg'), 'x')
    return dir
  }
  const expired = await ring('wgc-00000000-0000-0000-0000-00000000000a')
  await writeFile(join(expired, 'debug-manifest.json'), JSON.stringify({ count: 1, expiresAt: '2020-01-01T00:00:00Z' }))
  const future = await ring('wgc-00000000-0000-0000-0000-00000000000b')
  await writeFile(join(future, 'debug-manifest.json'), JSON.stringify({ count: 1, expiresAt: '2099-01-01T00:00:00Z' }))
  // A tampered manifest claiming a count that its directory cannot support stays put.
  const tampered = await ring('wgc-00000000-0000-0000-0000-00000000000c')
  await writeFile(join(tampered, 'debug-manifest.json'), JSON.stringify({ count: 999, expiresAt: '2020-01-01T00:00:00Z' }))
  const malformed = await ring('wgc-00000000-0000-0000-0000-00000000000d')
  await writeFile(join(malformed, 'debug-manifest.json'), '{not json')
  // Crash leftovers: no manifest at all. Recent ones are still protected.
  const freshOrphan = await ring('wgc-00000000-0000-0000-0000-00000000000e')
  const oldOrphan = await ring('wgc-00000000-0000-0000-0000-00000000000f')
  const old = new Date(Date.now() - 60 * 60 * 1000)
  await utimes(oldOrphan, old, old)
  const plain = join(base, 'not-a-ring')
  await mkdir(plain)

  const result = await new WgcAgent({ command: 'fake', args: ['x'], platform: 'win32', prepareRuntime: async () => ({}) })
    .cleanupExpiredRawFrames(base)
  assert.equal(result.removed, 2)
  for (const dir of [expired, oldOrphan]) assert.equal(existsSync(dir), false, dir)
  for (const dir of [future, tampered, malformed, freshOrphan, plain]) assert.ok(existsSync(dir), dir)
})
