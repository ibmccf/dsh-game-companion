/**
 * Structured clues out of one OCR line.
 *
 * A horror puzzle game puts its questions in numbers, symbols and short rules:
 * a four digit lock, a row of door plates, a note that says "start from the
 * largest". The dialogue-band OCR reads all of it, but a *line* like `2413` is
 * currently classified as format noise (a bare number can never be dialogue) and
 * thrown away — which is exactly the text a puzzle needs.
 *
 * This module only extracts; deciding whether a number is a clue, a date or a
 * chapter counter is the model's job, with the evidence attached.
 *
 * Pure and dependency free so it can be replayed in a test.
 *
 * @module dsh-game-companion/lib/clue-extract
 */

/** How sure a pattern is that this is a puzzle clue rather than prose. */
const CONFIDENCE = {
  number: 0.9,
  date: 0.9,
  roman: 0.75,
  chineseNumber: 0.8,
  symbol: 0.7,
  color: 0.55,
  direction: 0.55,
}

/**
 * @typedef {object} Clue
 * @property {'number'|'date'|'roman'|'chineseNumber'|'symbol'|'color'|'direction'} kind
 * @property {string} value the matched text, trimmed
 * @property {[number, number]} span offsets into the input text
 * @property {number} confidence 0..1
 */

// Match the complete date-shaped span before deciding if it is a real date.
// Consume malformed month/day widths too; `2024-02-003` must not become `2024`/`02`/`003`.
const DATE_SHAPE = /(?<!\d)(\d{4})\s*([年/.\-])\s*(\d+)\s*([月/.\-])\s*(\d+)(\s*日)?/gu
const VERSION_TAIL = /^(?:\.\d+)+(?:[a-z]+\d+[a-z0-9]*)?|^[a-z]+\d+[a-z0-9]*/i

/** Date-shaped spans and their Gregorian validity; offsets use the original line. */
export function calendarDateSpans(line) {
  const text = String(line ?? '')
  // Convert only single-width date characters, preserving UTF-16 OCR offsets.
  const comparable = text.replace(/[０-９．／－]/g, (char) => char.normalize('NFKC'))
  return [...comparable.matchAll(DATE_SHAPE)].map((match) => {
    const [shape, year, first, month, second, day, suffix] = match
    const start = match.index
    const y = Number(year)
    const m = Number(month)
    const d = Number(day)
    const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0)
    const lastDay = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1]
    const chinese = first === '年' && second === '月'
    const numeric = first === second && !suffix
    // A build/version suffix is not part of a Gregorian date (e.g. 2021.3.5f1).
    const next = comparable.slice(start + shape.length)
    const tail = chinese || /^T\d{2}:/i.test(next) ? '' : next.match(VERSION_TAIL)?.[0] ?? ''
    const value = text.slice(start, start + shape.length + tail.length)
    return { value, span: [start, start + value.length], valid: (chinese || numeric) && !tail && y > 0
      && month.length <= 2 && day.length <= 2 && d >= 1 && d <= lastDay }
  })
}

/** Date spans, including invalid ones, take priority over the patterns below. */
const PATTERNS = [
  { kind: 'roman', re: /(?<![A-Za-z])(?=[MDCLXVI]{2,})(M{0,4})(CM|CD|D?C{0,3})(XC|XL|L?X{0,3})(IX|IV|V?I{0,3})(?![A-Za-z])/g },
  { kind: 'number', re: /\d{2,8}/g },
  { kind: 'chineseNumber', re: /[零一二三四五六七八九十百千]{2,10}/g },
  { kind: 'symbol', re: /[△▲▽▼○●□■◇◆★☆✦✧✕✖✚✜☥☾☽⚝⚹]/gu },
  { kind: 'color', re: /(红|蓝|绿|黄|白|黑|紫|橙|青|银|金|灰)色?/gu },
  { kind: 'direction', re: /(左|右|上|下|东|南|西|北|顺时针|逆时针)/gu },
]

/**
 * A line that is nothing but a short row of one-to-three digit numbers.
 *
 * Door plates, four slot codes and "1 2 3 4" sequences are common puzzles, and a
 * single digit is not extractable on its own (too many false positives). The row
 * as a whole makes the intent obvious, so every token in it is kept.
 */
const NUMBER_ROW_RE = /^\s*(\d{1,3}(?:[\s,，、/|-]+\d{1,3}){1,7})\s*$/

/** Would this token be meaningless as a clue on its own? */
function isTooGeneric(kind, value) {
  if (kind === 'chineseNumber') {
    // Dialogue uses numerals too ("一起", "一万次"); require at least three
    // characters before treating a Chinese numeral as a clue.
    return value.length < 3
  }
  if (kind === 'number') {
    // "2" or "3" alone is usually a list marker or a timer.
    return value.length < 2
  }
  return false
}

/**
 * Extract structured clues from one OCR line.
 *
 * Overlapping matches are resolved by priority (a date's digits do not also
 * produce a bare number), and duplicates of `kind + value` are collapsed.
 *
 * @param {string} text
 * @param {object} [options]
 * @param {number} [options.max] how many clues to return (default 12)
 * @returns {Clue[]}
 */
export function extractClues(text, { max = 12 } = {}) {
  const line = String(text === undefined || text === null ? '' : text)
  if (line.trim() === '' || max <= 0) return []
  const row = line.match(NUMBER_ROW_RE)
  if (row !== null) return extractNumberRow(line, row, max)
  const dates = calendarDateSpans(line)
  /** @type {Clue[]} */
  const found = dates.filter(({ valid }) => valid)
    .map(({ value, span }) => ({ kind: 'date', value, span, confidence: CONFIDENCE.date }))
  if (found.length >= max) return dedupe(found).slice(0, max)
  const taken = dates.map(({ span }) => span) // invalid dates also reserve their digits
  for (const { kind, re } of PATTERNS) {
    re.lastIndex = 0
    for (const match of line.matchAll(re)) {
      const value = String(match[0] || '').trim()
      if (value === '' || isTooGeneric(kind, value)) continue
      const start = match.index === undefined ? -1 : match.index
      if (start < 0) continue
      const end = start + match[0].length
      // A lower-priority pattern must not re-report characters a higher one took.
      if (taken.some(([from, to]) => start < to && end > from)) continue
      taken.push([start, end])
      found.push({ kind, value, span: [start, end], confidence: CONFIDENCE[kind] || 0.5 })
      if (found.length >= max) return dedupe(found)
    }
  }
  return dedupe(found)
}

/**
 * Every token of a pure number row becomes a number clue.
 *
 * @param {string} line
 * @param {RegExpMatchArray} row
 * @param {number} max
 * @returns {Clue[]}
 */
function extractNumberRow(line, row, max) {
  const body = String(row[1] || '')
  const base = line.indexOf(body)
  /** @type {Clue[]} */
  const clues = []
  for (const match of body.matchAll(/\d{1,3}/g)) {
    const start = base + (match.index === undefined ? 0 : match.index)
    clues.push({
      kind: 'number',
      value: match[0],
      span: [start, start + match[0].length],
      confidence: CONFIDENCE.number,
    })
    if (clues.length >= max) break
  }
  return dedupe(clues)
}

/**
 * Collapse repeats while keeping the first occurrence's span.
 *
 * @param {Clue[]} clues
 * @returns {Clue[]}
 */
function dedupe(clues) {  const seen = new Set()
  const kept = []
  for (const clue of clues) {
    const key = clue.kind + '\u0000' + clue.value
    if (seen.has(key)) continue
    seen.add(key)
    kept.push(clue)
  }
  return kept
}
