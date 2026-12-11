/** Audio routing and the boundary between an observed transcript and story input. */
const CHANNELS = ['game', 'desktop', 'player']
const LABEL = { game: '游戏', desktop: '桌面', player: '玩家' }
const SOURCE = { game: '', desktop: 'loopback', player: 'default' }
const WEIGHT = { game: 1, desktop: 0.4, player: 0.8 }
/**
 * 默认的「剧情依据」资格。
 *
 * 2026-12-10：以前只有游戏通道能提供剧情素材，规则是写死的（`channel === 'game'
 * && isolated`）。游戏通道常常拿不到（网页版游戏、没装虚拟线缆、窗口回环绑不上），
 * 于是玩家只能看着一条完全可读的转写在旁边却不算数。现在每个通道都有自己的
 * `story` 开关，默认仍是「只信游戏通道」，其余两个由玩家显式打开。
 */
const STORY = { game: true, desktop: false, player: false }
const INDEX = /^\d+$/

export function channelLabel(channel) {
  return Object.hasOwn(LABEL, channel) ? LABEL[channel] : String(channel ?? '')
}

/** Explicit modern config wins; an untouched install never starts recording. */
export function normalizeChannels(input) {
  if (typeof input === 'string' && input.trim() !== '') {
    const value = input.trim()
    if (value === 'loopback' || /^(?:input:)?\d+$/.test(value)) {
      return { channels: [{ channel: 'desktop', source: value.replace(/^input:/, ''), enabled: true, weight: WEIGHT.desktop, story: false, legacy: true }], warnings: ['legacy-audio-source'] }
    }
    return { channels: [], warnings: ['legacy-audio-source', 'legacy-mic-requires-configuration'] }
  }
  const byChannel = new Map()
  for (const entry of Array.isArray(input) ? input : []) {
    if (!entry || typeof entry !== 'object') continue
    const channel = String(entry.channel ?? '').trim().toLowerCase()
    if (!CHANNELS.includes(channel)) continue
    const weight = Number(entry.weight)
    byChannel.set(channel, {
      channel,
      source: typeof entry.source === 'string' ? entry.source.trim() : SOURCE[channel],
      deviceName: typeof entry.deviceName === 'string' ? entry.deviceName.trim() : '',
      enabled: entry.enabled === true,
      confirmed: entry.confirmed === true,
      allowCloud: entry.allowCloud === true,
      // 一个旧配置里没有这个键：按通道默认值补，而不是一律 false，
      // 否则升级后游戏通道会静默失去剧情资格。
      story: typeof entry.story === 'boolean' ? entry.story : STORY[channel] === true,
      weight: Number.isFinite(weight) ? Math.max(0, Math.min(1, weight)) : WEIGHT[channel],
    })
  }
  return { channels: CHANNELS.filter((channel) => byChannel.has(channel)).map((channel) => byChannel.get(channel)), warnings: [] }
}

function deviceList(value) {
  return (Array.isArray(value) ? value : []).filter((d) => d && d.index != null && INDEX.test(String(d.index)) && String(d.name ?? '').trim() !== '')
}

/** Resolve a saved selection against the correct device category. Never guess a game source. */
export function resolveRouting({ channels = [], warnings = [], devices = null, windowMode = false, windowHelper = false } = {}) {
  const loopbacks = deviceList(devices?.loopback)
  const inputs = deviceList(devices?.input)
  const warned = [...warnings]
  const routed = channels.map((entry) => {
    const { channel, source, deviceName, enabled, confirmed, legacy } = entry
    const route = (fields) => ({ ...entry, ready: false, ...fields })
    const unavailable = (reason) => {
      warned.push(reason)
      return route({ reason })
    }
    if (!enabled) return route({ reason: 'disabled' })
    if (channel === 'game' && source === 'window') {
      if (!confirmed) return unavailable('game-unverified')
      if (!windowMode) return unavailable('window-mode-needed')
      if (!windowHelper) return unavailable('window-helper-unavailable')
      // A live HWND/PID (not just configured processName) is required by the Host.
      return route({ captureMethod: 'window-process-loopback', reason: 'window-target-pending' })
    }
    if (channel === 'game' && (!confirmed || !deviceName || !INDEX.test(source))) return unavailable('game-unverified')
    if (channel === 'desktop' && source === 'loopback') return route({ ready: true, captureMethod: 'endpoint-loopback' })
    if (channel === 'player' && source === 'default') return route({ ready: true, captureMethod: 'microphone' })
    if (!INDEX.test(source) || (!deviceName && !legacy)) return unavailable('device-selection-required')
    const candidates = channel === 'desktop' ? loopbacks : inputs
    // When names collide, an index alone is not sufficient to identify a device
    // across hotplug/reenumeration. Require the user to resolve the ambiguity.
    const matches = deviceName ? candidates.filter((d) => String(d.name).trim() === deviceName)
      : candidates.filter((d) => Number(d.index) === Number(source))
    if (matches.length !== 1) return unavailable(matches.length > 1 ? 'device-ambiguous' : 'device-unavailable')
    const device = matches[0]
    return route({
      ready: true, source: String(device.index), deviceName: String(device.name).trim(),
      captureMethod: channel === 'game' ? 'virtual-input' : channel === 'player' ? 'microphone' : 'endpoint-loopback',
      ...(channel === 'game' ? { isolated: true } : {}),
    })
  })
  const game = routed.find((route) => route.channel === 'game' && route.ready)
  const player = routed.find((route) => route.channel === 'player' && route.ready)
  const playerIndex = player?.source === 'default' ? devices?.defaults?.input : player?.source
  if (game && playerIndex != null && Number(game.source) === Number(playerIndex)) {
    game.ready = false
    game.isolated = false
    game.reason = 'game-shares-microphone'
    warned.push(game.reason)
  }
  return { channels: routed, warnings: [...new Set(warned)] }
}

const REASON = {
  'game-unverified': '未确认隔离', 'device-selection-required': '需重新选设备',
  'device-unavailable': '设备不可用', 'device-ambiguous': '设备重名', 'game-shares-microphone': '与玩家共用麦克风',
  'start-failed': '启动失败', 'capture-stopped': '采集停止', disabled: '关闭',
  'window-mode-needed': '请先切换到窗口采集', 'window-helper-unavailable': '缺少窗口音频组件或 .NET 运行时',
  'window-target-pending': '等待盯屏确认窗口', 'window-starting': '正在连接盯屏窗口',
}

export function describeRouting({ channels = [] } = {}) {
  return channels.map((c) => `${channelLabel(c.channel)}=${c.ready ? c.deviceName || (c.source === 'window' ? '跟随盯屏窗口' : c.source) : REASON[c.reason] || '不可用'}`).join(' · ')
}

export function summarizeChannels(channels = []) {
  return channels.map((c) => `${c.channel}${(c.ready ?? c.enabled) ? '✓' : '✗'}`).join(' ')
}

export function channelStartPayload({ channels = [] } = {}) {
  return { channels: channels.filter((c) => c.ready === true).map(({ channel, source, deviceName }) => ({
    channel, source, enabled: true, ...(deviceName ? { deviceName } : {}),
  })) }
}

export function allowedAsrChannels(routes, { external = false } = {}) {
  return routes.filter((c) => c.ready && (!external || c.allowCloud === true)).map((c) => c.channel)
}

/**
 * What one captured line may be used for.
 *
 * 剧情依据：每个通道自己的 `story` 开关说了算（默认只有 game 开）。
 * 游戏通道额外要求 `isolated` —— 那是「这一路确实只装着这款游戏」的唯一机器
 * 证据，开关替代不了它；桌面回环／麦克风没法自动证明这一点，是否可信由玩家
 * 用开关声明，插件只负责在事件里标好来源。
 *
 * @param {object} route
 * @param {{trusted?: boolean, confidence?: number|null, floor?: number, selfEcho?: boolean}} [options]
 * @returns {{storyEligible: boolean, playerIntentEligible: boolean}}
 */
export function speechPolicy(route, { trusted = false, confidence, floor = 0, selfEcho = false } = {}) {
  const gameProof = route?.channel === 'game' ? route.isolated === true && trusted === true : true
  return {
    storyEligible: route?.ready === true && route.story === true && gameProof
      && !selfEcho && (confidence == null || confidence >= floor),
    playerIntentEligible: route?.ready === true && route.channel === 'player' && !selfEcho
      && (confidence == null || confidence >= floor),
  }
}

/** Channels the player declared as story material, ready or not. */
export function storyChannels(routes) {
  return (Array.isArray(routes) ? routes : []).filter((route) => route && route.story === true).map((route) => route.channel)
}

/** At least one story channel is actually capturing. */
export function storyAudioReady(routes) {
  return (Array.isArray(routes) ? routes : []).some((route) => route && route.ready === true && route.story === true)
}

function trigrams(text) {
  const chars = [...String(text ?? '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '')]
  if (chars.length < 4) return null
  return new Set(chars.slice(2).map((char, i) => chars[i] + chars[i + 1] + char))
}

/** Optional display folding. Never discard observations or merge genuine same-channel repetition. */
export function dedupeChannels(lines, { windowMs = 1500, similarity = 0.6, clockSkewMs = 0 } = {}) {
  const byPriority = (Array.isArray(lines) ? lines : []).map((line, index) => ({ line, index, grams: trigrams(line?.text) }))
  byPriority.sort((a, b) => (Number(b.line.weight) || 0) - (Number(a.line.weight) || 0)
    || (Number(a.line.at) || 0) - (Number(b.line.at) || 0) || a.index - b.index)
  const accepted = []
  const dropped = []
  for (const entry of byPriority) {
    const { line, grams } = entry
    const match = grams && accepted.find(({ line: other, grams: otherGrams }) => {
      // Only known playback overlap is folded; a player can actually repeat a line.
      if (new Set([line.channel, other.channel]).size !== 2 || ![line.channel, other.channel].every((c) => c === 'game' || c === 'desktop')
        || !otherGrams || Math.abs((Number(other.at) || 0) - (Number(line.at) || 0)) > windowMs + clockSkewMs) return false
      const overlap = [...grams].filter((gram) => otherGrams.has(gram)).length
      return overlap / (grams.size + otherGrams.size - overlap) >= similarity
    })
    if (match) dropped.push({ line, duplicateOf: match.line, reason: 'cross-channel-duplicate' })
    else accepted.push(entry)
  }
  return { kept: accepted.sort((a, b) => a.index - b.index).map(({ line }) => line), dropped }
}
