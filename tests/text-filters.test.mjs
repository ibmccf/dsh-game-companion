/**
 * The line filter that decides what counts as story text.
 *
 * Two failure directions matter, and they cost different things: chrome that
 * leaks in becomes a "字幕" the model quotes back at the player, while a story
 * line that gets dropped simply disappears from the timeline. That asymmetry is
 * why the filter is conservative — these cases pin both sides.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { NOISE_LINE_RES, isFormatNoise, isHostUi } from '../lib/text-filters.js'

test('shapes no dialogue can take are format noise', () => {
  for (const line of ['1080P', '720p', 'https://example.com/x', '00:29', '12:30:45', '  ', '---']) {
    assert.equal(isFormatNoise(line), true, line)
  }
})

test('real lines are not format noise, even when they contain digits', () => {
  for (const line of ['我有三件事要说', '第 3 章 灰色的果实', '2026 年见', '工位旁边有人']) {
    assert.equal(isFormatNoise(line), false, line)
  }
})

test('the host own interface is never subtitle text', () => {
  for (const line of ['DSH 侧边栏', '盯屏已开启', 'default-workspace', '缓存命中 98%', '费用明细']) {
    assert.equal(isHostUi(line), true, line)
  }
  for (const line of ['我把委托放在抽屉里了', '你终于回来了', '这里的空气…']) {
    assert.equal(isHostUi(line), false, line)
  }
})

test('the regex list is exported so the bench measures the same one', () => {
  assert.ok(Array.isArray(NOISE_LINE_RES))
  assert.ok(NOISE_LINE_RES.every((item) => item instanceof RegExp))
})

test('a story line mentioning a chrome word survives the format filter', () => {
  // The exact-match chrome list lives in banter-trigger; this filter only drops
  // pure shapes, so these must pass through here.
  assert.equal(isFormatNoise('他说回复就在抽屉里'), false)
  assert.equal(isFormatNoise('保存这个名字的人是谁'), false)
})
