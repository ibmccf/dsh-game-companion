/** Key revelations stay in the digest even when newer ordinary events arrive. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { appendEvent, formatDigest, normalizeEvent } from '../lib/memory.js'

test('normalizeEvent preserves key importance', () => {
  assert.equal(normalizeEvent({ summary: '原来两个世界各死了一个人', importance: 'key' }).importance, 'key')
  assert.equal(normalizeEvent({ summary: '普通事件' }).importance, 'normal')
})

test('a key revelation is not pushed out by newer small talk', () => {
  const events = [
    { at: 1, summary: '原来两个世界各死了一个人', importance: 'key', layer: 'observation', known: true },
    { at: 2, summary: '主播去厨房找吃的', layer: 'observation', known: true },
    { at: 3, summary: '主播检查了背包', layer: 'observation', known: true },
    { at: 4, summary: '主播又看了一遍电话', layer: 'observation', known: true },
    { at: 5, summary: '主播退出房间', layer: 'observation', known: true },
  ]
  const digest = formatDigest({ events }, { budget: 300 })
  assert.match(digest, /两个世界各死了一个人/)
})

test('a repeated event can be upgraded to a key revelation', () => {
  const first = appendEvent([], { summary: '两个世界各死了一个人', layer: 'observation' }, 1)
  const second = appendEvent(first.events, { summary: '两个世界各死了一个人', layer: 'observation', importance: 'key' }, 2)
  assert.equal(second.updated, true)
  assert.equal(second.events[0].importance, 'key')
})
