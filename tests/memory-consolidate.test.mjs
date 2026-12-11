/** Consolidation policy: triggers, snapshot hygiene, output validation. */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CONSOLIDATE_LIMITS,
  buildConsolidationSnapshot,
  evaluateConsolidation,
  mergeConsolidation,
  parseConsolidation,
  summaryWatermark,
  validateConsolidation,
} from '../lib/memory-consolidate.js'

const NOW = 1_800_000_000_000
const MIN = 60_000

const RECAP = [
  '某部作品里，主角许愿变强，被送进梦里。',
  '母亲因生下异于常人的孩子被指婚外恋，父亲出走。',
  '母亲病重倒下，姐姐歐佩因此失声。',
  '她在旧宅里找保险丝，修好折断的钥匙。',
  '终于在梦中与姐姐重逢，姐姐开口说现实和故事很相近。',
  '最后画面回到标题。',
  '整个故事围绕许愿的代价展开，还欠一个解释。',
].join('')
const SPINE = ['主角许愿变强被送进梦中', '母亲被指婚外恋后病倒', '姐姐失声并与绘本对应']

function snapshotFixture() {
  return buildConsolidationSnapshot({
    reason: 'buffer',
    space: 'game-a',
    title: '窗A',
    state: {
      summary: { chapter: 1, text: '第一章：主角进了梦。', at: 100, coversAt: 100 },
      events: [
        { summary: '已被前情收走', at: 90, layer: 'observation' },
        { summary: '母亲因生下异于常人的孩子被指婚外恋，父亲出走。', at: 110, layer: 'observation', importance: 'key' },
        { summary: '姐姐歐佩失声。', at: 120, layer: 'observation' },
        { summary: '猜是有人在梦里作祟', at: 130, layer: 'hypothesis' },
        { summary: '还没玩到的剧透', at: 140, layer: 'observation', known: false },
      ],
      characters: [
        { name: '伊那瑪', role: '主角', known: true, facts: [{ text: '许愿变强', evidence: 2, at: 100 }] },
        { name: '歐佩', role: '姐姐', known: true, facts: [] },
        { name: '未登场', role: '', known: false, facts: [] },
      ],
      threads: [
        { question: '许愿的代价由谁承担', status: 'open', layer: 'observation' },
        { question: '是他吗', status: 'open', layer: 'hypothesis' },
      ],
    },
  })
}

// ---- triggers --------------------------------------------------------------

test('the player’s request fires without waiting for enough material', () => {
  const decision = evaluateConsolidation({ now: NOW, manual: true, uncovered: 0, lastAttemptAt: NOW - 120_000 })
  assert.equal(decision.fire, true)
  assert.equal(decision.reason, 'manual')
})

test('even a manual request keeps the debounce and the single lane', () => {
  assert.equal(evaluateConsolidation({ now: NOW, manual: true, lastAttemptAt: NOW - 10_000 }).blocked, 'debounce')
  assert.equal(evaluateConsolidation({ now: NOW, manual: true, inFlight: true }).blocked, 'in-flight')
})

test('an ending card wins over everything else', () => {
  const decision = evaluateConsolidation({
    now: NOW, endingFresh: true, uncovered: 2, lastAttemptAt: NOW - 120_000, lastSummaryAt: NOW - 60_000,
  })
  assert.equal(decision.fire, true)
  assert.equal(decision.reason, 'ending')
})

test('six new beats fire after the idle window, not before', () => {
  const ready = evaluateConsolidation({ now: NOW, uncovered: 6, lastAttemptAt: NOW - 120_000, lastSummaryAt: NOW - 9 * MIN })
  assert.equal(ready.fire, true)
  assert.equal(ready.reason, 'buffer')
  const early = evaluateConsolidation({ now: NOW, uncovered: 6, lastAttemptAt: NOW - 120_000, lastSummaryAt: NOW - 60_000 })
  assert.equal(early.fire, false)
  assert.equal(early.blocked, 'idle')
  assert.equal(early.waitMs, 7 * MIN)
})

test('a quiet player is still served after half an hour', () => {
  const decision = evaluateConsolidation({
    now: NOW, watchedMs: 40 * MIN, uncovered: 3, idleMs: 2 * MIN, lastAttemptAt: NOW - 120_000, lastSummaryAt: NOW - 10 * MIN,
  })
  assert.equal(decision.fire, true)
  assert.equal(decision.reason, 'fallback')
})

test('the rolling cap and the front turn both defer', () => {
  const capped = evaluateConsolidation({
    now: NOW, uncovered: 9, rateLog: [NOW - 10_000, NOW - 20_000], lastAttemptAt: NOW - 120_000, lastSummaryAt: NOW - 60 * MIN,
  })
  assert.equal(capped.blocked, 'rate')
  assert.ok(capped.waitMs > 0)
  const busy = evaluateConsolidation({ now: NOW, uncovered: 9, frontBusy: true, lastAttemptAt: NOW - 120_000 })
  assert.equal(busy.blocked, 'front-busy')
  assert.equal(busy.waitMs, CONSOLIDATE_LIMITS.frontBusyWaitMs)
})

test('a long session stops at six automatic recaps, a person asking does not', () => {
  const capped = evaluateConsolidation({
    now: NOW, uncovered: 20, lastAttemptAt: NOW - 120_000, lastSummaryAt: NOW - 60 * MIN, sessionAttempts: 6,
  })
  assert.equal(capped.fire, false)
  assert.equal(capped.blocked, 'session-cap')
  const manual = evaluateConsolidation({ now: NOW, manual: true, lastAttemptAt: NOW - 120_000, sessionAttempts: 99 })
  assert.equal(manual.fire, true)
})

test('a two-hour session with steady material stays under six calls', () => {
  const MIN_MS = 60_000
  let lastAttempt = 0
  let lastSummary = 0
  let attempts = 0
  let uncovered = 0
  let fired = 0
  for (let t = 0; t <= 120 * MIN_MS; t += 2 * MIN_MS) {
    uncovered += 1
    const decision = evaluateConsolidation({
      now: t,
      uncovered,
      keyUncovered: 0,
      lastAttemptAt: lastAttempt,
      lastSummaryAt: lastSummary,
      sessionAttempts: attempts,
      watchedMs: t,
      idleMs: 2 * MIN_MS,
      rateLog: attempts === 0 ? [] : [lastAttempt],
      limits: CONSOLIDATE_LIMITS,
    })
    if (!decision.fire) continue
    fired += 1
    attempts += 1
    lastAttempt = t
    lastSummary = t
    uncovered = 0
  }
  assert.ok(fired >= 4, 'the policy must still recap a long run: ' + fired)
  assert.ok(fired <= CONSOLIDATE_LIMITS.maxPerSession, 'session ceiling: ' + fired)
})

test('non-story pages and shadow mode never consolidate', () => {
  assert.equal(evaluateConsolidation({ now: NOW, manual: true, contentType: 'bonus_menu' }).blocked, 'content')
  assert.equal(evaluateConsolidation({ now: NOW, manual: true, contentType: 'credits' }).blocked, 'content')
  assert.equal(evaluateConsolidation({ now: NOW, manual: true, shadow: true }).blocked, 'shadow')
  assert.equal(evaluateConsolidation({ now: NOW, manual: true, captureValid: false }).blocked, 'capture')
})

// ---- snapshot --------------------------------------------------------------

test('the snapshot drops guesses, unknowns and covered beats', () => {
  const snapshot = snapshotFixture()
  const text = JSON.stringify(snapshot)
  assert.equal(text.includes('已被前情收走'), false)
  assert.equal(text.includes('猜是有人在梦里作祟'), false)
  assert.equal(text.includes('还没玩到的剧透'), false)
  assert.equal(text.includes('未登场'), false)
  assert.equal(text.includes('是他吗'), false)
  assert.equal(snapshot.events.length, 2)
  assert.equal(snapshot.events[0].importance, 'key')
  assert.equal(snapshot.stats.uncovered, 2)
  assert.equal(snapshot.stats.keyUncovered, 1)
  assert.equal(snapshot.previous.recap, '第一章：主角进了梦。')
  assert.deepEqual(snapshot.threads.map((item) => item.question), ['许愿的代价由谁承担'])
})

test('key beats are pinned even when the window is full', () => {
  const events = Array.from({ length: 40 }, (_, index) => ({ summary: '普通事件' + index, at: 200 + index }))
  events.unshift({ summary: '早期的关键转折', at: 199, importance: 'key' })
  const snapshot = buildConsolidationSnapshot({ space: 's', state: { events } })
  assert.equal(snapshot.events.length, CONSOLIDATE_LIMITS.maxEvents)
  assert.ok(snapshot.events.some((item) => item.summary === '早期的关键转折'))
})

test('a huge state is trimmed into the byte budget instead of throwing', () => {
  const events = Array.from({ length: 80 }, (_, index) => ({ summary: '很长的'.repeat(40) + index, at: index + 1 }))
  const characters = Array.from({ length: 20 }, (_, index) => ({
    name: '角色' + index,
    role: '路人',
    facts: Array.from({ length: 3 }, (_, fact) => ({ text: '设定'.repeat(30) + fact, evidence: 2 })),
  }))
  const snapshot = buildConsolidationSnapshot({ space: 's', state: { events, characters } })
  assert.ok(snapshot.stats.bytes <= CONSOLIDATE_LIMITS.maxInputBytes, String(snapshot.stats.bytes))
  assert.ok(snapshot.events.length >= 1)
})

test('the watermark prefers coversAt over at', () => {
  assert.equal(summaryWatermark({ at: 100, coversAt: 50 }), 50)
  assert.equal(summaryWatermark({ at: 100 }), 100)
  assert.equal(summaryWatermark(null), 0)
})

// ---- parsing ---------------------------------------------------------------

test('a single JSON object parses; a preface is tolerated', () => {
  const parsed = parseConsolidation('这里是想说的：{"recap":"一段话","spine":["一条要点"],"characters":[],"open":[],"closed":[]}')
  assert.equal(parsed.ok, true)
  assert.equal(parsed.value.recap, '一段话')
  assert.equal(parseConsolidation('不是 JSON').ok, false)
})

test('unknown fields are refused instead of silently dropped', () => {
  const parsed = parseConsolidation('{"recap":"x","spine":["y"],"mood":"紧张"}')
  assert.equal(parsed.ok, false)
  assert.equal(parsed.reason, 'unknown-field:mood')
})

// ---- validation ------------------------------------------------------------

test('a good answer passes', () => {
  const snapshot = snapshotFixture()
  const result = validateConsolidation({ recap: RECAP, spine: SPINE, characters: [{ name: '歐佩', role: '姐姐' }], open: ['许愿的代价'], closed: [] }, { snapshot })
  assert.equal(result.ok, true, result.reason)
  assert.equal(result.value.recap, RECAP)
})

test('a short recap, a long spine or an invented title is refused', () => {
  const snapshot = snapshotFixture()
  assert.equal(validateConsolidation({ recap: '太短', spine: SPINE }, { snapshot }).reason, 'recap-short')
  assert.equal(validateConsolidation({ recap: RECAP, spine: ['一二三四五六七八九十'.repeat(5)] }, { snapshot }).reason, 'spine-item')
  const invented = RECAP + '这一切都写在《不存在的作品》里。'
  assert.equal(validateConsolidation({ recap: invented, spine: SPINE }, { snapshot }).reason, 'invented-title')
})

test('a key beat that the recap forgot is refused', () => {
  const snapshot = snapshotFixture()
  const forgetful = '某部作品里主角许愿进入梦中，姐姐失声，最后回到标题。'.repeat(5)
  const result = validateConsolidation({ recap: forgetful, spine: SPINE }, { snapshot })
  assert.equal(result.ok, false)
  assert.equal(result.reason, 'dropped-key-beat')
})

test('an old recap cannot be replaced by a vaguer or identical one', () => {
  const shrunk = buildConsolidationSnapshot({
    space: 's',
    state: { summary: { text: RECAP.repeat(2), at: 1, coversAt: 1 }, events: [{ summary: 'x'.repeat(30), at: 2 }] },
  })
  assert.equal(validateConsolidation({ recap: RECAP, spine: SPINE }, { snapshot: shrunk }).reason, 'shrank')
  const same = buildConsolidationSnapshot({
    space: 's',
    state: { summary: { text: RECAP, at: 1, coversAt: 1 }, events: [{ summary: 'y'.repeat(30), at: 2 }] },
  })
  assert.equal(validateConsolidation({ recap: RECAP, spine: SPINE }, { snapshot: same }).reason, 'no-op')
})

test('a spoiler in the recap is refused', () => {
  const snapshot = snapshotFixture()
  const result = validateConsolidation({ recap: RECAP, spine: SPINE }, { snapshot, leaks: () => true })
  assert.equal(result.reason, 'spoiler')
})

test('merging keeps the chapter and revision bookkeeping in code', () => {
  const previous = { chapter: 1, text: '第一章的事', at: 100, rev: 1, spine: [] }
  const merged = mergeConsolidation(previous, { recap: RECAP, spine: SPINE }, { at: 5000, coveredAt: 4000, coveredCount: 3, model: 'p/m', source: 'auto' })
  assert.equal(merged.version, 2)
  assert.equal(merged.chapter, 2)
  assert.equal(merged.rev, 2)
  assert.equal(merged.coversAt, 4000)
  assert.equal(merged.coveredCount, 3)
  assert.equal(merged.model, 'p/m')
  assert.equal(merged.source, 'auto')
  assert.equal(mergeConsolidation(previous, { recap: '' }).text, '第一章的事')
})
