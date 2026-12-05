/** Debrief parsing must never mix model instructions into game evidence. */

import assert from 'node:assert/strict'
import test from 'node:test'

import { describeItem, parseWake } from '../tools/debrief.mjs'

test('wake audio stops before the companion instruction', () => {
  const prompt = '[记忆]\n前情：测试\n[肥鱼实况] 局部变化 29.5%；音频：安静/悬念。你是坐在玩家旁边的看剧搭子，不是解说员。只说当下这一下的反应：一句话，15~45字，最多45字（本条消息已附图，直接看）'
  const parsed = parseWake(prompt)
  assert.equal(parsed.audio, '安静/悬念')
  assert.equal(parsed.speech, '')
  assert.doesNotMatch(parsed.audio, /你是坐在玩家旁边/)
})

test('recent speech stops before the wake instruction', () => {
  const prompt = '[肥鱼实况] 局部变化 20.8%；音频：安静；语音 2 句。最近语音：[18:26:54] 腳步繩 哇氣 什麼動靜 / [18:27:01] 這個寶貝寶貝。你是坐在玩家旁边的看剧搭子，不是解说员。只说当下这一下的反应'
  const parsed = parseWake(prompt)
  assert.equal(parsed.speech, '[18:26:54] 腳步繩 哇氣 什麼動靜 / [18:27:01] 這個寶貝寶貝')
  assert.doesNotMatch(parsed.speech, /你是坐在玩家旁边/)
})

test('banter speech stops before the banter instruction', () => {
  const prompt = '[肥鱼实况·吐槽] 最近 30 秒的台词（带时间码）：[18:25:26] 我们来玩游戏 / [18:25:44] 那个实况我还没有看呢。前后若出现矛盾、预期落空或吹牛被打脸，优先吐这个反差。用一句吐槽回应，40 字以内'
  const parsed = parseWake(prompt)
  assert.equal(parsed.speech, '[18:25:26] 我们来玩游戏 / [18:25:44] 那个实况我还没有看呢')
  assert.doesNotMatch(parsed.speech, /前后若出现矛盾/)
})

test('describeItem gist contains only recorded game text', () => {
  const item = describeItem({
    kind: 'wake',
    change: 20,
    reply: '🐟 测试',
    screen: '',
    audio: '安静/悬念。你是坐在玩家旁边的看剧搭子',
    speech: '[18:25:26] 我们来玩游戏。前后若出现矛盾，优先吐这个反差',
  })
  assert.equal(item.gist, '[18:25:26] 我们来玩游戏。')
  assert.doesNotMatch(item.gist, /前后若出现矛盾|你是坐在玩家旁边/)
})

test('image-only moments are labelled as visual/CG instead of idle', () => {
  const item = describeItem({
    kind: 'wake',
    change: 12,
    reply: '🐟 测试',
    screen: '',
    audio: '安静',
    speech: '',
    frame: 'images/01.png',
  })
  assert.equal(item.type, '画面/CG')
})
