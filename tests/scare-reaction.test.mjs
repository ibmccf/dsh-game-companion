/** Structural wiring for the scare candidate gate. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const source = readFileSync(join(root, 'index.js'), 'utf8')
const client = readFileSync(join(root, 'client', 'client.js'), 'utf8')
const patch = readFileSync(join(root, 'cordis.patch.yml'), 'utf8')

test('scare reactions are opt-in in schema, tool config and patch defaults', () => {
  assert.match(source, /puzzleScareReaction: z\.boolean\(\)\.default\(false\)\.volatile\(\)/)
  assert.match(source, /puzzleScareReaction: \{ type: 'boolean'/)
  assert.match(source, /const puzzleScareReaction = \(\) => readOption\(config, 'puzzleScareReaction', false\) === true/)
  assert.match(patch, /puzzleScareReaction: false/)
})

test('the settings page exposes the scare reaction toggle', () => {
  assert.match(client, /label: '惊吓时短句 \+ 动作'/)
  assert.match(client, /checked: draft\.values\.puzzleScareReaction === true/)
  assert.match(client, /update\('puzzleScareReaction', on\)/)
})

test('a visual flash only becomes a candidate, never a scare by itself', () => {
  assert.match(source, /function noteScareSignal\(/)
  assert.match(source, /const decision = scareGate\.observe\(/)
  // A non-confirmed decision leaves the scare path here. Since 2026-12-08 a
  // visual-only flash may still open its own low-key wake channel, which is
  // asserted separately (it must not mute).
  assert.match(source, /if \(decision\.status !== 'confirmed'\) \{[\s\S]*return decision\s*\}/)
  assert.match(source, /noteScareSignal\(now, 'flash'\)/)
  assert.match(source, /noteScareSignal\(at, 'speech', \{ speechIsScare: true \}\)/)
  assert.match(source, /noteScareSignal\(Number\(event\.t\) \|\| Date\.now\(\), 'sound', \{ soundIsScare: true \}\)/)
  // No old direct path may remain.
  assert.equal(source.includes('noteScareNow'), false)
})

test('only a confirmed candidate writes the mute window and schedules a line', () => {
  assert.match(source, /if \(decision\.status !== 'confirmed'\) \{[\s\S]*return decision\s*\}[\s\S]*noteScare\(watcher\.puzzle, at, \{ sec: puzzleScareMuteSec\(\), reason: decision\.reason \}\)[\s\S]*scheduleScareReaction\(at, reason, decision\.reason, decision\.candidateId\)/)
  assert.match(source, /function scheduleScareReaction\(at, trigger, reason, candidateId = ''\)/)
  assert.match(source, /if \(!captureValid\(token\)\) return[\s\S]*detach\(deliverScareReaction\(at, trigger, seq, token, candidateId\), 'scare-reaction'\)/)
  assert.match(source, /kind: 'scare-candidate'/)
  assert.match(source, /status: 'suppressed'/)
  assert.match(source, /status: 'sent'/)
  assert.match(source, /if \(isScareMutedNow\(\)\) \{\s*noteSuppress\(winner\.kind, 'scare'\)/)
  assert.match(source, /function notifyPuzzleSolvable[\s\S]*isScareMutedNow\(now\)/)
})

test('a （吓） tag needs a fresh confirmed scare', () => {
  assert.match(source, /if \(animation === TAG_ANIMATIONS\.吓 && !scareTagAllowed\(\)\)/)
  assert.match(source, /reason: 'no-confirmed-scare'/)
})
