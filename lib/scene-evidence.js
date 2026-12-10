/**
 * When does one line become a credit sequence or a menu?
 *
 * A caption watermark can look like credits and suppress a wake in the middle
 * of a scene. Conversely, a save slot may look like ordinary dialogue unless
 * it is recognized as menu text.
 *
 * The fix is corroboration, not a bigger word list:
 *
 *   - one weak line (caption watermark, "谢谢观看") is never enough;
 *   - two weak lines still are not enough (a watermark plus a caption can
 *     appear back to back);
 *   - credits confirm on two strong staff lines, or one strong plus another
 *     distinct line;
 *   - menus confirm on two distinct lines with at least one strong one
 *     (save slots are strong and arrive as a list).
 *
 * Repeated readings of the same line are one piece of evidence, not two.
 *
 * Pure data in, pure data out, so a recorded session can be replayed offline.
 *
 * @module dsh-game-companion/lib/scene-evidence
 */

import { creditsStrength, menuStrength } from './scene-style.js'

/** Candidate lines older than this do not corroborate a new one. */
export const SCENE_EVIDENCE_WINDOW_MS = 8_000

const normalize = (value) => String(value ?? '')
  .normalize('NFKC')
  .replace(/[\s·・|｜:：,，.。;；!！?？]+/gu, '')
  .toLowerCase()

/** Two OCR readings of the same caption are one piece of evidence. */
function sameEvidence(left, right) {
  if (left === '' || right === '') return false
  if (left === right) return true
  // A longer OCR reading may only add a prefix to the same caption.
  return left.includes(right) || right.includes(left)
}

/**
 * @param {object} [options]
 * @param {number} [options.windowMs]
 */
export function createSceneEvidence({ windowMs = SCENE_EVIDENCE_WINDOW_MS } = {}) {
  const span = Math.max(1000, Number(windowMs) || SCENE_EVIDENCE_WINDOW_MS)
  /** @type {{credits: object[], menu: object[]}} */
  let pending = { credits: [], menu: [] }

  function prune(at) {
    for (const kind of ['credits', 'menu']) {
      pending[kind] = pending[kind].filter((entry) => at - entry.at <= span)
    }
  }

  /**
   * Feed one candidate line.
   *
   * @param {string} text
   * @param {number} [at]
   * @param {{source?: 'ocr'|'asr'}} [options] an audio line cannot confirm alone
   * @returns {{kind: 'credits'|'menu'|'', confirmed: boolean, distinct: number, strong: number, strength: number}}
   */
  function observe(text, at = Date.now(), options = {}) {
    const source = options.source === 'asr' ? 'asr' : 'ocr'
    const menu = menuStrength(text)
    const credits = creditsStrength(text)
    const kind = menu > 0 ? 'menu' : credits > 0 ? 'credits' : ''
    const strength = kind === 'menu' ? menu : kind === 'credits' ? credits : 0
    if (kind === '') return { kind: '', confirmed: false, distinct: 0, strong: 0, strength: 0 }
    prune(at)
    const key = normalize(text)
    const list = pending[kind]
    const seen = list.find((entry) => sameEvidence(key, entry.key))
    if (seen === undefined) {
      list.push({ key, at, strength, source })
    } else {
      if (strength > seen.strength) seen.strength = strength
      if (source === 'ocr') seen.source = 'ocr'
      seen.at = at
    }
    // Only text read from a frame can confirm a scene. A transcript can help
    // match duplicate readings, but ASR can invent a watermark out of music.
    const onScreen = list.filter((entry) => entry.source === 'ocr')
    const distinct = onScreen.length
    const strong = onScreen.filter((entry) => entry.strength >= 2).length
    const confirmed = distinct === 0
      ? false
      : kind === 'menu'
        ? distinct >= 2 && strong >= 1
        : strong >= 2 || (strong >= 1 && distinct >= 2)
    return { kind, confirmed, distinct, strong, strength }
  }

  function reset() {
    pending = { credits: [], menu: [] }
  }

  function snapshot(at = Date.now()) {
    prune(at)
    return {
      credits: pending.credits.map((entry) => ({ ...entry })),
      menu: pending.menu.map((entry) => ({ ...entry })),
    }
  }

  return { observe, reset, snapshot, windowMs: span }
}
