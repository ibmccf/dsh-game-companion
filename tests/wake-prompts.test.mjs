import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import {
  OUTPUT_HYGIENE_RULES,
  REVIEW_GROUNDING_RULES,
  VISUAL_ENTITY_CHECK,
  WAKE_PROMPT_PRESETS,
  effectiveWakePrompt,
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

test('the prompts carry story-first rules that work for any game', () => {
  for (const preset of ['buddy', 'narrator']) {
    const text = WAKE_PROMPT_PRESETS[preset].text
    assert.match(text, /剧情优先/)
    assert.match(text, /结局处理/)
    assert.match(text, new RegExp('END'))
  }
  // The improvement must not smuggle one game's cast into the shared prompt.
  const added = WAKE_PROMPT_PRESETS.buddy.text
  assert.doesNotMatch(added, /外婆|猎人|奴隶|小红帽/)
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

test('effective prompt is the preset plus the entity check, for every preset', () => {
  for (const preset of ['buddy', 'narrator']) {
    assert.equal(effectiveWakePrompt({ preset }), WAKE_PROMPT_PRESETS[preset].text + '\n' + VISUAL_ENTITY_CHECK + '\n' + OUTPUT_HYGIENE_RULES + '\n' + REVIEW_GROUNDING_RULES)
  }
  assert.equal(effectiveWakePrompt({ preset: 'custom', custom: '只说这类改动。' }), '只说这类改动。\n' + VISUAL_ENTITY_CHECK + '\n' + OUTPUT_HYGIENE_RULES + '\n' + REVIEW_GROUNDING_RULES)
  // An empty custom still resolves to buddy, exactly like the wake composer.
  assert.equal(effectiveWakePrompt({ preset: 'custom', custom: '  ' }), WAKE_PROMPT_PRESETS.buddy.text + '\n' + VISUAL_ENTITY_CHECK + '\n' + OUTPUT_HYGIENE_RULES + '\n' + REVIEW_GROUNDING_RULES)
  assert.equal(effectiveWakePrompt({ preset: 'buddy', extra: '  ' }), WAKE_PROMPT_PRESETS.buddy.text + '\n' + OUTPUT_HYGIENE_RULES + '\n' + REVIEW_GROUNDING_RULES)
})

test('the config page previews the Host string instead of its own preset copy', () => {
  const here = dirname(fileURLToPath(import.meta.url))
  const client = readFileSync(join(here, '..', 'client', 'client.js'), 'utf8')
  assert.match(client, /wakePromptEffective/)
  // The stale copy that drifted from the Host told the player "15~60字".
  assert.doesNotMatch(client, /15~60字/)
  assert.doesNotMatch(client, /30~90字/)
})


test('every prompt carries the output hygiene rules, custom ones included', () => {
  for (const preset of ['buddy', 'narrator', 'custom']) {
    const text = effectiveWakePrompt({ preset, custom: '按我的说法来。' })
    assert.ok(text.includes(OUTPUT_HYGIENE_RULES), preset + ' must carry the hygiene rules')
    assert.match(text, /台词卫生/)
  }
})

test('the hygiene rules name the three failures the review found', () => {
  assert.match(OUTPUT_HYGIENE_RULES, /置信度/)
  assert.match(OUTPUT_HYGIENE_RULES, /线索本/)
  assert.match(OUTPUT_HYGIENE_RULES, /END/)
  assert.match(OUTPUT_HYGIENE_RULES, /菜单项/)
  assert.match(OUTPUT_HYGIENE_RULES, /没采到/)
})
