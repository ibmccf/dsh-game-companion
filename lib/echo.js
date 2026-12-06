/**
 * Self-echo detection for the dialogue material.
 *
 * The pet bubble is drawn inside the captured window, and the pet can read its
 * line out loud; either way the model's own sentence comes back one to two
 * seconds later, through OCR or through the ASR channel. Feeding it in again
 * makes the model react to its own joke — the observed failure mode was a
 * companion roasting its own previous line as if the game had said it.
 *
 * Exact substring matching is not enough for the audio path: ASR rewrites
 * homophones ("交"→"教", "接"→"揭", "熬"→"傲") and drops or adds a character,
 * which defeats `includes()` on 24 of 35 measured echoes. So containment is the
 * fast path and a normalised edit-distance ratio is the fallback.
 *
 * Pure computation: the caller passes what it said recently.
 *
 * @module dsh-game-companion/lib/echo
 */

/**
 * Letters and digits only.
 *
 * OCR reflows the bubble text (line breaks, removed punctuation, stray spaces)
 * and ASR drops the same characters, so comparison happens on the densest
 * possible form.
 *
 * @param {string} text
 * @returns {string}
 */
export function flatText(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Levenshtein distance, two rows at a time.
 *
 * Lines are short (a bubble is capped at 60 characters), so O(n·m) is fine and
 * the extra allocation of a full matrix would not buy anything.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function editDistance(a, b) {
  if (a === b) return 0
  if (a.length === 0) return b.length
  if (b.length === 0) return a.length
  let previous = Array.from({ length: b.length + 1 }, (_, index) => index)
  let current = new Array(b.length + 1)
  for (let i = 1; i <= a.length; i += 1) {
    current[0] = i
    const code = a.charCodeAt(i - 1)
    for (let j = 1; j <= b.length; j += 1) {
      const cost = b.charCodeAt(j - 1) === code ? 0 : 1
      current[j] = Math.min(
        previous[j] + 1,
        current[j - 1] + 1,
        previous[j - 1] + cost,
      )
    }
    const swap = previous
    previous = current
    current = swap
  }
  return previous[b.length]
}

/**
 * Longest common subsequence length, two rows at a time.
 *
 * Used as "how much of the shorter line appears, in order, in the longer one".
 * That is the right shape for an ASR echo: punctuation is gone, a character or
 * two is substituted, but the sentence survives.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function longestCommonSubsequence(a, b) {
  if (a === '' || b === '') return 0
  let previous = new Array(b.length + 1).fill(0)
  let current = new Array(b.length + 1).fill(0)
  for (let i = 1; i <= a.length; i += 1) {
    current[0] = 0
    const code = a.charCodeAt(i - 1)
    for (let j = 1; j <= b.length; j += 1) {
      current[j] = code === b.charCodeAt(j - 1)
        ? previous[j - 1] + 1
        : Math.max(previous[j], current[j - 1])
    }
    const swap = previous
    previous = current
    current = swap
  }
  return previous[b.length]
}

/**
 * How alike two lines are, 0..1, on their flattened form.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
export function similarity(a, b) {
  const left = flatText(a)
  const right = flatText(b)
  if (left === '' || right === '') return 0
  if (left === right) return 1
  const longest = Math.max(left.length, right.length)
  return 1 - editDistance(left, right) / longest
}

/**
 * Is `text` a read-back of something the model said?
 *
 * Three rules, cheapest first:
 *  - containment in either direction — OCR returns a prefix or a line-wrapped
 *    fragment rather than the whole sentence;
 *  - length gate — the audio copy of a line is roughly as long as the line, so a
 *    short remark inside a long game sentence is not an echo (that shape of
 *    false positive is what a pure coverage score produces);
 *  - coverage + similarity — most of the shorter line reappears in order and the
 *    two are broadly the same sentence despite homophone substitutions.
 *
 * Both sides must be at least `minLength` characters: one-character lines ("好",
 * "5") collide with everything and would silence real dialogue.
 *
 * @param {string} text line read from the screen or the audio
 * @param {string[]} said what the model said recently (newest last)
 * @param {object} [options]
 * @param {number} [options.minLength] shortest comparable line
 * @param {number} [options.minRatio] edit-distance similarity for the fuzzy rule
 * @param {number} [options.minCoverage] share of the shorter line that must survive
 * @param {number} [options.minLengthRatio] shorter/longer length ratio
 * @returns {boolean}
 */
export function isSelfEcho(text, said = [], {
  minLength = 4,
  minRatio = 0.5,
  minCoverage = 0.7,
  minLengthRatio = 0.6,
} = {}) {
  const flat = flatText(text)
  if (flat.length < minLength) return false
  for (const other of said) {
    const flatOther = flatText(other)
    if (flatOther.length < minLength) continue
    if (flatOther.includes(flat) || flat.includes(flatOther)) return true
    const shorter = Math.min(flat.length, flatOther.length)
    const longer = Math.max(flat.length, flatOther.length)
    if (shorter / longer < minLengthRatio) continue
    if (longestCommonSubsequence(flat, flatOther) / shorter < minCoverage) continue
    if (1 - editDistance(flat, flatOther) / longer >= minRatio) return true
  }
  return false
}

// Small exact guard for common reactions; the length and shape gates do most
// of the work. Neither a bare code nor a brief acknowledgement is distinctive.
const GENERIC_REACTION = /^(?:(?:好|嗯|对|哦|啊|是的|好的|没错|等等)+|我也不知道(?:啊|呢)?|我真的不知道(?:啊|呢)?|这是什么东西(?:啊|呢)?|这到底是什么(?:啊|呢)?|你在说什么(?:啊|呢)?|你怎么知道的(?:啊|呢)?|我没听清楚(?:啊|呢)?|whatisthis|idontknow|areyouokay)$/iu
const isDistinctive = (text) => text.length >= 6 && (text.match(/\p{L}/gu)?.length ?? 0) >= 4
  && new Set(text).size >= 4 && !GENERIC_REACTION.test(text)

/** Compare the whole heard fragment against a contiguous, single-clause span. */
function matchesShortSpan(heard, clause) {
  // Looking for any small common subsequence would swallow unrelated gameplay.
  // At six characters allow only one edit in the entire heard fragment, and
  // allow fuzzy partial matching only close to playback (see ring below).
  for (let start = 0; start <= clause.length - heard.length + 1; start += 1) {
    for (let size = heard.length - 1; size <= heard.length + 1; size += 1) {
      if (start + size > clause.length) break
      if (editDistance(heard, clause.slice(start, start + size)) <= 1) return true
    }
  }
  return false
}

/**
 * Bounded, timestamped record of successfully delivered pet lines. Callers
 * supply observation timestamps as well as delivery timestamps: queued ASR/OCR
 * results must be judged at capture time, not at the later dispatch time.
 * The history admits delayed distinctive full copies; short local fuzzy matches
 * require closer playback, and neither timing nor an audio tag is a match alone.
 */
export function createSelfEchoRing({ capacity = 10, maxAgeMs = 120_000, shortSpanMs = 12_000 } = {}) {
  const lines = []
  const limit = Math.max(1, Math.floor(capacity) || 1)

  function remember(text, at, { spoken = false } = {}) {
    if (!Number.isFinite(at)) return
    const raw = String(text ?? '').normalize('NFKC')
    const flat = flatText(raw).toLowerCase()
    if (!isDistinctive(flat)) return
    const clauses = raw.split(/[，,。.!！?？;；:：\n]/u)
      .map((clause) => flatText(clause).toLowerCase()).filter(Boolean)
    lines.push({ flat, clauses, at, spoken })
    if (lines.length > limit) lines.shift()
  }

  function matches(text, at, { source = 'ocr' } = {}) {
    if (!Number.isFinite(at) || !['ocr', 'asr'].includes(source)) return false
    const heard = flatText(String(text ?? '').normalize('NFKC')).toLowerCase()
    if (!isDistinctive(heard)) return false
    return lines.some(({ flat, clauses, at: deliveredAt, spoken }) => {
      const age = at - deliveredAt
      if (age < 0 || age > maxAgeMs || (source === 'asr' && !spoken)) return false
      // Delayed matches require an almost-complete copy of a distinctive line.
      if (heard === flat && (age <= shortSpanMs || heard.length >= 10)) return true
      const shorter = Math.min(heard.length, flat.length)
      const longer = Math.max(heard.length, flat.length)
      if (shorter >= 10 && shorter / longer >= 0.8
        && editDistance(heard, flat) <= Math.floor(longer * 0.2)) return true
      if (age > shortSpanMs) return false
      if (source === 'ocr') return clauses.some((clause) => clause.includes(heard))
      return clauses.some((clause) => matchesShortSpan(heard, clause))
    })
  }

  return { remember, matches, clear: () => { lines.length = 0 } }
}
