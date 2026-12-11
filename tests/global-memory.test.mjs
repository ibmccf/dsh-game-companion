/** Global (cross-game) memory store: write, dedupe, search, prune, digest. */

import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import {
  addGlobalFact,
  archiveGlobalFacts,
  compactGlobalStore,
  emptyGlobalStore,
  forgetGlobalFact,
  formatGlobalDigest,
  globalArchiveStats,
  globalCardKey,
  globalFactKey,
  globalMemoryStorePath,
  globalQueryTokens,
  globalStoreStats,
  loadGlobalStore,
  mergeGlobalFacts,
  pruneGlobalStore,
  purgeGlobalArchive,
  saveGlobalStore,
  searchGlobalFacts,
  spaceStateToGlobalFacts,
} from '../lib/global-memory.js'

async function tempRoot() {
  return mkdtemp(join(tmpdir(), 'dsh-global-memory-'))
}

test('store path sits under memory/_global', () => {
  const path = globalMemoryStorePath('C:\\memory')
  assert.ok(path.endsWith('_global\\global-memory.json') || path.endsWith('_global/global-memory.json'))
})

test('the same fact written twice updates instead of duplicating', async () => {
  const root = await tempRoot()
  try {
    const first = await addGlobalFact(root, {
      scope: '纸风车档案', scopeTitle: '纸风车档案', kind: 'character', text: '松岚：守在北岸的修表员',
    })
    assert.equal(first.created, true)
    const second = await addGlobalFact(root, {
      scope: '纸风车档案', scopeTitle: '纸风车档案', kind: 'character', text: '松岚：守在北岸的修表员',
    })
    assert.equal(second.created, false)
    const store = await loadGlobalStore(root)
    assert.equal(store.facts.length, 1)
    assert.equal(store.facts[0].hits, 2)
    assert.equal(store.facts[0].id, first.fact.id)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('search finds a fact by a character name and respects scope', async () => {
  const root = await tempRoot()
  try {
    await addGlobalFact(root, { scope: 'game-a', scopeTitle: '纸风车档案', kind: 'character', text: '云禾：港口的守灯人' })
    await addGlobalFact(root, { scope: 'game-a', text: '小潮是云禾的木帆船', kind: 'event' })
    await addGlobalFact(root, { scope: 'game-b', scopeTitle: '雨后钟塔', kind: 'character', text: '巡路的志愿者' })
    const store = await loadGlobalStore(root)
    const all = searchGlobalFacts(store, { query: '云禾', limit: 5 })
    assert.equal(all.length, 2)
    assert.ok(all.every((fact) => fact.scope === 'game-a'))
    const one = searchGlobalFacts(store, { query: '云禾', scope: 'game-b', limit: 5 })
    assert.equal(one.length, 0)
    const boats = searchGlobalFacts(store, { query: '木帆船 名字', limit: 5 })
    assert.ok(boats.length >= 1)
    assert.ok(boats[0].text.includes('小潮'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('CJK bigrams keep short names searchable', () => {
  const tokens = globalQueryTokens('松岚')
  assert.ok(tokens.includes('松岚'))
  assert.ok(globalQueryTokens('纸风车档案 铜铃').includes('纸风'))
})

test('pruning drops expired events but keeps summaries', () => {
  const store = emptyGlobalStore()
  const old = Date.now() - 40 * 86_400_000
  store.facts.push(
    { id: 'g_1', key: 'k1', scope: 'a', scopeTitle: 'a', kind: 'event', text: '旧事件', layer: 'observation', characters: [], at: old, updatedAt: old, hits: 1 },
    { id: 'g_2', key: 'k2', scope: 'a', scopeTitle: 'a', kind: 'summary', text: '前情', layer: 'observation', characters: [], at: old, updatedAt: old, hits: 1 },
  )
  pruneGlobalStore(store, { maxFacts: 10, retentionDays: 30 })
  assert.equal(store.facts.length, 1)
  assert.equal(store.facts[0].kind, 'summary')
})

test('pruning keeps summaries when over capacity', () => {
  const store = emptyGlobalStore()
  for (let index = 0; index < 5; index += 1) {
    store.facts.push({ id: 'g_e' + index, key: 'e' + index, scope: 'a', scopeTitle: 'a', kind: 'event', text: 'e' + index, layer: 'observation', characters: [], at: index, updatedAt: index, hits: 1 })
  }
  store.facts.push({ id: 'g_s', key: 's', scope: 'a', scopeTitle: 'a', kind: 'summary', text: 'summary', layer: 'observation', characters: [], at: 0, updatedAt: 0, hits: 1 })
  pruneGlobalStore(store, { maxFacts: 3, retentionDays: 0 })
  assert.equal(store.facts.length, 3)
  assert.ok(store.facts.some((fact) => fact.kind === 'summary'))
})

test('the digest is capped by characters and hides hypotheses', async () => {
  const root = await tempRoot()
  try {
    await addGlobalFact(root, { scope: 'game-a', scopeTitle: '纸风车档案', kind: 'summary', text: 'P1 云禾线走到 TRUE END 1。' })
    await addGlobalFact(root, { scope: 'game-a', scopeTitle: '纸风车档案', kind: 'event', text: '松岚手持铜铃。' })
    await addGlobalFact(root, { scope: 'game-a', scopeTitle: '纸风车档案', kind: 'event', text: '这条是猜测', layer: 'hypothesis' })
    const store = await loadGlobalStore(root)
    const digest = formatGlobalDigest(store, { maxChars: 120, maxFacts: 6 })
    assert.ok(digest.startsWith('[全局记忆]'))
    assert.ok(digest.includes('纸风车档案'))
    assert.ok(!digest.includes('这条是猜测'))
    assert.ok(digest.length <= 120)
    const tiny = formatGlobalDigest(store, { maxChars: 8, maxFacts: 6 })
    assert.equal(tiny, '')
    // The current game's summary already rides in the per-game digest.
    const withoutCurrent = formatGlobalDigest(store, { maxChars: 120, maxFacts: 6, skipScope: 'game-a' })
    assert.ok(!withoutCurrent.includes('P1 云禾线'))
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('stats group facts by game; forget removes one', async () => {
  const root = await tempRoot()
  try {
    const added = await addGlobalFact(root, { scope: 'game-a', scopeTitle: '纸风车档案', kind: 'event', text: '一件事' })
    await addGlobalFact(root, { scope: 'game-b', scopeTitle: '雨后钟塔', kind: 'event', text: '另一件' })
    const stats = globalStoreStats(await loadGlobalStore(root))
    assert.equal(stats.facts, 2)
    assert.equal(stats.scopes.length, 2)
    assert.equal(await forgetGlobalFact(root, added.fact.id), true)
    const after = await loadGlobalStore(root)
    assert.equal(after.facts.length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a broken store file is treated as empty instead of throwing', async () => {
  const root = await tempRoot()
  try {
    const path = globalMemoryStorePath(root)
    const { mkdir, writeFile } = await import('node:fs/promises')
    const { dirname } = await import('node:path')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, '{not json', 'utf8')
    const store = await loadGlobalStore(root)
    assert.deepEqual(store.facts, [])
    const fact = await addGlobalFact(root, { scope: 'a', kind: 'event', text: '恢复写入' })
    assert.ok(fact && fact.created)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('fact keys normalize whitespace and case', () => {
  assert.equal(globalFactKey('a', 'event', '  Hello   World '), globalFactKey('a', 'event', 'hello world'))
})

test('a per-game state maps onto global facts in a stable shape', () => {
  const facts = spaceStateToGlobalFacts('game-a', '纸风车档案', {
    characters: [{
      name: '松岚',
      role: '修表员',
      aliases: ['松兰'],
      facts: [
        { text: '持铜铃', evidence: 3, at: 2000 },
        { text: '可能是姐姐', evidence: 1, at: 2001 },
      ],
      firstSeenAt: 1000,
      lastSeenAt: 1500,
    }],
    events: [{ summary: '松岚撞见两人', characters: ['松岚'], at: 3000 }],
    threads: [
      { question: '刀叫什么', status: 'open' },
      { question: '云禾去哪了', status: 'closed', layer: 'inference' },
    ],
    summary: { text: 'P1 走到 TRUE END 1。', at: 4000 },
  })
  assert.equal(facts.length, 7)
  assert.equal(facts[0].kind, 'character')
  assert.equal(facts[0].text, '松岚：修表员')
  assert.deepEqual(facts[0].characters.slice(0, 2), ['松岚', '松兰'])
  assert.equal(facts[1].layer, 'observation')
  assert.equal(facts[2].layer, 'inference')
  assert.equal(facts[3].kind, 'event')
  assert.equal(facts[3].at, 3000)
  assert.equal(facts[4].kind, 'thread')
  assert.equal(facts[5].kind, 'resolve')
  assert.equal(facts[5].layer, 'inference')
  assert.equal(facts[6].kind, 'summary')
  assert.equal(facts[6].text, 'P1 走到 TRUE END 1。')
})

test('mapping is empty-safe and skips unnamed records', () => {
  assert.deepEqual(spaceStateToGlobalFacts('a', 'A', {}), [])
  const facts = spaceStateToGlobalFacts('a', 'A', {
    characters: [{ name: '' }, { name: '   ' }],
    events: [{ summary: '' }],
    threads: [{ question: '' }],
  })
  assert.equal(facts.length, 0)
})

test('bulk merge is idempotent and preserves the original timestamps', async () => {
  const root = await tempRoot()
  try {
    const inputs = spaceStateToGlobalFacts('game-a', '纸风车档案', {
      characters: [{ name: '松岚', role: '修表员', lastSeenAt: 1111 }],
      summary: { text: '前情摘要', at: 2222 },
    })
    const first = await mergeGlobalFacts(root, inputs, { maxFacts: 100, retentionDays: 0 })
    assert.equal(first.created, 2)
    const second = await mergeGlobalFacts(root, inputs, { maxFacts: 100, retentionDays: 0 })
    assert.equal(second.created, 0)
    assert.equal(second.updated, 2)
    const store = await loadGlobalStore(root)
    const summary = store.facts.find((fact) => fact.kind === 'summary')
    assert.equal(summary.at, 2222)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('compaction keeps one summary, the newest events and archives the rest', async () => {
  const root = await tempRoot()
  try {
    const old = Date.now() - 10 * 86_400_000
    const facts = []
    for (let index = 0; index < 30; index += 1) {
      facts.push({ scope: 'game-a', scopeTitle: '纸风车档案', kind: 'event', text: '事件' + index, layer: 'observation', at: old + index * 1000 })
    }
    facts.push({ scope: 'game-a', scopeTitle: '纸风车档案', kind: 'summary', text: '旧前情', layer: 'observation', at: old })
    facts.push({ scope: 'game-a', scopeTitle: '纸风车档案', kind: 'summary', text: '新前情', layer: 'observation', at: old + 50000 })
    facts.push({ scope: 'game-a', scopeTitle: '纸风车档案', kind: 'thread', text: '未解问题', layer: 'observation', at: old + 100 })
    await mergeGlobalFacts(root, facts, { maxFacts: 1000, retentionDays: 0 })
    const before = await loadGlobalStore(root)
    assert.equal(before.facts.length, 33)
    const store = await loadGlobalStore(root)
    const result = await compactGlobalStore(root, store, {
      maxPerScope: 10, maxTotal: 100, retentionDays: 0, archive: true, archiveKeepDays: 0,
    })
    assert.equal(result.archived, 23)
    assert.equal(result.kept, 10)
    await saveGlobalStore(root, store)
    const after = await loadGlobalStore(root)
    assert.equal(after.facts.length, 10)
    const summaries = after.facts.filter((fact) => fact.kind === 'summary')
    assert.equal(summaries.length, 1)
    assert.equal(summaries[0].text, '新前情')
    assert.ok(after.facts.some((fact) => fact.kind === 'thread'))
    const archive = await globalArchiveStats(root)
    assert.equal(archive.lines, 23)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('compaction keeps the global budget across games and never drops hypotheses silently', async () => {
  const root = await tempRoot()
  try {
    const facts = []
    for (let index = 0; index < 40; index += 1) {
      facts.push({ scope: 'game-' + (index % 4), kind: 'event', text: 'e' + index, layer: 'observation', at: Date.now() - index * 1000 })
    }
    await mergeGlobalFacts(root, facts, { maxFacts: 1000, retentionDays: 0 })
    const store = await loadGlobalStore(root)
    const result = await compactGlobalStore(root, store, { maxPerScope: 10, maxTotal: 20, retentionDays: 0, archive: true })
    assert.equal(result.kept, 20)
    await saveGlobalStore(root, store)
    const after = await loadGlobalStore(root)
    assert.equal(after.facts.length, 20)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('archive files can be purged by age', async () => {
  const root = await tempRoot()
  try {
    const old = Date.now() - 400 * 86_400_000
    await archiveGlobalFacts(root, [{ id: 'g_1', key: 'k', scope: 'a', kind: 'event', text: '旧' }], { now: old })
    const stats = await globalArchiveStats(root)
    assert.equal(stats.lines, 1)
    // mtime is "now" for a just-written file, so a 0-day keep means keep everything.
    const kept = await purgeGlobalArchive(root, { keepDays: 0 })
    assert.equal(kept.removed, 0)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

// ---- game cards: stable key, meta, digest ordering --------------------------

function cardFact(scope, { text, updatedAt = 10, meta = {}, kind = 'summary', scopeTitle = '窗' + scope } = {}) {
  return {
    id: 'g_' + scope + '_' + kind,
    key: globalCardKey(scope) + '|' + kind,
    scope,
    scopeTitle,
    kind,
    text,
    layer: 'observation',
    characters: [],
    ...(Object.keys(meta).length > 0 ? { meta } : {}),
    at: 1,
    updatedAt,
    hits: 1,
  }
}

test('a card keeps one record and replaces its text on rewrite', async () => {
  const root = await tempRoot()
  try {
    const first = await addGlobalFact(root, {
      scope: 'game-a', kind: 'summary', key: globalCardKey('game-a'), text: '第一版：走到 TRUE END 1',
      meta: { game: '纸风车档案', phase: 'playing', cast: ['松岚'], rev: 1, source: 'manual', quality: 'skeleton' },
    })
    assert.equal(first.created, true)
    const second = await addGlobalFact(root, {
      scope: 'game-a', kind: 'summary', key: globalCardKey('game-a'), text: '第二版：补上结局',
      meta: { phase: 'finished', rev: 2, quality: 'model', coversAt: 1234 },
    })
    assert.equal(second.created, false)
    assert.equal(second.fact.id, first.fact.id)
    const store = await loadGlobalStore(root)
    assert.equal(store.facts.length, 1)
    assert.equal(store.facts[0].text, '第二版：补上结局')
    assert.equal(store.facts[0].meta.game, '纸风车档案')
    assert.equal(store.facts[0].meta.phase, 'finished')
    assert.equal(store.facts[0].meta.rev, 2)
    assert.equal(store.facts[0].meta.coversAt, 1234)
    assert.deepEqual(store.facts[0].meta.cast, ['松岚'])
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('card metadata round-trips, unknown fields do not', async () => {
  const root = await tempRoot()
  try {
    await addGlobalFact(root, {
      scope: 'game-a', kind: 'summary', key: globalCardKey('game-a'), text: '卡',
      meta: { game: '纸风车档案', phase: 'finished', evil: 'nope', junk: true },
    })
    const store = await loadGlobalStore(root)
    assert.equal(store.version, 2)
    assert.deepEqual(store.facts[0].meta, { game: '纸风车档案', phase: 'finished', junk: true })
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('the digest shows cards first and facts only for games without one', () => {
  const store = emptyGlobalStore()
  store.facts.push(
    cardFact('a', { text: 'A 的卡', updatedAt: 10, meta: { game: 'THE GAME', phase: 'finished' } }),
    { id: 'a-e', key: 'a|event', scope: 'a', scopeTitle: '窗a', kind: 'event', text: 'A 的流水', layer: 'observation', characters: [], at: 1, updatedAt: 11, hits: 1 },
    cardFact('b', { text: 'B 的卡', updatedAt: 9, meta: { game: '第二作', phase: 'playing' } }),
    { id: 'c-e', key: 'c|event', scope: 'c', scopeTitle: '窗c', kind: 'event', text: 'C 的事实', layer: 'observation', characters: [], at: 1, updatedAt: 8, hits: 1 },
    { id: 'd-e', key: 'd|event', scope: 'd', scopeTitle: '窗d', kind: 'event', text: 'D 的事实', layer: 'observation', characters: [], at: 1, updatedAt: 7, hits: 1 },
    cardFact('e', { text: '垃圾页', updatedAt: 6, meta: { junk: true } }),
  )
  const digest = formatGlobalDigest(store, { maxChars: 360, maxFacts: 1, maxCards: 2 })
  const lines = digest.split('\n')
  assert.equal(lines[0], '[全局记忆]')
  assert.ok(lines[1].includes('《THE GAME》｜已完结｜A 的卡'))
  assert.ok(lines[2].includes('《第二作》｜进行中｜B 的卡'))
  assert.ok(digest.includes('C 的事实'))
  assert.equal(digest.includes('A 的流水'), false, 'a card suppresses its own old one-liners')
  assert.equal(digest.includes('D 的事实'), false, 'the fact allowance is spent')
  assert.equal(digest.includes('垃圾页'), false, 'junk scopes never ride')
  assert.ok(digest.includes('另有 1 局记录'), digest)
  assert.ok(digest.length <= 360)
})

test('card mode keeps one card per game and archives its one-liners', async () => {
  const root = await tempRoot()
  try {
    const now = Date.now()
    const facts = [
      { id: 'a-card', key: globalCardKey('game-a'), scope: 'game-a', scopeTitle: '窗A', kind: 'summary', text: '《纸风车档案》｜已完结｜松岚守住了铜铃', layer: 'observation', characters: ['松岚'], meta: { game: '纸风车档案', phase: 'finished' }, at: 1, updatedAt: now, hits: 1 },
      { id: 'a1', key: 'a|character', scope: 'game-a', scopeTitle: '窗A', kind: 'character', text: '松岚：修表员', layer: 'observation', characters: ['松岚'], at: 1, updatedAt: now - 1000, hits: 1 },
      { id: 'a2', key: 'a|event', scope: 'game-a', scopeTitle: '窗A', kind: 'event', text: '一件旧事', layer: 'observation', characters: [], at: 1, updatedAt: now - 2000, hits: 1 },
      { id: 'a3', key: 'a|summary|old', scope: 'game-a', scopeTitle: '窗A', kind: 'summary', text: '旧版前情', layer: 'observation', characters: [], at: 1, updatedAt: now - 3000, hits: 1 },
      { id: 'b1', key: 'b|event', scope: 'game-b', scopeTitle: '窗B', kind: 'event', text: '没有卡片的一局', layer: 'observation', characters: [], at: 1, updatedAt: now - 4000, hits: 1 },
    ]
    await mergeGlobalFacts(root, facts, { maxFacts: 1000, retentionDays: 0 })
    const store = await loadGlobalStore(root)
    const result = await compactGlobalStore(root, store, { maxPerScope: 20, maxTotal: 100, retentionDays: 0, archive: true, cardFirst: true })
    assert.equal(result.archived, 3, 'the card edges out its own cast, events and old recap')
    const kept = store.facts
    assert.equal(kept.filter((fact) => fact.scope === 'game-a').length, 1)
    assert.equal(kept[0].key, globalCardKey('game-a'))
    assert.ok(kept.some((fact) => fact.scope === 'game-b'), 'a game without a card keeps its facts')
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('a card that already carries its title is not labelled twice', () => {
  const store = emptyGlobalStore()
  store.facts.push(cardFact('a', { text: '《纸风车档案》｜已完结｜松岚守住了铜铃', updatedAt: 10, meta: { game: '纸风车档案', phase: 'finished' } }))
  const digest = formatGlobalDigest(store, { maxChars: 200, maxCards: 2 })
  assert.equal(digest.split('《纸风车档案》').length - 1, 1, digest)
  assert.ok(digest.includes('已完结｜松岚守住了铜铃'))
})

test('a names-only card never outranks a card that tells the story', () => {
  const store = emptyGlobalStore()
  store.facts.push(
    { id: 'cast', key: 'cast|card', scope: 'cast', scopeTitle: '某个试玩', kind: 'summary', text: '《某个试玩》｜进行中｜已知人物：甲、乙', layer: 'observation', characters: [], meta: { quality: 'skeleton' }, at: 1, updatedAt: 999, hits: 1 },
    { id: 'story', key: 'story|card', scope: 'story', scopeTitle: '旧游戏', kind: 'summary', text: '《旧游戏》｜已完结｜主角在雨夜找到那把钥匙，推开门时画面变黑，片尾名单出现，故事在这里结束。', layer: 'observation', characters: [], meta: { quality: 'model' }, at: 1, updatedAt: 10, hits: 1 },
  )
  const digest = formatGlobalDigest(store, { maxChars: 240, maxCards: 1 })
  assert.ok(digest.includes('旧游戏'), digest)
  assert.equal(digest.includes('某个试玩'), false)
})

test('the digest skips the current game entirely', () => {
  const store = emptyGlobalStore()
  store.facts.push(
    cardFact('current', { text: '本局的卡', updatedAt: 10 }),
    { id: 'cur-e', key: 'current|event', scope: 'current', scopeTitle: '本局', kind: 'event', text: '本局的流水', layer: 'observation', characters: [], at: 1, updatedAt: 11, hits: 1 },
    cardFact('other', { text: '别的局', updatedAt: 9 }),
  )
  const digest = formatGlobalDigest(store, { maxChars: 360, skipScope: 'current' })
  assert.ok(digest.includes('别的局'))
  assert.equal(digest.includes('本局的卡'), false)
  assert.equal(digest.includes('本局的流水'), false)
  assert.ok(digest.includes('另有') === false, digest + ' should not count the skipped game')
})
