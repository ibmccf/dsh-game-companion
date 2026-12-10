/**
 * Where a short companion line gets shown beside the player.
 *
 * Five backends ship today, and the seam is deliberately tiny so a hand-written
 * Live2D window (or a lamp, a phone, anything that speaks JSON) can slot in:
 *
 *   off         nothing is sent
 *   dsh-pet     the `dsh-pet` plugin's broadcast endpoint (a desktop pet window)
 *   webhook     one JSON POST to an arbitrary URL:
 *               { text, imageUrl?, durationMs?, source, kind }
 *   standalone  the independent desktop pet app (standalone-pet):
 *               POST /v1/messages, GET /v1/status, GET /v1/events
 *   fish-withu  the dsh-fish-withu ("鱼你一起") pet, reached in-process through
 *               the `fishWithU` service it provides (no HTTP, no token)
 *
 * Backend contract — `say(payload) → Promise<{ ok: boolean, error?: string }>`
 *   payload.text        the sentence to show (already trimmed and short)
 *   payload.imageUrl    optional picture to show next to it (standalone ignores it)
 *   payload.durationMs  how long it may stay on screen
 *   payload.speak       let the backend speak it
 *   payload.expiresAt   epoch ms after which the line is no longer useful
 *   payload.animation   optional dsh-pet animation name (standalone maps it to emotion)
 *   payload.meta        { source, kind } for receivers that want to filter
 *
 * The standalone backend additionally exposes:
 *   status()                       full connection/protocol/token probe
 *   probe()                        one-shot liveness check for an online-status cache
 *   events(after)                  one page of the app event ring
 *   waitForDelivery(result, opts)  wait for bubbleShown / speechStarted events
 *
 * @module dsh-game-companion/lib/pet-backend
 */
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'

/** Presets for the shipped `dsh-pet` plugin: its route segment is part of its bundle. */
export const DSH_PET_ROUTE = 'dsh-pet-7340'

/** The standalone app's default listen port (AppConfig.Port). */
export const STANDALONE_DEFAULT_PORT = 17890

/** Protocol identity reported by GET /v1/status. */
export const STANDALONE_PROTOCOL_NAME = 'dsh-pet-protocol'
export const STANDALONE_PROTOCOL_VERSION = 1

/** One logical output stream; the app keeps a generation per stream. */
export const STANDALONE_STREAM_ID = 'dsh-game-companion'

const STANDALONE_FALLBACK_TIMEOUT_MS = 1500
const STANDALONE_MAX_TOKEN_LENGTH = 256

/**
 * How long each class of line stays useful, shared by every caller:
 *   reply  ordinary companion line (also scare reactions / facts)
 *   puzzle puzzle hint
 *   wake   proactive wake reply
 * startBy tells the app not to start it after that delay; expiresAt drops it.
 */
export const STANDALONE_LIFETIMES = Object.freeze({
  reply: { startByMs: 8000, expiresAtMs: 20000 },
  puzzle: { startByMs: 15000, expiresAtMs: 45000 },
  wake: { startByMs: 12000, expiresAtMs: 30000 },
  test: { startByMs: 0, expiresAtMs: 15000 },
})

/**
 * @param {'reply'|'puzzle'|'wake'|'test'} kind
 * @returns {{ startByMs: number, expiresAtMs: number }}
 */
export function standaloneLifetime(kind) {
  return STANDALONE_LIFETIMES[kind] || STANDALONE_LIFETIMES.reply
}

/** dsh-pet animation names → standalone app emotions. */
const ANIMATION_EMOTIONS = Object.freeze({
  被吓一跳: 'surprised',
  哈欠连天: 'calm',
  吃白饭: 'happy',
  悠闲哼歌: 'happy',
  女仆屈膝礼仪: 'puzzled',
  原地踱步张望: 'curious',
})

/**
 * App config path: `%LOCALAPPDATA%\dsh-standalone-pet\config.json` for the
 * default profile. An explicit path or DSH_STANDALONE_PET_CONFIG wins, which is
 * also how tests point at a temporary file.
 * @param {{ configPath?: string, localAppData?: string }} [options]
 * @returns {string}
 */
export function standaloneConfigPath(options = {}) {
  const explicit = options.configPath ?? process.env.DSH_STANDALONE_PET_CONFIG
  if (typeof explicit === 'string' && explicit.trim() !== '') return explicit.trim()
  const local = options.localAppData ?? process.env.LOCALAPPDATA
  if (typeof local === 'string' && local.trim() !== '') {
    return join(local.trim(), 'dsh-standalone-pet', 'config.json')
  }
  return ''
}

/**
 * Read the standalone app's config purely for the pairing token/port. Failures
 * are data, never exceptions: the settings page must be able to say "token
 * missing" instead of breaking.
 *
 * @param {{
 *   configPath?: string,
 *   localAppData?: string,
 *   readFileImpl?: (path: string, encoding: string) => Promise<string>,
 * }} [options]
 * @returns {Promise<{
 *   found: boolean, path: string, port: number|null, token: string,
 *   requireToken: boolean, error: string,
 * }>}
 */
export async function readStandaloneAppConfig(options = {}) {
  let path = standaloneConfigPath(options)
  const read = typeof options.readFileImpl === 'function' ? options.readFileImpl : readFile
  let roamingText
  const explicit = options.configPath ?? process.env.DSH_STANDALONE_PET_CONFIG
  const roaming = options.roamingAppData ?? (options.localAppData === undefined ? process.env.APPDATA : '')
  if (!explicit?.trim() && roaming?.trim()) {
    const roamingPath = join(roaming.trim(), 'dsh-standalone-pet', 'config.json')
    try {
      roamingText = await read(roamingPath, 'utf8')
      path = roamingPath
    } catch { /* No migrated profile. Try the original location. */ }
  }
  if (path === '') {
    return { found: false, path, port: null, token: '', requireToken: true, error: 'no-localappdata' }
  }
  try {
    const text = roamingText ?? await read(path, 'utf8')
    const parsed = JSON.parse(text)
    const port = Number(parsed && parsed.port)
    return {
      found: true,
      path,
      port: Number.isFinite(port) && port >= 1024 && port <= 65535 ? Math.round(port) : null,
      token: typeof parsed?.token === 'string' ? parsed.token.trim() : '',
      requireToken: parsed?.requireToken !== false,
      error: '',
    }
  } catch (error) {
    return {
      found: false,
      path,
      port: null,
      token: '',
      requireToken: true,
      error: error instanceof Error ? error.message : String(error),
    }
  }
}

/**
 * Resolve port/token: plugin config wins, the app's own config fills blanks,
 * and the app default port is the last resort. The token is never logged by
 * this module; tokenSource says where it came from.
 *
 * @param {{
 *   port?: number,
 *   token?: string,
 *   configPath?: string,
 *   localAppData?: string,
 *   readFileImpl?: (path: string, encoding: string) => Promise<string>,
 * }} [options]
 * @returns {Promise<{
 *   port: number, portSource: 'config'|'app-config'|'default',
 *   token: string, tokenSource: 'config'|'app-config'|'missing',
 *   requireToken: boolean, configPath: string, configFound: boolean, configError: string,
 * }>}
 */
export async function resolveStandaloneSettings(options = {}) {
  const explicitPort = Number(options.port)
  const portValid = Number.isFinite(explicitPort) && explicitPort >= 1024 && explicitPort <= 65535
  const configToken = typeof options.token === 'string' ? options.token.trim().slice(0, STANDALONE_MAX_TOKEN_LENGTH) : ''
  const configPath = standaloneConfigPath(options)
  let appConfig = { found: false, path: configPath, port: null, token: '', requireToken: true, error: '' }
  if (configToken === '' || !portValid) {
    appConfig = await readStandaloneAppConfig(options)
  }
  const port = portValid
    ? Math.round(explicitPort)
    : (Number.isFinite(appConfig.port) ? Math.round(appConfig.port) : STANDALONE_DEFAULT_PORT)
  const token = configToken !== '' ? configToken : appConfig.token
  return {
    port,
    portSource: portValid ? 'config' : (Number.isFinite(appConfig.port) ? 'app-config' : 'default'),
    token,
    tokenSource: configToken !== '' ? 'config' : (token !== '' ? 'app-config' : 'missing'),
    requireToken: appConfig.found ? appConfig.requireToken !== false : true,
    configPath: appConfig.path,
    configFound: appConfig.found,
    configError: appConfig.error,
  }
}

/**
 * Share one settings resolution across every backend built from the same
 * configuration. The plugin renews its stream lease once a second and sends a
 * bubble per line, and each `createPetBackend()` used to resolve the standalone
 * app settings again — which reads the app's config.json whenever the token is
 * not configured. A short TTL turns that into one read per window instead.
 *
 * `getOptions()` is read at resolution time (not before), so a changed config
 * is picked up after `invalidate()` or the next TTL expiry. Resolutions in
 * flight are merged, and a failure is never cached: the next call retries.
 *
 * @param {{
 *   getOptions?: () => object,
 *   ttlMs?: number,
 *   now?: () => number,
 *   resolve?: (options: object) => Promise<object>,
 * }} [config]
 * @returns {{
 *   get: (options?: { force?: boolean }) => Promise<object>,
 *   invalidate: () => void,
 *   peek: () => { cached: object|null, at: number, ageMs: number },
 * }}
 */
export function createStandaloneSettingsCache({
  getOptions = () => ({}),
  ttlMs = 5000,
  now = () => Date.now(),
  resolve = resolveStandaloneSettings,
} = {}) {
  const ttl = Number.isFinite(ttlMs) ? Math.max(0, ttlMs) : 5000
  const readNow = () => {
    const stamp = Number(now())
    return Number.isFinite(stamp) ? stamp : Date.now()
  }
  let cached = null
  /** When the cached settings were resolved, epoch ms. */
  let cachedAt = 0
  /** The one resolution currently running; concurrent callers join it. */
  let inFlight = null

  const get = (getOptionsArg = {}) => {
    const force = getOptionsArg !== null && typeof getOptionsArg === 'object' && getOptionsArg.force === true
    if (!force && cached !== null && readNow() - cachedAt < ttl) return Promise.resolve(cached)
    if (inFlight !== null) return inFlight
    // Read the configuration source now, not when the cache was created.
    const options = getOptions()
    inFlight = Promise.resolve()
      .then(() => resolve(options))
      .then((settings) => {
        cached = settings
        cachedAt = readNow()
        inFlight = null
        return settings
      }, (error) => {
        // Never cache a bad value and never leave a rejected promise behind:
        // the next get() resolves again.
        inFlight = null
        throw error
      })
    return inFlight
  }

  /** Drop the cached settings; the next get() resolves again. */
  const invalidate = () => {
    cached = null
    cachedAt = 0
  }

  /** Inspect the cached settings without resolving anything. */
  const peek = () => (cached === null
    ? { cached: null, at: 0, ageMs: 0 }
    : { cached, at: cachedAt, ageMs: Math.max(0, readNow() - cachedAt) })

  return { get, invalidate, peek }
}

function standaloneMessageId() {
  const stamp = Date.now().toString(36)
  const random = Math.random().toString(36).slice(2, 10)
  return 'p-' + stamp + '-' + random
}

function standaloneKind(metaKind) {
  switch (String(metaKind || '').toLowerCase()) {
    case 'puzzle':
    case 'hint': return 'hint'
    case 'test': return 'test'
    case 'system': return 'system'
    case 'alert': return 'alert'
    case 'narrative': return 'narrative'
    case 'reply':
    case 'comment': return 'comment'
    default: return 'comment'
  }
}

function standaloneEmotion(payload) {
  const explicit = String(payload.emotion || '').toLowerCase()
  const allowed = ['neutral', 'happy', 'curious', 'surprised', 'sad', 'excited', 'puzzled', 'calm']
  if (allowed.includes(explicit)) return explicit
  const animation = String(payload.animation || '')
  return ANIMATION_EMOTIONS[animation] || 'neutral'
}

function standaloneErrorCode(error) {
  if (!error) return 'unknown'
  if (error.name === 'TimeoutError' || error.name === 'AbortError') return 'timeout'
  const cause = error.cause || {}
  return String(cause.code || error.code || 'network')
}

function wrapStandaloneFetchError(error) {
  const wrapped = new Error(error instanceof Error ? error.message : String(error))
  wrapped.name = error instanceof Error ? error.name : 'Error'
  wrapped.code = standaloneErrorCode(error)
  return wrapped
}

function standaloneFailure(status, body, settings) {
  const code = String(body?.error || '')
  let error = code || ('HTTP ' + status)
  if (status === 401) error = 'unauthorized'
  else if (status === 409) error = 'conflict:' + (code || 'generation')
  else if (status === 410) error = 'expired'
  else if (status === 413) error = 'too-long'
  return {
    ok: false,
    error,
    code: code || ('http-' + status),
    httpStatus: status,
    // The app accepted and answered, it just refused (e.g. accepted:false over
    // HTTP 200). That is a refusal, not a transport failure.
    softFail: status >= 200 && status < 300,
    ...(body?.currentGeneration !== undefined ? { currentGeneration: body.currentGeneration } : {}),
    ...(body?.detail ? { detail: String(body.detail).slice(0, 200) } : {}),
    ...(settings ? { port: settings.port } : {}),
  }
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * Build the backend described by the configuration.
 *
 * @param {object} options
 * @param {'off'|'dsh-pet'|'webhook'|'standalone'|'fish-withu'} options.kind
 * @param {string} [options.endpoint] base URL; for dsh-pet the `http://127.0.0.1:<port>` root
 * @param {string} [options.petName] which pet to address (dsh-pet)
 * @param {string} [options.surface] web | desktop | both | any (dsh-pet)
 * @param {number} [options.durationMs]
 * @param {number} [options.port] standalone app port (default 17890)
 * @param {string} [options.token] standalone pairing token; empty reads the app config
 * @param {string} [options.configPath] standalone config.json override (tests)
 * @param {number} [options.generation] standalone stream generation (default 1)
 * @param {string} [options.streamId] standalone stream id
 * @param {number} [options.timeoutMs] HTTP timeout (standalone defaults to 1500ms)
 * @param {() => ({ say?: (text: string, options?: object) => Promise<object> }|null)} [options.fishWithU]
 *   resolves the dsh-fish-withu `fishWithU` service (null when that plugin is
 *   not loaded); read on every send so a plugin reload is picked up
 * @param {() => Promise<Response>} [options.fetchImpl] injectable for tests
 * @param {(path: string, encoding: string) => Promise<string>} [options.readFileImpl]
 * @param {{ get: (options?: object) => Promise<object>, invalidate?: () => void, peek?: () => object }} [options.settingsCache]
 *   shared cache from createStandaloneSettingsCache(); when set, this backend
 *   resolves settings through it instead of keeping a private memo
 * @returns {{ kind: string, say: (payload: object) => Promise<{ ok: boolean, error?: string }> } & {
 *   status?: () => Promise<object>,
 *   probe?: () => Promise<{ state: string, ok: boolean, detail: string }>,
 *   events?: (after?: number) => Promise<object>,
 *   waitForDelivery?: (result: object, options?: object) => Promise<object>,
 * }}
 */
export function createPetBackend(options = {}) {
  const kind = options.kind === 'dsh-pet' || options.kind === 'webhook' || options.kind === 'standalone' || options.kind === 'fish-withu'
    ? options.kind
    : 'off'
  const fetchImpl = typeof options.fetchImpl === 'function' ? options.fetchImpl : fetch
  const defaultTimeout = kind === 'standalone' ? STANDALONE_FALLBACK_TIMEOUT_MS : 3000
  const timeoutMs = Number.isFinite(options.timeoutMs) ? options.timeoutMs : defaultTimeout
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
          const parsed = await response.json().catch(() => ({}))
          // A receiver may answer with a literal `null` or an array; treat that
          // as no body instead of throwing on `body.error`.
          const body = parsed !== null && typeof parsed === 'object' ? parsed : {}
          if (!response.ok) {
            return {
              ok: false,
              error: String(body.error || body.message || `HTTP ${response.status}`),
              code: `http-${response.status}`,
              httpStatus: response.status,
            }
          }
          if (body.ok === false) {
            return {
              ok: false,
              error: String(body.error ?? body.message ?? body.reason ?? 'soft-fail'),
              code: 'soft-fail',
              httpStatus: response.status,
              softFail: true,
            }
          }
          return { ok: true, httpStatus: response.status }
        } catch (error) {
          return {
            ok: false,
            error: error instanceof Error ? error.message : String(error),
            code: error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
              ? 'timeout'
              : 'network',
          }
        }
      },
    }
  }

  if (kind === 'fish-withu') {
    // The pet runs inside this same Host process, so there is no HTTP hop and no
    // pairing token: dsh-fish-withu registers the `fishWithU` service and the
    // companion calls it directly. The service is resolved per send, so starting
    // or reloading the pet plugin needs no reconfiguration here.
    const resolvePet = typeof options.fishWithU === 'function' ? options.fishWithU : () => null
    return {
      kind,
      async say(payload = {}) {
        const text = String(payload.text ?? '').trim()
        if (text === '') return { ok: false, error: 'empty text' }
        let pet = null
        try { pet = resolvePet() } catch { pet = null }
        if (pet === null || typeof pet !== 'object' || typeof pet.say !== 'function') {
          // Installed but not loaded is the ordinary "wrong plugin set" case; it
          // is a refusal (soft failure) rather than a network fault, so the log
          // says why the bubble never appeared instead of blaming the transport.
          return { ok: false, error: 'fish-withu 未加载', code: 'not-loaded', softFail: true }
        }
        try {
          const shown = await pet.say(text, {
            interrupt: payload.interrupt === true,
            // Her per-line voice tone. Only the seven documented words reach
            // this field — the script layer has already filtered it.
            ...(payload.emotion ? { emotion: String(payload.emotion) } : {}),
          })
          if (shown !== null && typeof shown === 'object' && shown.shown === false) {
            return { ok: false, error: 'bubble-not-shown', code: 'not-shown', softFail: true }
          }
          return { ok: true, chunks: Number(shown && shown.chunks) || 0 }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error)
          return {
            ok: false,
            error: message,
            code: /未连接|not connected|页面未连接/i.test(message) ? 'not-connected' : 'fish-withu-error',
            softFail: true,
          }
        }
      },
    }
  }

  if (kind === 'standalone') {
    const explicitPort = Number(options.port)
    const configPath = typeof options.configPath === 'string' && options.configPath.trim() !== ''
      ? options.configPath.trim()
      : ''
    const readFileImpl = typeof options.readFileImpl === 'function' ? options.readFileImpl : readFile
    const configuredStreamId = typeof options.streamId === 'string' && options.streamId.trim() !== ''
      ? options.streamId.trim()
      : STANDALONE_STREAM_ID
    // Optional shared settings cache: without it each backend instance keeps
    // its own memo and the app config is resolved once per instance.
    const settingsCache = options.settingsCache && typeof options.settingsCache.get === 'function'
      ? options.settingsCache
      : null
    let settingsPromise = null
    const settings = () => {
      if (settingsCache !== null) return settingsCache.get()
      if (settingsPromise === null) {
        settingsPromise = resolveStandaloneSettings({
          port: Number.isFinite(explicitPort) ? explicitPort : undefined,
          token: typeof options.token === 'string' ? options.token : '',
          ...(configPath === '' ? {} : { configPath }),
          readFileImpl,
        })
      }
      return settingsPromise
    }

    const request = async (method, pathname, { body, auth = true, timeout = timeoutMs } = {}) => {
      const resolved = await settings()
      const headers = {}
      if (body !== undefined) headers['content-type'] = 'application/json'
      if (auth && resolved.token !== '') headers.authorization = 'Bearer ' + resolved.token
      try {
        const response = await fetchImpl('http://127.0.0.1:' + resolved.port + pathname, {
          method,
          headers,
          ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          signal: AbortSignal.timeout(timeout),
        })
        const parsed = await response.json().catch(() => ({}))
        return { response, body: parsed, settings: resolved }
      } catch (error) {
        throw wrapStandaloneFetchError(error)
      }
    }

    const events = async (after = 0) => {
      const cursor = Number(after) > 0 ? Math.floor(Number(after)) : 0
      try {
        const page = await request('GET', '/v1/events?after=' + cursor + '&limit=100')
        if (page.response.status === 401) return { ok: false, error: 'unauthorized', code: 'unauthorized', httpStatus: 401 }
        if (!page.response.ok) return standaloneFailure(page.response.status, page.body, page.settings)
        return {
          ok: true,
          events: Array.isArray(page.body.events) ? page.body.events : [],
          next: Number(page.body.next) >= 0 ? Number(page.body.next) : cursor,
          last: Number(page.body.last) || 0,
          cursorReset: page.body.cursorReset === true,
        }
      } catch (error) {
        return { ok: false, error: error.code === 'timeout' ? 'timeout' : error.message, code: error.code || 'network' }
      }
    }

    /**
     * POST /v1/streams/:id/state — lease renewal or explicit cancel. seq must
     * be strictly increasing per stream or the app answers 409 stale-seq, and a
     * cancelled generation cannot be reused for messages.
     */
    const updateStream = async (streamOptions = {}) => {
      const generation = Math.max(0, Math.floor(Number(streamOptions.generation) || 0))
      const seq = Math.max(0, Math.floor(Number(streamOptions.seq) || 0))
      const leaseMs = Math.min(60000, Math.max(0, Math.floor(Number(streamOptions.leaseMs) || 0)))
      const body = { generation, seq, leaseMs }
      if (streamOptions.cancelled === true) body.cancelled = true
      const reason = String(streamOptions.reason || '').slice(0, 64)
      if (reason !== '') body.reason = reason
      try {
        const result = await request('POST', '/v1/streams/' + encodeURIComponent(configuredStreamId) + '/state', { body })
        const data = result.body && typeof result.body === 'object' ? result.body : {}
        if (!result.response.ok) {
          return {
            ok: false,
            error: String(data.error || ('HTTP ' + result.response.status)),
            code: String(data.error || ('http-' + result.response.status)),
            httpStatus: result.response.status,
            generation: Number(data.generation) || 0,
            seq: Number(data.seq) || 0,
            cancelledUpTo: Number.isFinite(Number(data.cancelledUpTo)) ? Number(data.cancelledUpTo) : -1,
            pending: Number(data.pending) || 0,
            ...(data.detail ? { detail: String(data.detail).slice(0, 200) } : {}),
          }
        }
        return {
          ok: true,
          generation: Number.isFinite(Number(data.generation)) ? Number(data.generation) : generation,
          seq: Number.isFinite(Number(data.seq)) ? Number(data.seq) : seq,
          cancelledUpTo: Number.isFinite(Number(data.cancelledUpTo)) ? Number(data.cancelledUpTo) : -1,
          droppedMessages: Number(data.droppedMessages) || 0,
          pending: Number(data.pending) || 0,
        }
      } catch (error) {
        return { ok: false, error: error.code === 'timeout' ? 'timeout' : error.message, code: error.code || 'network' }
      }
    }

    const status = async () => {
      const baseInfo = async () => {
        const resolved = await settings()
        return {
          port: resolved.port,
          tokenSource: resolved.tokenSource,
          tokenPresent: resolved.token !== '',
          tokenRequired: resolved.requireToken,
          configPath: resolved.configPath,
          configFound: resolved.configFound,
          ...(resolved.configError ? { configError: resolved.configError } : {}),
        }
      }
      try {
        const probe = await request('GET', '/v1/status', { auth: false, timeout: Math.min(timeoutMs, 1500) })
        const info = await baseInfo()
        if (probe.response.status === 401) return { state: 'token-error', ok: false, ...info }
        if (!probe.response.ok) {
          return { state: 'error', ok: false, ...info, detail: 'status HTTP ' + probe.response.status }
        }
        const protocol = probe.body && typeof probe.body.protocol === 'object' ? probe.body.protocol : null
        const version = protocol ? Number(protocol.version) : NaN
        const minVersion = protocol && Number.isFinite(Number(protocol.minVersion)) ? Number(protocol.minVersion) : 1
        const compatible = protocol !== null
          && protocol.name === STANDALONE_PROTOCOL_NAME
          && Number.isFinite(version)
          && version >= STANDALONE_PROTOCOL_VERSION
          && minVersion <= STANDALONE_PROTOCOL_VERSION
        if (!compatible) {
          return {
            state: 'protocol-mismatch',
            ok: false,
            ...info,
            protocol,
            detail: protocol
              ? 'protocol ' + String(protocol.name) + ' v' + String(protocol.version)
              : 'status has no protocol block',
          }
        }
        const authProbe = await request('GET', '/v1/events?after=0&limit=1', { timeout: Math.min(timeoutMs, 1500) })
        if (authProbe.response.status === 401) return { state: 'token-error', ok: false, ...info, protocol }
        if (!authProbe.response.ok) {
          return { state: 'error', ok: false, ...info, protocol, detail: 'events HTTP ' + authProbe.response.status }
        }
        // The status body is nested: judge readiness from instance.readyAt and
        // server.running, and keep state/playback for the settings page instead
        // of trying to flatten them.
        const instance = probe.body.instance && typeof probe.body.instance === 'object' ? probe.body.instance : null
        const serverInfo = probe.body.server && typeof probe.body.server === 'object' ? probe.body.server : null
        const appState = probe.body.state && typeof probe.body.state === 'object' ? probe.body.state : null
        const playback = probe.body.playback && typeof probe.body.playback === 'object' ? probe.body.playback : null
        const capabilityInfo = probe.body.capabilities && typeof probe.body.capabilities === 'object' ? probe.body.capabilities : null
        const ready = instance !== null && Number(instance.readyAt) > 0
        const serverRunning = serverInfo === null || serverInfo.running !== false
        const baseStatus = {
          ...info,
          protocol,
          app: probe.body.app || null,
          instance,
          server: serverInfo === null
            ? null
            : {
              address: String(serverInfo.address || ''),
              port: Number(serverInfo.port) || 0,
              running: serverInfo.running !== false,
              authRequired: serverInfo.authRequired !== false,
            },
          appState,
          playback,
          capabilities: capabilityInfo,
        }
        if (!serverRunning) {
          return { state: 'not-running', ok: false, ...baseStatus, detail: 'server.running=false' }
        }
        if (!ready) {
          return { state: 'starting', ok: false, ...baseStatus, detail: 'app not ready' }
        }
        return { state: 'connected', ok: true, ...baseStatus }
      } catch (error) {
        let info = { port: Number.isFinite(explicitPort) ? explicitPort : STANDALONE_DEFAULT_PORT }
        try { info = await baseInfo() } catch { /* settings never throw, but stay safe */ }
        if (error.code === 'timeout') return { state: 'error', ok: false, ...info, detail: 'timeout' }
        if (['ECONNREFUSED', 'ENOTFOUND', 'EADDRNOTAVAIL', 'ECONNRESET'].includes(error.code)) {
          return { state: 'not-running', ok: false, ...info, detail: error.code }
        }
        return { state: 'error', ok: false, ...info, detail: error.message }
      }
    }

    /**
     * Light one-shot liveness check for an online-status cache: exactly one
     * unauthenticated GET /v1/status with a 1s cap. Unlike status() it never
     * resolves the settings (so no app config read) and never probes
     * /v1/events auth. Never throws: every outcome is a result.
     *
     * The port comes from the configured port, or from a warm injected
     * settingsCache, and falls back to the app default without reading the
     * config file.
     *
     * @returns {Promise<{ state: string, ok: boolean, detail: string }>}
     */
    const probe = async () => {
      let port = Number.isFinite(explicitPort) ? Math.round(explicitPort) : STANDALONE_DEFAULT_PORT
      if (!Number.isFinite(explicitPort) && settingsCache !== null && typeof settingsCache.peek === 'function') {
        try {
          const warm = settingsCache.peek()
          const warmPort = Number(warm && warm.cached ? warm.cached.port : NaN)
          if (Number.isFinite(warmPort)) port = Math.round(warmPort)
        } catch { /* a broken cache must not take the probe down */ }
      }
      try {
        const response = await fetchImpl('http://127.0.0.1:' + port + '/v1/status', {
          method: 'GET',
          headers: {},
          signal: AbortSignal.timeout(Math.min(timeoutMs, 1000)),
        })
        const parsed = await response.json().catch(() => ({}))
        const body = parsed !== null && typeof parsed === 'object' ? parsed : {}
        if (response.status === 401) return { state: 'token-error', ok: false, detail: 'unauthorized' }
        if (!response.ok) return { state: 'error', ok: false, detail: 'status HTTP ' + response.status }
        // Same protocol judgement as status(): identity, minimum and current
        // version against the one protocol this plugin speaks.
        const protocol = body.protocol && typeof body.protocol === 'object' ? body.protocol : null
        const version = protocol ? Number(protocol.version) : NaN
        const minVersion = protocol && Number.isFinite(Number(protocol.minVersion)) ? Number(protocol.minVersion) : 1
        const compatible = protocol !== null
          && protocol.name === STANDALONE_PROTOCOL_NAME
          && Number.isFinite(version)
          && version >= STANDALONE_PROTOCOL_VERSION
          && minVersion <= STANDALONE_PROTOCOL_VERSION
        if (!compatible) {
          return {
            state: 'protocol-mismatch',
            ok: false,
            detail: protocol
              ? 'protocol ' + String(protocol.name) + ' v' + String(protocol.version)
              : 'status has no protocol block',
          }
        }
        // Readiness lives in the nested blocks, exactly as status() reads it.
        const instance = body.instance && typeof body.instance === 'object' ? body.instance : null
        const serverInfo = body.server && typeof body.server === 'object' ? body.server : null
        if (serverInfo !== null && serverInfo.running === false) {
          return { state: 'not-running', ok: false, detail: 'server.running=false' }
        }
        if (instance === null || !(Number(instance.readyAt) > 0)) {
          return { state: 'starting', ok: false, detail: 'app not ready' }
        }
        return { state: 'connected', ok: true, detail: '' }
      } catch (error) {
        const wrapped = wrapStandaloneFetchError(error)
        if (wrapped.code === 'timeout') return { state: 'not-running', ok: false, detail: 'timeout' }
        if (['ECONNREFUSED', 'ENOTFOUND', 'EADDRNOTAVAIL', 'ECONNRESET'].includes(wrapped.code)) {
          return { state: 'not-running', ok: false, detail: wrapped.code }
        }
        return { state: 'error', ok: false, detail: wrapped.message }
      }
    }

    const say = async (payload = {}) => {
      const text = String(payload.text ?? '').trim()
      if (text === '') return { ok: false, error: 'empty text' }
      let resolved
      try { resolved = await settings() } catch (error) { return { ok: false, error: error.message, code: 'settings' } }
      if (resolved.token === '' && resolved.requireToken) {
        return {
          ok: false,
          error: 'token-missing',
          code: 'token-missing',
          detail: '独立桌宠需要配对令牌：在配置页填写 standaloneToken，或启动独立桌宠以读取 ' + (resolved.configPath || '%LOCALAPPDATA%\\dsh-standalone-pet\\config.json'),
        }
      }
      const messageId = standaloneMessageId()
      const streamId = configuredStreamId
      const generation = Number.isInteger(options.generation) && options.generation >= 0 ? options.generation : 1
      const body = {
        messageId,
        streamId,
        generation,
        text,
        kind: standaloneKind(payload.meta && payload.meta.kind),
        priority: Number.isFinite(payload.priority) ? Math.min(100, Math.max(0, Math.round(payload.priority))) : 50,
        speak: payload.speak === true,
        emotion: standaloneEmotion(payload),
      }
      // B1: expression/motion are recorded by the app even when the current pack
      // cannot draw them, so a pack upgrade needs no protocol change.
      const expression = String(payload.expression || '').toLowerCase()
      if (expression !== '') body.expression = expression
      const motion = String(payload.motion || '').toLowerCase()
      if (motion !== '') body.motion = motion
      if (Number.isFinite(Number(payload.startBy)) && Number(payload.startBy) > Date.now()) {
        body.startBy = Math.round(Number(payload.startBy))
      }
      if (Number.isFinite(Number(payload.expiresAt)) && Number(payload.expiresAt) > Date.now()) {
        body.expiresAt = Math.round(Number(payload.expiresAt))
      }
      try {
        const accepted = await request('POST', '/v1/messages', { body })
        if (!accepted.response.ok || accepted.body?.accepted === false) {
          return standaloneFailure(accepted.response.status, accepted.body, accepted.settings)
        }
        return {
          ok: true,
          messageId,
          streamId,
          generation,
          status: String(accepted.body?.status || 'queued'),
          duplicate: accepted.body?.duplicate === true,
          lastEventId: Number(accepted.body?.lastEventId) || 0,
          port: accepted.settings.port,
        }
      } catch (error) {
        return {
          ok: false,
          error: error.code === 'timeout' ? 'timeout' : error.message,
          code: error.code || 'network',
          port: resolved.port,
        }
      }
    }

    const waitForDelivery = async (result, waitOptions = {}) => {
      if (result === null || typeof result !== 'object' || result.ok !== true) {
        return { ok: false, reason: 'not-accepted' }
      }
      const totalMs = Number.isFinite(waitOptions.timeoutMs) ? Math.max(0, waitOptions.timeoutMs) : 3000
      const intervalMs = Number.isFinite(waitOptions.intervalMs) ? Math.max(10, waitOptions.intervalMs) : 200
      const needSpeech = waitOptions.needSpeech === true
      const deadline = Date.now() + totalMs
      // The app emits bubbleShown from its UI thread and only then serializes the
      // HTTP reply, so lastEventId already includes the event when the message
      // started immediately (status playing/completed). Start from the beginning
      // for those, and keep a one-shot rescue scan for the queued case.
      let cursor = Number(result.lastEventId) > 0 ? Number(result.lastEventId) : 0
      if (String(result.status || '').toLowerCase() !== 'queued') cursor = 0
      let rescued = false
      let shownAt = 0
      let speechAt = 0
      while (true) {
        const page = await events(cursor)
        if (!page.ok) {
          return {
            ok: false,
            reason: page.code === 'unauthorized' ? 'events-unauthorized' : 'events-unavailable',
            error: page.error,
            shownAt: 0,
            speechAt: 0,
          }
        }
        if (page.cursorReset) cursor = 0
        for (const event of page.events) {
          if (event === null || typeof event !== 'object') continue
          if (String(event.messageId || '') !== String(result.messageId)) continue
          if (shownAt === 0 && event.type === 'bubbleShown') shownAt = Number(event.ts) || Date.now()
          if (speechAt === 0 && event.type === 'speechStarted') speechAt = Number(event.ts) || Date.now()
        }
        cursor = Number(page.next) || cursor
        if (shownAt > 0 && (!needSpeech || speechAt > 0)) break
        if (shownAt === 0 && !rescued && cursor > 0) {
          rescued = true
          cursor = 0
          continue
        }
        const now = Date.now()
        if (now >= deadline) break
        await sleep(Math.max(10, Math.min(intervalMs, deadline - now)))
      }
      if (shownAt <= 0) return { ok: false, reason: 'timeout', shownAt: 0, speechAt: 0 }
      return {
        ok: true,
        shownAt,
        speechAt,
        ...(needSpeech && speechAt <= 0 ? { speechMissing: true } : {}),
      }
    }

    return { kind, say, status, probe, events, updateStream, waitForDelivery }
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
          // dsh-pet refuses over HTTP 200 with body.ok=false; that is a soft
          // failure (the endpoint is alive, the pet just said no), not a
          // transport error. httpStatus/softFail let delivery-outcome tell the
          // two apart, and code gives the decision log a stable token.
          const softFail = response.ok && body.ok === false
          return {
            ok: false,
            error: String(body.error ?? body.message ?? body.reason ?? `HTTP ${response.status}`),
            code: softFail ? 'soft-fail' : `http-${response.status}`,
            httpStatus: response.status,
            softFail,
          }
        }
        return { ok: true }
      } catch (error) {
        return {
          ok: false,
          error: error instanceof Error ? error.message : String(error),
          code: error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
            ? 'timeout'
            : 'network',
        }
      }
    },
  }
}
