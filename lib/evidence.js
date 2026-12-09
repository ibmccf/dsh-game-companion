/**
 * Evidence: what the plugin actually saw, with an id that can be quoted.
 *
 * A puzzle answer is only as good as the evidence behind it. The model should be
 * able to say "the code is 2413 because ev_000412 shows it at 14:02" and let the
 * player check that frame, instead of asserting a guess as if the game had said
 * it. So every observation that may become a clue gets an `evId`, a timestamp,
 * the frame path it came from, the region and the OCR score.
 *
 * The store is a bounded in-memory ring (a session can run for hours) plus one
 * append-only log line per entry, so a debrief can replay a session offline.
 * Ids are monotonic and never reused after eviction — an id that pointed at a
 * frame must either resolve or be reported as gone, never silently point at a
 * different moment.
 *
 * Pure data structure (the caller does the file work), so a test can drive it.
 *
 * @module dsh-game-companion/lib/evidence
 */

/** Ids look like `ev_000412`, zero-padded so they sort and scan. */
const ID_WIDTH = 6

/**
 * @typedef {object} EvidenceEntry
 * @property {string} evId
 * @property {number} t epoch ms
 * @property {'ocr'|'asr'|'sound'|'frame'|'player'} source
 * @property {string} frame saved frame path, empty for audio
 * @property {string} region 'band' | 'full' | 'rect:x,y,w,h'
 * @property {string} text what was read
 * @property {number} score OCR confidence 0..1 (0 when unknown)
 * @property {string} kind 'line' | 'clue' | 'sound' | 'frame'
 * @property {number} [legibilityPx] estimated glyph height when known
 */

/**
 * Create the session's evidence store.
 *
 * @param {object} [options]
 * @param {number} [options.capacity] entries kept in memory (50–5000)
 * @param {() => number} [options.now] clock, injectable for tests
 * @returns {{
 *   add: (input: Partial<EvidenceEntry>) => EvidenceEntry,
 *   get: (evId: string) => EvidenceEntry | null,
 *   list: (options?: {sinceId?: string, lastSec?: number, kind?: string, limit?: number}) => EvidenceEntry[],
 *   search: (query: string, options?: {limit?: number}) => EvidenceEntry[],
 *   size: () => {count: number, capacity: number, nextId: number},
 *   clear: () => void,
 * }}
 */
/**
 * Pick the frame an evidence row may cite.
 *
 * OCR reads a temporary band crop (ocr-band-<ms>-<rand>.png) and deletes it once
 * the ring moves on, so a citation pointing at one cites a file that is already
 * gone: the 2026-12-08 pack copied 100 of 120 referenced frames and lost exactly
 * the band ones. The durable substitute is the newest saved session frame, which
 * is the picture the player can actually check the line against.
 *
 * @param {string} candidate the frame the caller wanted to cite
 * @param {string} fallback the newest saved frame, if any
 * @returns {{frame: string, ephemeral: boolean}}
 */
export function durableFrame(candidate, fallback) {
  const wanted = String(candidate || '')
  const saved = String(fallback || '')
  const name = wanted.replace(/\\/g, '/').split('/').pop() || ''
  const ephemeral = name.startsWith('ocr-band-')
  if (!ephemeral) return { frame: wanted, ephemeral: false }
  if (saved !== '') return { frame: saved, ephemeral: true }
  return { frame: '', ephemeral: true }
}

export function createEvidenceStore({ capacity = 500, now = Date.now } = {}) {
  const limit = Number.isFinite(capacity) ? Math.max(1, Math.floor(capacity)) : 500
  /** @type {EvidenceEntry[]} */
  let items = []
  let nextId = 0

  /**
   * @param {Partial<EvidenceEntry>} input
   * @returns {EvidenceEntry}
   */
  function add(input = {}) {
    nextId += 1
    const entry = {
      evId: 'ev_' + String(nextId).padStart(ID_WIDTH, '0'),
      t: Number.isFinite(Number(input.t)) ? Number(input.t) : now(),
      source: ['ocr', 'asr', 'sound', 'frame', 'player'].includes(input.source) ? input.source : 'ocr',
      frame: String(input.frame || ''),
      region: String(input.region || ''),
      text: String(input.text || '').slice(0, 200),
      score: Number.isFinite(Number(input.score)) ? Math.max(0, Math.min(1, Number(input.score))) : 0,
      kind: ['line', 'clue', 'sound', 'frame'].includes(input.kind) ? input.kind : 'line',
    }
    for (const key of ['contextId', 'sceneId', 'processName', 'windowTitle', 'captureMode']) {
      if (typeof input[key] === 'string' && input[key]) entry[key] = input[key].slice(0, 240)
    }
    if (typeof input.insideVideo === 'boolean') entry.insideVideo = input.insideVideo
    if (Number.isFinite(Number(input.legibilityPx))) entry.legibilityPx = Number(input.legibilityPx)
    items.push(entry)
    if (items.length > limit) items.shift()
    return entry
  }

  function indexOf(evId) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      if (items[index].evId === evId) return index
    }
    return -1
  }

  /**
   * @param {string} evId
   * @returns {EvidenceEntry | null}
   */
  function get(evId) {
    const index = indexOf(String(evId || ''))
    return index < 0 ? null : items[index]
  }

  /**
   * @param {object} [options]
   * @param {string} [options.sinceId] exclusive cursor
   * @param {number} [options.lastSec] window ending now
   * @param {string} [options.kind] filter by kind
   * @param {number} [options.limit]
   * @returns {EvidenceEntry[]}
   */
  function list({ sinceId = '', lastSec = 0, kind = '', limit: wanted = 40 } = {}) {
    const cursor = String(sinceId || '')
    const tail = Number.isFinite(Number(lastSec)) && Number(lastSec) > 0
      ? now() - Number(lastSec) * 1000
      : null
    const rows = items.filter((entry) => {
      if (cursor !== '' && entry.evId <= cursor) return false
      if (tail !== null && entry.t < tail) return false
      if (kind !== '' && entry.kind !== kind) return false
      return true
    })
    return rows.slice(-Math.max(1, Math.floor(wanted)))
  }

  /**
   * Substring search, case-insensitive. Deliberately dumb: evidence is exact
   * text the model already saw, not a semantic index.
   *
   * @param {string} query
   * @param {{limit?: number}} [options]
   * @returns {EvidenceEntry[]}
   */
  function search(query, { limit: wanted = 20 } = {}) {
    const needle = String(query || '').trim().toLowerCase()
    if (needle === '') return []
    return items
      .filter((entry) => entry.text.toLowerCase().includes(needle))
      .slice(-Math.max(1, Math.floor(wanted)))
  }

  /** @returns {{count: number, capacity: number, nextId: number}} */
  function size() {
    return { count: items.length, capacity: limit, nextId }
  }

  function clear() {
    items = []
    // nextId keeps counting: the session's ids must not repeat even after a clear.
    return size()
  }

  return { add, get, list, search, size, clear }
}
