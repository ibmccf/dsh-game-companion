/**
 * Per-game ASR hotwords, and the spellings the transcriber gets wrong.
 *
 * Whisper has no real vocabulary bias: the only lever is the prompt it reads
 * before listening (`asr.py` turns this list into `initial_prompt` plus the
 * `hotwords` kwarg), which is why a name that never appears in the prompt comes
 * back as whatever sounds closest — 梅莉 became 美丽 sixteen times in one
 * session. The list is therefore worth maintaining per game rather than per
 * profile: the cast of one game is noise in the next one, and 20 names is about
 * as much prompt as helps.
 *
 * The alias map is the other half. It is deliberately NOT a rewriter: 美丽 is
 * also an ordinary word, so replacing it inside every transcript would corrupt
 * dialogue. The map records "this spelling probably means that name" and rides
 * in front of the model, which can tell the two apart from context.
 */

export const MAX_HOTWORDS = 20
export const MAX_HOTWORD_LENGTH = 12
export const MAX_ALIASES = 60
const SPLIT = /[,，;；、\s]+/
const EDGE = /^[「『"'“”‘’（(【[]+|[」』"'“”‘’）)】\]]+$/g

/** The list as the transcriber wants it, without empty slots or duplicates. */
export function parseHotwordText(value) {
  const seen = new Set()
  const terms = []
  for (const raw of String(value ?? '').split(SPLIT)) {
    const term = normalizeHotword(raw)
    if (term === '' || seen.has(term)) continue
    seen.add(term)
    terms.push(term)
  }
  return terms.slice(0, MAX_HOTWORDS)
}

export function formatHotwordText(terms) {
  return (Array.isArray(terms) ? terms : []).join('，')
}

/**
 * One candidate term, or '' when it cannot be a name.
 *
 * Two characters is the floor: single characters are almost always a leftover
 * particle, and they cost prompt space that a real name needs.
 */
export function normalizeHotword(value) {
  const term = String(value ?? '')
    .replace(EDGE, '')
    .replace(/\s+/g, '')
    .trim()
  if (term.length < 2 || term.length > MAX_HOTWORD_LENGTH) return ''
  // A term has to carry at least one letter; digits and punctuation alone are
  // numbers and units, which the clue channel already keeps.
  if (!/\p{L}/u.test(term)) return ''
  return term
}

/**
 * Existing list + new terms, oldest first so the fund of names stays put.
 *
 * @returns {{terms: string[], added: string[], rejected: string[]}}
 */
export function mergeHotwords(existing, adds) {
  const terms = parseHotwordText(formatHotwordText(existing))
  const seen = new Set(terms)
  const added = []
  const rejected = []
  for (const value of Array.isArray(adds) ? adds : [adds]) {
    const raw = String(value ?? '').trim()
    if (raw === '') continue
    const term = normalizeHotword(raw)
    if (term === '') { rejected.push(raw); continue }
    if (seen.has(term)) continue
    if (terms.length >= MAX_HOTWORDS) { rejected.push(raw); continue }
    seen.add(term)
    terms.push(term)
    added.push(term)
  }
  return { terms, added, rejected }
}

export function removeHotwords(existing, removes) {
  const drop = new Set((Array.isArray(removes) ? removes : [removes]).map((value) => normalizeHotword(value)).filter(Boolean))
  const terms = parseHotwordText(formatHotwordText(existing))
  const removed = terms.filter((term) => drop.has(term))
  return { terms: terms.filter((term) => !drop.has(term)), removed }
}

/** `听错→正确`, one pair per line. Malformed lines are ignored, not guessed. */
export function parseAliasText(value) {
  const map = new Map()
  for (const line of String(value ?? '').split(/\r?\n/)) {
    const [left, right] = line.split(/[→=＞>]/)
    const from = normalizeHotword(left)
    const to = normalizeHotword(right)
    if (from === '' || to === '' || from === to) continue
    if (map.size >= MAX_ALIASES) break
    map.set(from, to)
  }
  return map
}

export function formatAliasText(map) {
  const entries = map instanceof Map ? [...map.entries()] : Object.entries(map || {})
  return entries.filter(([from, to]) => from && to && from !== to).map(([from, to]) => `${from}→${to}`).join('\n')
}

/**
 * Add or overwrite alias pairs. A pair is accepted only when both sides are
 * usable terms, so a typo in the tool call cannot poison the map.
 *
 * @param {Map<string,string>} existing
 * @param {string[]} pairs either "错→对" strings or {from,to} objects
 */
export function mergeAliases(existing, pairs) {
  const map = new Map(existing instanceof Map ? existing : parseAliasText(existing))
  const added = []
  const rejected = []
  for (const entry of Array.isArray(pairs) ? pairs : [pairs]) {
    const raw = entry && typeof entry === 'object' ? `${entry.from ?? ''}→${entry.to ?? ''}` : String(entry ?? '')
    const [left, right] = raw.split(/[→=＞>]/)
    const from = normalizeHotword(left)
    const to = normalizeHotword(right)
    if (from === '' || to === '' || from === to) { rejected.push(raw.trim()); continue }
    if (map.size >= MAX_ALIASES && !map.has(from)) { rejected.push(raw.trim()); continue }
    map.set(from, to)
    added.push(`${from}→${to}`)
  }
  return { map, added, rejected }
}

/**
 * Does this transcript probably mean a name we already know?
 *
 * Read-only: it answers "which alias spellings show up here", so a caller can
 * say out loud that 美丽 this time is the heroine and not the adjective.
 */
export function aliasHits(map, text) {
  const body = String(text ?? '')
  if (body === '' || !(map instanceof Map) || map.size === 0) return []
  return [...map.entries()]
    .filter(([from]) => body.includes(from))
    .map(([from, to]) => ({ from, to }))
}
