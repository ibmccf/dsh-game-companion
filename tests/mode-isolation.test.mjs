/**
 * Mode isolation: watch mode must behave exactly like the previous build.
 *
 * Two layers are checked:
 *  - the pure rules (mode resolution, forced overrides, clue-line classification);
 *  - the source itself, because the risk is someone adding a second branch later.
 *    Every puzzle behaviour has to hang off `puzzleMode()`; a raw config read
 *    would leak puzzle behaviour into watch sessions.
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

import { MODE_PUZZLE, MODE_WATCH, forcedOption, resolveMode } from '../lib/mode.js'
import { isClueLine } from '../lib/text-filters.js'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

/** Count non-overlapping matches of a literal string. */
function count(haystack, needle) {
  return haystack.split(needle).length - 1
}

test('the default mode is watch', () => {
  assert.match(source, /gameMode: z\.string\(\)\.default\('watch'\)/)
})

test('the stored gameMode value is only read through resolveMode', () => {
  assert.equal(count(source, "readOption(config, 'gameMode'"), 1)
})

test('every puzzle override goes through forcedOption, via one wrapper', () => {
  // modeOption() is the only caller; anything else is a bypass.
  assert.equal(count(source, 'forcedOption('), 1)
  assert.match(source, /const modeOption = \(key, value\) => forcedOption\(/)
})

test('the clue channel is guarded by puzzleMode()', () => {
  const lines = source.split('\n').filter((line) => line.includes('isClueLine('))
  assert.equal(lines.length, 1, 'expected exactly one clue-line decision point')
  assert.match(lines[0], /puzzleMode\(\)\s*&&\s*isClueLine\(/)
})

test('watch mode keeps the old verdicts', () => {
  // The filter change is additive: the line stays "noise" for the dialogue
  // channel, and only the puzzle branch may divert it.
  const divert = (mode, text) => resolveMode(mode) === MODE_PUZZLE && isClueLine(text)
  assert.equal(divert('watch', '2413'), false)
  assert.equal(divert(undefined, '2413'), false)
  assert.equal(divert('horror-puzzle', '2413'), true)
})

test('watch mode keeps proactive settings; puzzle mode overrides three', () => {
  assert.equal(forcedOption(MODE_WATCH, 'autoNotify', true), true)
  assert.equal(forcedOption(MODE_WATCH, 'banterMode', 'lines'), 'lines')
  assert.equal(forcedOption(MODE_PUZZLE, 'autoNotify', true), false)
  assert.equal(forcedOption(MODE_PUZZLE, 'banterMode', 'lines'), 'off')
})

test('puzzle mode uses the 🧩 marker and its own length cap', () => {
  assert.match(source, /puzzleMode\(\) \? PUZZLE_MARKER : PET_MARKER/)
  assert.match(source, /puzzleMode\(\) \? puzzleMaxChars\(\) : wakeMaxChars\(\)/)
})

test('scare suppression and clue notices are puzzle-only', () => {
  assert.match(source, /function noteScareNow\(at, reason\) \{\s*if \(!puzzleMode\(\)\) return/)
  assert.match(source, /function maybePuzzleNotify\(clues, text\) \{\s*if \(!puzzleMode\(\)/)
})
