import assert from 'node:assert/strict'
import test from 'node:test'
import { cloudAsrEnabledForWatch, cloudAsrSegmentFresh, transcribeWithDeepSeek } from '../lib/deepseek-asr.js'
import { deepSeekRequest, hasDeepSeekCloudKey } from '../lib/deepseek-cloud.js'

function testWav() {
  const wav = Buffer.alloc(46)
  wav.write('RIFF', 0); wav.writeUInt32LE(38, 4); wav.write('WAVEfmt ', 8)
  wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22)
  wav.writeUInt32LE(16000, 24); wav.writeUInt32LE(32000, 28)
  wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34)
  wav.write('data', 36); wav.writeUInt32LE(2, 40)
  return wav
}

const ctxWith = (credentials) => ({ get: (name) => name === 'credentials' ? credentials : undefined })

test('ASR sends only file field with canonical sidecar WAV to official endpoint', async () => {
  const wav = testWav()
  const ctx = ctxWith({ resolve: async (ref) => {
    assert.equal(ref, 'DEEPSEEK_API_KEY')
    return { value: 'sk-test-key' }
  } })
  const result = await transcribeWithDeepSeek(ctx, wav.toString('base64'), {
    request: (suppliedCtx, path, options) => deepSeekRequest(suppliedCtx, path, { ...options, fetchImpl: async (url, init) => {
      assert.equal(url, 'https://api.deepseek.com/v1/tools/asr')
      assert.equal(init.method, 'POST')
      assert.equal(init.headers.Authorization, 'Bearer sk-test-key')
      assert.equal(init.redirect, 'error')
      assert.deepEqual([...init.body.keys()], ['file'])
      const file = init.body.get('file')
      assert.equal(file.name, 'speech.wav')
      assert.equal(file.type, 'audio/wav')
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), wav)
      return Response.json({ text: ' 好孩子。 ', duration_ms: 1 })
    } }),
  })
  assert.equal(result.text, '好孩子。')
  assert.ok(result.ms >= 0)
})

test('saving cloud ASR and restarting the audio source cannot admit uploads until Watch restarts', () => {
  assert.equal(cloudAsrEnabledForWatch(true, 'faster-whisper', 'deepseek-asr'), false)
  assert.equal(cloudAsrEnabledForWatch(true, 'deepseek-asr', 'deepseek-asr'), true)
  assert.equal(cloudAsrEnabledForWatch(true, 'deepseek-asr', 'faster-whisper'), false)
  assert.equal(cloudAsrEnabledForWatch(false, 'deepseek-asr', 'deepseek-asr'), false)
})

test('malformed audio and previous-source or stale segments are rejected', async () => {
  const bad = testWav()
  bad.writeUInt32LE(32000, 24)
  await assert.rejects(transcribeWithDeepSeek({}, bad.toString('base64'), {
    request: () => assert.fail('invalid audio must not be sent'),
  }), /无效/)
  const state = { activeSince: 9000, now: 25000 }
  assert.equal(cloudAsrSegmentFresh({ t: 8999, durSec: 8 }, state), false)
  assert.equal(cloudAsrSegmentFresh({ t: 12000, durSec: 0.5 }, state), false)
  assert.equal(cloudAsrSegmentFresh({ t: 12000, durSec: 2 }, state), true)
})

test('only official paths are allowed and diagnostics never report response text or the key', async () => {
  let lookups = 0
  const ctx = ctxWith({ describe: async () => ({ configured: true }), resolve: async () => {
    lookups += 1
    return { value: 'sk-test-key' }
  } })
  assert.equal(await hasDeepSeekCloudKey(ctx), true)
  assert.equal(lookups, 0)
  await assert.rejects(deepSeekRequest(ctx, '//other.example', {}), /不允许/)
  assert.equal(lookups, 0)
  await assert.rejects(deepSeekRequest(ctxWith(), '/v1/tools/asr', { fetchImpl: () => assert.fail() }), /配置官方 API Key/)
  await assert.rejects(deepSeekRequest(ctx, '/v1/tools/asr', { fetchImpl: async () => new Response('sk-test-key', { status: 401 }) }),
    (error) => error.status === 401 && !error.message.includes('sk-test-key'))
  const signal = AbortSignal.abort()
  await assert.rejects(deepSeekRequest(ctx, '/v1/tools/asr', { signal, fetchImpl: () => assert.fail() }), { name: 'AbortError' })
})
