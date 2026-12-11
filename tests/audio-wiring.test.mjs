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

test('both local and deferred results retain the capture source and time', () => {
  assert.match(host, /audioEventRoute\(event\)/)
  assert.match(host, /captureStartMs: segment\.captureStartMs/)
  assert.match(host, /captureMethod: route\.captureMethod/)
  assert.match(host, /\.\.\.\(event\.channel \? \{ channel: event\.channel \} : \{\}\)/)
})

test('per-channel start receipts and polling determine actual readiness', () => {
  assert.match(host, /await probeAudioRouting\(plan\)/)
  assert.match(host, /channelStartPayload\(routing\)/)
  assert.match(host, /const result = results\.get\(route\.channel\)\s*if \(result\?\.ok === true\)/)
  assert.match(host, /const receipt = live\.get\(route\.channel\)/)
  assert.match(host, /receipt\?\.running !== true \|\| !verified/)
  assert.match(host, /audioRouting: watcher\.audioRouting/)
})

test('the configuration page can distinguish planned and active routes', () => {
  assert.match(host, /routing: \{ \.\.\.routing, line: describeRouting\(routing\) \}, activeRouting: watcher\.audioRouting/)
})

test('the story prompt filters by eligibility before fusion; the diagnostic event is still written', () => {
  // 剧情依据由每个通道自己的 story 开关决定，所以这里只认 storyEligible：
  // 桌面回环被声明成剧情依据时，它的行同样要能进唤醒。
  assert.match(host, /recent\.speech\.filter\(\(item\) => item\.storyEligible === true\)/)
  assert.match(host, /watcher\.queue\.add\('speech', \{ text, at, \.\.\.heard \}\)/)
  assert.match(host, /if \(storyEligible\) \{\s*noteTextForWake/)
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

test('one or more usable routes use the channel API with an explicit ASR allowlist', () => {
  assert.match(host, /if \(body\.channels\.length === 0 && !windowRoute\) return/)
  assert.match(host, /\/channels\/start/)
  assert.match(host, /channels: asrChannels/)
  assert.match(host, /audioEventRoute\(segment\)\?\.allowCloud === true/)
  assert.match(host, /generation === audioGeneration && watcher\.running/)
})

test('a cancel skips a generation so the next message is accepted', () => {
  // Measured on a live app: cancel at 2 makes generation 2 unusable (409
  // stale-generation), because the rule is "greater than cancelledUpTo".
  assert.match(host, /const cancelledGeneration = \(Number\(standaloneStream\.generation\) \|\| 0\) \+ 1/)
  assert.match(host, /standaloneStream\.generation = cancelledGeneration \+ 1/)
  assert.match(host, /generation: cancelledGeneration,/)
})
