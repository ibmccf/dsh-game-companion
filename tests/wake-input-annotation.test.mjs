import test from 'node:test'
import assert from 'node:assert/strict'

import { formatSpeechBlock } from '../lib/wake-input.js'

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
