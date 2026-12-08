/**
 * One cached画面 description per watched frame.
 *
 * Why a cache instead of a blocking call: a local vision model on a laptop GPU
 * costs a few hundred milliseconds warm and a minute on its first load. A wake
 * must not wait for either, so the first request runs in the background and the
 * wake only picks up a caption that already exists for the frame it is about.
 * `graceMs` gives a fast model one short chance to answer inside the same wake.
 *
 * A caption belongs to exactly one frame: when the sampler saves a new one, the
 * old text is no longer "what the screen shows" and must never be quoted again.
 * Staleness is therefore decided by frame identity first and by age second.
 *
 * The module is pure Node (no timers of its own, no HTTP): the caller passes a
 * `run(signal)` that performs the request, which keeps the transport testable.
 *
 * @module dsh-game-companion/lib/vision-caption
 */

/** How long a caption stays valid for the frame it was made from. */
export const DEFAULT_CAPTION_TTL_MS = 30_000

/** A model that answers inside this window may still ride the same wake. */
export const DEFAULT_CAPTION_GRACE_MS = 2500

/** At most one caption is remembered; the newest frame wins. */
export function createCaptionTracker(options = {}) {
  const ttlMs = Number.isFinite(options.ttlMs) && options.ttlMs >= 0 ? options.ttlMs : DEFAULT_CAPTION_TTL_MS
  const graceMs = Number.isFinite(options.graceMs) && options.graceMs >= 0 ? options.graceMs : DEFAULT_CAPTION_GRACE_MS
  const now = typeof options.now === 'function' ? options.now : Date.now
  /** @type {{frame: string, sampledAt: number, text: string, at: number}|null} */
  let cached = null
  /** @type {{frame: string, promise: Promise<object>, controller: AbortController}|null} */
  let job = null

  function valid(entry, framePath, sampledAt) {
    if (entry === null || entry.frame !== framePath) return false
    // A different sampling timestamp on the same path is a different moment.
    if (Number.isFinite(sampledAt) && sampledAt > 0 && entry.sampledAt !== sampledAt) return false
    return now() - entry.at <= ttlMs
  }

  /** The caption for this frame, or '' when there is nothing trustworthy to say. */
  function peek(framePath, sampledAt = 0) {
    return valid(cached, framePath, sampledAt) ? cached.text : ''
  }

  function cancel() {
    if (job !== null) {
      job.controller.abort()
      job = null
    }
  }

  function start(framePath, sampledAt, run) {
    const controller = new AbortController()
    const promise = Promise.resolve()
      .then(() => run(controller.signal))
      .then((result) => {
        if (result && result.ok === true && typeof result.caption === 'string' && result.caption.trim() !== '') {
          cached = { frame: framePath, sampledAt: Number.isFinite(sampledAt) ? sampledAt : 0, text: result.caption.trim(), at: now() }
          return { status: 'ok', caption: cached.text }
        }
        return { status: 'failed', reason: String((result && result.reason) || 'unknown') }
      })
      .catch((error) => {
        if (controller.signal.aborted) return { status: 'aborted', reason: 'aborted' }
        return { status: 'failed', reason: error instanceof Error ? error.message.slice(0, 80) : 'unknown' }
      })
      .finally(() => {
        if (job !== null && job.promise === promise) job = null
      })
    job = { frame: framePath, promise, controller }
    return promise
  }

  /**
   * Caption this frame, waiting at most `graceMs` for a fresh answer.
   *
   * @param {object} input
   * @param {string} input.framePath saved PNG of the frame the wake is about
   * @param {number} [input.sampledAt] its sampling time, so a reused path cannot serve an old text
   * @param {(signal: AbortSignal) => Promise<object>} input.run performs one inference
   * @param {number} [input.graceMs] override for this call
   * @returns {Promise<{status: string, caption: string, reason?: string}>}
   */
  async function attempt({ framePath, sampledAt = 0, run, graceMs: grace }) {
    if (typeof framePath !== 'string' || framePath === '' || typeof run !== 'function') {
      return { status: 'skipped', caption: '', reason: 'bad-input' }
    }
    const fresh = peek(framePath, sampledAt)
    if (fresh !== '') return { status: 'cached', caption: fresh }
    const wait = Number.isFinite(grace) && grace >= 0 ? grace : graceMs
    let pending
    if (job !== null && job.frame === framePath) {
      pending = job.promise
    } else if (job !== null) {
      // One inference at a time: a second model call would fight the first for
      // the same GPU and neither would finish inside the wake budget.
      return { status: 'busy', caption: '', reason: 'in-flight' }
    } else {
      pending = start(framePath, sampledAt, run)
    }
    const settled = wait === 0
      ? null
      : await Promise.race([pending, new Promise((resolve) => setTimeout(() => resolve(null), wait).unref?.())])
    if (settled !== null) {
      // The job finished inside the grace window; a success is in the cache.
      const caption = peek(framePath, sampledAt)
      return caption !== '' ? { status: settled.status, caption } : { status: settled.status, caption: '', reason: settled.reason }
    }
    // Still thinking: the wake goes out now and the text can ride the next one.
    const late = peek(framePath, sampledAt)
    return late !== '' ? { status: 'late', caption: late } : { status: 'pending', caption: '' }
  }

  return { peek, attempt, cancel, reset: () => { cancel(); cached = null } }
}
