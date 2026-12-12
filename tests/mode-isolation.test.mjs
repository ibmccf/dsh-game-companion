/**
 * Overlay safety: the watch companion stays byte-identical when the extension is
 * off, and only gains documented suppressions when it is on.
 *
 * The pure rules live in their own test files; this one reads `index.js` because
 * the risk here is structural: someone re-introducing a mode override, a `continue`
 * in the clue branch, or a puzzle branch in the memory-space derivation.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { PK_LOOK_WIDTHS } from './helpers/overlay-fixtures.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

/** Count non-overlapping matches of a literal string. */
function count(haystack, needle) {
  return haystack.split(needle).length - 1
}

/** The body of one function, from its declaration to the next blank-line + `}`. */
function functionBody(name) {
  const start = source.indexOf('function ' + name)
  assert.notEqual(start, -1, 'missing function ' + name)
  const end = source.indexOf('\n  }', start)
  assert.notEqual(end, -1, 'unterminated function ' + name)
  return source.slice(start, end)
}

test('the puzzle extension is an overlay switch, not a second product', () => {
  assert.match(source, /const gameMode = \(\) => resolveMode\(readOption\(config, 'gameMode', 'watch'\)\)/)
  assert.equal(count(source, "readOption(config, 'gameMode'"), 1)
})

test('no forced-override machinery survives', () => {
  assert.equal(count(source, 'forcedOption('), 0)
  assert.equal(count(source, 'modeOption('), 0)
  assert.doesNotMatch(source, /allowsProactive/)
})

test('watch settings are read straight from config', () => {
  assert.match(source, /const autoNotify = \(\) => readOption\(config, 'autoNotify', false\) === true/)
  assert.match(source, /const petOnlyMarked = \(\) => readOption\(config, 'petOnlyMarked', true\) !== false/)
  assert.match(source, /const banterMode = \(\) => \{\s*const mode = String\(readOption\(config, 'banterMode'/)
})

test('the memory space is never derived from the puzzle game id', () => {
  const body = source.slice(source.indexOf('const memorySpace = ()'), source.indexOf('/** Base directory'))
  assert.doesNotMatch(body, /puzzleMode|puzzleGameId|puzzlePlaythrough/)
  // The puzzle tables now live in a nested directory under the same space.
  assert.match(source, /join\(memoryDir\(\), 'puzzle', safe\(puzzleGameId\(\), 'default'\), safe\(puzzlePlaythrough\(\), 'default'\)\)/)
})

test('the clue line is copied, then falls through to the historical filters', () => {
  // Copy first, no diversion: between the copy call and the historical filter
  // chain there must be no `continue` (only the additive world observation).
  // The filter chain now also counts its rejections for the frame-OCR diagnostic
  // (`onReject`), so the literal is `if (...) { if (reject) ... }`.
  const clueCall = source.indexOf('recordClueLine(text, at, label')
  assert.notEqual(clueCall, -1)
  const noise = source.indexOf('if (isNoiseLine(text) || isChromeLine(text) || isHostUi(text)) {', clueCall)
  assert.notEqual(noise, -1, 'historical filter chain missing after the clue copy')
  assert.doesNotMatch(source.slice(clueCall, noise), /continue/)
  assert.match(source.slice(noise, noise + 120), /continue/, 'the historical filters still skip the line')
})

test('the clue channel does not write watch state', () => {
  const body = functionBody('recordClueLine')
  assert.doesNotMatch(body, /watcher\.lastText/)
  assert.doesNotMatch(body, /watcher\.seenLines|seenLines\.(set|get|delete)/)
  assert.match(body, /seenClues/)
})

test('game_look keeps the watch default width and raises it only for clues', () => {
  // The width decision goes through the pure helper; no `|| puzzleMode()`.
  assert.match(source, /pickLookWidth\(\{/)
  assert.doesNotMatch(source, /args\.hd === true \|\| puzzleMode\(\)/)
})

test('the wake still sends directly with the extension off', () => {
  const body = functionBody('maybeNotify')
  assert.match(body, /if \(puzzleMode\(\)\) \{[\s\S]*requestNotice\(\{[\s\S]*return[\s\S]*\}/)
  assert.match(body, /if \(await sendNotice\(text, \{ withImage: true, withSilentReview: true, textWithImage, token, beatId, sourceAt: info\.sampledAt, framePath: info\.frame \}\)\)/)
})

test('the prompt base is never mutated by the appendix', () => {
  assert.match(source, /composePrompt\(\{ base: text, appendix: puzzleAppendix, budget: puzzlePromptBudget\(\) \}\)/)
  assert.match(source, /composePrompt\(\{ base: textWithImage, appendix: puzzleAppendix, budget: puzzlePromptBudget\(\) \}\)/)
})

test('both markers are accepted, but only the fish marker with the extension off', () => {
  assert.match(source, /parsePetReply\(value, \{\s*onlyMarked, animations: petAnimations\(\), puzzle: puzzleMode\(\)/)
  assert.match(source, /if \(!tagged\.allowed\)/)
})

test('look widths match the historical values', () => {
  assert.deepEqual(PK_LOOK_WIDTHS, { preview: 640, hd: 1280 })
})
