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
