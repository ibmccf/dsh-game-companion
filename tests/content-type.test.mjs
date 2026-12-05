/**
 * Content types: classification, and revisions that cannot be silent.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  CONTENT_TYPES,
  classifyContent,
  contentTypeLabel,
  formatContentDigest,
  normalizeClassification,
  revise,
} from '../lib/content-type.js'

test('unambiguous evidence wins over soft evidence', () => {
  assert.equal(classifyContent({ debug: true, menu: true }).contentType, 'debug')
  assert.equal(classifyContent({ credits: true }).contentType, 'credits')
  assert.equal(classifyContent({ menu: true }).contentType, 'bonus_menu')
  assert.equal(classifyContent({ bonus: true }).contentType, 'bonus')
  assert.equal(classifyContent({ fourthWall: true }).contentType, 'easter_egg')
  assert.equal(classifyContent({}).contentType, 'main_story')
})

test('confidence drops for softer evidence', () => {
  assert.ok(classifyContent({ menu: true }).confidence > classifyContent({ bonus: true }).confidence)
  assert.ok(classifyContent({ bonus: true }).confidence > classifyContent({}).confidence)
})

test('evidence ids ride along and are deduped', () => {
  const result = classifyContent({ menu: true, evidence: ['ev_1', 'ev_1', 'ev_2'] })
  assert.deepEqual(result.evidence, ['ev_1', 'ev_2'])
})

test('a record needs a room id', () => {
  assert.equal(normalizeClassification({}), null)
  const record = normalizeClassification({ roomId: 'room_x', contentType: 'bonus_menu', confidence: 2 })
  assert.equal(record.contentType, 'bonus_menu')
  assert.equal(record.confidence, 1)
})

test('revise writes history when the type changes — the 特典房间 case', () => {
  const first = revise(null, { roomId: 'bonus_room', name: '特典房间', ...classifyContent({ fourthWall: true, evidence: ['ev_480'] }) }, 1000)
  assert.equal(first.changed, false)
  assert.equal(first.record.contentType, 'easter_egg')

  const second = revise(first.record, { roomId: 'bonus_room', name: '特典房间', ...classifyContent({ menu: true, evidence: ['ev_501', 'ev_502'] }) }, 2000)
  assert.equal(second.changed, true)
  assert.equal(second.from, 'easter_egg')
  assert.equal(second.record.contentType, 'bonus_menu')
  assert.equal(second.record.history.length, 1)
  assert.equal(second.record.history[0].contentType, 'easter_egg')
  assert.deepEqual(second.record.history[0].evidence, ['ev_480'])
})

test('re-classifying to the same type does not write history', () => {
  const first = revise(null, { roomId: 'room_a', ...classifyContent({ menu: true }) })
  const same = revise(first.record, { roomId: 'room_a', ...classifyContent({ menu: true, evidence: ['ev_9'] }) })
  assert.equal(same.changed, false)
  assert.equal(same.record.history.length, 0)
  assert.deepEqual(same.record.evidence, ['ev_9'])
})

test('digest labels the types and flags low confidence', () => {
  const records = [
    normalizeClassification({ roomId: 'r1', name: '书房', contentType: 'main_story', confidence: 0.5 }),
    normalizeClassification({ roomId: 'r2', name: '特典房间', contentType: 'bonus_menu', confidence: 0.9 }),
  ]
  const digest = formatContentDigest(records)
  assert.match(digest, /书房：主线（待确认）/)
  assert.match(digest, /特典房间：特典菜单/)
  assert.equal(formatContentDigest([]), '')
  assert.equal(CONTENT_TYPES.length, 6)
  assert.equal(contentTypeLabel('easter_egg'), '彩蛋')
})
