import assert from 'node:assert/strict'
import test from 'node:test'
import {
  QWEN_ASR_CREDENTIAL_REF,
  QWEN_ASR_DEFAULT_BASE_URL,
  QWEN_ASR_DEFAULT_MODEL,
  buildQwenVocabulary,
  clearQwenCloudKey,
  hasQwenCloudKey,
  normalizeQwenBaseUrl,
  qwenCredentialState,
  storeQwenCloudKey,
  transcribeWithQwen,
} from '../lib/qwen-asr.js'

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

test('Qwen ASR uploads the canonical WAV with instant hotwords to DashScope', async () => {
  const wav = testWav()
  const vocabulary = buildQwenVocabulary(['松崎小百合', '唐天香'])
  assert.deepEqual(vocabulary, { 松崎小百合: 4, 唐天香: 4 })
  let seen = null
  const result = await transcribeWithQwen(ctxWith(), wav.toString('base64'), {
    apiKey: 'sk-qwen-test',
    vocabulary,
    fetchImpl: async (url, init) => {
      seen = { url, init }
      // 千问AI平台 Qwen-Audio-ASR sync shape: output.text
      return Response.json({ output: { text: '请把报告发给 松崎小百合。' }, usage: { seconds: 2 } })
    },
  })
  assert.equal(result.text, '请把报告发给 松崎小百合。')
  assert.ok(result.ms >= 0)
  assert.equal(seen.url, 'https://maas.qianwenaiapi.com/api/v1/services/aigc/multimodal-generation/generation')
  assert.equal(seen.init.method, 'POST')
  assert.equal(seen.init.redirect, 'error')
  assert.equal(seen.init.headers.Authorization, 'Bearer sk-qwen-test')
  assert.equal(seen.init.headers['Content-Type'], 'application/json')
  assert.equal(seen.init.headers['X-DashScope-SSE'], 'disable')
  const body = JSON.parse(seen.init.body)
  assert.equal(body.model, 'qwen-audio-3.1-asr-flash')
  const content = body.input.messages[0].content[0]
  assert.equal(content.type, 'input_audio')
  assert.equal(content.input_audio.data, 'data:audio/wav;base64,' + wav.toString('base64'))
  assert.deepEqual(body.parameters, {
    format: 'wav', sample_rate: 16000, vocabulary: { 松崎小百合: 4, 唐天香: 4 },
  })
})

test('accepts a workspace base URL and an OpenAI-compatible reply shape', async () => {
  const wav = testWav()
  let url = ''
  const result = await transcribeWithQwen(ctxWith(), wav.toString('base64'), {
    apiKey: 'k',
    baseUrl: 'https://custom.example.aliyuncs.com/api/v1/',
    model: 'qwen3-asr-flash',
    fetchImpl: async (target) => {
      url = target
      return Response.json({ choices: [{ message: { content: '好孩子。' } }] })
    },
  })
  assert.equal(result.text, '好孩子。')
  assert.equal(url, 'https://custom.example.aliyuncs.com/api/v1/services/aigc/multimodal-generation/generation')
})

test('also accepts the legacy DashScope message-content reply shape', async () => {
  const result = await transcribeWithQwen(ctxWith(), testWav().toString('base64'), {
    apiKey: 'k',
    fetchImpl: async () => Response.json({
      output: { choices: [{ finish_reason: 'stop', message: { content: [{ text: '好。' }] } }] },
    }),
  })
  assert.equal(result.text, '好。')
})

test('hotwords are cleaned, deduped and capped; invalid entries never fail a request', () => {
  const words = ['名字', '名字', '两个二字词', '超过十五个字符的词不应该被接受了']
  const vocabulary = buildQwenVocabulary(words)
  assert.deepEqual(Object.keys(vocabulary), ['名字', '两个二字词'])
  assert.equal(buildQwenVocabulary(Array.from({ length: 80 }, (_, i) => '词' + i)).constructor, Object)
  assert.equal(Object.keys(buildQwenVocabulary(Array.from({ length: 80 }, (_, i) => '词' + i))).length, 50)
  assert.deepEqual(buildQwenVocabulary(['  ', null, undefined]), {})
})

test('configuration is HTTPS-only and a missing key fails before any upload', async () => {
  assert.equal(normalizeQwenBaseUrl('https://maas.qianwenaiapi.com/api/v1/'), 'https://maas.qianwenaiapi.com/api/v1')
  assert.throws(() => normalizeQwenBaseUrl('http://maas.qianwenaiapi.com/api/v1'), /https/)
  assert.throws(() => normalizeQwenBaseUrl(''), /不能为空/)
  assert.throws(() => normalizeQwenBaseUrl('not a url'), /不是合法 URL/)
  const old = process.env.DASHSCOPE_API_KEY
  delete process.env.DASHSCOPE_API_KEY
  try {
    let called = false
    await assert.rejects(transcribeWithQwen(ctxWith(), testWav().toString('base64'), {
      fetchImpl: async () => { called = true; return Response.json({}) },
    }), /DASHSCOPE_API_KEY/)
    assert.equal(called, false, 'no upload without a key')
    assert.equal(await hasQwenCloudKey(ctxWith(), ''), false)
  } finally {
    if (old !== undefined) process.env.DASHSCOPE_API_KEY = old
  }
})

test('the credential store wins; the legacy typed key and environment are fallbacks', async () => {
  assert.equal(await hasQwenCloudKey(ctxWith(), 'typed-key'), true)
  assert.equal(await hasQwenCloudKey(ctxWith({
    describe: async () => ({ configured: true }),
  }), ''), true)
  const old = process.env.QWEN_ENV_KEY
  process.env.QWEN_ENV_KEY = 'env-key'
  try {
    let typedAuth = ''
    const payload = { output: { choices: [{ message: { content: [{ text: '好。' }] } }] } }
    await transcribeWithQwen(ctxWith(), testWav().toString('base64'), {
      apiKey: 'typed-key',
      fetchImpl: async (_url, init) => {
        typedAuth = init.headers.Authorization
        return Response.json(payload)
      },
    })
    assert.equal(typedAuth, 'Bearer typed-key', 'the key typed on the settings page wins over the environment')
    let envAuth = ''
    await transcribeWithQwen(ctxWith(), testWav().toString('base64'), {
      keyEnv: 'QWEN_ENV_KEY',
      fetchImpl: async (_url, init) => {
        envAuth = init.headers.Authorization
        return Response.json(payload)
      },
    })
    assert.equal(envAuth, 'Bearer env-key', 'blank field falls back to the environment')
    await assert.rejects(
      transcribeWithQwen(ctxWith(), testWav().toString('base64'), {
        apiKey: 'typed-key',
        fetchImpl: async () => new Response('typed-key env-key', { status: 401 }),
      }),
      (error) => error.status === 401 && !error.message.includes('typed-key') && !error.message.includes('env-key'),
    )
  } finally {
    if (old === undefined) delete process.env.QWEN_ENV_KEY
    else process.env.QWEN_ENV_KEY = old
  }
})

test('the credential store holds the key, outranks the legacy plaintext value and can be cleared', async () => {
  const stored = { value: undefined, sets: [], unsets: [] }
  const credentials = {
    describe: async (ref) => ref === QWEN_ASR_CREDENTIAL_REF && stored.value !== undefined
      ? { configured: true, source: 'file', writable: true }
      : { configured: false, writable: true },
    resolve: async (ref) => ref === QWEN_ASR_CREDENTIAL_REF && stored.value !== undefined
      ? { value: stored.value, source: 'file' }
      : undefined,
    set: async (ref, value) => { stored.sets.push([ref, value]); stored.value = value },
    unset: async (ref) => { stored.unsets.push(ref); stored.value = undefined },
  }
  const ctx = { get: (name) => name === 'credentials' ? credentials : undefined }
  assert.deepEqual(await qwenCredentialState(ctx), { configured: false, stored: false, writable: true, source: '', masked: '' })
  await storeQwenCloudKey(ctx, ' sk-stored-key ')
  assert.deepEqual(stored.sets, [[QWEN_ASR_CREDENTIAL_REF, 'sk-stored-key']])
  assert.deepEqual(await qwenCredentialState(ctx), { configured: true, stored: true, writable: true, source: 'file', masked: '' })
  assert.equal(await hasQwenCloudKey(ctx, ''), true)
  // A value in the credential store outranks the legacy plaintext config value.
  let auth = ''
  await transcribeWithQwen(ctx, testWav().toString('base64'), {
    apiKey: 'sk-legacy-plaintext',
    fetchImpl: async (_url, init) => {
      auth = init.headers.Authorization
      return Response.json({ output: { choices: [{ message: { content: [{ text: '好。' }] } }] } })
    },
  })
  assert.equal(auth, 'Bearer sk-stored-key')
  await clearQwenCloudKey(ctx)
  assert.deepEqual(stored.unsets, [QWEN_ASR_CREDENTIAL_REF])
  assert.equal((await qwenCredentialState(ctx)).configured, false)
  await assert.rejects(storeQwenCloudKey(ctx, '   '), /不能为空/)
  await assert.rejects(storeQwenCloudKey({ get: () => undefined }, 'sk-x'), /凭据库/)
})

test('malformed audio, API errors, empty and invalid replies are rejected', async () => {
  const bad = testWav()
  bad.writeUInt32LE(32000, 24)
  await assert.rejects(transcribeWithQwen(ctxWith(), bad.toString('base64'), {
    apiKey: 'k',
    fetchImpl: () => assert.fail('invalid audio must not be sent'),
  }), /无效|过长/)
  const wav = testWav().toString('base64')
  const reject = async (response, pattern) => {
    await assert.rejects(transcribeWithQwen(ctxWith(), wav, {
      apiKey: 'k',
      fetchImpl: async () => response,
    }), pattern)
  }
  await reject(new Response('busy', { status: 429 }), /HTTP 429/)
  await reject(new Response('{}', { status: 402 }), /HTTP 402/)
  await reject(Response.json({ error: { message: 'bad request' } }), /报错/)
  await reject(Response.json({ code: 'InvalidParameter', message: 'nope' }), /报错/)
  await reject(Response.json({ output: { choices: [{ message: { content: [{ text: '' }] } }] } }), /空转写/)
  await reject(new Response('not json'), /无效 JSON/)
})
