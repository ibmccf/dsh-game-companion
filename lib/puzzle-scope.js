/**
 * Which puzzle may receive a hint, and how far it may go.
 *
 * The 2026-12-05 review: the plugin had a hard textual rule ("playerRequest
 * required") but no link to a real player turn, a puzzle or a segment. The model
 * could write the player's request itself, or carry an old request into a new
 * room. The rule was also binary: any request allowed any level.
 *
 * This scope keeps four facts:
 *
 *   - the open puzzle and the segment/room it belongs to;
 *   - the latest real player ask (message id, text, time);
 *   - the hint level actually authorized for this puzzle;
 *   - whether that authorization is still valid.
 *
 * Default level is the configured L2 (relate two clues, no operation). Without a
 * fresh player ask in the same scope, the scope refuses to raise above the
 * default. L3–L5 must be authorized by a player message id that arrived after
 * the scope opened; a segment/room/puzzle change or the TTL expires it.
 *
 * Pure data in, pure data out.
 *
 * @module dsh-game-companion/lib/puzzle-scope
 */

/** Longest an authorization survives without a new player ask. */
export const HINT_AUTH_TTL_MS = 120_000

export const MAX_HINT_LEVEL = 5

function clampLevel(value, fallback = 0) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return Math.max(0, Math.min(MAX_HINT_LEVEL, Math.round(number)))
}

/**
 * @param {object} [options]
 * @param {number} [options.defaultLevel] L0–L2; values above 2 are clamped.
 * @param {number} [options.ttlMs]
 */
export function createPuzzleScope({ defaultLevel = 2, ttlMs = HINT_AUTH_TTL_MS } = {}) {
  const baseLevel = Math.max(0, Math.min(2, clampLevel(defaultLevel, 2)))
  const ttl = Math.max(1_000, Number(ttlMs) || HINT_AUTH_TTL_MS)
  let scope = null
  let ask = null
  let authorization = null

  /** Open (or re-open) one puzzle. Switching puzzle drops any authorization. */
  function open({ puzzleId = '', room = '', segmentSeq = 0, at = Date.now() } = {}) {
    const id = String(puzzleId || '')
    if (id === '') return snapshot()
    if (scope === null || scope.puzzleId !== id) authorization = null
    scope = {
      puzzleId: id,
      room: String(room || ''),
      segmentSeq: Number.isFinite(Number(segmentSeq)) ? Number(segmentSeq) : 0,
      openedAt: Number(at) || Date.now(),
    }
    return snapshot()
  }

  function close() {
    scope = null
    authorization = null
    return snapshot()
  }

  /** Record the latest real player message (called only for source.kind === 'user'). */
  function noteAsk({ messageId = '', text = '', at = Date.now() } = {}) {
    const id = String(messageId || '')
    if (id === '') return null
    ask = { messageId: id, text: String(text || '').slice(0, 200), at: Number(at) || Date.now() }
    return { ...ask }
  }

  function sameScope({ puzzleId, segmentSeq, room } = {}) {
    if (scope === null) return false
    if (puzzleId !== undefined && String(puzzleId) !== scope.puzzleId) return false
    if (segmentSeq !== undefined && Number(segmentSeq) !== scope.segmentSeq) return false
    if (room !== undefined && room !== '' && scope.room !== '' && String(room) !== scope.room) return false
    return true
  }

  /**
   * Authorize a hint level for the open puzzle.
   *
   * @returns {{ok: boolean, level: number, reason: string, playerMessageId: string}}
   */
  function authorize({ puzzleId = '', level = 2, segmentSeq, room = '', at = Date.now() } = {}) {
    const now = Number(at) || Date.now()
    const wanted = clampLevel(level, baseLevel)
    if (scope === null) return { ok: false, level: baseLevel, reason: 'no-puzzle-scope', playerMessageId: '' }
    if (!sameScope({ puzzleId, segmentSeq, room })) {
      return { ok: false, level: baseLevel, reason: 'scope-changed', playerMessageId: '' }
    }
    if (ask === null) return { ok: false, level: baseLevel, reason: 'no-player-ask', playerMessageId: '' }
    if (now - ask.at > ttl) return { ok: false, level: baseLevel, reason: 'ask-stale', playerMessageId: ask.messageId }
    // Only a level above the default needs a question; L0–L2 stay available,
    // and an explicit lower request (e.g. "别剧透") is still recorded.
    authorization = {
      puzzleId: scope.puzzleId,
      level: wanted,
      playerMessageId: ask.messageId,
      at: now,
      segmentSeq: scope.segmentSeq,
      room: scope.room,
    }
    return { ok: true, level: wanted, reason: '', playerMessageId: ask.messageId }
  }

  /**
   * The level this puzzle may currently show.
   *
   * @returns {{level: number, authorized: boolean, reason: string, playerMessageId: string}}
   */
  function hintLevel({ puzzleId = '', segmentSeq, room = '', at = Date.now() } = {}) {
    const now = Number(at) || Date.now()
    if (authorization === null) return { level: baseLevel, authorized: false, reason: '', playerMessageId: '' }
    if (now - authorization.at > ttl) {
      authorization = null
      return { level: baseLevel, authorized: false, reason: 'authorization-expired', playerMessageId: '' }
    }
    if (!sameScope({ puzzleId, segmentSeq, room })) {
      authorization = null
      return { level: baseLevel, authorized: false, reason: 'scope-changed', playerMessageId: '' }
    }
    if (authorization.puzzleId !== scope.puzzleId) {
      authorization = null
      return { level: baseLevel, authorized: false, reason: 'puzzle-changed', playerMessageId: '' }
    }
    return {
      level: authorization.level,
      authorized: true,
      reason: '',
      playerMessageId: authorization.playerMessageId,
    }
  }

  function reset() {
    scope = null
    ask = null
    authorization = null
  }

  function snapshot() {
    return {
      scope: scope === null ? null : { ...scope },
      ask: ask === null ? null : { ...ask },
      authorization: authorization === null ? null : { ...authorization },
      defaultLevel: baseLevel,
      ttlMs: ttl,
    }
  }

  return { open, close, noteAsk, authorize, hintLevel, reset, snapshot, defaultLevel: baseLevel }
}
