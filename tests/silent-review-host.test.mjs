import assert from 'node:assert/strict'
import test from 'node:test'
import { runSilentReviewCall } from '../lib/silent-review-host.js'

const messages = [{ role: 'system', content: 'short review only' }, { role: 'user', content: '{"evidence":[]}' }]
const selection = { provider: 'fake', model: 'review', reasoningEffort: 'high' }
const invoke = (llm, signal = new AbortController().signal) => runSilentReviewCall({ llm, selection, messages, signal, maxOutputTokens: 320 })
const finish = (kind, failure) => ({ type: 'finish', reason: { kind, failure } })

test('one DSH prepared text call, no foreground controls, tools, or session', async () => {
  let calls = 0
  const llm = { async prepareCall(config, signal, configure) {
    calls += 1
    assert.deepEqual(config, { provider: 'fake', model: 'review', maxTokens: 320, temperature: 0.2 })
    const controls = configure({ maxTokens: 320 }, { reasoning: { efforts: [{ id: 'low' }, { id: 'off' }] } })
    assert.equal(controls.reasoningEffort, 'off')
    return { config: { ...config, ...controls }, async *stream(request) {
      assert.equal(request.signal, signal)
      assert.equal(request.system, messages[0].content)
      assert.deepEqual(request.messages, [{ role: 'user', content: [{ type: 'text', text: messages[1].content }] }])
      assert.equal(request.tools, undefined)
      assert.equal(request.sessionId, undefined)
      yield { type: 'reasoning-delta', text: 'not part of the note' }
      yield { type: 'text-delta', text: '{"clues":' }
      yield { type: 'text-delta', text: '[],"review":[]}' }
      yield { type: 'usage', usage: { inputTokens: 12, outputTokens: 10 } }
      yield finish('stop')
    } }
  } }
  assert.deepEqual(await invoke(llm), { text: '{"clues":[],"review":[]}', finishReason: 'stop', toolCalls: [], usage: { inputTokens: 12, outputTokens: 10 } })
  assert.equal(calls, 1)
})

test('rate limits never retry; missing provider is a skip', async () => {
  let calls = 0
  const llm = { async prepareCall(config) {
    calls += 1
    return { config, async *stream() { yield finish('error', { code: 'RATE_LIMIT' }) } }
  } }
  await assert.rejects(invoke(llm), { status: 429 })
  assert.equal(calls, 1)
  assert.deepEqual(await invoke({ async prepareCall() { throw Object.assign(new Error(), { code: 'NO_ADAPTER' }) } }), { skipped: 'unavailable-route' })
})

test('a late finish after abort is rejected and a tool-request is recognizable', async () => {
  const controller = new AbortController()
  const make = (beforeFinish) => ({ async prepareCall(config) { return { config, async *stream() {
    yield { type: 'tool-call-delta' }
    beforeFinish?.()
    yield finish('stop')
  } } } })
  await assert.rejects(invoke(make(() => controller.abort()), controller.signal), { name: 'AbortError' })
  assert.deepEqual((await invoke(make())).toolCalls, ['unexpected'])
})
