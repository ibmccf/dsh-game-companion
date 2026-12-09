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
  formatOffsetSeconds,
  formatSpanSeconds,
  planWakeImages,
  sheetColumnCandidates,
  sheetColumnsByCount,
  sheetManifestHeader,
  sheetTimeline,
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

test('two columns remain preferred when both layouts reach the target', () => {
  assert.equal(chooseSheetColumns({ ...FRAME, count: 9, maxEdge: 2560 }).cols, 2)
})

test('a tall two-column grid can lose to three columns', () => {
  const chosen = chooseSheetColumns({ frameWidth: 720, frameHeight: 1280, count: 9 })
  assert.equal(chosen.cols, 3)
  assert.equal(chosen.rows, 3)
  assert.ok(chosen.glyphPx >= SHEET_TARGET_GLYPH_PX)
})

test('a lower target keeps the preferred two-column sheet', () => {
  const chosen = chooseSheetColumns({ ...FRAME, count: 9, targetGlyphPx: 12 })
  assert.equal(chosen.cols, 2)
  assert.equal(chosen.readable, true)
})

test('when no column count can reach the target the largest glyph wins and says so', () => {
  const chosen = chooseSheetColumns({ frameWidth: 640, frameHeight: 360, count: 9, targetGlyphPx: 40 })
  assert.equal(chosen.cols, 2)
  assert.equal(chosen.reason, 'below-target')
  assert.equal(chosen.readable, false, 'below target is reported, never rounded up to readable')
})

test('an explicit column count is honoured and labelled', () => {
  const chosen = chooseSheetColumns({ ...FRAME, count: 9, prefer: 3 })
  assert.equal(chosen.cols, 3)
  assert.equal(chosen.reason, 'below-target', 'forcing a width does not make it legible')
  const ok = chooseSheetColumns({ ...FRAME, count: 6, prefer: 2 })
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

// P0-a: the manifest becomes a timeline — seconds from the first cell plus the
// whole span, so N cells are no longer read as one instant.

const BASE_AT = 1_765_200_000_000
const after = (seconds) => BASE_AT + Math.round(seconds * 1000)

test('时间轴把 4 格递增帧换算成相对第一格的秒数', () => {
  const timeline = sheetTimeline([{ at: after(0) }, { at: after(1.5) }, { at: after(3) }, { at: after(9) }])
  assert.equal(timeline.count, 4)
  assert.deepEqual(timeline.offsets, [0, 1.5, 3, 9])
  assert.equal(timeline.spanSec, 9)
  assert.deepEqual(timeline.offsets.map(formatOffsetSeconds), ['+0.0s', '+1.5s', '+3.0s', '+9.0s'])
})

test('两秒内连闪三格时清单能读出节奏', () => {
  const timeline = sheetTimeline([{ at: after(0) }, { at: after(0.3) }, { at: after(0.6) }, { at: after(2) }])
  assert.deepEqual(timeline.offsets.map(formatOffsetSeconds), ['+0.0s', '+0.3s', '+0.6s', '+2.0s'])
  assert.equal(timeline.spanSec, 2)
  assert.equal(formatSpanSeconds(timeline.spanSec), '2.0 秒')
})

test('同一时刻的多格跨度是 0，每格都记 +0.0s', () => {
  const timeline = sheetTimeline([{ at: BASE_AT }, { at: BASE_AT }, { at: BASE_AT }])
  assert.deepEqual(timeline.offsets, [0, 0, 0])
  assert.equal(timeline.spanSec, 0)
  assert.deepEqual(timeline.offsets.map(formatOffsetSeconds), ['+0.0s', '+0.0s', '+0.0s'])
})

test('时间回溯不会给出负偏移，跨度取最大间隔', () => {
  const timeline = sheetTimeline([{ at: after(3) }, { at: after(1) }, { at: after(5) }])
  assert.deepEqual(timeline.offsets, [0, 0, 2])
  assert.ok(timeline.offsets.every((offset) => offset >= 0))
  assert.equal(timeline.spanSec, 2)
})

test('锚点取第一个有限 at，非有限 at 记 0', () => {
  const timeline = sheetTimeline([{ at: NaN }, { at: after(5) }, { at: after(7) }])
  assert.deepEqual(timeline.offsets, [0, 0, 2])
  assert.equal(timeline.spanSec, 2)
  const unknown = sheetTimeline([{ at: undefined }, { at: Infinity }, {}])
  assert.deepEqual(unknown.offsets, [0, 0, 0])
  assert.equal(unknown.spanSec, 0)
})

test('单格时间轴的跨度是 0', () => {
  const timeline = sheetTimeline([{ at: BASE_AT }])
  assert.deepEqual(timeline, { count: 1, offsets: [0], spanSec: 0 })
  assert.equal(formatOffsetSeconds(timeline.offsets[0]), '+0.0s')
})

test('空数组与非法输入都返回空时间轴，不抛错', () => {
  assert.deepEqual(sheetTimeline(), { count: 0, offsets: [], spanSec: 0 })
  assert.deepEqual(sheetTimeline([]), { count: 0, offsets: [], spanSec: 0 })
  assert.deepEqual(sheetTimeline(null), { count: 0, offsets: [], spanSec: 0 })
  assert.deepEqual(sheetTimeline('frames:N'), { count: 0, offsets: [], spanSec: 0 })
})

test('相对秒不足十秒保留一位小数，十秒起四舍五入到整数', () => {
  assert.equal(formatOffsetSeconds(0.04), '+0.0s')
  assert.equal(formatOffsetSeconds(2.5), '+2.5s')
  assert.equal(formatOffsetSeconds(9), '+9.0s')
  assert.equal(formatOffsetSeconds(12.6), '+13s')
  assert.equal(formatOffsetSeconds(12.4), '+12s')
})

test('整段跨度用中文秒，取整规则与相对秒一致', () => {
  assert.equal(formatSpanSeconds(0.04), '0.0 秒')
  assert.equal(formatSpanSeconds(4.24), '4.2 秒')
  assert.equal(formatSpanSeconds(12.6), '13 秒')
  assert.equal(formatSpanSeconds(12.4), '12 秒')
})

test('非有限或负数的输入一律按 0 处理', () => {
  for (const bad of [NaN, Infinity, -Infinity, -3, undefined, null, 'abc']) {
    assert.equal(formatOffsetSeconds(bad), '+0.0s', 'offset ' + String(bad))
    assert.equal(formatSpanSeconds(bad), '0.0 秒', 'span ' + String(bad))
  }
  assert.equal(
    sheetManifestHeader({ count: NaN, spanSec: Infinity }),
    '共 0 格 · 整段跨度 0.0 秒 · 编号 1→0 为时间顺序（+Xs = 相对第 1 格）',
  )
})

test('manifest 头逐字符给出格数、整段跨度与编号方向', () => {
  const timeline = sheetTimeline([{ at: after(0) }, { at: after(0.4) }, { at: after(1.2) }, { at: after(12.4) }])
  assert.equal(
    sheetManifestHeader({ count: timeline.count, spanSec: timeline.spanSec }),
    '共 4 格 · 整段跨度 12 秒 · 编号 1→4 为时间顺序（+Xs = 相对第 1 格）',
  )
  assert.equal(
    sheetManifestHeader({ count: 9, spanSec: 12.4 }),
    '共 9 格 · 整段跨度 12 秒 · 编号 1→9 为时间顺序（+Xs = 相对第 1 格）',
  )
  assert.equal(
    sheetManifestHeader(),
    '共 0 格 · 整段跨度 0.0 秒 · 编号 1→0 为时间顺序（+Xs = 相对第 1 格）',
  )
})

test('manifest 头的格数取整并夹在 0..9', () => {
  assert.equal(
    sheetManifestHeader({ count: 12, spanSec: 1 }),
    '共 9 格 · 整段跨度 1.0 秒 · 编号 1→9 为时间顺序（+Xs = 相对第 1 格）',
  )
  assert.equal(
    sheetManifestHeader({ count: 4.9, spanSec: 0 }),
    '共 4 格 · 整段跨度 0.0 秒 · 编号 1→4 为时间顺序（+Xs = 相对第 1 格）',
  )
  assert.equal(
    sheetManifestHeader({ count: -3 }),
    '共 0 格 · 整段跨度 0.0 秒 · 编号 1→0 为时间顺序（+Xs = 相对第 1 格）',
  )
})
