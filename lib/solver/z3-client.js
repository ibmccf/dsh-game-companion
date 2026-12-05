/**
 * Client for the optional Z3 sidecar.
 *
 * The sidecar is a *capability upgrade*, never a dependency: every call resolves
 * to a plain result object, and a missing/broken service degrades to
 * `{status:'unavailable'}` so the caller can fall back to the Node solvers. The
 * Node side never waits more than a couple of seconds here, because the player is
 * looking at the screen while the model decides.
 *
 * @module dsh-game-companion/lib/solver/z3-client
 */

function unavailable(reason) {
  return { status: 'unavailable', count: 0, reason, elapsedMs: 0 }
}

/**
 * @param {object} options
 * @param {string} options.baseUrl e.g. http://127.0.0.1:8767
 * @param {typeof fetch} [options.fetchImpl] test seam
 * @param {number} [options.timeoutMs]
 * @returns {object}
 */
export function createZ3Client({ baseUrl, fetchImpl = fetch, timeoutMs = 2500 } = {}) {
  const url = (path) => String(baseUrl || '').replace(/\/+$/, '') + path

  async function post(path, payload) {
    const started = Date.now()
    const response = await fetchImpl(url(path), {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`HTTP ${response.status}${detail ? ': ' + detail.slice(0, 120) : ''}`)
    }
    const body = await response.json()
    return { ...body, elapsedMs: Number.isFinite(Number(body.elapsedMs)) ? Number(body.elapsedMs) : Date.now() - started }
  }

  return {
    /**
     * Is the sidecar up, and does it have z3?
     *
     * @returns {Promise<{ok: boolean, z3: boolean, version?: string, reason?: string}>}
     */
    async health() {
      try {
        const response = await fetchImpl(url('/health'), { signal: AbortSignal.timeout(timeoutMs) })
        if (!response.ok) return { ok: false, z3: false, reason: 'HTTP ' + response.status }
        const body = await response.json()
        return { ok: body.ok === true, z3: body.z3 === true, version: String(body.version || '') }
      } catch (error) {
        return { ok: false, z3: false, reason: error instanceof Error ? error.message : String(error) }
      }
    },
    /** @param {object} spec the same DSL the Node solvers take */
    async solve(spec) {
      try {
        return await post('/solve', spec)
      } catch (error) {
        return unavailable('Z3 侧车不可用：' + (error instanceof Error ? error.message : String(error)))
      }
    },
    /** @param {object} spec @param {string} candidate */
    async verify(spec, candidate) {
      try {
        return await post('/verify', { spec, candidate })
      } catch (error) {
        return { match: false, reason: 'Z3 侧车不可用：' + (error instanceof Error ? error.message : String(error)) }
      }
    },
    /** Internal only: candidates never leave the plugin. */
    async enumerate(spec, limit = 20) {
      try {
        return await post('/enumerate', { spec, limit })
      } catch (error) {
        return { count: 0, items: [], reason: 'Z3 侧车不可用：' + (error instanceof Error ? error.message : String(error)) }
      }
    },
  }
}
