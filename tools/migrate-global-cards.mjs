#!/usr/bin/env node
/**
 * One-time migration: turn the global store into one card per game.
 *
 * Why: before cards, a game cost a dozen one-liners and still could not answer
 * "which game was that". This pass synthesises a card for every game that has
 * none (from the facts already stored, no model call), then compacts in card mode:
 * one card per game stays hot, everything else goes to memory/_global/archive/.
 *
 * Safe: rerunning is a no-op, dropped facts are archived rather than deleted, and
 * --dry-run computes the same numbers without writing anything.
 *
 * Usage:
 *   node tools/migrate-global-cards.mjs --dry-run
 *   node tools/migrate-global-cards.mjs
 *   node tools/migrate-global-cards.mjs --root "C:/path/to/memory" --max-total 40
 */

import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { migrateGlobalStore, planCardSynthesis } from '../lib/global-migrate.js'
import { formatGlobalDigest, globalCardKey, loadGlobalStore, searchGlobalFacts } from '../lib/global-memory.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_ROOT = join(HERE, '..', 'memory')

function parseArgs(argv) {
  const out = { root: DEFAULT_ROOT, dryRun: false, maxTotal: 40, maxPerScope: 20, archive: true }
  for (let index = 2; index < argv.length; index += 1) {
    const arg = argv[index]
    if (arg === '--dry-run') out.dryRun = true
    else if (arg === '--root') { index += 1; out.root = resolve(argv[index] || '') }
    else if (arg === '--max-total') { index += 1; out.maxTotal = Math.max(10, Math.round(Number(argv[index]) || 40)) }
    else if (arg === '--per-scope') { index += 1; out.maxPerScope = Math.max(10, Math.round(Number(argv[index]) || 20)) }
    else if (arg === '--no-archive') out.archive = false
    else if (arg === '--help' || arg === '-h') {
      console.log('usage: node tools/migrate-global-cards.mjs [--dry-run] [--root <memory dir>] [--max-total N] [--per-scope N] [--no-archive]')
      process.exit(0)
    }
  }
  return out
}

const short = (text, max = 96) => (text.length > max ? text.slice(0, max) + '…' : text)

async function main() {
  const options = parseArgs(process.argv)
  const storePath = join(options.root, '_global', 'global-memory.json')
  const before = await loadGlobalStore(options.root)
  const planned = planCardSynthesis(before, { now: Date.now() })
  console.log('记忆根目录：' + options.root)
  console.log('全局库：' + storePath + '（现有 ' + before.facts.length + ' 条，' + before.facts.filter((fact) => fact.key === globalCardKey(fact.scope)).length + ' 张卡）')
  console.log('')
  for (const card of planned) console.log('· 新建卡 ' + card.scope + '\n  ' + short(card.text))
  console.log('')

  const result = await migrateGlobalStore(options.root, {
    maxTotal: options.maxTotal,
    maxPerScope: options.maxPerScope,
    archive: options.archive && !options.dryRun,
    dryRun: options.dryRun,
  })
  console.log('补卡：' + result.cardsAdded + ' 张；事实 ' + result.before + ' → ' + result.after + ' 条；卡片 ' + result.cards + ' 张；归档 ' + result.archived + ' 条；时间重锚 ' + result.reanchored + ' 张；标记杂页 ' + result.junkMarked + ' 条。')
  if (options.dryRun) {
    console.log('（--dry-run：没有写入，也没有归档。去掉参数再跑一次即可落盘。）')
    return
  }
  const after = result.store
  const digest = formatGlobalDigest(after, { maxChars: 360, maxFacts: 3, maxCards: 2 })
  console.log('')
  console.log('现在每次唤醒看到的全局摘要：')
  console.log(digest || '（空）')

  const named = after.facts.find((fact) => fact.key === globalCardKey(fact.scope) && fact.meta?.game)
  if (named) {
    const hits = searchGlobalFacts(after, { query: named.meta.game, limit: 1 })
    console.log('')
    console.log('检索自检：global_memory "' + named.meta.game + '" → ' + (hits.length > 0 ? '命中《' + (hits[0].meta?.game || hits[0].scopeTitle) + '》' : '没有命中'))
  }
}

main().catch((error) => {
  console.error('迁移失败：' + (error && error.stack ? error.stack : String(error)))
  process.exit(1)
})
