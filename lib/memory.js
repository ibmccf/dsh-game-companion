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
 * A character may also carry `facts`: short claims with an evidence level, so a
 * person is remembered as "只记得名字（证据 2）" rather than a bare name. The page
 * view (`formatCharacterPage`) is the full record; the digest spends one or two
 * of the strongest facts and nothing more.
 *
 * Pure functions only: reading and writing files belongs to the caller.
 *
 * @module dsh-game-companion/lib/memory
 */

/** How many entries each kind keeps. Old entries roll off; threads do not. */
export const LIMITS = { characters: 40, threads: 24, events: 200 }

/** Default digest budget in characters. */
export const DIGEST_BUDGET = 380

// ---- facts ----------------------------------------------------------------

/**
 * One character's fact ceiling.
 *
 * Twelve is roughly a page: enough for a side character's three or four beats
 * plus the protagonist's run-in with the plot, and still short enough to read
 * without paging. Eviction is by evidence first and age second.
 */
export const MAX_FACTS_PER_CHARACTER = 12

/** Two facts above this character-bigram overlap are the same claim, reworded. */
export const FACT_SAME_THRESHOLD = 0.82

/** Evidence loses one point per ten minutes, so last scene's line beats hearsay. */
export const FACT_DECAY_MS = 600_000

/** Evidence is an ordinal: 0 unconfirmed, 1 inferred, 2 corroborated, 3 shown. */
export const MAX_EVIDENCE = 3

/** A fact rides in a 380-character digest; anything longer is a paragraph. */
const FACT_TEXT_MAX = 60

/** Where a fact came from ("字幕", "画面"), short enough to print inline. */
const FACT_SOURCE_MAX = 24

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
 * `facts`, `firstSeenAt` and `lastSeenAt` are optional and only appear when the
 * input carries them: a record written before those fields existed normalizes
 * back to exactly the five original keys, so old files stay byte-stable (and the
 * old deepEqual test keeps passing). Readers go through `factsOf()` for the
 * "no facts yet" case instead of expecting an empty array.
 *
 * @returns {{name: string, role: string, aliases: string[], known: boolean, layer: string, facts?: object[], firstSeenAt?: number, lastSeenAt?: number} | null}
 */
export function normalizeCharacter(input = {}) {
  const name = trim(input.name, 20)
  if (name === '') return null
  const aliases = (Array.isArray(input.aliases) ? input.aliases : [])
    .map((alias) => trim(alias, 20))
    .filter((alias) => alias !== '' && alias !== name)
    .slice(0, 4)
  const record = {
    name,
    role: trim(input.role, 24),
    aliases,
    known: input.known !== false,
    layer: normalizeLayer(input.layer),
  }
  const facts = normalizeFacts(input.facts)
  if (facts.length > 0) record.facts = facts
  const first = stampOf(input.firstSeenAt)
  if (first > 0) record.firstSeenAt = first
  const last = stampOf(input.lastSeenAt)
  if (last > 0) record.lastSeenAt = last
  return record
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
 * existing record instead of creating a second character. The same call keeps
 * `firstSeenAt`/`lastSeenAt` current and merges any incoming facts through
 * `addFact`, so one upsert can carry a name, an alias and the line that proved it.
 *
 * @param {object[]} characters
 * @param {object} entry character-shaped input, optionally with `facts`
 * @param {number} [at] when the character was seen; defaults to now
 * @returns {{characters: object[], created: boolean, updated: boolean, suspected: string|null}}
 */
export function upsertCharacter(characters, entry, at = Date.now()) {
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
    const stamp = stampOf(at) || Date.now()
    const created = { ...next }
    if (Array.isArray(created.facts)) created.facts = created.facts.map((fact) => ({ ...fact, at: fact.at || stamp }))
    if (!stampOf(created.firstSeenAt)) created.firstSeenAt = stamp
    created.lastSeenAt = Math.max(stampOf(created.lastSeenAt), stamp)
    list.push(created)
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
  // 事实也走 addFact：去重、证据取高、12 条上限只维护一份实现。
  const stamp = stampOf(at) || Date.now()
  for (const fact of normalizeFacts(next.facts)) {
    const merged = addFact(hit, { ...fact, at: fact.at || stamp })
    if (merged.character.facts) hit.facts = merged.character.facts
    if (merged.added) updated = true
  }
  // 首次/最近出场只前移、不倒退；一次空更新不该抹掉旧时间。
  if (!stampOf(hit.firstSeenAt)) {
    hit.firstSeenAt = stamp
    updated = true
  }
  hit.lastSeenAt = Math.max(stampOf(hit.lastSeenAt), stamp)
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

/** Hard cap of a recap; also the ceiling a consolidation call is validated against. */
export const SUMMARY_MAX_CHARS = 400
/** Key beats that must survive a rewrite. Kept out of the digest; used to fight drift. */
export const SUMMARY_SPINE_MAX = 5
export const SUMMARY_SPINE_ITEM_CHARS = 40

/**
 * Validate a chapter summary.
 *
 * The summary is what keeps a long session readable: events older than it never
 * reach the digest again, so the prompt stays the same size while the story grows.
 *
 * Version 2 adds two fields, both optional so a summary written by 0.18 still
 * normalizes:
 *   - `spine`: 1–5 key beats, the anti-drift checklist a rewrite must cover;
 *   - `coversAt`: the watermark (newest event folded in). `at` is when the write
 *     happened, which can be seconds later than the last folded event; filtering
 *     the digest by `at` would swallow events that arrived while the call ran.
 *
 * @returns {{text: string, spine: string[], coversAt: number} | null}
 */
export function normalizeSummary(input = {}) {
  const text = trim(input.text !== undefined ? input.text : input.summary, SUMMARY_MAX_CHARS)
  if (text === '') return null
  const spine = (Array.isArray(input.spine) ? input.spine : [])
    .map((item) => trim(item, SUMMARY_SPINE_ITEM_CHARS))
    .filter((item) => item !== '')
    .slice(0, SUMMARY_SPINE_MAX)
  const stamp = Number(input.coversAt)
  return { text, spine, coversAt: Number.isFinite(stamp) && stamp > 0 ? Math.round(stamp) : 0 }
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
 * counting, and a wrong number is worse than no number. `rev` counts rewrites of
 * the same chapter so a caller can tell "the recap changed" from "nothing new".
 *
 * @returns {{version: number, chapter: number, text: string, spine: string[], coversAt: number, coveredCount: number, rev: number, at: number}}
 */
export function nextSummary(previous, input, at = Date.now(), coveredEvents = 0) {
  const next = normalizeSummary(input)
  if (!next) return previous || null
  const chapter = Math.max(0, Number(previous && previous.chapter) || 0) + 1
  const rev = Math.max(1, (Number(previous && previous.rev) || 0) + 1)
  const stamp = Number(at)
  const writtenAt = Number.isFinite(stamp) && stamp > 0 ? Math.round(stamp) : Date.now()
  return {
    version: 2,
    chapter,
    text: next.text,
    spine: next.spine,
    coversAt: next.coversAt > 0 ? next.coversAt : writtenAt,
    coveredCount: Math.max(0, Math.round(Number(coveredEvents) || 0)),
    rev,
    at: writtenAt,
  }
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

// ---- facts: records, dedupe, scoring --------------------------------------

/**
 * One claim about a person.
 *
 * `evidence` is an ordinal: 0 unconfirmed, 1 inferred, 2 corroborated, 3 stated
 * on screen. `negated` keeps a denial in the record ("不是所长") but scores it
 * zero, so it can never be quoted back as support for the claim it denies.
 *
 * @typedef {{text: string, evidence: number, at: number, source: string, negated?: boolean}} Fact
 */

/** Epoch milliseconds, or 0 when the value is not a usable timestamp. */
function stampOf(value) {
  const stamp = Number(value)
  return Number.isFinite(stamp) && stamp > 0 ? stamp : 0
}

/** Clamp evidence into 0–3; garbage becomes 0 instead of poisoning a score. */
function evidenceLevel(value) {
  const level = Math.round(Number(value))
  if (!Number.isFinite(level)) return 0
  return Math.min(MAX_EVIDENCE, Math.max(0, level))
}

/**
 * Validate one fact.
 *
 * @returns {Fact | null} null when there is no text to remember
 */
function normalizeFact(input = {}) {
  const text = trim(input.text, FACT_TEXT_MAX)
  if (text === '') return null
  const fact = {
    text,
    evidence: evidenceLevel(input.evidence),
    at: stampOf(input.at),
    source: trim(input.source, FACT_SOURCE_MAX),
  }
  if (input.negated) fact.negated = true
  return fact
}

/**
 * Read a character's facts without trusting what came off disk.
 *
 * Old files have no `facts` at all; that means "no facts", not an error.
 */
function factsOf(character) {
  const list = Array.isArray(character && character.facts) ? character.facts : []
  const out = []
  for (const raw of list) {
    const fact = normalizeFact(raw)
    if (fact) out.push(fact)
  }
  return out
}

/**
 * Which fact leaves first when the bucket is full: lowest evidence, then oldest.
 *
 * 返回下标而不是先排序：调用方手里可能还拿着这些对象，原地 splice 更省心。
 */
function weakestFactIndex(facts) {
  let weakest = 0
  for (let i = 1; i < facts.length; i += 1) {
    const item = facts[i]
    const held = facts[weakest]
    if (item.evidence < held.evidence
      || (item.evidence === held.evidence && stampOf(item.at) < stampOf(held.at))) weakest = i
  }
  return weakest
}

/** Trim the facts list down to the cap; returns the fact that was evicted last. */
function enforceFactLimit(facts) {
  let evicted = null
  while (facts.length > MAX_FACTS_PER_CHARACTER) {
    evicted = facts.splice(weakestFactIndex(facts), 1)[0]
  }
  return evicted
}

/**
 * Merge a list of facts with the one rule set: the same claim collapses, higher
 * evidence wins, and the cap evicts the weakest.
 *
 * 导入旧文件、upsert 合并与单条 addFact 都走这里；三处各写一套迟早会对不上。
 */
function normalizeFacts(list) {
  const facts = []
  for (const raw of Array.isArray(list) ? list : []) {
    const fact = normalizeFact(raw)
    if (!fact) continue
    const hit = facts.findIndex((item) => similarity(item.text, fact.text) >= FACT_SAME_THRESHOLD)
    if (hit < 0) facts.push(fact)
    else if (fact.evidence > facts[hit].evidence) facts[hit] = fact
  }
  enforceFactLimit(facts)
  return facts
}

/**
 * Copy a character with a facts array and fresh seen-at stamps.
 *
 * 不原地改入参：addFact 的返回值才是权威，调用方可能同时拿着旧快照。
 */
function characterWithFacts(base, facts, at) {
  const next = { ...base }
  if (facts.length > 0) next.facts = facts
  else delete next.facts
  const stamp = stampOf(at)
  if (stamp > 0) {
    if (!stampOf(next.firstSeenAt)) next.firstSeenAt = stamp
    next.lastSeenAt = Math.max(stampOf(next.lastSeenAt), stamp)
  }
  return next
}

/**
 * Add one fact to a character, merging a reworded repeat.
 *
 * Duplicate detection is bigram overlap, not equality: the model paraphrases
 * ("只记得名字" / "只记得名字了") far more often than it repeats a line verbatim.
 * A repeat never lowers evidence; a stronger retelling replaces the weak one.
 * Evidence 0 is stored — it is a lead, not a claim — but the digest skips it.
 *
 * @param {object} character
 * @param {{text?: string, evidence?: number, source?: string, at?: number}} entry
 * @returns {{character: object, added: boolean, reason: 'created'|'upgraded'|'duplicate'|'evicted'|'empty'}}
 */
export function addFact(character, { text, evidence = 0, source = '', at = Date.now() } = {}) {
  const base = character && typeof character === 'object' ? character : {}
  const incoming = normalizeFact({ text, evidence, source, at })
  if (!incoming) return { character: { ...base }, added: false, reason: 'empty' }

  const facts = factsOf(base)
  // 没有 at 的旧事实按本次观测时间落章：缺字段不等于「很久以前」。
  incoming.at = stampOf(incoming.at) || stampOf(at) || Date.now()

  const hit = facts.findIndex((item) => similarity(item.text, incoming.text) >= FACT_SAME_THRESHOLD)
  if (hit >= 0) {
    const previous = facts[hit]
    if (incoming.evidence > previous.evidence) facts[hit] = incoming
    return {
      character: characterWithFacts(base, facts, incoming.at),
      added: false,
      reason: incoming.evidence > previous.evidence ? 'upgraded' : 'duplicate',
    }
  }

  facts.push(incoming)
  const evicted = enforceFactLimit(facts)
  return {
    character: characterWithFacts(base, facts, incoming.at),
    added: evicted !== incoming,
    reason: evicted === incoming ? 'evicted' : 'created',
  }
}

/**
 * How much a fact is worth in the digest.
 *
 * Evidence dominates (10 points per level) because one line the game actually
 * showed should outrank a dozen guesses. Freshness is only a tie-breaker (−1 per
 * ten minutes, floor 0): enough to prefer this scene's version of an old claim
 * without forgetting the first chapter's reveal. Negated facts score zero so a
 * denial can never be quoted as support.
 *
 * @param {Partial<Fact>} fact
 * @param {number} [now] epoch ms; a parameter so tests do not race the clock
 * @returns {number} 0 or more, higher is more worth showing
 */
export function scoreFact(fact, now = Date.now()) {
  if (!fact || typeof fact !== 'object' || fact.negated) return 0
  const base = evidenceLevel(fact.evidence) * 10
  const at = stampOf(fact.at)
  // 没有时间戳的旧数据不扣分：缺字段不是「过期」的证据。
  if (at <= 0) return base
  const age = Math.max(0, (Number(now) || Date.now()) - at)
  return Math.max(0, base - Math.floor(age / FACT_DECAY_MS))
}

/** Strongest first; ties keep the newer retelling, then insertion order. */
function rankFacts(facts) {
  return facts
    .map((fact, index) => ({ fact, index, score: scoreFact(fact) }))
    .sort((a, b) => b.score - a.score
      || stampOf(b.fact.at) - stampOf(a.fact.at)
      || a.index - b.index)
    .map((entry) => entry.fact)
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
 * Facts are a garnish, not a fourth section: the strongest one or two ride after
 * the person's name, because "华音(病人)：只记得名字" is what sounds like memory
 * while a bare name list sounds like a cast list. Under pressure the recent beats
 * are trimmed first, then facts, then the unresolved questions; the people line
 * itself is only ever truncated, never removed.
 *
 * @param {object} state
 * @param {object[]} [state.characters]
 * @param {object[]} [state.threads]
 * @param {object[]} [state.events]
 * @param {object|null} [state.summary]
 * @param {object} [options]
 * @param {number} [options.budget]
 * @param {number} [options.maxFactsPerCharacter] facts after each name, default 2
 * @returns {string} empty string when there is nothing to say
 */
export function formatDigest({ characters = [], threads = [], events = [], summary = null } = {}, { budget = DIGEST_BUDGET, maxFactsPerCharacter = 2 } = {}) {
  const recap = summary && summary.text ? String(summary.text).trim() : ''
  // v2 summaries carry the watermark explicitly; a 0.18 file only has `at`, and an
  // old file with neither keeps every event eligible rather than guessing.
  const watermark = summary ? Number(summary.coversAt) : 0
  const coveredAt = summary
    ? (Number.isFinite(watermark) && watermark > 0 ? watermark : (Number(summary.at) > 0 ? Number(summary.at) : 0))
    : 0
  const factLimit = Math.max(0, Math.min(MAX_FACTS_PER_CHARACTER, Math.floor(Number(maxFactsPerCharacter)) || 0))

  const who = (Array.isArray(characters) ? characters : [])
    .filter((item) => item && item.known !== false && item.name && isVisibleLayer(item.layer))
    .map((item) => ({
      label: (item.role ? item.name + '(' + item.role + ')' : item.name) + layerMark(item.layer),
      // 证据 0 的线索留给认识页，不占摘要字数；被否定的事实分数为 0，
      // 只在名额有剩时垫底出现，不会盖过任何一条正面事实。
      facts: rankFacts(factsOf(item).filter((fact) => fact.evidence > 0)).slice(0, factLimit),
    }))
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

  // The recap is one line in every prompt, so it gets a hard cap of its own: a
  // 400-character summary would otherwise crowd out the people and the threads.
  const recapLine = recap === '' ? '' : '前情：' + (recap.length > 160 ? recap.slice(0, 160) + '…' : recap)
  const whoParts = () => who.map((entry) => (entry.facts.length > 0
    ? entry.label + '：' + entry.facts.map((fact) => fact.text).join('；')
    : entry.label))
  const buildLines = () => {
    const lines = []
    if (recapLine !== '') lines.push(recapLine)
    const people = whoParts()
    if (people.length > 0) lines.push('人物：' + people.join('、'))
    if (open.length > 0) lines.push('未解：' + open.join('｜'))
    if (recent.length > 0) lines.push('最近：' + recent.join('｜'))
    return lines
  }

  let lines = buildLines()
  let text = lines.join('\n')
  if (text === '') return ''

  // 旧版就是从最后一行开始砍，这一段保持同样的手感。
  const trimTailLine = (prefix) => {
    while (text.length > budget && lines.length > 0 && lines[lines.length - 1].startsWith(prefix)) {
      const last = lines[lines.length - 1]
      if (last.length > 40) {
        const target = Math.max(40, last.length - (text.length - budget) - 1)
        lines[lines.length - 1] = last.slice(0, Math.min(last.length - 2, target)) + '…'
      } else {
        lines.pop()
        // 整行删掉「最近」后清空 recent：第 2 步会重建行，不清就会把刚裁的内容贴回来。
        if (prefix === '最近：') recent.length = 0
      }
      text = lines.join('\n')
    }
  }

  // 1) 「最近」先让位。
  trimTailLine('最近：')

  // 2) 再裁事实：支撑性内容先走，人名和关系留下。
  while (text.length > budget && dropWeakestFact(who)) {
    lines = buildLines()
    text = lines.join('\n')
  }

  // 3) 然后裁「未解」，仍是旧版的截断/整行删除。
  trimTailLine('未解：')

  // 4) 最后才动人名行与前情行：只截断、不整行删除。
  const cutLine = (index, keep) => {
    const line = lines[index]
    if (!line || keep < 1 || keep >= line.length - 1) return
    lines[index] = line.slice(0, keep) + '…'
    text = lines.join('\n')
  }
  const indexOf = (prefix) => lines.findIndex((line) => line.startsWith(prefix))
  const roomFor = (index) => budget - lines.reduce((sum, line, i) => (i === index ? sum : sum + line.length + 1), 0) - 1
  if (text.length > budget) {
    const whoIndex = indexOf('人物：')
    // 有前情时先给人物行留 40 字：旧版会把短的人名行整个删掉，这里反过来，
    // 让前情吸收剩下的超支，人名永远看得见。
    if (whoIndex >= 0 && indexOf('前情：') >= 0) {
      cutLine(whoIndex, Math.max(4, Math.min(40, lines[whoIndex].length - 1, budget - 2)))
    }
    const recapIndex = indexOf('前情：')
    if (text.length > budget && recapIndex >= 0) cutLine(recapIndex, Math.max(6, roomFor(recapIndex)))
    const actor = indexOf('人物：')
    if (text.length > budget && actor >= 0) cutLine(actor, Math.max(4, roomFor(actor)))
    if (text.length > budget) cutLine(indexOf('人物：'), Math.max(2, roomFor(indexOf('人物：'))))
  }
  return text
}

/** Drop the lowest-scoring fact still shown (ties: the last one); false when none is left. */
function dropWeakestFact(who) {
  let target = null
  for (const entry of who) {
    for (const fact of entry.facts) {
      const score = scoreFact(fact)
      // 同分时取靠后的那条：遍历顺序已经是「强者在前」，先裁最后一条能保住靠前的名字。
      if (target === null || score <= target.score) target = { entry, fact, score }
    }
  }
  if (target === null) return false
  target.entry.facts = target.entry.facts.filter((fact) => fact !== target.fact)
  return true
}

/**
 * The full page for one person: who they are, how they connect to the cast, and
 * every fact remembered about them with its evidence level.
 *
 * The digest can only carry one or two facts, so this is where the rest of the
 * record stays readable — the model asks for a page when the player asks about
 * someone, instead of re-reading characters.json and rebuilding the context.
 *
 * Unknown names return an empty string: a page is evidence, not an auto-complete.
 * Spoiler gating is the caller's business; the digest applies `known`, while a
 * page asked for by name is allowed to include what memory holds (and marks an
 * unconfirmed person in the title).
 *
 * @param {object} state
 * @param {object[]} [state.characters]
 * @param {object[]} [state.events]
 * @param {string} name a name or an alias
 * @returns {string} empty string when nobody matches
 */
export function formatCharacterPage({ characters = [], events = [] } = {}, name) {
  const wanted = keyOf(name)
  if (wanted === '') return ''
  const list = Array.isArray(characters) ? characters : []
  const character = list.find((item) => item && item.name && (
    keyOf(item.name) === wanted
    || (Array.isArray(item.aliases) && item.aliases.some((alias) => keyOf(alias) === wanted))))
  if (!character) return ''

  const lines = ['认识页：' + character.name + (character.known === false ? '（未确认）' : '')]
  lines.push('身份：' + (character.role ? character.role : '未知') + '（' + layerLabel(character.layer) + '）')
  if (Array.isArray(character.aliases) && character.aliases.length > 0) {
    lines.push('别名：' + character.aliases.join('、'))
  }
  lines.push('关系：' + relationLine(character, events))
  const facts = rankFacts(factsOf(character))
  if (facts.length === 0) {
    lines.push('事实：暂无')
  } else {
    lines.push('事实：')
    for (let i = 0; i < facts.length; i += 1) lines.push((i + 1) + '. ' + factLine(facts[i]))
  }
  return lines.join('\n')
}

/** 观察/推断/假设：与摘要里的（推断）标记同一套词，页面上写全。 */
function layerLabel(layer) {
  const value = normalizeLayer(layer)
  return value === 'inference' ? '推断' : value === 'hypothesis' ? '假设' : '观察'
}

/** 证据等级写成可读词；数字仍保留，模型引用时不必只靠形容词。 */
function evidenceLabel(level) {
  return ['未证', '弱', '中', '强'][level] || '未证'
}

/** One bullet: the claim, its evidence level and where it came from. */
function factLine(fact) {
  const level = evidenceLevel(fact.evidence)
  const marks = ['证据 ' + level + '/' + MAX_EVIDENCE + '·' + evidenceLabel(level)]
  if (fact.negated) marks.push('已否定')
  if (fact.source) marks.push('来源：' + fact.source)
  return fact.text + '（' + marks.join('，') + '）'
}

/**
 * How this person sits among the cast: how often the story showed them, who
 * shared the screen, and when memory first/last saw them.
 *
 * 同场次数只数 events 里真的点了名的段落；没有就如实说「出场 0 次」，不猜关系。
 */
function relationLine(character, events) {
  const keys = new Set([keyOf(character.name), ...(Array.isArray(character.aliases) ? character.aliases.map(keyOf) : [])]
    .filter(Boolean))
  const seen = (Array.isArray(events) ? events : [])
    .filter((item) => item && item.known !== false && Array.isArray(item.characters))
    .filter((item) => item.characters.some((entry) => keys.has(keyOf(entry))))
  const partners = new Map()
  for (const event of seen) {
    for (const other of new Set(event.characters)) {
      if (typeof other !== 'string' || other === '' || keys.has(keyOf(other))) continue
      partners.set(other, (partners.get(other) || 0) + 1)
    }
  }
  const top = [...partners.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 3)
  const parts = ['出场 ' + seen.length + ' 次']
  if (top.length > 0) parts.push('与 ' + top.map(([other, count]) => other + ' 同场 ' + count + ' 次').join('、'))
  const first = stampOf(character.firstSeenAt)
  const last = stampOf(character.lastSeenAt)
  if (first > 0) parts.push('首次 ' + agoText(first))
  if (last > 0) parts.push('最近 ' + agoText(last))
  return parts.join('；')
}

/** 相对时间：页面上不需要绝对日期，玩家只关心「多久以前」。 */
function agoText(at) {
  const stamp = stampOf(at)
  if (stamp <= 0) return ''
  const diff = Math.max(0, Date.now() - stamp)
  if (diff < 60_000) return '刚刚'
  if (diff < 3_600_000) return Math.floor(diff / 60_000) + ' 分钟前'
  if (diff < 86_400_000) return Math.floor(diff / 3_600_000) + ' 小时前'
  return Math.floor(diff / 86_400_000) + ' 天前'
}
