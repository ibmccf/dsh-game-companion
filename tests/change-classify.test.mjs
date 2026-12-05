/**
 * Change classification: telling a subtitle from a scene cut from a white flash.
 *
 * The threshold numbers are the point of this file. `changeThreshold` (0.03) is
 * a single scalar and cannot distinguish the three cases; the row profile can,
 * and these cases pin the boundaries down so a later tweak has to prove it did
 * not turn every subtitle into a "the scene changed" wake-up.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  IDLE_RATIO,
  PARTIAL_WAKE,
  bandRows,
  classifyChange,
  kindLabel,
  rowCountsFromCells,
  shouldWake,
} from '../lib/change-classify.js'

const COLS = 24
const ROWS = 14
/** The shipped band: 0.55–0.90 of a 14-row grid. */
const BAND = { bandTop: 0.55, bandBottom: 0.9 }

/** A row profile whose changed cells are spread across the given rows. */
function rowsWith(changedRows, perRow, rows = ROWS) {
  return Array.from({ length: rows }, (_, row) => (changedRows.includes(row) ? perRow : 0))
}

test('the default band covers the lower half, not the whole grid', () => {
  const band = bandRows(0.55, 0.9, ROWS)
  assert.equal(band.first, 7)
  assert.equal(band.last, 12)
  // A band given upside down must still work.
  assert.deepEqual(bandRows(0.9, 0.55, ROWS), band)
})

test('an out-of-range band is clamped instead of matching nothing', () => {
  assert.deepEqual(bandRows(2, 3, ROWS), { first: ROWS - 1, last: ROWS - 1 })
  assert.deepEqual(bandRows(-1, 0, ROWS), { first: 0, last: 0 })
  assert.deepEqual(bandRows(0, 1, 3), { first: 0, last: 2 })
})

test('a still screen is none, however the numbers are rounded', () => {
  const change = classifyChange({ ratio: IDLE_RATIO / 2, rowCounts: rowsWith([], 0), cols: COLS, rows: ROWS, ...BAND })
  assert.equal(change.kind, 'none')
})

test('a subtitle in the band is an overlay, not a scene change', () => {
  // Two full rows of a 14-row grid: 48/336 cells, well above the idle floor.
  const change = classifyChange({
    ratio: 48 / 336,
    rowCounts: rowsWith([8, 9], COLS),
    cols: COLS,
    rows: ROWS,
    ...BAND,
  })
  assert.equal(change.kind, 'overlay')
  assert.equal(change.bandShare, 1)
})

test('a UI panel outside the band is not called text', () => {
  const change = classifyChange({
    ratio: 48 / 336,
    rowCounts: rowsWith([1, 2], COLS),
    cols: COLS,
    rows: ROWS,
    ...BAND,
  })
  assert.notEqual(change.kind, 'overlay')
})

test('a new scene is a cut even when it is small on screen', () => {
  const change = classifyChange({
    ratio: 0.82,
    rowCounts: rowsWith([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], COLS),
    cols: COLS,
    rows: ROWS,
    ...BAND,
  })
  assert.equal(change.kind, 'cut')
  assert.equal(change.extent, 1)
})

test('something moving inside the scene stays partial', () => {
  const change = classifyChange({
    ratio: 0.12,
    rowCounts: rowsWith([4, 5, 6], 10),
    cols: COLS,
    rows: ROWS,
    ...BAND,
  })
  assert.equal(change.kind, 'partial')
})

test('a return to the previous scene is a flash, whatever the shape says', () => {
  const change = classifyChange({
    ratio: 0.82,
    rowCounts: rowsWith([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13], COLS),
    cols: COLS,
    rows: ROWS,
    back: 0.005,
    ...BAND,
  })
  assert.equal(change.kind, 'flash')
})

test('without a row profile the old ratio-only rule is used, not a guess', () => {
  const small = classifyChange({ ratio: 0.08, rowCounts: null, cols: COLS, rows: ROWS, ...BAND })
  assert.equal(small.kind, 'partial')
  const large = classifyChange({ ratio: 0.6, rowCounts: null, cols: COLS, rows: ROWS, ...BAND })
  assert.equal(large.kind, 'cut')
  // A profile of the wrong length is as good as none.
  const broken = classifyChange({ ratio: 0.6, rowCounts: [3, 3, 3], cols: COLS, rows: ROWS, ...BAND })
  assert.equal(broken.kind, 'cut')
})

test('row counts line up with the 24x14 probe grid', () => {
  const before = new Array(COLS * ROWS).fill('000000')
  const after = before.slice()
  // Change rows 2 and 3 completely, one cell in row 5, and nothing else.
  for (let col = 0; col < COLS; col += 1) {
    after[2 * COLS + col] = 'ffffff'
    after[3 * COLS + col] = 'ffffff'
  }
  after[5 * COLS] = 'ffffff'
  const counts = rowCountsFromCells(before, after, COLS, ROWS)
  assert.equal(counts.length, ROWS)
  assert.deepEqual(counts.slice(0, 4), [0, 0, COLS, COLS])
  assert.equal(counts[5], 1)
  assert.equal(counts.reduce((sum, value) => sum + value, 0), COLS * 2 + 1)
})

test('a changed cell below the colour tolerance is not counted', () => {
  const before = new Array(COLS * ROWS).fill('808080')
  const after = before.slice()
  after[0] = '858585' // +5 per channel: noise, not motion
  const counts = rowCountsFromCells(before, after, COLS, ROWS)
  assert.equal(counts[0], 0)
})

test('mismatched grids return null instead of a wrong shape', () => {
  assert.equal(rowCountsFromCells(['000000'], ['ffffff'], COLS, ROWS), null)
  assert.equal(rowCountsFromCells(null, ['ffffff'], COLS, ROWS), null)
})

test('every kind has a readable label', () => {
  for (const kind of ['cut', 'overlay', 'flash', 'partial', 'none']) {
    assert.equal(typeof kindLabel(kind), 'string')
    assert.notEqual(kindLabel(kind), '')
  }
})

test('a cut wakes, a subtitle never does, small motion stays quiet', () => {
  assert.equal(shouldWake({ kind: 'cut', ratio: 0.1 }), true)
  assert.equal(shouldWake({ kind: 'overlay', ratio: 0.4 }), false)
  assert.equal(shouldWake({ kind: 'flash', ratio: 0.9 }), false)
  assert.equal(shouldWake({ kind: 'partial', ratio: PARTIAL_WAKE - 0.01 }), false)
  assert.equal(shouldWake({ kind: 'partial', ratio: PARTIAL_WAKE }), true)
  // A missing change must not wake the player either.
  assert.equal(shouldWake(null), false)
  assert.equal(shouldWake({}), false)
})
