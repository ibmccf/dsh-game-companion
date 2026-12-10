// OCR consensus is an admission heuristic, not proof that pixels contain text.
export const MIN_CLUE_OCR_SCORE = 0.8
const MAX_GAP_MS = 45_000 // The static scanner commonly runs every 20–30 s.
const MAX_PENDING = 256

export function needsOcrClueReview(text, insideVideo) {
  const compact = String(text).replace(/\s+/gu, '')
  return /^(\S)\1+$/u.test(compact) || /^(?:[01]{4,}|1080|720|480)$/u.test(compact)
    || (insideVideo !== true && /^\d[\d.,:/-]*$/u.test(compact))
}

export function createOcrClueConfirmation() {
  const pending = new Map()
  let context = ''
  return ({ contextId, sceneId, region, text, frame, at, score, insideVideo }) => {
    if (context !== contextId) {
      context = contextId
      pending.clear()
    }
    if (!frame || !Number.isFinite(at) || !Number.isFinite(score) || score < MIN_CLUE_OCR_SCORE) return false
    // Texture, counters and watermarks can repeat with high confidence too.
    if (needsOcrClueReview(text, insideVideo)) return false
    const channel = region === 'band-single' ? 'band' : region
    const key = JSON.stringify([sceneId, channel, insideVideo === true, text])
    const previous = pending.get(key)
    if (previous && at <= previous.at) return false // batch replays or out-of-order results
    if (previous?.frame === frame) return false
    if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value)
    pending.delete(key)
    pending.set(key, { frame, at })
    return previous !== undefined && at - previous.at <= MAX_GAP_MS
  }
}
