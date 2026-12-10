/** Scene-aware companion policy. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { classifyScene, isCreditsText, isMenuText } from '../lib/scene-style.js'

test('credits and menus silence both wake and banter', () => {
  for (const text of ['字幕志愿者 示例甲', '谢谢观看', '制作名单', '保存游戏', '设置选项']) {
    const scene = classifyScene({ text })
    assert.equal(scene.suppressWake, true, text)
    assert.equal(scene.allowBanter, false, text)
  }
  assert.equal(isCreditsText('字幕志愿者 示例甲'), true)
  assert.equal(isMenuText('保存游戏'), true)
})

test('scare scenes are silent and never funny', () => {
  const scene = classifyScene({ text: '尖叫', audio: 'Scream', scare: true })
  assert.equal(scene.kind, 'scare')
  assert.equal(scene.suppressWake, true)
  assert.equal(scene.allowBanter, false)
  assert.match(scene.style, /不要吐槽/)
})

test('revelations stay serious and suppress banter', () => {
  const scene = classifyScene({ text: '原来两个世界各死了一个人' })
  assert.equal(scene.kind, 'revelation')
  assert.equal(scene.suppressWake, false)
  assert.equal(scene.allowBanter, false)
  assert.match(scene.style, /不要玩梗/)
  assert.match(scene.style, /不要用（尬）/)
})

test('ordinary dialogue keeps banter but limits the awkward tag', () => {
  const scene = classifyScene({ text: '今天我们来玩游戏' })
  assert.equal(scene.kind, 'dialogue')
  assert.equal(scene.allowBanter, true)
  assert.match(scene.style, /三分之一/)
})
