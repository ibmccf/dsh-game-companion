/**
 * Global (cross-game, cross-session) story memory.
 *
 * The per-game memory under `memory/<space>/` answers "who is who in this game".
 * This store answers "which game was that, and what happened there" when the
 * player asks about an older game from a newer one. It is deliberately small and
 * boring on disk: one JSON file, atomic replace, no database dependency, so a
 * player can read, back up or delete it by hand.
 *
 * One fact is: { id, key, scope, scopeTitle, kind, text, layer, characters, meta?, at, updatedAt, hits }.
 *   - scope is the memory space of the game it came from (memory/<space>)
 *   - kind is character | event | thread | resolve | summary
 *   - layer is observation | inference | hypothesis (hypotheses never ride in a digest)
 *   - meta is optional and only used by game cards (see lib/global-card.js):
 *     { game, phase, cast, open, coversAt, rev, source, quality, junk }
 *   - at / updatedAt are epoch milliseconds; hits counts how often the fact was recalled
 *
 * A game card is a summary fact whose key is `scope|card` instead of
 * `scope|summary|text`. A stable key means rewriting one game's card updates the
 * record instead of adding a second version next to the old one; legacy summaries
 * written by 0.18 keep their text-based key and still load.
 */

import { createHash } from 'node:crypto'
import { appendFile, mkdir, readFile, readdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'

export const GLOBAL_MEMORY_DIR = '_global'
export const GLOBAL_MEMORY_FILE = 'global-memory.json'
export const GLOBAL_ARCHIVE_DIR = 'archive'

const FACT_KINDS = new Set(['character', 'event', 'thread', 'resolve', 'summary'])
const FACT_LAYERS = new Set(['observation', 'inference', 'hypothesis'])
const KIND_LABELS = {
  character: '人物',
  event: '事件',
  thread: '未解',
  resolve: '已解',
  summary: '前情',
}

/** Absolute path of the global store for a memory root (the directory holding spaces). */
export function globalMemoryStorePath(rootDir) {
  return join(rootDir, GLOBAL_MEMORY_DIR, GLOBAL_MEMORY_FILE)
}

export function emptyGlobalStore() {
  return { version: 2, facts: [], updatedAt: 0 }
}

function isFact(value) {
  return Boolean(value) && typeof value === 'object'
    && typeof value.id === 'string' && value.id !== ''
    && typeof value.scope === 'string' && value.scope !== ''
    && typeof value.text === 'string' && value.text !== ''
}

function normalizeText(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 400)
}

function normalizeLayer(value) {
  return FACT_LAYERS.has(value) ? value : 'observation'
}

/** Stable key so the same fact written twice updates instead of duplicating. */
export function globalFactKey(scope, kind, text) {
  return String(scope) + '|' + String(kind) + '|' + normalizeText(text).toLowerCase()
}

export function globalFactId(key) {
  return 'g_' + createHash('sha256').update(String(key)).digest('hex').slice(0, 12)
}

/** Stable key of a game card: one per scope, so a rewrite updates in place. */
export function globalCardKey(scope) {
  return String(scope) + '|card'
}

/** Load the store; a missing or broken file is an empty store, never an error. */
export async function loadGlobalStore(rootDir) {
  try {
    const text = await readFile(globalMemoryStorePath(rootDir), 'utf8')
    const parsed = JSON.parse(text)
    if (parsed === null || typeof parsed !== 'object' || !Array.isArray(parsed.facts)) return emptyGlobalStore()
    const facts = parsed.facts.filter(isFact).map((fact) => ({
      id: String(fact.id),
      key: String(fact.key || globalFactKey(fact.scope, fact.kind, fact.text)),
      scope: String(fact.scope),
      scopeTitle: String(fact.scopeTitle || fact.scope),
      kind: FACT_KINDS.has(fact.kind) ? fact.kind : 'event',
      text: normalizeText(fact.text),
      layer: normalizeLayer(fact.layer),
      characters: Array.isArray(fact.characters) ? fact.characters.map(String).slice(0, 12) : [],
      // Cards keep editorial metadata; a hand-written or 0.18 record simply has none.
      ...(fact.meta && typeof fact.meta === 'object' && !Array.isArray(fact.meta) ? { meta: normalizeMeta(fact.meta) } : {}),
      at: Number(fact.at) || 0,
      updatedAt: Number(fact.updatedAt) || Number(fact.at) || 0,
      hits: Math.max(0, Number(fact.hits) || 0),
    }))
    return { version: 2, facts, updatedAt: Number(parsed.updatedAt) || 0 }
  } catch {
    return emptyGlobalStore()
  }
}

/** Keep only known card metadata, so a hand-edited file cannot inject anything odd. */
function normalizeMeta(meta) {
  const out = {}
  if (typeof meta.game === 'string' && meta.game.trim() !== '') out.game = meta.game.trim().slice(0, 40)
  if (meta.phase === 'finished' || meta.phase === 'playing') out.phase = meta.phase
  if (Array.isArray(meta.cast)) {
    const cast = meta.cast.map(String).map((name) => name.trim()).filter(Boolean).slice(0, 8)
    if (cast.length > 0) out.cast = cast
  }
  if (Array.isArray(meta.open)) {
    const open = meta.open.map(String).map((item) => item.trim()).filter(Boolean).slice(0, 4)
    if (open.length > 0) out.open = open
  }
  if (Number.isFinite(Number(meta.coversAt)) && Number(meta.coversAt) > 0) out.coversAt = Math.round(Number(meta.coversAt))
  if (Number.isFinite(Number(meta.rev)) && Number(meta.rev) > 0) out.rev = Math.round(Number(meta.rev))
  if (meta.source === 'auto' || meta.source === 'manual' || meta.source === 'backfill') out.source = meta.source
  if (meta.quality === 'model' || meta.quality === 'skeleton') out.quality = meta.quality
  if (meta.junk === true) out.junk = true
  return out
}

/** Atomic replace: a torn write must not lose the old file. */
export async function saveGlobalStore(rootDir, store) {
  const path = globalMemoryStorePath(rootDir)
  await mkdir(dirname(path), { recursive: true })
  const body = JSON.stringify({ version: 2, updatedAt: Date.now(), facts: store.facts || [] }, null, 2)
  const tmp = path + '.' + process.pid + '.tmp'
  await writeFile(tmp, body, 'utf8')
  await rename(tmp, path)
}

/** Priority order used by pruning: summaries first, then open threads, then the rest. */
function factPriority(fact) {
  if (fact.kind === 'summary') return 3
  if (fact.kind === 'thread') return 2
  if (fact.kind === 'resolve') return 2
  if (fact.kind === 'character') return 1
  return 0
}

/**
 * Bound the store: drop expired facts (optional) and keep at most maxFacts,
 * preferring summaries, then recently updated entries.
 */
export function pruneGlobalStore(store, { maxFacts = 800, retentionDays = 0 } = {}) {
  const now = Date.now()
  let facts = Array.isArray(store.facts) ? store.facts.slice() : []
  if (retentionDays > 0) {
    const cutoff = now - retentionDays * 24 * 3600 * 1000
    facts = facts.filter((fact) => fact.kind === 'summary' || fact.updatedAt >= cutoff)
  }
  const cap = Math.max(1, Math.round(maxFacts))
  if (facts.length > cap) {
    facts.sort((a, b) => factPriority(b) - factPriority(a) || b.updatedAt - a.updatedAt)
    facts = facts.slice(0, cap)
  }
  store.facts = facts
  return store
}

/** Archive file for one month: memory/_global/archive/archive-YYYY-MM.jsonl. */
export function globalArchivePath(rootDir, at = Date.now()) {
  const date = new Date(at)
  const month = String(date.getUTCMonth() + 1).padStart(2, '0')
  return join(rootDir, GLOBAL_MEMORY_DIR, GLOBAL_ARCHIVE_DIR, 'archive-' + date.getUTCFullYear() + '-' + month + '.jsonl')
}

/** Append dropped facts to the cold archive so compression never destroys them. */
export async function archiveGlobalFacts(rootDir, facts, { now = Date.now() } = {}) {
  const list = (Array.isArray(facts) ? facts : []).filter(Boolean)
  if (list.length === 0) return { archived: 0, path: '' }
  const path = globalArchivePath(rootDir, now)
  await mkdir(dirname(path), { recursive: true })
  await appendFile(path, list.map((fact) => JSON.stringify({ ...fact, archivedAt: now })).join('\n') + '\n', 'utf8')
  return { archived: list.length, path }
}

/** Delete archive files older than keepDays (0 keeps everything). */
export async function purgeGlobalArchive(rootDir, { keepDays = 0, now = Date.now() } = {}) {
  if (Math.round(Number(keepDays) || 0) <= 0) return { removed: 0 }
  const dir = join(rootDir, GLOBAL_MEMORY_DIR, GLOBAL_ARCHIVE_DIR)
  let names
  try {
    names = await readdir(dir)
  } catch {
    return { removed: 0 }
  }
  const cutoff = now - Math.round(Number(keepDays)) * 24 * 3600 * 1000
  let removed = 0
  for (const name of names) {
    if (!name.endsWith('.jsonl')) continue
    const path = join(dir, name)
    try {
      const info = await stat(path)
      if (info.mtimeMs < cutoff) {
        await unlink(path)
        removed += 1
      }
    } catch {
      /* a missing or locked file is not worth failing compaction over */
    }
  }
  return { removed }
}

/** How many facts each archive file holds, for the config page / tool output. */
export async function globalArchiveStats(rootDir) {
  const dir = join(rootDir, GLOBAL_MEMORY_DIR, GLOBAL_ARCHIVE_DIR)
  let names
  try {
    names = await readdir(dir)
  } catch {
    return { files: 0, lines: 0, latest: 0 }
  }
  let lines = 0
  let latest = 0
  for (const name of names.filter((item) => item.endsWith('.jsonl'))) {
    const path = join(dir, name)
    try {
      const [text, info] = await Promise.all([readFile(path, 'utf8'), stat(path)])
      lines += text.split('\n').filter((line) => line.trim() !== '').length
      latest = Math.max(latest, info.mtimeMs)
    } catch {
      /* skip unreadable files */
    }
  }
  return { files: names.length, lines, latest }
}

/**
 * Compress the store without losing anything: summaries stay one per game,
 * open threads and characters keep their budget, and the oldest low-value
 * events are moved to the monthly archive instead of being dropped.
 *
 * This is the "unlimited growth" answer: the hot store stays bounded per game
 * and in total, while the archive keeps the raw facts for manual recovery.
 */
export async function compactGlobalStore(rootDir, store, {
  maxPerScope = 120,
  maxTotal = 800,
  retentionDays = 0,
  archive = true,
  archiveKeepDays = 0,
  /** Card mode: a game costs one card, everything else in its scope is archived. */
  cardFirst = false,
  now = Date.now(),
} = {}) {
  const all = Array.isArray(store.facts) ? store.facts.slice() : []
  const perScopeCap = Math.max(10, Math.round(Number(maxPerScope) || 120))
  const totalCap = Math.max(20, Math.round(Number(maxTotal) || 800))
  const dropped = []
  const drop = (fact) => {
    if (!dropped.includes(fact)) dropped.push(fact)
  }

  // 1) Expired events (summaries never expire).
  let live = all
  if (Math.round(Number(retentionDays) || 0) > 0) {
    const cutoff = now - Math.round(Number(retentionDays)) * 24 * 3600 * 1000
    live = []
    for (const fact of all) {
      if (fact.kind === 'summary' || fact.updatedAt >= cutoff) live.push(fact)
      else drop(fact)
    }
  }

  // 2) Per-scope budget, chosen by kind: latest summary, open threads, characters,
  //    then events by hits and recency. Older summaries are superseded.
  const byScope = new Map()
  for (const fact of live) {
    const list = byScope.get(fact.scope) || []
    list.push(fact)
    byScope.set(fact.scope, list)
  }
  const kept = []
  const rank = (fact) => factPriority(fact) * 1_000_000 + (Number(fact.hits) || 0) * 10_000 + Math.min(fact.updatedAt, now) / 1_000_000
  for (const [scope, list] of byScope) {
    if (cardFirst) {
      // The card already carries the cast, the open questions and the last beat;
      // its standalone facts tell the same story worse. Keep the card, archive the
      // rest, so a game costs one record instead of twenty.
      const card = list
        .filter((fact) => fact.key === globalCardKey(scope) || (fact.kind === 'summary' && fact.meta?.game))
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (card) {
        kept.push(card)
        for (const fact of list) if (fact !== card) drop(fact)
        continue
      }
    }
    const summaries = list.filter((fact) => fact.kind === 'summary').sort((a, b) => b.updatedAt - a.updatedAt)
    const rest = list.filter((fact) => fact.kind !== 'summary').sort((a, b) => rank(b) - rank(a))
    const keep = summaries.slice(0, 1)
    for (const fact of summaries.slice(1)) drop(fact)
    for (const fact of rest) {
      if (keep.length >= perScopeCap) drop(fact)
      else keep.push(fact)
    }
    kept.push(...keep)
  }

  // 3) Global budget: keep the highest-ranked facts across games.
  let final = kept
  if (final.length > totalCap) {
    final = final.slice().sort((a, b) => rank(b) - rank(a)).slice(0, totalCap)
    for (const fact of kept) if (!final.includes(fact)) drop(fact)
  }

  store.facts = final
  let archived = 0
  let archivePath = ''
  if (archive && dropped.length > 0) {
    const result = await archiveGlobalFacts(rootDir, dropped, { now })
    archived = result.archived
    archivePath = result.path
  }
  if (archive && archiveKeepDays > 0) await purgeGlobalArchive(rootDir, { keepDays: archiveKeepDays, now })
  return { archived, kept: final.length, dropped: dropped.length, archivePath }
}


/** Merge one fact into an in-memory store (used by add and by bulk backfill). */
function mergeFactIntoStore(store, input, now = Date.now()) {
  const scope = normalizeText(input?.scope || 'default').slice(0, 64) || 'default'
  const kind = FACT_KINDS.has(input?.kind) ? input.kind : 'event'
  const text = normalizeText(input?.text)
  if (text === '') return null
  const layer = normalizeLayer(input?.layer)
  // A card carries its own stable key; everything else keys on the text.
  const askedKey = typeof input?.key === 'string' ? input.key.trim().slice(0, 200) : ''
  const key = askedKey !== '' ? askedKey : globalFactKey(scope, kind, text)
  const stampInput = Number(input?.at)
  const stamp = Number.isFinite(stampInput) && stampInput > 0 ? stampInput : now
  const meta = input?.meta && typeof input.meta === 'object' && !Array.isArray(input.meta) ? normalizeMeta(input.meta) : null
  const existing = store.facts.find((fact) => fact.key === key)
  let fact
  let created = false
  if (existing) {
    existing.updatedAt = Math.max(existing.updatedAt, stamp)
    existing.layer = layer
    existing.hits += 1
    // Only a stable-key rewrite can arrive with different text: a card was
    // rewritten, and keeping the old body would make the key a lie.
    existing.text = text
    existing.kind = kind
    if (input?.scopeTitle) existing.scopeTitle = normalizeText(input.scopeTitle).slice(0, 80)
    if (Array.isArray(input?.characters) && input.characters.length > 0) {
      existing.characters = input.characters.map(String).slice(0, 12)
    }
    if (meta !== null && Object.keys(meta).length > 0) existing.meta = { ...(existing.meta || {}), ...meta }
    fact = existing
  } else {
    fact = {
      id: globalFactId(key),
      key,
      scope,
      scopeTitle: normalizeText(input?.scopeTitle || scope).slice(0, 80) || scope,
      kind,
      text,
      layer,
      characters: Array.isArray(input?.characters) ? input.characters.map(String).slice(0, 12) : [],
      ...(meta !== null && Object.keys(meta).length > 0 ? { meta } : {}),
      at: stamp,
      updatedAt: stamp,
      hits: 1,
    }
    store.facts.push(fact)
    created = true
  }
  return { fact, created }
}

/**
 * Add or update one fact. Same scope+kind+text updates the existing record
 * (and bumps hits) instead of adding a duplicate.
 */
export async function addGlobalFact(rootDir, input, options = {}) {
  if (normalizeText(input?.text) === '') return null
  const store = await loadGlobalStore(rootDir)
  const merged = mergeFactIntoStore(store, input)
  if (merged === null) return null
  pruneGlobalStore(store, options)
  await saveGlobalStore(rootDir, store)
  return merged
}

/**
 * Bulk merge (used by the one-shot backfill): load once, merge every input,
 * prune once, save once. Duplicates inside the batch are collapsed too, so a
 * rerun is idempotent.
 */
export async function mergeGlobalFacts(rootDir, inputs, options = {}) {
  const store = await loadGlobalStore(rootDir)
  let created = 0
  let updated = 0
  let skipped = 0
  for (const input of Array.isArray(inputs) ? inputs : []) {
    const merged = mergeFactIntoStore(store, input)
    if (merged === null) skipped += 1
    else if (merged.created) created += 1
    else updated += 1
  }
  pruneGlobalStore(store, options)
  await saveGlobalStore(rootDir, store)
  return { created, updated, skipped, total: store.facts.length }
}

/**
 * Map one per-game memory state (the JSON files under memory/<space>/) onto
 * global facts. Kept pure so the backfill and its tests share one mapping.
 *
 * Order matters only for readability: characters, their facts, events, threads,
 * then the chapter summary. Negated character facts stay as denials with a
 * marker, because dropping them would make later "不是他" answers unexplainable.
 */
export function spaceStateToGlobalFacts(scope, scopeTitle, state = {}) {
  const out = []
  const characters = Array.isArray(state.characters) ? state.characters : []
  for (const character of characters) {
    const name = normalizeText(character?.name).slice(0, 20)
    if (name === '') continue
    const role = normalizeText(character?.role).slice(0, 24)
    const at = Number(character?.lastSeenAt) || Number(character?.firstSeenAt) || 0
    out.push({
      scope,
      scopeTitle,
      kind: 'character',
      text: role === '' ? name : name + '：' + role,
      characters: [name, ...(Array.isArray(character?.aliases) ? character.aliases.slice(0, 4) : [])],
      layer: character?.layer,
      at,
    })
    for (const fact of Array.isArray(character?.facts) ? character.facts : []) {
      const text = normalizeText(fact?.text).slice(0, 160)
      if (text === '') continue
      const evidence = Math.round(Number(fact?.evidence) || 0)
      out.push({
        scope,
        scopeTitle,
        kind: 'event',
        text: name + '：' + (fact?.negated === true ? '（否认）' : '') + text,
        characters: [name],
        layer: evidence >= 2 ? 'observation' : evidence >= 1 ? 'inference' : 'hypothesis',
        at: Number(fact?.at) || at || 0,
      })
    }
  }
  for (const event of Array.isArray(state.events) ? state.events : []) {
    const text = normalizeText(event?.summary).slice(0, 160)
    if (text === '') continue
    out.push({
      scope,
      scopeTitle,
      kind: 'event',
      text,
      characters: Array.isArray(event?.characters) ? event.characters.map(String).slice(0, 5) : [],
      layer: event?.layer,
      at: Number(event?.at) || 0,
    })
  }
  for (const thread of Array.isArray(state.threads) ? state.threads : []) {
    const question = normalizeText(thread?.question).slice(0, 120)
    if (question === '') continue
    out.push({
      scope,
      scopeTitle,
      kind: thread?.status === 'closed' ? 'resolve' : 'thread',
      text: question,
      layer: thread?.layer,
      at: Number(thread?.updatedAt) || Number(thread?.openedAt) || Number(thread?.at) || 0,
    })
  }
  if (state.summary && typeof state.summary === 'object') {
    const text = normalizeText(state.summary.text).slice(0, 400)
    if (text !== '') {
      out.push({
        scope,
        scopeTitle,
        kind: 'summary',
        // Same stable key as lib/global-card.js: importing a space twice, or after
        // its recap was rewritten, updates one card instead of stacking versions.
        key: globalCardKey(scope),
        text,
        layer: 'observation',
        at: Number(state.summary.at) || 0,
      })
    }
  }
  return out
}


/** Remove one fact by id. Returns true when something was removed. */
export async function forgetGlobalFact(rootDir, id) {
  const store = await loadGlobalStore(rootDir)
  const before = store.facts.length
  store.facts = store.facts.filter((fact) => fact.id !== id)
  if (store.facts.length === before) return false
  await saveGlobalStore(rootDir, store)
  return true
}

/** CJK bigrams + latin words: good enough for short names without a tokenizer. */
export function globalQueryTokens(query) {
  const out = new Set()
  const lower = String(query === undefined || query === null ? '' : query).toLowerCase().trim()
  if (lower === '') return []
  for (const match of lower.matchAll(/[a-z0-9][a-z0-9_+\-]{1,}/g)) out.add(match[0])
  for (const run of lower.split(/[^\u4e00-\u9fff]+/u)) {
    if (run === '') continue
    if (run.length <= 2) out.add(run)
    else {
      for (let index = 0; index < run.length - 1; index += 1) out.add(run.slice(index, index + 2))
      if (run.length <= 6) out.add(run)
    }
  }
  return [...out].slice(0, 24)
}

/**
 * Search facts by a short query. No embeddings: a token hit in the text, the
 * scope name or a character name is enough for "游戏B问游戏A".
 * Empty query returns the newest facts, which is what `list` wants.
 */
export function searchGlobalFacts(store, { query = '', scope = '', limit = 6 } = {}) {
  const facts = Array.isArray(store?.facts) ? store.facts : []
  const scoped = scope === '' ? facts : facts.filter((fact) => fact.scope === scope)
  const tokens = globalQueryTokens(query)
  const now = Date.now()
  const maxHits = Math.round(Math.max(1, Math.min(20, Number(limit) || 6)))
  if (tokens.length === 0) {
    return scoped.slice().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, maxHits)
      .map((fact) => ({ ...fact, score: 0 }))
  }
  const scored = []
  for (const fact of scoped) {
    const haystack = fact.text.toLowerCase()
    const scopeHaystack = (fact.scope + ' ' + fact.scopeTitle).toLowerCase()
    const characterHaystack = fact.characters.join(' ').toLowerCase()
    let score = 0
    for (const token of tokens) {
      if (haystack.includes(token)) score += 3
      if (scopeHaystack.includes(token)) score += 2
      if (characterHaystack.includes(token)) score += 2.5
    }
    if (score <= 0) continue
    if (fact.layer === 'hypothesis') score *= 0.4
    // Recency tiebreak only: a week-old exact match still beats today's near-miss.
    const days = Math.max(0, (now - fact.updatedAt) / 86_400_000)
    const rounded = Math.round((score + 1 / (1 + days)) * 100) / 100
    scored.push({ ...fact, score: rounded })
  }
  scored.sort((a, b) => b.score - a.score || b.updatedAt - a.updatedAt)
  return scored.slice(0, maxHits)
}

function kindLabel(kind) {
  return KIND_LABELS[kind] || '记忆'
}

function shortScope(fact) {
  const name = String(fact.scopeTitle || fact.scope || '')
  return name.length > 14 ? name.slice(0, 14) + '…' : name
}

/** One card line: the game's name when the card knows it, else its window title. */
function cardLine(card) {
  const text = card.text.length > 110 ? card.text.slice(0, 110) + '…' : card.text
  // A card body already starts with its own 《title》｜phase｜ prefix (see
  // lib/global-card.js), and so may a 0.18 recap. Adding the label again would
  // print the game name twice and spend the budget on it.
  if (/^《[^》\n]{1,24}》/u.test(card.text)) return '· ' + text
  const game = String(card.meta?.game || '')
  if (game === '') return '· ' + shortScope(card) + '：' + text
  const name = game.length > 24 ? game.slice(0, 24) + '…' : game
  const phase = card.meta?.phase === 'finished' ? '｜已完结' : card.meta?.phase === 'playing' ? '｜进行中' : ''
  return '· 《' + name + '》' + phase + '｜' + text
}

/**
 * The block injected in front of a wake: game cards first, then a few facts for
 * games that have no card yet, then a one-line pointer to the rest.
 *
 * Cards are what survive the budget. A rewrite of a card replaces the record
 * (stable `scope|card` key), so two versions of one game can never compete for
 * the same 360 characters. A legacy 0.18 summary still counts as that game's
 * card; the reader cannot tell the difference.
 *
 * Hypotheses and `meta.junk` scopes never ride here, and raw facts of a game
 * that already has a card are suppressed: the card says the same thing better.
 */
export function formatGlobalDigest(store, { maxChars = 360, maxFacts = 3, currentScope = '', skipScope = '', maxCards = 2 } = {}) {
  const budget = Math.max(0, Math.round(Number(maxChars) || 0))
  if (budget === 0) return ''
  const facts = (Array.isArray(store?.facts) ? store.facts : [])
    .filter((fact) => fact.layer !== 'hypothesis' && fact.meta?.junk !== true)
  if (facts.length === 0) return ''
  const cards = []
  const seenScope = new Set()
  const cardBudget = Math.max(0, Math.round(Number(maxCards) || 0))
  // A card that actually tells the story outranks one that only lists names: the
  // digest is read for "which game was that", not for a cast list.
  const cardWeight = (fact) => (fact.text.length > 60 ? 1 : 0) + (fact.meta?.quality === 'model' ? 1 : 0)
  const cardOrder = facts
    .filter((fact) => fact.kind === 'summary')
    .sort((a, b) => cardWeight(b) - cardWeight(a) || b.updatedAt - a.updatedAt)
  for (const fact of cardOrder) {
    if (seenScope.has(fact.scope)) continue
    seenScope.add(fact.scope)
    // The current game's recap already rides in the per-game digest; showing it
    // twice would eat the global budget for nothing.
    if (skipScope !== '' && fact.scope === skipScope) continue
    cards.push(fact)
    if (cards.length >= cardBudget) break
  }
  const cardScopes = new Set(cards.map((fact) => fact.scope))
  const others = facts
    .filter((fact) => fact.kind !== 'summary' && !cardScopes.has(fact.scope))
    .filter((fact) => skipScope === '' || fact.scope !== skipScope)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, Math.max(0, Math.round(Number(maxFacts) || 0)))
  const shownScopes = new Set([...cardScopes, ...others.map((fact) => fact.scope)])
  const remaining = new Set(facts
    .map((fact) => fact.scope)
    .filter((scope) => !shownScopes.has(scope) && scope !== skipScope)).size
  const footer = remaining > 0 ? '· 另有 ' + remaining + ' 局记录（可查 global_memory）' : ''
  // Reserve the footer before spending the budget on facts: a reader who cannot
  // see a game must at least be told that it exists.
  const usable = budget - (footer === '' ? 0 : [...footer].length + 1)
  const lines = ['[全局记忆]']
  let used = lines[0].length
  const push = (line, limit = usable) => {
    if (used + line.length + 1 > limit) return false
    lines.push(line)
    used += line.length + 1
    return true
  }
  for (const card of cards) {
    if (!push(cardLine(card))) break
  }
  const multiScope = new Set(facts.map((fact) => fact.scope)).size > 1
  for (const fact of others) {
    const text = fact.text.length > 80 ? fact.text.slice(0, 80) + '…' : fact.text
    const prefix = fact.scope === currentScope || !multiScope ? '' : shortScope(fact) + '·'
    if (!push(`· ${prefix}[${kindLabel(fact.kind)}] ${text}`)) break
  }
  if (footer !== '' && lines[0].length + footer.length + 1 <= budget) lines.push(footer)
  return lines.length > 1 ? lines.join('\n') : ''
}

/** Counts for the config page / tool output. */
export function globalStoreStats(store) {
  const facts = Array.isArray(store?.facts) ? store.facts : []
  const scopes = new Map()
  const byKind = {}
  for (const fact of facts) {
    byKind[fact.kind] = (byKind[fact.kind] || 0) + 1
    const row = scopes.get(fact.scope) || { scope: fact.scope, title: fact.scopeTitle, count: 0, lastAt: 0 }
    row.count += 1
    row.lastAt = Math.max(row.lastAt, fact.updatedAt)
    row.title = fact.scopeTitle || row.title
    scopes.set(fact.scope, row)
  }
  return {
    facts: facts.length,
    byKind,
    scopes: [...scopes.values()].sort((a, b) => b.lastAt - a.lastAt).slice(0, 20),
    latestAt: facts.reduce((max, fact) => Math.max(max, fact.updatedAt), 0),
  }
}
