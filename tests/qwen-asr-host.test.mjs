import assert from 'node:assert/strict'
import test from 'node:test'
import { apply } from '../index.js'

test('the Host recognizes Qwen and preserves the watch-off guard on every engine', async () => {
  const tools = new Map()
  const disposers = []
  const config = { decisionLog: false, asrEngine: 'faster-whisper' }
  apply({
    tools: { register(tool) { tools.set(tool.name, tool) } },
    systemPrompt: { section() {} },
    on() {},
    inject() {},
    effect(register) { disposers.push(register()) },
    get() {},
  }, config)
  try {
    const speech = tools.get('game_speech')
    for (const engine of ['faster-whisper', 'qwen3-asr', 'http-api', 'dsh-speech', 'deepseek-asr', '']) {
      config.asrEngine = engine
      assert.deepEqual(await speech.execute({ action: 'status' }), {
        running: false, loading: false, engine, events: [],
      })
    }
    config.asrEngine = 'qwen3-asr'
    await assert.rejects(speech.execute({ action: 'start' }), /盯屏未开启/)
  } finally {
    for (const dispose of disposers) if (typeof dispose === 'function') dispose()
  }
})
