import { deepSeekRequest } from './deepseek-cloud.js'
import {
  CLOUD_ASR_ENGINES,
  CLOUD_ASR_FRESH_MS,
  CLOUD_ASR_MIN_GAP_MS,
  DEEPSEEK_ASR_ENGINE,
  cloudAsrEnabledForWatch,
  cloudAsrSegmentFresh,
  isCloudAsrEngine,
  validateCloudWav,
} from './cloud-asr.js'

// Re-exported so existing callers/tests keep one import site for the shared
// cloud rules; qwen-asr.js uses the same module directly.
export {
  CLOUD_ASR_ENGINES,
  CLOUD_ASR_FRESH_MS,
  CLOUD_ASR_MIN_GAP_MS,
  DEEPSEEK_ASR_ENGINE,
  cloudAsrEnabledForWatch,
  cloudAsrSegmentFresh,
  isCloudAsrEngine,
  validateCloudWav,
}

/**
 * One utterance through the official DeepSeek ASR endpoint.
 *
 * Only the canonical sidecar WAV is accepted; the caller has already checked
 * that this channel is authorised for remote ASR and that the segment belongs
 * to the running watch.
 */
export async function transcribeWithDeepSeek(ctx, base64, { signal, request = deepSeekRequest } = {}) {
  const wav = validateCloudWav(base64)
  const form = new FormData()
  form.append('file', new Blob([wav], { type: 'audio/wav' }), 'speech.wav')
  const started = performance.now()
  const payload = await request(ctx, '/v1/tools/asr', { body: form, signal })
  if (typeof payload?.text !== 'string' || payload.error) throw new Error('DeepSeek ASR 返回了无效转写。')
  return { text: payload.text.trim(), ms: Math.round(performance.now() - started) }
}
