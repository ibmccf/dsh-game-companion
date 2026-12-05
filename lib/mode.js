/**
 * The one place that decides whether the puzzle extension is on.
 *
 * Historical note: this module used to describe two *exclusive* products and
 * carried `forcedOption()`, which silently overrode `autoNotify` and
 * `banterMode` while the puzzle mode was active. That semantic was replaced: the
 * watch companion always runs, and the puzzle layer is an overlay that may
 * suppress watch actions only through explicit policy knobs (see
 * `lib/overlay.js`). This module now only answers "is the overlay enabled".
 *
 * Pure functions, so `node --test` can pin the switch without a host.
 *
 * @module dsh-game-companion/lib/mode
 */

/** The watch companion; always on. */
export const MODE_WATCH = 'watch'

/** Watch + the puzzle overlay. */
export const MODE_PUZZLE = 'horror-puzzle'

/**
 * Normalize a stored value into a mode name.
 *
 * Unknown or missing values fall back to `watch` so a broken config can never
 * silently turn the extension on.
 *
 * @param {unknown} value raw configuration value
 * @returns {'watch'|'horror-puzzle'}
 */
export function resolveMode(value) {
  const text = String(value === undefined || value === null ? '' : value).trim().toLowerCase()
  if (text === 'horror-puzzle' || text === 'horrorpuzzle' || text === 'puzzle' || text === 'horror_puzzle') {
    return MODE_PUZZLE
  }
  return MODE_WATCH
}
