/**
 * The two shape criteria added on top of the row profile: a small block pulse and
 * a wide but thin repaint.
 *
 * These numbers are the point of this file. `blockStats` is the only thing that
 * says *where* the change clumped, and `classifyChange2` is the only consumer of
 * its 0.34 / 0.04 thresholds; if either drifts, a walking sprite starts waking the
 * player or a key appearing in a corner stays invisible. The grids are kept small
 * (12x8, 96 cells) so every expected share below can be checked by hand.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AREA_CUT_SHARE,
  LOCAL_CUT_SHARE,
  blockStats,
  classifyChange,
  classifyChange2,
  rowCountsFromCells,
} from '../lib/change-classify.js'

const COLS = 12
const ROWS = 8
const BASE = '1a1a1a'
const MOVED = 'ffffff'

/** A probe grid of one flat colour, so only painted cells can differ. */
function flatGrid(cols = COLS, rows = ROWS) {
  return new Array(cols * rows).fill(BASE)
}

/** Copy `grid` with the cells at linear indices `cells` repainted. */
function paint(grid, cells, color = MOVED) {
  const next = grid.slice()
  for (const index of cells) next[index] = color
  return next
}

/**
 * Paint the first `count` cells of block (c, r) — left to right, top to bottom —
 * so a test can say "two of six cells" instead of listing indices.
 */
function paintBlock(grid, c, r, count, { blockCols = 3, blockRows = 2, cols = COLS } = {}) {
  const next = grid.slice()
  let left = count
  for (let row = 0; row < blockRows && left > 0; row += 1) {
    for (let col = 0; col < blockCols && left > 0; col += 1) {
      next[(r * blockRows + row) * cols + (c * blockCols + col)] = MOVED
      left -= 1
    }
  }
  return next
}

/** The ratio a real caller would hand to `classifyChange` for this grid pair. */
function ratioOf(stats) {
  return stats.changed.length / (stats.cols * stats.rows)
}

test('block statistics report the changed cells and the area they cover', () => {
  const before = flatGrid()
  const after = paint(before, [0, 1, 2])
  const stats = blockStats(before, after, COLS, ROWS)
  assert.equal(stats.cols, COLS)
  assert.equal(stats.rows, ROWS)
  assert.deepEqual(stats.changed, [0, 1, 2])
  assert.equal(stats.areaShare, 0.031) // 3/96，和 extent 一样保留三位小数
  assert.equal(stats.blocks.length, 16) // 12/3 列 x 8/2 行
  // 三格全落在左上角那一块：六格里三格
  assert.deepEqual(stats.blocks[0], { c: 0, r: 0, changed: 3, share: 0.5 })
  assert.equal(stats.maxBlockShare, 0.5)
})

test('the changed-cell rule is the same per-channel tolerance as the row profile', () => {
  const before = flatGrid() // 每通道 26（0x1a）
  const atLimit = paint(before, [0], '262626') // +12：正好是容差，不算变化
  const overLimit = paint(before, [0], '272727') // +13：算变化
  assert.deepEqual(blockStats(before, atLimit, COLS, ROWS).changed, [])
  assert.deepEqual(blockStats(before, overLimit, COLS, ROWS).changed, [0])
  // 行剖面必须对同一格给出同一个答案，否则两个形状会互相矛盾
  const counts = rowCountsFromCells(before, overLimit, COLS, ROWS)
  assert.equal(counts.reduce((sum, count) => sum + count, 0), 1)
})

test('each block divides by its own cells, not by a nominal 3x2', () => {
  const cols = 13
  const rows = 7
  const before = flatGrid(cols, rows)
  const partial = blockStats(before, paint(before, [12]), cols, rows) // 第 0 行第 12 列
  assert.equal(partial.blocks.length, 20) // ceil(13/3) x ceil(7/2)
  // 第 4 个块只有 1 列宽 x 2 行高：变一格是 1/2，不是 1/6
  assert.deepEqual(partial.blocks[4], { c: 4, r: 0, changed: 1, share: 0.5 })
  // 右下角的块只剩 1 格：变一格就是 100%
  const corner = blockStats(before, paint(before, [rows * cols - 1]), cols, rows).blocks.at(-1)
  assert.deepEqual(corner, { c: 4, r: 3, changed: 1, share: 1 })
})

test('block size is an option and every changed cell lands in exactly one block', () => {
  const before = flatGrid()
  const after = paint(before, [0, 1, 2, 3, 12, 13, 14, 15])
  const stats = blockStats(before, after, COLS, ROWS, { blockCols: 6, blockRows: 4 })
  assert.equal(stats.blocks.length, 4) // 2x2 块，每块 24 格
  assert.deepEqual(stats.blocks[0], { c: 0, r: 0, changed: 8, share: 0.333 })
  assert.equal(stats.maxBlockShare, 0.333)
  assert.equal(stats.blocks.reduce((sum, block) => sum + block.changed, 0), stats.changed.length)
})

test('the two thresholds are pinned where the comments say', () => {
  assert.equal(LOCAL_CUT_SHARE, 0.34)
  assert.equal(AREA_CUT_SHARE, 0.04)
})

test('a small block pulse clears the local threshold and stays inside one block', () => {
  const before = flatGrid()
  const after = paintBlock(before, 1, 1, 3) // 块 (c1,r1) 的六格里三格
  const stats = blockStats(before, after, COLS, ROWS)
  assert.equal(stats.maxBlockShare, 0.5)
  assert.equal(stats.areaShare, 0.031) // 3/96，还没到「显著面积」
  const change = classifyChange2({ ratio: ratioOf(stats), cols: COLS, rows: ROWS, cellsBefore: before, cellsAfter: after })
  assert.equal(change.localShare, 0.5)
  assert.equal(change.localCut, true)
  assert.equal(change.areaCut, false)
  // 行剖面看不出这种小块突变，这正是要补判据的原因
  assert.equal(change.kind, 'partial')
})

test('two of six cells in a block is not yet a pulse', () => {
  const before = flatGrid()
  const after = paintBlock(before, 1, 1, 2)
  const stats = blockStats(before, after, COLS, ROWS)
  assert.equal(stats.maxBlockShare, 0.333) // 2/6 = 0.333，离 0.34 差 0.007
  const change = classifyChange2({ ratio: ratioOf(stats), cols: COLS, rows: ROWS, cellsBefore: before, cellsAfter: after })
  assert.equal(change.localCut, false)
  assert.equal(change.areaCut, false) // 2/96
})

test('a drizzle across several blocks misses both criteria', () => {
  const before = flatGrid()
  // 三个不同块各变一格：每块 1/6，整屏 3/96
  const after = paint(before, [0, 1 * COLS + 3, 2 * COLS + 6])
  const stats = blockStats(before, after, COLS, ROWS)
  assert.equal(stats.maxBlockShare, 0.167)
  assert.equal(stats.areaShare, 0.031)
  const change = classifyChange2({ ratio: ratioOf(stats), cols: COLS, rows: ROWS, cellsBefore: before, cellsAfter: after })
  assert.equal(change.localCut, false)
  assert.equal(change.areaCut, false)
})

test('a wide spread of small patches clears the area threshold while no block pulses', () => {
  const before = flatGrid()
  let after = before
  for (const [c, r] of [[0, 0], [1, 0], [2, 1], [3, 1], [0, 2], [1, 2], [2, 3], [3, 3]]) {
    after = paintBlock(after, c, r, 2) // 每块 2/6，都差一点
  }
  const stats = blockStats(before, after, COLS, ROWS)
  assert.equal(stats.maxBlockShare, 0.333)
  assert.equal(stats.areaShare, 0.167) // 16/96
  const rowCounts = rowCountsFromCells(before, after, COLS, ROWS)
  const change = classifyChange2({
    ratio: ratioOf(stats),
    rowCounts,
    cols: COLS,
    rows: ROWS,
    cellsBefore: before,
    cellsAfter: after,
  })
  // 行剖面：没有一行被算满，也不是换镜，只能说「局部变化」
  assert.equal(change.kind, 'partial')
  assert.equal(change.localCut, false)
  assert.equal(change.areaCut, true)
})

test('a still screen is quiet on both criteria', () => {
  const before = flatGrid()
  const change = classifyChange2({ cols: COLS, rows: ROWS, cellsBefore: before, cellsAfter: before.slice() })
  assert.equal(change.kind, 'none')
  assert.equal(change.localShare, 0)
  assert.equal(change.areaShare, 0)
  assert.equal(change.localCut, false)
  assert.equal(change.areaCut, false)
})

test('a missing grid keeps the old answer, adds zero flags and never throws', () => {
  const input = { ratio: 0.2, rowCounts: null, cols: COLS, rows: ROWS }
  assert.deepEqual(classifyChange2(input), {
    ...classifyChange(input),
    localShare: 0,
    areaShare: 0,
    localCut: false,
    areaCut: false,
  })
  // 整个参数对象缺失或为 null 也不能抛：这个函数跑在采样循环里
  assert.equal(classifyChange2().kind, 'none')
  assert.equal(classifyChange2(null).localCut, false)
  assert.equal(classifyChange2(undefined).areaCut, false)
})

test('grids that do not line up degrade to the old answer instead of throwing', () => {
  const before = flatGrid()
  const changed = paint(before, [0, 1, 2])
  const broken = [
    { cellsBefore: before, cellsAfter: changed.slice(0, 95) }, // 长度不是 cols*rows
    { cellsBefore: before, cellsAfter: null }, // 只给了一半
    { cellsBefore: 'not-a-grid', cellsAfter: 42 }, // 类型不对
    { cols: 13, cellsBefore: before, cellsAfter: changed }, // 与网格尺寸不符
  ]
  for (const input of broken) {
    const full = { ratio: 0.2, rowCounts: null, cols: COLS, rows: ROWS, ...input }
    const change = classifyChange2(full)
    const { localShare, areaShare, localCut, areaCut, ...rest } = change
    assert.deepEqual(rest, classifyChange(full)) // 退化 = 原有行为
    assert.equal(localShare, 0)
    assert.equal(areaShare, 0)
    assert.equal(localCut, false)
    assert.equal(areaCut, false)
  }
})

test('blockStats reports zeroes rather than throwing for grids it cannot compare', () => {
  assert.deepEqual(blockStats(null, ['ffffff'], COLS, ROWS), {
    cols: COLS,
    rows: ROWS,
    changed: [],
    blocks: [],
    maxBlockShare: 0,
    areaShare: 0,
  })
  assert.deepEqual(blockStats(flatGrid(), flatGrid().slice(1), COLS, ROWS).blocks, [])
  // 无意义的尺寸归一化成 1x1，而不是 NaN
  assert.deepEqual(blockStats(undefined, undefined, NaN, undefined), {
    cols: 1,
    rows: 1,
    changed: [],
    blocks: [],
    maxBlockShare: 0,
    areaShare: 0,
  })
  // 反向：合法的 1x1 网格仍然正常统计
  assert.deepEqual(blockStats(['000000'], ['ffffff'], 0, 0), {
    cols: 1,
    rows: 1,
    changed: [0],
    blocks: [{ c: 0, r: 0, changed: 1, share: 1 }],
    maxBlockShare: 1,
    areaShare: 1,
  })
})

test("the kind is still classifyChange's call; the flags are only extra evidence", () => {
  const before = flatGrid()
  const after = paintBlock(before, 1, 1, 6) // 整块六格
  const stats = blockStats(before, after, COLS, ROWS)
  const input = {
    ratio: ratioOf(stats),
    rowCounts: rowCountsFromCells(before, after, COLS, ROWS),
    cols: COLS,
    rows: ROWS,
  }
  const extended = classifyChange2({ ...input, cellsBefore: before, cellsAfter: after })
  const { localShare, areaShare, localCut, areaCut, ...rest } = extended
  assert.deepEqual(rest, classifyChange(input))
  assert.equal(extended.localCut, true)
  assert.equal(extended.areaShare, 0.063) // 6/96
})

test('the tolerance option reaches the block statistics', () => {
  const before = flatGrid()
  const nudged = paint(before, [0], '1b1b1b') // 每通道 +1：默认容差下是噪声
  const quiet = classifyChange2({ ratio: 1 / 96, cols: COLS, rows: ROWS, cellsBefore: before, cellsAfter: nudged })
  const strict = classifyChange2({
    ratio: 1 / 96,
    cols: COLS,
    rows: ROWS,
    tolerance: 0,
    cellsBefore: before,
    cellsAfter: nudged,
  })
  assert.equal(quiet.localShare, 0)
  assert.equal(strict.localShare, 0.167)
})

test('classifyChange keeps exactly its old fields', () => {
  const change = classifyChange({ ratio: 0.2, rowCounts: [0, 0, 0, 0, 0, 0, 0, 0], cols: COLS, rows: ROWS })
  assert.deepEqual(Object.keys(change).sort(), ['bandShare', 'changedRows', 'cols', 'extent', 'kind', 'ratio', 'rows'])
  assert.equal('localCut' in change, false)
  assert.equal('areaShare' in change, false)
})
