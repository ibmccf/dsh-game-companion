import { deepSeekRequest } from './deepseek-cloud.js'

export const DEEPSEEK_ASR_ENGINE = 'deepseek-asr'
export const CLOUD_ASR_FRESH_MS = 12_000
export const CLOUD_ASR_MIN_GAP_MS = 1_200
const MAX_WAV_BYTES = 8 * 1024 * 1024
const MAX_WAV_SECONDS = 120

export function cloudAsrEnabledForWatch(running, startedEngine, configuredEngine) {
  return running && startedEngine === DEEPSEEK_ASR_ENGINE && configuredEngine === DEEPSEEK_ASR_ENGINE
}

export function cloudAsrSegmentFresh(segment, { activeSince, now = Date.now() }) {
  const t = Number(segment?.t)
  const duration = Number(segment?.durSec)
  return Number.isFinite(t) && t >= activeSince && t <= now && Number.isFinite(duration) && duration > 0
    && duration <= MAX_WAV_SECONDS && now - (t + duration * 1000) <= CLOUD_ASR_FRESH_MS
}

export async function transcribeWithDeepSeek(ctx, base64, { signal, request = deepSeekRequest } = {}) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_WAV_BYTES / 3) * 4) {
    throw new Error('DeepSeek ASR 音频超过大小限制。')
  }
  const wav = Buffer.from(base64, 'base64')
  // Sidecar emits canonical 44-byte-header WAVs: PCM16 mono at 16 kHz.
  if (wav.length <= 44 || wav.length > MAX_WAV_BYTES || wav.toString('base64') !== base64
    || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 16) !== 'WAVEfmt '
    || wav.readUInt32LE(4) !== wav.length - 8 || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000
    || wav.readUInt32LE(28) !== 32000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16
    || wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44
    || (wav.length - 44) % 2 !== 0 || wav.length - 44 > MAX_WAV_SECONDS * 32000) {
    throw new Error('DeepSeek ASR 收到无效或过长的 PCM16 WAV 分段。')
  }
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav')
  const started = performance.now()
  const payload = await request(ctx, '/v1/tools/asr', { body: form, signal })
  if (typeof payload?.text !== 'string' || payload.error) throw new Error('DeepSeek ASR 返回了无效转写。')
  return { text: payload.text.trim(), ms: Math.round(performance.now() - started) }
}
