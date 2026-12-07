/**
 * Semantic de-duplication and recall: the pure core of the embedding pass.
 *
 * `lib/memory.js` deliberately stayed text-only: "retrieval by similarity is a
 * phase-two problem (it needs embeddings and a reason to spend them)". The
 * embeddings now exist, so this module holds the part of that phase that is
 * worth pinning down with tests — normalisation, a small exact index, the two
 * planners, and the character-bigram fallback they need when an embedding is
 * missing.
 *
 * No files, no network, no dependencies. Every function here is pure or owns
 * only what it creates, so `node --test tests/semantic.test.mjs` runs offline.
 *
 * Four decisions worth knowing before reading the code:
 *
 *   1. Vectors are L2-normalised on the way in, once. Search is then a plain dot
 *      product over one flat Float32Array, which is what keeps 2000 × 512 lines
 *      under 5 ms. The index is exact, not ANN: a playthrough is a couple of
 *      thousand lines, so approximation would buy a dependency and lose
 *      correctness for a size that does not need either.
 *   2. `>=` is the duplicate rule. A score exactly on the threshold is the same
 *      claim; 0.001 under is a different one. Scores are floats, so a fuzzy
 *      boundary would only hide which side a line fell on.
 *   3. Recall keeps whole sentences. A line that does not fit the character
 *      budget is dropped and the next one is tried; a sentence cut mid-way is
 *      not recall, it is a fragment the model may finish wrongly.
 *   4. A missing timestamp is not evidence of staleness. Records without `at`
 *      are compared rather than silently ignored: an old memory file missing the
 *      field is a formatting accident, not proof that the line is out of window.
 *
 * @module dsh-game-companion/lib/semantic
 */

/** Default number of entries a play-session index holds. */
export const INDEX_CAPACITY = 2000

/** Two reworded claims at or above this share (0–1) are the same claim. */
export const TEXT_SAME_THRESHOLD = 0.82

/** How far back de-duplication looks, in seconds. */
export const DEDUP_WINDOW_SEC = 120

/** Lines from the last 90 s are not recalled: the player just heard them. */
export const RECALL_ECHO_MS = 90_000

/** How many lines a default recall asks for. */
export const RECALL_TOP_N = 5

/** Default character budget for a recall block, matching memory's digest budget. */
export const RECALL_BUDGET = 380

/** Hard ceiling for one vector; a corrupt dimension must not allocate gigabytes. */
const MAX_VECTOR_DIM = 1_048_576

/** The index is tighter: 8192 dims × 2000 entries is already 65 MB of floats. */
const MAX_INDEX_DIM = 8192

// ---- small normalisers -----------------------------------------------------

/** A string, or '' for null/undefined — never the literal "undefined". */
const asText = (value) => String(value === undefined || value === null ? '' : value)

/** Trimmed text; the form stored in the index and compared by the planners. */
const cleanText = (value) => asText(value).trim()

/** A line of pure symbols can never be a claim worth de-duplicating. */
const SYMBOL_ONLY_RE = /^[^\p{L}\p{N}]+$/u

/** Epoch milliseconds, or 0 when the value is not a usable timestamp. */
const stampOf = (value) => {
  const stamp = Number(value)
  return Number.isFinite(stamp) && stamp > 0 ? stamp : 0
}

/** A positive integer, or `fallback` for anything unusable. */
const positiveInt = (value, fallback) => {
  const number = Math.floor(Number(value))
  return Number.isFinite(number) && number > 0 ? number : fallback
}

/** Vector length, or 0 when there is no usable vector. */
const vectorLength = (vector) => {
  if (!vector || typeof vector !== 'object') return 0
  const length = Math.floor(Number(vector.length))
  return Number.isFinite(length) && length > 0 ? length : 0
}

/** One component; NaN, undefined and Infinity read as 0 so one bad wheel cannot poison a score. */
const componentOf = (vector, index) => {
  const value = Number(vector[index])
  return Number.isFinite(value) ? value : 0
}

/** Identity used for text comparison: letters and digits only, lower-cased. */
const compareKey = (value) => asText(value).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')

/** Distinct character bigrams of an already-normalised key. */
const bigramsOf = (key) => {
  const grams = new Set()
  for (let i = 0; i + 1 < key.length; i += 1) grams.add(key.slice(i, i + 2))
  return grams
}

/** FNV-1a over UTF-16 code units: the bucket key for "have we stored this sentence?". */
const hashText = (text) => {
  let hash = 0x811c9dc5
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

// ---- vectors ---------------------------------------------------------------

/**
 * L2-normalise a vector into a fresh Float32Array.
 *
 * Vectors are stored and compared as units, so every caller pays this once and
 * the hot path (search) never normalises. `dim` truncates or zero-pads:
 * switching embedding models changes dimensions, and padding keeps a stale
 * 384-dim record comparable instead of throwing it away. Non-finite components
 * become 0, and a zero or all-garbage vector comes back as zeros — useless for
 * similarity, but it must not poison anything with NaN.
 *
 * @param {ArrayLike<number>} [vector]
 * @param {number} [dim] output length; defaults to the input length
 * @returns {Float32Array}
 */
export function l2normalize(vector, dim) {
  const source = vectorLength(vector)
  const requested = dim === undefined || dim === null ? Number.NaN : Math.floor(Number(dim))
  const size = Number.isFinite(requested) && requested >= 0 && requested <= MAX_VECTOR_DIM ? requested : source
  const out = new Float32Array(size)
  let squares = 0
  for (let i = 0; i < size; i += 1) {
    const value = i < source ? componentOf(vector, i) : 0
    out[i] = value
    squares += value * value
  }
  if (!(squares > 0) || !Number.isFinite(squares)) return out.fill(0)
  const scale = 1 / Math.sqrt(squares)
  for (let i = 0; i < size; i += 1) out[i] *= scale
  return out
}

/**
 * Dot product of two unit vectors, i.e. their cosine.
 *
 * The caller normalises on the way in (`l2normalize`); doing it again here
 * would double the work on the per-line path for no gain. The result is clamped
 * to [-1, 1] so floating error cannot report 1.0000002, and unusable input
 * scores 0 rather than NaN.
 *
 * @param {ArrayLike<number>} [a]
 * @param {ArrayLike<number>} [b]
 * @returns {number} -1..1
 */
export function cosineUnit(a, b) {
  const length = Math.min(vectorLength(a), vectorLength(b))
  if (length === 0) return 0
  let dot = 0
  for (let i = 0; i < length; i += 1) dot += componentOf(a, i) * componentOf(b, i)
  if (!Number.isFinite(dot)) return 0
  return dot > 1 ? 1 : dot < -1 ? -1 : dot
}

/**
 * A small exact vector index: normalised vectors addressed by their text.
 *
 * The same sentence is stored once. Re-adding it refreshes `at` (the entry's
 * last-seen stamp) and its vector; that stamp is also the eviction order, so a
 * full index forgets whatever has not been seen the longest. A vector of a
 * different dimensionality means the caller changed embedding models: the old
 * space is cleared rather than mixed, because cosines across two models are
 * noise.
 *
 * Why a flat buffer instead of objects: search is the only hot path, 2000 × 512
 * is a million multiply-adds, and sequential Float32Array reads keep that under
 * 5 ms with no dependency. Text-hash buckets answer "seen before?" without
 * comparing every line, and the text inside the bucket is compared too, so a
 * hash collision cannot merge two different lines.
 *
 * @param {{dim?: number, capacity?: number}} [options] `dim` 0 adopts the first vector's length
 * @returns {{add: Function, search: Function, get: Function, clear: Function, size: number, dim: number, capacity: number}}
 */
export function createVectorIndex({ dim = 0, capacity = INDEX_CAPACITY } = {}) {
  const limit = positiveInt(capacity, INDEX_CAPACITY)
  let width = positiveInt(dim, 0)
  if (width > MAX_INDEX_DIM) width = 0
  let data = width > 0 ? new Float32Array(limit * width) : null
  const texts = new Array(limit).fill('')
  const stamps = new Float64Array(limit)
  const hashes = new Uint32Array(limit)
  const buckets = new Map()
  let count = 0

  const dropEntries = () => {
    count = 0
    texts.fill('')
    stamps.fill(0)
    hashes.fill(0)
    buckets.clear()
  }

  const adoptWidth = (nextWidth) => {
    width = nextWidth
    data = new Float32Array(limit * width)
    dropEntries()
  }

  const attach = (slot, hash) => {
    hashes[slot] = hash
    let bucket = buckets.get(hash)
    if (!bucket) {
      bucket = []
      buckets.set(hash, bucket)
    }
    bucket.push(slot)
  }

  const detach = (slot) => {
    const bucket = buckets.get(hashes[slot])
    if (!bucket) return
    const position = bucket.indexOf(slot)
    if (position >= 0) bucket.splice(position, 1)
    if (bucket.length === 0) buckets.delete(hashes[slot])
  }

  const findSlot = (text, hash) => {
    const bucket = buckets.get(hash)
    if (!bucket) return -1
    for (let i = 0; i < bucket.length; i += 1) {
      if (texts[bucket[i]] === text) return bucket[i]
    }
    return -1
  }

  /** Least recently seen slot; ties keep the earlier slot, which is the older insertion. */
  const oldestSlot = () => {
    let victim = 0
    for (let slot = 1; slot < count; slot += 1) {
      if (stamps[slot] < stamps[victim]) victim = slot
    }
    return victim
  }

  /**
   * Store one line.
   *
   * @param {string} text
   * @param {ArrayLike<number>} vector raw values; normalised before storage
   * @param {number} [at] last-seen stamp; defaults to now
   * @returns {{added: boolean, evicted: string | null}} evicted is the displaced text
   */
  function add(text, vector, at = Date.now()) {
    const label = cleanText(text)
    if (label === '') return { added: false, evicted: null }
    const length = vectorLength(vector)
    if (length === 0) return { added: false, evicted: null }

    // A different dimensionality starts a new space rather than mixing models.
    if (length !== width) {
      if (length > MAX_INDEX_DIM) return { added: false, evicted: null }
      adoptWidth(length)
    }

    const hash = hashText(label)
    const stamp = stampOf(at) || Date.now()
    const hit = findSlot(label, hash)
    if (hit >= 0) {
      stamps[hit] = stamp
      data.set(l2normalize(vector, length), hit * length)
      return { added: false, evicted: null }
    }

    let slot = count
    let evicted = null
    if (count < limit) {
      count += 1
    } else {
      slot = oldestSlot()
      evicted = texts[slot]
      detach(slot)
    }
    texts[slot] = label
    stamps[slot] = stamp
    data.set(l2normalize(vector, length), slot * length)
    attach(slot, hash)
    return { added: true, evicted }
  }

  /**
   * Nearest stored lines to `vector`, highest score first.
   *
   * @param {ArrayLike<number>} vector same dimensionality as the index
   * @param {number} [topN]
   * @returns {Array<{text: string, score: number, at: number}>}
   */
  function search(vector, topN = RECALL_TOP_N) {
    const requested = topN === undefined || topN === null ? RECALL_TOP_N : Number(topN)
    const wanted = Number.isFinite(requested) ? Math.max(0, Math.floor(requested)) : RECALL_TOP_N
    if (wanted === 0 || count === 0 || !data) return []
    if (vectorLength(vector) !== width) return []

    const query = l2normalize(vector, width)
    const size = Math.min(wanted, count)
    const slots = new Int32Array(size)
    const scores = new Float32Array(size)
    let filled = 0
    for (let slot = 0; slot < count; slot += 1) {
      const base = slot * width
      let dot = 0
      for (let i = 0; i < width; i += 1) dot += query[i] * data[base + i]
      if (filled === wanted && dot <= scores[filled - 1]) continue
      let position = filled < wanted ? filled : wanted - 1
      while (position > 0 && scores[position - 1] < dot) {
        scores[position] = scores[position - 1]
        slots[position] = slots[position - 1]
        position -= 1
      }
      scores[position] = dot
      slots[position] = slot
      if (filled < wanted) filled += 1
    }

    const out = []
    for (let i = 0; i < filled; i += 1) {
      const slot = slots[i]
      out.push({ text: texts[slot], score: scores[i], at: stamps[slot] })
    }
    return out
  }

  /**
   * One stored entry, or null.
   *
   * @param {string} text
   * @returns {{text: string, at: number, vector: Float32Array} | null}
   */
  function get(text) {
    const label = cleanText(text)
    if (label === '' || width === 0) return null
    const slot = findSlot(label, hashText(label))
    if (slot < 0) return null
    return { text: label, at: stamps[slot], vector: data.slice(slot * width, slot * width + width) }
  }

  /** Forget every entry but keep the dimensionality and capacity. */
  function clear() {
    dropEntries()
  }

  return {
    add,
    search,
    get,
    clear,
    get size() {
      return count
    },
    get dim() {
      return width
    },
    get capacity() {
      return limit
    },
  }
}

/**
 * Character-bigram overlap, 0–1.
 *
 * The same measure `lib/memory.js` uses for facts, so 0.82 means the same thing
 * in both places: it catches a reworded repeat ("只记得名字" / "只记得名字了")
 * where plain equality would miss it, and the min-size denominator keeps a
 * short fragment close to the longer line it was cut from. Text is compared as
 * letters and digits only, so punctuation and spacing from OCR do not matter.
 *
 * A one-character string has no bigram, so it is only equal to itself: guessing
 * containment from one character would mark every 「我」 as a repeat of every
 * line containing it.
 *
 * @param {string} [a]
 * @param {string} [b]
 * @returns {number} 0..1
 */
export function bigramOverlap(a, b) {
  const left = compareKey(a)
  const right = compareKey(b)
  if (left === '' || right === '') return 0
  if (left === right) return 1
  if (Math.min(left.length, right.length) === 1) return 0
  const grams = bigramsOf(left)
  const other = bigramsOf(right)
  let shared = 0
  for (const gram of grams) if (other.has(gram)) shared += 1
  const denominator = Math.min(grams.size, other.size)
  return denominator === 0 ? 0 : shared / denominator
}

/**
 * Decide whether a candidate line repeats something seen recently.
 *
 * Only entries inside the time window are considered; a match from ten minutes
 * ago is a callback, not the same claim. The score is the dot product of the two
 * unit vectors when both sides have one, and bigram overlap otherwise — an old
 * memory record may predate embeddings, and treating it as "not a duplicate"
 * would let the same line be remembered twice. The window is measured from the
 * candidate's `at` (the moment it was observed), so a backlog replayed later
 * still de-duplicates against its own neighbours; with no timestamp it falls
 * back to wall clock.
 *
 * `threshold` defaults to the 0.82 text threshold; callers with embeddings can
 * pass a stricter cosine value without changing the fallback rule. `windowSec`
 * is optional because the sketched signature omits it: 120 s is two minutes of
 * play, long enough for a re-read line and short enough for a callback.
 *
 * @param {object} [options]
 * @param {{text?: string, at?: number, vector?: ArrayLike<number>}} [options.candidate]
 * @param {Array<{text?: string, at?: number, vector?: ArrayLike<number>}>} [options.recent]
 * @param {number} [options.threshold]
 * @param {number} [options.windowSec]
 * @returns {{duplicate: boolean, bestScore: number, bestText: string, bestAt: number}}
 */
export function planDedup({
  candidate = {},
  recent = [],
  threshold = TEXT_SAME_THRESHOLD,
  windowSec = DEDUP_WINDOW_SEC,
} = {}) {
  const emptyPlan = () => ({ duplicate: false, bestScore: 0, bestText: '', bestAt: 0 })
  const text = cleanText(candidate && candidate.text)
  if (text === '' || SYMBOL_ONLY_RE.test(text)) return emptyPlan()

  const candidateLength = vectorLength(candidate && candidate.vector)
  const candidateVector = candidateLength > 0 ? candidate.vector : null
  const reference = stampOf(candidate && candidate.at) || Date.now()
  const requestedWindow = Number(windowSec)
  const windowMs = Number.isFinite(requestedWindow) && requestedWindow >= 0
    ? requestedWindow * 1000
    : DEDUP_WINDOW_SEC * 1000
  const requestedThreshold = threshold === undefined || threshold === null ? Number.NaN : Number(threshold)
  const cutoff = Number.isFinite(requestedThreshold) ? requestedThreshold : TEXT_SAME_THRESHOLD

  const list = Array.isArray(recent) ? recent : []
  let bestScore = null
  let bestText = ''
  let bestAt = 0

  for (let i = 0; i < list.length; i += 1) {
    const item = list[i]
    if (!item || typeof item !== 'object') continue
    const itemText = cleanText(item.text)
    if (itemText === '') continue
    const itemAt = stampOf(item.at)
    // No timestamp is not an expired timestamp: compare rather than forget.
    if (itemAt > 0 && reference - itemAt > windowMs) continue
    const itemLength = vectorLength(item.vector)
    let score
    if (candidateVector && itemLength === candidateLength) {
      score = cosineUnit(candidateVector, item.vector)
    } else {
      score = bigramOverlap(text, itemText)
    }
    if (bestScore === null || score > bestScore) {
      bestScore = score
      bestText = itemText
      bestAt = itemAt
    }
  }

  if (bestScore === null) return emptyPlan()
  return { duplicate: bestScore >= cutoff, bestScore, bestText, bestAt }
}

/**
 * Choose which remembered lines fit a prompt, in the order they should be read.
 *
 * Highest score first, at most `topN` lines, at most `budget` characters. A line
 * that would overflow the budget is skipped whole and the next one is tried:
 * recall is quoted to the model, and half a sentence reads as a claim nobody
 * made. Identical text is collapsed to its best-scoring occurrence, and lines
 * from the last 90 s are omitted because the player just heard them (repeating
 * them is the echo the watch gate exists to prevent).
 *
 * `hits` is whatever memory produced; malformed entries are ignored rather than
 * allowed to break a wake. `at` is not required: without a timestamp a line is
 * treated as old enough to be safe, which is the conservative choice for an
 * echo guard.
 *
 * @param {object} [options]
 * @param {Array<{text?: string, score?: number, at?: number, kind?: string}>} [options.hits]
 * @param {number} [options.topN]
 * @param {number} [options.budget] character budget; 0 returns nothing, Infinity is unlimited
 * @param {number} [options.now] reference clock for the echo guard
 * @returns {{lines: Array<{text: string, score: number, at: number, kind: string}>, chars: number}}
 */
export function selectRecall({
  hits = [],
  topN = RECALL_TOP_N,
  budget = RECALL_BUDGET,
  now = Date.now(),
} = {}) {
  const emptyRecall = () => ({ lines: [], chars: 0 })
  const list = Array.isArray(hits) ? hits : []
  if (list.length === 0) return emptyRecall()

  const rawNow = now === undefined || now === null ? Date.now() : Number(now)
  const reference = Number.isFinite(rawNow) && rawNow > 0 ? rawNow : Date.now()
  const requestedTop = topN === undefined || topN === null ? RECALL_TOP_N : Number(topN)
  const cap = Number.isFinite(requestedTop) ? Math.max(0, Math.floor(requestedTop)) : RECALL_TOP_N
  if (cap === 0) return emptyRecall()
  const requestedBudget = budget === undefined || budget === null ? Number.NaN : Number(budget)
  const limit = requestedBudget === Infinity
    ? Infinity
    : Number.isFinite(requestedBudget)
      ? Math.max(0, Math.floor(requestedBudget))
      : RECALL_BUDGET

  const candidates = []
  for (let i = 0; i < list.length; i += 1) {
    const hit = list[i]
    if (!hit || typeof hit !== 'object') continue
    const text = cleanText(hit.text)
    if (text === '') continue
    const at = stampOf(hit.at)
    // Echo guard: heard in the last 90 s, so it is not a recall line.
    if (at > 0 && reference - at < RECALL_ECHO_MS) continue
    const rawScore = Number(hit.score)
    candidates.push({
      text,
      score: Number.isFinite(rawScore) ? rawScore : 0,
      at,
      kind: typeof hit.kind === 'string' && hit.kind !== '' ? hit.kind : 'memory',
      order: candidates.length,
    })
  }
  if (candidates.length === 0) return emptyRecall()
  candidates.sort((a, b) => b.score - a.score || a.order - b.order)

  const seen = new Set()
  const lines = []
  let chars = 0
  for (let i = 0; i < candidates.length; i += 1) {
    if (lines.length >= cap) break
    const item = candidates[i]
    if (seen.has(item.text)) continue
    // Whole line or nothing: a sliced sentence is not a recall line.
    if (chars + item.text.length > limit) continue
    seen.add(item.text)
    lines.push({ text: item.text, score: item.score, at: item.at, kind: item.kind })
    chars += item.text.length
  }
  return { lines, chars }
}

/**
 * Build the corpus a recall query searches.
 *
 * Three sources, in the order they matter when two lines score the same:
 * subtitle lines (what the game itself said), the companion's own recent lines
 * (so it does not cite itself twice), and memory digest lines (who is who, what
 * is unresolved). The plan lists all three; earlier versions only had the first
 * two, which made "记住前文" impossible no matter how good the embeddings were.
 *
 * Entries keep their original `at` (0 = unknown/old), so the 90-second echo
 * guard in `selectRecall` does not silently drop memory lines.
 *
 * @param {object} [options]
 * @param {{text?: string, at?: number}[]} [options.screenLines]
 * @param {string[]} [options.selfLines]
 * @param {string[]} [options.memoryLines]
 * @param {number} [options.maxScreen]
 * @param {number} [options.maxSelf]
 * @param {number} [options.maxMemory]
 * @returns {{text: string, at: number, kind: string}[]}
 */
export function collectRecallCorpus({
  screenLines = [],
  selfLines = [],
  memoryLines = [],
  maxScreen = 24,
  maxSelf = 8,
  maxMemory = 24,
} = {}) {
  const out = []
  const seen = new Set()
  const push = (raw, at, kind) => {
    const text = String(raw === undefined || raw === null ? '' : raw).trim()
    if (text === '') return
    const key = text.toLowerCase()
    if (seen.has(key)) return
    seen.add(key)
    out.push({ text, at: Number(at) || 0, kind })
  }
  const screen = Array.isArray(screenLines) ? screenLines.slice(-Math.max(1, maxScreen)) : []
  for (const line of screen) {
    if (line === null || typeof line !== 'object') continue
    push(line.text, line.at, 'subtitle')
  }
  const self = Array.isArray(selfLines) ? selfLines.slice(-Math.max(1, maxSelf)) : []
  for (const line of self) push(line, 0, 'self')
  const memory = Array.isArray(memoryLines) ? memoryLines.slice(0, Math.max(1, maxMemory)) : []
  for (const line of memory) push(line, 0, 'memory')
  return out
}
