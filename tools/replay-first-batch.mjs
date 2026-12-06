#!/usr/bin/env node
/**
 * Offline replay for the first delivery batch (P0-A scare gate + P0-B output
 * contract), driven by the 2026-12-05 review data. No capture, no network.
 *
 * Usage: node tools/replay-first-batch.mjs
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { PET_LINE_CAP, shapePetLine } from '../lib/pet-contract.js'
import { createScareGate } from '../lib/scare-gate.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const archive = join(root, '..', '复盘与计划', '复盘_我的愿望_2026-12-05')
const decisions = join(root, 'logs', 'decisions-2026-12-05.jsonl')

if (!existsSync(archive) || !existsSync(decisions)) {
  console.log('SKIP: 2026-12-05 review data is not present next to this checkout')
  process.exit(0)
}

/** Minimal RFC4180 reader for the review CSV (quoted commas/newlines). */
function readCsv(path) {
  const text = readFileSync(path, 'utf8').replace(/^\uFEFF/, '')
  const rows = []
  let row = []
  let field = ''
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i += 1 } else if (ch === '"') quoted = false
      else field += ch
    } else if (ch === '"') quoted = true
    else if (ch === ',') { row.push(field); field = '' }
    else if (ch === '\n') { row.push(field); rows.push(row); row = []; field = '' }
    else if (ch !== '\r') field += ch
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row) }
  return rows
}

function readJsonl(path) {
  return readFileSync(path, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '')
    .map((line) => JSON.parse(line))
}

const dialogue = readCsv(join(archive, '11_按回合校正的对话.csv'))
const header = dialogue[0]
const idx = Object.fromEntries(header.map((name, i) => [name, i]))
const rows = dialogue.slice(1)

let passed = 0
let filtered = 0
let shortened = 0
let maxChars = 0
let expiredByTtl = 0
let polluted = null
const reasons = {}
for (const row of rows) {
  if (row.length <= idx['模型可见输出原文']) continue
  const raw = row[idx['模型可见输出原文']]
  const shaped = shapePetLine(raw, { limit: PET_LINE_CAP })
  const no = row[idx['旧档序号（0起）']]
  if (!shaped.ok) {
    filtered += 1
    reasons[shaped.reason] = (reasons[shaped.reason] || 0) + 1
    if (raw.includes('user[')) polluted = { no, reason: shaped.reason, chars: raw.length }
    continue
  }
  passed += 1
  if (shaped.shortened) shortened += 1
  maxChars = Math.max(maxChars, shaped.chars)
  const received = Date.parse('2026-12-05T' + row[idx['模型收到北京时间']] + '+08:00')
  const output = Date.parse('2026-12-05T' + row[idx['模型输出北京时间']] + '+08:00')
  if (Number.isFinite(received) && Number.isFinite(output) && output - received > 10_000) expiredByTtl += 1
}

const log = readJsonl(decisions)
const scareRows = log.filter((entry) => entry.kind === 'scare-reaction')
const defaultGate = createScareGate()
const defaultStatus = scareRows.map((entry) => defaultGate.observe({
  at: entry.t,
  kind: 'flash',
  sceneKind: 'narrative',
  trustedAudio: false,
}).status)
let confirmedUnderTrusted = 0
const trustedGate = createScareGate()
for (const entry of scareRows) {
  const decision = trustedGate.observe({
    at: entry.t,
    kind: 'flash',
    sceneKind: 'narrative',
    trustedAudio: true,
    soundIsScare: true,
    hasFrame: true,
  })
  if (decision.confirmed) confirmedUnderTrusted += 1
}

const scareTagReplies = log.filter((entry) => entry.kind === 'reply' && entry.tag === '吓')
const gateForTags = createScareGate()
const tagWouldPlay = scareTagReplies.filter((entry) => gateForTags.tagAllowed(entry.t)).length

const summary = {
  replies: {
    total: rows.length,
    bubbleReady: passed,
    filtered,
    filteredReasons: reasons,
    shortened,
    maxVisibleChars: maxChars,
    expiredByTtl,
    pollutedReply: polluted,
  },
  scare: {
    historicalReactions: scareRows.length,
    wouldFireUnderDefaultGate: defaultStatus.filter((status) => status === 'confirmed').length,
    statusesUnderDefault: [...new Set(defaultStatus)],
    wouldConfirmWhenAudioTrustedAndFramePresent: confirmedUnderTrusted,
    modelScareTags: scareTagReplies.length,
    tagsThatWouldStillPlayWithoutConfirmation: tagWouldPlay,
  },
}
console.log(JSON.stringify(summary, null, 2))

const failures = []
if (passed + filtered !== rows.length) failures.push('reply accounting mismatch')
if (maxChars > PET_LINE_CAP) failures.push('visible line exceeded the cap')
if (!polluted || polluted.reason !== 'role-header') failures.push('#63-style prompt leak was not rejected')
if (defaultStatus.some((status) => status === 'confirmed')) failures.push('visual-only history confirmed a scare')
if (tagWouldPlay !== 0) failures.push('scare tag played without a confirmed event')
if (confirmedUnderTrusted !== scareRows.length) failures.push('trusted-audio replay did not confirm every candidate')
if (failures.length > 0) {
  console.error('REPLAY FAILED: ' + failures.join('; '))
  process.exit(1)
}
console.log('REPLAY OK')
