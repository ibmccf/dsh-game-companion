/** Narrative clue capture is wired into both OCR and ASR evidence paths. */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const source = readFileSync(join(here, '..', 'index.js'), 'utf8')

test('OCR and ASR evidence can create text clues', () => {
  assert.match(source, /maybeRecordNarrativeClue\(text, lineEvidence, at, 'ocr'\)/)
  assert.match(source, /maybeRecordNarrativeClue\(text, speechEvidence, at, 'asr'\)/)
  assert.match(source, /kind: 'text'/)
  assert.match(source, /kind: 'narrative-clue'/)
})

test('the clue notebook is exposed through game_clues book', () => {
  assert.match(source, /enum: \['list', 'add', 'book', 'link', 'drop'\]/)
  assert.match(source, /value\.action === 'book'/)
  assert.match(source, /action === 'list' \|\| action === 'book'/)
})
