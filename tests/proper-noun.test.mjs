/**
 * Candidate proper nouns: repetition plus context, never markup.
 *
 * The fixtures are shaped like the three speaker conventions a game may use —
 * no markup at all, `【名字】`, `〈名字〉` — because the whole point of the module is
 * that none of them is special.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  createCandidateTracker,
  dedupeCandidates,
  scanLine,
  splitLines,
} from '../lib/proper-noun.js'

/** Feed [{text, source}] in order and return the candidate list. */
function track(lines, options = {}) {
  const tracker = createCandidateTracker(options)
  for (const line of lines) tracker.feed({ text: line, source: 'ocr', at: 1 })
  return tracker
}

test('splitLines cuts on sentence punctuation and newlines', () => {
  assert.deepEqual(splitLines('你是谁。我是小诺！'), ['你是谁', '我是小诺'])
  assert.deepEqual(splitLines('没有标点的一句话'), ['没有标点的一句话'])
  assert.deepEqual(splitLines('   '), [])
})

test('scanLine finds naming cues and bracket context', () => {
  const hits = scanLine('我是小诺')
  const term = hits.find((hit) => hit.term === '小诺')
  assert.ok(term, 'expected 小诺 in the scan')
  assert.equal(term.nameCtx, 1)
  assert.equal(term.proper, 1)

  const quoted = scanLine('【唐天香】').find((hit) => hit.term === '唐天香')
  assert.ok(quoted)
  assert.ok(quoted.quoted > 0)
})

test('a name introduced in dialogue is a candidate with no markup at all', () => {
  const tracker = track([
    '我是林静',
    '林静说她会晚一点回来',
    '别担心林静了',
  ])
  const terms = tracker.top().map((candidate) => candidate.term)
  assert.ok(terms.includes('林静'), 'expected 林静, got ' + terms.join(','))
  const entry = tracker.top().find((candidate) => candidate.term === '林静')
  assert.equal(entry.evidence, 'name')
  assert.ok(entry.samples.length > 0)
})

test('【名字】 markup works without any special case in the code', () => {
  const tracker = track([
    '【唐天香】你终于来了',
    '【唐天香】路上还顺利吗',
    '她回头看了一眼',
  ])
  const terms = tracker.top().map((candidate) => candidate.term)
  assert.ok(terms.includes('唐天香'), 'expected 唐天香, got ' + terms.join(','))
  assert.equal(tracker.top().find((candidate) => candidate.term === '唐天香').evidence, 'quoted')
})

test('〈名字〉 markup works the same way', () => {
  const tracker = track([
    '〈松崎百合〉请多指教',
    '〈松崎百合〉我先走了',
    '走廊的灯闪了一下',
  ])
  const terms = tracker.top().map((candidate) => candidate.term)
  assert.ok(terms.includes('松崎百合'), 'expected 松崎百合, got ' + terms.join(','))
})

test('ordinary repeated words are not candidates', () => {
  const tracker = track([
    '我知道这个房间',
    '你知道这里有多危险吗',
    '我知道你在想什么',
    '但现在不是说这个的时候',
    '其实我早就知道',
  ])
  const terms = tracker.top().map((candidate) => candidate.term)
  for (const noise of ['知道', '这个', '现在', '知道', '其实']) {
    assert.ok(!terms.includes(noise), `${noise} should not be a candidate, got ${terms.join(',')}`)
  }
})

test('a word that only appears once is not a candidate', () => {
  const tracker = track(['艾尔希打来电话'])
  assert.deepEqual(tracker.top().map((candidate) => candidate.term), [])
})

test('the same word in two sources scores above one source', () => {
  const one = track(['我是林静', '林静说她会来'])
  const two = createCandidateTracker()
  for (const [text, source] of [['我是林静', 'ocr'], ['林静说她会来', 'asr']]) {
    two.feed({ text, source, at: 1 })
  }
  const scoreOf = (tracker) => tracker.top().find((candidate) => candidate.term === '林静').score
  assert.ok(scoreOf(two) > scoreOf(one))
  assert.deepEqual(two.top().find((candidate) => candidate.term === '林静').sources.sort(), ['asr', 'ocr'])
})

test('peekNew does not consume, markAnnounced does', () => {
  const tracker = track(['我是小诺', '小诺就是玩家哟'])
  const first = tracker.peekNew({ limit: 3 })
  assert.ok(first.some((candidate) => candidate.term === '小诺'))
  assert.ok(tracker.peekNew({ limit: 3 }).some((candidate) => candidate.term === '小诺'), 'peek must be repeatable')
  tracker.markAnnounced(first.map((candidate) => candidate.term))
  assert.deepEqual(tracker.peekNew({ limit: 3 }), [])
})

test('pruning a fragment: a longer string that only contains a stronger one is dropped', () => {
  const ranked = dedupeCandidates([
    { term: '小诺', score: 40, samples: ['x'] },
    { term: '小诺就是', score: 40, samples: ['x'] },
    { term: '林静', score: 30, samples: ['x'] },
  ])
  assert.deepEqual(ranked.map((candidate) => candidate.term), ['小诺', '林静'])
})

test('reset clears the session so one game cannot leak into the next', () => {
  const tracker = track(['我是小诺', '小诺就是玩家'])
  assert.ok(tracker.known().length > 0)
  tracker.reset()
  assert.deepEqual(tracker.known(), [])
  tracker.feed({ text: '我是林静', source: 'ocr', at: 1 })
  tracker.feed({ text: '林静笑了笑', source: 'ocr', at: 2 })
  assert.deepEqual(tracker.known(), ['林静'])
})
