/**
 * Debrief data layer: turn one session's logs into the review bundle's tables
 * and the filled task sheet.
 *
 * Why it exists: every review used to start with the same manual work — filter
 * the day's jsonl by a time window, re-derive which reply answered which beat,
 * count silences, and copy frames by hand. Each hand-rolled pass produced a
 * slightly different denominator, so two reviews could not be compared.
 *
 * Pure functions only: no filesystem, no clock. The caller passes text and gets
 * tables back, so every rule here is unit-testable and a review can be replayed
 * from the same logs a year later.
 *
 * @module dsh-game-companion/lib/debrief
 */

/** Built-in task directions; no archived conversation or external template required. */
export const DEBRIEF_TEMPLATE = `# 复盘任务书

{{SESSION}}

## 素材
{{FILES}}

## 基本统计
{{STATS}}

## 主要任务
- 检查唤醒时机、画面内容、故事情节与人物关系是否正确，判断回复是否自然。
- 列出遗漏和错误理解，注明对应时间或证据。写一份故事概要并标注内容类型。
- 分开写观察、推断、假设。统计比例要写清分子、分母；缺证据时不要补猜。`

/** Local clock for a record timestamp, independent of the machine's zone. */
export function clockOf(ms, offsetMinutes = 480) {
  const value = Number(ms)
  if (!Number.isFinite(value) || value <= 0) return ''
  const shifted = new Date(value + offsetMinutes * 60000)
  return shifted.toISOString().slice(11, 19)
}

/**
 * Parse a jsonl file, skipping blank and malformed lines.
 *
 * A debrief must survive a half-written last line: the log is appended while
 * the game runs, so a crash leaves one truncated record at the end.
 *
 * @param {string} text
 * @returns {object[]}
 */
export function parseJsonl(text) {
  const out = []
  for (const line of String(text || '').split(/\r?\n/)) {
    const trimmed = line.trim()
    if (trimmed === '' || trimmed[0] !== '{') continue
    try {
      const value = JSON.parse(trimmed)
      if (value !== null && typeof value === 'object') out.push(value)
    } catch {
      /* one bad line must not lose the rest */
    }
  }
  return out
}

/** Keep records whose `t` falls inside [from, to). Missing bounds are open. */
export function filterWindow(records, { from = 0, to = 0 } = {}) {
  const list = Array.isArray(records) ? records : []
  return list.filter((item) => {
    const t = Number(item && item.t)
    if (!Number.isFinite(t)) return false
    if (from > 0 && t < from) return false
    if (to > 0 && t >= to) return false
    return true
  })
}

/** Count by a field, returning a stable, descending map. */
function tally(list, pick) {
  const map = new Map()
  for (const item of list) {
    const key = pick(item)
    if (key === '' || key === null || key === undefined) continue
    map.set(key, (map.get(key) || 0) + 1)
  }
  return [...map.entries()].sort((a, b) => b[1] - a[1])
}

/**
 * One session's numbers, each with the denominator a reviewer needs.
 *
 * @param {object} input
 * @param {object[]} [input.decisions]
 * @param {object[]} [input.evidence]
 * @param {object[]} [input.speech]
 * @param {{from?: number, to?: number}} [input.window]
 * @returns {object}
 */
export function summarize({ decisions = [], evidence = [], speech = [], window = {} } = {}) {
  const wakes = decisions.filter((item) => item.kind === 'wake')
  const banters = decisions.filter((item) => item.kind === 'banter')
  const replies = decisions.filter((item) => item.kind === 'reply')
  const outcomes = decisions.filter((item) => item.kind === 'notice-outcome')
  const silences = outcomes.filter((item) => item.status === 'model-silent')
  const fish = replies.filter((item) => item.marker === 'fish')
  const puzzle = replies.filter((item) => item.marker === 'puzzle')
  const shortened = replies.filter((item) => item.shortened === true)
  const ocr = evidence.filter((item) => item.source === 'ocr')
  const asr = evidence.filter((item) => item.source === 'asr')
  const frames = new Set(evidence.map((item) => item.frame).filter((path) => typeof path === 'string' && path !== ''))
  const chars = replies.map((item) => Number(item.chars)).filter((value) => Number.isFinite(value) && value > 0)
  const delays = replies.map((item) => Number(item.delayMs)).filter((value) => Number.isFinite(value) && value >= 0)
  const average = (list) => (list.length === 0 ? 0 : Math.round((list.reduce((a, b) => a + b, 0) / list.length) * 100) / 100)

  return {
    window: { from: Number(window.from) || 0, to: Number(window.to) || 0, start: clockOf(window.from), end: clockOf(window.to) },
    decisions: decisions.length,
    kinds: tally(decisions, (item) => item.kind),
    wakes: wakes.length,
    banters: banters.length,
    replies: replies.length,
    fish: fish.length,
    puzzle: puzzle.length,
    silences: silences.length,
    shortened: shortened.length,
    // Two denominators exist on purpose: silence is "of the wakes that got a
    // model answer", not "of the replies".
    silenceOfWakes: wakes.length === 0 ? 0 : Math.round((silences.length / wakes.length) * 1000) / 1000,
    ocr: ocr.length,
    asr: asr.length,
    ocrLines: ocr.filter((item) => item.kind === 'line').length,
    ocrClues: ocr.filter((item) => item.kind === 'clue').length,
    speech: speech.length,
    frames: frames.size,
    avgChars: average(chars),
    maxChars: chars.length === 0 ? 0 : Math.max(...chars),
    avgDelayMs: Math.round(average(delays)),
    tags: tally(replies, (item) => item.tag || ''),
  }
}

/**
 * Pair each model answer with the beat that asked for it.
 *
 * The review found that counting "replies" without the beat hides the worst
 * failure: a reply that arrives after the scene moved on. So every row carries
 * the beat kind, its reason, and whether the answer was delivered late.
 *
 * @param {object[]} decisions
 * @returns {object[]}
 */
export function buildDialogue(decisions) {
  const list = Array.isArray(decisions) ? decisions : []
  const beats = new Map()
  for (const item of list) {
    if (!item.beatId) continue
    if (!['wake', 'banter', 'puzzle-notice', 'scare-reaction'].includes(item.kind)) continue
    beats.set(String(item.beatId), item)
  }
  const rows = []
  for (const item of list) {
    if (item.kind !== 'reply') continue
    const beat = beats.get(String(item.beatId || '')) || null
    rows.push({
      time: clockOf(item.t),
      t: Number(item.t) || 0,
      beatId: String(item.beatId || ''),
      trigger: beat === null ? 'unmatched' : beat.kind,
      reason: beat === null ? '' : String(beat.reason || beat.trigger || ''),
      text: String(item.text || ''),
      chars: Number(item.chars) || 0,
      marker: String(item.marker || ''),
      tag: String(item.tag || ''),
      anim: String(item.anim || ''),
      shortened: item.shortened === true,
      delayMs: Number(item.delayMs) || 0,
      status: String(item.status || ''),
    })
  }
  return rows.sort((a, b) => a.t - b.t)
}

/** Merge three logs into one chronological table for grep-by-eye review. */
export function buildTimeline({ decisions = [], evidence = [], speech = [] } = {}) {
  const rows = []
  for (const item of decisions) {
    rows.push({ t: Number(item.t) || 0, type: 'decision/' + String(item.kind || ''), ref: String(item.beatId || ''), text: String(item.text || item.reason || item.status || '') })
  }
  for (const item of evidence) {
    rows.push({ t: Number(item.t) || 0, type: 'evidence/' + String(item.source || '') + '-' + String(item.kind || ''), ref: String(item.evId || ''), text: String(item.text || '') })
  }
  for (const item of speech) {
    rows.push({ t: Number(item.t) || 0, type: 'speech', ref: String(item.evId || ''), text: String(item.text || '') })
  }
  return rows.filter((row) => row.t > 0).sort((a, b) => a.t - b.t).map((row) => ({ ...row, time: clockOf(row.t) }))
}

/** Unique frame paths inside the window, newest last, capped so a bundle stays portable. */
export function framesToCopy(evidence, { max = 300 } = {}) {
  const seen = new Set()
  const out = []
  for (const item of Array.isArray(evidence) ? evidence : []) {
    const path = item && item.frame
    if (typeof path !== 'string' || path === '' || seen.has(path)) continue
    seen.add(path)
    out.push(path)
  }
  return out.slice(-Math.max(1, Math.round(Number(max) || 300)))
}

/**
 * Fill the task sheet: three placeholders, nothing else.
 *
 * Keeping the template in a Markdown file means a reviewer can read and edit it
 * without touching code; the renderer only substitutes, so a stale template
 * cannot silently change what the model is asked.
 *
 * @param {string} template
 * @param {{session?: string, files?: string, stats?: string}} parts
 * @returns {string}
 */
export function renderPrompt(template, parts = {}) {
  return String(template || '')
    .replaceAll('{{SESSION}}', String(parts.session ?? ''))
    .replaceAll('{{FILES}}', String(parts.files ?? ''))
    .replaceAll('{{STATS}}', String(parts.stats ?? ''))
}
