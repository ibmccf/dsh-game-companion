#!/usr/bin/env node
/**
 * Calibrate the semantic thresholds against a recorded session.
 *
 * The plan asks for a threshold picked from data, not from taste. The archive
 * exports a debrief as CSV; this tool embeds every reply (or any one-line-per-
 * row text file), then reports how similar the lines actually are to each other
 * and what each candidate threshold would drop.
 *
 * It needs a running sidecar:
 *   python embed/service.py --port 8769
 *   node tools/semantic-calibrate.mjs --csv <dialogue.csv> --column text
 *   node tools/semantic-calibrate.mjs --text <lines.txt> --endpoint http://127.0.0.1:8769
 *
 * Nothing here decides a threshold; it prints the distribution so a person can.
 *
 * @module dsh-game-companion/tools/semantic-calibrate
 */

import { readFileSync } from 'node:fs'

function arg(name, fallback, argv = process.argv) {
  const index = argv.indexOf('--' + name)
  return index === -1 ? fallback : argv[index + 1]
}

/** Minimal RFC4180 reader: quoted fields, doubled quotes, embedded commas. */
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
  return { header, rows: rows.filter((cells) => cells.some((cell) => cell.trim() !== '')) }
}

/** Pull the chosen column out of a CSV, dropping empty cells. */
export function textsFromCsv(text, column = 'text') {
  const { header, rows } = parseCsv(text)
  const index = header.indexOf(column)
  if (index === -1) throw new Error('column not found: ' + column + ' (have: ' + header.join(',') + ')')
  return rows.map((cells) => String(cells[index] || '').trim()).filter((value) => value !== '')
}

/** Split a plain text file into non-empty lines. */
export function textsFromText(text) {
  return String(text || '').split(/\r?\n/).map((line) => line.trim()).filter((line) => line !== '')
}

const dot = (a, b) => {
  let sum = 0
  for (let index = 0; index < a.length && index < b.length; index += 1) sum += a[index] * b[index]
  return sum
}

/**
 * For each line, the highest cosine against any earlier line.
 *
 * "Earlier" matters: a duplicate is repetition of something already said, and
 * comparing forward too would report each pair twice with no extra information.
 *
 * @param {number[][]} vectors unit vectors, in order
 * @returns {{index: number, score: number, bestIndex: number}[]}
 */
export function nearestEarlier(vectors) {
  const out = []
  for (let index = 0; index < vectors.length; index += 1) {
    // Start below any real cosine so the first comparison always wins: a line
    // whose only earlier neighbour is orthogonal still has a neighbour.
    let best = -1
    let bestIndex = -1
    for (let other = 0; other < index; other += 1) {
      const score = dot(vectors[index], vectors[other])
      if (score > best) { best = score; bestIndex = other }
    }
    if (bestIndex >= 0) out.push({ index, score: best, bestIndex })
  }
  return out
}

/** Counts per 0.05 band plus what each threshold would drop. */
export function summarise(nearest, thresholds = [0.75, 0.8, 0.85, 0.9, 0.92]) {
  const bands = {}
  for (let edge = 0.5; edge < 1.0; edge += 0.05) bands[edge.toFixed(2)] = 0
  for (const entry of nearest) {
    const edge = Math.floor(entry.score * 20) / 20
    const key = Math.min(0.95, Math.max(0.5, edge)).toFixed(2)
    if (key in bands) bands[key] += 1
  }
  const drops = thresholds.map((threshold) => ({
    threshold,
    dropped: nearest.filter((entry) => entry.score >= threshold).length,
  }))
  return { bands, drops, top: [...nearest].sort((a, b) => b.score - a.score).slice(0, 5) }
}

async function embedAll(endpoint, texts, batchSize = 64) {
  const vectors = []
  for (let index = 0; index < texts.length; index += batchSize) {
    const response = await fetch(endpoint + '/embed', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ texts: texts.slice(index, index + batchSize) }),
    })
    if (!response.ok) throw new Error('embed failed: HTTP ' + response.status)
    const body = await response.json()
    if (!Array.isArray(body.vectors)) throw new Error('embed returned no vectors')
    vectors.push(...body.vectors)
  }
  return vectors
}

export async function main(argv = process.argv) {
  const endpoint = String(arg('endpoint', 'http://127.0.0.1:8769', argv)).replace(/\/+$/, '')
  const csvPath = arg('csv', '', argv)
  const textPath = arg('text', '', argv)
  const column = arg('column', 'text', argv)
  if (csvPath === '' && textPath === '') {
    console.error('usage: node tools/semantic-calibrate.mjs --csv <dialogue.csv> [--column text]')
    console.error('   or: node tools/semantic-calibrate.mjs --text <lines.txt> [--endpoint url]')
    return 2
  }
  const texts = csvPath !== ''
    ? textsFromCsv(readFileSync(csvPath, 'utf8'), column)
    : textsFromText(readFileSync(textPath, 'utf8'))
  if (texts.length < 2) {
    console.error('need at least two non-empty lines, got ' + texts.length)
    return 2
  }
  let health
  try {
    health = await (await fetch(endpoint + '/health')).json()
  } catch (error) {
    console.error('sidecar not reachable at ' + endpoint + ': ' + (error && error.message))
    return 2
  }
  if (!health || health.model === null) {
    console.error('sidecar has no model loaded; run tools/get-embed-model.ps1 first')
    return 2
  }
  const vectors = await embedAll(endpoint, texts)
  const nearest = nearestEarlier(vectors)
  const report = summarise(nearest)
  console.log('model: ' + health.model + ' dim=' + health.dim + ' lines=' + texts.length)
  console.log('band   count')
  for (const [band, count] of Object.entries(report.bands)) {
    if (count > 0) console.log('  ' + band + '  ' + count)
  }
  console.log('threshold  would-drop')
  for (const row of report.drops) console.log('  ' + row.threshold.toFixed(2) + '       ' + row.dropped)
  console.log('closest pairs:')
  for (const entry of report.top) {
    console.log('  ' + entry.score.toFixed(4) + '  #' + entry.bestIndex + ' / #' + entry.index)
    console.log('    A: ' + texts[entry.bestIndex].slice(0, 60))
    console.log('    B: ' + texts[entry.index].slice(0, 60))
  }
  return 0
}

const invokedDirectly = process.argv[1] !== undefined && /semantic-calibrate\.mjs$/.test(process.argv[1])
if (invokedDirectly) process.exit(await main())
