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
  appendEvent,
  formatDigest,
  normalizeCharacter,
  sameEvent,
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
