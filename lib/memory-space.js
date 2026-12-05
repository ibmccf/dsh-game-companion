/** Stable, filesystem-safe memory spaces, including per-video window titles. */

import { createHash } from 'node:crypto'

const BROWSER_SUFFIX_RE = /\s*[-–—|]\s*(Microsoft Edge|Google Chrome|Mozilla Firefox|Opera|Brave|Vivaldi|Chromium|微软 Edge)\s*$/i
const SITE_SUFFIX_RE = /\s*(?:[_|]\s*)?(?:[-–—]\s*)?(哔哩哔哩(?:_bilibili)?|bilibili|YouTube(?: Music)?)\s*$/i

/** Lowercase and trim a value into one safe path segment. */
export function cleanMemorySpace(value, max = 40) {
  const cleaned = String(value === undefined || value === null ? '' : value)
    .toLowerCase()
    .replace(/\.[a-z0-9]+$/, '')
    .replace(/[^\p{L}\p{N}_-]+/gu, '_')
    .replace(/^_+|_+$/g, '')
  return cleaned.slice(0, Math.max(1, Math.round(Number(max) || 40))) || 'default'
}

/** Remove browser/site decorations while keeping the actual video title. */
export function normalizeVideoTitle(title) {
  let text = String(title === undefined || title === null ? '' : title)
    .replace(/\u00a0/g, ' ')
    .trim()
  text = text.replace(BROWSER_SUFFIX_RE, '').trim()
  text = text.replace(SITE_SUFFIX_RE, '').trim()
  return text.replace(/\s+/g, ' ')
}

/**
 * Build a stable partition from the real window title.
 * The short hash prevents two different long titles from colliding after truncation.
 */
export function memorySpaceFromVideoTitle(title) {
  const normalized = normalizeVideoTitle(title)
  if (normalized === '') return ''
  const slug = cleanMemorySpace(normalized, 32)
  if (slug === 'default') return ''
  const hash = createHash('sha256').update(normalized.toLowerCase()).digest('hex').slice(0, 8)
  return slug + '_' + hash
}
