/**
 * Shadow action branch: bounded pipeline, epoch isolation and proposal-only
 * decisions. No Python, no capture, no player output.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createActionBranch } from '../lib/action-branch.js'

function fakeWorker() {
  const worker = {
    lines: [],
    handlers: {},
    killed: false,
    onData: null,
    stdin: {
      write(chunk) {
        worker.lines.push(String(chunk))
        return true
      },
    },
    stdout: {
      setEncoding() {},
      on(event, listener) {
        if (event === 'data') worker.onData = listener
      },
    },
    stderr: { on(event, listener) { worker.onStderr = listener } },
    on(event, listener) {
      ;(worker.handlers[event] ??= []).push(listener)
    },
    kill() { worker.killed = true },
    send(message) { worker.onData(JSON.stringify(message) + '\n') },
    exit(code = 1) { for (const listener of worker.handlers.exit ?? []) listener(code) },
  }
  return worker
}

function harness({ spawnReply = 'manual', settings = {} } = {}) {
  const workers = []
  const spawnRequests = []
  const records = []
  let clock = 1_000
  const branch = createActionBranch({
    spawnWorker(request) {
      spawnRequests.push(request)
      const worker = fakeWorker()
      workers.push(worker)
      if (spawnReply === 'ok') {
        queueMicrotask(() => worker.send({ ok: true, model: request.model, modelHash: 'sha256:test', labelMapRev: 1 }))
      }
      return worker
    },
    log: (record) => records.push(record),
    now: () => clock,
    settings,
  })
  return {
    branch,
    workers,
    spawnRequests,
    records,
    advance(ms) { clock += ms },
    get clock() { return clock },
  }
}

function frame(seq, ms, extra = {}) {
  return {
    ev: 'rawframe',
    type: 'rawframe',
    seq,
    ms,
    w: 320,
    h: 180,
    path: 'C:/tmp/raw-' + String(seq).padStart(6, '0') + '.jpg',
    cropRev: 0,
    streamId: '0x1A2B',
    ...extra,
  }
}

test('off never spawns and ignores raw frames', () => {
  const { branch, workers } = harness()
  const result = branch.applyConfig({ actionMode: 'off', actionModel: 'movinet_a0' })
  assert.equal(result.state, 'off')
  assert.equal(workers.length, 0)
  const offered = branch.onRawFrame(frame(1, 1000))
  assert.equal(offered.accepted, false)
  assert.equal(offered.reason, 'off')
  assert.equal(branch.snapshot().queueDepth, 0)
  assert.equal(branch.snapshot().received, 0)
  // A branch without a spawner degrades instead of throwing.
  const noSpawner = createActionBranch({ now: () => 0 })
  noSpawner.applyConfig({ actionMode: 'shadow' })
  assert.equal(noSpawner.snapshot().state, 'failed')
  assert.match(noSpawner.snapshot().lastError, /spawner/)
})

test('shadow spawns once, sends init, then forwards frames only after init', () => {
  const { branch, workers, spawnRequests } = harness()
  branch.applyConfig({ actionMode: 'shadow', actionModel: 'baseline', actionFps: 5, actionWindowMs: 3000, actionStrideMs: 1000 })
  assert.deepEqual(spawnRequests[0], { model: 'baseline', fps: 5, windowMs: 3000, strideMs: 1000 })
  assert.equal(branch.snapshot().state, 'starting')
  assert.deepEqual(JSON.parse(workers[0].lines[0]), {
    cmd: 'init', model: 'baseline', windowMs: 3000, strideMs: 1000, fps: 5,
  })
  // Frames that arrive before the worker is ready wait in the bounded queue.
  const early = branch.onRawFrame(frame(1, 1000))
  assert.equal(early.accepted, true)
  assert.equal(early.inflight, 0)
  assert.equal(branch.snapshot().queueDepth, 1)
  workers[0].send({ ok: true, model: 'baseline', modelHash: 'sha256:abc', labelMapRev: 1 })
  const snapshot = branch.snapshot()
  assert.equal(snapshot.state, 'running')
  assert.equal(snapshot.modelHash, 'sha256:abc')
  const forwarded = workers[0].lines.map((line) => JSON.parse(line))
  assert.deepEqual(forwarded.at(-1), {
    cmd: 'frame', seq: 1, ms: 1000, path: 'C:/tmp/raw-000001.jpg', cropRev: 0, epoch: snapshot.epoch,
  })
  // Re-applying the same settings must not restart the worker.
  branch.applyConfig({ actionMode: 'shadow', actionModel: 'baseline', actionFps: 5 })
  assert.equal(workers.length, 1)
  assert.equal(branch.snapshot().state, 'running')
})

test('queue full drops the oldest outstanding frame, accumulates gap, ignores its result', () => {
  const { branch, workers } = harness()
  branch.applyConfig({ actionMode: 'shadow', maxQueueBlocks: 2 })
  workers[0].send({ ok: true, model: 'baseline', modelHash: 'sha256:abc', labelMapRev: 1 })
  branch.onRawFrame(frame(1, 1000))
  branch.onRawFrame(frame(2, 1200))
  assert.equal(branch.snapshot().inflight, 2)
  const third = branch.onRawFrame(frame(3, 1400))
  assert.equal(third.accepted, true)
  const snapshot = branch.snapshot()
  assert.equal(snapshot.droppedFrames, 1)
  assert.equal(snapshot.droppedGapMs, 400)
  assert.equal(snapshot.inflight, 2)
  const forwarded = workers[0].lines.map((line) => JSON.parse(line)).filter((line) => line.cmd === 'frame')
  assert.deepEqual(forwarded.map((line) => line.seq), [1, 2, 3])
  // The dropped frame still answers; its window must not become a candidate.
  workers[0].send({ ok: true, seq: 1, validFrameCount: 15, candidates: [{ candidateId: 'a-1', startMs: 900, endMs: 1200, topK: [{ label: 'motion_peak', score: 0.9 }] }] })
  assert.deepEqual(branch.pollCandidates(), [])
  workers[0].send({ ok: true, seq: 2, validFrameCount: 15, candidates: [{ candidateId: 'a-2', startMs: 1000, endMs: 1300, topK: [{ label: 'local_change', score: 0.7 }] }] })
  const candidates = branch.pollCandidates()
  assert.equal(candidates.length, 1)
  assert.equal(candidates[0].candidateId, 'a-2')
  assert.equal(candidates[0].model, 'baseline')
  assert.equal(candidates[0].epoch, branch.snapshot().epoch)
})

test('init failure degrades to baseline once; a second failure only disables the branch', () => {
  const { branch, workers, spawnRequests, records } = harness()
  branch.applyConfig({ actionMode: 'shadow', actionModel: 'movinet_a0' })
  assert.equal(workers.length, 1)
  workers[0].send({ ok: false, error: 'no MoViNet weights for signature serving_default' })
  assert.equal(workers[0].killed, true)
  assert.equal(workers.length, 2)
  assert.equal(spawnRequests[1].model, 'baseline')
  workers[1].send({ ok: true, model: 'baseline', modelHash: 'sha256:fallback', labelMapRev: 1 })
  const degraded = branch.snapshot()
  assert.equal(degraded.state, 'running')
  assert.equal(degraded.model, 'baseline')
  assert.equal(degraded.degraded, true)
  assert.ok(records.some((record) => record.kind === 'action-error'))

  const second = harness()
  second.branch.applyConfig({ actionMode: 'shadow', actionModel: 'movinet_a0' })
  second.workers[0].send({ ok: false, error: 'boom' })
  second.workers[1].send({ ok: false, error: 'still no weights' })
  assert.equal(second.branch.snapshot().state, 'failed')
  assert.equal(second.workers.length, 2)
  assert.equal(second.branch.onRawFrame(frame(9, 9000)).accepted, false)
})

test('reset voids in-flight work and late results; stream/crop changes reset on their own', () => {
  const { branch, workers } = harness()
  branch.applyConfig({ actionMode: 'shadow', maxQueueBlocks: 4 })
  workers[0].send({ ok: true, model: 'baseline', modelHash: 'sha256:abc', labelMapRev: 1 })
  branch.onRawFrame(frame(1, 1000))
  branch.onRawFrame(frame(2, 1200))
  assert.equal(branch.snapshot().inflight, 2)
  const before = branch.snapshot().epoch
  const reset = branch.onReset('crop-changed')
  assert.equal(reset.epoch, before + 1)
  assert.equal(branch.snapshot().inflight, 0)
  assert.equal(branch.snapshot().queueDepth, 0)
  const resetLine = workers[0].lines.map((line) => JSON.parse(line)).at(-1)
  assert.deepEqual({ cmd: resetLine.cmd, reason: resetLine.reason }, { cmd: 'reset', reason: 'crop-changed' })
  // A late result from the previous epoch cannot become a candidate.
  workers[0].send({ ok: true, seq: 1, epoch: before, candidates: [{ candidateId: 'a-old', startMs: 1, endMs: 2, topK: [] }] })
  assert.deepEqual(branch.pollCandidates(), [])

  // A different source or crop mutates the epoch without an explicit reset.
  const epochAfterReset = branch.snapshot().epoch
  branch.onRawFrame(frame(3, 3000, { cropRev: 0 }))
  assert.equal(branch.snapshot().epoch, epochAfterReset)
  branch.onRawFrame(frame(4, 3200, { cropRev: 1 }))
  assert.equal(branch.snapshot().epoch, epochAfterReset + 1)
  branch.onRawFrame(frame(5, 3400, { cropRev: 1, streamId: '0x0BAD' }))
  assert.equal(branch.snapshot().epoch, epochAfterReset + 2)
  // Out-of-order or repeated clocks are rejected instead of reordering evidence.
  assert.equal(branch.onRawFrame(frame(6, 3200, { cropRev: 1, streamId: '0x0BAD' })).reason, 'stale-clock')
  assert.equal(branch.snapshot().staleFrames, 1)
})

test('rawframe-error is counted, never queued, and a worker crash is not fatal', () => {
  const { branch, workers } = harness()
  branch.applyConfig({ actionMode: 'shadow' })
  workers[0].send({ ok: true, model: 'baseline', modelHash: 'sha256:abc', labelMapRev: 1 })
  const error = branch.onRawFrame({ ev: 'rawframe-error', type: 'rawframe-error', seq: 4, error: 'jpeg encode failed' })
  assert.equal(error.accepted, false)
  assert.equal(branch.snapshot().errorLines, 1)
  assert.match(branch.snapshot().lastError, /jpeg/)
  workers[0].exit(3)
  const crashed = branch.snapshot()
  assert.equal(crashed.state, 'failed')
  assert.match(crashed.lastError, /exited with code 3/)
  assert.doesNotThrow(() => branch.onRawFrame(frame(6, 6000)))
  assert.equal(branch.onRawFrame(frame(6, 6000)).accepted, false)
})

test('a worker that never answers init times out without blocking the caller', () => {
  const { branch, advance } = harness()
  branch.applyConfig({ actionMode: 'shadow', initTimeoutMs: 1000 })
  assert.equal(branch.onRawFrame(frame(1, 1000)).accepted, true)
  advance(1500)
  const result = branch.onRawFrame(frame(2, 1500))
  assert.equal(result.accepted, false)
  assert.equal(result.reason, 'worker-timeout')
  assert.equal(branch.snapshot().state, 'failed')
})

test('decide proposes would-wake / would-merge / would-suppress without consuming quota', () => {
  const { branch, records, advance } = harness()
  branch.applyConfig({ actionMode: 'shadow' })
  const candidate = {
    candidateId: 'a-7', startMs: 184000, endMs: 187000,
    topK: [{ label: 'motion_peak', score: 0.71 }], validFrameCount: 15, latencyMs: 42,
  }
  const quota = { remaining: 1 }
  const first = branch.decide(candidate, { quota, minGapMs: 45000 })
  assert.equal(first.decision, 'would-wake')
  assert.equal(first.logDecision, 'would-wake')
  assert.equal(quota.remaining, 1, 'shadow decisions must not consume the wake quota')

  const merged = branch.decide(candidate, { baselineMatched: true, quota: { remaining: 1 } })
  assert.deepEqual({ decision: merged.decision, reason: merged.reason }, { decision: 'would-merge', reason: 'baseline-already-delivered' })

  advance(1000)
  const gated = branch.decide(candidate, { quota: { remaining: 1 }, minGapMs: 45000 })
  assert.deepEqual({ decision: gated.decision, reason: gated.reason }, { decision: 'would-suppress', reason: 'min-gap' })

  const broke = branch.decide(candidate, { quota: 0, minGapMs: 0 })
  assert.deepEqual({ decision: broke.decision, reason: broke.reason }, { decision: 'would-suppress', reason: 'quota' })
  assert.equal(broke.logDecision, 'would-suppress:quota')

  const shadowRecords = records.filter((record) => record.kind === 'action-shadow')
  assert.equal(shadowRecords.length, 4)
  assert.equal(shadowRecords[0].candidateId, 'a-7')
  assert.equal(shadowRecords[0].wouldDecide, 'would-wake')
  assert.equal(shadowRecords[0].modelHash, null)
  assert.deepEqual(Object.keys(shadowRecords[0]).sort(), [
    'at', 'candidateId', 'captionLatencyMs', 'captionLen', 'captionStatus', 'cropRev', 'endMs', 'epoch', 'kind', 'labelMapRev', 'latencyMs',
    'model', 'modelHash', 'startMs', 'streamId', 'topK', 'validFrameCount', 'wouldDecide',
  ])
  assert.equal(shadowRecords[0].captionStatus, null)
  assert.equal(shadowRecords[0].captionLen, 0)
})

test('settings are clamped and never enable the branch by accident', () => {
  const { branch, workers } = harness()
  branch.applyConfig({ actionMode: 'nonsense', actionModel: 'yolo', actionFps: 99, actionWindowMs: 1, actionStrideMs: 99999, maxQueueBlocks: 0 })
  assert.equal(workers.length, 0)
  assert.equal(branch.snapshot().state, 'off')
  branch.applyConfig({ actionMode: 'shadow', actionFps: 99, actionWindowMs: 1, actionStrideMs: 99999, maxQueueBlocks: 0, maxGapMs: 1 })
  assert.deepEqual(workers[0].lines.map((line) => JSON.parse(line))[0], {
    cmd: 'init', model: 'baseline', windowMs: 2000, strideMs: 2000, fps: 10,
  })
  assert.equal(branch.snapshot().settings.maxQueueBlocks, 1)
  assert.equal(branch.snapshot().settings.maxGapMs, 500)
  assert.equal(branch.snapshot().settings.initTimeoutMs, 90000)
})

test('stop releases the worker and empties the pipeline', () => {
  const { branch, workers } = harness()
  branch.applyConfig({ actionMode: 'shadow' })
  workers[0].send({ ok: true, model: 'baseline', modelHash: 'sha256:abc', labelMapRev: 1 })
  branch.onRawFrame(frame(1, 1000))
  const stopped = branch.stop()
  assert.equal(stopped.state, 'off')
  assert.equal(workers[0].killed, true)
  assert.equal(branch.snapshot().inflight, 0)
  assert.equal(branch.snapshot().queueDepth, 0)
  assert.equal(branch.onRawFrame(frame(2, 1200)).accepted, false)
})
test('candidate carries window frames and areas; strip requests route by reqId', async () => {
  const { branch, workers } = harness()
  branch.applyConfig({ actionMode: 'shadow', maxQueueBlocks: 8 })
  workers[0].send({ ok: true, model: 'baseline', modelHash: 'sha256:abc', labelMapRev: 1 })
  branch.onRawFrame(frame(1, 1000))
  branch.onRawFrame(frame(2, 1200))
  branch.onRawFrame(frame(3, 1400))
  workers[0].send({
    ok: true, seq: 3, validFrameCount: 3,
    areas: [{ seq: 2, ms: 1200, area: 0.42 }, { seq: 3, ms: 1400, area: 0.11 }],
    candidates: [{ candidateId: 'a-1', startMs: 1000, endMs: 1400, topK: [{ label: 'motion_peak', score: 0.9 }] }],
  })
  const [candidate] = branch.pollCandidates()
  assert.equal(candidate.frames.length, 3)
  assert.equal(candidate.frames[1].area, 0.42)
  assert.equal(candidate.frames[0].path, 'C:/tmp/raw-000001.jpg')

  const stripPromise = branch.requestStrip({ out: 'cap/strip.png', frames: candidate.frames, cols: 4, targetCells: 8 })
  const sent = workers[0].lines.map((line) => JSON.parse(line)).at(-1)
  assert.equal(sent.cmd, 'strip')
  assert.match(sent.reqId, /^strip-/)
  workers[0].send({ ok: true, reqId: sent.reqId, path: 'cap/strip.png', picked: [1, 3] })
  const stripResult = await stripPromise
  assert.equal(stripResult.ok, true)
  assert.deepEqual(stripResult.picked, [1, 3])
  assert.equal(branch.snapshot().stripPending, 0)
})

test('decide logs caption status and length but never the caption text', () => {
  const { branch, records } = harness()
  branch.applyConfig({ actionMode: 'shadow' })
  branch.decide(
    { candidateId: 'a-9', startMs: 1, endMs: 2, caption: { status: 'ok', text: '金发女孩在涂鸦', latencyMs: 2100 } },
    { quota: { remaining: 1 }, minGapMs: 0 },
  )
  const record = records.filter((r) => r.kind === 'action-shadow').at(-1)
  assert.equal(record.captionStatus, 'ok')
  assert.equal(record.captionLen, '金发女孩在涂鸦'.length)
  assert.equal(record.captionLatencyMs, 2100)
  assert.equal(JSON.stringify(record).includes('金发女孩'), false)
})

