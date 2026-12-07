/**
 * Three-channel audio configuration, channel labels and cross-channel dedupe.
 *
 * `audio/service.py` still has one device selector: `loopback` (what the machine
 * is playing), `default` (the default microphone) or `input:<n>`. The companion
 * now talks about three logical channels — 游戏 / 桌面 / 玩家 — and every
 * consumer would otherwise have to re-guess what a stored `audioSource` means.
 * That guessing is how one spoken sentence ends up in the prompt twice.
 *
 * So the stored value is normalised exactly once, here:
 *
 *   - a legacy string becomes one `game` channel and reports
 *     `legacy-audio-source`, so the caller can migrate the configuration
 *     instead of guessing forever;
 *   - an array is trimmed to the three known channels (later entries override
 *     earlier ones), weights are clamped and the player microphone stays off
 *     unless it was explicitly switched on;
 *   - an empty, missing or unusable value becomes the two playback channels
 *     with the microphone off, and reports `defaults`.
 *
 * The same module drops duplicate lines that reached us through more than one
 * channel. Game and desktop both read WASAPI loopback, and the player
 * microphone can hear the speakers, so one sentence can arrive two or three
 * times. Exact equality is too brittle — ASR changes punctuation and
 * substitutes homophones — so duplicates are compared on 3-gram sets, the
 * heavier channel wins, and only inside a short window.
 *
 * Deliberately no Traditional → Simplified conversion here: `lib/hanzi.js`
 * exists for chrome matching, and importing that table into duplicate
 * suppression would merge lines whose only difference is how the game chose to
 * draw the text.
 *
 * @module dsh-game-companion/lib/audio-channels
 */

/** The only channel names the rest of the plugin understands, in display order. */
const CHANNELS = ['game', 'desktop', 'player']

const CHANNEL_LABEL = Object.freeze({ game: '游戏', desktop: '桌面', player: '玩家' })

/**
 * Device selector a channel falls back to.
 *
 * `loopback` is what the machine plays, so it covers both the game and the rest
 * of the desktop; the microphone is `default`, the same vocabulary the Python
 * sidecar uses. Game and desktop sharing a source is not an accident: it is
 * exactly the duplicate case `dedupeChannels` exists for.
 */
const DEFAULT_SOURCE = Object.freeze({ game: 'loopback', desktop: 'loopback', player: 'default' })

/** Relative weight of a channel when the configuration does not set one. */
const DEFAULT_WEIGHT = Object.freeze({ game: 1, desktop: 0.4, player: 0.8 })

/**
 * The two playback channels are on by default; the microphone is not.
 * Recording the player by default is a privacy decision, not a convenience
 * default, so only an explicit `enabled: true` can turn it on.
 */
const DEFAULT_ENABLED = Object.freeze({ game: true, desktop: true, player: false })

const WARNING_LEGACY = 'legacy-audio-source'
const WARNING_PLAYER_MIC = 'player-mic-on'
const WARNING_DEFAULTS = 'defaults'
const DUPLICATE_REASON = 'cross-channel-duplicate'

const DEDUPE_WINDOW_MS = 1500
/**
 * Two capture streams stamp a line when their own buffer is processed, not when
 * it was spoken, so the same sentence can appear up to this far apart. Widening
 * the comparison by the measured skew keeps a real duplicate inside the window.
 */
const CLOCK_SKEW_MS = 0
const DEDUPE_SIMILARITY = 0.6
/** Normalised shorter than this and a line collides with too much: skip it. */
const DEDUPE_MIN_CHARS = 4

function textOf(value) {
  return String(value === undefined || value === null ? '' : value)
}

function finiteNumber(value, fallback) {
  const number = Number(value)
  return Number.isFinite(number) ? number : fallback
}

function clampWeight(value, fallback) {
  return Math.min(1, Math.max(0, finiteNumber(value, fallback)))
}

/**
 * Canonical channel name, or an empty string for anything else.
 *
 * Case and surrounding spaces are tolerated because these values come from a
 * configuration form; an unknown name is dropped rather than mapped onto
 * `game`, because silently pulling a desktop capture into the game channel
 * is worse than an obviously missing channel.
 */
function channelName(value) {
  if (typeof value !== 'string') return ''
  const name = value.trim().toLowerCase()
  return CHANNELS.includes(name) ? name : ''
}

function makeChannel(channel, raw) {
  return {
    channel,
    source: typeof raw.source === 'string' ? raw.source : DEFAULT_SOURCE[channel],
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : DEFAULT_ENABLED[channel],
    weight: clampWeight(raw.weight, DEFAULT_WEIGHT[channel]),
  }
}

/** A fresh default set: callers own their arrays and objects. */
function defaultChannels() {
  return CHANNELS.map((channel) => ({
    channel,
    source: DEFAULT_SOURCE[channel],
    enabled: DEFAULT_ENABLED[channel],
    weight: DEFAULT_WEIGHT[channel],
  }))
}

/**
 * Normalize a stored audio configuration into the three-channel shape.
 *
 * @param {unknown} input `undefined`, a legacy `audioSource` string, or an
 *   array of `{channel, source?, enabled?, weight?}` entries
 * @returns {{channels: {channel: string, source: string, enabled: boolean, weight: number}[], warnings: string[]}}
 */
export function normalizeChannels(input) {
  if (typeof input === 'string') {
    // 旧配置只有一个音源字符串；原值保留，上层还能按老设备名去启动 sidecar。
    return {
      channels: [{ channel: 'game', source: input, enabled: true, weight: 1 }],
      warnings: [WARNING_LEGACY],
    }
  }

  if (Array.isArray(input)) {
    const byChannel = new Map()
    for (const raw of input) {
      if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) continue
      const channel = channelName(raw.channel)
      if (channel === '') continue
      // 后者覆盖前者：Map.set 对已有键只换值、不换位置，因此输出顺序可预测。
      byChannel.set(channel, makeChannel(channel, raw))
    }
    if (byChannel.size === 0) {
      // 非空但全无法识别，与「没配置」同样处理；否则调用方会静默地没有声道可用。
      return { channels: defaultChannels(), warnings: [WARNING_DEFAULTS] }
    }
    const channels = [...byChannel.values()]
    // 只按最终状态判断：先开后关的玩家麦不应该再报警。
    const playerOn = channels.some((entry) => entry.channel === 'player' && entry.enabled)
    return { channels, warnings: playerOn ? [WARNING_PLAYER_MIC] : [] }
  }

  // undefined / null / 其他类型：当作没配置。归一化不该抛错，调用方拿默认值就能继续跑。
  return { channels: defaultChannels(), warnings: [WARNING_DEFAULTS] }
}

/**
 * Chinese label for a channel, for logs and prompts.
 *
 * Unknown values are returned unchanged so a typo stays visible instead of
 * being hidden behind a generic label.
 *
 * @param {string} channel
 * @returns {string}
 */
export function channelLabel(channel) {
  return Object.hasOwn(CHANNEL_LABEL, channel) ? CHANNEL_LABEL[channel] : channel
}

/**
 * Matching form of a line: punctuation and whitespace gone, lower case.
 *
 * Duplicated from `lib/echo.js` rather than imported: that helper is part of
 * the self-echo policy, and sharing it would couple two unrelated filters. The
 * expression is four lines, not a library.
 *
 * @param {unknown} text
 * @returns {string}
 */
function matchForm(text) {
  return textOf(text).toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')
}

function trigramsOf(chars) {
  const grams = new Set()
  for (let index = 0; index + 3 <= chars.length; index += 1) {
    grams.add(chars[index] + chars[index + 1] + chars[index + 2])
  }
  return grams
}

function jaccard(left, right) {
  if (left.size === 0 || right.size === 0) return 0
  const [small, large] = left.size <= right.size ? [left, right] : [right, left]
  let shared = 0
  for (const gram of small) {
    if (large.has(gram)) shared += 1
  }
  return shared / (left.size + right.size - shared)
}

/**
 * Drop duplicate lines that arrived through more than one channel.
 *
 * Lines are compared on normalised 3-gram sets (Jaccard), only inside
 * `windowMs`. A duplicate keeps the higher `weight`; equal weights keep the
 * line that arrived first, so a tie never depends on array order alone. Short
 * lines (fewer than four normalised characters) never take part: a lone
 * `好` or `5` is not evidence of a duplicate.
 *
 * "First" means smaller `at`, then earlier in the input array. The output keeps
 * the caller's order, which is normally chronological, so a downstream prompt
 * does not get reordered by the weight decision.
 *
 * @param {{text: string, at: number, channel: string, weight: number}[]} lines
 * @param {object} [options]
 * @param {number} [options.windowMs]
 * @param {number} [options.similarity]
 * @returns {{kept: object[], dropped: {line: object, duplicateOf: object, reason: string}[]}}
 */
export function dedupeChannels(lines, { windowMs = DEDUPE_WINDOW_MS, similarity = DEDUPE_SIMILARITY, clockSkewMs = CLOCK_SKEW_MS } = {}) {
  const source = Array.isArray(lines) ? lines : []
  const window = Math.max(0, finiteNumber(windowMs, DEDUPE_WINDOW_MS)) + Math.max(0, finiteNumber(clockSkewMs, CLOCK_SKEW_MS))
  const threshold = Math.min(1, Math.max(0, finiteNumber(similarity, DEDUPE_SIMILARITY)))

  const entries = source.map((line, index) => {
    const chars = [...matchForm(line?.text)]
    return {
      line,
      index,
      at: finiteNumber(line?.at, 0),
      weight: finiteNumber(line?.weight, 0),
      grams: chars.length >= DEDUPE_MIN_CHARS ? trigramsOf(chars) : null,
    }
  })

  // 高权重先决定谁留下；权重相同按时间、再按输入顺序，也就是「先到的留下」。
  const candidates = entries
    .filter((entry) => entry.grams !== null)
    .sort((a, b) => (b.weight - a.weight) || (a.at - b.at) || (a.index - b.index))

  const accepted = []
  const duplicates = new Map()
  for (const candidate of candidates) {
    const match = accepted.find((kept) => Math.abs(kept.at - candidate.at) <= window
      && jaccard(kept.grams, candidate.grams) >= threshold)
    if (match === undefined) {
      accepted.push(candidate)
      continue
    }
    duplicates.set(candidate.index, { line: candidate.line, duplicateOf: match.line })
  }

  const kept = []
  const dropped = []
  for (const entry of entries) {
    const duplicate = duplicates.get(entry.index)
    if (duplicate === undefined) {
      kept.push(entry.line)
    } else {
      dropped.push({ line: duplicate.line, duplicateOf: duplicate.duplicateOf, reason: DUPLICATE_REASON })
    }
  }
  return { kept, dropped }
}

/**
 * One-line summary for logs and `game_watch status`, e.g.
 * `game✓ desktop✓ player✗`.
 *
 * @param {{channel: string, enabled: boolean}[]} channels
 * @returns {string}
 */
export function summarizeChannels(channels) {
  if (!Array.isArray(channels)) return ''
  return channels
    .filter((entry) => entry !== null && typeof entry === 'object' && typeof entry.channel === 'string')
    .map((entry) => entry.channel + (entry.enabled === true ? '✓' : '✗'))
    .join(' ')
}

/**
 * Device names that can carry only the game's sound.
 *
 * A "virtual cable" (VB-CABLE, VoiceMeeter, a virtual mixer) is the only way to
 * separate game audio from desktop audio on Windows 10 19045: process loopback
 * needs build 20348, so the routing happens outside the plugin, once, by the
 * player. This list is how the plugin recognises that it worked.
 */
const VIRTUAL_DEVICE_RE = /(CABLE|VoiceMeeter|VB-Audio|VB-CABLE|Virtual|虚拟)/i

/**
 * Plan where each channel's audio comes from, given the devices the machine has.
 *
 * The game channel is the only one that can be isolated: without a virtual
 * device it falls back to the same loopback as the desktop channel, and the
 * caller must say so instead of pretending three sources exist. The fallback is
 * reported as `route: 'alias(desktop)'` rather than as an error — an uninstalled
 * cable is a supported setup, not a failure.
 *
 * @param {object} [options]
 * @param {{channel: string, source?: string, enabled?: boolean, weight?: number}[]} [options.channels]
 * @param {(string|{index?: number, name?: string})[]} [options.deviceNames]
 *   output devices the machine reports; passing `{index,name}` pairs also carries
 *   the index the sidecar needs to open a specific device
 * @returns {{channels: object[], virtualDevices: string[], warnings: string[]}}
 */
export function resolveRouting({ channels = [], deviceNames = [] } = {}) {
  const list = Array.isArray(channels) ? channels : []
  // Two shapes are accepted on purpose: plain names (the original contract) and
  // {index,name} pairs, because a name alone is not enough for /channels/start —
  // the sidecar opens a device by index, not by label.
  const devices = (Array.isArray(deviceNames) ? deviceNames : [])
    .map((device) => {
      if (device !== null && typeof device === 'object') {
        return { index: Number(device.index), name: String(device.name === undefined ? '' : device.name) }
      }
      return { index: NaN, name: typeof device === 'string' ? device : '' }
    })
    .filter((device) => device.name.trim() !== '')
  const virtualDevices = devices.filter((device) => VIRTUAL_DEVICE_RE.test(device.name))
  const warnings = []
  const routed = list.map((entry) => {
    if (entry === null || typeof entry !== 'object' || entry.channel !== 'game') return entry
    if (virtualDevices.length > 0) {
      const target = virtualDevices[0]
      return {
        ...entry,
        source: 'device:' + target.name,
        route: 'virtual',
        ...(Number.isFinite(target.index) ? { deviceIndex: target.index } : {}),
      }
    }
    if (warnings.includes('game-alias-desktop') === false) warnings.push('game-alias-desktop')
    return { ...entry, source: entry.source || 'loopback', route: 'alias(desktop)' }
  })
  return { channels: routed, virtualDevices: virtualDevices.map((device) => device.name), warnings }
}

/**
 * One status line for the configuration page and `game_watch status`.
 *
 * @param {{channels?: object[], virtualDevices?: string[]}} [routing]
 * @returns {string} e.g. `游戏=device:CABLE Output · 桌面=loopback · 玩家=off`
 */
export function describeRouting(routing = {}) {
  const list = Array.isArray(routing.channels) ? routing.channels : []
  if (list.length === 0) return ''
  return list
    .filter((entry) => entry !== null && typeof entry === 'object')
    .map((entry) => {
      const name = channelLabel(entry.channel)
      if (entry.enabled === false) return name + '=off'
      const route = typeof entry.route === 'string' ? entry.route : ''
      return name + '=' + (entry.source || 'loopback') + (route === 'alias(desktop)' ? '(降级)' : '')
    })
    .join(' · ')
}

/**
 * Request body for POST /channels/start.
 *
 * Only channels the configuration enabled are sent: a disabled microphone is a
 * privacy choice, not a pending job. The sidecar starts each entry on its own
 * thread, so this shape is the whole contract.
 *
 * @param {{channels?: object[]}} [plan] output of normalizeChannels
 * @returns {{channels: {channel: string, source: string, enabled: boolean}[]}}
 */
export function channelStartPayload(plan = {}) {
  const list = Array.isArray(plan.channels) ? plan.channels : []
  const channels = []
  for (const entry of list) {
    if (entry === null || typeof entry !== 'object' || entry.channel === undefined) continue
    if (entry.enabled === false) continue
    channels.push({
      channel: String(entry.channel),
      // A resolved virtual device carries its index; the sidecar opens devices
      // by index, so the display name alone would be rejected.
      source: Number.isFinite(Number(entry.deviceIndex)) ? String(Number(entry.deviceIndex)) : String(entry.source || 'loopback'),
      enabled: true,
    })
  }
  return { channels }
}
