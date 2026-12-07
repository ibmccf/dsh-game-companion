/**
 * The semantic layer: normalisation, the exact index, de-dupe and recall.
 *
 * These numbers are the contract, not samples. De-duplication is decided by
 * `>=` at the threshold (a tie is a duplicate, 0.001 under is not); recall hides
 * the last 90 s of lines so the companion does not repeat what the player just
 * heard; the index is exact at 2000 × 512 and has to stay that way, because an
 * ANN would change what "nearest" means without changing the use case.
 */

import assert from 'node:assert/strict'
import { performance } from 'node:perf_hooks'
import test from 'node:test'

import {
  DEDUP_WINDOW_SEC,
  INDEX_CAPACITY,
  RECALL_ECHO_MS,
  TEXT_SAME_THRESHOLD,
  bigramOverlap,
  collectRecallCorpus,
  cosineUnit,
  createVectorIndex,
  l2normalize,
  planDedup,
  selectRecall,
} from '../lib/semantic.js'

const close = (actual, expected, tolerance = 1e-6) => {
  assert.ok(Math.abs(actual - expected) <= tolerance, actual + ' is not within ' + tolerance + ' of ' + expected)
}

// ---- l2normalize -----------------------------------------------------------

test('l2normalize turns a vector into a unit vector', () => {
  const unit = l2normalize([3, 4])
  assert.ok(unit instanceof Float32Array)
  assert.equal(unit.length, 2)
  close(unit[0], 0.6)
  close(unit[1], 0.8)
  // The stored form is what makes search a plain dot product.
  close(unit[0] ** 2 + unit[1] ** 2, 1)
})

test('normalising twice changes nothing', () => {
  const once = l2normalize([1, 2, 3, 4])
  const twice = l2normalize(once)
  assert.equal(twice.length, once.length)
  for (let i = 0; i < once.length; i += 1) close(twice[i], once[i])
  close(l2normalize(once)[0] ** 2 + l2normalize(once)[1] ** 2 + l2normalize(once)[2] ** 2 + l2normalize(once)[3] ** 2, 1)
})

test('a zero or broken vector comes back finite, never NaN', () => {
  const zero = l2normalize([0, 0, 0])
  assert.equal(zero.length, 3)
  assert.ok(Array.from(zero).every((value) => value === 0))

  const broken = l2normalize([Number.NaN, Infinity, -Infinity, 5])
  assert.equal(broken.length, 4)
  assert.ok(Array.from(broken).every((value) => Number.isFinite(value)))
  close(broken[3], 1)

  assert.equal(l2normalize(null, 3).length, 3)
  assert.equal(l2normalize(undefined).length, 0)
  assert.equal(l2normalize('not a vector').length, 0)
  assert.ok(Array.from(l2normalize([Number.NaN])).every((value) => value === 0))
})

test('dim truncates or zero-pads', () => {
  const two = l2normalize([1, 1, 1], 2)
  assert.equal(two.length, 2)
  close(two[0], Math.SQRT1_2)
  close(two[1], Math.SQRT1_2)

  const padded = l2normalize([1], 4)
  assert.equal(padded.length, 4)
  assert.equal(padded[0], 1)
  assert.equal(padded[3], 0)
})

// ---- cosineUnit ------------------------------------------------------------

test('a unit vector has cosine 1 with itself', () => {
  const vector = l2normalize([2, -3, 6])
  close(cosineUnit(vector, vector), 1)
  close(cosineUnit(vector, l2normalize([4, -6, 12])), 1)
  assert.equal(cosineUnit([1, 0], [1, 0]), 1)
})

test('orthogonal and unusable vectors score 0', () => {
  assert.equal(cosineUnit([1, 0], [0, 1]), 0)
  assert.equal(cosineUnit([2, 0], [0, 3]), 0)
  assert.equal(cosineUnit([1, 0], [-1, 0]), -1)
  assert.equal(cosineUnit(null, [1, 0]), 0)
  assert.equal(cosineUnit([], [1, 2]), 0)
  assert.equal(cosineUnit([Number.NaN, 1], [1, 0]), 0)
  // Floating error above 1 is clamped instead of reported.
  assert.equal(cosineUnit([2, 0], [1, 0]), 1)
})

// ---- createVectorIndex -----------------------------------------------------

test('search ranks the nearest stored lines first', () => {
  const index = createVectorIndex({ dim: 2 })
  assert.equal(index.size, 0)
  assert.deepEqual(index.search([1, 0], 2), [])
  assert.deepEqual(index.add('北方', [1, 0], 1_100), { added: true, evicted: null })
  index.add('东方', [0, 1], 1_200)
  index.add('南方', [-1, 0], 1_300)

  const hits = index.search([1, 0], 2)
  assert.equal(hits.length, 2)
  assert.equal(hits[0].text, '北方')
  close(hits[0].score, 1)
  assert.equal(hits[0].at, 1_100)
  assert.equal(hits[1].text, '东方')
  close(hits[1].score, 0)

  // A raw, unnormalised query is normalised on the way in too.
  index.add('西北', [3, 4], 1_400)
  const scaled = index.search([30, 40], 1)[0]
  assert.equal(scaled.text, '西北')
  close(scaled.score, 1)
})

test('one sentence is stored once and its last-seen stamp refreshes', () => {
  const index = createVectorIndex({ dim: 2 })
  index.add('同一句', [3, 4], 1_000)
  assert.deepEqual(index.add(' 同一句 ', [3, 4], 2_000), { added: false, evicted: null })
  assert.equal(index.size, 1)
  assert.equal(index.get('同一句').at, 2_000)
  assert.equal(index.search([3, 4], 5).length, 1)
  assert.equal(index.get('没存过'), null)
  assert.equal(index.add('', [1, 0], 2_000).added, false)
  assert.equal(index.add('没有向量', null, 2_000).added, false)
})

test('a full index evicts whatever was seen longest ago', () => {
  const index = createVectorIndex({ dim: 2, capacity: 2 })
  index.add('A', [1, 0], 100)
  index.add('B', [0, 1], 200)
  // Touching B makes A the least recently seen entry, despite arrival order.
  assert.deepEqual(index.add('B', [0, 1], 300), { added: false, evicted: null })

  const third = index.add('C', [-1, 0], 400)
  assert.deepEqual(third, { added: true, evicted: 'A' })
  assert.equal(index.size, 2)
  assert.equal(index.get('A'), null)
  assert.equal(index.get('C').at, 400)
  assert.equal(index.search([0, 1], 1)[0].text, 'B')
})

test('a different dimensionality clears the old space', () => {
  const index = createVectorIndex({ dim: 2, capacity: 4 })
  index.add('二维', [1, 0], 100)
  index.add('另一个二维', [0, 1], 200)
  assert.equal(index.size, 2)

  const change = index.add('三维', [1, 2, 3], 300)
  assert.deepEqual(change, { added: true, evicted: null })
  assert.equal(index.dim, 3)
  assert.equal(index.size, 1)
  assert.equal(index.get('二维'), null)
  close(index.search([1, 2, 3], 1)[0].score, 1)
  // A query from the old space is not silently padded into the new one.
  assert.deepEqual(index.search([1, 0], 1), [])
})

test('defaults, clear and degenerate options stay safe', () => {
  const index = createVectorIndex()
  assert.equal(index.dim, 0)
  assert.equal(index.capacity, INDEX_CAPACITY)
  assert.equal(index.size, 0)
  assert.deepEqual(index.search([1, 0], 3), [])

  // No declared dimensionality: the first vector decides it.
  assert.equal(index.add('先来', [2, 0], 100).added, true)
  assert.equal(index.dim, 2)
  index.clear()
  assert.equal(index.size, 0)
  assert.deepEqual(index.search([1, 0], 3), [])
  assert.equal(index.add('后来', [0, 3], 200).added, true)
  assert.equal(index.size, 1)

  const broken = createVectorIndex({ dim: Number.NaN, capacity: Number.NaN })
  assert.equal(broken.dim, 0)
  assert.equal(broken.capacity, INDEX_CAPACITY)
})

// ---- planDedup -------------------------------------------------------------

test('the threshold boundary is inclusive and 0.001 under is not', () => {
  const candidate = { text: '那把钥匙在抽屉里', vector: [1, 0], at: 10_000 }
  const threshold = TEXT_SAME_THRESHOLD
  const unit = (cosine) => [cosine, Math.sqrt(1 - cosine ** 2)]

  const onBoundary = planDedup({
    candidate,
    recent: [{ text: '抽屉里的钥匙', vector: unit(threshold), at: 9_000 }],
    threshold,
  })
  assert.equal(onBoundary.duplicate, true)
  assert.equal(onBoundary.bestText, '抽屉里的钥匙')
  assert.equal(onBoundary.bestAt, 9_000)
  close(onBoundary.bestScore, threshold)

  const under = planDedup({
    candidate,
    recent: [{ text: '抽屉里的钥匙', vector: unit(threshold - 0.001), at: 9_000 }],
    threshold,
  })
  assert.equal(under.duplicate, false)
  assert.ok(under.bestScore < threshold)

  const above = planDedup({
    candidate,
    recent: [{ text: '抽屉里的钥匙', vector: unit(threshold + 0.05), at: 9_000 }],
    threshold,
  })
  assert.equal(above.duplicate, true)
})

test('only entries inside the window are compared', () => {
  const candidate = { text: '昨晚下着雨', vector: [1, 0], at: 1_000_000 }
  const edge = { text: '昨晚下雨了', vector: [1, 0], at: 1_000_000 - DEDUP_WINDOW_SEC * 1000 }
  assert.equal(planDedup({ candidate, recent: [edge] }).duplicate, true)

  const past = { ...edge, at: edge.at - 1 }
  assert.deepEqual(
    planDedup({ candidate, recent: [past] }),
    { duplicate: false, bestScore: 0, bestText: '', bestAt: 0 },
  )
  assert.equal(planDedup({ candidate, recent: [past], windowSec: 300 }).duplicate, true)

  // No timestamp is not an expired timestamp: compare rather than forget.
  assert.equal(planDedup({ candidate, recent: [{ text: '昨晚下雨了', vector: [1, 0] }] }).duplicate, true)
})

test('empty, symbol-only and malformed candidates say no', () => {
  const empty = { duplicate: false, bestScore: 0, bestText: '', bestAt: 0 }
  assert.deepEqual(planDedup({ candidate: null, recent: [] }), empty)
  assert.deepEqual(planDedup({}), empty)
  assert.deepEqual(planDedup({ candidate: { text: '   ' } }), empty)
  assert.deepEqual(planDedup({ candidate: { text: '有字' }, recent: 'nope' }), empty)

  for (const text of ['……', '？！——', '♪♪♪', '「」', ' · ']) {
    const plan = planDedup({
      candidate: { text, at: 1 },
      recent: [{ text, vector: [1, 0], at: 1 }],
      threshold: 0,
    })
    // Even a threshold of 0 must not call punctuation a remembered claim.
    assert.equal(plan.duplicate, false)
  }
})

test('without matching vectors de-duplication falls back to bigram overlap', () => {
  const candidate = { text: '只记得名字', at: 50_000 }
  const reworded = planDedup({ candidate, recent: [{ text: '只记得名字了', at: 49_000 }] })
  assert.equal(reworded.duplicate, true)
  assert.equal(reworded.bestText, '只记得名字了')
  assert.ok(reworded.bestScore >= TEXT_SAME_THRESHOLD)

  assert.equal(
    planDedup({ candidate, recent: [{ text: '抽屉里有把钥匙', at: 49_000 }] }).duplicate,
    false,
  )

  // Dimensions that do not match are the same case: compare the text.
  const mismatched = planDedup({
    candidate: { ...candidate, vector: [1, 0] },
    recent: [{ text: '只记得名字了', vector: [1, 0, 0], at: 49_000 }],
  })
  assert.equal(mismatched.duplicate, true)
})

// ---- selectRecall ----------------------------------------------------------

test('recall is ordered by score and capped at topN', () => {
  const now = 1_000_000
  const hits = [
    { text: '甲', score: 0.2, at: now - 500_000, kind: 'event' },
    { text: '乙', score: 0.9, at: now - 500_000, kind: 'thread' },
    { text: '丙', score: 0.5, at: now - 500_000 },
    { text: '丁', score: 0.7, at: now - 500_000, kind: 'character' },
  ]
  const recall = selectRecall({ hits, topN: 3, budget: 100, now })
  assert.deepEqual(recall.lines.map((line) => line.text), ['乙', '丁', '丙'])
  assert.equal(recall.chars, 3)
  assert.equal(recall.lines[0].kind, 'thread')
  assert.equal(recall.lines[1].kind, 'character')
  assert.equal(recall.lines[2].kind, 'memory')
  assert.equal(recall.lines[0].at, now - 500_000)
  assert.deepEqual(recall.lines[0], { text: '乙', score: 0.9, at: now - 500_000, kind: 'thread' })

  assert.deepEqual(selectRecall({ hits, topN: 0, budget: 100, now }), { lines: [], chars: 0 })
  assert.equal(selectRecall({ hits, budget: 100, now }).lines.length, 4)
})

test('the character budget drops whole lines instead of slicing them', () => {
  const now = 2_000_000
  const old = now - 500_000
  const long = '这是一条很长很长的句子占位置'
  const hits = [
    { text: long, score: 0.95, at: old },
    { text: '四个字', score: 0.9, at: old },
    { text: '两个字', score: 0.8, at: old },
  ]

  const tight = selectRecall({ hits, topN: 5, budget: 4, now })
  assert.deepEqual(tight.lines.map((line) => line.text), ['四个字'])
  assert.equal(tight.chars, 3)
  assert.ok(tight.lines.every((line) => line.text === long || !long.includes(line.text)))

  // Exactly on the budget is still inside it.
  const exact = selectRecall({ hits, topN: 5, budget: 6, now })
  assert.deepEqual(exact.lines.map((line) => line.text), ['四个字', '两个字'])
  assert.equal(exact.chars, 6)

  assert.deepEqual(selectRecall({ hits, topN: 5, budget: 0, now }), { lines: [], chars: 0 })
})

test('lines heard in the last 90 seconds are not recalled', () => {
  const now = 3_000_000
  const hits = [
    { text: '刚刚听到', score: 0.99, at: now - 89_999 },
    { text: '正好九十秒', score: 0.8, at: now - RECALL_ECHO_MS },
    { text: '时间未知', score: 0.7 },
  ]
  const recall = selectRecall({ hits, topN: 5, budget: 100, now })
  assert.deepEqual(recall.lines.map((line) => line.text), ['正好九十秒', '时间未知'])
  assert.equal(recall.lines[1].at, 0)

  // A line stamped "now" was just heard.
  assert.equal(selectRecall({ hits: [{ text: '此刻', at: now }], now, budget: 10 }).lines.length, 0)
})

test('identical text collapses to its best-scoring occurrence', () => {
  const now = 4_000_000
  const old = now - 500_000
  const hits = [
    { text: '同一句', score: 0.6, at: old },
    { text: '同一句', score: 0.95, at: old },
    { text: '另一句', score: 0.7, at: old },
  ]
  const recall = selectRecall({ hits, topN: 5, budget: 100, now })
  assert.equal(recall.lines.length, 2)
  assert.deepEqual(recall.lines.map((line) => line.text), ['同一句', '另一句'])
  assert.equal(recall.lines[0].score, 0.95)
  assert.equal(recall.chars, 6)
})

test('malformed hits and very long text never break a recall', () => {
  const now = 5_000_000
  const old = now - 500_000
  assert.deepEqual(selectRecall({}), { lines: [], chars: 0 })
  assert.deepEqual(selectRecall({ hits: null, now }), { lines: [], chars: 0 })

  const long = '字'.repeat(200_000)
  const recall = selectRecall({
    hits: [
      null,
      42,
      '句子',
      {},
      { text: null },
      { text: '正常', score: Number.NaN, at: 'yesterday' },
      { text: long, score: 1, at: old },
      { text: '短句', score: 0.5, at: old },
    ],
    topN: 9,
    budget: 10,
    now,
  })
  assert.deepEqual(recall.lines.map((line) => line.text), ['短句', '正常'])
  assert.equal(recall.lines[0].score, 0.5)
  assert.equal(recall.lines[1].score, 0)
  assert.equal(recall.lines[1].at, 0)
  assert.equal(recall.lines[1].kind, 'memory')
  assert.equal(recall.chars, 4)

  assert.deepEqual(selectRecall({ hits: [{ text: '无分数' }], now, budget: 10 }).lines, [
    { text: '无分数', score: 0, at: 0, kind: 'memory' },
  ])
})

// ---- bigramOverlap ---------------------------------------------------------

test('the same claim overlaps completely', () => {
  assert.equal(bigramOverlap('钥匙在抽屉里', '钥匙在抽屉里'), 1)
  // OCR punctuation and spacing do not change identity.
  assert.equal(bigramOverlap('钥匙 在，抽屉里。', '钥匙在抽屉里'), 1)
  assert.equal(bigramOverlap('Hello World', 'hello  world'), 1)
})

test('unrelated lines barely overlap', () => {
  assert.equal(bigramOverlap('钥匙在抽屉里', '窗外下着大雨'), 0)
  assert.equal(bigramOverlap('他说今晚会来', '她打开了门'), 0)
  assert.ok(bigramOverlap('钥匙在抽屉里', '完全不相干的一句话') <= 0.2)
})

test('short and absurdly long text still has a defined answer', () => {
  assert.equal(bigramOverlap('好', '好'), 1)
  assert.equal(bigramOverlap('好', '坏'), 0)
  // One character cannot prove containment of a longer line.
  assert.equal(bigramOverlap('好', '你好'), 0)
  assert.equal(bigramOverlap('AB', 'ab'), 1)
  assert.equal(bigramOverlap(null, undefined), 0)
  assert.equal(bigramOverlap('', '好'), 0)

  const long = '重复出现的一句话'.repeat(4_000)
  assert.equal(bigramOverlap(long, long + '。'), 1)
  assert.equal(bigramOverlap(long, '窗外下着大雨'.repeat(4_000)), 0)
})

// ---- the size the design documents ----------------------------------------

test('the exact 2000 x 512 search stays under 5 ms', () => {
  const dimension = 512
  let seed = 0x2f6e2b1
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed / 0x100000000
  }
  const index = createVectorIndex({ dim: dimension, capacity: INDEX_CAPACITY })
  const vectors = []
  for (let line = 0; line < INDEX_CAPACITY; line += 1) {
    const vector = new Array(dimension)
    for (let i = 0; i < dimension; i += 1) vector[i] = random() * 2 - 1
    vectors.push(vector)
    index.add('第' + line + '句', vector, line + 1)
  }
  assert.equal(index.size, INDEX_CAPACITY)

  const query = vectors[1234]
  for (let warmup = 0; warmup < 10; warmup += 1) index.search(query, 5)
  const timings = []
  for (let round = 0; round < 15; round += 1) {
    const started = performance.now()
    index.search(query, 5)
    timings.push(performance.now() - started)
  }
  timings.sort((a, b) => a - b)
  const median = timings[7]
  assert.ok(median < 5, 'median search ' + median.toFixed(2) + ' ms is not under 5 ms')

  const top = index.search(query, 1)[0]
  assert.equal(top.text, '第1234句')
  close(top.score, 1, 1e-5)
})

test('the recall corpus carries subtitles, self lines and memory lines', () => {
  const corpus = collectRecallCorpus({
    screenLines: [{ text: '华音说她只记得名字', at: 1000 }, { text: '  ', at: 2000 }],
    selfLines: ['门口那只企鹅能存档', '门口那只企鹅能存档'],
    memoryLines: ['人物：华音(病人)', '未解：谁把她送进来的'],
  })
  assert.deepEqual(corpus.map((entry) => entry.kind), ['subtitle', 'self', 'memory', 'memory'])
  assert.deepEqual(corpus.map((entry) => entry.text), [
    '华音说她只记得名字',
    '门口那只企鹅能存档',
    '人物：华音(病人)',
    '未解：谁把她送进来的',
  ])
  // A subtitle keeps its stamp; memory lines are old by definition.
  assert.equal(corpus[0].at, 1000)
  assert.equal(corpus[2].at, 0)
})

test('the corpus drops duplicates across sources and honours the window caps', () => {
  const corpus = collectRecallCorpus({
    screenLines: [{ text: '同一句', at: 1 }, { text: '第二句', at: 2 }, { text: '第三句', at: 3 }],
    selfLines: ['同一句'],
    memoryLines: ['第二句', '记忆行'],
    maxScreen: 2,
  })
  // The cap keeps the last two subtitles, so 「同一句」 only survives via the
  // self-line it also appeared in; 「第二句」 is then dropped as a duplicate of
  // the subtitle already seen.
  assert.deepEqual(corpus.map((entry) => entry.text), ['第二句', '第三句', '同一句', '记忆行'])
  assert.deepEqual(collectRecallCorpus({}), [])
})

test('memory lines survive the 90 second echo guard', () => {
  const now = 1_000_000
  const corpus = collectRecallCorpus({ memoryLines: ['人物：华音(病人)'] })
  const hits = corpus.map((entry) => ({ text: entry.text, at: entry.at, score: 0.9, kind: entry.kind }))
  const picked = selectRecall({ hits, topN: 3, budget: 180, now })
  assert.equal(picked.lines.length, 1)
  assert.equal(picked.lines[0].kind, 'memory')
})
