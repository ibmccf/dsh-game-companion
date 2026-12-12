/**
 * Host wiring for the Fish with U script layer.
 *
 * The translation itself is pure (`lib/fish-withu-script.js`, covered by
 * tests/fish-withu-script.test.mjs). This file pins the seam: the two switches
 * exist in the schema and the tool, the delivery path calls the translator
 * before `backend.say`, and the shaping budget is reduced so the cue fits.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('the script module is imported once, by name', () => {
  assert.match(source, /import \{ FISH_WITHU_PUZZLE_CUE, fishWithUScript, fishWithuLineLimit \} from '\.\/lib\/fish-withu-script\.js'/)
})

test('both switches exist in the config schema and the game_config tool', () => {
  assert.match(source, /fishWithUScript: z\.boolean\(\)\.default\(true\)\.volatile\(\)/)
  assert.match(source, /fishWithUTone: z\.boolean\(\)\.default\(false\)\.volatile\(\)/)
  assert.match(source, /fishWithUScript: \{ type: 'boolean', description: 'Fish with U only:/)
  assert.match(source, /fishWithUTone: \{ type: 'boolean', description: 'Fish with U only:/)
  assert.match(source, /if \(typeof args\.fishWithUScript === 'boolean'\) patch\.fishWithUScript = args\.fishWithUScript/)
  assert.match(source, /if \(typeof args\.fishWithUTone === 'boolean'\) patch\.fishWithUTone = args\.fishWithUTone/)
})

test('the two accessors default correctly and are read live', () => {
  assert.match(source, /const fishWithUScriptEnabled = \(\) => readOption\(config, 'fishWithUScript', true\) !== false/)
  assert.match(source, /const fishWithUToneEnabled = \(\) => readOption\(config, 'fishWithUTone', false\) === true/)
})

test('the bubble budget is reduced before shaping so the cue still fits', () => {
  const petSay = source.slice(source.indexOf('async function petSay('), source.indexOf('/** Wake instruction preset, with the legacy custom flag'))
  assert.match(petSay, /petBackendKind\(\) === 'fish-withu'/)
  assert.match(petSay, /fishWithuLineLimit\(\{/)
  assert.match(petSay, /petLimit: fishWithuBubbleLimit\(\)/)
  assert.match(petSay, /first: options\.scriptFirst !== false/)
  // The unchanged path still uses the caller's cap; the delegated path skips it
  // (petDelegateToPet hands the whole line to her own splitter).
  assert.match(petSay, /const shaped = delegate/)
  assert.match(petSay, /: shapeForPet\(text, shapedLimit, allowInternalState\)/)
})

test('one reply only cues its first bubble', () => {
  assert.match(source, /petSay\(list\[0\], receipt, \{ \.\.\.options, scriptFirst: true, holdMs/)
  assert.match(source, /animation: null, scriptFirst: false, speak: false, holdMs/)
  assert.match(source, /scriptFirst: options\.scriptFirst !== false,/)
})

test('deliverPetLine translates before the backend send and logs the result', () => {
  const delivery = source.slice(
    source.indexOf('async function deliverPetLine(entry) {'),
    source.indexOf('async function renewStandaloneLease'),
  )
  assert.match(delivery, /if \(backendKind === 'fish-withu'\) \{/)
  assert.match(delivery, /const script = fishWithUScript\(\{/)
  assert.match(delivery, /payload\.text = script\.text/)
  assert.match(delivery, /payload\.emotion = script\.emotion/)
  assert.match(delivery, /kind: 'fish-withu-script'/)
  assert.match(delivery, /dropped: script\.dropped/)
  const translateAt = delivery.indexOf('const script = fishWithUScript(')
  const sendAt = delivery.indexOf('backend.say(payload)')
  assert.ok(translateAt > 0 && sendAt > translateAt, 'the translation runs before the send')
})

test('the canned scare line reaches the fish-withu script layer too', () => {
  assert.match(source, /const scareAnimation = \(petBackendKind\(\) === 'dsh-pet' && petAnimations\(\)\)/)
  assert.match(source, /petBackendKind\(\) === 'fish-withu' && fishWithUScriptEnabled\(\)/)
})

test('the config snapshot records both switches for a replay', () => {
  assert.match(source, /fishWithUScript: key\('fishWithUScript'\) !== false,/)
  assert.match(source, /fishWithUTone: key\('fishWithUTone'\) === true,/)
})

test('the delivered text is what the translator decided, not the raw entry', () => {
  // The payload object is built from entry.text, then overwritten inside the
  // fish-withu branch; no other backend may see the cue.
  assert.match(source, /text: entry\.text,/)
  assert.match(source, /meta: \{ source: 'game-companion'/)
})
