/**
 * Run boundaries inside one recording.
 *
 * The 2026-12-05 review found a pre-roll preview, one `GAME OVER` + retry, and
 * the ending all in one session. Accumulating "the first time we saw X" across
 * those boundaries produced claims like "阿斑 stayed in the party" while the
 * game had already restarted. The scene gate only knows menu/credits; a failure
 * or a new run is not a menu, but it is a segment boundary all the same.
 *
 * This module names the boundary; the caller decides what to reset (items,
 * party, current puzzle, queued lines) and what to keep (cast facts).
 *
 * @module dsh-game-companion/lib/segment
 */

import { isEndingCard } from './ending-marker.js'

/** Failure screens that mean the current attempt ended. */
const FAILURE_RE = /^(?:game\s*over|you\s*died|游戏结束|遊戲結束|战斗失败|挑戰失敗|挑战失败|失败|你死了)[!.！。]*$/iu

/** A deliberate return to the title. */
const TITLE_RE = /^(?:返回标题|回到标题|返回主菜单|回到主菜单|标题画面|title\s*screen|return\s+to\s+title)[!.！。]*$/iu

/** A fresh attempt starts a new segment even after the title. */
const START_RE = /^(?:开始游戏|新游戏|重新开始|start(?:\s+game)?|new\s+game)[!.！。]*$/iu

/** A hard ending card; the recording is over even if credits are not readable. */
const ENDING_RE = /^(?:the\s*end|ture\s*end|true\s*end|全游戏[，,]\s*结束|全游戏结束|游戏结束|终|完结)[!.！。]*$/iu

/**
 * @param {string} text one OCR/ASR line
 * @returns {{kind: ''|'failure'|'title'|'start'|'ending', strong: boolean}}
 */
export function segmentBoundary(text) {
  const line = String(text ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim()
  if (line === '') return { kind: '', strong: false }
  if (FAILURE_RE.test(line)) return { kind: 'failure', strong: true }
  if (TITLE_RE.test(line)) return { kind: 'title', strong: true }
  if (START_RE.test(line)) return { kind: 'start', strong: true }
  if (ENDING_RE.test(line)) return { kind: 'ending', strong: true }
  // A card that carries an ending *title* after the marker — `TRUE END 3
  // 「狼一样的男人」`, `BAD END 2` — is the same boundary. The 2026-12-07 review had
  // exactly that line and the run boundary was never recorded.
  if (isEndingCard(line)) return { kind: 'ending', strong: true }
  return { kind: '', strong: false }
}

/**
 * Small state machine that emits one boundary per event, not one per repeated
 * OCR reading of the same screen.
 *
 * @param {object} [options]
 * @param {number} [options.dedupeMs] repeated readings inside this window are one event
 */
export function createSegmentTracker({ dedupeMs = 10_000 } = {}) {
  const dedupe = Math.max(0, Number(dedupeMs) || 0)
  let seq = 0
  let last = { kind: '', at: 0, seq: 0 }

  /**
   * @param {string} text
   * @param {number} [at]
   * @returns {{boundary: ''|'failure'|'title'|'ending', seq: number, changed: boolean}}
   */
  function observe(text, at = Date.now()) {
    const found = segmentBoundary(text)
    if (found.kind === '') return { boundary: '', seq, changed: false }
    if (last.kind === found.kind && last.at > 0 && at - last.at <= dedupe) {
      last.at = at
      return { boundary: found.kind, seq, changed: false }
    }
    seq += 1
    last = { kind: found.kind, at, seq }
    return { boundary: found.kind, seq, changed: true }
  }

  function reset() {
    seq = 0
    last = { kind: '', at: 0, seq: 0 }
  }

  return { observe, reset, current: () => ({ ...last }), seq: () => seq }
}
