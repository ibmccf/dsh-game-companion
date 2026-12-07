/**
 * When a wake may go out — the parts that do not need a running capture.
 *
 * The 2026-12-07 《黑暗小红帽》 review found three cadence failures that are all
 * decisions, not I/O:
 *
 *  1. An ending card (`TRUE END 3 「狼一样的男人」`) arrived while the 45s reminder
 *     gap was still open, and the wake that should have named the ending never
 *     went out. An ending must outrank the cadence — but only once per card.
 *  2. After the ending the game returned to its title, which the scene gate calls
 *     a menu and suppresses. The streamer's goodbye and the wrap-up happened while
 *     the companion stayed silent for 40 seconds. One wrap-up wake per run is owed.
 *  3. The same OCR line was used as the reason for 15 wakes ("记录 3" on a load
 *     screen), which is what pushed replies toward scenery description. A repeated
 *     screen with no new audio and no cut is not news.
 *
 * Kept pure so the debrief can replay a session and check each refusal.
 *
 * @module dsh-game-companion/lib/wake-gate
 */

/**
 * Should an ending card earn a wake right now?
 *
 * Once per card, not once per window. The 2026-12-07 run could show two endings
 * seconds apart (a bad end, then the true end after a quick load), and a purely
 * time-based gate would have swallowed the second card — the one that names the
 * run. A *different* marker is therefore always news; the same marker still has
 * to wait out `gapMs` so OCR re-reads of one card do not re-wake.
 *
 * @param {object} [options]
 * @param {string|null} [options.marker] canonical marker of the card on screen
 * @param {number} [options.lastEndingWakeAt] when the previous ending wake went out
 * @param {string} [options.lastEndingMarker] marker of that previous ending wake
 * @param {number} [options.now]
 * @param {number} [options.gapMs]
 */
export function isEndingWakeFresh({
  marker = null,
  lastEndingWakeAt = 0,
  lastEndingMarker = '',
  now = 0,
  gapMs = 45_000,
} = {}) {
  if (marker === null || marker === undefined) return false
  const current = String(marker).trim()
  if (current === '') return false
  const last = Number(lastEndingWakeAt) || 0
  if (last === 0) return true
  const previous = String(lastEndingMarker === undefined || lastEndingMarker === null ? '' : lastEndingMarker).trim()
  // A different card is a different ending: it must not inherit the old gap.
  if (previous !== '' && previous !== current) return true
  return Number(now) - last > Math.max(0, Number(gapMs) || 0)
}

/** Is a wrap-up wake owed? At most one per run. */
export function isWrapUpDue({ pending = false, sent = false } = {}) {
  return pending === true && sent !== true
}

/**
 * Does the scene gate suppress this wake?
 *
 * A scare is always suppressed (the gate owns that), and so are credits and
 * menus — unless an ending/wrap-up wake outranks them, which is the one case the
 * old unconditional gate got wrong.
 */
export function isSceneSuppressed({ sceneKind = 'dialogue', priority = false } = {}) {
  if (sceneKind === 'scare') return true
  if (priority) return false
  return sceneKind === 'credits' || sceneKind === 'menu'
}

/**
 * Is this wake justified only by a screen line that already earned a wake?
 *
 * A cut still counts (the picture moved), and new speech still counts (someone
 * spoke). The same text on the same scene does not.
 */
export function isRepeatedScreenOnly({
  screenKey = '',
  lastWakeScreen = '',
  speechCount = 0,
  changeKind = '',
  priority = false,
} = {}) {
  if (priority) return false
  if (screenKey === '') return false
  if (speechCount > 0) return false
  if (changeKind === 'cut') return false
  return screenKey === lastWakeScreen
}
