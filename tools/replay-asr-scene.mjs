#!/usr/bin/env node
/**
 * Offline replay for the ASR scene gate (A3).
 *
 * Feeds the 2026-12-05 evidence log through the same scene classifier and
 * evidence module the plugin uses, and reports whether any credits/menu state
 * was confirmed by audio alone, plus the watermark that suppressed the wake at
 * 22:47:53.
 *
 * Usage: node tools/replay-asr-scene.mjs
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createSceneEvidence } from '../lib/scene-evidence.js'
import { classifyScene } from '../lib/scene-style.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const evidenceFile = join(root, 'logs', 'evidence-2026-12-05.jsonl')

if (!existsSync(evidenceFile)) {
  console.log('SKIP: logs/evidence-2026-12-05.jsonl is not present in this checkout')
  process.exit(0)
}

// The session window, half-open: 22:27:00 - 23:35:00 Asia/Shanghai.
const T0 = Date.parse('2026-12-05T14:27:00Z')
const T1 = Date.parse('2026-12-05T15:35:00Z')

const rows = readFileSync(evidenceFile, 'utf8')
  .split('\n')
  .filter((line) => line.trim() !== '')
  .map((line) => JSON.parse(line))
  .filter((row) => row.t >= T0 && row.t < T1)
  .sort((a, b) => a.t - b.t)

const tracker = createSceneEvidence()
const confirmations = []
const watermarkCandidates = []

for (const row of rows) {
  const text = String(row.text || '')
  if (text === '') continue
  const source = row.source === 'asr' ? 'asr' : 'ocr'
  const scene = classifyScene({ text })
  if (scene.kind !== 'credits' && scene.kind !== 'menu') continue
  const result = tracker.observe(text, row.t, { source })
  if (/字幕志愿者|谢谢观看|中文字幕/.test(text)) {
    watermarkCandidates.push({ t: row.t, source, text, confirmed: result.confirmed })
  }
  if (result.confirmed) {
    confirmations.push({ t: row.t, source, kind: scene.kind, text: text.slice(0, 40), distinct: result.distinct, strong: result.strong })
  }
}

const audioOnlyConfirmations = confirmations.filter((entry) => entry.source === 'asr')
const confirmedWatermarks = watermarkCandidates.filter((entry) => entry.confirmed)

const summary = {
  rows: rows.length,
  watermarkCandidates: watermarkCandidates.length,
  watermarkConfirmed: confirmedWatermarks.length,
  sceneConfirmations: confirmations.length,
  audioOnlyConfirmations: audioOnlyConfirmations.length,
  firstConfirmationAt: confirmations.length > 0 ? new Date(confirmations[0].t).toISOString() : null,
  lastConfirmationAt: confirmations.length > 0 ? new Date(confirmations[confirmations.length - 1].t).toISOString() : null,
  confirmations: confirmations.slice(0, 12),
}
console.log(JSON.stringify(summary, null, 2))

const failures = []
if (confirmedWatermarks.length > 0) {
  failures.push('a caption watermark confirmed a scene: ' + confirmedWatermarks.map((w) => w.text).slice(0, 3).join(' / '))
}
if (audioOnlyConfirmations.length > 0) {
  failures.push('audio alone confirmed a scene ' + audioOnlyConfirmations.length + ' time(s)')
}
// The real staff list at the end of the video must still be recognised.
const staffConfirmed = confirmations.some((entry) => /制作名单|素材|音乐提供|立绘|素材：/.test(entry.text))
if (!staffConfirmed) failures.push('the real staff list was never confirmed as credits')

if (failures.length > 0) {
  console.error('REPLAY FAILED: ' + failures.join('; '))
  process.exit(1)
}
console.log('REPLAY OK')
