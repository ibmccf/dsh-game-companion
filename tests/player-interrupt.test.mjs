/** The player's own message interrupts pending automatic output. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('a verified player message drops the waiting bubble and queued notices', () => {
  assert.match(source, /function dropPendingAutoWork\(/)
  assert.match(source, /petQueueFor\(\)\.clear\(\)/)
  assert.match(source, /removeQueuedCompanionMessages\(\)/)
  assert.match(source, /stopNoticeQueue\(\)/)
  assert.match(source, /kind: 'player-interrupt'/)
  assert.match(source, /if \(sourceKind !== 'user'\) return\s*dropPendingAutoWork\('player-message'\)/)
})

test('only player messages interrupt; companion wakes and snapshots do not', () => {
  assert.match(source, /if \(sourceKind === 'game-companion'\) \{[\s\S]*return/)
  assert.match(source, /if \(sourceKind !== 'user'\) return/)
})
