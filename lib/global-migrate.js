/**
 * One-time migration of the global store into cards.
 *
 * Before cards, the global store was a pile of one-liners: a game with 24 events
 * and a cast list took 30 records and still could not answer "which game was
 * that". The migration does two things and nothing else:
 *
 *   1. every scope without a card gets one, synthesised from the facts it already
 *      has (no model call — the text is already there);
 *   2. compaction in card mode keeps one card per game and archives the rest, so a
 *      game costs one record in the hot store instead of twenty.
 *
 * Nothing is destroyed: dropped facts go to memory/_global/archive/. The run is
 * idempotent — a second pass finds every scope carded and archives nothing new.
 *
 * @module dsh-game-companion/lib/global-migrate
 */

import { buildCardFromFacts } from './global-card.js'
import {
  compactGlobalStore,
  globalCardKey,
  loadGlobalStore,
  mergeGlobalFacts,
  saveGlobalStore,
} from './global-memory.js'

const isCard = (fact) => fact && fact.key === globalCardKey(fact.scope)

/** Group facts by game and synthesise a card for each game that has none. */
export function planCardSynthesis(store, { now = Date.now() } = {}) {
  const byScope = new Map()
  for (const fact of Array.isArray(store?.facts) ? store.facts : []) {
    const list = byScope.get(fact.scope) || []
    list.push(fact)
    byScope.set(fact.scope, list)
  }
  const cards = []
  for (const [scope, facts] of byScope) {
    if (facts.some(isCard)) continue
    const card = buildCardFromFacts({
      scope,
      scopeTitle: facts[0]?.scopeTitle || scope,
      facts,
      now,
      source: 'backfill',
    })
    if (card !== null) cards.push(card)
  }
  return cards
}

/** A card written today can still describe a game played last week; keep its time. */
export function reanchorCards(store, { now = Date.now() } = {}) {
  let moved = 0
  for (const fact of Array.isArray(store?.facts) ? store.facts : []) {
    if (fact.key !== globalCardKey(fact.scope)) continue
    const coversAt = Number(fact.meta?.coversAt)
    if (!(coversAt > 0) || coversAt >= now) continue
    if (Number(fact.at) === coversAt && Number(fact.updatedAt) === coversAt) continue
    fact.at = coversAt
    fact.updatedAt = coversAt
    moved += 1
  }
  return moved
}

/**
 * A scope with only an open question and no story is a stray page (a choice menu,
 * a debrief note), not a game. Mark it junk so the digest skips it; the fact stays
 * readable through global_memory.
 */
export function markJunkScopes(store) {
  const byScope = new Map()
  for (const fact of Array.isArray(store?.facts) ? store.facts : []) {
    const list = byScope.get(fact.scope) || []
    list.push(fact)
    byScope.set(fact.scope, list)
  }
  let marked = 0
  for (const [, facts] of byScope) {
    if (facts.some(isCard)) continue
    const narrative = facts.some((fact) => fact.kind === 'event' || fact.kind === 'character' || fact.kind === 'summary')
    if (narrative) continue
    for (const fact of facts) {
      if (fact.meta?.junk === true) continue
      fact.meta = { ...(fact.meta || {}), junk: true }
      marked += 1
    }
  }
  return marked
}

/** A dry run counts the same way a real one does, but never touches disk. */
function previewStore(store, cards, now) {
  const copy = { ...store, facts: store.facts.slice() }
  for (const card of cards) {
    copy.facts.push({
      id: 'preview-' + card.scope,
      key: card.key,
      scope: card.scope,
      scopeTitle: card.scopeTitle,
      kind: card.kind,
      text: card.text,
      layer: 'observation',
      characters: Array.isArray(card.meta.cast) ? card.meta.cast : [],
      meta: card.meta,
      at: Number(card.meta.coversAt) || now,
      updatedAt: Number(card.meta.coversAt) || now,
      hits: 0,
    })
  }
  return copy
}

/**
 * Migrate the store: synthesise missing cards, compact in card mode, save.
 *
 * @returns {{cardsAdded: number, before: number, after: number, cards: number, archived: number, kept: number, store: object}}
 */
export async function migrateGlobalStore(root, {
  now = Date.now(),
  maxTotal = 40,
  maxPerScope = 20,
  archive = true,
  archiveKeepDays = 0,
  dryRun = false,
} = {}) {
  const before = await loadGlobalStore(root)
  const cards = planCardSynthesis(before, { now })
  if (!dryRun && cards.length > 0) {
    // Carry the cast on the fact itself: once the character rows are archived, the
    // card's `characters` array is what keeps the names searchable.
    const inputs = cards.map((card) => ({
      ...card,
      characters: Array.isArray(card.meta.cast) ? card.meta.cast : [],
      layer: 'observation',
      // Keep story time, not run time: the digest orders games by when they were
      // last played, and a migration must not make old games look new.
      at: Number(card.meta.coversAt) || now,
    }))
    await mergeGlobalFacts(root, inputs, { maxFacts: 1_000_000, retentionDays: 0 })
  }
  const store = dryRun ? previewStore(before, cards, now) : await loadGlobalStore(root)
  const reanchored = reanchorCards(store, { now })
  const junkMarked = markJunkScopes(store)
  const result = await compactGlobalStore(root, store, {
    maxPerScope,
    maxTotal,
    retentionDays: 0,
    archive: dryRun ? false : archive,
    archiveKeepDays,
    cardFirst: true,
    now,
  })
  if (!dryRun) await saveGlobalStore(root, store)
  return {
    cardsAdded: cards.length,
    before: before.facts.length,
    after: store.facts.length,
    cards: store.facts.filter(isCard).length,
    archived: result.archived,
    kept: result.kept,
    reanchored,
    junkMarked,
    store,
  }
}
