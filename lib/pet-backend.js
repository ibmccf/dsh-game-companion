/**
 * Where a short companion line gets shown beside the player.
 *
 * Three backends ship today, and the seam is deliberately tiny so a hand-written
 * Live2D window (or a lamp, a phone, anything that speaks JSON) can slot in:
 *
 *   off       nothing is sent
 *   dsh-pet   the `dsh-pet` plugin's broadcast endpoint (a desktop pet window)
 *   webhook   one JSON POST to an arbitrary URL:
 *             { text, imageUrl?, durationMs?, source, kind }
 *
 * Backend contract — `say(payload) → Promise<{ ok: boolean, error?: string }>`
 *   payload.text        the sentence to show (already trimmed and short)
 *   payload.imageUrl    optional picture to show next to it
 *   payload.durationMs  how long it may stay on screen
 *   payload.meta        { source, kind } for receivers that want to filter
 *
 * To support a new renderer, either point `webhook` at it, or add a branch in
 * `createPetBackend` that speaks its protocol. Nothing else in the plugin needs
 * to change: callers only ever use `say()`.
 *
 * @module dsh-game-companion/lib/pet-backend
 */

/** Presets for the shipped `dsh-pet` plugin: its route segment is part of its bundle. */
export const DSH_PET_ROUTE = 'dsh-pet-7340'

/**
 * Build the backend described by the configuration.
 *
 * @param {object} options
 * @param {'off'|'dsh-pet'|'webhook'} options.kind
 * @param {string} [options.endpoint] base URL; for dsh-pet the `http://127.0.0.1:<port>` root
 * @param {string} [options.petName] which pet to address (dsh-pet)
 * @param {string} [options.surface] web | desktop | both | any (dsh-pet)
 * @param {number} [options.durationMs]
 * @param {() => Promise<Response>} [options.fetchImpl] injectable for tests
 * @returns {{ kind: string, say: (payload: object) => Promise<{ ok: boolean, error?: string }> }}
 */
export function createPetBackend(options = {}) {
  const kind = options.kind === 'dsh-pet' || options.kind === 'webhook' ? options.kind : 'off'
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : 3000
  const durationMs = Number.isFinite(options.durationMs) ? options.durationMs : 8000
  const endpoint = typeof options.endpoint === 'string' ? options.endpoint.replace(/\/+$/, '') : ''

  if (kind === 'off') {
    return { kind, async say() { return { ok: false, error: 'off' } } }
  }

  if (kind === 'webhook') {
    return {
      kind,
      async say(payload = {}) {
        if (!endpoint) return { ok: false, error: 'no endpoint' }
        const text = String(payload.text ?? '').trim()
        if (text === '') return { ok: false, error: 'empty text' }
        try {
          const response = await fetchImpl(endpoint, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              text,
              ...(payload.imageUrl ? { imageUrl: payload.imageUrl } : {}),
              durationMs: Number.isFinite(payload.durationMs) ? payload.durationMs : durationMs,
              ...(payload.speak === true ? { speak: true } : {}),
              ...(payload.meta ? { ...payload.meta } : {}),
            }),
            signal: AbortSignal.timeout(timeoutMs),
          })
          if (!response.ok) return { ok: false, error: `HTTP ${response.status}` }
          return { ok: true }
        } catch (error) {
          return { ok: false, error: error instanceof Error ? error.message : String(error) }
        }
      },
    }
  }

  // dsh-pet: POST /<route>/broadcast?pet=<name>&surface=<surface>
  const petName = typeof options.petName === 'string' && options.petName !== '' ? options.petName : 'main'
  const surface = typeof options.surface === 'string' && options.surface !== '' ? options.surface : 'any'
  const base = endpoint === '' ? '' : `${endpoint}/${DSH_PET_ROUTE}`
  return {
    kind,
    async say(payload = {}) {
      if (base === '') return { ok: false, error: 'no endpoint' }
      const text = String(payload.text ?? '').trim()
      if (text === '') return { ok: false, error: 'empty text' }
      const query = `?pet=${encodeURIComponent(petName)}&surface=${encodeURIComponent(surface)}`
      try {
        const response = await fetchImpl(`${base}/broadcast${query}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            text,
            ...(payload.imageUrl ? { url: payload.imageUrl } : {}),
            duration: Number.isFinite(payload.durationMs) ? payload.durationMs : durationMs,
            ...(payload.speak === true ? { speak: true } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        })
        const body = await response.json().catch(() => ({}))
        if (!response.ok || body.ok === false) {
          return { ok: false, error: String(body.error ?? body.message ?? body.reason ?? `HTTP ${response.status}`) }
        }
        return { ok: true }
      } catch (error) {
        return { ok: false, error: error instanceof Error ? error.message : String(error) }
      }
    },
  }
}
