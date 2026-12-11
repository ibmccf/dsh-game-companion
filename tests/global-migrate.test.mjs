/** Store migration: synthesise missing cards, then compact in card mode. */

import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'

import { buildCardFromFacts, cardStateFromFacts } from '../lib/global-card.js'
import { migrateGlobalStore, planCardSynthesis } from '../lib/global-migrate.js'
import {
  formatGlobalDigest,
  globalArchiveStats,
  globalCardKey,
  globalFactKey,
  loadGlobalStore,
  mergeGlobalFacts,
  searchGlobalFacts,
} from '../lib/global-memory.js'

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'dsh-global-migrate-'))
}

function legacyFacts() {
  const at = Date.now() - 60_000
  const row = (scope, scopeTitle, kind, text, extra = {}) => ({
    scope, scopeTitle, kind, text, layer: 'observation', at: at + Math.random() * 1000, ...extra,
  })
  return [
    row('game-a', '纸风车_1234abcd', 'summary', '《纸风车档案》：松岚守着北岸的修表铺，云禾在港口等一艘不靠岸的船。'),
    row('game-a', '纸风车_1234abcd', 'character', '松岚：修表员', { characters: ['松岚'] }),
    row('game-a', '纸风车_1234abcd', 'event', '云禾的船没有靠岸'),
    row('game-a', '纸风车_1234abcd', 'thread', '船什么时候靠岸'),
    row('game-b', '夜帷', 'event', '画面停在片尾标题《夜帷低垂》，三人合影'),
    row('game-b', '夜帷', 'event', '实况从头重播，开场旁白'),
  ]
}

test('a card can be rebuilt from the facts an old store holds', () => {
  const state = cardStateFromFacts([
    { kind: 'summary', text: '《纸风车档案》：松岚守着修表铺。', at: 10, updatedAt: 20, meta: { game: '纸风车档案', phase: 'finished' } },
    { kind: 'character', text: '松岚：修表员' },
    { kind: 'thread', text: '船什么时候靠岸' },
    { kind: 'resolve', text: '铜铃是谁的' },
  ])
  assert.equal(state.summary.game, '纸风车档案')
  assert.equal(state.summary.phase, 'finished')
  assert.deepEqual(state.characters[0], { name: '松岚', role: '修表员', known: true })
  assert.deepEqual(state.threads.map((row) => row.status), ['open', 'closed'])
  const card = buildCardFromFacts({ scope: 'game-a', scopeTitle: '纸风车_1234abcd', facts: [
    { kind: 'summary', text: '《纸风车档案》：松岚守着修表铺。', at: 10, updatedAt: 20 },
    { kind: 'thread', text: '船什么时候靠岸' },
  ] })
  assert.ok(card.text.startsWith('《纸风车档案》｜进行中｜'))
  assert.ok(card.text.includes('｜未解：船什么时候靠岸'))
})

test('migration adds one card per game, compacts card mode and is idempotent', async () => {
  const root = await tempRoot()
  try {
    await mergeGlobalFacts(root, legacyFacts(), { maxFacts: 1000, retentionDays: 0 })
    const before = await loadGlobalStore(root)
    assert.equal(before.facts.length, 6)
    const planned = planCardSynthesis(before)
    assert.equal(planned.length, 2)

    const dry = await migrateGlobalStore(root, { dryRun: true })
    assert.equal(dry.cardsAdded, 2)
    const untouched = await loadGlobalStore(root)
    assert.equal(untouched.facts.length, 6, 'a dry run writes nothing')

    const first = await migrateGlobalStore(root, { maxTotal: 40 })
    assert.equal(first.cardsAdded, 2)
    assert.ok(first.after <= 40, String(first.after))
    assert.equal(first.cards, 2)
    for (const scope of ['game-a', 'game-b']) {
      const cards = first.store.facts.filter((fact) => fact.key === globalCardKey(scope))
      assert.equal(cards.length, 1, scope)
    }
    const archive = await globalArchiveStats(root)
    assert.ok(archive.lines >= 4, 'dropped one-liners are archived, not deleted')
    const digest = formatGlobalDigest(first.store, { maxChars: 360, maxFacts: 2, maxCards: 2 })
    assert.ok(digest.includes('纸风车档案'), digest)
    assert.ok(digest.includes('夜帷低垂'), digest)

    const second = await migrateGlobalStore(root, { maxTotal: 40 })
    assert.equal(second.cardsAdded, 0, 'every game is already carded')
    assert.equal(second.after, first.after)
    assert.equal(second.archived, 0, 'nothing left to archive')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('planning never overwrites an existing card', () => {
  const store = {
    facts: [
      { scope: 'a', scopeTitle: 'A', kind: 'summary', key: globalCardKey('a'), text: '已有的卡', meta: { game: 'A' }, updatedAt: 10 },
      { scope: 'a', scopeTitle: 'A', kind: 'event', key: globalFactKey('a', 'event', '一条事实'), text: '一条事实', updatedAt: 5 },
    ],
  }
  assert.equal(planCardSynthesis(store).length, 0)
})

test('a thread-only page is marked junk instead of pretending to be a game', async () => {
  const root = await tempRoot()
  try {
    await mergeGlobalFacts(root, [
      { scope: 'choice-page', scopeTitle: '选择穗香', kind: 'thread', text: '刀名到底是什么', layer: 'observation' },
      { scope: 'game-a', scopeTitle: '纸风车', kind: 'event', text: '松岚关上店门', layer: 'observation' },
    ], { maxFacts: 1000, retentionDays: 0 })
    const result = await migrateGlobalStore(root)
    const junk = result.store.facts.filter((fact) => fact.scope === 'choice-page')
    assert.equal(junk.length, 1)
    assert.equal(junk[0].meta.junk, true)
    const digest = formatGlobalDigest(result.store, { maxChars: 240 })
    assert.equal(digest.includes('刀名到底是什么'), false)
    const hits = searchGlobalFacts(result.store, { query: '刀名', limit: 3 })
    assert.equal(hits.length, 1, 'search still finds it')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the store file is rewritten as version 2 after a real run', async () => {
  const root = await tempRoot()
  try {
    await mergeGlobalFacts(root, legacyFacts(), { maxFacts: 1000, retentionDays: 0 })
    await migrateGlobalStore(root)
    const raw = JSON.parse(await readFile(join(root, '_global', 'global-memory.json'), 'utf8'))
    assert.equal(raw.version, 2)
    assert.ok(raw.facts.some((fact) => fact.key === globalCardKey('game-a')))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})
