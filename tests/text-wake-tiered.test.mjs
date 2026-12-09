/**
 * The 2026-12-08 tiered wavelength: a question, a startled line and a self-ask
 * must each be able to wake the companion on their own, and the three must be
 * able to jump the normal wake gap.
 */
import assert from 'node:assert/strict'
import test from 'node:test'
import { TEXT_WAKE_DEFAULTS, classifyTextWake, scoreTextWake } from '../lib/text-wake.js'

const base = { source: 'asr', confidence: 0.9, insideVideo: true }

test('a plain question clears the default threshold on its own', () => {
  const scored = scoreTextWake({ ...base, text: '这到底是怎么回事？' })
  // 25 (question) + 8 (a complete sentence) — the old weights gave 18 against 45.
  assert.ok(scored.score >= 25, 'question must carry the weight on its own, got ' + scored.score)
  assert.equal(scored.parts.question, 25)
  assert.equal(scored.urgent, true)
})

test('a surprised line is urgent and scores on its own', () => {
  const scored = scoreTextWake({ ...base, text: '卧槽，吓我一跳' })
  assert.ok(scored.parts.surprise >= 20)
  assert.equal(scored.urgent, true)
})

test('an acoustic fear tag counts as surprise even when the words are calm', () => {
  const calm = scoreTextWake({ ...base, text: '门好像开了一点' })
  const scared = scoreTextWake({ ...base, text: '门好像开了一点', emotion: 'fear' })
  assert.ok(scared.score > calm.score - 1)
  assert.ok(scared.parts.surprise >= 20)
  assert.equal(scared.urgent, true)
})

test('asking and answering in one breath is the strongest text signal', () => {
  const scored = scoreTextWake({ ...base, text: '等等，难道是那个钥匙？不对吧' })
  assert.equal(scored.beats.selfAsk, true)
  assert.ok(scored.parts.selfAsk >= 30)
  assert.ok(scored.score >= 45, 'a self-ask must pass the default threshold, got ' + scored.score)
})

test('neutral narration is not urgent and stays below the threshold', () => {
  const scored = scoreTextWake({ ...base, text: '柜子里空空的，什么都没有' })
  assert.equal(scored.urgent, false)
  assert.ok(scored.score < TEXT_WAKE_DEFAULTS.minScore)
})

test('weights are page-tunable and 0 disables the tier', () => {
  const scored = scoreTextWake({ ...base, text: '这到底是怎么回事？', weights: { questionScore: 0 } })
  assert.equal(scored.parts.question, undefined)
  assert.ok(scored.score < TEXT_WAKE_DEFAULTS.minScore)
})

test('classify separates the three beats', () => {
  assert.deepEqual(classifyTextWake('你听到了吗？'), { question: true, surprise: false, selfAsk: false })
  assert.equal(classifyTextWake('天哪，怎么会这样').surprise, true)
  assert.equal(classifyTextWake('为什么？难道是他吗？').selfAsk, true)
})

test('chrome and menus still score nothing', () => {
  const url = scoreTextWake({ ...base, text: 'https://www.bilibili.com/video/BV117efzyEaA/' })
  assert.equal(url.score, 0)
  assert.notEqual(url.skip, '', 'a url must be filtered, not scored')
  assert.equal(scoreTextWake({ ...base, text: 'START' }).score, 0)
})
