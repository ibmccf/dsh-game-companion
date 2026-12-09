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
 * Split a line into clauses on the punctuation ASR keeps and OCR drops.
 *
 * The 2026-12-08 《扭曲的脸》 review found the whole-line comparison skipping
 * echoes because the ASR merges one utterance with the game track: a 40-character
 * chunk containing the 15-character echo fails every length gate. Clause splitting
 * gives the echo something to match against at its own size.
 *
 * @param {string} text
 * @returns {string[]} flattened clauses, punctuation and spaces removed
 */
export function splitClauses(text) {
  return String(text === undefined || text === null ? '' : text)
    .normalize('NFKC')
    .split(/[，,。.!！?？;；:：…、\n\r\t]/u)
    .map((clause) => flatText(clause).toLowerCase())
    .filter((clause) => clause !== '')
}

/** Defaults for the clause-level echo rule; the config page mirrors these. */
export const ECHO_CLAUSE_DEFAULTS = Object.freeze({
  splitSentences: true,
  minClauseLength: 6,
  minClauseSimilarity: 0.85,
})

/**
 * Is one heard clause a read-back of one clause the model said?
 *
 * Exact equality is the common case (the TTS reads the text we produced), the
 * similarity fallback covers ASR homophones.
 *
 * @param {string} heard flattened clause
 * @param {string} said flattened clause
 * @param {object} [options]
 * @param {number} [options.minClauseSimilarity]
 */
function clauseEcho(heard, said, { minClauseSimilarity = ECHO_CLAUSE_DEFAULTS.minClauseSimilarity } = {}) {
  if (heard === '' || said === '') return false
  if (heard === said) return true
  const shorter = Math.min(heard.length, said.length)
  const longer = Math.max(heard.length, said.length)
  // A short clause inside a longer one is not evidence: "我不知道" appears in
  // half the dialogue of any horror game.
  if (shorter / longer < 0.7) return false
  return 1 - editDistance(heard, said) / longer >= minClauseSimilarity
}

/**
 * Is `text` a read-back of something the model said?
 *
 * Three rules, cheapest first:
 *  - containment in either direction — OCR returns a prefix or a line-wrapped
 *    fragment rather than the whole sentence;
 *  - clause-level match — the same rule applied clause by clause, so a chunk
 *    that merged the game track with the echo still collapses;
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
 * @param {boolean} [options.splitSentences] compare clause by clause as well
 * @param {number} [options.minClauseLength]
 * @param {number} [options.minClauseSimilarity]
 * @returns {boolean}
 */
export function isSelfEcho(text, said = [], {
  minLength = 4,
  minRatio = 0.5,
  minCoverage = 0.7,
  minLengthRatio = 0.6,
  splitSentences = ECHO_CLAUSE_DEFAULTS.splitSentences,
  minClauseLength = ECHO_CLAUSE_DEFAULTS.minClauseLength,
  minClauseSimilarity = ECHO_CLAUSE_DEFAULTS.minClauseSimilarity,
} = {}) {
  const flat = flatText(text)
  if (flat.length < minLength) return false
  // Clause view is prepared once: the whole-line loop below never uses it, but the
  // clause loop is the one that catches a merged transcription.
  const heardClauses = splitSentences
    ? splitClauses(text).filter((clause) => clause.length >= minClauseLength)
    : []
  for (const other of said) {
    const flatOther = flatText(other)
    if (flatOther.length < minLength) continue
    if (flatOther.includes(flat) || flat.includes(flatOther)) return true
    if (splitSentences && heardClauses.length > 0) {
      const saidClauses = splitClauses(other).filter((clause) => clause.length >= minClauseLength)
      for (const heard of heardClauses) {
        for (const clause of saidClauses) {
          if (clauseEcho(heard, clause, { minClauseSimilarity })) return true
        }
      }
    }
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
export function createSelfEchoRing({
  capacity = 10,
  maxAgeMs = 120_000,
  shortSpanMs = 12_000,
  splitSentences = ECHO_CLAUSE_DEFAULTS.splitSentences,
  minClauseLength = ECHO_CLAUSE_DEFAULTS.minClauseLength,
  minClauseSimilarity = ECHO_CLAUSE_DEFAULTS.minClauseSimilarity,
} = {}) {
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

  /**
   * @param {string} text line just heard
   * @param {number} at observation time (capture time, not dispatch time)
   * @param {object} [options]
   * @param {'ocr'|'asr'} [options.source]
   * @param {object} [options.clause] per-call override of the clause rule
   */
  function matches(text, at, { source = 'ocr', clause = null } = {}) {
    if (!Number.isFinite(at) || !['ocr', 'asr'].includes(source)) return false
    const flat = flatText(String(text ?? '').normalize('NFKC')).toLowerCase()
    if (!isDistinctive(flat)) return false
    // Read live: the page may change these while a session is running.
    const split = clause !== null && clause.splitSentences !== undefined
      ? clause.splitSentences !== false
      : splitSentences
    const clauseMin = clause !== null && Number.isFinite(Number(clause.minClauseLength))
      ? Math.max(3, Math.round(Number(clause.minClauseLength)))
      : minClauseLength
    const clauseSim = clause !== null && Number.isFinite(Number(clause.minClauseSimilarity))
      ? Math.max(0.5, Math.min(1, Number(clause.minClauseSimilarity)))
      : minClauseSimilarity
    // The clause view: one merged transcript can carry the game track plus the
    // echo, and then no whole-line rule fires because the lengths differ wildly.
    const heardClauses = split
      ? splitClauses(text).filter((item) => item.length >= clauseMin)
      : []
    return lines.some(({ flat: saidFlat, clauses, at: deliveredAt, spoken }) => {
      const age = at - deliveredAt
      if (age < 0 || age > maxAgeMs || (source === 'asr' && !spoken)) return false
      if (heardClauses.length > 0) {
        const saidClauses = clauses.filter((item) => item.length >= clauseMin)
        for (const heardClause of heardClauses) {
          for (const saidClause of saidClauses) {
            if (clauseEcho(heardClause, saidClause, { minClauseSimilarity: clauseSim })) return true
          }
        }
      }
      // Delayed matches require an almost-complete copy of a distinctive line.
      if (flat === saidFlat && (age <= shortSpanMs || flat.length >= 10)) return true
      const shorter = Math.min(flat.length, saidFlat.length)
      const longer = Math.max(flat.length, saidFlat.length)
      if (shorter >= 10 && shorter / longer >= 0.8
        && editDistance(flat, saidFlat) <= Math.floor(longer * 0.2)) return true
      if (age > shortSpanMs) return false
      if (source === 'ocr') return clauses.some((entry) => entry.includes(flat))
      return clauses.some((entry) => matchesShortSpan(flat, entry))
    })
  }

  return { remember, matches, clear: () => { lines.length = 0 } }
}
