import test from 'node:test'
import assert from 'node:assert/strict'

import {
  RECT_LIMITS,
  intersectionOverUnion,
  parseFractionRect,
  validateCaptureRect,
} from '../lib/rect-fit.js'

test('parseFractionRect accepts a string, an array and both comma forms', () => {
  assert.deepEqual(parseFractionRect('0.14,0.28,0.73,0.45'), [0.14, 0.28, 0.73, 0.45])
  assert.deepEqual(parseFractionRect('0.14，0.28，0.73，0.45'), [0.14, 0.28, 0.73, 0.45])
  assert.deepEqual(parseFractionRect(' 0.1  0.2  0.5  0.5 '), [0.1, 0.2, 0.5, 0.5])
  assert.deepEqual(parseFractionRect([0.1, 0.2, 0.5, 0.5]), [0.1, 0.2, 0.5, 0.5])
})

test('parseFractionRect refuses anything that is not four finite numbers', () => {
  assert.equal(parseFractionRect('0.1,0.2,0.5'), null)
  assert.equal(parseFractionRect('a,b,c,d'), null)
  assert.equal(parseFractionRect(''), null)
  assert.equal(parseFractionRect(null), null)
  assert.equal(parseFractionRect([0.1, 0.2, 0.5, Number.NaN]), null)
})

test('intersectionOverUnion is ~1 for identical boxes and 0 for disjoint ones', () => {
  assert.ok(Math.abs(intersectionOverUnion([0.1, 0.1, 0.5, 0.5], [0.1, 0.1, 0.5, 0.5]) - 1) < 1e-9)
  assert.equal(intersectionOverUnion([0, 0, 0.2, 0.2], [0.8, 0.8, 0.2, 0.2]), 0)
  // 四分之一重叠：交集 0.1x0.1=0.01，并集 0.04+0.04-0.01=0.07 → 1/7
  assert.ok(Math.abs(intersectionOverUnion([0, 0, 0.2, 0.2], [0.1, 0.1, 0.2, 0.2]) - 1 / 7) < 1e-9)
})

test('intersectionOverUnion survives junk instead of throwing', () => {
  assert.equal(intersectionOverUnion(null, [0, 0, 1, 1]), 0)
  assert.equal(intersectionOverUnion([0, 0, 0, 0], [0, 0, 1, 1]), 0)
  assert.equal(intersectionOverUnion(['a', 'b', 'c', 'd'], [0, 0, 1, 1]), 0)
})

test('a plausible player rectangle is accepted and rounded', () => {
  const checked = validateCaptureRect({ rect: '0.14004,0.27996,0.73001,0.45002' })
  assert.equal(checked.ok, true)
  assert.deepEqual(checked.rect, [0.14, 0.28, 0.73, 0.45])
})

test('pixels are refused with a reason the model can act on', () => {
  const checked = validateCaptureRect({ rect: '180,320,940,580' })
  assert.equal(checked.ok, false)
  assert.equal(checked.reason, 'not-fractions')
})

test('each geometric rule has its own reject reason', () => {
  assert.equal(validateCaptureRect({ rect: '0.1,0.1' }).reason, 'bad-rect')
  assert.equal(validateCaptureRect({ rect: '0.0,0.0,0.4,0.4', limits: { minArea: 0.5 } }).reason, 'too-small')
  assert.equal(validateCaptureRect({ rect: '0.0,0.0,0.99,0.99' }).reason, 'too-large')
  // 窄高
  assert.equal(validateCaptureRect({ rect: '0.4,0.0,0.2,0.9' }).reason, 'too-tall')
  // 扁宽
  assert.equal(validateCaptureRect({ rect: '0.0,0.4,0.99,0.2' }).reason, 'too-wide')
  // 出界
  assert.equal(validateCaptureRect({ rect: '0.5,0.5,0.6,0.4' }).reason, 'out-of-bounds')
  assert.equal(validateCaptureRect({ rect: '0.1,0.1,0.4,-0.1' }).reason, 'bad-size')
})

test('a nearly identical box is jitter, not an update', () => {
  const current = [0.14, 0.28, 0.73, 0.45]
  const checked = validateCaptureRect({ rect: '0.145,0.283,0.728,0.448', current })
  assert.equal(checked.ok, false)
  assert.equal(checked.reason, 'jitter')
  assert.deepEqual(checked.rect, current)
})

test('a box that genuinely moved is accepted', () => {
  const current = [0.14, 0.28, 0.73, 0.45]
  const checked = validateCaptureRect({ rect: '0.02,0.30,0.90,0.42', current })
  assert.equal(checked.ok, true)
})

test('limits can be overridden per call and fall back to the defaults', () => {
  assert.equal(RECT_LIMITS.minIoU, 0.85)
  // 放宽抖动阈值后，同一组框可以写进去
  const checked = validateCaptureRect({
    rect: '0.145,0.283,0.728,0.448',
    current: [0.14, 0.28, 0.73, 0.45],
    limits: { minIoU: 0.99 },
  })
  assert.equal(checked.ok, true)
  // 非法 limits 回落到默认值，而不是让整个校验失效
  const junk = validateCaptureRect({ rect: '0.14,0.28,0.73,0.45', limits: { minArea: 'x', maxArea: null } })
  assert.equal(junk.ok, true)
})
