import { test } from 'node:test'
import assert from 'node:assert/strict'
import { branchSettings, createBranchRuntime } from '../lib/branch-runtime.js'

function fakeActionBranch(record) {
  return {
    createActionBranch(options) {
      record.options = options
      return {
        applyConfig(settings) { record.applied = settings; return { state: 'running', epoch: 1, model: settings.actionModel } },
        onRawFrame(line) { record.frames = (record.frames ?? 0) + 1; record.lastFrame = line; return { accepted: true, epoch: 1 } },
        onReset(reason) { record.resets = (record.resets ?? []).concat(reason) },
        pollCandidates() { return record.candidates ?? [] },
        decide(candidate, context = {}) {
          // Mirror the real branch so the baseline wiring is what is under test.
          return context.baselineMatched === true
            ? { decision: 'would-merge', reason: 'baseline-already-delivered' }
            : { decision: 'would-wake', reason: '' }
        },
        snapshot() { return { state: 'running', received: record.frames ?? 0 } },
      }
    },
  }
}

function fakeMusicBranch(record) {
  return {
    createMusicBranch(options) {
      record.options = options
      return {
        async ensureStarted(target) { record.started = target; return { state: 'running', epoch: 1 } },
        async poll() { return record.events ?? [] },
        decide(event) { return { decision: 'would-merge', reason: 'test' } },
        noteStop(reason) { record.stops = (record.stops ?? []).concat(reason) },
        snapshot() { return { state: 'running' } },
      }
    },
  }
}

const silentLog = async () => {}

test('both modes default to off and clamp out-of-range numbers', () => {
  const settings = branchSettings({ actionFps: 99, musicWindowMs: 1, actionMode: 'nonsense' })
  assert.equal(settings.actionMode, 'off')
  assert.equal(settings.musicMode, 'off')
  assert.equal(settings.actionFps, 10)
  assert.equal(settings.musicWindowMs, 3000)
  assert.equal(settings.actionModel, 'baseline')
})

test('off imports nothing and spawns nothing', async () => {
  let imported = 0
  let spawned = 0
  const runtime = createBranchRuntime({
    root: '.',
    importAction: async () => { imported += 1; return fakeActionBranch({}) },
    importMusic: async () => { imported += 1; return fakeMusicBranch({}) },
    spawnImpl: () => { spawned += 1; throw new Error('should not spawn') },
    log: silentLog,
  })
  await runtime.start({ actionMode: 'off', musicMode: 'off' })
  assert.equal(imported, 0)
  assert.equal(spawned, 0)
  assert.equal(runtime.snapshot().running, false)
})

test('shadow action logs candidates and never delivers them', async () => {
  const record = { candidates: [{ candidateId: 'a-1', startMs: 0, endMs: 3000, topK: [] }] }
  const logs = []
  const deliveries = []
  const runtime = createBranchRuntime({
    root: '.',
    importAction: async () => fakeActionBranch(record),
    spawnImpl: () => ({ on() {}, stdin: { end() {} }, kill() {} }),
    log: async (kind, payload) => logs.push({ kind, payload }),
    onAssist: async (...args) => deliveries.push(args),
    python: 'python',
  })
  await runtime.start({ actionMode: 'shadow', actionModel: 'baseline' }, { hwnd: 42, pid: 7 })
  assert.equal(record.applied.actionMode, 'shadow')
  runtime.onRawFrame({ ev: 'rawframe', seq: 3, ms: 40 })
  runtime.onRawFrame({ ev: 'rawframe', seq: 4, ms: 240 })
  assert.equal(record.frames, 2)
  const receipt = logs.find(({ kind }) => kind === 'action-frame-receipt')?.payload
  assert.deepEqual([receipt.previousSeq, receipt.seq, receipt.ms - receipt.previousMs], [3, 4, 200])
  await runtime.drainAction()
  assert.equal(deliveries.length, 0)
  const shadow = logs.filter((entry) => entry.kind === 'action-shadow')
  assert.equal(shadow.length, 1)
  assert.equal(shadow[0].payload.candidateId, 'a-1')
  await runtime.stop('test')
  assert.deepEqual(record.resets, ['test'])
})

test('music start passes the verified window and stops on demand', async () => {
  const record = { events: [{ eventId: 1, label: 'electronic', score: 0.7 }] }
  const logs = []
  const runtime = createBranchRuntime({
    root: '.',
    python: 'python',
    importMusic: async () => fakeMusicBranch(record),
    spawnImpl: () => ({ on() {}, stdin: { end() {} }, kill() {} }),
    log: async (kind, payload) => logs.push({ kind, payload }),
  })
  await runtime.start({ musicMode: 'shadow' }, { hwnd: 6699, pid: 4242 })
  assert.deepEqual(record.started, { hwnd: 6699, pid: 4242, streamId: '0x1A2B' })
  await runtime.drainMusic()
  assert.equal(logs.filter((entry) => entry.kind === 'music-shadow').length, 1)
  await runtime.stop('watch-stopped')
  assert.deepEqual(record.stops, ['watch-stopped'])
})

test('a capture change resets once per new window', async (t) => {
  const record = {}
  const runtime = createBranchRuntime({
    root: '.',
    python: 'python',
    importAction: async () => fakeActionBranch(record),
    spawnImpl: () => ({ on() {}, stdin: { end() {} }, kill() {} }),
    log: silentLog,
  })
  await runtime.start({ actionMode: 'shadow' }, { hwnd: 1, pid: 2 })
  // 启动会留一个轮询 interval：测试必须自己收尾，否则整个测试进程永远不退出。
  t.after(() => runtime.stop('test-done'))
  const before = runtime.snapshot().epoch
  await runtime.handleCaptureChange({ hwnd: 1, pid: 2 })
  assert.equal(runtime.snapshot().epoch, before)
  await runtime.handleCaptureChange({ hwnd: 9, pid: 10 })
  assert.equal(runtime.snapshot().epoch, before + 1)
  assert.deepEqual(record.resets, ['capture-changed'])
})

test('a broken branch degrades to a logged failure instead of throwing', async (t) => {
  const logs = []
  const runtime = createBranchRuntime({
    root: '.',
    python: 'python',
    importAction: async () => { throw new Error('module missing') },
    spawnImpl: () => { throw new Error('must not spawn') },
    log: async (kind, payload) => logs.push({ kind, payload }),
  })
  await runtime.start({ actionMode: 'shadow' }, { hwnd: 1, pid: 2 })
  t.after(() => runtime.stop('test-done'))
  const failed = logs.find((entry) => entry.kind === 'branch-state' && entry.payload.state === 'failed')
  assert.ok(failed !== undefined)
  assert.match(failed.payload.error, /module missing/)
  assert.equal(runtime.snapshot().action.state, 'off')
})

test('a candidate without a nearby baseline wake is not silently merged', async () => {
  const record = { candidates: [{ candidateId: 'a-1', startMs: 0, endMs: 3000, topK: [] }] }
  const logs = []
  const runtime = createBranchRuntime({
    root: '.',
    python: 'python',
    importAction: async () => fakeActionBranch(record),
    spawnImpl: () => ({ on() {}, stdin: { end() {} }, kill() {} }),
    log: async (kind, payload) => logs.push({ kind, payload }),
    baselineWakeAt: () => 0,
  })
  await runtime.start({ actionMode: 'shadow' }, { hwnd: 1, pid: 2 })
  runtime.onRawFrame({ ev: 'rawframe', seq: 1, ms: 1000 })
  await runtime.drainAction()
  await runtime.stop('test')
  const shadow = logs.filter((entry) => entry.kind === 'action-shadow')
  assert.equal(shadow.length, 1)
  assert.equal(shadow[0].payload.baselineMatched, false)
  assert.equal(shadow[0].payload.decision, 'would-wake')
})

test('a candidate near the last real wake is marked would-merge', async () => {
  const record = { candidates: [{ candidateId: 'a-1', startMs: 0, endMs: 3000, topK: [] }] }
  const logs = []
  const runtime = createBranchRuntime({
    root: '.',
    python: 'python',
    importAction: async () => fakeActionBranch(record),
    spawnImpl: () => ({ on() {}, stdin: { end() {} }, kill() {} }),
    log: async (kind, payload) => logs.push({ kind, payload }),
    baselineWakeAt: () => Date.now(),
  })
  await runtime.start({ actionMode: 'shadow' }, { hwnd: 1, pid: 2 })
  runtime.onRawFrame({ ev: 'rawframe', seq: 1, ms: 1000 })
  await runtime.drainAction()
  await runtime.stop('test')
  const shadow = logs.filter((entry) => entry.kind === 'action-shadow')
  assert.equal(shadow[0].payload.baselineMatched, true)
  assert.equal(shadow[0].payload.decision, 'would-merge')
})

test('the action branch waits for a verified window instead of spawning', async (t) => {
  let imported = 0
  let spawned = 0
  const logs = []
  const record = {}
  const runtime = createBranchRuntime({
    root: '.',
    python: 'python',
    importAction: async () => { imported += 1; return fakeActionBranch(record) },
    spawnImpl: () => { spawned += 1; return { on() {}, stdin: { end() {} }, kill() {} } },
    log: async (kind, payload) => logs.push({ kind, payload }),
  })
  t.after(() => runtime.stop('test-done'))
  await runtime.start({ actionMode: 'shadow' }, null)
  assert.equal(imported, 0)
  assert.equal(spawned, 0)
  const pending = logs.find((entry) => entry.kind === 'branch-state' && entry.payload.state === 'pending')
  assert.ok(pending !== undefined)
  // A window becomes verified later: the branch starts then, without a restart.
  await runtime.handleCaptureChange({ hwnd: 3, pid: 4 })
  assert.equal(imported, 1)
  assert.equal(runtime.snapshot().action.state, 'running')
})

function fakeCaptionModule(record) {
  return {
    createActionCaption(options) {
      record.captionOptions = options
      return {
        setEpoch(epoch) { record.captionEpoch = epoch },
        async submit(candidate) {
          record.submitted = candidate.candidateId
          return {
            candidateId: candidate.candidateId, startMs: candidate.startMs, endMs: candidate.endMs,
            status: 'ok', text: '金发女孩在涂鸦', fields: { who: '金发女孩', verb: '涂鸦' },
            confidence: 0.8, frameRefs: [1, 2], epoch: 1, latencyMs: 100,
          }
        },
        snapshot() { return { mode: options.settings.actionCaption } },
      }
    },
  }
}

test('caption shadow describes and records an event but never feeds wakes; on feeds recentActionCaptions', async (t) => {
  for (const [mode, logText] of [['shadow', false], ['on', false], ['on', true]]) {
    const record = { candidates: [{ candidateId: 'a-1', startMs: 1000, endMs: 4000, topK: [], frames: [{ seq: 1, ms: 1000, path: 'raw/1.jpg' }] }] }
    const logs = []
    const events = []
    const runtime = createBranchRuntime({
      root: '.',
      python: 'python',
      importAction: async () => fakeActionBranch(record),
      importCaption: async () => fakeCaptionModule(record),
      onActionCaption: async (entry) => events.push(entry),
      spawnImpl: () => ({ on() {}, stdin: { end() {} }, kill() {} }),
      log: async (kind, payload) => logs.push({ kind, payload }),
    })
    t.after(() => runtime.stop('test-done'))
    await runtime.start({ actionMode: 'shadow', actionCaption: mode, actionCaptionLogText: logText }, { hwnd: 5, pid: 6 })
    await runtime.drainAction()
    assert.equal(record.submitted, 'a-1')
    assert.equal(events.length, 1, mode + ': ok caption reaches the event-table hook')
    assert.equal(events[0].text, '金发女孩在涂鸦')
    const recent = runtime.recentActionCaptions()
    if (mode === 'on') assert.equal(recent.length, 1)
    else assert.equal(recent.length, 0, 'shadow captions must not feed wake input')
    const shadowLog = logs.filter((e) => e.kind === 'action-shadow').at(-1)
    assert.equal(shadowLog.payload.captionStatus, 'ok')
    if (logText) {
      assert.equal(shadowLog.payload.captionText, '金发女孩在涂鸦', 'opt-in mode writes the full caption text into the log row')
    } else {
      assert.equal(JSON.stringify(logs).includes('金发女孩在涂鸦'), false, 'caption text stays out of decision logs')
      assert.equal('captionText' in shadowLog.payload, false)
    }
    assert.equal(JSON.stringify(logs).includes('raw/1.jpg'), false, 'frame paths stay out of decision logs')
    await runtime.stop('test-done')
  }
})
