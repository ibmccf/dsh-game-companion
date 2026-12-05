/**
 * Golden values captured from the watch behaviour before the overlay refactor.
 *
 * These are deliberately literals: they are the regression contract. A change to
 * the pure helper that moves one of them is a watch-behaviour change and has to
 * be argued for, not silently accepted.
 *
 * @module dsh-game-companion/tests/helpers/overlay-fixtures
 */

/** `game_look` widths: the 640 preview and the full configured width (1280). */
export const PK_LOOK_WIDTHS = Object.freeze({ preview: 640, hd: 1280 })

/** The historical watch marker and its length cap. */
export const PK_WATCH_MARKER = '🐟'

/** The overlay marker; only accepted while the overlay is on. */
export const PK_PUZZLE_MARKER = '🧩'
