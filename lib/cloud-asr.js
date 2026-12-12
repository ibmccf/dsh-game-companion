/**
 * Shared rules for the two cloud ASR engines.
 *
 * Both engines work the same way on this side: the Python audio sidecar only
 * cuts and tags utterances, and the Host uploads one short canonical WAV per
 * utterance after the player has authorised that channel for remote ASR. The
 * transport differs (`deepseek-asr` speaks the official DeepSeek ASR endpoint;
 * `qwen-cloud` speaks Alibaba DashScope and can pass hotwords), but freshness,
 * size limits and the "one engine per started watch" rule are identical.
 */

export const DEEPSEEK_ASR_ENGINE = 'deepseek-asr'
export const QWEN_ASR_ENGINE = 'qwen-cloud'
export const CLOUD_ASR_ENGINES = Object.freeze([DEEPSEEK_ASR_ENGINE, QWEN_ASR_ENGINE])

/** A cloud reply arriving later than this is no longer "this moment". */
export const CLOUD_ASR_FRESH_MS = 12_000
/** Minimum gap between two cloud uploads (keeps the Host cursor honest). */
export const CLOUD_ASR_MIN_GAP_MS = 1_200
const MAX_WAV_BYTES = 8 * 1024 * 1024
const MAX_WAV_SECONDS = 120

export function isCloudAsrEngine(engine) {
  return CLOUD_ASR_ENGINES.includes(String(engine || '').trim().toLowerCase())
}

/**
 * A cloud engine may only upload after a Watch start that already had it
 * configured: saving the engine while a watch is running must not start
 * uploading old segments.
 */
export function cloudAsrEnabledForWatch(running, startedEngine, configuredEngine) {
  return running === true && isCloudAsrEngine(configuredEngine) && startedEngine === configuredEngine
}

export function cloudAsrSegmentFresh(segment, { activeSince, now = Date.now() }) {
  const t = Number(segment?.t)
  const duration = Number(segment?.durSec)
  return Number.isFinite(t) && t >= activeSince && t <= now && Number.isFinite(duration) && duration > 0
    && duration <= MAX_WAV_SECONDS && now - (t + duration * 1000) <= CLOUD_ASR_FRESH_MS
}

/**
 * Validate the canonical WAV the sidecar emits (PCM16 mono 16 kHz, 44-byte
 * header) and return its bytes. Both cloud engines accept exactly this format.
 *
 * @param {string} base64
 * @returns {Buffer}
 */
export function validateCloudWav(base64) {
  if (typeof base64 !== 'string' || base64.length > Math.ceil(MAX_WAV_BYTES / 3) * 4) {
    throw new Error('云端 ASR 音频超过大小限制。')
  }
  const wav = Buffer.from(base64, 'base64')
  if (wav.length <= 44 || wav.length > MAX_WAV_BYTES || wav.toString('base64') !== base64
    || wav.toString('ascii', 0, 4) !== 'RIFF' || wav.toString('ascii', 8, 16) !== 'WAVEfmt '
    || wav.readUInt32LE(4) !== wav.length - 8 || wav.readUInt32LE(16) !== 16
    || wav.readUInt16LE(20) !== 1 || wav.readUInt16LE(22) !== 1 || wav.readUInt32LE(24) !== 16000
    || wav.readUInt32LE(28) !== 32000 || wav.readUInt16LE(32) !== 2 || wav.readUInt16LE(34) !== 16
    || wav.toString('ascii', 36, 40) !== 'data' || wav.readUInt32LE(40) !== wav.length - 44
    || (wav.length - 44) % 2 !== 0 || wav.length - 44 > MAX_WAV_SECONDS * 32000) {
    throw new Error('云端 ASR 收到无效或过长的 PCM16 WAV 分段。')
  }
  return wav
}
