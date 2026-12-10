/**
 * Rollback switches stay off/shut by default.
 *
 * Each stage ships behind a switch; if one of these defaults ever flipped, the
 * "turn it off and you are back to the old version" promise would be false
 * without any test noticing.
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

test('only an untouched modern configuration consults the legacy selector', () => {
  assert.match(host, /audioChannels: z\.string\(\)\.default\(''\)/)
  assert.match(host, /if \(raw === ''\) return normalizeChannels\(audioSource\(\)\)/)
  assert.match(host, /if \(Array\.isArray\(parsed\)\) return normalizeChannels\(parsed\)/)
})

test('the desktop pet draws the builtin picture unless a pack is chosen', () => {
  assert.match(petConfig, /public string ImagePath = "";/)
  assert.match(petConfig, /public string PetPackPath = "";/)
})

test('the A3 interruption has its own switch', () => {
  assert.match(host, /petInterruptOnAsk: z\.boolean\(\)\.default\(true\)/)
  assert.match(host, /readOption\(config, 'petInterruptOnAsk', true\) === true \? interruptPetPlayback\('player-ask'\)/)
})
