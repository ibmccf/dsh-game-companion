/** The static clue scan's timing rule. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { MIN_SCAN_SEC, isScanDue, scanIntervalMs } from '../lib/scan.js'

test('0 disables the scan channel instead of scanning every frame', () => {
  assert.equal(scanIntervalMs(0), 0)
  assert.equal(isScanDue(1_000_000, 0, 0), false)
  assert.equal(isScanDue(1_000_000, 999_000, 0), false)
})

test('non-finite and negative values disable it too', () => {
  for (const value of [-5, Number.NaN, undefined, null, '']) {
    assert.equal(scanIntervalMs(value), 0, String(value))
  }
})

test('a small positive value is raised to the floor', () => {
  assert.equal(scanIntervalMs(1), MIN_SCAN_SEC * 1000)
  assert.equal(scanIntervalMs(20), 20_000)
})

test('the first scan runs immediately, then respects the period', () => {
  assert.equal(isScanDue(10_000, 0, 20), true)
  assert.equal(isScanDue(29_000, 10_000, 20), false)
  assert.equal(isScanDue(30_000, 10_000, 20), true)
  assert.equal(isScanDue(55_000, 10_000, 20), true)
})
