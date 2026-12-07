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

test('the label survives both hops: the ASR event and the recent summary', () => {
  // Two places used to drop it: handleSpeechEvent never copied event.channel,
  // and recentSummary never forwarded it. The de-dupe was a no-op because of it.
  assert.match(host, /if \(event\.channel === 'game' \|\| event\.channel === 'desktop' \|\| event\.channel === 'player'\) heard\.channel = event\.channel/)
  assert.match(host, /\.\.\.\(event\.channel \? \{ channel: event\.channel \} : \{\}\)/)
})

test('the start path probes devices and plans the routing (A2)', () => {
  assert.match(host, /async function probeAudioRouting\(plan\)/)
  assert.match(host, /const routing = await probeAudioRouting\(audioPlan\)/)
  assert.match(host, /channelStartPayload\(routedPlan\)/)
  assert.match(host, /mode: 'degraded'/)
  assert.match(host, /audioRouting: watcher\.audioRouting/)
})

test('the configuration page is told the planned routing too', () => {
  assert.match(host, /sendJson\(200, \{ \.\.\.payload, routing: \{ \.\.\.routing, line: describeRouting\(routing\) \} \}\)/)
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
  assert.match(host, /interruptPetPlayback\('player-ask'\)/)
})

test('a player ask interrupts in watch mode too, not only in puzzle mode', () => {
  // The old handler returned on !puzzleMode() before it ever cancelled, so the
  // default configuration never interrupted anything.
  assert.doesNotMatch(host, /watcher\.puzzle\.lastPlayerAskAt = Date\.now\(\)\s*\n\s*if \(!puzzleMode\(\)\) return/)
  assert.match(host, /notePlayerAsk\(normalized\.text\.slice\(0, 200\)/)
})

test('the microphone-triggered interrupt is off by default', () => {
  assert.match(host, /petInterruptOnVoice: z\.boolean\(\)\.default\(false\)/)
  assert.match(host, /interruptPetPlayback\('player-voice'\)/)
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
