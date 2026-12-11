/**
 * One consolidation attempt: snapshot → one auxiliary model call → validate → v2 summary.
 *
 * The host owns the clock, the rate log and the file writes; this module owns the
 * part that must be identical in production and in tests: what the model is asked,
 * how long it may take, and what is allowed back. Nothing is written unless the
 * whole chain succeeds, so a timeout at second seven cannot leave half a recap.
 *
 * @module dsh-game-companion/lib/consolidate-runner
 */

import {
  CONSOLIDATE_LIMITS,
  CONSOLIDATE_SYSTEM_PROMPT,
  buildConsolidationSnapshot,
  mergeConsolidation,
  parseConsolidation,
  validateConsolidation,
} from './memory-consolidate.js'

/**
 * Run one attempt against an injected caller.
 *
 * @param {object} input
 * @param {(req: {messages: {role: string, content: string}[], maxOutputTokens: number, signal: AbortSignal}) => Promise<object>} input.call
 * @param {object} input.state per-game state (summary/events/threads/characters)
 * @param {string} input.space memory space id
 * @param {string} [input.title]
 * @param {string} [input.reason] ending | buffer | exit | manual | fallback
 * @param {string} [input.contentType]
 * @param {number} [input.at]
 * @param {string} [input.model]
 * @param {(text: string) => boolean} [input.leaks]
 * @param {object} [input.limits]
 * @returns {Promise<{ok: true, summary: object, snapshot: object, usage?: object} | {ok: false, reason: string}>}
 */
export async function runConsolidationAttempt({
  call,
  state = {},
  space = '',
  title = '',
  reason = 'buffer',
  contentType = 'main_story',
  at = Date.now(),
  model = '',
  leaks = null,
  limits = CONSOLIDATE_LIMITS,
} = {}) {
  if (typeof call !== 'function') return { ok: false, reason: 'no-call' }
  if (space === '') return { ok: false, reason: 'no-space' }
  let snapshot
  try {
    snapshot = buildConsolidationSnapshot({ reason, space, title, state, contentType, limits })
  } catch (error) {
    return { ok: false, reason: error instanceof RangeError ? 'input-over-budget' : 'snapshot-failed' }
  }
  if (snapshot.events.length === 0) return { ok: false, reason: 'nothing-new' }

  const messages = [
    { role: 'system', content: CONSOLIDATE_SYSTEM_PROMPT },
    { role: 'user', content: JSON.stringify(snapshot) },
  ]
  const controller = new AbortController()
  let timer = null
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => {
      controller.abort()
      reject(Object.assign(new Error('consolidate-timeout'), { code: 'TIMEOUT' }))
    }, limits.timeoutMs)
  })
  let answer
  try {
    answer = await Promise.race([
      call({ messages, maxOutputTokens: limits.maxOutputTokens, signal: controller.signal }),
      timeout,
    ])
  } catch (error) {
    if (error?.status === 429 || error?.code === 'RATE_LIMIT' || error?.code === 'HTTP_429') return { ok: false, reason: 'rate-limit' }
    if (error?.code === 'TIMEOUT' || error?.name === 'AbortError') return { ok: false, reason: 'timeout' }
    return { ok: false, reason: 'call-failed' }
  } finally {
    if (timer !== null) clearTimeout(timer)
  }
  if (!answer || answer.skipped) return { ok: false, reason: 'skipped:' + String(answer?.skipped || 'none') }
  if (Array.isArray(answer.toolCalls) && answer.toolCalls.length > 0) return { ok: false, reason: 'tool-calls' }
  if (answer.finishReason === 'oversized') return { ok: false, reason: 'oversized' }

  const parsed = parseConsolidation(answer.text)
  if (!parsed.ok) return { ok: false, reason: parsed.reason }
  const checked = validateConsolidation(parsed.value, { snapshot, leaks, limits })
  if (!checked.ok) return { ok: false, reason: checked.reason }

  const coveredAt = snapshot.events.reduce((max, event) => Math.max(max, Number(event.at) || 0), 0)
  const summary = mergeConsolidation(state.summary, checked.value, {
    at,
    coveredAt,
    coveredCount: snapshot.stats.uncovered,
    model,
    source: 'auto',
  })
  if (!summary || summary === state.summary) return { ok: false, reason: 'no-change' }
  return { ok: true, summary, snapshot, value: checked.value, usage: answer.usage }
}
