/**
 * captureRect guard.
 *
 * The player moves and resizes the window while playing, so the crop has to be
 * position-independent: a fraction is recomputed per frame, and a pixel rect is
 * scaled by the size ratio instead of being dropped when the window changes.
 * These cases cover both forms, the resize path, the unusable results and the
 * no-config case.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { describeSize, normalizeSize, parseRect, parseRectSpec, resolveCaptureRect } from '../lib/capture-rect.js'

const SIZE = { width: 1280, height: 765 }
const RECT = '100,120,900,500'
const FRACTION = '0.078,0.329,0.442,0.421'

test('parseRect accepts only usable rectangles', () => {
  assert.deepEqual(parseRect(RECT), [100, 120, 900, 500])
  assert.deepEqual(parseRect(' 0 , 0 , 200 , 80 '), [0, 0, 200, 80])
  assert.deepEqual(parseRect(FRACTION), [0.078, 0.329, 0.442, 0.421])
  assert.deepEqual(parseRect('0,0,1,1'), [0, 0, 1, 1])
  assert.equal(parseRect(''), null)
  assert.equal(parseRect(undefined), null)
  assert.equal(parseRect('100,120'), null)
  assert.equal(parseRect('-1,0,100,100'), null)
  assert.equal(parseRect('0,0,8,80'), null)
  assert.equal(parseRect('0.1,0.1,0,0.2'), null)
  assert.equal(parseRect('0.5,0.5,0.6,0.6'), null)
  assert.equal(parseRect('2,0,0.5,0.5'), null)
})

test('the rect form is decided by the values, not by the caller', () => {
  assert.equal(parseRectSpec(RECT).mode, 'absolute')
  assert.equal(parseRectSpec(FRACTION).mode, 'fraction')
  // Too small to be a pixel crop: the only sensible reading is the whole frame.
  assert.equal(parseRectSpec('0,0,1,1').mode, 'fraction')
  assert.deepEqual(parseRectSpec(FRACTION).values, [0.078, 0.329, 0.442, 0.421])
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

test('the first use anchors a pixel rect to the current capture size', () => {
  const first = resolveCaptureRect({ rectString: RECT, size: SIZE, anchor: null })
  assert.equal(first.status, 'active')
  assert.deepEqual(first.rect, [100, 120, 900, 500])
  assert.deepEqual(first.anchor, SIZE)

  const second = resolveCaptureRect({ rectString: RECT, size: SIZE, anchor: first.anchor })
  assert.equal(second.status, 'active')
  assert.deepEqual(second.rect, [100, 120, 900, 500])
  assert.equal(second.scaled, undefined)
})

test('a resized window rescales a pixel rect instead of dropping it', () => {
  const resized = resolveCaptureRect({
    rectString: RECT,
    size: { width: 1600, height: 900 },
    anchor: SIZE,
  })
  assert.equal(resized.status, 'active')
  assert.equal(resized.scaled, true)
  // 100*1.25, 120*900/765, 900*1.25, 500*900/765
  assert.deepEqual(resized.rect, [125, 141, 1125, 588])
  assert.match(resized.note, /1280x765/)
  assert.match(resized.note, /1600x900/)
  // The anchor stays the size the configured numbers were measured at, so the
  // next call scales from the same reference instead of compounding.
  assert.deepEqual(resized.anchor, SIZE)
})

test('rescaled pixel rects are stable across repeated calls', () => {
  const first = resolveCaptureRect({ rectString: RECT, size: { width: 1600, height: 900 }, anchor: SIZE })
  const again = resolveCaptureRect({ rectString: RECT, size: { width: 1600, height: 900 }, anchor: first.anchor })
  assert.deepEqual(again.rect, first.rect)
  assert.equal(again.scaled, true)
})

test('a fraction follows the window without an anchor', () => {
  const small = resolveCaptureRect({ rectString: FRACTION, size: SIZE, anchor: null })
  assert.equal(small.status, 'active')
  assert.deepEqual(small.rect, [100, 252, 566, 322])
  assert.equal(small.anchor, null)
  assert.equal(small.scaled, undefined)

  const large = resolveCaptureRect({ rectString: FRACTION, size: { width: 1920, height: 1080 }, anchor: null })
  assert.deepEqual(large.rect, [150, 355, 849, 455])
})

test('a fraction never goes stale, whatever the anchor says', () => {
  const drifted = resolveCaptureRect({ rectString: FRACTION, size: { width: 1600, height: 950 }, anchor: SIZE })
  assert.equal(drifted.status, 'active')
  assert.equal(drifted.note, '')
})

test('0,0,1,1 is the whole frame', () => {
  const whole = resolveCaptureRect({ rectString: '0,0,1,1', size: { width: 800, height: 600 }, anchor: null })
  assert.deepEqual(whole.rect, [0, 0, 800, 600])
})

test('a fraction that rounds to nothing is refused', () => {
  const tiny = resolveCaptureRect({ rectString: '0.01,0.01,0.01,0.01', size: { width: 320, height: 240 }, anchor: null })
  assert.equal(tiny.status, 'out-of-bounds')
  assert.equal(tiny.rect, null)
  assert.match(tiny.note, /太小/)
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

test('a rect outside the window on first use is never anchored', () => {
  const first = resolveCaptureRect({ rectString: '1200,700,400,200', size: SIZE, anchor: null })
  assert.equal(first.status, 'out-of-bounds')
  assert.equal(first.rect, null)
  // A rect that never fit has no measurement reference: anchoring it here would
  // let a later resize clamp it into a plausible-looking wrong crop.
  assert.equal(first.anchor, null)
})

test('without a known capture size a pixel rect is kept but marked unverified', () => {
  const unknown = resolveCaptureRect({ rectString: RECT, size: null, anchor: null })
  assert.equal(unknown.status, 'unknown-size')
  assert.deepEqual(unknown.rect, [100, 120, 900, 500])
  assert.equal(unknown.anchor, null)
})

test('without a known capture size a fraction has nothing to measure against', () => {
  const unknown = resolveCaptureRect({ rectString: FRACTION, size: null, anchor: null })
  assert.equal(unknown.status, 'unknown-size')
  assert.equal(unknown.rect, null)
})
