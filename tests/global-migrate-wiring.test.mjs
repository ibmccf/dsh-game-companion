/** Structural wiring for M3: card-only mirroring, compact-by-card, migration. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')
const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')
const tool = readFileSync(join(here, '..', 'tools', 'migrate-global-cards.mjs'), 'utf8')

test('card mode is the default and a recap is rebuilt into one card', () => {
  assert.match(source, /globalMemoryMirrorMode: z\.string\(\)\.default\('card'\)/)
  assert.match(source, /readOption\(config, 'globalMemoryMirrorMode', 'card'\)/)
  assert.match(source, /if \(kind !== 'summary'\) return/)
  assert.match(source, /const card = buildGameCard\(\{[\s\S]{0,160}source: 'manual'/)
  assert.match(source, /characters: Array\.isArray\(card\.meta\.cast\) \? card\.meta\.cast : \[\]/)
  assert.match(source, /key: globalCardKey\(space\)/)
  // Turning auto-write off still wins over the mode.
  assert.match(source, /if \(!globalMemoryEnabled\(\) \|\| !globalMemoryAutoWrite\(\)\) return/)
})

test('compaction uses the card shape, so a game costs one record', () => {
  assert.match(source, /cardFirst: globalMemoryMirrorMode\(\) === 'card'/)
  assert.match(client, /一局一张卡/)
})

test('the migration tool exists and runs the shared module', () => {
  assert.match(tool, /migrateGlobalStore/)
  assert.match(tool, /planCardSynthesis/)
  assert.match(tool, /--dry-run/)
})
