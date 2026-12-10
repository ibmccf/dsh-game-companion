#!/usr/bin/env node
/**
 * One-shot backfill: import every existing per-game memory space into the global
 * store (memory/_global/global-memory.json).
 *
 * What it reads, per space folder: characters.json, events.json, threads.json,
 * summary.json. Puzzle/clue files are intentionally NOT imported: they are
 * per-playthrough mechanics and can contain unrelated player controls or OCR
 * noise. Only story facts belong in the global store.
 *
 * Idempotent: the store keys each fact by scope+kind+text, so running it twice
 * updates instead of duplicating. Safe to run while the plugin is running; the
 * store is replaced atomically.
 *
 * Usage:
 *   node tools/backfill-global-memory.mjs --dry-run
 *   node tools/backfill-global-memory.mjs
 *   node tools/backfill-global-memory.mjs --root "C:/path/to/memory"
 */

import { readFile, readdir, stat } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import {
  globalMemoryStorePath,
  loadGlobalStore,
  mergeGlobalFacts,
  spaceStateToGlobalFacts,
} from '../lib/global-memory.js'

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
      console.log('usage: node tools/backfill-global-memory.mjs [--dry-run] [--root <memory dir>] [--max-facts N]')
      process.exit(0)
    }
  }
  return out
}

/** Read one JSON file; missing or broken is null, never a crash. */
async function readJson(dir, name) {
  try {
    return JSON.parse(await readFile(join(dir, name), 'utf8'))
  } catch {
    return null
  }
}

/** "纸风车_1234abcd" → "纸风车"; other names stay readable. */
export function prettyScopeTitle(space) {
  const stripped = String(space).replace(/_[0-9a-f]{8}$/i, '')
  return stripped.replace(/_+/g, ' ').trim() || String(space)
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

async function main() {
  const options = parseArgs(process.argv)
  let entries
  try {
    entries = await readdir(options.root, { withFileTypes: true })
  } catch (error) {
    console.error('读不到记忆根目录：' + options.root + '（' + error.message + '）')
    process.exit(1)
  }
  const spaces = []
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name === '_global') continue
    spaces.push(entry.name)
  }
  spaces.sort()

  const rows = []
  const allFacts = []
  for (const space of spaces) {
    const dir = join(options.root, space)
    const state = await loadSpaceState(dir)
    const title = prettyScopeTitle(space)
    const facts = spaceStateToGlobalFacts(space, title, state)
    if (facts.length === 0) continue
    allFacts.push(...facts)
    rows.push({
      space,
      title,
      characters: state.characters.length,
      events: state.events.length,
      threads: state.threads.length,
      summary: state.summary && state.summary.text ? 1 : 0,
      facts: facts.length,
      lastWrite: await stat(dir).then((info) => info.mtime).catch(() => null),
    })
  }

  const storePath = globalMemoryStorePath(options.root)
  const before = await loadGlobalStore(options.root)
  console.log('记忆根目录：' + options.root)
  console.log('全局库：' + storePath + '（现有 ' + before.facts.length + ' 条）')
  console.log('')
  console.log('空间'.padEnd(4) + '事实  人物  事件  未解  前情  名称')
  let total = 0
  for (const row of rows) {
    total += row.facts
    console.log(
      String(row.facts).padStart(4) + '  '
      + String(row.characters).padStart(4) + '  '
      + String(row.events).padStart(4) + '  '
      + String(row.threads).padStart(4) + '  '
      + String(row.summary).padStart(4) + '  '
      + row.title,
    )
  }
  console.log('')
  console.log('合计：' + rows.length + ' 个有内容的游戏空间，' + total + ' 条事实。')

  if (options.dryRun) {
    console.log('（--dry-run：没有写入。去掉参数再跑一次即可落盘。）')
    return
  }
  if (allFacts.length === 0) {
    console.log('没有可回填的内容，未写入。')
    return
  }
  const result = await mergeGlobalFacts(options.root, allFacts, { maxFacts: options.maxFacts, retentionDays: 0 })
  console.log(`写入完成：新增 ${result.created} 条，更新 ${result.updated} 条，跳过 ${result.skipped} 条，全局库现在 ${result.total} 条。`)
  if (result.total > 800) {
    console.log('提示：超过默认保留条数 800，设置页的「全局记忆保留条数」可以调大，否则旧游戏会在裁剪时被丢弃。')
  }
}

main().catch((error) => {
  console.error('回填失败：' + (error && error.stack ? error.stack : String(error)))
  process.exit(1)
})
