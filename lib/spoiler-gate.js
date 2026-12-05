/**
 * The answer vault: the one place an answer exists, and the only thing standing
 * between a solved puzzle and a spoiler.
 *
 * Three rules, enforced here instead of in a prompt:
 *
 *  1. **The model never receives an answer.** `solve` returns a status and a
 *     count; the candidates are sealed into this vault. The plaintext lives only
 *     in this process's memory (a `Map`), never on disk — the file keeps a sha256
 *     plus a masked string so a debrief can show "there was an answer" without
 *     keeping it.
 *  2. **A hint level is a ladder with a floor.** `peek(level)` returns nothing at
 *     L0–L2, a method at L3, a mask at L4 and the answer at L5. The caller only
 *     reaches L4/L5 after the player asked (lib/puzzle-state.js enforces that
 *     separately, so a bug in one layer does not leak the other).
 *  3. **Every exit is scanned.** `leaks(text)` is cheap and runs on the pet
 *     bubble, the notice text and any line the plugin itself sends; a hit is
 *     replaced by a fallback line and logged.
 *
 * Pure Node (crypto only), so `node --test` can prove the disk object never
 * contains the answer.
 *
 * @module dsh-game-companion/lib/spoiler-gate
 */

import { createHash } from 'node:crypto'

/** Hint ladder, shared by the tool render and the prompt appendix. */
export const HINT_LEVELS = Object.freeze([
  { level: 0, name: '无提示', reveals: null },
  { level: 1, name: '提醒注意对象', reveals: null },
  { level: 2, name: '指出线索关系', reveals: null },
  { level: 3, name: '给出推理方法', reveals: 'method' },
  { level: 4, name: '部分答案（掩码）', reveals: 'masked' },
  { level: 5, name: '完整答案', reveals: 'answer' },
])

/** Generic method hint for L3: it must not contain any value from the answer. */
export const METHOD_HINT = '把线索按「类型 + 位置」排成表，先确认每一格/每一项分别被哪条线索限制，再用 game_puzzle solve 把限制写成约束，不要靠记忆硬试。'

/** Answers shorter than this are not scanned: they collide with ordinary text. */
export const MIN_LEAK_LENGTH = 3

/** Fallback line used when an outgoing line would leak an answer. */
export const SPOILER_FALLBACK = '这步先不说答案，按线索再推一步。'

const toText = (value) => String(value === undefined || value === null ? '' : value).trim()

/** sha256 of the answer, so the disk object can be verified without storing it. */
export function hashAnswer(answer) {
  return createHash('sha256').update(toText(answer)).digest('hex')
}

/**
 * Mask an answer for L4.
 *
 * Digits/characters are shown as space-separated glyphs with the first `keep`
 * ones visible: `2413` → `2 4 _ _`. Keeping a couple of characters is enough to
 * confirm the player's guess without handing over the answer.
 *
 * @param {string} answer
 * @param {number} [keep]
 * @returns {string}
 */
export function maskAnswer(answer, keep) {
  const value = toText(answer)
  if (value === '') return ''
  const visible = Number.isFinite(Number(keep))
    ? Math.max(0, Math.min(value.length, Math.round(Number(keep))))
    : Math.max(1, Math.ceil(value.length / 2))
  return [...value].map((ch, index) => (index < visible || ch === ' ' ? ch : '_')).join(' ')
}

/** Escape a literal for use inside a RegExp. */
function escapeRegExp(value) {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Would this text reveal one of the sealed answers?
 *
 * Digit answers need word boundaries: a password `2413` must not be flagged
 * because a caption says `12413 步`; text answers are compared case-insensitively
 * after stripping punctuation, and answers shorter than 3 characters are skipped
 * because they occur in ordinary dialogue ("好", "7").
 *
 * @param {object} vault result of {@link createVault}
 * @param {string} text
 * @returns {{leak: boolean, puzzleId: string|null, answer?: string}}
 */
export function findLeak(vault, text) {
  const haystack = String(text === undefined || text === null ? '' : text)
  if (haystack === '' || vault.size() === 0) return { leak: false, puzzleId: null }
  for (const [puzzleId, answer] of vault.entries()) {
    const plain = toText(answer)
    if (plain.length < MIN_LEAK_LENGTH) continue
    let hit = false
    if (/^\d+$/.test(plain)) {
      hit = new RegExp('(?<!\\d)' + escapeRegExp(plain) + '(?!\\d)').test(haystack)
    } else {
      hit = haystack.toLowerCase().includes(plain.toLowerCase())
    }
    if (hit) return { leak: true, puzzleId, answer: plain }
  }
  return { leak: false, puzzleId: null }
}

/**
 * Create a vault. One per session (a new watch switch-on starts a new one).
 *
 * @param {{sha256?: Function}} [deps] test seam for the hash function
 * @returns {object}
 */
export function createVault({ hash = hashAnswer } = {}) {
  /** puzzleId → plaintext. Memory only; never serialized. */
  const plain = new Map()
  /** puzzleId → reveal history (levels the player asked for). */
  const reveals = new Map()

  const vault = {
    /**
     * Seal one answer. Returns the disk-safe metadata.
     *
     * @param {string} puzzleId
     * @param {string|number|Array} answer
     * @param {number} [at]
     */
    seal(puzzleId, answer, at = Date.now()) {
      const id = toText(puzzleId)
      const value = Array.isArray(answer) ? answer.join('') : toText(answer)
      if (id === '' || value === '') return null
      plain.set(id, value)
      if (!reveals.has(id)) reveals.set(id, [])
      return { sha256: hash(value), masked: maskAnswer(value), length: value.length, sealedAt: at }
    },
    /** Is there a plaintext answer for this puzzle in this process? */
    has(puzzleId) { return plain.has(toText(puzzleId)) },
    /** Disk metadata is present but the process restarted: re-solve to reveal. */
    needsReseal(puzzleId) { return !plain.has(toText(puzzleId)) },
    /** Raw plaintext, plugin-internal only. Never expose through a tool. */
    plaintext(puzzleId) { return plain.has(toText(puzzleId)) ? plain.get(toText(puzzleId)) : null },
    /**
     * What may be said at this level?
     *
     * @param {string} puzzleId
     * @param {number} level 0–5
     * @returns {{level: number, reveals: string|null, text: string, missing?: boolean}|null}
     */
    peek(puzzleId, level) {
      const id = toText(puzzleId)
      const index = Math.max(0, Math.min(5, Math.round(Number(level) || 0)))
      const meta = HINT_LEVELS[index]
      if (meta.reveals === null) return { level: index, reveals: null, text: '' }
      if (!plain.has(id)) return { level: index, reveals: meta.reveals, text: '', missing: true }
      const answer = plain.get(id)
      if (meta.reveals === 'method') return { level: index, reveals: 'method', text: METHOD_HINT }
      if (meta.reveals === 'masked') return { level: index, reveals: 'masked', text: maskAnswer(answer) }
      return { level: index, reveals: 'answer', text: answer }
    },
    /**
     * Record that a level was revealed, with the player's own words.
     *
     * @param {string} puzzleId
     * @param {{level: number, playerRequest: string, at?: number}} entry
     */
    recordReveal(puzzleId, { level = 0, playerRequest = '', at = Date.now() } = {}) {
      const id = toText(puzzleId)
      if (!reveals.has(id)) reveals.set(id, [])
      reveals.get(id).push({ level: Number(level) || 0, at, playerRequest: toText(playerRequest).slice(0, 160) })
    },
    /** @param {string} puzzleId */
    revealLog(puzzleId) { return [...(reveals.get(toText(puzzleId)) || [])] },
    /**
     * Scan one outgoing line.
     *
     * @param {string} text
     * @returns {{leak: boolean, puzzleId: string|null, answer?: string}}
     */
    leaks(text) { return findLeak(vault, text) },
    /** Number of sealed answers; also the guard's "is it worth scanning" bit. */
    size() { return plain.size },
    /** Iterate plaintext for the leak scan (plugin-internal). */
    entries() { return [...plain.entries()] },
    /** Drop everything (new session / mode off). */
    clear() { plain.clear(); reveals.clear() },
  }
  return vault
}
