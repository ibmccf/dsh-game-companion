/**
 * Who a line is about, versus who says it.
 *
 * The 2026-12-07 review: the companion said "阿姨一出来就提自己胳膊被刺过"
 * for a line a *third person* spoke about 阿姨 — the speaker was 晚樱's aunt's
 * companion, not 阿姨. The same review found 「其实……也不怪晚樱妈妈」 read as an
 * apology by 晚樱 herself.
 *
 * lib/speaker.js already separates a self-introduction from a vocative. What it
 * does not do is the other half: a line can name a character without that
 * character speaking. RPG dialogue marks the speaker with a 「名字：」 prefix, and
 * narration about someone uses 「名字的…」 or 「名字站在…」. This module extracts
 * that, so the wake prompt can label a line as direct speech or as a report.
 *
 * Deliberately conservative: no prefix, no claim. A portrait proves presence,
 * not authorship, so nothing here guesses from a picture.
 *
 * @module dsh-game-companion/lib/narration
 */

/** 「谜：诶我说老大」 — a name and a colon at the very start of the line. */
const SPEAKER_PREFIX = /^\s*([\u4e00-\u9fffA-Za-z·]{1,6})\s*[：:]\s*(.+)$/u

/**
 * A line opening with a name that then describes that person: 「阿姨的胳膊…」
 * 「诺拉站在那两座墓碑前」. Only the first clause is inspected, because a
 * possessive later in the sentence is usually just a noun phrase.
 */
const REPORTED_VERBS = '站坐靠走看听笑哭沉默愣怔低抬摇点转望盯'

/**
 * Split 「名字：台词」 into speaker and body.
 *
 * @param {string} line
 * @returns {{speaker: string, body: string} | null} null when there is no prefix
 */
export function splitSpeakerPrefix(line) {
  const text = String(line === undefined || line === null ? '' : line).trim()
  if (text === '') return null
  const match = SPEAKER_PREFIX.exec(text)
  if (match === null) return null
  const speaker = match[1].trim()
  const body = match[2].trim()
  // A colon inside a URL, a timestamp or a ratio is not a speaker.
  if (body === '' || /^\d+$/.test(speaker) || body.length < 2) return null
  return { speaker, body }
}

/**
 * Does this line *describe* someone rather than quote them?
 *
 * @param {string} line
 * @param {string[]} [names] known cast names
 * @param {string[]} [aliases] extra names that mean the same people
 * @returns {{name: string, kind: 'possessive'|'action'} | null}
 */
export function reportedSubject(line, names = [], aliases = []) {
  const text = String(line === undefined || line === null ? '' : line).trim()
  if (text === '') return null
  const pool = [...names, ...aliases]
    .map((name) => String(name || '').trim())
    .filter((name) => name.length >= 2)
    .sort((a, b) => b.length - a.length)
  for (const name of pool) {
    if (!text.startsWith(name)) continue
    const rest = text.slice(name.length)
    if (rest.startsWith('的')) return { name, kind: 'possessive' }
    const first = rest.replace(/^[\s，,]/, '').slice(0, 1)
    if (first !== '' && REPORTED_VERBS.includes(first)) return { name, kind: 'action' }
  }
  return null
}

/**
 * Label one line for the wake prompt.
 *
 * @param {string} line
 * @param {object} [options]
 * @param {string[]} [options.castNames]
 * @param {string[]} [options.aliases]
 * @param {number} [options.maxChars] body budget (the caller's per-line cap)
 * @returns {{ text: string, speaker: string, mode: 'direct'|'reported'|'unknown', subject: string }}
 */
export function annotateLine(line, { castNames = [], aliases = [], maxChars = 48 } = {}) {
  const raw = String(line === undefined || line === null ? '' : line).trim()
  const cap = Math.max(8, Math.round(Number(maxChars) || 48))
  const prefix = splitSpeakerPrefix(raw)
  if (prefix !== null) {
    const body = prefix.body.length > cap ? prefix.body.slice(0, cap - 1) + '…' : prefix.body
    return { text: '[' + prefix.speaker + '] ' + body, speaker: prefix.speaker, mode: 'direct', subject: '' }
  }
  const subject = reportedSubject(raw, castNames, aliases)
  if (subject !== null) {
    const body = raw.length > cap ? raw.slice(0, cap - 1) + '…' : raw
    return { text: '[第三人称·' + subject.name + '] ' + body, speaker: '', mode: 'reported', subject: subject.name }
  }
  return { text: raw.length > cap ? raw.slice(0, cap - 1) + '…' : raw, speaker: '', mode: 'unknown', subject: '' }
}

/**
 * Annotate a block of lines, keeping the order. Used by formatSpeechBlock.
 *
 * @param {string[]} lines
 * @param {object} [options] same as annotateLine, plus { annotate = true }
 * @returns {string[]}
 */
export function annotateLines(lines, options = {}) {
  const list = Array.isArray(lines) ? lines : []
  if (options.annotate === false) return list.map((line) => String(line))
  return list.map((line) => annotateLine(line, options).text)
}
