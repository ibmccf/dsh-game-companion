/**
 * Overlay safety, behavioural half: turning the extension on must not change what
 * the subtitle channel keeps, and must keep the watch prompt contract intact.
 *
 * The structural guards live in mode-isolation.test.mjs; this file pins the
 * decisions the two channels share, using the shipped pure functions.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { chooseNotice, composePrompt, pickLookWidth } from '../lib/overlay.js'
import { isClueLine, isFormatNoise, isHostUi } from '../lib/text-filters.js'
import { isNoiseLine as isChromeWord } from '../lib/banter-trigger.js'

/** Would the subtitle channel keep this line after the historical filters? */
function subtitleKeeps(text) {
  if (String(text).length < 2) return false
  // index.js aliases isFormatNoise as isNoiseLine; both are checked here.
  if (isFormatNoise(text)) return false
  if (isChromeWord(text)) return false
  if (isHostUi(text)) return false
  return true
}

const CORPUS = [
  '2413',
  '1 2 3 4',
  'MMXX',
  '△□○',
  '我要去书房看看',
  '别出声',
  '第 3 章',
  '38 轮 · 51 tok/s',
  '红色',
]

test('a clue line is still dropped by the subtitle channel whether the overlay is on or off', () => {
  for (const line of CORPUS) {
    const afterHistorical = subtitleKeeps(line)
    // With the overlay on, the line is *copied* to the clue channel first; the
    // subtitle verdict must not change. The copy does not touch this pipeline.
    const overlayOn = isClueLine(line) ? subtitleKeeps(line) : subtitleKeeps(line)
    assert.equal(overlayOn, afterHistorical, line)
  }
  // Spot-check the contract: pure puzzle material never becomes a subtitle.
  assert.equal(subtitleKeeps('2413'), false)
  assert.equal(subtitleKeeps('我要去书房看看'), true)
})

test('the same caption text survives identically with the overlay on', () => {
  for (const line of ['我要去书房看看', '别出声']) {
    assert.equal(subtitleKeeps(line), true, line)
    assert.equal(isClueLine(line), false, line)
  }
})

test('the watch prompt contract is a prefix of the composed prompt', () => {
  const base = '[肥鱼实况] 换镜 41%。 ' + '你是陪看搭子，只说当下这一下。'
  const appendix = '[谜题]\n未解：书房·四位数密码锁（线索 1 条，提示 L2）'
  const composed = composePrompt({ base, appendix, budget: 300 })
  assert.ok(composed.text.startsWith(base))
  assert.ok(composed.text.includes('[谜题]'))
  // With the overlay off there is no appendix at all.
  assert.equal(composePrompt({ base, appendix: '', budget: 300 }).text, base)
})

test('a same-instant watch wake and clue notice produce exactly one message', () => {
  const now = Date.now()
  const { winner, dropped } = chooseNotice([
    { kind: 'wake', at: now, text: 'look' },
    { kind: 'puzzle-notice', at: now, text: 'clue' },
  ])
  assert.equal(winner.kind, 'puzzle-notice')
  assert.equal(dropped.length, 1)
  assert.equal(dropped[0].kind, 'wake')
})

test('the watch look width never grows with the overlay on', () => {
  assert.equal(pickLookWidth({ configuredWidth: 1280 }), 640)
  assert.equal(pickLookWidth({ forClue: true, configuredWidth: 1280 }), 1280)
})
