/**
 * Emotion tags: the text must survive intact, and only whitelisted tags may
 * disappear into an animation.
 */

import assert from 'node:assert/strict'
import test from 'node:test'

import { IDLE_ANIMATIONS, TAG_ANIMATIONS, TAG_HINT, splitTag } from '../lib/pet-tag.js'

test('a whitelisted tag is stripped and mapped', () => {
  assert.deepEqual(splitTag('🐟 他笑着说会死掉（吓）'), {
    text: '🐟 他笑着说会死掉',
    anim: '被吓一跳',
    tag: '吓',
  })
})

test('ASCII brackets work too', () => {
  assert.equal(splitTag('有点困(困)').anim, '哈欠连天')
})

test('an unknown parenthetical stays in the text', () => {
  const result = splitTag('他说（笑）')
  assert.equal(result.anim, null)
  assert.equal(result.text, '他说（笑）')
})

test('parentheses in the middle are not touched', () => {
  const result = splitTag('（吓）前面的话后面还有')
  assert.equal(result.anim, null)
  assert.equal(result.text, '（吓）前面的话后面还有')
})

test('plain text is returned unchanged', () => {
  assert.deepEqual(splitTag('没有标记的一句'), { text: '没有标记的一句', anim: null, tag: null })
  assert.deepEqual(splitTag(''), { text: '', anim: null, tag: null })
  assert.deepEqual(splitTag(undefined), { text: '', anim: null, tag: null })
})

test('a tag followed by sentence punctuation is still stripped', () => {
  // 2026-12-07 《黑暗小红帽》: the model wrote 「……（疑）。」 and the pet's TTS
  // read 「疑」 aloud (the transcript recorded 「咦?」). The full stop stays, the
  // tag disappears, and the animation still fires.
  const result = splitTag('🐟 一圈树桩围过来，这片林子像被人剃过一遍（疑）。')
  assert.deepEqual(result, {
    text: '🐟 一圈树桩围过来，这片林子像被人剃过一遍。',
    anim: '东张西望',
    tag: '疑',
  })
  assert.equal(splitTag('有点怕（吓）！').text, '有点怕！')
  assert.equal(splitTag('他睡着了(困)…').text, '他睡着了…')
})

test('every whitelisted tag maps to a real animation name', () => {
  for (const [tag, anim] of Object.entries(TAG_ANIMATIONS)) {
    assert.equal(typeof anim, 'string')
    assert.ok(anim.length > 0)
    assert.equal(splitTag('尾巴（' + tag + '）').anim, anim)
  }
  assert.ok(Object.keys(TAG_ANIMATIONS).length <= 8, 'keep the set small')
  assert.ok(IDLE_ANIMATIONS.length >= 1)
})

test('the prompt hint lists exactly the whitelist', () => {
  for (const tag of Object.keys(TAG_ANIMATIONS)) assert.ok(TAG_HINT.includes(tag))
})
