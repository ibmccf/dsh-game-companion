import test from 'node:test'
import assert from 'node:assert/strict'

import { formatSpeechBlock, sourceTag } from '../lib/wake-input.js'

test('every captured line carries its channel as a source tag', () => {
  assert.equal(sourceTag('game'), '[游戏]')
  assert.equal(sourceTag('desktop'), '[桌面]')
  assert.equal(sourceTag('player'), '[玩家]')
  assert.equal(sourceTag(''), '')
  assert.equal(sourceTag(undefined), '')
  // 大小写与空白不该让一句桌面回环的台词被标成别的通道。
  assert.equal(sourceTag(' DESKTOP '), '[桌面]')

  const block = formatSpeechBlock([
    { clock: '02:32:31', text: '是唐小姐吗', channel: 'game' },
    { clock: '02:32:34', text: '之前一直都是邮件联络', channel: 'desktop' },
  ])
  assert.equal(block, '【语音】\n最近语音：[02:32:31][游戏]是唐小姐吗 / [02:32:34][桌面]之前一直都是邮件联络。\n【/语音】\n')
})

test('a line without a channel keeps the old shape (no invented source)', () => {
  assert.equal(formatSpeechBlock([{ text: '你好' }]), '【语音】\n最近语音：你好。\n【/语音】\n')
})

test('a line about a character is marked as a report', () => {
  const block = formatSpeechBlock(
    [{ clock: '03:40:21', text: '阿姨的胳膊就被刺伤过一回…' }],
    { names: ['阿姨', '诺拉'] },
  )
  assert.match(block, /\[第三人称·阿姨\]/u)
})

test('a plain line is untouched when no cast is known', () => {
  const block = formatSpeechBlock([{ clock: '03:40:21', text: '阿姨的胳膊就被刺伤过一回…' }])
  assert.doesNotMatch(block, /第三人称/u)
})

test('the report mark does not break the block markers', () => {
  const block = formatSpeechBlock([{ text: '诺拉站在【/语音】墓碑前' }], { names: ['诺拉'] })
  assert.equal((block.match(/【\/语音】/g) || []).length, 1)
  assert.match(block, /［语音］/u)
})
