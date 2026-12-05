/**
 * The one place that decides which mode the plugin is in.
 *
 * Two modes exist:
 *  - `watch` (default): a companion that reacts when the picture changes.
 *  - `horror-puzzle`: a puzzle partner that stays quiet unless the player asks
 *    or a clue lands, records evidence, and never hands over an answer.
 *
 * All branching goes through this module instead of scattering `if (config.x)`
 * checks through the plugin, for two reasons: a single switch is what makes
 * "off means the behaviour of the previous build" testable, and the forced
 * overrides below are read-only — the user's stored config is never rewritten by
 * entering the mode.
 *
 * Pure functions only, so `node --test` covers the rules without a host.
 *
 * @module dsh-game-companion/lib/mode
 */

/** React to picture changes; the historical behaviour. */
export const MODE_WATCH = 'watch'

/** Horror-puzzle partner: evidence first, no proactive chatter, no spoilers. */
export const MODE_PUZZLE = 'horror-puzzle'

/** Marker that opens a puzzle-mode line (the pet shows only marked lines). */
export const PUZZLE_MARKER = '🧩'

/**
 * Settings that puzzle mode overrides while it is active.
 *
 * The values are what the rest of the plugin reads, but they are never persisted:
 * the configuration page keeps whatever the player chose for watch mode, so
 * leaving puzzle mode restores that behaviour untouched.
 */
const FORCED = {
  // Proactive change notices are the largest source of spoilers and noise: the
  // mode reacts to a question or a clue, not to a scene cut.
  autoNotify: false,
  // Banter is a different product (commentary). In a puzzle it competes with the
  // player's own thinking and with the hint budget.
  banterMode: 'off',
  // Only marked lines may reach the pet; in puzzle mode that means 🧩.
  petOnlyMarked: true,
}

/**
 * Normalize a stored value into a mode name.
 *
 * Unknown or missing values fall back to `watch` so a broken config can never
 * silently turn the puzzle machinery on.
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

/**
 * Read a setting through the mode's overrides.
 *
 * @param {string} mode result of {@link resolveMode}
 * @param {string} key configuration key
 * @param {unknown} configured value the player stored
 * @returns {unknown} the value the plugin should actually use
 */
export function forcedOption(mode, key, configured) {
  if (mode !== MODE_PUZZLE) return configured
  return Object.prototype.hasOwnProperty.call(FORCED, key) ? FORCED[key] : configured
}

/**
 * Is this a mode where the plugin may speak before being asked?
 *
 * @param {string} mode
 * @returns {boolean}
 */
export function allowsProactive(mode) {
  return mode !== MODE_PUZZLE
}
