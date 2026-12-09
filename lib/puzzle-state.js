/**
 * Puzzle state: clues and the puzzles they point at.
 *
 * The split between this module and the model is deliberate. The model reads the
 * screen (through evidence ids) and words the hint; this module owns the book-
 * keeping that a language model is bad at: deduplicating a clue seen ten times,
 * refusing a clue that cites no evidence, keeping a puzzle's clue list in sync,
 * and rendering a short digest that does not grow with the session.
 *
 * Two rules are enforced here rather than in the prompt, because a prompt is a
 * suggestion and these have to hold:
 *
 *  1. **No evidence, no observation.** A clue with an empty `evidence` array is
 *     coerced to `layer: 'hypothesis'`; hypotheses never reach the digest, so a
 *     guess cannot quietly become a setting.
 *  2. **A hint level only moves on the player's word.** `advanceHint` refuses
 *     without `playerRequest`, whatever the model claims.
 *
 * Pure data in, pure data out (no I/O), so `node --test` can replay a session.
 *
 * @module dsh-game-companion/lib/puzzle-state
 */

/** Ring limits; the digest only ever shows recent, unsolved items. */
export const PUZZLE_LIMITS = { clues: 200, puzzles: 60 }

/** How much of the digest a prompt can afford. */
export const PUZZLE_DIGEST_BUDGET = 300

/** The three epistemic layers, strongest first. */
export const LAYERS = ['observation', 'inference', 'hypothesis']

/** Puzzle lifecycle. */
export const PUZZLE_STATUS = ['unsolved', 'candidate', 'solved', 'abandoned']

/** What a clue can be. `text` is for rules written out in words. */
export const CLUE_KINDS = ['number', 'date', 'roman', 'chineseNumber', 'symbol', 'color', 'direction', 'text']

function text(value, max) {
  return String(value === undefined || value === null ? '' : value).trim().slice(0, max)
}

function normalizeLayer(layer) {
  return LAYERS.includes(layer) ? layer : 'observation'
}

/** A stable key for "the same clue", independent of where it was seen. */
export function clueKey(kind, value) {
  return String(kind) + '\u0000' + String(value).trim()
}

/**
 * Normalize one clue. Returns null when there is nothing to store.
 *
 * @param {object} input
 * @returns {object|null}
 */
export function normalizeClue(input = {}) {
  const kind = CLUE_KINDS.includes(input.kind) ? input.kind : 'text'
  const value = text(input.value, 80)
  if (value === '') return null
  const evidence = Array.isArray(input.evidence)
    ? input.evidence.map((id) => text(id, 24)).filter((id) => id !== '')
    : []
  // Rule 1: an unsupported claim is a hypothesis, whatever the caller said.
  const layer = evidence.length === 0 ? 'hypothesis' : normalizeLayer(input.layer)
  const linkedPuzzles = Array.isArray(input.linkedPuzzles)
    ? [...new Set(input.linkedPuzzles.map((id) => text(id, 24)).filter((id) => id !== ''))]
    : []
  return {
    kind,
    value,
    location: text(input.location, 40),
    evidence: [...new Set(evidence)],
    ...(input.evidenceScope && evidence.length ? { evidenceScope: String(input.evidenceScope) } : {}),
    layer,
    linkedPuzzles,
    hits: Number.isFinite(Number(input.hits)) ? Math.max(1, Math.round(Number(input.hits))) : 1,
    firstSeen: Number.isFinite(Number(input.firstSeen)) ? Number(input.firstSeen) : null,
    lastSeen: Number.isFinite(Number(input.lastSeen)) ? Number(input.lastSeen) : null,
  }
}

/**
 * Insert or update a clue, keyed by kind + value.
 *
 * The value comparison is exact on purpose: OCR reading `2413` as `2418` is a
 * different clue, and fuzzy-merging it would hide a misread behind a guess.
 *
 * @param {object[]} clues
 * @param {object} entry
 * @param {number} [at]
 * @returns {{clues: object[], created: boolean, updated: boolean, clue: object|null, coerced: boolean}}
 */
export function upsertClue(clues, entry, at = Date.now()) {
  const rows = Array.isArray(clues) ? clues.slice() : []
  const normalized = normalizeClue({ ...entry, firstSeen: at, lastSeen: at })
  if (normalized === null) {
    return { clues: rows, created: false, updated: false, clue: null, coerced: false }
  }
  const key = clueKey(normalized.kind, normalized.value)
  const index = rows.findIndex((row) => row.reviewStatus !== 'invalidated' && clueKey(row.kind, row.value) === key)
  if (index >= 0) {
    const previous = rows[index]
    const merged = {
      ...previous,
      lastSeen: at,
      hits: (Number(previous.hits) || 1) + 1,
      location: previous.location || normalized.location,
      evidence: [...new Set([...(previous.evidence || []), ...normalized.evidence])],
      linkedPuzzles: [...new Set([...(previous.linkedPuzzles || []), ...normalized.linkedPuzzles])],
      // Evidence can upgrade a hypothesis into an observation; never the reverse.
      layer: rankLayer(normalized.layer) > rankLayer(previous.layer) ? normalized.layer : previous.layer,
    }
    if (!previous.evidence?.length && normalized.evidenceScope) merged.evidenceScope = normalized.evidenceScope
    else if (normalized.evidence.length && previous.evidenceScope !== normalized.evidenceScope) delete merged.evidenceScope
    if (merged.evidence.length === 0) merged.layer = 'hypothesis'
    rows[index] = merged
    return { clues: rows, created: false, updated: true, clue: merged, coerced: normalized.layer === 'hypothesis' && (entry.layer || 'observation') !== 'hypothesis' }
  }
  const lastId = rows.reduce((max, row) => Math.max(max, Number(/^c_(\d+)$/.exec(row.clueId)?.[1]) || 0), 0)
  const stored = {
    ...normalized,
    clueId: 'c_' + String(lastId + 1).padStart(3, '0'),
    firstSeen: normalized.firstSeen === null ? at : normalized.firstSeen,
    lastSeen: normalized.lastSeen === null ? at : normalized.lastSeen,
  }
  rows.push(stored)
  while (rows.length > PUZZLE_LIMITS.clues) rows.shift()
  return { clues: rows, created: true, updated: false, clue: stored, coerced: normalized.layer === 'hypothesis' && (entry.layer || 'observation') !== 'hypothesis' }
}

/** Higher is stronger; used to keep the strongest layer across updates. */
function rankLayer(layer) {
  const index = LAYERS.indexOf(layer)
  return index < 0 ? 0 : LAYERS.length - index
}

/**
 * Normalize one puzzle.
 *
 * @param {object} input
 * @returns {object|null}
 */
export function normalizePuzzle(input = {}) {
  const description = text(input.description, 120)
  if (description === '') return null
  const clues = Array.isArray(input.clues)
    ? [...new Set(input.clues.map((id) => text(id, 24)).filter((id) => id !== ''))]
    : []
  const status = PUZZLE_STATUS.includes(input.status) ? input.status : 'unsolved'
  const hintLevel = Number.isFinite(Number(input.hintLevel))
    ? Math.max(0, Math.min(5, Math.round(Number(input.hintLevel))))
    : 0
  return {
    location: text(input.location, 40),
    description,
    target: text(input.target, 80),
    clues,
    status,
    hintLevel,
    evidence: Array.isArray(input.evidence)
      ? [...new Set(input.evidence.map((id) => text(id, 24)).filter((id) => id !== ''))]
      : [],
    constraints: input.constraints && typeof input.constraints === 'object' ? input.constraints : null,
    solverResult: input.solverResult && typeof input.solverResult === 'object' ? input.solverResult : null,
    // Vault metadata only (sha256 + mask); the plaintext never reaches this file.
    vault: input.vault && typeof input.vault === 'object'
      ? {
        sha256: text(input.vault.sha256, 64),
        masked: text(input.vault.masked, 120),
        length: Math.max(0, Math.round(Number(input.vault.length) || 0)),
        sealedAt: Number(input.vault.sealedAt) || null,
      }
      : null,
    hintHistory: Array.isArray(input.hintHistory)
      ? input.hintHistory.slice(-20).map((entry) => ({
        at: Number(entry && entry.at) || 0,
        from: Math.max(0, Math.min(5, Math.round(Number(entry && entry.from) || 0))),
        to: Math.max(0, Math.min(5, Math.round(Number(entry && entry.to) || 0))),
        playerRequest: text(entry && entry.playerRequest, 120),
      }))
      : [],
    solvedAt: Number(input.solvedAt) || null,
  }
}

/**
 * Insert or update a puzzle, keyed by its description.
 *
 * @param {object[]} puzzles
 * @param {object} entry
 * @param {number} [at]
 * @returns {{puzzles: object[], created: boolean, puzzle: object|null}}
 */
export function upsertPuzzle(puzzles, entry, at = Date.now()) {
  const rows = Array.isArray(puzzles) ? puzzles.slice() : []
  const normalized = normalizePuzzle(entry)
  if (normalized === null) return { puzzles: rows, created: false, puzzle: null }
  const index = rows.findIndex((row) => row.description === normalized.description
    && String(row.location || '') === normalized.location)
  if (index >= 0) {
    const previous = rows[index]
    const merged = {
      ...previous,
      ...normalized,
      // A solved puzzle does not silently reopen, and a manual status wins.
      status: previous.status === 'solved' || normalized.status === 'solved'
        ? 'solved'
        : normalized.status,
      // A later call without a target must not erase the card's target.
      target: normalized.target || previous.target || '',
      clues: [...new Set([...(previous.clues || []), ...normalized.clues])],
      evidence: [...new Set([...(previous.evidence || []), ...normalized.evidence])],
      hintLevel: Math.max(Number(previous.hintLevel) || 0, normalized.hintLevel),
      hintHistory: [...(Array.isArray(previous.hintHistory) ? previous.hintHistory : []), ...normalized.hintHistory].slice(-20),
      constraints: normalized.constraints || previous.constraints || null,
      solverResult: normalized.solverResult || previous.solverResult || null,
      vault: normalized.vault || previous.vault || null,
      solvedAt: previous.solvedAt || normalized.solvedAt || null,
    }
    rows[index] = merged
    return { puzzles: rows, created: false, puzzle: merged }
  }
  const stored = { ...normalized, puzzleId: 'p_' + String(rows.length + 1).padStart(3, '0') }
  rows.push(stored)
  while (rows.length > PUZZLE_LIMITS.puzzles) rows.shift()
  return { puzzles: rows, created: true, puzzle: stored }
}

/**
 * Keep the two sides of a clue ↔ puzzle link in sync.
 *
 * @param {object[]} puzzles
 * @param {object[]} clues
 * @param {string} puzzleId
 * @param {string} clueId
 * @returns {{puzzles: object[], clues: object[], ok: boolean, reason?: string}}
 */
export function linkClueToPuzzle(puzzles, clues, puzzleId, clueId) {
  const nextPuzzles = Array.isArray(puzzles) ? puzzles.slice() : []
  const nextClues = Array.isArray(clues) ? clues.slice() : []
  const puzzleIndex = nextPuzzles.findIndex((row) => row.puzzleId === puzzleId)
  if (puzzleIndex < 0) return { puzzles: nextPuzzles, clues: nextClues, ok: false, reason: '没有这个谜题：' + puzzleId }
  const clueIndex = nextClues.findIndex((row) => row.clueId === clueId && row.reviewStatus !== 'invalidated')
  if (clueIndex < 0) return { puzzles: nextPuzzles, clues: nextClues, ok: false, reason: '没有这条线索：' + clueId }
  const puzzle = nextPuzzles[puzzleIndex]
  if (!(puzzle.clues || []).includes(clueId)) {
    nextPuzzles[puzzleIndex] = { ...puzzle, clues: [...(puzzle.clues || []), clueId] }
  }
  const clue = nextClues[clueIndex]
  if (!(clue.linkedPuzzles || []).includes(puzzleId)) {
    nextClues[clueIndex] = { ...clue, linkedPuzzles: [...(clue.linkedPuzzles || []), puzzleId] }
  }
  return { puzzles: nextPuzzles, clues: nextClues, ok: true }
}

/**
 * Raise a puzzle's hint level — only on the player's own request.
 *
 * Rule 2. The model may not decide that this is a good moment for more help;
 * "the player asked" is the whole permission model, and the request is stored so
 * a debrief can show why a level moved.
 *
 * @param {object} puzzle
 * @param {object} input
 * @param {string} input.playerRequest the player's own words
 * @param {number} [input.levels]
 * @param {number} [at]
 * @returns {{puzzle: object, ok: boolean, reason?: string}}
 */
export function advanceHint(puzzle, { playerRequest = '', levels = 1 } = {}, at = Date.now()) {
  const request = text(playerRequest, 120)
  if (request === '') {
    return { puzzle, ok: false, reason: '需要玩家明确要求才能提高提示等级：把玩家原话传进 playerRequest。' }
  }
  const current = Math.max(0, Math.min(5, Math.round(Number(puzzle && puzzle.hintLevel) || 0)))
  if (current >= 5) return { puzzle, ok: false, reason: '已经是 L5（完整答案），没有更高的等级了。' }
  const step = Number.isFinite(Number(levels)) ? Math.max(1, Math.min(5, Math.round(Number(levels)))) : 1
  const next = Math.min(5, current + step)
  return {
    puzzle: {
      ...puzzle,
      hintLevel: next,
      hintHistory: [
        ...(Array.isArray(puzzle && puzzle.hintHistory) ? puzzle.hintHistory : []),
        { at, from: current, to: next, playerRequest: request },
      ],
    },
    ok: true,
  }
}

/**
 * Mark a puzzle solved. The status is a fact about the game, not a hint level, so
 * it does not need a player request.
 *
 * @param {object} puzzle
 * @param {number} [at]
 * @returns {object}
 */
export function markSolved(puzzle, at = Date.now()) {
  return { ...puzzle, status: 'solved', solvedAt: at, hintLevel: Math.max(0, Number(puzzle && puzzle.hintLevel) || 0) }
}

/**
 * Render the `[谜题]` block for a prompt.
 *
 * Solved and abandoned puzzles are left out: a prompt is not a logbook, and the
 * budget has to stay small however long the session runs. When `focus` names the
 * puzzle currently in scope, it is printed first with the level the player has
 * actually authorized — before older clues and loose values.
 *
 * @param {{puzzles?: object[], clues?: object[]}} state
 * @param {{budget?: number, focus?: object}} [options]
 *   `focus = { puzzleId, description, target, level, authorized }`
 * @returns {string} empty when there is nothing worth showing
 */
export function formatPuzzleDigest({ puzzles = [], clues = [] } = {}, { budget = PUZZLE_DIGEST_BUDGET, focus = null } = {}) {
  const open = (Array.isArray(puzzles) ? puzzles : []).filter((puzzle) => puzzle.status !== 'solved' && puzzle.status !== 'abandoned')
  const activeClues = (Array.isArray(clues) ? clues : []).filter((clue) => clue.reviewStatus !== 'invalidated')
  const byId = new Map(activeClues.map((clue) => [clue.clueId, clue]))
  const lines = []
  let used = 0
  const push = (line) => {
    if (used + line.length + 1 > budget) return false
    lines.push(line)
    used += line.length + 1
    return true
  }
  if (focus && focus.puzzleId) {
    const label = focus.description || focus.puzzleId
    const target = focus.target ? '，目标：' + focus.target : ''
    push('当前机关：' + label + target + '（' + (focus.authorized ? '已授权 L' + focus.level : '默认 L' + focus.level) + '）')
  }
  for (const puzzle of open.slice(0, 4)) {
    const name = (puzzle.location ? puzzle.location + '·' : '') + puzzle.description
    const clueIds = Array.isArray(puzzle.clues) ? puzzle.clues : []
    // A hypothesis linked to a puzzle is still a guess: it must not read like a
    // clue the game actually showed.
    const known = clueIds.map((id) => byId.get(id)).filter((clue) => clue && clue.layer !== 'hypothesis')
    const head = '未解：' + name + '（线索 ' + known.length + ' 条，提示 L' + (Number(puzzle.hintLevel) || 0) + '）'
    if (!push(head)) break
    const values = known.slice(-4).map((clue) => clue.value + (clue.location ? '（' + clue.location + '）' : '')).join(' / ')
    if (values !== '') push('  线索：' + values)
  }
  // Clues that are not yet attached to a puzzle are still worth mentioning: the
  // model may be the one who has to notice that they belong together.
  const loose = activeClues
    .filter((clue) => clue.layer !== 'hypothesis' && (clue.linkedPuzzles || []).length === 0)
    .slice(-5)
  if (loose.length > 0) {
    push((open.length > 0 ? '未归类线索：' : '本局线索：') + loose.map((clue) => clue.value.slice(0, 80) + (clue.location ? '（' + clue.location + '）' : '')).join(' / '))
  }
  return lines.join('\n')
}
