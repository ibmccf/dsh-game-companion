/**
 * HTTP client for the embedding sidecar (embed/service.py).
 *
 * Same lifecycle idea as vision/client: the sidecar is optional, may be missing
 * or slow, and must never break a wake. Every method here is fail-open — it
 * returns null instead of throwing, so the caller can just skip the work.
 *
 * Two protections matter for a live watch session:
 *   - a per-call timeout, because a wedged sidecar must not stall a reply;
 *   - a circuit breaker, because a sidecar that failed three times in a row will
 *     almost certainly fail the next call too, and retrying costs a wake slot.
 *
 * @module dsh-game-companion/lib/embed-client
 */

/** Default per-call timeout, in milliseconds. */
export const EMBED_TIMEOUT_MS = 300
/** Consecutive failures that open the breaker. */
export const EMBED_FAILURE_LIMIT = 3
/** How long the breaker stays open, in milliseconds. */
export const EMBED_COOLDOWN_MS = 60_000
/** How many text → vector pairs the LRU keeps. */
export const EMBED_CACHE_SIZE = 256

function isVector(value) {
  return Array.isArray(value) || (value && typeof value.length === 'number')
}

/**
 * Create a client bound to one sidecar endpoint.
 *
 * @param {object} [options]
 * @param {string} options.endpoint base URL, e.g. http://127.0.0.1:8769
 * @param {number} [options.timeoutMs]
 * @param {number} [options.cacheSize]
 * @param {number} [options.failureLimit]
 * @param {number} [options.cooldownMs]
 * @param {typeof fetch} [options.fetchImpl] injectable for tests
 * @param {() => number} [options.now] injectable clock
 */
export function createEmbedClient({
  endpoint = 'http://127.0.0.1:8769',
  timeoutMs = EMBED_TIMEOUT_MS,
  cacheSize = EMBED_CACHE_SIZE,
  failureLimit = EMBED_FAILURE_LIMIT,
  cooldownMs = EMBED_COOLDOWN_MS,
  fetchImpl = null,
  now = () => Date.now(),
} = {}) {
  const base = String(endpoint || '').replace(/\/+$/, '')
  const doFetch = typeof fetchImpl === 'function' ? fetchImpl : (typeof fetch === 'function' ? fetch : null)
  const limit = Math.max(1, Math.round(Number(failureLimit) || EMBED_FAILURE_LIMIT))
  const cooldown = Math.max(0, Number(cooldownMs) || EMBED_COOLDOWN_MS)
  const capacity = Math.max(1, Math.round(Number(cacheSize) || EMBED_CACHE_SIZE))
  const clock = typeof now === 'function' ? now : () => Date.now()
  const timeout = Math.max(1, Math.round(Number(timeoutMs) || EMBED_TIMEOUT_MS))

  /** text → { vector: number[], dim: number, at: number }; insertion order is LRU order. */
  const cache = new Map()
  let failures = 0
  let openUntil = 0
  let lastError = ''
  let lastMs = 0
  let model = null
  let dim = 0

  const keyOf = (text) => String(text === undefined || text === null ? '' : text).normalize('NFKC').trim()

  function cacheGet(text) {
    if (!cache.has(text)) return null
    const hit = cache.get(text)
    cache.delete(text)
    cache.set(text, hit)
    return hit
  }

  function cacheSet(text, vector, vectorDim) {
    cache.delete(text)
    cache.set(text, { vector, at: clock(), dim: vectorDim })
    while (cache.size > capacity) cache.delete(cache.keys().next().value)
    dim = vectorDim
  }

  function breakerOpen() {
    return openUntil > 0 && clock() < openUntil
  }

  function noteFailure(error) {
    failures += 1
    lastError = error instanceof Error ? error.message : String(error || 'embed failed')
    if (failures >= limit) {
      failures = 0
      openUntil = clock() + cooldown
    }
  }

  function noteSuccess() {
    failures = 0
    openUntil = 0
    lastError = ''
  }

  async function request(path, init = {}) {
    if (doFetch === null) return null
    if (breakerOpen()) return null
    const controller = typeof AbortController === 'function' ? new AbortController() : null
    const timer = controller === null ? null : setTimeout(() => controller.abort(), timeout)
    const started = clock()
    try {
      const response = await doFetch(base + path, {
        ...init,
        ...(controller === null ? {} : { signal: controller.signal }),
        headers: { 'content-type': 'application/json', ...(init.headers || {}) },
      })
      if (!response || response.ok !== true) {
        noteFailure(new Error('http ' + String(response && response.status)))
        return null
      }
      const body = await response.json()
      lastMs = Math.max(0, clock() - started)
      noteSuccess()
      return body
    } catch (error) {
      noteFailure(error)
      return null
    } finally {
      if (timer !== null) clearTimeout(timer)
    }
  }

  return {
    endpoint: base,
    /** Ask the sidecar what it loaded. null means "not reachable / no model". */
    async health() {
      const body = await request('/health', { method: 'GET' })
      if (body === null) return null
      model = typeof body.model === 'string' && body.model !== '' ? body.model : null
      dim = Number(body.dim) || 0
      return { ok: body.ok === true, model, dim }
    },
    /**
     * Embed every text not already cached. Returns null when the sidecar is
     * unusable (no model, breaker open, HTTP error) — never throws.
     */
    async embed(texts) {
      const list = Array.isArray(texts) ? texts.map(keyOf) : []
      if (list.length === 0) return { vectors: [], dim }
      // A cached vector from a previous model is not a hit: the sidecar may have
      // been restarted with a different dimension, and mixing them produces a
      // cosine of the wrong length (or of the wrong space, which is worse).
      const usable = (text) => {
        const hit = cacheGet(text)
        if (hit === null) return null
        return dim === 0 || hit.dim === dim ? hit : null
      }
      const missing = [...new Set(list.filter((text) => text !== '' && usable(text) === null))]
      if (missing.length > 0) {
        const body = await request('/embed', { method: 'POST', body: JSON.stringify({ texts: missing }) })
        if (body === null) return null
        const vectors = Array.isArray(body.vectors) ? body.vectors : []
        const vectorDim = Number(body.dim) || (vectors[0] && vectors[0].length) || 0
        if (vectorDim !== dim && dim > 0 && vectorDim > 0 && vectorDim !== dim) cache.clear()
        if (vectors.length !== missing.length) {
          noteFailure(new Error('vector count mismatch'))
          return null
        }
        for (let i = 0; i < missing.length; i += 1) {
          if (!isVector(vectors[i])) {
            noteFailure(new Error('malformed vector'))
            return null
          }
          cacheSet(missing[i], vectors[i], vectorDim)
        }
        dim = vectorDim
        model = typeof body.model === 'string' && body.model !== '' ? body.model : model
      }
      const resolved = list.map((text) => (text === '' ? null : (usable(text) || {}).vector || null))
      if (resolved.some((vector) => vector === null)) return null
      return { vectors: resolved, dim }
    },
    /** Status for a decision log or a settings page. */
    status() {
      return { endpoint: base, model, dim, cached: cache.size, failures, breakerOpen: breakerOpen(), lastError, lastMs }
    },
    /** Drop the cache and reopen the breaker (config change / new watch). */
    dispose() {
      cache.clear()
      failures = 0
      openUntil = 0
      lastError = ''
      lastMs = 0
      dim = 0
    },
  }
}
