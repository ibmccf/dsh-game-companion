import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')
const client = read('client/client.js')
const asrPy = read('audio/asr.py')
const runtimePy = read('audio/asr_runtime.py')
const servicePy = read('audio/service.py')
const qwenLib = read('lib/qwen-asr.js')
const cloudLib = read('lib/cloud-asr.js')

test('千问云 ASR is registered as a deferred cloud engine on both sides', () => {
  assert.match(source, /ASR_ENGINE_QWEN_CLOUD/)
  assert.match(source, /ASR_ENGINES = new Set\(\[[^\]]*ASR_ENGINE_QWEN_CLOUD\]\)/)
  assert.match(source, /const hostAsrEngine = \(engine\) => engine === ASR_ENGINE_DSH \|\| isCloudAsrEngine\(engine\)/)
  // The Python sidecar must cut and defer, never load a backend for it.
  assert.match(runtimePy, /self\.deferred = engine in \("dsh-speech", "deepseek-asr", "qwen-cloud"\)/)
  assert.match(asrPy, /if engine in \("dsh-speech", "deepseek-asr", "qwen-cloud"\):/)
  assert.match(servicePy, /dsh-speech, deepseek-asr, qwen-cloud/)
  assert.match(cloudLib, /CLOUD_ASR_ENGINES = Object\.freeze\(\[DEEPSEEK_ASR_ENGINE, QWEN_ASR_ENGINE\]\)/)
})

test('only authorised, fresh segments are uploaded, with hotwords as instant vocabulary', () => {
  // Same per-channel remote-ASR gate as DeepSeek: no authorisation, no upload.
  assert.match(source, /audioEventRoute\(segment\)\?\.allowCloud === true/)
  assert.match(source, /cloudAsrSegmentFresh\(segment, \{ activeSince: captureScope\.snapshot\(\)\.activeSince \}\)/)
  assert.match(source, /else if \(isCloudAsrEngine\(audioActiveEngine\)\)/)
  assert.match(source, /transcribeWithQwen\(ctx, wav, \{/)
  assert.match(source, /apiKey: asrQwenCloudApiKey\(\)/)
  assert.match(source, /vocabulary: buildQwenVocabulary\(qwenHotwords\(\)\)/)
  // Hotwords are the union of confirmed names and fixed spellings.
  assert.match(source, /const qwenHotwords = \(\) => \{\n\s+const names = \[\.\.\.hotwordList\(\), \.\.\.activeVideoAliases\.values\(\)\]/)
  // The sidecar never sees the key: cloud calls run in the Host.
  assert.match(source, /if \(engine === ASR_ENGINE_QWEN_CLOUD\) delete env\.DASHSCOPE_API_KEY/)
  // Status may say whether a key exists, never expose its value.
  assert.match(source, /asrQwenCloudKeySet: asrQwenCloudApiKey\(\) !== ''/)
  assert.ok(!/asrQwenCloudApiKey: asrQwenCloudApiKey\(\)/.test(source), 'the raw key must not ride in status values')
  // The sidecar status can show which cloud model the Host is calling.
  assert.match(source, /engine === ASR_ENGINE_QWEN_CLOUD \? \{ model: asrQwenCloudModel\(\) \}/)
})

test('the key lives in the DSH credential store, not in plugin configuration', () => {
  // The Host route is loopback-only and writes through ctx.credentials.
  assert.match(source, /path: '\/dsh-game-companion\/qwen-key'/)
  assert.match(source, /storeQwenCloudKey\(ctx, raw\)/)
  assert.match(source, /clearQwenCloudKey\(ctx\)/)
  assert.match(source, /clearLegacyQwenPlaintextKey/)
  assert.match(source, /asrQwenCloudKeySource/)
  assert.match(source, /asrQwenCloudKeyStored/)
  // Legacy plaintext keys are migrated into the store on load, not only on save.
  assert.match(source, /ctx\.inject\(\['credentials'\]/)
  assert.match(source, /asrQwenCloudApiKey: '' \}\)\)/)
  // Status reports presence/source only; the raw key never rides in values.
  assert.ok(!/asrQwenCloudApiKey: asrQwenCloudApiKey\(\)/.test(source))
  // The module's precedence is credential store -> legacy plaintext -> env.
  assert.match(qwenLib, /source === 'file'/)
  assert.match(qwenLib, /credentials\.set\(QWEN_ASR_CREDENTIAL_REF/)
  assert.match(qwenLib, /credentials\.unset\(QWEN_ASR_CREDENTIAL_REF/)
  assert.match(qwenLib, /QWEN_ASR_CREDENTIAL_REF = 'DASHSCOPE_API_KEY'/)
})

test('the config page exposes the engine with its endpoint, credential store and model', () => {
  assert.match(client, /value: 'qwen-cloud'/)
  assert.match(client, /'API 地址（千问云）'/)
  assert.match(client, /'API Key（千问云）'/)
  assert.match(client, /'模型（千问云）'/)
  assert.match(client, /type: 'password'/)
  assert.match(client, /保存到 DSH 凭据库/)
  assert.match(client, /清除已保存 Key/)
  assert.match(client, /当前来源：DSH 凭据库/)
  assert.match(client, /\/dsh-game-companion\/qwen-key/)
  assert.match(client, /即时热词（vocabulary，权重 4）/)
  // The key is not a config draft field anymore: the form only writes normal settings.
  assert.ok(!client.includes("'asrQwenCloudBaseUrl', 'asrQwenCloudApiKey', 'asrQwenCloudModel'"))
  assert.match(client, /'asrQwenCloudBaseUrl', 'asrQwenCloudModel'/)
  assert.match(client, /next\.asrQwenCloudBaseUrl = 'https:\/\/maas\.qianwenaiapi\.com\/api\/v1'/)
})

test('the transport enforces the documented qianwenai DashScope request', () => {
  assert.match(qwenLib, /maas\.qianwenaiapi\.com/)
  assert.match(qwenLib, /qwen-audio-3\.1-asr-flash/)
  assert.match(qwenLib, /services\/aigc\/multimodal-generation\/generation/)
  assert.match(qwenLib, /parameters\.vocabulary/)
  assert.match(qwenLib, /X-DashScope-SSE/)
  assert.match(qwenLib, /只接受 https/)
  assert.match(qwenLib, /buildQwenVocabulary/)
  assert.match(qwenLib, /hasQwenCloudKey/)
  // 千问AI平台 Qwen-Audio-ASR returns output.text; legacy shapes stay supported.
  assert.match(qwenLib, /payload\?\.output\?\.text/)
  assert.match(qwenLib, /payload\?\.output\?\.choices/)
})
