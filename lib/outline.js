/**
 * A zero-visual-token map of a session.
 *
 * `game_events` answers "what happened"; after half an hour of play that answer
 * is hundreds of rows long, and picking the interesting five minutes out of it
 * costs a turn and a lot of context. This module does the cheap thing first:
 * fold the timeline into equal windows, put one line per window, and mark the
 * windows worth opening. The model can then spend its picture tokens on a
 * window instead of on the whole session.
 *
 * The line shape is fixed on purpose — `HH:MM:SS~HH:MM:SS | 8-cell bar |
 * cuts=N 字=N 话=N | label` — so it can be scanned, compared and quoted later.
 *
 * Pure computation over event objects (no queue, no clock beyond `to`), so the
 * numbers are reproducible in a test.
 *
 * @module dsh-game-companion/lib/outline
 */

/** One height per cell of the strength bar: low activity to high. */
export const LEVELS = '▁▂▃▄▅▆▇█'

/** Cells in one window's strength bar. */
export const BAR_CELLS = 8

/** How many windows fit in one answer before it stops being scannable. */
export const MAX_WINDOWS = 24

function clockOf(ms) {
  const date = new Date(ms)
  return date.toTimeString().slice(0, 8)
}

/**
 * Activity score for one window.
 *
 * A scene cut is the strongest single signal, so it beats any amount of text: a
 * ten-second window can hold 200 characters of subtitles (a wall of chatter) and
 * still be less interesting than one cut. Dense dialogue is the second signal,
 * and typed text saturates low because a subtitle-heavy window is the normal
 * case, not the interesting one.
 */
export function windowScore({ cuts = 0, speech = 0, ocrChars = 0, motion = 0 } = {}) {
  return cuts * 2.5 + Math.min(speech, 5) + Math.min(ocrChars / 40, 1.5) + Math.min(motion, 5) * 0.2
}

/** Human label for one window's contents. */
export function windowLabel({ cuts = 0, speech = 0, ocrChars = 0, motion = 0 } = {}) {
  if (cuts >= 3) return '快剪/连续转场'
  if (cuts > 0) return speech > 0 ? '换场+对话' : '换景'
  if (ocrChars >= 40) return '文字密集'
  if (speech >= 3) return '对话'
  if (motion >= 3) return '画面在动'
  if (ocrChars > 0 || speech > 0 || motion > 0) return '少量动静'
  return '安静'
}

/** Weight of one event inside a bar cell. Subtitles are real but cheap. */
function weightOf(event) {
  if (event.kind === 'speech') return 1
  if (event.kind === 'motion') return event.change === 'cut' ? 2 : 0.3
  if (event.kind === 'ocr') return Math.min(String(event.text || '').length / 15, 1.5)
  return 0
}

/**
 * Fold events into `windows` equal buckets, each with an 8-cell activity bar.
 *
 * @param {object[]} events queue events ({kind, at, text, change})
 * @param {object} [options]
 * @param {number} [options.windows] 2–24 buckets
 * @param {number} [options.to] right edge of the span, ms epoch
 * @param {number} [options.lastSec] use only this many seconds before `to`
 * @param {number} [options.maxRecommended] how many windows get the 推荐 mark
 * @returns {{lines: string[], windows: object[], span: {from: number, to: number}, empty: boolean}}
 */
export function buildOutline(events, {
  windows = 12,
  to = Date.now(),
  lastSec = 0,
  maxRecommended = 3,
} = {}) {
  const list = (Array.isArray(events) ? events : [])
    .filter((event) => event && typeof event.at === 'number' && Number.isFinite(event.at))
  const count = Math.max(2, Math.min(MAX_WINDOWS, Math.round(Number(windows) || 12)))
  const right = Math.max(Number(to) || 0, 1)
  if (list.length === 0) {
    return { lines: [], windows: [], span: { from: right, to: right }, empty: true }
  }

  const newest = list.reduce((max, event) => Math.max(max, event.at), 0)
  const end = Math.max(right, newest)
  const windowMs = lastSec > 0 ? Math.max(1000, Math.round(Number(lastSec) * 1000)) : 0
  const oldest = list.reduce((min, event) => Math.min(min, event.at), end)
  const start = windowMs > 0 ? Math.max(oldest, end - windowMs) : oldest
  // A short session would otherwise produce empty buckets; keep at least a
  // second per bucket so a 30-second session still shows its shape.
  const span = Math.max(1000, end - start)
  const bucket = span / count
  const cell = bucket / BAR_CELLS

  const buckets = Array.from({ length: count }, (_, index) => ({
    index,
    from: Math.round(start + index * bucket),
    to: Math.round(start + (index + 1) * bucket),
    cuts: 0,
    motion: 0,
    speech: 0,
    ocrChars: 0,
    texts: [],
    subs: new Array(BAR_CELLS).fill(0),
  }))

  for (const event of list) {
    if (event.at < start) continue
    const index = Math.min(count - 1, Math.max(0, Math.floor((event.at - start) / bucket)))
    const target = buckets[index]
    if (event.kind === 'motion') {
      if (event.change === 'cut') target.cuts += 1
      else if (event.change !== 'overlay' && event.change !== 'flash') target.motion += 1
    } else if (event.kind === 'speech') {
      target.speech += 1
    } else if (event.kind === 'ocr') {
      const text = String(event.text || '')
      target.ocrChars += text.length
      if (text !== '' && target.texts.length < 4 && !target.texts.includes(text)) target.texts.push(text)
    }
    const offset = Math.min(BAR_CELLS - 1, Math.max(0, Math.floor((event.at - target.from) / cell)))
    target.subs[offset] += weightOf(event)
  }

  const scored = buckets.map((item) => ({ ...item, score: windowScore(item) }))
  const top = scored.reduce((max, item) => Math.max(max, item.score), 0)
  const topCell = scored.reduce((max, item) => Math.max(max, ...item.subs), 0)
  const ranked = scored
    .filter((item) => item.score > 0)
    .sort((left, right) => right.score - left.score)
    .slice(0, Math.max(0, maxRecommended))
    .map((item) => item.index)
  const recommended = new Set(ranked)

  const lines = scored.map((item) => {
    const bar = item.subs
      .map((value) => {
        const level = topCell <= 0 ? 0 : Math.min(LEVELS.length - 1, Math.round((value / topCell) * (LEVELS.length - 1)))
        return LEVELS[level]
      })
      .join('')
    // "45s 前" is what the model needs to drill in: `lastSec` is measured from
    // now, and the outline only knows clock times.
    const agoSec = Math.max(0, Math.round((right - item.to) / 1000))
    const marker = recommended.has(item.index) ? ` ← 推荐（约 ${agoSec}s 前）` : ''
    return `${clockOf(item.from)}~${clockOf(item.to)} ${bar} cuts=${item.cuts} 字=${item.ocrChars} 话=${item.speech} ${windowLabel(item)}${marker}`
  })

  return {
    lines,
    windows: scored.map((item) => ({
      index: item.index,
      from: item.from,
      to: item.to,
      cuts: item.cuts,
      motion: item.motion,
      speech: item.speech,
      ocrChars: item.ocrChars,
      score: Math.round(item.score * 100) / 100,
      label: windowLabel(item),
      recommended: recommended.has(item.index),
      agoSec: Math.max(0, Math.round((right - item.to) / 1000)),
      texts: item.texts,
    })),
    span: { from: start, to: end },
    empty: false,
  }
}
