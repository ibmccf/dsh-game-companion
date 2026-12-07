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
 *   node tools/semantic-threshold-report.mjs --log logs/decisions-2026-12-07.jsonl
 *   node tools/semantic-threshold-report.mjs --log <file> --thresholds 0.86,0.90,0.92,0.95
 *
 * @module dsh-game-companion/tools/semantic-threshold-report
 */

import { readFileSync } from 'node:fs'

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  return index === -1 ? fallback : process.argv[index + 1]
}

const logPath = arg('log', '')
const thresholds = String(arg('thresholds', '0.86,0.90,0.92,0.95'))
  .split(',')
  .map((value) => Number(value.trim()))
  .filter((value) => Number.isFinite(value) && value > 0 && value < 1)
  .sort((a, b) => a - b)

if (logPath === '') {
  console.error('usage: node tools/semantic-threshold-report.mjs --log <decisions.jsonl>')
  process.exit(2)
}

/** Read every semantic dedup score from the log; other kinds are ignored. */
export function collectScores(lines) {
  const scores = []
  let shadow = 0
  let live = 0
  for (const line of lines) {
    const text = String(line || '').trim()
    if (text === '' || !text.includes('"semantic"')) continue
    let entry
    try { entry = JSON.parse(text) } catch { continue }
    if (entry.kind !== 'semantic' || entry.action !== 'dedup') continue
    const score = Number(entry.score)
    if (Number.isFinite(score)) scores.push(score)
    if (entry.shadow === true) shadow += 1
    else live += 1
  }
  return { scores, shadow, live }
}

/** How many candidates each threshold would drop, plus the near-miss band. */
export function summarizeThresholds(scores, thresholds, band = 0.03) {
  return thresholds.map((threshold) => {
    const dropped = scores.filter((score) => score >= threshold).length
    const near = scores.filter((score) => score >= threshold && score < threshold + band).length
    return { threshold, dropped, near, share: scores.length === 0 ? 0 : dropped / scores.length }
  })
}

if (process.argv[1] && process.argv[1].endsWith('semantic-threshold-report.mjs')) {
  const lines = readFileSync(logPath, 'utf8').split(/\r?\n/)
  const { scores, shadow, live } = collectScores(lines)
  if (scores.length === 0) {
    console.log('no semantic dedup scores in ' + logPath)
    console.log('run one session with semanticEnabled=true and semanticShadow=true first')
    process.exit(0)
  }
  console.log('semantic dedup scores: ' + scores.length + ' (shadow ' + shadow + ', live ' + live + ')')
  const sorted = [...scores].sort((a, b) => a - b)
  const pick = (share) => sorted[Math.min(sorted.length - 1, Math.floor(share * sorted.length))]
  console.log('  min ' + sorted[0].toFixed(3) + ' | p50 ' + pick(0.5).toFixed(3) + ' | p90 ' + pick(0.9).toFixed(3) + ' | max ' + sorted[sorted.length - 1].toFixed(3))
  console.log('threshold  would-drop  near-miss(<+0.03)  share')
  for (const row of summarizeThresholds(scores, thresholds)) {
    console.log('  ' + row.threshold.toFixed(2) + '        ' + String(row.dropped).padStart(3) + '          ' + String(row.near).padStart(3) + '            ' + (row.share * 100).toFixed(1) + '%')
  }
  console.log('')
  console.log('Pick the lowest threshold whose near-miss band is small; verify the dropped')
  console.log('lines by hand before setting semanticShadow=false.')
}
