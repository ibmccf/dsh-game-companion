/**
 * P0-a wiring: the sheet manifest has to carry a timeline, not just clock stamps.
 *
 * The pure arithmetic lives in lib/sheet-plan.js (tests/sheet-plan.test.mjs);
 * this file only pins that index.js actually feeds both halves of the sheet —
 * `game_look frames:N` and the wake sheet — through it. A picture of nine cells
 * with no relative stamp reads as one instant, which is exactly the mistake the
 * 2026-12-09 research pass wanted gone.
 */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')

test('the timeline helpers are imported from the pure module', () => {
  assert.match(source, /formatOffsetSeconds,/)
  assert.match(source, /formatSpanSeconds,/)
  assert.match(source, /sheetManifestHeader,/)
  assert.match(source, /sheetTimeline,/)
  assert.match(source, /from '\.\/lib\/sheet-plan\.js'/)
})

test('one cell line carries its offset from the first cell', () => {
  assert.match(source, /function cellLine\(cell, frame, now, readable = true, offsetSec = 0\)/)
  assert.match(source, /formatOffsetSeconds\(offsetSec\)/)
  assert.match(source, /cellLine\(index \+ 1, frame, now, legible\.readable, timeline\.offsets\[index\]\)/)
})

test('the sheet reports its whole span and a header, and keeps it for a later zoom', () => {
  assert.match(source, /const timeline = sheetTimeline\(picked\)/)
  assert.match(source, /manifestHeader: sheetManifestHeader\(\{ count: picked\.length, spanSec: timeline\.spanSec \}\)/)
  assert.match(source, /spanSec: timeline\.spanSec,/)
  assert.match(source, /spanSec: timeline\.spanSec,\n      cells: picked\.map/)
})

test('the wake sheet states the span before the per-cell lines', () => {
  assert.match(source, /时序拼图：' \+ sheet\.manifestHeader/)
  assert.match(source, /'（随后是变化最大的原存帧）：\\n' \+ sheet\.manifest\.join\('\\n'\)/)
})

test('game_look tells the model what +Xs means and how long the sheet is', () => {
  assert.match(source, /整段跨度 \$\{formatSpanSeconds\(value\.spanSec\)\}/)
  assert.match(source, /清单里的 \+Xs 是从第一格起算的时间/)
  assert.match(source, /value\.cell && typeof value\.offsetSec === 'number'/)
  assert.match(source, /相对第一格 ' \+ formatOffsetSeconds\(value\.offsetSec\)/)
})

test('the schema admits the new fields, so the render can read them', () => {
  assert.match(source, /manifestHeader: \{ type: 'string' \},/)
  assert.match(source, /spanSec: \{ type: 'number' \},/)
  assert.match(source, /offsetSec: \{ type: 'number' \},/)
  assert.match(source, /sheetSpanSec: \{ type: 'number' \},/)
})

test('the frames parameter and the watch prompt describe the relative stamps', () => {
  assert.match(source, /its offset in seconds from the first cell/)
  assert.match(source, /seconds since the first cell, how much changed, what kind of change/)
})
