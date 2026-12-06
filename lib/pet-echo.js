/**
 * When a standalone-pet line becomes a self-echo.
 *
 * A successful POST to the standalone app only means "queued"; the bubble may
 * be delayed, superseded by a higher-priority line, or never shown at all. The
 * app reports the real moments in its event stream:
 *
 *   bubbleShown   the text is on screen (OCR can read it back from now on)
 *   speechStarted the pet began speaking it (ASR can hear it from now on)
 *
 * The plugin's self-echo ring wants a timestamp and, for the audio path, a
 * "spoken" flag. This module turns one delivery observation into those entries
 * so the timing rule stays pure and testable:
 *
 *   - events available and bubbleShown seen -> register OCR echo at shownAt;
 *     when speech was requested and speechStarted seen -> register the spoken
 *     echo at speechAt;
 *   - speech requested but no speechStarted event -> register no spoken echo
 *     (a muted/skipped line must not teach the ASR filter to swallow real
 *     dialogue);
 *   - events unavailable or the bubble never shown -> degrade to the old
 *     send-time registration and say why, so the caller can log the fallback.
 *     The fallback timestamp is never presented as a "shown" moment.
 *
 * Pure computation, no I/O.
 *
 * @module dsh-game-companion/lib/pet-echo
 */

/**
 * @param {object} input
 * @param {{ ok: boolean, shownAt?: number, speechAt?: number, reason?: string }|null} input.delivery
 * @param {boolean} [input.spoken] speech was requested for this line
 * @param {number} input.sentAt epoch ms when the accepted POST returned
 * @returns {{
 *   mode: 'events'|'fallback',
 *   reason: string,
 *   entries: Array<{ at: number, spoken: boolean, basis: 'bubbleShown'|'speechStarted'|'send' }>,
 *   shownAt: number,
 *   speechAt: number,
 * }}
 */
export function planEchoRegistration({ delivery, spoken = false, sentAt = 0 } = {}) {
  const accepted = delivery !== null && typeof delivery === 'object' && delivery.ok === true
  const shownAt = accepted && Number(delivery.shownAt) > 0 ? Number(delivery.shownAt) : 0
  const speechAt = accepted && Number(delivery.speechAt) > 0 ? Number(delivery.speechAt) : 0
  const sendAt = Number(sentAt) > 0 ? Number(sentAt) : Date.now()

  if (shownAt <= 0) {
    return {
      mode: 'fallback',
      reason: String(delivery?.reason || (accepted ? 'no-bubbleShown' : 'events-unavailable')),
      entries: [{ at: sendAt, spoken: spoken === true, basis: 'send' }],
      shownAt: 0,
      speechAt: 0,
    }
  }

  const entries = [{ at: shownAt, spoken: false, basis: 'bubbleShown' }]
  if (spoken === true) {
    if (speechAt > 0) entries.push({ at: speechAt, spoken: true, basis: 'speechStarted' })
    return {
      mode: 'events',
      reason: speechAt > 0 ? '' : 'speech-event-missing',
      entries,
      shownAt,
      speechAt,
    }
  }
  return { mode: 'events', reason: '', entries, shownAt, speechAt: 0 }
}
