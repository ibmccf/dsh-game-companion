/**
 * Candidate visual moments that are not dialogue.
 *
 * The 2026-12-05 review: the companion only had material when OCR/ASR produced
 * a line, and said nothing when the picture itself carried the event (a room
 * change, a confirmed menu/credits screen, a run boundary). The plan's P2 asks
 * for a small, reliable set of no-dialogue events, first in shadow mode.
 *
 * This tracker decides only "is this a candidate worth recording": it needs a
 * quiet window since the last spoken/OCR line, dedupes repeated observations of
 * the same screen, and never invents a reaction. The caller logs it; whether a
 * future version may speak about it is a separate, reviewed step.
 *
 * @module dsh-game-companion/lib/visual-events
 */

export const VISUAL_QUIET_MS = 8_000
export const VISUAL_DEDUPE_MS = 15_000

/**
 * @param {object} [options]
 * @param {number} [options.quietMs]
 * @param {number} [options.dedupeMs]
 */
export function createVisualEvents({ quietMs = VISUAL_QUIET_MS, dedupeMs = VISUAL_DEDUPE_MS } = {}) {
  const quiet = Math.max(0, Number(quietMs) || 0)
  const dedupe = Math.max(0, Number(dedupeMs) || 0)
  let lastDialogueAt = 0
  const seen = new Map()

  /** A dialogue/OCR line arrived: the picture is not the only channel anymore. */
  function noteDialogue(at = Date.now()) {
    lastDialogueAt = Number(at) || Date.now()
  }

  /**
   * @param {object} input
   * @param {string} input.type 'room' | 'segment' | 'scene' | 'hud'
   * @param {string} [input.detail]
   * @param {number} [input.at]
   * @returns {{candidate: boolean, reason: string, quietForMs: number, type: string, detail: string}}
   */
  function observe({ type = '', detail = '', at = Date.now() } = {}) {
    const kind = String(type || '')
    const key = kind + '|' + String(detail || '')
    const now = Number(at) || Date.now()
    if (kind === '') return { candidate: false, reason: 'no-type', quietForMs: 0, type: kind, detail }
    const quietForMs = lastDialogueAt === 0 ? Infinity : Math.max(0, now - lastDialogueAt)
    if (quietForMs < quiet) {
      return { candidate: false, reason: 'dialogue-recent', quietForMs, type: kind, detail }
    }
    const previous = seen.get(key)
    if (previous !== undefined && now - previous <= dedupe) {
      return { candidate: false, reason: 'duplicate', quietForMs, type: kind, detail }
    }
    seen.set(key, now)
    if (seen.size > 80) {
      for (const [stampKey, stamp] of seen) {
        if (now - stamp > dedupe * 4) seen.delete(stampKey)
      }
    }
    return { candidate: true, reason: 'visual-only', quietForMs, type: kind, detail }
  }

  function reset() {
    lastDialogueAt = 0
    seen.clear()
  }

  return { noteDialogue, observe, reset }
}
