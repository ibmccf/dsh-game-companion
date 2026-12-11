/** Pet output contract: one glance, no prompt leakage, grapheme-safe. */

import assert from 'node:assert/strict'
import test from 'node:test'

import {
  PET_LINE_CAP,
  PET_PUZZLE_CAP,
  PET_SPEAK_MIN_GAP_MS,
  graphemeLength,
  leakReason,
  preparePetText,
  shapePetLine,
  speechPlan,
} from '../lib/pet-contract.js'

test('a line inside the cap passes untouched', () => {
  const shaped = shapePetLine('契约第三条等于没写上限。')
  assert.equal(shaped.ok, true)
  assert.equal(shaped.text, '契约第三条等于没写上限。')
  assert.ok(shaped.chars <= PET_LINE_CAP)
})

test('a long line is shortened to the cap and keeps the ellipsis inside it', () => {
  const raw = '这是一段反复重复始终没有句号而且明显超过桌宠显示上限的中文文本'.repeat(4)
  const shaped = shapePetLine(raw, { limit: 28 })
  assert.equal(shaped.ok, true)
  assert.ok(shaped.chars <= 28, 'chars=' + shaped.chars)
  assert.ok(shaped.text.endsWith('…'))
})

test('a complete sentence inside the budget wins over a hard cut', () => {
  const shaped = shapePetLine('第一句很短。第二句开始讲另一件事而且拖得很长很长很长很长很长很长。', { limit: 28 })
  assert.equal(shaped.ok, true)
  assert.equal(shaped.text, '第一句很短。')
})

test('emoji and joined glyphs count as one visible character', () => {
  assert.equal(graphemeLength('👨‍👩‍👧‍👦'), 1)
  const shaped = shapePetLine('🐟'.repeat(30), { limit: 28 })
  assert.equal(shaped.ok, true)
  assert.ok(shaped.chars <= 28)
})

test('a reply that echoes a prompt is rejected before any truncation', () => {
  const raw = '背包里只有地图、涂鸦画和一个空喷壶，格子左上还各标着“1”。 user[肥鱼实况] 局部变化 11.7%；你是坐在玩家旁边的实况搭子'
  const shaped = shapePetLine(raw)
  assert.equal(shaped.ok, false)
  assert.equal(shaped.reason, 'role-header')
  assert.equal(leakReason('【解谜扩展·叠加在陪看上】'), 'prompt-template')
})

test('markdown and line breaks collapse to one line', () => {
  const shaped = shapePetLine('**好**的下场')
  assert.equal(shaped.ok, true)
  assert.equal(shaped.text, '好的下场')
  assert.equal(shapePetLine('```text\n只有代码\n```').ok, false)
})

test('puzzle cap is wider than the normal cap', () => {
  assert.ok(PET_PUZZLE_CAP > PET_LINE_CAP)
  const raw = '黄色一列还差两格，绿色一列已经填满，红色一列只差中间那一格了'
  const shaped = shapePetLine(raw, { limit: PET_PUZZLE_CAP })
  assert.equal(shaped.ok, true)
  assert.ok(shaped.chars <= PET_PUZZLE_CAP)
})

test('speech is spaced out and skipped while the provider backs off', () => {
  assert.equal(speechPlan({ wanted: false, now: 20_000 }).speak, false)
  assert.equal(speechPlan({ wanted: true, now: 20_000, lastSpokenAt: 0 }).speak, true)
  const spacing = speechPlan({ wanted: true, now: 20_000, lastSpokenAt: 20_000 - PET_SPEAK_MIN_GAP_MS + 1 })
  assert.equal(spacing.speak, false)
  assert.equal(spacing.reason, 'spacing')
  const backoff = speechPlan({ wanted: true, now: 20_000, backoffUntil: 30_000 })
  assert.equal(backoff.speak, false)
  assert.equal(backoff.reason, 'backoff')
})


test('internal state never reaches the bubble', () => {
  // 2026-12-08: 「这条「白」OCR 只到 0.73」「已记进线索本」两句话被玩家看到了。
  assert.equal(leakReason('这条「白」OCR 只到 0.73'), 'internal-state')
  assert.equal(leakReason('二〇〇六年十月已记进线索本'), 'internal-state')
  assert.equal(leakReason('置信度不够，先别写'), 'internal-state')
  assert.equal(leakReason('证据 ev_000396 支持这句'), 'internal-state')
})

test('player-initiated answers may name internal state; prompt leaks still do not pass', () => {
  const answer = '记录在决策日志里，OCR 那条置信度不够所以没写进线索本。'
  assert.equal(leakReason(answer, { allowInternalState: true }), '')
  assert.equal(preparePetText(answer, { allowInternalState: true }).ok, true)
  assert.equal(preparePetText(answer).ok, false)
  // 放行只覆盖 internal-state 一类：角色头与提示词模板仍整段拒绝。
  assert.equal(leakReason('user[肥鱼实况] 记录在决策日志里', { allowInternalState: true }), 'role-header')
  assert.equal(preparePetText('回复规则：记录在决策日志里', { allowInternalState: true }).reason, 'prompt-template')
  assert.equal(shapePetLine(answer, { limit: 40, allowInternalState: true }).ok, true)
})

test('an ordinary line that merely mentions a door still passes', () => {
  assert.equal(leakReason('这扇门总是锁着，钥匙还没影'), '')
  assert.equal(leakReason('她说「别过来」'), '')
})
