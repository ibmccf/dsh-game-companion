/** One consolidation attempt with a fake model: happy path, bad answers, timeouts. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { CONSOLIDATE_LIMITS } from '../lib/memory-consolidate.js'
import { runConsolidationAttempt } from '../lib/consolidate-runner.js'

const KEY_BEAT = '母亲因生下异于常人的孩子被指婚外恋'
const RECAP = [
  '某部作品里，主角许愿变强，被送进梦里。',
  KEY_BEAT + '，父亲出走。',
  '母亲病重倒下，姐姐歐佩因此失声。',
  '她在旧宅里找保险丝，修好折断的钥匙。',
  '终于在梦中与姐姐重逢，姐姐开口说现实和故事很相近。',
  '最后画面回到标题，整个故事围绕许愿的代价展开。',
].join('')
const SPINE = ['主角许愿变强被送进梦中', '母亲被指婚外恋后病倒', '姐姐失声并与绘本对应']

function fixtureState() {
  return {
    summary: { chapter: 1, text: '第一章：主角进了梦。', at: 50, coversAt: 50, rev: 1, spine: [] },
    events: [
      { summary: '旧事', at: 40 },
      { summary: KEY_BEAT + '，父亲出走。', at: 100, importance: 'key' },
      { summary: '姐姐歐佩失声。', at: 110 },
    ],
    threads: [{ question: '许愿的代价由谁承担', status: 'open' }],
    characters: [{ name: '歐佩', role: '姐姐', known: true, facts: [] }],
  }
}

const answer = (value) => async () => ({ text: JSON.stringify(value), usage: { totalTokens: 900 } })

test('a good answer becomes a v2 summary with the watermark of the snapshot', async () => {
  const state = fixtureState()
  const result = await runConsolidationAttempt({
    call: answer({ recap: RECAP, spine: SPINE, characters: [{ name: '歐佩', role: '姐姐' }], open: [], closed: [] }),
    state,
    space: 'game-a',
    title: '窗A',
    reason: 'buffer',
    at: 10_000,
    model: 'provider/model',
  })
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.summary.version, 2)
  assert.equal(result.summary.chapter, 2)
  assert.equal(result.summary.coversAt, 110)
  assert.equal(result.summary.coveredCount, 2)
  assert.equal(result.summary.model, 'provider/model')
  assert.equal(result.summary.source, 'auto')
  assert.deepEqual(result.summary.spine, SPINE)
  assert.equal(result.snapshot.stats.sentEvents, 2)
  assert.equal(state.summary.chapter, 1, 'the caller-owned state is not mutated')
})

test('a state that changes during the call does not extend the watermark', async () => {
  const state = fixtureState()
  const call = async () => {
    state.events.push({ summary: '调用期间新到的事件', at: 999 })
    return { text: JSON.stringify({ recap: RECAP, spine: SPINE }) }
  }
  const result = await runConsolidationAttempt({ call, state, space: 'game-a', at: 10_000 })
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.summary.coversAt, 110, 'only what was actually folded in is covered')
})

test('bad JSON, unknown fields and tool calls are refused', async () => {
  assert.equal((await runConsolidationAttempt({ call: async () => ({ text: '{"recap": 半截}' }), state: fixtureState(), space: 's' })).reason, 'bad-json')
  assert.equal((await runConsolidationAttempt({ call: answer({ recap: RECAP, spine: SPINE, mood: '紧张' }), state: fixtureState(), space: 's' })).reason, 'unknown-field:mood')
  assert.equal((await runConsolidationAttempt({ call: async () => ({ text: '', toolCalls: ['x'] }), state: fixtureState(), space: 's' })).reason, 'tool-calls')
})

test('a slow call times out and writes nothing', async () => {
  const started = Date.now()
  const result = await runConsolidationAttempt({
    call: () => new Promise(() => {}),
    state: fixtureState(),
    space: 's',
    limits: { ...CONSOLIDATE_LIMITS, timeoutMs: 30 },
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'timeout')
  assert.ok(Date.now() - started < 1000, 'the attempt must not wait for the model')
})

test('429 and an unavailable route are reported, not retried here', async () => {
  const limited = await runConsolidationAttempt({
    call: async () => { throw Object.assign(new Error('rate'), { status: 429 }) },
    state: fixtureState(), space: 's',
  })
  assert.equal(limited.reason, 'rate-limit')
  const skipped = await runConsolidationAttempt({ call: async () => ({ skipped: 'no-route' }), state: fixtureState(), space: 's' })
  assert.equal(skipped.reason, 'skipped:no-route')
})

test('the spoiler gate and an empty window both stop the write', async () => {
  const leaked = await runConsolidationAttempt({
    call: answer({ recap: RECAP, spine: SPINE }),
    state: fixtureState(), space: 's', leaks: () => true,
  })
  assert.equal(leaked.reason, 'spoiler')
  const empty = await runConsolidationAttempt({
    call: answer({ recap: RECAP, spine: SPINE }),
    state: { summary: { text: '前情', at: 100, coversAt: 100 }, events: [{ summary: '旧', at: 90 }] },
    space: 's',
  })
  assert.equal(empty.reason, 'nothing-new')
})

test('a recap that invents a character is refused', async () => {
  const result = await runConsolidationAttempt({
    call: answer({ recap: RECAP + '这一切都写在《不存在的作品》里。', spine: SPINE }),
    state: fixtureState(), space: 's',
  })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'invented-title')
})
