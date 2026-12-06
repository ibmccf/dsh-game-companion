/** Notice ledger: one wake pairs with exactly one reply. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { createDeliveryLedger } from '../lib/delivery-ledger.js'

test('a staged notice is claimed once by its message id', () => {
  const ledger = createDeliveryLedger()
  ledger.stage('m-1', { beatId: 'b-1' })
  assert.deepEqual(ledger.take('m-1'), { beatId: 'b-1' })
  assert.equal(ledger.take('m-1'), null, 'a second claim must not pair another reply')
  assert.equal(ledger.size(), 0)
})

test('an unknown or empty id never claims a notice', () => {
  const ledger = createDeliveryLedger()
  ledger.stage('m-1', { beatId: 'b-1' })
  assert.equal(ledger.take('m-2'), null)
  assert.equal(ledger.take(''), null)
  assert.equal(ledger.size(), 1)
})

test('the oldest unclaimed notice is evicted at the cap', () => {
  const ledger = createDeliveryLedger({ limit: 2 })
  ledger.stage('m-1', { beatId: 'b-1' })
  ledger.stage('m-2', { beatId: 'b-2' })
  ledger.stage('m-3', { beatId: 'b-3' })
  assert.equal(ledger.take('m-1'), null)
  assert.deepEqual(ledger.take('m-2'), { beatId: 'b-2' })
  assert.deepEqual(ledger.take('m-3'), { beatId: 'b-3' })
})

test('dropping a notice that left the inbox also prevents pairing', () => {
  const ledger = createDeliveryLedger()
  ledger.stage('m-1', { beatId: 'b-1' })
  assert.equal(ledger.drop('m-1'), true)
  assert.equal(ledger.take('m-1'), null)
  ledger.stage('m-2', { beatId: 'b-2' })
  ledger.clear()
  assert.equal(ledger.take('m-2'), null)
})

test('ids are listed for diagnostics without claiming them', () => {
  const ledger = createDeliveryLedger()
  ledger.stage('m-1', { beatId: 'b-1' })
  ledger.stage('m-2', { beatId: 'b-2' })
  assert.deepEqual(ledger.ids(), ['m-1', 'm-2'])
  assert.equal(ledger.size(), 2)
})
