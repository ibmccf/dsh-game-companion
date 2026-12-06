/**
 * A visual flash is a candidate, not a jump scare.
 *
 * The 2026-12-05 review: all 20 programmed scare attempts came from the visual
 * `flash` heuristic, and the retained frames show black-narration, save menus, an
 * inventory panel and ordinary dialogue — while a real face cut at 22:47:53 was
 * suppressed by a false credits classification. The old path also wrote the mute
 * window and the scared line at the same instant, so a rejected candidate still
 * silenced the companion.
 *
 * This gate separates the three questions:
 *
 *   - candidate: something moved in a way that could be a scare (`flash`, a
 *     scare-ish audio tag, or a line of narration);
 *   - decision: only a verified source may confirm. Visual motion alone is
 *     `insufficient`; a menu/credits/external-window scene is `rejected`.
 *     Audio can confirm only when the user has marked the audio source trusted
 *     and a saved frame from the same moment exists;
 *   - effect: only a `confirmed` decision is allowed to set the mute window and
 *     schedule the short line, and only once per event.
 *
 * The first delivery intentionally ships the stop-loss half: with the default
 * `trustAudioSource=false`, no reaction is emitted. That is the correct outcome
 * for a session where we cannot prove the sound belongs to the captured game.
 *
 * Pure data in, pure data out, so a replay can drive it offline.
 *
 * @module dsh-game-companion/lib/scare-gate
 */

/** How close a saved frame must be to count as "the same moment". */
export const SCARE_FRAME_WINDOW_MS = 3_000

/** Same-signal repeats inside this window are one candidate, not two scares. */
export const SCARE_DEDUPE_MS = 6_000

/** A `（吓）` tag may only fire within this window of a confirmed scare. */
export const SCARE_TAG_FRESH_MS = 45_000

const REJECTED_SCENES = new Set(['menu', 'credits', 'external-ui', 'transition', 'unknown'])

/**
 * Create the per-session gate.
 *
 * @param {object} [options]
 * @param {number} [options.frameWindowMs]
 * @param {number} [options.dedupeMs]
 * @param {number} [options.tagFreshMs]
 */
export function createScareGate({
  frameWindowMs = SCARE_FRAME_WINDOW_MS,
  dedupeMs = SCARE_DEDUPE_MS,
  tagFreshMs = SCARE_TAG_FRESH_MS,
} = {}) {
  const frameWindow = Math.max(0, Number(frameWindowMs) || 0)
  const dedupe = Math.max(0, Number(dedupeMs) || 0)
  const fresh = Math.max(0, Number(tagFreshMs) || 0)
  let seq = 0
  let lastConfirmedAt = 0
  let lastConfirmedId = ''
  let lastConfirmedSegment = null
  let lastDecision = null
  /** @type {{signature: string, at: number, status: string}[]} */
  let recent = []

  function prune(at) {
    if (recent.length > 48) recent = recent.slice(-24)
    recent = recent.filter((entry) => at - entry.at <= dedupe * 2)
  }

  /**
   * Observe one potential scare.
   *
   * @param {object} input
   * @param {number} input.at epoch ms of the signal
   * @param {string} [input.kind] 'flash' | 'sound' | 'speech' | 'scene'
   * @param {string} [input.sceneKind] current narrative scene kind
   * @param {boolean} [input.trustedAudio] user marked the configured audio source as belonging to the target
   * @param {boolean} [input.soundIsScare] a named sound event that is scare-like
   * @param {boolean} [input.speechIsScare] a shouted or panicked voice
   * @param {boolean} [input.hasFrame] a saved frame exists within the frame window
   * @returns {{status: string, reason: string, at: number, candidateId: string, confirmed: boolean}}
   */
  function observe(input = {}) {
    const at = Number(input.at) || Date.now()
    const kind = String(input.kind || 'unknown')
    const sceneKind = String(input.sceneKind || 'narrative')
    seq += 1
    const candidate = { at, kind, sceneKind }
    const candidateId = 'sc-' + String(seq).padStart(4, '0')
    const signature = kind + '|' + sceneKind

    prune(at)
    let result
    if (REJECTED_SCENES.has(sceneKind)) {
      result = { status: 'rejected', reason: 'scene:' + sceneKind }
    } else {
      const repeated = recent.find((entry) => entry.signature === signature && entry.status !== 'confirmed' && at - entry.at <= dedupe)
      const audioScare = (input.soundIsScare === true || input.speechIsScare === true) && input.trustedAudio === true
      if (audioScare && input.hasFrame === true) {
        // New evidence outranks an earlier visual-only candidate: the same
        // moment is allowed to become a confirmed scare.
        result = { status: 'confirmed', reason: 'trusted-audio+frame' }
      } else if (repeated) {
        result = { status: 'duplicate', reason: 'repeat:' + repeated.status }
      } else if (audioScare) {
        result = { status: 'insufficient', reason: 'audio-without-frame' }
      } else if (input.soundIsScare === true || input.speechIsScare === true) {
        result = { status: 'insufficient', reason: 'untrusted-audio' }
      } else if (kind === 'flash') {
        result = { status: 'insufficient', reason: 'visual-only' }
      } else {
        result = { status: 'insufficient', reason: 'no-evidence' }
      }
    }

    recent.push({ signature, at, status: result.status })
    if (result.status === 'confirmed') {
      lastConfirmedAt = at
      lastConfirmedId = candidateId
      lastConfirmedSegment = Number.isFinite(Number(input.segmentSeq)) ? Number(input.segmentSeq) : null
    }
    lastDecision = {
      candidateId,
      at,
      kind,
      sceneKind,
      status: result.status,
      reason: result.reason,
      hasFrame: input.hasFrame === true,
      trustedAudio: input.trustedAudio === true,
      frameAgeMs: Number.isFinite(Number(input.frameAgeMs)) ? Number(input.frameAgeMs) : null,
    }
    return { ...lastDecision, confirmed: result.status === 'confirmed' }
  }

  /** A confirmed scare happened this recently (and in the same segment when known). */
  function confirmedWithin(at = Date.now(), windowMs = fresh, { segmentSeq = null } = {}) {
    if (!(lastConfirmedAt > 0 && Number(at) - lastConfirmedAt <= Math.max(0, Number(windowMs) || 0))) return false
    if (segmentSeq !== null && lastConfirmedSegment !== null) return Number(segmentSeq) === lastConfirmedSegment
    return true
  }

  /** May a model `（吓）` tag be turned into an animation right now? */
  function tagAllowed(at = Date.now(), windowMs = fresh, options = {}) {
    return confirmedWithin(at, windowMs, options)
  }

  function lastConfirmed() {
    return { at: lastConfirmedAt, candidateId: lastConfirmedId, segmentSeq: lastConfirmedSegment }
  }

  function decision() {
    return lastDecision
  }

  function reset() {
    seq = 0
    lastConfirmedAt = 0
    lastConfirmedId = ''
    lastConfirmedSegment = null
    lastDecision = null
    recent = []
  }

  return { observe, confirmedWithin, tagAllowed, lastConfirmed, decision, reset }
}
