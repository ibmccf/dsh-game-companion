/**
 * Turn a long chat answer into one or two pet-bubble lines.
 *
 * The player asked something directly and the reply is a normal assistant
 * message: markdown lists, code fences, bold markers, links. A bubble is 32
 * visible characters, so this keeps the readable prose and drops the formatting.
 * Pure on purpose: the config page and the tests use the same transformation.
 */

import { PET_LINE_CAP, shapePetLine, splitPetText } from './pet-contract.js'

const LEADING_MARKER_RE = /^\s*[🐟🧩]\s*/u

/** Remove markdown/tool noise while keeping the words the player reads. */
export function stripChatDecorations(text) {
  return String(text === undefined || text === null ? '' : text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/\*\*([^*]+)\*\*/g, '$1')
    .replace(/__([^_]+)__/g, '$1')
    .replace(/\*([^*]+)\*/g, '$1')
    .replace(/_([^_]+)_/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * @param {string} text assistant message text
 * @param {{limit?: number, maxSegments?: number}} [options]
 * @returns {{ok: boolean, segments: string[], text: string, shortened: boolean, reason?: string}}
 */
export function chatReplyToPetSegments(text, { limit = PET_LINE_CAP, maxSegments = 1 } = {}) {
  const clean = stripChatDecorations(text).replace(LEADING_MARKER_RE, '').trim()
  if (clean === '' || clean === '无' || clean === '无异常') {
    return { ok: false, segments: [], text: '', shortened: false, reason: 'silent' }
  }
  const budget = Math.max(4, Math.round(Number(limit) || PET_LINE_CAP))
  const segments = Math.max(1, Math.min(3, Math.round(Number(maxSegments) || 1)))
  const plan = splitPetText(clean, { limit: budget, maxSegments: segments })
  if (plan !== null && plan.ok === true && Array.isArray(plan.segments) && plan.segments.length > 0) {
    return { ok: true, segments: plan.segments, text: plan.segments.join(''), shortened: plan.shortened === true }
  }
  const shaped = shapePetLine(clean, { limit: budget })
  if (!shaped.ok) return { ok: false, segments: [], text: '', shortened: false, reason: shaped.reason }
  return { ok: true, segments: [shaped.text], text: shaped.text, shortened: shaped.shortened === true }
}
