/** Structural wiring for Commit 3: envelopes, receipts, scene evidence, delivery. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('player asks accept flat envelopes and ignore snapshots', () => {
  assert.match(source, /const normalized = userMessageOf\(event\)/)
  assert.match(source, /const sourceKind = messageSourceKind\(normalized\)/)
  assert.match(source, /if \(sourceKind === 'game-companion'\)/)
  // A3: the ask is recorded in both modes now, so the old "only inside the
  // puzzle overlay" ordering is gone; what matters is that it happens after the
  // source filter and before the puzzle gate could drop it.
  assert.match(source, /if \(sourceKind !== 'user'\) return[\s\S]*notePlayerAsk\(normalized\.text\.slice\(0, 200\), Date\.now\(\), normalized\.id\)/)
  assert.doesNotMatch(source, /watcher\.puzzle\.lastPlayerAskAt = Date\.now\(\)\s*\n\s*if \(!puzzleMode\(\)\) return/)
  assert.match(source, /notePlayerAsk\(normalized\.text\.slice\(0, 200\), Date\.now\(\), normalized\.id\)/)
})

test('assistant replies read both envelopes and claim one staged notice', () => {
  assert.match(source, /const message = sessionMessageOf\(event\)/)
  assert.match(source, /if \(!message \|\| message\.role !== 'assistant'\) return/)
  assert.match(source, /const staged = pendingDeliveries\.take\(id\)/)
  assert.match(source, /activeDelivery = staged && captureValid\(staged\.token\) \? staged : null/)
  assert.match(source, /kind: 'notice-outcome'[\s\S]*status: 'expired'/)
  assert.match(source, /kind: 'notice-outcome'[\s\S]*status: 'model-silent'/)
})

test('credits and menus need corroboration before they become sticky scenes', () => {
  // The source rides with the line: a transcript alone must not confirm a scene,
  // because a watermark is what a transcriber invents out of music.
  assert.match(source, /const evidence = sceneEvidence\.observe\(text, at, \{ source: options\.source \}\)/)
  assert.match(source, /if \(!evidence\.confirmed\) return/)
  assert.match(source, /kind: 'scene-evidence'/)
  assert.match(source, /setScene\(scene\.kind, at \+ 30_000, reason\)/)
})

test('a queued pet line is validated against source, segment and expiry', () => {
  assert.match(source, /if \(!watcher\.running \|\| !captureValid\(entry\.sourceRevision\)\)/)
  assert.match(source, /if \(entry\.segmentSeq !== watcher\.segmentSeq\)/)
  assert.match(source, /if \(entry\.expiresAt > 0 && now >= entry\.expiresAt\)[\s\S]*log\('expired', \{ ageMs: now - entry\.sourceAt \}\)/)
})
