#!/usr/bin/env node
/**
 * Offline replay for the second delivery batch (Commit 3): message envelope,
 * scene evidence, host-chrome eligibility, and self-echo. No capture/network.
 *
 * Usage: node tools/replay-second-batch.mjs
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createSceneEvidence } from '../lib/scene-evidence.js'
import { classifyScene } from '../lib/scene-style.js'
import { clueEligibility } from '../lib/clue-eligibility.js'
import { createSelfEchoRing } from '../lib/echo.js'
import { userMessageOf, messageSourceKind } from '../lib/session-event.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const archive = join(root, '..', '复盘与计划', '复盘_我的愿望_2026-12-05')
const sessionFile = join(root, '..', '.scratch', 'my-desire-audit', 'session-complete.jsonl')
const evidenceFile = join(root, 'logs', 'evidence-2026-12-05.jsonl')
const decisionsFile = join(root, 'logs', 'decisions-2026-12-05.jsonl')

if (!existsSync(archive) || !existsSync(evidenceFile) || !existsSync(decisionsFile)) {
  console.log('SKIP: 2026-12-05 review data is not present next to this checkout')
  process.exit(0)
}

const readJsonl = (path) => readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))

// ---- 1. player message envelope -------------------------------------------------
let players = []
let companion = []
const otherSources = new Map()
if (existsSync(sessionFile)) {
  const records = readJsonl(sessionFile)
  const end = records.find((record) => record.type === 'turn/end' && record.data?.turn === 153)
  const slice = end ? records.slice(0, records.indexOf(end) + 1) : records
  for (const record of slice) {
    if (record.type !== 'user/message') continue
    const message = userMessageOf(record)
    if (!message) continue
    const kind = messageSourceKind(message)
    if (kind === 'user') players.push(message.text)
    else if (kind === 'game-companion') companion.push(message.text)
    else otherSources.set(kind, (otherSources.get(kind) || 0) + 1)
  }
}

// ---- 2. scene evidence ----------------------------------------------------------
const evidence = readJsonl(evidenceFile)
const ocr = evidence.filter((entry) => entry.source === 'ocr' && typeof entry.text === 'string').sort((a, b) => a.t - b.t)
let singleCandidates = 0
let creditsConfirmed = []
const tracker = createSceneEvidence()
for (const entry of ocr) {
  const scene = classifyScene({ text: entry.text })
  if (scene.kind !== 'credits' && scene.kind !== 'menu') continue
  singleCandidates += 1
  const result = tracker.observe(entry.text, entry.t)
  if (result.confirmed && result.kind === 'credits' && !creditsConfirmed.includes(entry.t)) creditsConfirmed.push(entry.t)
}

// ---- 3. host-chrome evidence ----------------------------------------------------
const hostLines = ocr
  .map((entry) => entry.text)
  .filter((text) => /余额|重置\s*[:：]|全谷价|进入高峰|Steam Streaming Speakers|好友列表/.test(text))
const hostAccepted = hostLines.filter((text) => clueEligibility(text, { source: 'scan', captureMode: 'window', region: 'clue' }).eligible)

// ---- 4. self-echo ---------------------------------------------------------------
const decisions = readJsonl(decisionsFile)
const said = decisions.find((entry) => entry.kind === 'reply' && /颜色更像是索引/.test(entry.text || ''))
const heard = evidence.find((entry) => entry.source === 'asr' && /颜色更像是索引/.test(entry.text || ''))
let echoMatched = false
if (said && heard) {
  const ring = createSelfEchoRing()
  ring.remember(said.text, said.t, { spoken: true })
  echoMatched = ring.matches(heard.text, heard.t, { source: 'asr' })
}

const summary = {
  playerMessages: {
    player: players.length,
    companion: companion.length,
    ignoredSnapshots: Object.fromEntries(otherSources),
  },
  scene: {
    singleCandidates,
    creditsConfirmations: creditsConfirmed.length,
    firstCreditsAt: creditsConfirmed[0] ? new Date(creditsConfirmed[0]).toISOString() : null,
    lastCreditsAt: creditsConfirmed.length > 0 ? new Date(creditsConfirmed[creditsConfirmed.length - 1]).toISOString() : null,
  },
  hostChrome: { candidates: hostLines.length, accepted: hostAccepted.length },
  selfEcho: { colorIndexPromptLeakMatched: echoMatched },
}
console.log(JSON.stringify(summary, null, 2))

const failures = []
if (players.length !== 3) failures.push(`expected 3 player messages, got ${players.length}`)
if (companion.length !== 150) failures.push(`expected 150 companion wakes, got ${companion.length}`)
for (const [kind, count] of otherSources) {
  if (kind === 'user' || kind === 'game-companion') failures.push(`unexpected source bucket ${kind} (${count})`)
}
if (creditsConfirmed.length === 0) failures.push('real end credits were not confirmed')
if (creditsConfirmed.some((t) => t < Date.parse('2026-12-05T15:33:00Z'))) failures.push('credits confirmed before the staff list')
if (hostLines.length > 0 && hostAccepted.length !== 0) failures.push('host chrome still eligible: ' + hostAccepted.slice(0, 3).join(' / '))
if (heard && !echoMatched) failures.push('self-echo replay did not match the color-index readback')
if (failures.length > 0) {
  console.error('REPLAY FAILED: ' + failures.join('; '))
  process.exit(1)
}
console.log('REPLAY OK')
