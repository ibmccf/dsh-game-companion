import test from 'node:test'
import assert from 'node:assert/strict'
import {
  WAKE_PROMPT_PRESETS,
  resolveWakePrompt,
  resolveWakePromptPreset,
} from '../lib/wake-prompts.js'

test('wake prompt presets default to buddy and expose readable built-ins', () => {
  assert.equal(resolveWakePromptPreset(''), 'buddy')
  assert.equal(resolveWakePrompt(), WAKE_PROMPT_PRESETS.buddy.text)
  assert.match(WAKE_PROMPT_PRESETS.buddy.text, /实况搭子/)
  assert.match(WAKE_PROMPT_PRESETS.narrator.text, /游戏解说员/)
  assert.match(WAKE_PROMPT_PRESETS.buddy.text, /不要用「画面\/字幕\/旁白显示」/)
})

test('legacy custom flag still selects custom when no preset is stored', () => {
  assert.equal(resolveWakePromptPreset('', true), 'custom')
  assert.equal(resolveWakePrompt({ useCustom: true, custom: '  保留旧配置  ' }), '保留旧配置')
  assert.equal(resolveWakePromptPreset('narrator', true), 'narrator')
})

test('custom prompt trims, caps at 1200 chars, and empty falls back to buddy', () => {
  assert.equal(resolveWakePrompt({ preset: 'custom', custom: '  abc  ' }), 'abc')
  assert.equal(resolveWakePrompt({ preset: 'custom', custom: '   ' }), WAKE_PROMPT_PRESETS.buddy.text)
  assert.equal(resolveWakePrompt({ preset: 'custom', custom: 'x'.repeat(1300) }).length, 1200)
})

test('invalid preset falls back to buddy unless legacy custom is enabled', () => {
  assert.equal(resolveWakePromptPreset('unknown'), 'buddy')
  assert.equal(resolveWakePromptPreset('unknown', true), 'custom')
  assert.equal(resolveWakePrompt({ preset: 'unknown' }), WAKE_PROMPT_PRESETS.buddy.text)
})
