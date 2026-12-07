// Azure Speech audition: synthesize one line and save an MP3.
//
// Key: --key, else $AZURE_SPEECH_KEY, else <workspace>/.azure-key
// Region: --region, else $AZURE_SPEECH_REGION, else eastasia
//
// node tools/azure-tts.mjs --style cheerful --out ../artifacts/tts-sample/azure-cheerful.mp3
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name)
  return i === -1 ? fallback : process.argv[i + 1]
}

const text = arg('text', '哇——这里好漂亮！我们快点去看看吧，我都等不及啦！')
const voice = arg('voice', 'zh-CN-XiaoyiNeural')
const style = arg('style', 'cheerful')
const degree = arg('degree', '1.4')
const rate = arg('rate', '+12%')
const pitch = arg('pitch', '+4Hz')
const region = arg('region', process.env.AZURE_SPEECH_REGION || 'eastasia')
const out = resolve(arg('out', join(root, '..', 'artifacts', 'tts-sample', `azure-${style}.mp3`)))

let key = arg('key', '') || process.env.AZURE_SPEECH_KEY || ''
if (key === '') {
  try { key = readFileSync(resolve(root, '..', '.azure-key'), 'utf8').trim() } catch { /* below */ }
}
if (key === '') {
  console.error('no key: pass --key, set AZURE_SPEECH_KEY, or write <workspace>/.azure-key')
  process.exit(2)
}

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const ssml = `<speak version="1.0" xmlns="http://www.w3.org/2001/10/synthesis" xmlns:mstts="https://www.w3.org/2001/mstts" xml:lang="zh-CN">
  <voice name="${voice}">
    <mstts:express-as style="${style}" styledegree="${degree}">
      <prosody rate="${rate}" pitch="${pitch}">${esc(text)}</prosody>
    </mstts:express-as>
  </voice>
</speak>`

const started = Date.now()
const response = await fetch(`https://${region}.tts.speech.microsoft.com/cognitiveservices/v1`, {
  method: 'POST',
  headers: {
    'Ocp-Apim-Subscription-Key': key,
    'Content-Type': 'application/ssml+xml',
    'X-Microsoft-OutputFormat': 'audio-24khz-48kbitrate-mono-mp3',
    'User-Agent': 'dsh-standalone-pet',
  },
  body: ssml,
})
const ms = Date.now() - started
if (!response.ok) {
  const detail = await response.text().catch(() => '')
  console.error(`HTTP ${response.status} (${ms} ms) ${detail.slice(0, 200)}`)
  process.exit(1)
}
const audio = Buffer.from(await response.arrayBuffer())
mkdirSync(dirname(out), { recursive: true })
writeFileSync(out, audio)
console.log(`ok region=${region} voice=${voice} style=${style} ${ms} ms ${audio.length} B -> ${out}`)
