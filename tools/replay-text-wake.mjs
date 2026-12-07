#!/usr/bin/env node
/**
 * Offline replay of the text/line wake channel against a recorded session.
 *
 * Why a replay: the bug this channel fixes is "the picture stood still for 89
 * seconds while the game told its most important lines". The only honest way to
 * verify a fix is to feed the *recorded* lines of that session through the same
 * pure scorer and see when the companion would have spoken.
 *
 * Usage:
 *   node tools/replay-text-wake.mjs \
 *     --evidence /path/evidence-2026-12-07.jsonl \
 *     --speech   /path/speech-2026-12-07.jsonl \
 *     [--from <epochMs>] [--to <epochMs>] [--json]
 *
 * The two windows below are the ones the review asks about:
 *   --from 1796632200000 --to 1796633220000   16:30:00–16:47:00
 *   a sub-window 16:45:00–16:47:00: --from 1796633100000 --to 1796633220000
 */

import { readFileSync } from 'node:fs'

import {
  composeTextWake,
  scoreTextWake,
  textWakeDedupeKey,
  TEXT_WAKE_DEFAULTS,
} from '../lib/text-wake.js'

const CHROME_RE = /bilibili|pilokio|哔哩|验证你的身份|个人空间|https?:\/\/|BV[0-9A-Za-z]{8,}/i

function parseArgs(argv) {
  const args = { from: 0, to: Number.MAX_SAFE_INTEGER, json: false }
  for (let index = 0; index < argv.length; index += 1) {
    const key = argv[index]
    const value = argv[index + 1]
    if (key === '--evidence') { args.evidence = value; index += 1 } else if (key === '--speech') { args.speech = value; index += 1 } else if (key === '--from') { args.from = Number(value); index += 1 } else if (key === '--to') { args.to = Number(value); index += 1 } else if (key === '--json') { args.json = true }
  }
  if (args.evidence === undefined) throw new Error('--evidence <evidence.jsonl> is required')
  return args
}

function readJsonl(path) {
  const out = []
  for (const line of readFileSync(path, 'utf8').split('\n')) {
    const text = line.trim()
    if (text === '') continue
    try {
      out.push(JSON.parse(text))
    } catch {
      /* a half-written tail line is not a candidate */
    }
  }
  return out
}

function clock(at) {
  const date = new Date(Number(at) + 8 * 3600 * 1000)
  const pad = (value) => String(value).padStart(2, '0')
  return pad(date.getUTCHours()) + ':' + pad(date.getUTCMinutes()) + ':' + pad(date.getUTCSeconds())
}

function collectCandidates(args) {
  const candidates = []
  const seenAt = new Map()
  const push = (candidate) => {
    const key = candidate.source + ':' + textWakeDedupeKey(candidate.text)
    const last = seenAt.get(key)
    if (last !== undefined && candidate.at - last < 2000) return
    seenAt.set(key, candidate.at)
    candidates.push(candidate)
  }
  for (const entry of readJsonl(args.evidence)) {
    if (entry.t === undefined || entry.t < args.from || entry.t > args.to) continue
    if (entry.source !== 'ocr') continue
    const source = entry.kind === 'clue' ? 'clue' : 'ocr'
    push({ at: Number(entry.t), text: String(entry.text || ''), source, confidence: entry.score, evId: entry.evId })
  }
  if (args.speech !== undefined) {
    for (const entry of readJsonl(args.speech)) {
      if (entry.t === undefined || entry.t < args.from || entry.t > args.to) continue
      push({
        at: Number(entry.t),
        text: String(entry.text || ''),
        source: 'asr',
        confidence: entry.confidence,
        emotion: entry.emotion,
        lowConfidence: entry.lowConfidence === true,
      })
    }
  }
  candidates.sort((left, right) => left.at - right.at)
  return candidates
}

/**
 * One replay run: the same gates `evaluateTextWakes()` applies, minus the ones
 * that need a live picture (static gap, shared notify gap) — those only make a
 * live run quieter, so a replay never over-reports.
 */
function replay(candidates, options) {
  const state = { recent: [], lastSentAt: 0, windowStart: 0, count: 0 }
  const triggers = []
  let batch = []
  let batchAt = 0

  const evaluate = (now) => {
    if (batch.length === 0) return
    const fresh = batch.filter((item) => {
      const key = textWakeDedupeKey(item.text)
      return !state.recent.some((entry) => entry.key === key && now - entry.at < options.dedupeMs)
    })
    batch = []
    if (fresh.length === 0) return
    for (const item of fresh) state.recent.push({ at: now, key: textWakeDedupeKey(item.text), score: item.score })
    state.recent = state.recent.filter((entry) => now - entry.at < options.dedupeMs)
    const cluster = state.recent.filter((entry) => now - entry.at <= options.clusterMs && entry.score >= 18).length
    const clusterBonus = cluster >= 3 ? 20 : 0
    const score = Math.min(100, Math.max(...fresh.map((item) => item.score)) + clusterBonus)
    const boundary = fresh.some((item) => item.boundary)
    if (!boundary && score < options.minScore) return
    if (state.lastSentAt > 0 && now - state.lastSentAt < options.gapMs) return
    if (now - state.windowStart > 600000) {
      state.windowStart = now
      state.count = 0
    }
    if (options.maxPer10Min > 0 && state.count >= options.maxPer10Min) return
    const lines = fresh.map((item) => ({ text: item.text, at: item.at }))
    const composed = composeTextWake({ lines, clock })
    state.lastSentAt = now
    state.count += 1
    triggers.push({ at: now, score, boundary, lines: lines.length, text: lines.map((line) => line.text).join(' | '), prompt: composed.text })
  }

  for (const candidate of candidates) {
    const scored = scoreTextWake({
      text: candidate.text,
      source: candidate.source,
      confidence: candidate.confidence,
      emotion: candidate.emotion,
      lowConfidence: candidate.lowConfidence,
    })
    if (scored.skip !== '' || scored.score <= 0) continue
    if (batch.length > 0 && candidate.at - batchAt > options.batchMs) evaluate(candidate.at)
    batch.push({ ...candidate, score: scored.score, boundary: scored.boundary })
    batchAt = candidate.at
  }
  evaluate(batchAt > 0 ? batchAt : Date.now())
  return triggers
}

const args = parseArgs(process.argv.slice(2))
const options = {
  batchMs: 700,
  minScore: TEXT_WAKE_DEFAULTS.minScore,
  gapMs: TEXT_WAKE_DEFAULTS.gapSec * 1000,
  maxPer10Min: TEXT_WAKE_DEFAULTS.maxPer10Min,
  dedupeMs: TEXT_WAKE_DEFAULTS.dedupeSec * 1000,
  clusterMs: TEXT_WAKE_DEFAULTS.clusterSec * 1000,
}
const candidates = collectCandidates(args)
const triggers = replay(candidates, options)
if (args.json === true) {
  process.stdout.write(JSON.stringify({ candidates: candidates.length, triggers }, null, 2) + '\n')
} else {
  console.log('replay window: ' + clock(args.from) + '–' + clock(args.to)
    + ' · candidates ' + candidates.length + ' · text wakes ' + triggers.length
    + ' (minScore ' + options.minScore + ', gap ' + options.gapMs / 1000 + 's)')
  for (const trigger of triggers) {
    console.log('  ' + clock(trigger.at) + '  score ' + String(trigger.score).padStart(3) + (trigger.boundary ? ' [边界]' : '') + '  ' + trigger.text.slice(0, 90))
  }
  const chrome = triggers.filter((trigger) => CHROME_RE.test(trigger.text))
  console.log('chrome triggers: ' + chrome.length)
}
