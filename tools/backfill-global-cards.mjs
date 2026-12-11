#!/usr/bin/env node
/**
 * One-shot backfill: build one game card per memory space in the global store.
 *
 * A card is the one line the `[全局记忆]` digest can afford: which game this was,
 * whether the run ended, what happened, and what is still open. It is built
 * deterministically from `summary.json` / `events.json` / `threads.json` /
 * `characters.json` — no model call — so it works offline and cannot invent a
 * fact. Spaces with a recap get its text; the rest get a skeleton from the newest
 * three beats.
 *
 * Non-destructive: existing facts are never deleted or archived here. A card is
 * written under the stable key `<scope>|card`, so rerunning updates instead of
 * stacking, and the digest already suppresses a game's old one-liners once its
 * card is present.
 *
 * Usage:
 *   node tools/backfill-global-cards.mjs --dry-run
 *   node tools/backfill-global-cards.mjs
 *   node tools/backfill-global-cards.mjs --root "C:/path/to/memory"
 */

import { readFile, readdir } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildGameCard, cleanScopeTitle } from '../lib/global-card.js'
import { formatGlobalDigest, globalCardKey, loadGlobalStore, mergeGlobalFacts } from '../lib/global-memory.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = join(HERE, '..', 'memory')

function parseArgs(argv) {
  const out = { root: DEFAULT_ROOT, dryRun: false, maxFacts: 5000 }
  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dry-run') out.dryRun = true
    else if (arg === '--root') { index += 1; out.root = resolve(argv[index] || '') }
    else if (arg === '--max-facts') { index += 1; out.maxFacts = Math.max(20, Math.round(Number(argv[index]) || 5000)) }
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node tools/backfill-global-cards.mjs [--dry-run] [--root <memory dir>] [--max-facts N]')
      process.exit(0)
    }
  }
  return out
}

/** Read one JSON file; a missing or broken file is null, never a crash. */
async function readJson(dir, name) {
  try {
    return JSON.parse(await readFile(join(dir, name), 'utf8'))
  } catch {
    return null
  }
}

async function loadSpaceState(dir) {
  const [characters, events, threads, summary] = await Promise.all([
    readJson(dir, 'characters.json'),
    readJson(dir, 'events.json'),
    readJson(dir, 'threads.json'),
    readJson(dir, 'summary.json'),
  ])
  return {
    characters: Array.isArray(characters) ? characters : [],
    events: Array.isArray(events) ? events : [],
    threads: Array.isArray(threads) ? threads : [],
    summary: summary && typeof summary === 'object' ? summary : null,
  }
}

const short = (text, max = 64) => (text.length > max ? text.slice(0, max) + '…' : text)

function cardCounts(store) {
  const cards = store.facts.filter((fact) => fact.key === globalCardKey(fact.scope))
  const perScope = new Map()
  for (const card of cards) perScope.set(card.scope, (perScope.get(card.scope) || 0) + 1)
  const duplicates = [...perScope.entries()].filter(([, count]) => count > 1)
  return { cards: cards.length, duplicates }
}

async function main() {
  const options = parseArgs(process.argv)
  let entries
  try {
    entries = await readdir(options.root, { withFileTypes: true })
  } catch (error) {
    console.error('读不到记忆根目录：' + options.root + '（' + error.message + '）')
    process.exit(1)
  }
  const spaces = entries
    .filter((entry) => entry.isDirectory() && entry.name !== '_global')
    .map((entry) => entry.name)
    .sort()

  const cards = []
  const rows = []
  for (const space of spaces) {
    const dir = join(options.root, space)
    const state = await loadSpaceState(dir)
    const title = cleanScopeTitle(space) || space
    const card = buildGameCard({ scope: space, scopeTitle: title, state, source: 'backfill' })
    if (card === null) {
      rows.push({ space, empty: true, quality: '-', text: '（没有可整理的内容）' })
      continue
    }
    cards.push(card)
    rows.push({ space, empty: false, quality: card.meta.quality, text: card.text })
  }

  const storePath = join(options.root, '_global', 'global-memory.json')
  const before = await loadGlobalStore(options.root)
  const beforeCards = cardCounts(before)
  console.log('记忆根目录：' + options.root)
  console.log('全局库：' + storePath + '（现有 ' + before.facts.length + ' 条，卡片 ' + beforeCards.cards + ' 张）')
  console.log('')
  for (const row of rows) {
    console.log('· ' + row.space)
    console.log('  ' + (row.empty ? row.text : '[' + row.quality + '] ' + short(row.text, 120)))
  }
  console.log('')
  console.log('合计：' + cards.length + ' 张卡 / ' + spaces.length + ' 个空间（' + rows.filter((row) => row.empty).length + ' 个空空间跳过）。')

  if (options.dryRun) {
    console.log('（--dry-run：没有写入。去掉参数再跑一次即可落盘。）')
    return
  }
  if (cards.length === 0) {
    console.log('没有可回填的卡片，未写入。')
    return
  }

  const result = await mergeGlobalFacts(options.root, cards.map((card) => ({
    ...card,
    at: Number(card.meta.coversAt) || undefined,
  })), { maxFacts: options.maxFacts, retentionDays: 0 })
  console.log(`写入完成：新增 ${result.created} 张，更新 ${result.updated} 张，跳过 ${result.skipped} 张，全局库现在 ${result.total} 条。`)

  const after = await loadGlobalStore(options.root)
  const afterCards = cardCounts(after)
  console.log('卡片：' + afterCards.cards + ' 张' + (afterCards.duplicates.length === 0 ? '，没有重复卡' : '，重复：' + afterCards.duplicates.map(([scope, count]) => scope + '×' + count).join('、')))
  const digest = formatGlobalDigest(after, { maxChars: 360, maxFacts: 3, maxCards: 2 })
  console.log('')
  console.log('现在每次唤醒看到的全局摘要：')
  console.log(digest || '（空）')
}

main().catch((error) => {
  console.error('回填失败：' + (error && error.stack ? error.stack : String(error)))
  process.exit(1)
})
