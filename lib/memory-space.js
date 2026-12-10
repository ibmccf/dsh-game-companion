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
  const text = String(title === undefined || title === null ? '' : title)
    .replace(/\u00a0/g, ' ')
    .trim()
    .replace(/[\u200b\u2060\ufeff]/g, '')
  const stripTabs = (value) => value.replace(/\s*和另外\s*\d+\s*个页面/u, ' ').trim()
  // The tab-count decoration can sit outside the browser suffix
  // ("… - Microsoft Edge 和另外 3 个页面"), so strip it before and after.
  let normalized = stripTabs(text)
  normalized = normalized.replace(BROWSER_SUFFIX_RE, '').trim()
  normalized = stripTabs(normalized)
  normalized = normalized.replace(/\s*[-–—|]\s*(?:个人|工作|Personal|Work|Profile \d+)\s*$/i, '').trim()
  normalized = normalized.replace(SITE_SUFFIX_RE, '').trim()
  return normalized.replace(/\s+/g, ' ')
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

/**
 * Titles that belong to a video page, not to a search, profile or home page.
 * Bilibili video pages keep the adjacent token `哔哩哔哩bilibili`; profile and
 * search pages only carry a `- 哔哩哔哩` suffix, so they must not split memory.
 */
const VIDEO_PAGE_RE = /(哔哩哔哩bilibili|bilibili\.com|youtube\.com\/watch|youtu\.be\/|vimeo\.com\/\d)/i

/** True when this window title looks like a video page. */
export function looksLikeVideoWindow(title) {
  const text = String(title === undefined || title === null ? '' : title)
  return VIDEO_PAGE_RE.test(text) && normalizeVideoTitle(text) !== ''
}

/**
 * Per-video partition for a window title, or '' when the title is not a video
 * page. Empty means "keep the current video's partition" for the caller: the
 * player may open a search tab without the story memory switching under them.
 */
export function videoPartitionFromTitle(title) {
  return looksLikeVideoWindow(title) ? memorySpaceFromVideoTitle(title) : ''
}
