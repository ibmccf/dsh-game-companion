/**
 * captureRect guard: a fixed pixel crop is only valid for the window size it was
 * measured at. These cases cover the states the sampler can hit (window resized,
 * page layout changed, rect out of bounds) and the no-config case.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { describeSize, normalizeSize, parseRect, resolveCaptureRect } from '../lib/capture-rect.js'

const SIZE = { width: 1280, height: 765 }
const RECT = '100,120,900,500'

test('parseRect accepts only usable rectangles', () => {
  assert.deepEqual(parseRect(RECT), [100, 120, 900, 500])
  assert.deepEqual(parseRect(' 0 , 0 , 200 , 80 '), [0, 0, 200, 80])
  assert.equal(parseRect(''), null)
  assert.equal(parseRect(undefined), null)
  assert.equal(parseRect('100,120'), null)
  assert.equal(parseRect('-1,0,100,100'), null)
  assert.equal(parseRect('0,0,8,80'), null)
})

test('normalizeSize rejects nonsense', () => {
  assert.deepEqual(normalizeSize({ width: 1280.4, height: 765 }), { width: 1280, height: 765 })
  assert.equal(normalizeSize(null), null)
  assert.equal(normalizeSize({ width: 0, height: 100 }), null)
  assert.equal(describeSize({ width: 1280, height: 765 }), '1280x765')
  assert.equal(describeSize(null), '?')
})

test('no configured rect is not an error', () => {
  assert.deepEqual(resolveCaptureRect({ rectString: '', size: SIZE, anchor: null }), {
    rect: null,
    anchor: null,
    status: 'off',
    note: '',
  })
})

test('the first use anchors the rect to the current capture size', () => {
  const first = resolveCaptureRect({ rectString: RECT, size: SIZE, anchor: null })
  assert.equal(first.status, 'active')
  assert.deepEqual(first.rect, [100, 120, 900, 500])
  assert.deepEqual(first.anchor, SIZE)

  const second = resolveCaptureRect({ rectString: RECT, size: SIZE, anchor: first.anchor })
  assert.equal(second.status, 'active')
  assert.deepEqual(second.rect, [100, 120, 900, 500])
})

test('a resized window disables the crop instead of cropping the wrong slice', () => {
  const resized = resolveCaptureRect({
    rectString: RECT,
    size: { width: 1600, height: 900 },
    anchor: SIZE,
  })
  assert.equal(resized.status, 'stale-size')
  assert.equal(resized.rect, null)
  assert.deepEqual(resized.anchor, SIZE)
  assert.match(resized.note, /1280x765/)
  assert.match(resized.note, /1600x900/)
})

test('a few pixels of drift is tolerated', () => {
  const drift = resolveCaptureRect({
    rectString: RECT,
    size: { width: 1283, height: 767 },
    anchor: SIZE,
    tolerance: 4,
  })
  assert.equal(drift.status, 'active')
  assert.deepEqual(drift.rect, [100, 120, 900, 500])
})

test('a rect outside the window is refused even when the size matches', () => {
  const outside = resolveCaptureRect({
    rectString: '1200,700,400,200',
    size: SIZE,
    anchor: SIZE,
  })
  assert.equal(outside.status, 'out-of-bounds')
  assert.equal(outside.rect, null)
  assert.match(outside.note, /超出当前窗口/)
})

test('a rect outside the window on first use anchors nothing usable', () => {
  const first = resolveCaptureRect({ rectString: '1200,700,400,200', size: SIZE, anchor: null })
  assert.equal(first.status, 'out-of-bounds')
  assert.equal(first.rect, null)
  assert.deepEqual(first.anchor, SIZE)
})

test('without a known capture size the rect is kept but marked unverified', () => {
  const unknown = resolveCaptureRect({ rectString: RECT, size: null, anchor: null })
  assert.equal(unknown.status, 'unknown-size')
  assert.deepEqual(unknown.rect, [100, 120, 900, 500])
  assert.equal(unknown.anchor, null)
})
