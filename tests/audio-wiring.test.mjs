/** The audio batch stays wired into the Host and the channel module. */
import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const host = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('a channel label from the sidecar reaches the speech line', () => {
  assert.match(host, /\.\.\.\(typeof item\.channel === 'string' && item\.channel !== '' \? \{ channel: item\.channel \} : \{\}\)/)
})

test('cross-channel de-duplication is told about the clock skew', () => {
  assert.match(host, /clockSkewMs: 150/)
})

test('a player question cancels what was queued', () => {
  assert.match(host, /reason: 'player-ask'/)
  const ask = host.indexOf('function notePlayerAsk')
  const bump = host.indexOf('watcher.segmentSeq += 1', ask)
  assert.ok(ask > 0 && bump > ask, 'the seat change must sit inside notePlayerAsk')
})

test('a player question also cancels the standalone pet generation', () => {
  assert.match(host, /function interruptPetPlayback\(reason\)/)
  assert.match(host, /cancelled: true/)
  assert.match(host, /if \(!interruptPetPlayback\('player-ask'\)/)
})

test('two configured channels switch the Host to the channel API', () => {
  assert.match(host, /const audioPlan = audioChannels\(\)/)
  assert.match(host, /audioSource\(\) === '' && audioActive\.length > 1/)
  assert.match(host, /\/channels\/start/)
  assert.match(host, /kind: 'audio-channels'/)
})

test('a cancel skips a generation so the next message is accepted', () => {
  // Measured on a live app: cancel at 2 makes generation 2 unusable (409
  // stale-generation), because the rule is "greater than cancelledUpTo".
  assert.match(host, /const cancelledGeneration = \(Number\(standaloneStream\.generation\) \|\| 0\) \+ 1/)
  assert.match(host, /standaloneStream\.generation = cancelledGeneration \+ 1/)
  assert.match(host, /generation: cancelledGeneration,/)
})
