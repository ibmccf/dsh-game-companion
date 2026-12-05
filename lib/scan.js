/**
 * When the static clue scan should run.
 *
 * The sampler only works when the picture changes; a room with a number painted
 * on the wall is exactly the case where nothing moves and the clue is still
 * there. The scan channel closes that hole with a slow timer of its own.
 *
 * Kept as pure arithmetic so the timing rule is testable: a scan every N seconds,
 * and `0` disables the channel (never "scan every frame", which is what a naive
 * `now - lastAt >= 0` would do).
 *
 * @module dsh-game-companion/lib/scan
 */

/** Minimum usable scan period, in seconds; below this it is just the sampler. */
export const MIN_SCAN_SEC = 5

/**
 * Convert a configured period to milliseconds.
 *
 * @param {number} sec configured seconds; 0 disables
 * @returns {number} 0 when disabled, at least MIN_SCAN_SEC otherwise
 */
export function scanIntervalMs(sec) {
  const seconds = Number(sec)
  if (!Number.isFinite(seconds) || seconds <= 0) return 0
  return Math.max(MIN_SCAN_SEC, Math.floor(seconds)) * 1000
}

/**
 * Is a scan due?
 *
 * @param {number} now epoch ms
 * @param {number} lastAt epoch ms of the previous scan (0 = never)
 * @param {number} sec configured period
 * @returns {boolean}
 */
export function isScanDue(now, lastAt, sec) {
  const interval = scanIntervalMs(sec)
  if (interval === 0) return false
  const previous = Number(lastAt)
  if (!Number.isFinite(previous) || previous <= 0) return true
  return Number(now) - previous >= interval
}
