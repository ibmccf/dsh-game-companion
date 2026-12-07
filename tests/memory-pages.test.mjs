/**
 * Facts and the character page: what a person is known for, and how much that is
 * worth when the digest only has 380 characters.
 *
 * The cases come from the real 诡异病院 session: the companion kept writing the
 * same memory loss three ways ("只记得名字" / "只记得名字了"), the digest needs the
 * strongest line rather than the first, and an old characters.json has no facts
 * field at all. The old memory tests already pin the five-key character shape;
 * this file pins the fields added on top of it.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  MAX_FACTS_PER_CHARACTER,
  addFact,
  formatCharacterPage,
  formatDigest,
  normalizeCharacter,
  scoreFact,
  upsertCharacter,
} from '../lib/memory.js'

const NOW = Date.now()

/** Twelve claims that share no bigram: the fact cap is the only thing they test. */
const FACTS = ['血迹', '哭声', '钥匙', '旧照片', '停电', '铁门', '水渍', '药瓶', '录音机', '脚印', '病历', '名字']

const person = (extra = {}) => ({ name: '华音', role: '病人', aliases: [], known: true, layer: 'observation', ...extra })

test('an old character record still normalizes to the five original keys', () => {
  assert.deepEqual(normalizeCharacter({ name: '华音' }), {
    name: '华音',
    role: '',
    aliases: [],
    known: true,
    layer: 'observation',
  })
  // 新字段只在输入里有的时候才出现：旧文件回写后仍是原样。
  const extended = normalizeCharacter({
    name: '华音',
    facts: [{ text: '只记得名字', evidence: 9, source: '字幕', at: NOW }],
    firstSeenAt: NOW - 1000,
  })
  assert.deepEqual(extended.facts, [{ text: '只记得名字', evidence: 3, at: NOW, source: '字幕' }])
  assert.equal(extended.firstSeenAt, NOW - 1000)
  assert.equal('lastSeenAt' in extended, false)
  assert.equal(normalizeCharacter({ name: '华音', facts: [{ text: '   ' }] }).facts, undefined)
})

test('a reworded fact merges and keeps the stronger evidence', () => {
  const base = person()
  const first = addFact(base, { text: '只记得名字', evidence: 1, at: NOW })
  assert.equal(first.added, true)
  assert.equal(first.reason, 'created')
  assert.equal(first.character.facts.length, 1)
  // 不原地改调用方的对象：返回值才是权威。
  assert.equal(base.facts, undefined)

  const upgraded = addFact(first.character, { text: '只记得名字了', evidence: 3, at: NOW + 1, source: '字幕' })
  assert.equal(upgraded.added, false)
  assert.equal(upgraded.reason, 'upgraded')
  assert.equal(upgraded.character.facts.length, 1)
  assert.equal(upgraded.character.facts[0].evidence, 3)
  assert.equal(upgraded.character.facts[0].source, '字幕')

  // 低证据的重复说法不能把高证据冲淡。
  const repeated = addFact(upgraded.character, { text: '只记得名字', evidence: 0, at: NOW + 2 })
  assert.equal(repeated.reason, 'duplicate')
  assert.equal(repeated.character.facts[0].evidence, 3)
  assert.ok(repeated.character.lastSeenAt >= NOW + 2)

  const empty = addFact(base, { text: '   ' })
  assert.equal(empty.added, false)
  assert.equal(empty.reason, 'empty')
})

test('evidence dominates the score, freshness breaks the tie', () => {
  assert.equal(scoreFact({ evidence: 3, at: NOW }), 30)
  assert.equal(scoreFact({ evidence: 3, at: NOW - 20 * 60_000 }), 28)
  assert.equal(scoreFact({ evidence: 1, at: NOW - 200 * 60_000 }), 0)
  assert.equal(scoreFact({ evidence: 3, at: NOW, negated: true }), 0)
  assert.equal(scoreFact({ evidence: 0, at: NOW }), 0)
  assert.ok(scoreFact({ evidence: 2, at: NOW - 5 * 60_000 }) > scoreFact({ evidence: 1, at: NOW }))
})

test('the digest shows the strongest facts after the name', () => {
  const known = addFact(
    addFact(person(), { text: '只记得名字', evidence: 3, at: NOW }).character,
    { text: '害怕走廊', evidence: 1, at: NOW },
  ).character
  const digest = formatDigest({ characters: [known] })
  assert.ok(digest.includes('人物：华音(病人)：只记得名字；害怕走廊'), digest)

  const one = formatDigest({ characters: [known] }, { maxFactsPerCharacter: 1 })
  assert.ok(one.includes('：只记得名字'))
  assert.equal(one.includes('害怕走廊'), false)

  const none = formatDigest({ characters: [known] }, { maxFactsPerCharacter: 0 })
  assert.ok(none.includes('人物：华音(病人)'))
  assert.equal(none.includes('只记得名字'), false)
})

test('low-evidence facts stay on the page but out of the digest', () => {
  const known = addFact(
    addFact(person(), { text: '只是传闻', evidence: 0, at: NOW }).character,
    { text: '亲眼看她进病房', evidence: 2, at: NOW },
  ).character
  const digest = formatDigest({ characters: [known] })
  assert.equal(digest.includes('只是传闻'), false)
  assert.ok(digest.includes('亲眼看她进病房'))
  const page = formatCharacterPage({ characters: [known] }, '华音')
  assert.ok(page.includes('只是传闻（证据 0/3·未证）'))
})

test('a full character evicts the weakest and oldest fact', () => {
  let full = person()
  for (let i = 0; i < FACTS.length; i += 1) {
    full = addFact(full, { text: FACTS[i], evidence: 2, at: NOW + i * 1000 }).character
  }
  assert.equal(full.facts.length, MAX_FACTS_PER_CHARACTER)
  assert.equal(MAX_FACTS_PER_CHARACTER, 12)

  const sameEvidence = addFact(full, { text: '新来的事实', evidence: 2, at: NOW + 60_000 })
  assert.equal(sameEvidence.character.facts.length, 12)
  // 同证据时最旧的先出局。
  assert.equal(sameEvidence.character.facts.some((fact) => fact.text === '血迹'), false)
  assert.equal(sameEvidence.character.facts.some((fact) => fact.text === '新来的事实'), true)

  let weak = addFact(person(), { text: '道听途说', evidence: 0, at: NOW }).character
  for (let i = 0; i < FACTS.length - 1; i += 1) {
    weak = addFact(weak, { text: FACTS[i], evidence: 2, at: NOW + i * 1000 }).character
  }
  assert.equal(weak.facts.length, 12)
  const weakEvicted = addFact(weak, { text: '新来的事实', evidence: 2, at: NOW + 60_000 })
  assert.equal(weakEvicted.character.facts.length, 12)
  assert.equal(weakEvicted.character.facts.some((fact) => fact.text === '道听途说'), false)

  // 新事实自己最弱时整条不收，证据分不会被一条传闻拉低。
  const refused = addFact(full, { text: '无凭无据', evidence: 0, at: NOW + 90_000 })
  assert.equal(refused.added, false)
  assert.equal(refused.reason, 'evicted')
  assert.equal(refused.character.facts.length, 12)
})

test('the digest stays inside its budget and keeps the people line', () => {
  const many = Array.from({ length: 8 }, (_, i) => person({
    name: '角色' + i,
    role: '路人',
    facts: [
      { text: FACTS[i] + i, evidence: 2, at: NOW },
      { text: FACTS[(i + 6) % 12] + i, evidence: 1, at: NOW },
    ],
  }))
  const digest = formatDigest({
    characters: many,
    threads: [{ question: '门在哪', status: 'open' }],
    events: [{ summary: '有人敲门', known: true, at: 1 }],
  }, { budget: 120 })
  assert.ok(digest.length <= 120, digest.length + ' chars: ' + digest)
  assert.ok(digest.includes('人物：角色0'), digest)
  // 超支时先砍「最近」：它整行消失，而人名旁的事实还留着。
  assert.equal(digest.includes('最近：'), false)
  assert.match(digest, /人物：角色0\(路人\)：/)

  // 有前情时也先保住人物行：旧版会把短的人名行整个删掉。
  const tight = formatDigest({
    summary: { text: '很'.repeat(200), at: 1 },
    characters: many,
    threads: [{ question: '门在哪', status: 'open' }],
    events: [{ summary: '有人敲门', known: true, at: 1 }],
  }, { budget: 100 })
  assert.ok(tight.length <= 100, tight.length + ' chars: ' + tight)
  assert.ok(tight.includes('人物：角色0'), tight)
  assert.equal(tight.split('\n')[0].startsWith('前情：'), true)
})

test('the character page has identity, relations and evidence-marked facts', () => {
  const first = upsertCharacter([], { name: '华音', role: '病人', aliases: ['小华'], layer: 'inference' })
  let known = first.characters[0]
  known = addFact(known, { text: '只记得名字', evidence: 2, source: '字幕', at: NOW }).character
  known = addFact(known, { text: '走廊里有血迹', evidence: 0, at: NOW }).character
  const events = [
    { summary: '华音在病房醒来', characters: ['华音', '欧文'], known: true, at: NOW },
    { summary: '华音和艾尔希说话', characters: ['华音', '艾尔希'], known: true, at: NOW + 1 },
  ]
  const page = formatCharacterPage({ characters: [known], events }, '小华')
  assert.match(page, /^认识页：华音/)
  assert.ok(page.includes('身份：病人（推断）'))
  assert.ok(page.includes('别名：小华'))
  assert.ok(page.includes('关系：出场 2 次'))
  assert.ok(page.includes('欧文') && page.includes('艾尔希') && page.includes('同场 1 次'))
  assert.ok(page.indexOf('身份：') < page.indexOf('关系：'))
  assert.ok(page.indexOf('关系：') < page.indexOf('事实：'))
  assert.ok(page.includes('1. 只记得名字（证据 2/3·中，来源：字幕）'))
  assert.ok(page.includes('2. 走廊里有血迹（证据 0/3·未证）'))
  // 别名与正名都能翻到同一页；不认识的名字给空串，不猜。
  assert.equal(formatCharacterPage({ characters: [known], events }, '华音'), page)
  assert.equal(formatCharacterPage({ characters: [known] }, '欧文'), '')
})

test('characters without facts keep working everywhere', () => {
  const legacy = { name: '欧文', role: '主角', known: true, layer: 'observation' }
  assert.equal(formatDigest({ characters: [legacy] }), '人物：欧文(主角)')
  assert.equal(
    formatCharacterPage({ characters: [legacy] }, '欧文'),
    '认识页：欧文\n身份：主角（观察）\n关系：出场 0 次\n事实：暂无',
  )

  const added = addFact(legacy, { text: '失忆了', evidence: 1, at: NOW })
  assert.equal(added.added, true)
  assert.equal(added.character.facts.length, 1)
  assert.equal(legacy.facts, undefined)
  assert.equal(added.character.firstSeenAt, NOW)
  assert.equal(formatDigest({ characters: [added.character] }), '人物：欧文(主角)：失忆了')
})

test('upsert carries facts and seen-at stamps across merges', () => {
  const first = upsertCharacter([], { name: '华音', facts: [{ text: '只记得名字', evidence: 1 }] }, NOW)
  assert.equal(first.characters[0].facts.length, 1)
  assert.equal(first.characters[0].firstSeenAt, NOW)
  const second = upsertCharacter(
    first.characters,
    { name: '华音', facts: [{ text: '只记得名字了', evidence: 2 }] },
    NOW + 5000,
  )
  assert.equal(second.characters.length, 1)
  assert.equal(second.characters[0].facts.length, 1)
  assert.equal(second.characters[0].facts[0].evidence, 2)
  assert.equal(second.characters[0].firstSeenAt, NOW)
  assert.equal(second.characters[0].lastSeenAt, NOW + 5000)
})
