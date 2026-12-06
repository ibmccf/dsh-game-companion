#!/usr/bin/env node
/**
 * Offline replay for the ASR self-echo gate (A1).
 *
 * Replays the 2026-12-05 transcripts against what the companion actually said
 * that night, and reports what the gate would have dropped. The point is not a
 * percentage: it is that the high-confidence read-backs go and the real speech
 * stays.
 *
 * Usage: node tools/replay-asr-echo.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { isSelfEcho } from '../lib/echo.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const speechFile = join(root, 'logs', 'speech-2026-12-05.jsonl')
const sessionFile = join(root, '..', '.scratch', 'my-desire-audit', 'session-complete.jsonl')

if (!existsSync(speechFile) || !existsSync(sessionFile)) {
  console.log('SKIP: the 2026-12-05 speech log or session log is not present next to this checkout')
  process.exit(0)
}

const T0 = Date.parse('2026-12-05T14:27:00Z')
const T1 = Date.parse('2026-12-05T15:35:00Z')

const said = []
for (const line of readFileSync(sessionFile, 'utf8').split(/\r?\n/)) {
  if (!line.trim()) continue
  let record
  try { record = JSON.parse(line) } catch { continue }
  if (record.type !== 'assistant/message') continue
  const parts = record.data?.message?.content
  if (!Array.isArray(parts)) continue
  for (const part of parts) {
    if (part?.type === 'text' && typeof part.text === 'string') {
      const text = part.text.trim()
      if (text !== '' && text !== '无') said.push(text)
    }
  }
}

const rows = readFileSync(speechFile, 'utf8')
  .split(/\r?\n/)
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))
  .filter((row) => row.t >= T0 && row.t < T1)

const blocked = rows.filter((row) => isSelfEcho(String(row.text || ''), said))
const kept = rows.filter((row) => !isSelfEcho(String(row.text || ''), said))
const blockedHigh = blocked.filter((row) => typeof row.confidence === 'number' && row.confidence >= 0.8)
const keptHigh = kept.filter((row) => typeof row.confidence === 'number' && row.confidence >= 0.8)

const mean = (list) => list.length === 0 ? null
  : Number((list.reduce((sum, row) => sum + Number(row.confidence), 0) / list.length).toFixed(3))

const summary = {
  transcripts: rows.length,
  companionLines: said.length,
  blocked: blocked.length,
  kept: kept.length,
  blockedMeanConfidence: mean(blocked.filter((row) => typeof row.confidence === 'number')),
  keptMeanConfidence: mean(kept.filter((row) => typeof row.confidence === 'number')),
  blockedHighConfidence: blockedHigh.length,
  keptHighConfidence: keptHigh.length,
  blockedSamples: blocked.slice(0, 6).map((row) => ({ confidence: row.confidence, text: String(row.text || '').slice(0, 44) })),
  keptHighSamples: keptHigh.slice(0, 6).map((row) => ({ confidence: row.confidence, text: String(row.text || '').slice(0, 44) })),
}
console.log(JSON.stringify(summary, null, 2))

const failures = []
if (said.length < 100) failures.push('expected the session log to carry the companion lines, got ' + said.length)
// The read-backs were the most confident transcripts of the night, which is
// why no confidence threshold could have caught them.
if (blocked.length === 0) failures.push('no read-back was detected at all')
if (blockedHigh.length === 0) failures.push('no high-confidence read-back was detected')
if (mean(blocked) !== null && mean(kept) !== null && mean(blocked) <= mean(kept)) {
  failures.push('read-backs are not more confident than real speech; the premise of this gate no longer holds')
}
// The contract and the mirror monologue are real speech that must survive.
const survivors = ['一生中只能进入', '恢复成以前的样子', '牺牲一个人当祭品'].map((needle) => ({
  needle,
  kept: kept.some((row) => String(row.text || '').includes(needle)),
}))
for (const entry of survivors) {
  if (!entry.kept) failures.push('real dialogue was dropped: ' + entry.needle)
}

if (failures.length > 0) {
  console.error('REPLAY FAILED: ' + failures.join('; '))
  process.exit(1)
}
console.log('REPLAY OK')
