/** Structural wiring for the optional scare reaction switch. */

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

test('scare triggers schedule one detached reaction and log every outcome', () => {
  assert.match(source, /noteScare\(watcher\.puzzle, at, \{ sec: puzzleScareMuteSec\(\), reason \}\)[\s\S]*scheduleScareReaction\(at, reason\)/)
  assert.match(source, /detach\(deliverScareReaction\(at, reason, seq, generation\), 'scare-reaction'\)/)
  assert.match(source, /kind: 'scare-reaction'/)
  assert.match(source, /status: 'sent'/)
  assert.match(source, /status: 'suppressed'/)
  assert.match(source, /if \(isScareMutedNow\(\)\) \{\s*noteSuppress\(winner\.kind, 'scare'\)/)
  assert.match(source, /function notifyPuzzleSolvable[\s\S]*isScareMutedNow\(now\)/)
})
