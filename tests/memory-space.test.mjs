/** Per-video memory spaces derived from real browser window titles. */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  cleanMemorySpace,
  memorySpaceFromVideoTitle,
  normalizeVideoTitle,
} from '../lib/memory-space.js'

test('browser and site suffixes are removed from video titles', () => {
  assert.equal(normalizeVideoTitle('【游戏实况】第 3 期_哔哩哔哩_bilibili - Microsoft Edge'), '【游戏实况】第 3 期')
  assert.equal(normalizeVideoTitle('Episode 4 - 哔哩哔哩 - Google Chrome'), 'Episode 4')
  assert.equal(normalizeVideoTitle('A quiet room - YouTube'), 'A quiet room')
  assert.equal(normalizeVideoTitle('  A  quiet  room  '), 'A quiet room')
})

test('the same normalized title always maps to the same partition', () => {
  const a = memorySpaceFromVideoTitle('Episode 4_哔哩哔哩_bilibili - Microsoft Edge')
  const b = memorySpaceFromVideoTitle('Episode 4 - 哔哩哔哩 - Microsoft Edge')
  assert.equal(a, b)
  assert.match(a, /^episode_4_[a-f0-9]{8}$/)
})

test('different titles do not collide after truncation', () => {
  const prefix = '很长很长的视频标题'.repeat(20)
  const a = memorySpaceFromVideoTitle(prefix + '甲')
  const b = memorySpaceFromVideoTitle(prefix + '乙')
  assert.notEqual(a, b)
  assert.ok(a.length <= 41)
  assert.ok(b.length <= 41)
})

test('empty titles do not create a default video partition', () => {
  assert.equal(memorySpaceFromVideoTitle(''), '')
  assert.equal(memorySpaceFromVideoTitle('_哔哩哔哩_bilibili - Microsoft Edge'), '')
})

test('manual spaces are trimmed into one safe path segment', () => {
  assert.equal(cleanMemorySpace(' My Game / Run 1 '), 'my_game_run_1')
  assert.equal(cleanMemorySpace(''), 'default')
})
