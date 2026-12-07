#!/usr/bin/env node
/**
 * Threshold report for semantic de-duplication.
 *
 * C4 of the semantic plan: the threshold is picked from shadow data, not guessed.
 * This reads a decisions log (logs/decisions-YYYY-MM-DD.jsonl) and answers two
 * questions per candidate threshold:
 *
 *   - how many automatic lines would have been dropped;
 *   - how many of those sit just above the bound (the risky near-misses).
 *
 * Shadow mode has to have run first, otherwise there is nothing to report — the
 * tool says so instead of inventing numbers.
 *
 * Usage:
 *   node tools/semantic-threshold-report.mjs                       # newest logs/decisions-*.jsonl
 *   node tools/semantic-threshold-report.mjs --log logs/decisions-2026-12-07.jsonl
 *   node tools/semantic-threshold-report.mjs --log <file> --thresholds 0.86,0.90,0.92,0.95
 *
 * @module dsh-game-companion/tools/semantic-threshold-report
 */

import { readdirSync, readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const DECISION_LOG_RE = /^decisions-\d{4}-\d{2}-\d{2}\.jsonl$/

/** The newest decisions log in `dir`, or '' when there is none yet. */
export function latestDecisionLog(dir) {
  try {
    const files = readdirSync(dir).filter((name) => DECISION_LOG_RE.test(name)).sort()
    return files.length === 0 ? '' : join(dir, files[files.length - 1])
  } catch {
    return ''
  }
}

function arg(name, fallback, argv = process.argv) {
  const index = argv.indexOf('--' + name)
  return index === -1 ? fallback : argv[index + 1]
}

/** Read every semantic dedup score from the log; other kinds are ignored. */
export function collectScores(lines) {
  const scores = []
  let shadow = 0
  let live = 0
  for (const line of lines) {
    const text = String(line === undefined || line === null ? '' : line).trim()
    if (text === '' || !text.includes('"semantic"')) continue
    let entry
    try { entry = JSON.parse(text) } catch { continue }
    if (!entry || entry.kind !== 'semantic' || entry.action !== 'dedup') continue
    const score = Number(entry.score)
    if (Number.isFinite(score)) scores.push(score)
    if (entry.shadow === true) shadow += 1
    else live += 1
  }
  return { scores, shadow, live }
}

/** How many candidates each threshold would drop, plus the near-miss band. */
export function summarizeThresholds(scores, thresholds, band = 0.03) {
  const list = Array.isArray(scores) ? scores : []
  const width = Math.max(0, Number(band) || 0)
  return (Array.isArray(thresholds) ? thresholds : []).map((threshold) => {
    const dropped = list.filter((score) => score >= threshold).length
    const near = list.filter((score) => score >= threshold && score < threshold + width).length
    return { threshold, dropped, near, share: list.length === 0 ? 0 : dropped / list.length }
  })
}

function percentile(sorted, share) {
  if (sorted.length === 0) return 0
  return sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
}

/** Run the report; returns a process exit code. */
export function main(argv = process.argv) {
  const logPath = arg('log', '', argv)
  const thresholds = String(arg('thresholds', '0.86,0.90,0.92,0.95', argv))
    .split(',')
    .map((value) => Number(value.trim()))
    .filter((value) => Number.isFinite(value) && value > 0 && value < 1)
    .sort((a, b) => a - b)
  if (logPath === '') {
    console.error('usage: node tools/semantic-threshold-report.mjs --log <decisions.jsonl>')
    return 2
  }
  let lines
  try {
    lines = readFileSync(logPath, 'utf8').split(/\r?\n/)
  } catch (error) {
    console.error('cannot read ' + logPath + ': ' + (error && error.message))
    return 2
  }
  const { scores, shadow, live } = collectScores(lines)
  if (scores.length === 0) {
    console.log('no semantic dedup scores in ' + logPath)
    console.log('run one session with semanticEnabled=true and semanticShadow=true first')
    return 0
  }
  const sorted = [...scores].sort((a, b) => a - b)
  console.log('semantic dedup scores: ' + scores.length + ' (shadow ' + shadow + ', live ' + live + ')')
  console.log('  min ' + sorted[0].toFixed(3) + ' | p50 ' + percentile(sorted, 0.5).toFixed(3) +
              ' | p90 ' + percentile(sorted, 0.9).toFixed(3) + ' | max ' + sorted[sorted.length - 1].toFixed(3))
  console.log('threshold  would-drop  near-miss(<+0.03)  share')
  for (const row of summarizeThresholds(scores, thresholds)) {
    console.log('  ' + row.threshold.toFixed(2) + '        ' + String(row.dropped).padStart(3) +
                '          ' + String(row.near).padStart(3) + '            ' + (row.share * 100).toFixed(1) + '%')
  }
  console.log('')
  console.log('Pick the lowest threshold whose near-miss band is small; verify the dropped')
  console.log('lines by hand before setting semanticShadow=false.')
  return 0
}

const invokedDirectly = process.argv[1] !== undefined && /semantic-threshold-report\.mjs$/.test(process.argv[1])
if (invokedDirectly) process.exit(main())
