import test from 'node:test'
import assert from 'node:assert/strict'
import { createOnlineSampler } from '../lib/online-sampler.js'
import { createNoiseFloor } from '../lib/noise-floor.js'
import { createWatchRecord, watchRecordMarkdown } from '../lib/watch-record.js'
import { lookGate } from '../lib/look-gate.js'
import { resultState } from '../lib/result-state.js'

test('coverage fills a quiet stream, failed writes retry, and frame caps are explicit', () => {
  const sampler = createOnlineSampler({ maxGapMs: 2000, frameLimit: 2 })
  assert.equal(sampler.observe({ at: 0 }), 'fill')
  assert.equal(sampler.observe({ at: 100 }), 'fill')
  sampler.commit(100)
  assert.equal(sampler.observe({ at: 2099 }), null)
  assert.equal(sampler.observe({ at: 2100 }), 'fill')
  sampler.commit(2100)
  assert.equal(sampler.observe({ at: 2200, ratio: 1 }), 'limit')
  assert.deepEqual(sampler.snapshot(3300), { saved: 2, lastAt: 2100, maxGapMs: 2000, largestGapMs: 2000, sinceLastMs: 1200, limited: true })
})

test('small changes accumulate through the throttle and noise is a dead zone', () => {
  const sampler = createOnlineSampler({ units: 0.3 })
  sampler.commit(0)
  assert.equal(sampler.observe({ at: 100, ratio: 0.02, floor: 0.02 }), null)
  assert.equal(sampler.observe({ at: 400, ratio: 0.16, floor: 0.02, minGapMs: 1000 }), null)
  assert.equal(sampler.observe({ at: 800, ratio: 0.15, floor: 0.02, minGapMs: 1000 }), null)
  assert.equal(sampler.observe({ at: 1000, minGapMs: 1000 }), 'change')
  sampler.commit(1000)
  assert.equal(sampler.observe({ at: 1100 }), null)
})

test('rolling p10 ignores spikes, caps continuous motion, and resets at the boundary', () => {
  const floor = createNoiseFloor({ size: 10, warmup: 5 })
  for (let i = 0; i < 4; i++) floor.push(0.01)
  assert.equal(floor.floor(0.03), 0)
  floor.push(0.9)
  assert.equal(floor.floor(0.03), 0.01)
  for (let i = 0; i < 10; i++) floor.push(0.03)
  assert.equal(floor.floor(0.03), 0.02)
  assert.equal(floor.floor(0.008), 0.008)
  floor.reset()
  assert.equal(floor.floor(0.03), 0)
})

test('strict look gate does not accept unrelated tool calls and recovers after misses', () => {
  const input = { strict: true, now: 2000, dataNoticeAt: 1000, lastAgentCallAt: 1900, misses: 4 }
  assert.equal(lookGate(input).state, 'exhausted')
  assert.equal(lookGate({ ...input, lastLookAt: 1600 }).state, 'release')
})

test('analysis only unlocks the next delivery after a successful persisted conclusion', async () => {
  const record = createWatchRecord(), rows = []
  const segment = record.stage({ from: 1000, to: 2000 }, 'memory')
  assert.equal(record.stage({}, 'elsewhere'), null)
  assert.equal(await record.conclude(segment.id, 'detail', () => {}), false)
  record.delivered(segment)
  assert.equal(await record.conclude(segment.id, '待补分析', () => {}), false)
  await assert.rejects(record.conclude(segment.id, 'detail', async () => { throw new Error('disk') }), /disk/)
  assert.equal(record.pending(), segment)
  assert.equal(await record.conclude(segment.id, '静止，但没有帧可复核。', async (entry, text) => rows.push({ kind: 'analysis', id: entry.id, text })), true)
  assert.equal(record.pending(), null)
  assert.match(watchRecordMarkdown([{ kind: 'facts', id: segment.id, ...segment.facts }, ...rows]), /采集事实[\s\S]*模型分析\n静止/)
})

test('observation states do not equate an empty result with an unrun channel', () => {
  assert.equal(resultState().state, 'not-run')
  assert.deepEqual(resultState({ attempted: true, reason: 'timeout' }), { state: 'no-result', label: '做了没结果', reason: 'timeout' })
  assert.equal(resultState({ attempted: true, hasResult: true }).state, 'result')
})
