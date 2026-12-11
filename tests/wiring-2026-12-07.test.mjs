/** The 2026-12-07 improvements stay wired into index.js. */
import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('bubbles split instead of being cut', () => {
  assert.match(source, /splitPetText\(value, \{ limit: petLimit, maxSegments: splitMax \}\)/)
  assert.match(source, /petSaySequence\(pieces, receipt, sayOptions\)/)
})

test('beat spacing is adaptive but can fall back to the fixed knob', () => {
  assert.match(source, /const banterGapMs = \(\) => \{/)
  assert.match(source, /if \(banterPace\(\) === 'fixed'\) return Math\.max\(0, banterEverySec\(\)\) \* 1000/)
  assert.match(source, /scheduleNextBanterGap\(currentScene\(\)\)/)
})

test('the extra change criteria never fire on a subtitle', () => {
  assert.match(source, /if \(base\.kind === 'overlay'\) return \{ \.\.\.base, localCut: false, areaCut: false \}/)
  assert.match(source, /shouldWakeWithCriteria\(change\)/)
})

test('memory facts and third-person marks reach the wake', () => {
  assert.match(source, /formatDigest\(state, \{ maxFactsPerCharacter: memoryFactsPerCharacter\(\) \}\)/)
  assert.match(source, /formatSpeechBlock\(speechLines, \{ maxChars: 48, names: castNames \}\)/)
})

test('channels, scene facts and the small VLM are wired but off by default', () => {
  assert.match(source, /const speechLines = recentSpeechLines\(\)/)
  assert.match(source, /item\.storyEligible === true/)
  // 剧情依据由每个通道的 story 开关决定，不再写死 channel === 'game'。
  assert.match(source, /speechPolicy\(route, \{ trusted: observedAudioTrusted\(\), confidence, floor: asrMinConfidence\(\), selfEcho \}\)/)
  assert.match(source, /const sceneBlock = sceneFactBlock\(\)/)
  assert.match(source, /detach\(maybeCaption\('no-text-change'/)
  assert.match(source, /if \(!config\.enabled\) return null/)
})

test('the standalone pet gets an explicit emotion and expression', () => {
  // B1 moved the tag lookup into one value so emotion and expression cannot drift.
  assert.match(source, /const mood = tagToEmotion\(tagged\.tag\)/)
  assert.match(source, /expression: options\.expression \|\| null/)
  assert.match(source, /emotion: options\.emotion \|\| null/)
})
