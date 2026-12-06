/**
 * What may reach a pet bubble — and how long it may be.
 *
 * The 2026-12-05 review found two separate failures:
 *
 *  - a reply of 114 visible characters reached the bubble and the TTS, because
 *    three different caps coexisted (prompt 60, wake 120, pet 120);
 *  - one reply kept writing `user[肥鱼实况] …` and a copy of the next prompt after
 *    its first sentence, and the prefix rule happily showed it.
 *
 * The contract is therefore one place that every automatic bubble passes
 * through: normalise, reject prompt/role leakage, then cut to a grapheme budget
 * that fits next to the player while they watch. The chat answer is untouched —
 * the player still gets the full text in the conversation; only the bubble and
 * its speech are constrained.
 *
 * Pure and dependency free so it can be replayed offline.
 *
 * @module dsh-game-companion/lib/pet-contract
 */

/** Normal proactive companion line: short enough to read in one glance. */
export const PET_LINE_CAP = 28

/** Puzzle line: one extra clause is allowed so a clue can name its relation. */
export const PET_PUZZLE_CAP = 32

/** HUD-fact line: same as a normal line; a fact needs no ornament. */
export const PET_FACT_CAP = 28

/** Minimum gap between two spoken lines; a burst is what trips provider 429s. */
export const PET_SPEAK_MIN_GAP_MS = 8_000

/**
 * Decide whether a line should be spoken.
 *
 * A provider rate limit (the 2026-12-05 run: 28 of 139 synthesis calls returned
 * HTTP 429) must not cost the bubble. Speech is skipped while the provider is
 * backing off, or when recent lines already used the voice channel; the bubble
 * still appears and the degradation is logged by the caller.
 *
 * @param {object} [input]
 * @param {boolean} [input.wanted] speech was requested and enabled
 * @param {number} [input.now]
 * @param {number} [input.lastSpokenAt]
 * @param {number} [input.backoffUntil]
 * @param {number} [input.minGapMs]
 * @returns {{speak: boolean, reason: string}}
 */
export function speechPlan({
  wanted = false,
  now = 0,
  lastSpokenAt = 0,
  backoffUntil = 0,
  minGapMs = PET_SPEAK_MIN_GAP_MS,
} = {}) {
  if (!wanted) return { speak: false, reason: 'off' }
  if (Number(now) < Number(backoffUntil)) return { speak: false, reason: 'backoff' }
  const gap = Math.max(0, Number(minGapMs) || 0)
  if (Number(lastSpokenAt) > 0 && Number(now) - Number(lastSpokenAt) < gap) {
    return { speak: false, reason: 'spacing' }
  }
  return { speak: true, reason: '' }
}

/**
 * Text that can only have come from a prompt, a role header or a previous reply.
 * A companion line is never allowed to echo these back into the bubble.
 */
const LEAK_PATTERNS = [
  { re: /user\s*\[/iu, reason: 'role-header' },
  { re: /\[\s*(?:user|assistant|system|肥鱼实况)\s*\]/iu, reason: 'role-header' },
  { re: /【\s*(?:解谜扩展|谜题|肥鱼实况)/u, reason: 'prompt-template' },
  { re: /回复规则|你是坐在玩家旁边的|本条消息已附图|不要直接给答案|（如果值得说|记得以\s*$/u, reason: 'prompt-template' },
  { re: /game_(?:look|events|clues|memory|puzzle|world|classify)/iu, reason: 'tool-name' },
  { re: /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/iu, reason: 'markup' },
]

/**
 * Why this raw text may not be shown at all, or '' when it is merely long.
 *
 * @param {unknown} raw
 * @returns {string}
 */
export function leakReason(raw) {
  const text = String(raw === undefined || raw === null ? '' : raw)
  if (text.trim() === '') return ''
  for (const { re, reason } of LEAK_PATTERNS) {
    if (re.test(text)) return reason
  }
  return ''
}

/** Count user-perceived characters (emoji, combining marks and ZWJ stay whole). */
export function graphemeLength(text) {
  const value = String(text === undefined || text === null ? '' : text)
  if (value === '') return 0
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    let count = 0
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
    for (const _ of segmenter.segment(value)) count += 1
    return count
  }
  return Array.from(value).length
}

/** Split into user-perceived characters. */
export function graphemes(text) {
  const value = String(text === undefined || text === null ? '' : text)
  if (value === '') return []
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
    return Array.from(segmenter.segment(value), (part) => part.segment)
  }
  return Array.from(value)
}

/**
 * Strip what a bubble cannot render: code fences, markdown images/links/marks,
 * bold markers and line breaks. The result is one display line.
 */
export function cleanPetText(raw) {
  return String(raw === undefined || raw === null ? '' : raw)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const SENTENCE_ENDS = '。！？'

/**
 * Shape one model text into a bubble line.
 *
 * Order matters: a prompt/role leak is rejected even if its visible part would
 * be short, because the leak is a sign the reply itself is malformed. A clean
 * long line is shortened at the last sentence boundary that fits, otherwise at
 * the budget (reserving one grapheme for the ellipsis).
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {number} [options.limit] grapheme budget
 * @returns {{ok: boolean, text: string, reason: string, limit: number, shortened: boolean, chars: number}}
 */
export function shapePetLine(raw, { limit = PET_LINE_CAP } = {}) {
  const cap = Math.max(4, Math.min(80, Math.round(Number(limit) || PET_LINE_CAP)))
  const leak = leakReason(raw)
  if (leak !== '') return { ok: false, text: '', reason: leak, limit: cap, shortened: false, chars: 0 }
  const cleaned = cleanPetText(raw)
  if (cleaned === '') return { ok: false, text: '', reason: 'empty', limit: cap, shortened: false, chars: 0 }
  const chars = graphemes(cleaned)
  if (chars.length <= cap) {
    return { ok: true, text: cleaned, reason: '', limit: cap, shortened: false, chars: chars.length }
  }
  // Prefer the first complete sentence that fits: a companion line is one
  // thought, and the prompt asks for the reaction before the detail.
  let cutAt = -1
  for (let i = 0; i < Math.min(chars.length, cap); i += 1) {
    if (SENTENCE_ENDS.includes(chars[i])) {
      cutAt = i + 1
      break
    }
  }
  if (cutAt > 0) {
    return { ok: true, text: chars.slice(0, cutAt).join(''), reason: '', limit: cap, shortened: true, chars: cutAt }
  }
  // No usable boundary: cut inside the budget and keep the ellipsis inside it.
  const body = chars.slice(0, Math.max(1, cap - 1)).join('').replace(/[\s，、,；;：:]+$/u, '')
  const text = body + '…'
  return { ok: true, text, reason: '', limit: cap, shortened: true, chars: graphemeLength(text) }
}
