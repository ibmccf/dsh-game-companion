import assert from 'node:assert/strict'
import { test } from 'node:test'
import { effectiveWakePrompt } from '../lib/wake-prompts.js'

test('grounding, cast and sentence rules survive every wake preset', () => {
  for (const preset of ['buddy', 'narrator', 'custom']) {
    const prompt = effectiveWakePrompt({ preset, custom: '自定义测试' })
    for (const rule of ['game_evidence get', '可能是朗读、解说或混合', '换装不另立角色', '不为此额外唤醒', '第一次提到角色用已确认名字', '不留逗号或分号']) {
      assert.ok(prompt.includes(rule), `${preset}: ${rule}`)
    }
  }
})
