/**
 * Story memory: one space per game, a handful of small files.
 *
 * Deliberately not a vector store. A single playthrough produces dozens to a few
 * hundred entries, and the only thing that matters at wake time is a short digest
 * the model can read in passing. Retrieval by similarity is a phase-two problem
 * (it needs embeddings and a reason to spend them).
 *
 * Three record kinds, because a story companion needs exactly three:
 *
 *   character  who is who — name, role, aliases. This is what stops the model
 *              from reintroducing the same person three times.
 *   event      what happened — one line, with the names involved.
 *   thread     what is still unresolved — the questions the game has opened.
 *              For a puzzle game this is the most valuable list of the three.
 *
 * Pure functions only: reading and writing files belongs to the caller.
 *
 * @module dsh-game-companion/lib/memory
 */

/** How many entries each kind keeps. Old entries roll off; threads do not. */
export const LIMITS = { characters: 40, threads: 24, events: 200 }

/** Default digest budget in characters. */
export const DIGEST_BUDGET = 380

const trim = (value, max) => {
  const text = String(value === undefined || value === null ? '' : value).trim()
  return text.length > max ? text.slice(0, max) : text
}

/**
 * How sure a record is: seen, guessed from observations, or merely assumed.
 *
 * This is the same three-layer split the puzzle mode uses in its prompt, kept in
 * memory as a field rather than a convention. The digest drops hypotheses
 * entirely, so a guess cannot be quoted back later as if the game had shown it.
 */
export const LAYERS = ['observation', 'inference', 'hypothesis']

/** Keep the strongest layer when the same fact arrives twice. */
export function strongestLayer(a, b) {
  const rank = (value) => {
    const index = LAYERS.indexOf(value)
    return index < 0 ? 0 : LAYERS.length - index
  }
  return rank(b) > rank(a) ? b : a
}

function normalizeLayer(value) {
  return LAYERS.includes(value) ? value : 'observation'
}

/** Would this record be shown to the model? Hypotheses never are. */
export function isVisibleLayer(value) {
  return normalizeLayer(value) !== 'hypothesis'
}

/** A short marker so an inference is not read as an observation. */
function layerMark(layer) {
  return layer === 'inference' ? '（推断）' : ''
}

/** Identity for de-duplication: letters and digits only, lower-cased. */
function keyOf(text) {
  return String(text || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

/**
 * Validate one character record.
 *
 * `known` is the spoiler switch: a character may exist in memory before the
 * player has been told who they are, but only `known` entries reach the digest.
 *
 * @returns {{name: string, role: string, aliases: string[], known: boolean} | null}
 */
export function normalizeCharacter(input = {}) {
  const name = trim(input.name, 20)
  if (name === '') return null
  const aliases = (Array.isArray(input.aliases) ? input.aliases : [])
    .map((alias) => trim(alias, 20))
    .filter((alias) => alias !== '' && alias !== name)
    .slice(0, 4)
  return {
    name,
    role: trim(input.role, 24),
    aliases,
    known: input.known !== false,
    layer: normalizeLayer(input.layer),
  }
}

/**
 * How close two names are, 0–1.
 *
 * Short Chinese names need character overlap: "卡莉拉" and "卡丽拉" share no
 * bigram at all (the mistake sits in the middle), while they share two of three
 * characters. Longer strings use bigrams, which resist reordered filler words.
 */
function nameSimilarity(a, b) {
  const left = keyOf(a)
  const right = keyOf(b)
  if (left === '' || right === '') return 0
  if (Math.min(left.length, right.length) <= 4) {
    const setA = new Set([...left])
    const setB = new Set([...right])
    let shared = 0
    for (const ch of setA) if (setB.has(ch)) shared += 1
    return shared / Math.min(setA.size, setB.size)
  }
  return similarity(a, b)
}

/**
 * Insert or merge a character.
 *
 * Merge, not append: ASR mangles names ("卡丽拉" for "卡莉拉"), so the same person
 * arrives under several spellings within minutes. A new alias is absorbed into the
 * existing record instead of creating a second character.
 *
 * @returns {{characters: object[], created: boolean, updated: boolean}}
 */
export function upsertCharacter(characters, entry) {
  const list = Array.isArray(characters) ? characters.slice() : []
  const next = normalizeCharacter(entry)
  if (!next) return { characters: list, created: false, updated: false, suspected: null }

  const keys = new Set([keyOf(next.name), ...next.aliases.map(keyOf)].filter(Boolean))
  const hit = list.find((item) => {
    const itemKeys = [keyOf(item.name), ...(Array.isArray(item.aliases) ? item.aliases.map(keyOf) : [])]
    return itemKeys.some((key) => keys.has(key))
  })

  if (!hit) {
    // A near-match is reported, never merged: "卡莉拉" and "卡莉娜" may be two
    // people, and silently fusing them corrupts every later reference. The caller
    // tells the model, which can re-send the name with an alias if it agrees.
    let suspected = null
    let best = 0
    for (const item of list) {
      const score = nameSimilarity(item.name, next.name)
      if (score > best && score >= 0.6) {
        best = score
        suspected = item.name
      }
    }
    list.push(next)
    // Oldest first out; a long game should not grow this file forever.
    while (list.length > LIMITS.characters) list.shift()
    return { characters: list, created: true, updated: false, suspected }
  }

  let updated = false
  if (next.role !== '' && hit.role !== next.role) {
    hit.role = next.role
    updated = true
  }
  if (next.known && hit.known !== true) {
    hit.known = true
    updated = true
  }
  // Evidence can upgrade a guess into an observation; it cannot do the reverse.
  const mergedLayer = strongestLayer(normalizeLayer(hit.layer), next.layer)
  if (mergedLayer !== normalizeLayer(hit.layer)) {
    hit.layer = mergedLayer
    updated = true
  }
  for (const alias of [next.name, ...next.aliases]) {
    if (keyOf(alias) !== keyOf(hit.name) && !hit.aliases.some((item) => keyOf(item) === keyOf(alias))) {
      hit.aliases.push(alias)
      updated = true
    }
  }
  return { characters: list, created: false, updated: updated || true, suspected: null }
}

/**
 * Validate one event record.
 *
 * `known` works like it does for characters: an event the player has not reached
 * stays out of the digest until the game shows it.
 *
 * @returns {{summary: string, characters: string[], known: boolean} | null}
 */
export function normalizeEvent(input = {}) {
  const summary = trim(input.summary, 120)
  if (summary === '') return null
  const characters = (Array.isArray(input.characters) ? input.characters : [])
    .map((name) => trim(name, 20))
    .filter(Boolean)
    .slice(0, 5)
  return { summary, characters, known: input.known !== false, layer: normalizeLayer(input.layer), importance: input.importance === 'key' ? 'key' : 'normal' }
}

/** Same story beat said twice should not become two events. */
export function sameEvent(a, b) {
  return keyOf(a && a.summary) === keyOf(b && b.summary)
}

/**
 * Append an event unless an equivalent one is already recorded.
 *
 * A repeat can still carry better evidence (a guess later confirmed by a
 * subtitle), so a duplicate with a stronger layer upgrades the stored copy
 * instead of being discarded.
 *
 * @returns {{events: object[], added: boolean, updated?: boolean}}
 */
export function appendEvent(events, entry, at = Date.now()) {
  const list = Array.isArray(events) ? events.slice() : []
  const next = normalizeEvent(entry)
  if (!next) return { events: list, added: false }
  const index = list.findIndex((item) => sameEvent(item, next))
  if (index >= 0) {
    const merged = strongestLayer(normalizeLayer(list[index].layer), next.layer)
    const keyUpgrade = next.importance === 'key' && list[index].importance !== 'key'
    if (merged !== normalizeLayer(list[index].layer) || (next.known && list[index].known !== true) || keyUpgrade) {
      list[index] = {
        ...list[index],
        layer: merged,
        known: list[index].known === true || next.known,
        ...(keyUpgrade ? { importance: 'key' } : {}),
      }
      return { events: list, added: false, updated: true }
    }
    return { events: list, added: false }
  }
  list.push({ ...next, at })
  while (list.length > LIMITS.events) list.shift()
  return { events: list, added: true }
}

/**
 * Validate a chapter summary.
 *
 * The summary is what keeps a long session readable: events older than it never
 * reach the digest again, so the prompt stays the same size while the story grows.
 *
 * @returns {{text: string} | null}
 */
export function normalizeSummary(input = {}) {
  const text = trim(input.text !== undefined ? input.text : input.summary, 400)
  if (text === '') return null
  return { text }
}

/**
 * Minimum gap between two chapter summaries.
 *
 * A summary replaces the digest's history instead of adding to it, so the write
 * budget does not apply to it — which would let a model rewrite the recap every
 * minute, each time a little vaguer. A floor is the cheapest way to stop that
 * without blocking the one legitimate rewrite (the first summary, when it is
 * still empty).
 */
export const SUMMARY_MIN_GAP_MS = 180_000

/**
 * May a summary be written now?
 *
 * @param {object|null} previous the current summary, if any
 * @param {number} [at] now
 * @param {number} [gapMs]
 * @returns {{ok: boolean, waitMs: number}}
 */
export function summaryGuard(previous, at = Date.now(), gapMs = SUMMARY_MIN_GAP_MS) {
  if (!previous || !previous.text) return { ok: true, waitMs: 0 }
  const written = Number(previous.at)
  // No usable timestamp (older file, hand-edited): do not block on a guess.
  if (!Number.isFinite(written) || written <= 0) return { ok: true, waitMs: 0 }
  const since = at - written
  if (!(since >= 0)) return { ok: true, waitMs: 0 }
  if (since >= gapMs) return { ok: true, waitMs: 0 }
  return { ok: false, waitMs: gapMs - since }
}

/**
 * Replace the previous summary with a new one (a chapter just ended).
 *
 * Chapter numbering is the plugin's job, not the model's: models are bad at
 * counting, and a wrong number is worse than no number.
 *
 * @returns {{chapter: number, text: string, at: number, coveredEvents: number}}
 */
export function nextSummary(previous, input, at = Date.now(), coveredEvents = 0) {
  const next = normalizeSummary(input)
  if (!next) return previous || null
  const chapter = Math.max(0, Number(previous && previous.chapter) || 0) + 1
  return { chapter, text: next.text, at, coveredEvents }
}
/**
 * Validate one open question.
 *
 * @returns {{question: string, status: string} | null}
 */
export function normalizeThread(input = {}) {
  const question = trim(input.question, 80)
  if (question === '') return null
  return { question, status: input.status === 'closed' ? 'closed' : 'open', layer: normalizeLayer(input.layer) }
}

/**
 * Character-bigram overlap, 0–1.
 *
 * Containment is not enough: the model rephrases ("那个能力是什么" vs "那个能力到底是什么"),
 * and the inserted word sits in the middle, so `includes` misses it. Bigrams handle
 * insertions, and the min-length denominator keeps "能力是什么" close to both.
 */
function similarity(a, b) {
  const grams = (text) => {
    const flat = keyOf(text)
    const out = new Set()
    for (let i = 0; i < flat.length - 1; i += 1) out.add(flat.slice(i, i + 2))
    return out
  }
  const left = grams(a)
  const right = grams(b)
  if (left.size === 0 || right.size === 0) return 0
  let shared = 0
  for (const gram of left) if (right.has(gram)) shared += 1
  return shared / Math.min(left.size, right.size)
}

/**
 * Add a question, or close one by fuzzy match.
 *
 * Fuzzy on purpose: the model will not reproduce "能力是什么" verbatim the second
 * time it reports the same thread.
 *
 * @returns {{threads: object[], created: boolean, closed: boolean}}
 */
export function upsertThread(threads, entry, at = Date.now()) {
  const list = (Array.isArray(threads) ? threads : []).map((item) => ({ ...item }))
  const next = normalizeThread(entry)
  if (!next) return { threads: list, created: false, closed: false }

  const hit = list.find((item) => similarity(item.question, next.question) >= 0.6)

  if (next.status === 'closed') {
    if (!hit) return { threads: list, created: false, closed: false }
    hit.status = 'closed'
    hit.closedAt = at
    return { threads: list, created: false, closed: true }
  }

  if (hit) {
    const merged = strongestLayer(normalizeLayer(hit.layer), next.layer)
    if (merged !== normalizeLayer(hit.layer)) hit.layer = merged
    if (hit.status === 'closed') {
      hit.status = 'open'
      delete hit.closedAt
      return { threads: list, created: false, closed: false }
    }
    return { threads: list, created: false, closed: false }
  }

  list.push({ ...next, openedAt: at })
  while (list.length > LIMITS.threads) list.shift()
  return { threads: list, created: true, closed: false }
}

/**
 * The digest that rides in front of every wake and banter message.
 *
 * Order is by usefulness under pressure: what happened so far (the chapter
 * summary), who is present, what is still open, and only then what just happened.
 * Everything is one line per kind so the budget can be spent on content rather
 * than layout.
 *
 * Only `known` records are rendered — that is the spoiler gate, and it is enforced
 * here rather than left to the prompt.
 *
 * A summary supersedes the events it covers: those are still in `events.json` for
 * a full read, but they no longer ride in every prompt. That is what keeps the
 * digest the same size at hour four as it was at minute five.
 *
 * @param {object} state
 * @param {object[]} [state.characters]
 * @param {object[]} [state.threads]
 * @param {object[]} [state.events]
 * @param {object|null} [state.summary]
 * @param {object} [options]
 * @param {number} [options.budget]
 * @returns {string} empty string when there is nothing to say
 */
export function formatDigest({ characters = [], threads = [], events = [], summary = null } = {}, { budget = DIGEST_BUDGET } = {}) {
  const recap = summary && summary.text ? String(summary.text).trim() : ''
  const coveredAt = summary && Number(summary.at) > 0 ? Number(summary.at) : 0

  const who = (Array.isArray(characters) ? characters : [])
    .filter((item) => item && item.known !== false && item.name && isVisibleLayer(item.layer))
    .map((item) => (item.role ? item.name + '(' + item.role + ')' : item.name) + layerMark(item.layer))
  const open = (Array.isArray(threads) ? threads : [])
    .filter((item) => item && item.status !== 'closed' && item.question && isVisibleLayer(item.layer))
    .map((item) => item.question + layerMark(item.layer))
  const recentPool = (Array.isArray(events) ? events : [])
    .filter((item) => item && item.known !== false && item.summary && isVisibleLayer(item.layer))
    .filter((item) => coveredAt === 0 || !(Number(item.at) > 0) || Number(item.at) > coveredAt)
  const keyEvents = recentPool.filter((item) => item.importance === 'key').slice(-2)
  const normalEvents = recentPool.filter((item) => item.importance !== 'key').slice(-(3 - keyEvents.length))
  const recent = [...keyEvents, ...normalEvents]
    .sort((a, b) => (Number(a.at) || 0) - (Number(b.at) || 0))
    .map((item) => item.summary + layerMark(item.layer))

  const lines = []
  // The recap is one line in every prompt, so it gets a hard cap of its own: a
  // 400-character summary would otherwise crowd out the people and the threads.
  if (recap !== '') lines.push('前情：' + (recap.length > 160 ? recap.slice(0, 160) + '…' : recap))
  if (who.length > 0) lines.push('人物：' + who.join('、'))
  if (open.length > 0) lines.push('未解：' + open.join('｜'))
  if (recent.length > 0) lines.push('最近：' + recent.join('｜'))

  let text = lines.join('\n')
  if (text === '') return ''

  // Cut from the least valuable end: trim the "recent" line first.
  while (text.length > budget && lines.length > 0) {
    const last = lines[lines.length - 1]
    if (last.length > 40) {
      lines[lines.length - 1] = last.slice(0, Math.max(40, last.length - (text.length - budget) - 1)) + '…'
    } else {
      lines.pop()
    }
    text = lines.join('\n')
  }
  return text
}
