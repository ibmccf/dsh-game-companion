#!/usr/bin/env node
/**
 * Offline replay for the second 2026-12-07 batch.
 *
 * Three decisions are checked against the recorded runs, not against fixtures:
 *
 *  1. ending cards   — 《黑暗小红帽》 05_证据时间线.csv, the END3 card that was
 *                      answered as if it were a load screen;
 *  2. farewell       — the same run's 06_语音转写.csv, 「下游戏再见拜拜」;
 *  3. dialogue hold  — 《妈妈》 speech timeline vs. the banters actually written,
 *                      the two that landed inside the goodbye.
 *
 * Usage:
 *   node tools/replay-review-2026-12-07.mjs
 *   node tools/replay-review-2026-12-07.mjs --dark-red <dir> --mother <dir>
 *
 * @module dsh-game-companion/tools/replay-review-2026-12-07
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

import { endingMarkerOf } from '../lib/ending-marker.js'
import { farewellMarkerOf } from '../lib/farewell.js'
import { PROACTIVE_HOLD_MS, holdsProactiveTurn } from '../lib/proactive-hold.js'

const here = dirname(fileURLToPath(import.meta.url))
const workspace = resolve(here, '..', '..')

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  return index === -1 ? fallback : process.argv[index + 1]
}

const darkRed = arg('dark-red', join(workspace, '复盘与计划', '复盘_黑暗小红帽_2026-12-07'))
const mother = arg('mother', join(workspace, '复盘与计划', 'review-2026-12-07-0305-0345'))

/** Minimal RFC4180 reader: quoted fields, embedded commas and doubled quotes. */
export function parseCsv(text) {
  const source = String(text || '').replace(/^\uFEFF/u, '')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let index = 0; index < source.length; index += 1) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') { field += '"'; index += 1 } else quoted = false
      } else field += char
      continue
    }
    if (char === '"') { quoted = true; continue }
    if (char === ',') { row.push(field); field = ''; continue }
    if (char === '\n') { row.push(field); rows.push(row); row = []; field = ''; continue }
    if (char === '\r') continue
    field += char
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row) }
  const header = (rows.shift() || []).map((name) => name.trim())
  return rows
    .filter((cells) => cells.some((cell) => String(cell).trim() !== ''))
    .map((cells) => Object.fromEntries(header.map((name, index) => [name, cells[index] ?? ''])))
}

function readIfPresent(path) {
  try { return readFileSync(path, 'utf8') } catch { return null }
}

/** Seconds since local midnight, from "HH:MM:SS" or "HH:MM". */
export function clockSeconds(stamp) {
  const match = String(stamp || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/)
  if (match === null) return null
  return Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3] || 0)
}

function clock(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  const pad = (value) => String(value).padStart(2, '0')
  return pad(Math.floor(total / 3600)) + ':' + pad(Math.floor((total % 3600) / 60)) + ':' + pad(total % 60)
}

// ---- 1. ending cards -------------------------------------------------------
const evidence = readIfPresent(join(darkRed, '05_证据时间线.csv'))
const endingHits = []
if (evidence !== null) {
  for (const row of parseCsv(evidence)) {
    const marker = endingMarkerOf(row['文本'])
    if (marker === null) continue
    endingHits.push({ time: row['时间'], marker: marker.marker, text: row['文本'], source: row['来源'] })
  }
}

// ---- 2. farewell -----------------------------------------------------------
const speech = readIfPresent(join(darkRed, '06_语音转写.csv'))
const farewellHits = []
if (speech !== null) {
  for (const row of parseCsv(speech)) {
    const marker = farewellMarkerOf(row['转写文本'])
    if (marker === null) continue
    farewellHits.push({ time: row['时间'], label: marker.label, text: row['转写文本'] })
  }
}

// ---- 3. dialogue hold vs. the recorded banters -----------------------------
const timeline = readIfPresent(join(mother, 'data', 'timeline.csv'))
const decisions = readIfPresent(join(mother, 'data', 'decisions-window.json'))
const speechTimes = []
const subtitleTimes = []
if (timeline !== null) {
  for (const row of parseCsv(timeline)) {
    const type = String(row['type'] || '')
    const seconds = clockSeconds(row['time'])
    if (seconds === null) continue
    if (/speech|asr/i.test(type)) speechTimes.push(seconds)
    // Subtitles are the game's own dialogue; the streamer's commentary is
    // speech, not dialogue, and must not mute the companion for a whole run.
    if (/ocr/i.test(type)) subtitleTimes.push(seconds)
  }
}
speechTimes.sort((a, b) => a - b)
subtitleTimes.sort((a, b) => a - b)

const banterTimes = []
if (decisions !== null) {
  try {
    for (const event of JSON.parse(decisions)) {
      if (!/banter/i.test(String(event.kind || ''))) continue
      const date = new Date(Number(event.t))
      const seconds = date.getHours() * 3600 + date.getMinutes() * 60 + date.getSeconds()
      banterTimes.push(seconds)
    }
  } catch { /* a missing or partial export only means no banter column */ }
}
banterTimes.sort((a, b) => a - b)

const newestBefore = (clockList, second) => {
  let found = 0
  for (const stamp of clockList) { if (stamp <= second) found = stamp; else break }
  return found
}
const holdHits = (clockList) => banterTimes
  .map((second) => ({ second, speechAt: newestBefore(clockList, second) }))
  // This replay works in whole seconds, so the millisecond hold is converted.
  .filter((entry) => entry.speechAt > 0 && holdsProactiveTurn({ speechAt: entry.speechAt, now: entry.second, holdMs: PROACTIVE_HOLD_MS / 1000 }))
const heldBanters = holdHits(speechTimes)
const heldBySubtitle = holdHits(subtitleTimes)

const goodbye = [3 * 3600 + 34 * 60, 3 * 3600 + 42 * 60]
const inGoodbye = (second) => second >= goodbye[0] && second <= goodbye[1]

// ---- report ----------------------------------------------------------------
console.log('ending cards recognised: ' + endingHits.length)
for (const hit of endingHits) console.log('  ' + hit.time + '  ' + hit.marker + '  ' + hit.text + '  [' + hit.source + ']')
if (endingHits.length === 0) console.log('  (none: check the archive path)')

console.log('farewell lines recognised: ' + farewellHits.length)
for (const hit of farewellHits) console.log('  ' + hit.time + '  ' + hit.label + '  ' + hit.text)
if (farewellHits.length === 0) console.log('  (none: the goodbye may be missing from the transcript)')

const goodbyeHeld = heldBanters.filter((entry) => inGoodbye(entry.second))
console.log('speech lines: ' + speechTimes.length + ', subtitle lines: ' + subtitleTimes.length + ', banters: ' + banterTimes.length)
console.log('banters deferred by an all-speech hold: ' + heldBanters.length + '/' + banterTimes.length)
console.log('banters deferred by a subtitle hold:   ' + heldBySubtitle.length + '/' + banterTimes.length)
for (const entry of heldBySubtitle.filter((row) => inGoodbye(row.second))) {
  console.log('  subtitle hold: ' + clock(entry.second) + '  newest subtitle ' + clock(entry.speechAt))
}
console.log('  of those, inside 03:34:00-03:42:00: ' + goodbyeHeld.length)
for (const entry of goodbyeHeld) {
  console.log('  ' + clock(entry.second) + '  newest speech ' + clock(entry.speechAt) + ' (' + (entry.second - entry.speechAt) + 's earlier)')
}
console.log('hold window: ' + PROACTIVE_HOLD_MS + 'ms after the newest line')
if (endingHits.length === 0 || farewellHits.length === 0) process.exitCode = 1
