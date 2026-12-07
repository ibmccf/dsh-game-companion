#!/usr/bin/env node
/**
 * review-pack.mjs — one session's plugin logs into a review bundle + task sheet.
 *
 *   node tools/review-pack.mjs --from "2026-12-07 21:00" --to "2026-12-07 21:40" \
 *     --log-dir logs --out ..\复盘与计划\review-...
 *
 * Complementary to tools/debrief.mjs: that one reads the DSH session log (the real
 * prompt and reply text) and builds index.html; this one reads the plugin's own
 * decision/evidence/speech logs and writes the tables a reviewer needs plus a
 * filled task sheet. Neither captures anything: both read what already exists.
 */
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { buildDialogue, buildTimeline, clockOf, filterWindow, framesToCopy, parseJsonl, renderPrompt, summarize } from '../lib/debrief.js'

const here = dirname(fileURLToPath(import.meta.url))
const plugin = resolve(here, '..')

function arg(name, fallback = '') {
  const index = process.argv.indexOf('--' + name)
  return index >= 0 && process.argv[index + 1] !== undefined ? process.argv[index + 1] : fallback
}

/** "2026-12-07 21:00" | "21:00" (today) | epoch ms → ms */
function parseClock(text, baseDay) {
  const value = String(text || '').trim()
  if (value === '') return 0
  if (/^\d+$/.test(value)) return Number(value)
  const full = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/.exec(value)
  if (full) return new Date(full[1] + 'T' + full[2] + ':' + (full[3] || '00') + '+08:00').getTime()
  const short = /^(\d{2}:\d{2})(?::(\d{2}))?$/.exec(value)
  if (short && baseDay) return new Date(baseDay + 'T' + short[1] + ':' + (short[2] || '00') + '+08:00').getTime()
  throw new Error('看不懂的时间：' + value + '（用 "YYYY-MM-DD HH:MM" 或 "HH:MM"）')
}

const fromArg = arg('from')
const toArg = arg('to')
const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
const from = parseClock(fromArg, today)
const to = parseClock(toArg, today) || (from > 0 ? from + 30 * 60000 : 0)
if (from <= 0) {
  console.error('用法：node tools/review-pack.mjs --from "YYYY-MM-DD HH:MM" [--to ...] [--log-dir logs] [--out 目录] [--game 名字]')
  process.exit(2)
}
const logDir = resolve(arg('log-dir', join(plugin, 'logs')))
const outDir = resolve(arg('out', join(plugin, '..', '复盘与计划', 'review-' + String(fromArg).replace(/[: ]/g, '-') + '-' + String(toArg || clockOf(to)).replace(/[: ]/g, '-'))))
const game = arg('game', '')
const maxFrames = Number(arg('max-frames', '200')) || 200

function readRange(prefix) {
  const records = []
  for (let day = from - 86400000; day <= to + 86400000; day += 86400000) {
    const name = new Date(day + 8 * 3600 * 1000).toISOString().slice(0, 10)
    const path = join(logDir, prefix + '-' + name + '.jsonl')
    if (!existsSync(path)) continue
    records.push(...parseJsonl(readFileSync(path, 'utf8')))
  }
  return records
}

const decisions = filterWindow(readRange('decisions'), { from, to })
const evidence = filterWindow(readRange('evidence'), { from, to })
const speech = filterWindow(readRange('speech'), { from, to })
if (decisions.length === 0) {
  console.error('这个窗口里没有决策记录：' + clockOf(from) + ' – ' + clockOf(to) + '（日志目录 ' + logDir + '）')
  process.exit(1)
}

const stats = summarize({ decisions, evidence, speech, window: { from, to } })
const dialogue = buildDialogue(decisions)
const timeline = buildTimeline({ decisions, evidence, speech })

mkdirSync(join(outDir, 'data'), { recursive: true })
mkdirSync(join(outDir, 'frames'), { recursive: true })
const write = (name, text) => writeFileSync(join(outDir, 'data', name), text, 'utf8')
write('decisions-window.json', JSON.stringify(decisions, null, 1))
write('evidence-window.json', JSON.stringify(evidence, null, 1))
write('speech-window.json', JSON.stringify(speech, null, 1))
write('stats.json', JSON.stringify(stats, null, 2))

const csv = (rows, columns) => [columns.join(','), ...rows.map((row) => columns.map((key) => {
  const value = row[key] === undefined || row[key] === null ? '' : String(row[key])
  return /[",\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
}).join(','))].join('\n') + '\n'
write('timeline.csv', csv(timeline, ['time', 'type', 'ref', 'text']))
write('dialogue.csv', csv(dialogue, ['time', 'trigger', 'beatId', 'text', 'chars', 'marker', 'tag', 'shortened', 'delayMs', 'status', 'reason']))

const wanted = framesToCopy(evidence, { max: maxFrames })
const frameRows = []
let copied = 0
let missing = 0
for (const [index, path] of wanted.entries()) {
  const name = String(index + 1).padStart(3, '0') + '_' + basename(path)
  if (existsSync(path)) {
    copyFileSync(path, join(outDir, 'frames', name))
    copied += 1
    frameRows.push({ idx: index + 1, file: name, source: path, copied: 'yes' })
  } else {
    missing += 1
    frameRows.push({ idx: index + 1, file: '', source: path, copied: 'missing' })
  }
}
write('frames.csv', csv(frameRows, ['idx', 'file', 'source', 'copied']))

const files = [
  '- data/decisions-window.json — 全部决策（唤醒/吐槽/回复/投递/静默），' + decisions.length + ' 条',
  '- data/evidence-window.json — OCR/ASR 证据，' + evidence.length + ' 条',
  '- data/speech-window.json — ASR 语音，' + speech.length + ' 条',
  '- data/timeline.csv — 三类合并时间线，' + timeline.length + ' 行',
  '- data/dialogue.csv — 每条回复与触发它的节拍，' + dialogue.length + ' 行',
  '- data/frames.csv + frames/ — 原始帧，复制 ' + copied + ' 张，缺失 ' + missing + ' 张',
  '- data/stats.json — 本次口径统计',
].join('\n')

const statsBlock = [
  '| 项 | 数值 |', '| --- | --- |',
  '| 窗口 | ' + stats.window.start + ' – ' + stats.window.end + ' |',
  '| 决策 | ' + stats.decisions + ' |',
  '| 唤醒 / 吐槽 | ' + stats.wakes + ' / ' + stats.banters + ' |',
  '| 回复（鱼/谜） | ' + stats.replies + '（' + stats.fish + '/' + stats.puzzle + '） |',
  '| 静默 | ' + stats.silences + '（分母：' + stats.wakes + ' 次唤醒） |',
  '| 截断 | ' + stats.shortened + '（分母：' + stats.replies + ' 条回复） |',
  '| OCR / ASR | ' + stats.ocr + ' / ' + stats.asr + ' |',
  '| 帧 | ' + stats.frames + '（证据引用去重） |',
  '| 平均字数 / 最长 | ' + stats.avgChars + ' / ' + stats.maxChars + ' |',
  '| 平均时延 | ' + stats.avgDelayMs + ' ms |',
  '| 标签分布 | ' + (stats.tags.length === 0 ? '无' : stats.tags.map(([key, count]) => key + ' ' + count).join('、')) + ' |',
].join('\n')

const session = [
  '| 项 | 值 |', '| --- | --- |',
  '| 游戏/视频 | ' + (game || '（未填，从日志与帧里判断）') + ' |',
  '| 时窗 | ' + stats.window.start + ' – ' + stats.window.end + '（Asia/Shanghai） |',
  '| 素材目录 | ' + outDir + ' |',
].join('\n')

const templatePath = join(plugin, 'docs', '复盘提示词.md')
const template = existsSync(templatePath) ? readFileSync(templatePath, 'utf8') : '# 复盘\n\n{{SESSION}}\n\n{{FILES}}\n\n{{STATS}}\n'
writeFileSync(join(outDir, '复盘任务书.md'), renderPrompt(template, { session, files, stats: statsBlock }), 'utf8')
writeFileSync(join(outDir, 'README.md'), '# 复盘素材包 · ' + stats.window.start + '–' + stats.window.end + '\n\n由 tools/review-pack.mjs 从插件日志生成，只读不采集。\n\n## 目录\n\n' + files + '\n', 'utf8')

console.log('复盘素材包已生成：' + outDir)
console.log('  决策 ' + decisions.length + ' / 证据 ' + evidence.length + ' / 语音 ' + speech.length + ' / 回复 ' + dialogue.length)
console.log('  帧：复制 ' + copied + '，缺失 ' + missing)
console.log('  任务书：' + join(outDir, '复盘任务书.md'))
