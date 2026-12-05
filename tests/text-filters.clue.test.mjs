/**
 * The clue-channel line filter, and the promise that the dialogue filter did not
 * move: the same line must still be "noise" for subtitles and only become a clue
 * when the puzzle mode asks for it.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { isClueLine, isFormatNoise, isHostUi } from '../lib/text-filters.js'

test('codes and short number rows are clue lines', () => {
  for (const line of ['2413', '1 2 3 4', '12-34', '二四一三', 'MMXX', '△□○', '3 △ □']) {
    assert.equal(isClueLine(line), true, line)
  }
})

test('dialogue containing numbers is not a clue line', () => {
  for (const line of ['密码是2413', '我在第 3 个房间', '不要回头', '嗯', ''] ) {
    assert.equal(isClueLine(line), false, line)
  }
})

test('the existing noise filter still drops what it dropped before', () => {
  // These are the watch-mode verdicts; the clue channel is additive.
  assert.equal(isFormatNoise('2413'), true)
  assert.equal(isFormatNoise('12:34'), true)
  assert.equal(isFormatNoise('1080P'), true)
  assert.equal(isFormatNoise('我不知道'), false)
  assert.equal(isHostUi('插件市场 · 盯屏'), true)
  assert.equal(isHostUi('这里有一把钥匙'), false)
})
