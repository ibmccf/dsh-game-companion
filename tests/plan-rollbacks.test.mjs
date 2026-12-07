/**
 * The plan's rollback switches stay off/shut by default.
 *
 * Each stage ships behind a switch; if one of these defaults ever flipped, the
 * "turn it off and you are back to the old version" promise in the plan would
 * be false without any test noticing.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const host = readFileSync(join(here, '..', 'index.js'), 'utf8')
const petConfig = readFileSync(join(here, '..', 'pet-app', 'src', 'Config.cs'), 'utf8')

test('semantic memory is off, and shadow-only when it is on', () => {
  assert.match(host, /semanticEnabled: z\.boolean\(\)\.default\(false\)/)
  assert.match(host, /semanticShadow: z\.boolean\(\)\.default\(true\)/)
})

test('audio falls back to the legacy single source when no channels are set', () => {
  assert.match(host, /audioChannels: z\.string\(\)\.default\(''\)/)
  // The multi-channel start is gated on an empty legacy source.
  assert.match(host, /audioSource\(\) === '' && audioActive\.length > 1/)
})

test('the desktop pet draws the builtin picture unless a pack is chosen', () => {
  assert.match(petConfig, /public string ImagePath = "";/)
  assert.match(petConfig, /public string PetPackPath = "";/)
})

test('every stage has a documented rollback line in the delivery note', () => {
  const doc = readFileSync(join(here, '..', 'docs', 'PLAN-2026-12-07-DELIVERY.md'), 'utf8')
  for (const key of ['semanticEnabled=false', "audioChannels=''", 'petPackPath']) {
    assert.ok(doc.includes(key), 'delivery note is missing ' + key)
  }
})

test('the A3 interruption has its own switch', () => {
  assert.match(host, /petInterruptOnAsk: z\.boolean\(\)\.default\(true\)/)
  assert.match(host, /readOption\(config, 'petInterruptOnAsk', true\) === true \? interruptPetPlayback\('player-ask'\)/)
})
