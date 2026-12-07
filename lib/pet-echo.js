/**
 * When a standalone-pet line becomes a self-echo.
 *
 * A successful POST to the standalone app only means "queued"; the bubble may
 * be delayed, superseded by a higher-priority line, or never shown at all. The
 * app reports the real moments in its event stream:
 *
 *   bubbleShown    the text is on screen (OCR can read it back from now on)
 *   speechStarted  the pet began speaking it (the ASR path needs to know)
 *
 * One message yields at most ONE echo entry: bubbleShown is the registration
 * moment, and speechStarted only decides whether that entry is marked spoken
 * (the ASR filter ignores unspoken lines). Registering both events separately
 * would put the same sentence in the ring twice; registering the spoken entry
 * at speechStarted would also make the ASR window start after the bubble.
 *
 * If the event pull fails or the bubble is never shown, the plugin degrades to
 * the old send-time registration and says why; the fallback timestamp is never
 * presented as a "shown" moment. A line whose speech was requested but whose
 * speechStarted never arrived is registered as unspoken, so a muted/skipped
 * TTS does not teach the ASR filter to swallow real dialogue.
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
 *   entries: Array<{ at: number, spoken: boolean, basis: 'bubbleShown'|'send' }>,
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

  const spoke = spoken === true && speechAt > 0
  return {
    mode: 'events',
    reason: spoken === true && speechAt <= 0 ? 'speech-event-missing' : '',
    entries: [{ at: shownAt, spoken: spoke, basis: 'bubbleShown' }],
    shownAt,
    speechAt,
  }
}
