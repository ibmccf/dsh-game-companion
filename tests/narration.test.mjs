import test from 'node:test'
import assert from 'node:assert/strict'

import { annotateLine, annotateLines, reportedSubject, splitSpeakerPrefix } from '../lib/narration.js'

test('a name-prefixed line carries its speaker', () => {
  assert.deepEqual(splitSpeakerPrefix('谜：诶我说老大'), { speaker: '谜', body: '诶我说老大' })
  assert.deepEqual(splitSpeakerPrefix('晚樱: 对不起'), { speaker: '晚樱', body: '对不起' })
  assert.equal(splitSpeakerPrefix('没有冒号的普通台词'), null)
  assert.equal(splitSpeakerPrefix('12:30 我们出发'), null)
})

test('a line about someone is not their own words', () => {
  assert.deepEqual(reportedSubject('阿姨的胳膊就被刺伤过一回…', ['阿姨']), { name: '阿姨', kind: 'possessive' })
  assert.deepEqual(reportedSubject('诺拉站在那两座墓碑前', ['诺拉']), { name: '诺拉', kind: 'action' })
  assert.equal(reportedSubject('今天我们来玩游戏', ['诺拉']), null)
  assert.equal(reportedSubject('诺拉，你不必内疚啦', ['诺拉']), null)
})

test('annotation marks direct speech, reports and unknown lines', () => {
  const cast = { castNames: ['阿姨', '诺拉'] }
  assert.equal(annotateLine('谜：诶我说老大', cast).mode, 'direct')
  assert.equal(annotateLine('阿姨的胳膊就被刺伤过一回…', cast).mode, 'reported')
  assert.equal(annotateLine('我们先走吧', cast).mode, 'unknown')
  assert.match(annotateLine('阿姨的胳膊就被刺伤过一回…', cast).text, /^\[第三人称·阿姨\]/u)
})

test('annotation respects the per-line budget and can be switched off', () => {
  const long = '这是一句很长的台词'.repeat(8)
  const out = annotateLine(long, { maxChars: 12 })
  assert.ok(out.text.length <= 14, out.text)
  assert.deepEqual(annotateLines(['甲：乙', '丙'], { annotate: false }), ['甲：乙', '丙'])
})

test('longer names win over a shorter prefix of the same string', () => {
  assert.equal(reportedSubject('晚樱妈妈的墓碑', ['晚樱', '晚樱妈妈']).name, '晚樱妈妈')
})
