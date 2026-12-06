#!/usr/bin/env node
/**
 * Offline replay for Commit 4: speaker evidence, cast, segment boundaries and
 * puzzle-scope authorization against the 2026-12-05 review data.
 *
 * Usage: node tools/replay-third-batch.mjs
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { createCast, speakerEvidence } from '../lib/speaker.js'
import { createSegmentTracker } from '../lib/segment.js'
import { createPuzzleScope } from '../lib/puzzle-scope.js'
import { userMessageOf, messageSourceKind } from '../lib/session-event.js'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const archive = join(root, '..', '复盘与计划', '复盘_我的愿望_2026-12-05')
const evidenceFile = join(root, 'logs', 'evidence-2026-12-05.jsonl')
const sessionFile = join(root, '..', '.scratch', 'my-desire-audit', 'session-complete.jsonl')

if (!existsSync(archive) || !existsSync(evidenceFile)) {
  console.log('SKIP: 2026-12-05 review data is not present next to this checkout')
  process.exit(0)
}

const readJsonl = (path) => readFileSync(path, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
const evidence = readJsonl(evidenceFile)
const ocr = evidence.filter((entry) => entry.source === 'ocr' && typeof entry.text === 'string').sort((a, b) => a.t - b.t)

// ---- speaker + cast -------------------------------------------------------------
const cast = createCast()
const selfNames = []
for (const entry of ocr) {
  const found = speakerEvidence({ text: entry.text })
  if (found.level === 'self') {
    selfNames.push(...found.names)
    cast.observe({ text: entry.text, at: entry.t, evId: entry.evId })
  }
}
const portraitOnly = speakerEvidence({ text: '她笑着说死而无憾。', portrait: true })

// ---- segments -------------------------------------------------------------------
const tracker = createSegmentTracker()
const boundaries = []
for (const entry of ocr) {
  const result = tracker.observe(entry.text, entry.t)
  if (result.changed) boundaries.push({ kind: result.boundary, at: entry.t, text: entry.text })
}

// ---- puzzle scope ---------------------------------------------------------------
let playerMessageId = 'fixture-message'
if (existsSync(sessionFile)) {
  const records = readJsonl(sessionFile)
  const firstPlayer = records.find((record) => {
    if (record.type !== 'user/message') return false
    const message = userMessageOf(record)
    return message !== null && messageSourceKind(message) === 'user'
  })
  if (firstPlayer) playerMessageId = userMessageOf(firstPlayer).id
}
const scope = createPuzzleScope({ ttlMs: 120_000 })
scope.open({ puzzleId: 'p-lock', room: '愿望屋', segmentSeq: 1, at: 1_000 })
scope.noteAsk({ messageId: playerMessageId, text: '给点提示', at: 2_000 })
const deniedBeforeAsk = createPuzzleScope()
deniedBeforeAsk.open({ puzzleId: 'p-lock', room: '愿望屋', segmentSeq: 1, at: 1_000 })
const denied = deniedBeforeAsk.authorize({ puzzleId: 'p-lock', level: 4, segmentSeq: 1, room: '愿望屋', at: 2_000 })
const allowed = scope.authorize({ puzzleId: 'p-lock', level: 4, segmentSeq: 1, room: '愿望屋', at: 3_000 })
const authorizedLevel = scope.hintLevel({ puzzleId: 'p-lock', segmentSeq: 1, room: '愿望屋', at: 3_100 })
const changed = scope.hintLevel({ puzzleId: 'p-lock', segmentSeq: 2, room: '愿望屋', at: 3_200 })

const summary = {
  speaker: {
    selfIntroductions: [...new Set(selfNames)],
    castSize: cast.size(),
    portraitOnly,
  },
  segments: boundaries.map((entry) => ({ kind: entry.kind, at: new Date(entry.at).toISOString(), text: entry.text })),
  puzzleScope: {
    playerMessageId,
    deniedBeforeAsk: denied.reason,
    authorized: allowed.ok,
    levelAfterAuthorization: authorizedLevel.level,
    levelAfterSegmentChange: changed.level,
  },
}
console.log(JSON.stringify(summary, null, 2))

const failures = []
if (!selfNames.includes('墨庚') || !selfNames.includes('阿般')) failures.push('self-introductions were not extracted')
if (cast.size() < 2) failures.push('cast did not merge the self-introduced names')
if (portraitOnly.level !== 'portrait' || portraitOnly.names.length !== 0) failures.push('a portrait attributed a speaker')
if (!boundaries.some((entry) => entry.kind === 'ending')) failures.push('ending boundary was not detected')
if (boundaries.some((entry) => entry.kind === 'failure')) failures.push('a false failure boundary was detected')
if (!allowed.ok || authorizedLevel.level !== 4) failures.push('authorized hint level was not applied')
if (changed.level !== 2) failures.push('segment change did not drop the hint level')
if (denied.ok) failures.push('a hint was authorized without a player ask')
if (failures.length > 0) {
  console.error('REPLAY FAILED: ' + failures.join('; '))
  process.exit(1)
}
console.log('REPLAY OK')
