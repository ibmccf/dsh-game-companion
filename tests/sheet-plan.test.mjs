/**
 * P0-1 / P0-3 skeleton: sheet column policy and the two-image wake plan.
 * The arithmetic is pinned against the same numbers the composer gets today, so
 * a later wiring change cannot quietly move the legibility target.
 */
import assert from 'node:assert/strict'
import test from 'node:test'

import {
  SHEET_TARGET_GLYPH_PX,
  chooseSheetColumns,
  planWakeImages,
  sheetColumnCandidates,
  sheetColumnsByCount,
} from '../lib/sheet-plan.js'

const FRAME = { frameWidth: 1280, frameHeight: 720 }

test('the rule in force today is two columns up to four frames, three above', () => {
  assert.equal(sheetColumnsByCount(2), 2)
  assert.equal(sheetColumnsByCount(4), 2)
  assert.equal(sheetColumnsByCount(5), 3)
  assert.equal(sheetColumnsByCount(9), 3)
  assert.equal(sheetColumnsByCount(1), 2, 'a single-frame sheet is still described as two columns')
})

test('candidates never exceed the frame count or the column gate', () => {
  assert.deepEqual(sheetColumnCandidates(2), [1, 2])
  assert.deepEqual(sheetColumnCandidates(9), [1, 2, 3])
  assert.deepEqual(sheetColumnCandidates(9, 2), [1, 2])
})

test('a 3-column sheet of 1280-wide frames misses the 16 px target, so 2 columns win', () => {
  const chosen = chooseSheetColumns({ ...FRAME, count: 6 })
  assert.equal(chosen.cols, 2)
  assert.equal(chosen.rows, 3)
  assert.ok(chosen.glyphPx >= SHEET_TARGET_GLYPH_PX, `glyph ${chosen.glyphPx} should reach ${SHEET_TARGET_GLYPH_PX}`)
  assert.equal(chosen.readable, true)
  assert.equal(chosen.reason, 'meets-target')
  const three = chosen.candidates.find((item) => item.cols === 3)
  assert.equal(three.meetsTarget, false, 'three columns are still below the target at 1500 px')
})

test('a wider sheet cap lets the third column meet the same target', () => {
  const chosen = chooseSheetColumns({ ...FRAME, count: 9, maxEdge: 2560 })
  assert.equal(chosen.cols, 3)
  assert.equal(chosen.rows, 3)
  assert.ok(chosen.glyphPx >= SHEET_TARGET_GLYPH_PX)
})

test('a lower target keeps the wider sheet, which is what the readability floor allows', () => {
  const chosen = chooseSheetColumns({ ...FRAME, count: 9, targetGlyphPx: 12 })
  assert.equal(chosen.cols, 3)
  assert.equal(chosen.readable, true)
})

test('when no column count can reach the target the widest cell is returned and says so', () => {
  const chosen = chooseSheetColumns({ frameWidth: 640, frameHeight: 360, count: 9, targetGlyphPx: 40 })
  assert.equal(chosen.cols, 1)
  assert.equal(chosen.reason, 'below-target')
  assert.equal(chosen.readable, false, 'below target is reported, never rounded up to readable')
})

test('an explicit column count is honoured and labelled', () => {
  const chosen = chooseSheetColumns({ ...FRAME, count: 9, prefer: 3 })
  assert.equal(chosen.cols, 3)
  assert.equal(chosen.reason, 'below-target', 'forcing a width does not make it legible')
  const ok = chooseSheetColumns({ ...FRAME, count: 9, prefer: 2 })
  assert.equal(ok.cols, 2)
  assert.equal(ok.reason, 'forced')
})

test('an unknown frame size reports unknown instead of guessing legibility', () => {
  const chosen = chooseSheetColumns({ count: 4 })
  assert.equal(chosen.known, false)
  assert.equal(chosen.readable, false)
  assert.equal(chosen.reason, 'below-target')
})

test('with the switch off one image is attached, exactly like today', () => {
  const plan = planWakeImages({ count: 4 })
  assert.equal(plan.mode, 'single')
  assert.equal(plan.images, 1)
  assert.equal(plan.sheet, null)
  assert.equal(plan.reason, 'switch-off')
})

test('with the switch on the wake carries a sheet plus one full-resolution moment', () => {
  const plan = planWakeImages({ ...FRAME, count: 4, wakeSheet: true, policy: 'legibility' })
  assert.equal(plan.mode, 'sheet+detail')
  assert.equal(plan.images, 2, 'two images per wake, not four')
  assert.equal(plan.sheet.cols, 2)
  assert.equal(plan.sheet.rows, 2)
  assert.equal(plan.detail.role, 'largest-change')
})

test('the count policy still describes the sheet when legibility is not asked for', () => {
  const plan = planWakeImages({ ...FRAME, count: 6, wakeSheet: true, policy: 'count', detailFrame: false })
  assert.equal(plan.mode, 'sheet')
  assert.equal(plan.images, 1)
  assert.equal(plan.sheet.cols, 3)
  assert.equal(plan.sheet.reason, 'count-rule')
})
