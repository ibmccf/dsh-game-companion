/**
 * Story memory: merge rules, spoiler gating and the digest budget.
 *
 * The cases come from a real session: ASR spelled the same character "卡丽拉" and
 * "卡莉拉" within a minute, the same announcement was reported twice, and the
 * spoiler gate is what keeps "艾尔希其实是所长" out of the prompt until the game
 * says so.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  DIGEST_BUDGET,
  SUMMARY_MIN_GAP_MS,
  appendEvent,
  formatDigest,
  nextSummary,
  normalizeCharacter,
  normalizeSummary,
  sameEvent,
  summaryGuard,
  upsertCharacter,
  upsertThread,
} from '../lib/memory.js'

test('a character needs a name', () => {
  assert.equal(normalizeCharacter({}), null)
  assert.equal(normalizeCharacter({ name: '   ' }), null)
  assert.deepEqual(normalizeCharacter({ name: '艾尔希', role: '所长' }), {
    name: '艾尔希',
    role: '所长',
    aliases: [],
    known: true,
    layer: 'observation',
  })
})

test('an explicit alias merges into the first record', () => {
  let state = { characters: [] }
  state = upsertCharacter(state.characters, { name: '卡莉拉', role: '同事' })
  assert.equal(state.created, true)
  const second = upsertCharacter(state.characters, { name: '卡丽拉', aliases: ['卡莉拉'] })
  assert.equal(second.created, false)
  assert.equal(second.characters.length, 1)
  assert.deepEqual(second.characters[0].aliases, ['卡丽拉'])
})

test('a near-match is suspected, not merged', () => {
  const first = upsertCharacter([], { name: '卡莉拉' })
  const second = upsertCharacter(first.characters, { name: '卡丽拉' })
  assert.equal(second.created, true)
  assert.equal(second.characters.length, 2)
  assert.equal(second.suspected, '卡莉拉')
  const unrelated = upsertCharacter(second.characters, { name: '欧文' })
  assert.equal(unrelated.suspected, null)
})

test('a later role fills in but does not blank the old one', () => {
  const first = upsertCharacter([], { name: '艾尔希' })
  const second = upsertCharacter(first.characters, { name: '艾尔希', role: '所长' })
  assert.equal(second.characters[0].role, '所长')
  const third = upsertCharacter(second.characters, { name: '艾尔希' })
  assert.equal(third.characters[0].role, '所长')
})

test('knowing the player has met them flips the spoiler flag', () => {
  const first = upsertCharacter([], { name: '卡兹米尔', known: false })
  assert.equal(first.characters[0].known, false)
  const second = upsertCharacter(first.characters, { name: '卡兹米尔', known: true })
  assert.equal(second.characters[0].known, true)
})

test('the same event twice is stored once', () => {
  const one = appendEvent([], { summary: '艾尔希来电，让欧文带新人去事务所' })
  assert.equal(one.added, true)
  const two = appendEvent(one.events, { summary: '艾尔希来电 让欧文带新人去事务所！' })
  assert.equal(two.added, false)
  assert.equal(two.events.length, 1)
})

test('sameEvent ignores punctuation and spacing', () => {
  assert.equal(sameEvent({ summary: '艾尔希：来电' }, { summary: '艾尔希 来电' }), true)
  assert.equal(sameEvent({ summary: '欧文失忆' }, { summary: '欧文做梦' }), false)
})

test('a thread opens once and closes by fuzzy match', () => {
  const opened = upsertThread([], { question: '那个能力是什么' })
  assert.equal(opened.created, true)
  const again = upsertThread(opened.threads, { question: '那个能力到底是什么' })
  assert.equal(again.threads.length, 1)
  const closed = upsertThread(again.threads, { question: '能力是什么', status: 'closed' })
  assert.equal(closed.closed, true)
  assert.equal(closed.threads[0].status, 'closed')
})

test('the digest lists people, open threads and the last beats', () => {
  const text = formatDigest({
    characters: [
      { name: '欧文', role: '主角', known: true },
      { name: '艾尔希', role: '所长', known: true },
    ],
    threads: [
      { question: '那个能力是什么', status: 'open' },
      { question: '六年前的案子', status: 'closed' },
    ],
    events: [
      { summary: '艾尔希来电', known: true },
      { summary: '欧文去事务所', known: true },
    ],
  })
  assert.ok(text.includes('人物：欧文(主角)、艾尔希(所长)'))
  assert.ok(text.includes('未解：那个能力是什么'))
  assert.equal(text.includes('六年前的案子'), false)
  assert.ok(text.includes('最近：艾尔希来电｜欧文去事务所'))
})

test('unknown characters never reach the digest', () => {
  const text = formatDigest({
    characters: [{ name: '陌生人', role: '？', known: false }],
    threads: [],
    events: [],
  })
  assert.equal(text, '')
})

test('the digest respects its budget', () => {
  const characters = Array.from({ length: 20 }, (_, i) => ({ name: '角色' + i, role: '路人甲', known: true }))
  const text = formatDigest({ characters, threads: [], events: [] }, { budget: 80 })
  assert.ok(text.length <= 80, text.length + ' chars')
})

test('an empty state produces no digest at all', () => {
  assert.equal(formatDigest({}), '')
  assert.equal(formatDigest({ characters: [], threads: [], events: [] }), '')
  assert.ok(DIGEST_BUDGET >= 200)
})

// ---- chapter summary -------------------------------------------------------

test('a summary becomes the first line and pushes covered events out', () => {
  const text = formatDigest({
    summary: { chapter: 1, text: '欧文接了六年前的案子，带新人去事务所', at: 1000 },
    characters: [{ name: '欧文', role: '主角', known: true }],
    threads: [{ question: '那个能力是什么', status: 'open' }],
    events: [
      { summary: '旧事件不该出现', known: true, at: 900 },
      { summary: '新事件', known: true, at: 1100 },
    ],
  })
  assert.ok(text.startsWith('前情：欧文接了六年前的案子'))
  assert.equal(text.includes('旧事件不该出现'), false)
  assert.ok(text.includes('最近：新事件'))
})

test('without a summary every event stays eligible', () => {
  const text = formatDigest({
    events: [{ summary: '事件一', known: true, at: 1 }, { summary: '事件二', known: true, at: 2 }],
  })
  assert.ok(text.includes('事件一') && text.includes('事件二'))
  assert.equal(text.includes('前情'), false)
})

test('the recap is capped so it cannot crowd out the rest', () => {
  const text = formatDigest({
    summary: { chapter: 1, text: '很'.repeat(400), at: 10 },
    characters: [{ name: '欧文', role: '主角', known: true }],
  })
  assert.ok(text.includes('人物：欧文(主角)'))
  assert.ok(text.split('\n')[0].length <= 164, 'recap line: ' + text.split('\n')[0].length)
})

test('chapter numbers are assigned by the plugin, not the model', () => {
  const first = nextSummary(null, { text: '第一章的事' }, 100)
  assert.equal(first.chapter, 1)
  const second = nextSummary(first, { text: '第二章的事' }, 200)
  assert.equal(second.chapter, 2)
  assert.equal(second.text, '第二章的事')
  assert.equal(nextSummary(second, { text: '' }, 300).chapter, 2)
})

test('the first summary is never blocked', () => {
  assert.deepEqual(summaryGuard(null, 1000), { ok: true, waitMs: 0 })
  assert.deepEqual(summaryGuard({ text: '' }, 1000), { ok: true, waitMs: 0 })
})

test('a rewrite has to wait out the floor', () => {
  const previous = { text: '第一章', at: 1000 }
  const blocked = summaryGuard(previous, 1000 + 60_000)
  assert.equal(blocked.ok, false)
  assert.equal(blocked.waitMs, 120_000)
  const allowed = summaryGuard(previous, 1000 + SUMMARY_MIN_GAP_MS)
  assert.equal(allowed.ok, true)
})

test('a summary without a timestamp is not blocked', () => {
  assert.deepEqual(summaryGuard({ text: '旧文件手改的' }, 5000), { ok: true, waitMs: 0 })
})

// ---- summary v2: spine, watermark, revision ---------------------------------

test('a v2 summary carries a bounded spine and its watermark', () => {
  const long = '很'.repeat(60)
  const summary = normalizeSummary({
    text: '第一章的事',
    spine: ['开场', long, '', '转折', '第四', '第五', '第六'],
    coversAt: 1234.6,
  })
  assert.equal(summary.spine.length, 5)
  assert.equal(summary.spine[1].length, 40)
  assert.equal(summary.coversAt, 1235)
  assert.deepEqual(normalizeSummary({ text: '旧文件' }), { text: '旧文件', spine: [], coversAt: 0 })
})

test('nextSummary stamps version, watermark and revision', () => {
  const first = nextSummary(null, { text: '第一章' }, 1000)
  assert.equal(first.version, 2)
  assert.equal(first.coversAt, 1000)
  assert.equal(first.rev, 1)
  assert.deepEqual(first.spine, [])
  const second = nextSummary(first, { text: '第一章改写', spine: ['开场'], coversAt: 900 }, 2000, 7)
  assert.equal(second.version, 2)
  assert.equal(second.rev, 2)
  assert.equal(second.coversAt, 900)
  assert.equal(second.coveredCount, 7)
  assert.deepEqual(second.spine, ['开场'])
  assert.equal(second.chapter, 2)
})

test('the digest filters by the watermark, not by the write time', () => {
  const text = formatDigest({
    summary: { version: 2, chapter: 1, text: '前情', at: 2000, coversAt: 1000, rev: 2, spine: ['开场转折'] },
    events: [
      { summary: '已被前情收走的旧事', known: true, at: 900 },
      { summary: '写摘要时刚到的新事', known: true, at: 1500 },
    ],
  })
  assert.equal(text.includes('已被前情收走的旧事'), false)
  assert.ok(text.includes('写摘要时刚到的新事'))
  // The spine is a checklist for the writer, not a second line for the prompt.
  assert.equal(text.includes('开场转折'), false)
})

test('a legacy summary without a watermark still filters by at', () => {
  const text = formatDigest({
    summary: { chapter: 1, text: '旧前情', at: 1000 },
    events: [{ summary: '旧事', known: true, at: 900 }, { summary: '新事', known: true, at: 1100 }],
  })
  assert.equal(text.includes('旧事'), false)
  assert.ok(text.includes('新事'))
})

test('hypotheses never reach the digest, inferences are marked', () => {
  const text = formatDigest({
    characters: [
      { name: '欧文', role: '主角', known: true, layer: 'observation' },
      { name: '神秘人', role: '?', known: true, layer: 'hypothesis' },
      { name: '艾尔希', role: '所长', known: true, layer: 'inference' },
    ],
    threads: [
      { question: '钥匙在哪', status: 'open', layer: 'observation' },
      { question: '是他吗', status: 'open', layer: 'hypothesis' },
    ],
    events: [
      { summary: '看到血', known: true, at: 1, layer: 'observation' },
      { summary: '猜是谋杀', known: true, at: 2, layer: 'hypothesis' },
      { summary: '可能有人来过', known: true, at: 3, layer: 'inference' },
    ],
  })
  assert.ok(text.includes('欧文'))
  assert.equal(text.includes('神秘人'), false)
  assert.equal(text.includes('是他吗'), false)
  assert.equal(text.includes('猜是谋杀'), false)
  assert.ok(text.includes('艾尔希(所长)（推断）'))
  assert.ok(text.includes('可能有人来过（推断）'))
})

test('a later observation upgrades a hypothesis', () => {
  const first = upsertCharacter([], { name: '欧文', layer: 'hypothesis' })
  assert.equal(first.characters[0].layer, 'hypothesis')
  const second = upsertCharacter(first.characters, { name: '欧文', layer: 'observation' })
  assert.equal(second.characters[0].layer, 'observation')
  assert.ok(formatDigest({ characters: second.characters }).includes('欧文'))
})

test('an event repeat with stronger evidence upgrades in place', () => {
  const first = appendEvent([], { summary: '走廊有人', layer: 'hypothesis' }, 1)
  const second = appendEvent(first.events, { summary: '走廊有人', layer: 'observation' }, 2)
  assert.equal(second.added, false)
  assert.equal(second.updated, true)
  assert.equal(second.events.length, 1)
  assert.equal(second.events[0].layer, 'observation')
})
