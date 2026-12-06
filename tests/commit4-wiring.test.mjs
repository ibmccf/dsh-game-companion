/** Structural wiring for Commit 4: scope, segment, cast. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('a hint cannot be raised without a verified recent player message', () => {
  assert.match(source, /if \(!watcher\.puzzle\.lastPlayerAskId \|\| askAge > HINT_AUTH_TTL_MS\)/)
  assert.match(source, /puzzleScope\.authorize\(\{/)
  assert.match(source, /playerMessageId: authorization\.playerMessageId/)
  assert.match(source, /notePlayerAsk\(normalized\.text\.slice\(0, 200\), Date\.now\(\), normalized\.id\)/)
})

test('puzzle scope opens on define and resets with the session', () => {
  assert.match(source, /puzzleScope\.open\(\{[\s\S]*puzzleId: result\.puzzle\.puzzleId/)
  assert.match(source, /puzzleScope\.snapshot\(\)/)
  assert.match(source, /puzzleScope\.reset\(\)/)
  assert.match(source, /scope: puzzleScope\.snapshot\(\)/)
})

test('failure, title and ending cards bump a segment and close the puzzle scope', () => {
  assert.match(source, /const segment = segmentTracker\.observe\(text, at\)/)
  assert.match(source, /if \(segment\.changed\) \{[\s\S]*puzzleScope\.close\(\)/)
  assert.match(source, /kind: 'segment'/)
  assert.match(source, /segmentTracker\.reset\(\)/)
})

test('cast and speaker evidence feed memory and auto-character', () => {
  assert.match(source, /cast\.observe\(\{ text, at, evId: lineEvidence \}\)/)
  assert.match(source, /cast\.observe\(\{ text, at, evId: speechEvidence \}\)/)
  assert.match(source, /const intro = speakerEvidence\(\{ text: line \}\)/)
  assert.match(source, /自称，待补/)
})
