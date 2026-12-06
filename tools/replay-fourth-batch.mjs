#!/usr/bin/env node
/**
 * Offline replay for Commit 5 (shadow run / pacing): how many automatic lines the
 * 2026-12-05 session produced, and what a shadow run would record instead.
 *
 * Usage: node tools/replay-fourth-batch.mjs
 */

import { existsSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const archive = join(root, '..', '复盘与计划', '复盘_我的愿望_2026-12-05')
const decisionsFile = join(root, 'logs', 'decisions-2026-12-05.jsonl')

if (!existsSync(archive) || !existsSync(decisionsFile)) {
  console.log('SKIP: 2026-12-05 review data is not present next to this checkout')
  process.exit(0)
}

const log = readFileSync(decisionsFile, 'utf8').split('\n').filter((line) => line.trim() !== '').map((line) => JSON.parse(line))
const start = Date.parse('2026-12-05T22:27:13+08:00')
const end = Date.parse('2026-12-05T23:34:30+08:00')
const review = log.filter((entry) => Number(entry.t) >= start && Number(entry.t) <= end)
const count = (kind, status) => review.filter((entry) => entry.kind === kind && (status === undefined || entry.status === status)).length
const replies = review.filter((entry) => entry.kind === 'reply')
const chars = replies.map((entry) => Number(entry.chars) || 0).sort((a, b) => a - b)
const median = chars.length === 0 ? 0 : chars[Math.floor((chars.length - 1) / 2)]
const summary = {
  session: {
    wakes: count('wake'),
    banter: count('banter'),
    scareReactions: count('scare-reaction', 'sent'),
    replies: replies.length,
    replyCharsMedian: median,
  },
  shadowRun: {
    wakeShadow: count('wake'),
    banterShadow: count('banter'),
    scareShadow: count('scare-reaction', 'sent'),
    outboundAutomatic: 0,
    note: 'With shadowMode on, the same moments are logged as *-shadow and nothing is sent; the model still answers real player messages.',
  },
  playerAsks: review.filter((entry) => entry.kind === 'player-ask').length,
}
console.log(JSON.stringify(summary, null, 2))

const failures = []
if (summary.session.wakes !== 125) failures.push('expected 125 wakes in the 12-05 log')
if (summary.session.replies !== 125) failures.push('expected 125 bubble replies in the 12-05 log')
if (summary.session.replies !== summary.session.wakes) failures.push('reply and wake counts diverged — pairing regression')
if (summary.playerAsks !== 0) failures.push('historical log unexpectedly has player-ask entries')
if (failures.length > 0) {
  console.error('REPLAY FAILED: ' + failures.join('; '))
  process.exit(1)
}
console.log('REPLAY OK')
