import assert from 'node:assert/strict'
import test from 'node:test'

import {
  backgroundOf,
  components,
  contentMask,
  findBox,
  fractionsOf,
  nextRelocation,
  overlapShare,
  sameBox,
} from '../lib/video-box.js'

const GW = 64
const GH = 36

function grid(fill = [240, 240, 240]) {
  const cells = new Uint8Array(GW * GH * 3)
  for (let i = 0; i < GW * GH; i += 1) cells.set(fill, i * 3)
  return cells
}

function paint(cells, x, y, w, h, color = [60, 80, 100]) {
  for (let cy = y; cy < y + h; cy += 1) {
    for (let cx = x; cx < x + w; cx += 1) cells.set(color, (cy * GW + cx) * 3)
  }
  return cells
}

test('backgroundOf estimates the page background from the border ring', () => {
  const cells = paint(grid(), 6, 12, 30, 16)
  assert.deepEqual(backgroundOf(cells, GW, GH), [240, 240, 240])
})

test('contentMask separates a large non-background panel', () => {
  const cells = paint(grid(), 6, 12, 30, 16)
  const mask = contentMask(cells, GW, GH, [240, 240, 240])
  assert.equal(mask.reduce((sum, bit) => sum + bit, 0), 480)
  assert.equal(mask[0], 0)
})

test('components returns bounds and fill for connected regions', () => {
  const mask = new Uint8Array(10 * 8)
  mask[2 * 10 + 3] = 1
  mask[2 * 10 + 4] = 1
  mask[3 * 10 + 3] = 1
  mask[6 * 10 + 8] = 1
  assert.deepEqual(components(mask, 10, 8), [
    { count: 3, x: 3, y: 2, w: 2, h: 2, fill: 0.75 },
    { count: 1, x: 8, y: 6, w: 1, h: 1, fill: 1 },
  ])
})

test('findBox locates a player-sized panel and converts its cell edges to fractions', () => {
  const cells = paint(grid(), 6, 12, 30, 16)
  const box = findBox({ cells, gw: GW, gh: GH })
  assert.deepEqual(box, { count: 480, x: 6, y: 12, w: 30, h: 16, fill: 1 })
  assert.deepEqual(fractionsOf(box, GW, GH), [0.09375, 1 / 3, 0.46875, 16 / 36])
})

test('findBox rejects a full-window game scene without page background', () => {
  const cells = grid([40, 70, 90])
  assert.equal(findBox({ cells, gw: GW, gh: GH }), null)
})

test('findBox ignores small cards and one-cell dividers', () => {
  const cells = grid()
  paint(cells, 8, 8, 8, 5)
  paint(cells, 2, 18, 60, 1)
  assert.equal(findBox({ cells, gw: GW, gh: GH }), null)
})

test('findBox rejects shapes outside player aspect limits', () => {
  const cells = paint(grid(), 12, 8, 8, 16)
  assert.equal(findBox({ cells, gw: GW, gh: GH }), null)
})

test('previous location wins when a similar-sized panel exists', () => {
  const cells = paint(grid(), 6, 12, 30, 16)
  paint(cells, 42, 12, 18, 16, [100, 100, 100])
  const box = findBox({ cells, gw: GW, gh: GH, previous: [0.65, 0.3, 0.28, 0.44] })
  assert.equal(box.x, 42)
})

test('scroll and resize move the crop only after two matching inspections', () => {
  let state = { confirmed: null, pending: null }
  const inspect = (cells, sourceWidth, sourceHeight) => {
    const box = findBox({ cells, gw: GW, gh: GH, previous: state.confirmed, sourceWidth, sourceHeight })
    state = nextRelocation({ ...state, detected: box ? fractionsOf(box, GW, GH) : null })
    return state
  }
  const first = paint(grid(), 6, 12, 30, 16)
  assert.equal(inspect(first, 1280, 760).confirmed, null)
  const original = inspect(first, 1280, 760).confirmed
  assert.deepEqual(original, [6 / GW, 12 / GH, 30 / GW, 16 / GH])
  const moved = paint(grid(), 10, 5, 30, 16)
  assert.deepEqual(inspect(moved, 1440, 900).confirmed, original)
  assert.deepEqual(inspect(moved, 1440, 900).confirmed, [10 / GW, 5 / GH, 30 / GW, 16 / GH])
})

test('player aspect is measured in pixels instead of grid cells', () => {
  const cells = paint(grid(), 14, 8, 14, 16)
  assert.equal(findBox({ cells, gw: GW, gh: GH }), null)
  assert.equal(findBox({ cells, gw: GW, gh: GH, sourceWidth: 1800, sourceHeight: 720 })?.w, 14)
})

test('sameBox compares normalized edges within tolerance', () => {
  assert.equal(sameBox([0.1, 0.2, 0.5, 0.5], [0.12, 0.22, 0.48, 0.48]), true)
  assert.equal(sameBox([0.1, 0.2, 0.5, 0.5], [0.2, 0.2, 0.5, 0.5]), false)
  assert.equal(sameBox(null, [0, 0, 1, 1]), false)
})

test('overlapShare uses the smaller rectangle as denominator', () => {
  assert.equal(overlapShare([0, 0, 0.5, 0.5], [0.25, 0.25, 0.5, 0.5]), 0.25)
  assert.equal(overlapShare([0, 0, 1, 1], [0.2, 0.2, 0.2, 0.2]), 1)
  assert.equal(overlapShare([0, 0, 0, 0], [0, 0, 1, 1]), 0)
})

test('nextRelocation requires two stable detections before moving the crop', () => {
  const old = [0.08, 0.3, 0.45, 0.42]
  const moved = [0.2, 0.25, 0.45, 0.42]
  assert.deepEqual(nextRelocation({ detected: moved, confirmed: old, pending: null }), {
    confirmed: old, pending: moved, changed: false,
  })
  assert.deepEqual(nextRelocation({ detected: moved, confirmed: old, pending: moved }), {
    confirmed: moved, pending: null, changed: true,
  })
  assert.deepEqual(nextRelocation({ detected: old, confirmed: old, pending: moved }), {
    confirmed: old, pending: null, changed: false,
  })
  assert.deepEqual(nextRelocation({ detected: null, confirmed: old, pending: moved }), {
    confirmed: old, pending: null, changed: false,
  })
})
