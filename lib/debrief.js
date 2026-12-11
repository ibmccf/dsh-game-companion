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
- 分开写观察、推断、假设。统计比例要写清分子、分母；缺证据时不要补猜。
- 统计回复处理时间与所用模型：平均/中位/P90，并按模型分组；写清分母（有正文的回复 / 含「无」的回合），样本太少的模型写「不足以判断」。`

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

/** Mean rounded to two decimals; 0 for an empty sample. */
function average(list) {
  const rows = Array.isArray(list) ? list : []
  return rows.length === 0 ? 0 : Math.round((rows.reduce((a, b) => a + b, 0) / rows.length) * 100) / 100
}

/**
 * Quantile by linear interpolation, 0 for an empty sample.
 *
 * A latency review needs the tail: one 54 s turn behind a 12 s median is the
 * difference between "the model is slow" and "the session was backed up".
 */
function quantile(list, q) {
  const rows = (Array.isArray(list) ? list : []).map(Number).filter((value) => Number.isFinite(value)).sort((a, b) => a - b)
  if (rows.length === 0) return 0
  const pos = (rows.length - 1) * Math.min(1, Math.max(0, q))
  const base = Math.floor(pos)
  const rest = pos - base
  return rows[base] + (rows[base + 1] === undefined ? 0 : rest * (rows[base + 1] - rows[base]))
}

/**
 * One session's numbers, each with the denominator a reviewer needs.
 *
 * The latency block answers two different questions on purpose: a text reply's
 * processing time (what the player waited for words) and a turn's (what the
 * model did with the wake, including the 「无」 answers). The model is recorded
 * per turn since 0.18.1; older logs simply have none, so `modelUnknown` keeps
 * that gap visible instead of silently dropping those turns from the average.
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
  // A turn is every wake/notice that got a model answer: words, 「无」, or an
  // expiry. Counting only the replies would make a model that answers 「无」 look
  // twice as fast as it is.
  const turns = decisions.filter((item) => (item.kind === 'reply' && item.status !== 'filtered') || item.kind === 'notice-outcome')
  const turnDelays = turns.map((item) => Number(item.delayMs)).filter((value) => Number.isFinite(value) && value >= 0)
  const modelOf = (item) => String((item && item.model) || '')
  const byModel = new Map()
  for (const item of turns) {
    const model = modelOf(item)
    if (model === '') continue
    const row = byModel.get(model) || { model, turns: 0, delays: [] }
    row.turns += 1
    const delay = Number(item.delayMs)
    if (Number.isFinite(delay) && delay >= 0) row.delays.push(delay)
    byModel.set(model, row)
  }
  const modelLatency = [...byModel.values()].map((row) => ({
    model: row.model,
    turns: row.turns,
    avgMs: Math.round(average(row.delays)),
    medianMs: Math.round(quantile(row.delays, 0.5)),
  })).sort((a, b) => b.turns - a.turns)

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
    // Reply latency: only records that carried words (a filtered reply has no text).
    replySamples: delays.length,
    avgDelayMs: Math.round(average(delays)),
    medianDelayMs: Math.round(quantile(delays, 0.5)),
    p90DelayMs: Math.round(quantile(delays, 0.9)),
    // Turn latency: every model answer, including the 「无」 ones.
    turnSamples: turnDelays.length,
    avgTurnMs: Math.round(average(turnDelays)),
    medianTurnMs: Math.round(quantile(turnDelays, 0.5)),
    models: tally(turns, modelOf),
    modelLatency,
    modelUnknown: turns.filter((item) => modelOf(item) === '').length,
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
      model: String(item.model || ''),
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
 * The 「口径统计」 table, built once so the tool and the CLI cannot drift.
 *
 * Every ratio keeps its denominator on the row, and latency carries a sample
 * size: two reviews of the same session must produce the same bytes, otherwise
 * the numbers cannot be compared across rounds.
 *
 * @param {ReturnType<typeof summarize>} stats
 * @returns {string}
 */
export function renderStats(stats = {}) {
  const num = (value) => (Number.isFinite(Number(value)) ? Number(value) : 0)
  const models = Array.isArray(stats.models) ? stats.models : []
  const latency = Array.isArray(stats.modelLatency) ? stats.modelLatency : []
  const unknown = num(stats.modelUnknown)
  const modelText = models.length === 0
    ? '无（本条日志早于模型字段）'
    : models.map(([key, count]) => key + ' ' + count).join('、') + (unknown > 0 ? '（另有 ' + unknown + ' 回合未记录）' : '')
  const latencyText = latency.length === 0
    ? '无'
    : latency.map((row) => row.model + ' ' + num(row.avgMs) + ' ms（中位 ' + num(row.medianMs) + '，n=' + num(row.turns) + '）').join('、')
  const tags = Array.isArray(stats.tags) ? stats.tags : []
  return [
    '| 项 | 数值 |', '| --- | --- |',
    '| 窗口 | ' + String(stats.window?.start || '') + ' – ' + String(stats.window?.end || '') + ' |',
    '| 决策 | ' + num(stats.decisions) + ' |',
    '| 唤醒 / 吐槽 | ' + num(stats.wakes) + ' / ' + num(stats.banters) + ' |',
    '| 回复（鱼/谜） | ' + num(stats.replies) + '（' + num(stats.fish) + '/' + num(stats.puzzle) + '） |',
    '| 静默 | ' + num(stats.silences) + '（分母：' + num(stats.wakes) + ' 次唤醒） |',
    '| 截断 | ' + num(stats.shortened) + '（分母：' + num(stats.replies) + ' 条回复） |',
    '| OCR / ASR | ' + num(stats.ocr) + ' / ' + num(stats.asr) + ' |',
    '| 帧 | ' + num(stats.frames) + '（证据引用去重） |',
    '| 平均字数 / 最长 | ' + stats.avgChars + ' / ' + stats.maxChars + ' |',
    '| 平均回复时延 | ' + num(stats.avgDelayMs) + ' ms（中位 ' + num(stats.medianDelayMs) + ' / P90 ' + num(stats.p90DelayMs)
      + '，n=' + num(stats.replySamples) + ' 条有正文回复） |',
    '| 平均回合时延 | ' + num(stats.avgTurnMs) + ' ms（中位 ' + num(stats.medianTurnMs)
      + '，n=' + num(stats.turnSamples) + ' 回合：含静默与过期） |',
    '| 模型分布 | ' + modelText + ' |',
    '| 每模型时延 | ' + latencyText + ' |',
    '| 标签分布 | ' + (tags.length === 0 ? '无' : tags.map(([key, count]) => key + ' ' + count).join('、')) + ' |',
  ].join('\n')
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
