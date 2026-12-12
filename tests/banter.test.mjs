/**
 * The banter message shape. These assertions pin the contract the model sees, not
 * cosmetics: the marker rule must survive a custom instruction, the "do not
 * repeat" list must stay bounded, and an empty custom instruction must fall back
 * to the built-in one instead of sending a bare head.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  AVOID_LIMIT,
  DEFAULT_BANTER_INSTRUCTION,
  MATERIAL_LIMIT,
  composeBanterMessage,
} from '../lib/banter.js'

const material = '[00:29:21] 艾尔希：喂喂 / [00:29:26] 欧文：谢谢我们的小欧文啦'

test('default message carries head, material, instruction and marker rule', () => {
  const text = composeBanterMessage({ windowSec: 30, material })
  assert.ok(text.startsWith('[肥鱼实况·吐槽] 最近 30 秒的台词（带时间码）：'))
  assert.ok(text.includes('[00:29:21] 艾尔希：喂喂'))
  assert.ok(text.includes(DEFAULT_BANTER_INSTRUCTION))
  assert.ok(text.endsWith('（把这句话以 🐟 开头。）'))
})

test('all replies mode can omit the marker instruction', () => {
  const text = composeBanterMessage({ windowSec: 30, material, marker: '' })
  assert.ok(text.endsWith(DEFAULT_BANTER_INSTRUCTION))
})

test('no history means no "do not repeat" clause', () => {
  const text = composeBanterMessage({ windowSec: 30, material, avoided: [] })
  assert.equal(text.includes('你刚说过'), false)
})

test('previous remarks are quoted and bounded', () => {
  const avoided = ['一', '二', '三', '四', '五', '六', '七']
  const text = composeBanterMessage({ windowSec: 30, material, avoided })
  assert.ok(text.includes('你刚说过：三 / 四 / 五 / 六 / 七'))
  assert.equal(text.includes('一 /'), false)
  assert.equal(text.split('/').length >= AVOID_LIMIT, true)
})

test('a single long remark is cut, not quoted whole', () => {
  const long = '很'.repeat(120)
  const text = composeBanterMessage({ windowSec: 30, material, avoided: [long] })
  assert.ok(text.includes('很'.repeat(40)))
  assert.equal(text.includes('很'.repeat(41)), false)
})

test('a custom instruction replaces the default but keeps the marker rule', () => {
  const text = composeBanterMessage({
    windowSec: 15,
    material,
    instruction: '用两三句话损我，六十字以内。',
  })
  assert.ok(text.includes('用两三句话损我，六十字以内。'))
  assert.equal(text.includes(DEFAULT_BANTER_INSTRUCTION), false)
  assert.ok(text.endsWith('（把这句话以 🐟 开头。）'))
})

test('an empty custom instruction falls back to the default', () => {
  for (const instruction of ['', '   ', undefined, null]) {
    const text = composeBanterMessage({ windowSec: 30, material, instruction })
    assert.ok(text.includes(DEFAULT_BANTER_INSTRUCTION))
  }
})

test('the material is trimmed to the limit', () => {
  const text = composeBanterMessage({ windowSec: 30, material: '长'.repeat(MATERIAL_LIMIT + 50) })
  assert.ok(text.includes('长'.repeat(MATERIAL_LIMIT)))
  assert.equal(text.includes('长'.repeat(MATERIAL_LIMIT + 1)), false)
})

test('extra text is appended after the marker rule', () => {
  const text = composeBanterMessage({ windowSec: 30, material, extra: '（句尾可加 吓/困。）' })
  assert.ok(text.endsWith('（句尾可加 吓/困。）'))
  assert.ok(text.lastIndexOf('（把这句话以 🐟 开头。）') < text.length)
})
