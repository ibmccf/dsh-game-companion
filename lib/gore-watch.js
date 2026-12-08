/**
 * 主体被破坏（断头、爆裂、撕裂）的主动唤醒闸门。
 *
 * 为什么单独一层：采样器只回答「画面变了多少」，OCR 只回答「上面写了什么」。
 * 一个 0.4 秒的断头镜头可以既够不上 3% 的面积阈值，又赶不上 30 秒的唤醒闸门，
 * 等模型被叫醒时那一帧早就过去了。这里提供三样东西，全部是纯函数/纯状态，
 * 所以每一条阈值都能单测：
 *
 *   1. `goreSignature` —— 从 64x36 的粗色块里找「一块地方突然变成深红」或
 *      「整块白光闪过」。它比常规变化阈值低得多，只负责**存帧**，不负责叫醒。
 *   2. `destructionVerdict` —— 把本地小 VLM 的一句话读成
 *      `{destroyed, kind, what, strong}`，读不懂就当没看见（宁漏不误报）。
 *   3. `createSalientGate` —— 预算、最小间隔、两票确认、以及「刚叫过一次之后
 *      静默 N 秒」，让同一件事不会被说两遍。
 *
 * 小 VLM 只被允许报「画面主体被破坏」这一类：它的描述永远只是假设层，
 * 不进线索簿、不进记忆、不参与线索扫描。
 *
 * @module dsh-game-companion/lib/gore-watch
 */

/** 小 VLM 主动唤醒的默认节奏：12 次/10 分钟、最小 8 秒、先说后静默 6 秒。 */
export const SALIENT_DEFAULTS = Object.freeze({
  maxPer10Min: 12,
  gapMs: 8000,
  holdMs: 6000,
  voteWindowMs: 10000,
})

/** 血腥快通道：一个 3x2 块里红色通道至少要跳这么多（0–255）。 */
export const GORE_RED_JUMP = 48

/** 同块里红分量至少要压过绿蓝这么多倍，才算「血」而不是「橙色灯光」。 */
export const GORE_RED_RATIO = 1.35

/** 一个块里要有这么大比例的格子满足上面两条，才算一处血腥突变。 */
export const GORE_BLOCK_SHARE = 0.5

/** 闪光快通道：三通道同时跳这么多，算一次强闪。 */
export const FLASH_JUMP = 60

/**
 * 闪光还必须是**白**的：最暗通道也要到 180，三通道相差不超过 40。
 * 没有这两条，一盏突然亮起的暖黄灯（原 40,40,40 → 230,190,120）也会被当成白闪，
 * 而恐怖游戏里最不缺的就是突然亮起的灯。
 */
export const FLASH_FLOOR = 180
export const FLASH_SPREAD = 40

/** 判定主体破坏的关键词。只在不带 JSON 的旧输出里当兜底。 */
const DESTRUCTION_WORDS = [
  '断头', '头飞', '头掉', '头颅', '首级', '被砍', '斩首',
  '爆头', '爆裂', '撕裂', '撕碎', '肢解', '碾碎', '戳穿', '刺穿',
  '血肉', '大量血', '血泊', '内脏', '尸体', '残肢',
]

/** 「有血但主体完好」的词：出现这些、又没有上面的词，就不算主体被破坏。 */
const MILD_WORDS = ['血迹', '血点', '少量血', '红色光', '红色房间', '红色滤镜']

function clamp01(value) {
  const number = Number(value)
  if (!Number.isFinite(number)) return 0
  return Math.min(1, Math.max(0, number))
}

/**
 * Decode the agent's `density` field (base64 of `gw * gh * 3` RGB bytes).
 *
 * Anything unexpected returns null instead of throwing: this runs inside the
 * capture loop, where one bad frame must never stop the watch.
 *
 * @param {string} base64
 * @param {number} gw
 * @param {number} gh
 * @returns {Uint8Array|null}
 */
export function decodeCells(base64, gw, gh) {
  if (typeof base64 !== 'string' || base64 === '') return null
  const width = Math.max(1, Math.round(Number(gw) || 1))
  const height = Math.max(1, Math.round(Number(gh) || 1))
  let cells
  try {
    cells = Uint8Array.from(Buffer.from(base64, 'base64'))
  } catch {
    return null
  }
  if (cells.length !== width * height * 3) return null
  return cells
}

/**
 * Look for one violent patch or one hard flash between two grids.
 *
 * The point is to be *cheaper* than the normal threshold, not stricter: a head
 * leaving the frame repaints a couple of blocks, which never reaches 3% of the
 * screen. Only a red jump (gore) or an all-channel jump (flash) counts, so an
 * ordinary sprite walk or a menu opening still does not.
 *
 * @param {Uint8Array|null} before previous RGB grid
 * @param {Uint8Array|null} after current RGB grid
 * @param {number} gw grid columns
 * @param {number} gh grid rows
 * @param {{blockCols?: number, blockRows?: number, redJump?: number, redRatio?: number, blockShare?: number, flashJump?: number}} [options]
 * @returns {{kind: ''|'gore'|'flash', share: number, block: {c: number, r: number}|null, redJump: number}}
 */
export function goreSignature(before, after, gw, gh, options = {}) {
  const width = Math.max(1, Math.round(Number(gw) || 1))
  const height = Math.max(1, Math.round(Number(gh) || 1))
  const empty = { kind: '', share: 0, block: null, redJump: 0 }
  if (!before || !after) return empty
  if (before.length !== width * height * 3 || after.length !== width * height * 3) return empty

  const blockCols = Math.max(1, Math.round(Number(options.blockCols) || 3))
  const blockRows = Math.max(1, Math.round(Number(options.blockRows) || 2))
  const redJump = Number.isFinite(Number(options.redJump)) ? Number(options.redJump) : GORE_RED_JUMP
  const redRatio = Number.isFinite(Number(options.redRatio)) ? Number(options.redRatio) : GORE_RED_RATIO
  const needShare = Number.isFinite(Number(options.blockShare)) ? clamp01(options.blockShare) : GORE_BLOCK_SHARE
  const flashJump = Number.isFinite(Number(options.flashJump)) ? Number(options.flashJump) : FLASH_JUMP

  const blockColCount = Math.ceil(width / blockCols)
  const blockRowCount = Math.ceil(height / blockRows)
  const goreHits = new Array(blockColCount * blockRowCount).fill(0)
  const flashHits = new Array(blockColCount * blockRowCount).fill(0)
  let bestRed = 0

  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const index = (y * width + x) * 3
      const dr = after[index] - before[index]
      const dg = after[index + 1] - before[index + 1]
      const db = after[index + 2] - before[index + 2]
      const block = Math.floor(y / blockRows) * blockColCount + Math.floor(x / blockCols)
      const r = after[index]
      const g = after[index + 1]
      const b = after[index + 2]
      const whitish = Math.min(r, g, b) >= FLASH_FLOOR && Math.max(r, g, b) - Math.min(r, g, b) <= FLASH_SPREAD
      if (whitish && dr >= flashJump && dg >= flashJump && db >= flashJump) flashHits[block] += 1
      // 血：这一格**变红**了，而且现在确实是红的（压过绿蓝）。
      if (dr >= redJump && r >= g * redRatio && r >= b * redRatio) {
        goreHits[block] += 1
        if (dr > bestRed) bestRed = dr
      }
    }
  }

  let goreBest = { share: 0, c: -1, r: -1 }
  let flashBest = { share: 0, c: -1, r: -1 }
  for (let r = 0; r < blockRowCount; r += 1) {
    const rowsHere = Math.min(blockRows, height - r * blockRows)
    for (let c = 0; c < blockColCount; c += 1) {
      const colsHere = Math.min(blockCols, width - c * blockCols)
      const total = rowsHere * colsHere
      if (total <= 0) continue
      const slot = r * blockColCount + c
      const gore = goreHits[slot] / total
      const flash = flashHits[slot] / total
      if (gore > goreBest.share) goreBest = { share: gore, c, r }
      if (flash > flashBest.share) flashBest = { share: flash, c, r }
    }
  }

  if (goreBest.share >= needShare) {
    return { kind: 'gore', share: Number(goreBest.share.toFixed(3)), block: { c: goreBest.c, r: goreBest.r }, redJump: bestRed }
  }
  if (flashBest.share >= needShare) {
    return { kind: 'flash', share: Number(flashBest.share.toFixed(3)), block: { c: flashBest.c, r: flashBest.r }, redJump: 0 }
  }
  return { ...empty, redJump: bestRed }
}

/**
 * Read the local VLM's one-line answer as a verdict instead of a description.
 *
 * The prompt asks for JSON, but a 2B model may answer in prose, so a keyword
 * backstop runs only when JSON is missing. `strong` means "the sentence names a
 * destroyed body part or an execution" — a red room or a blood spatter is not
 * enough on its own, which is exactly the case that fooled the first prototype.
 *
 * @param {string} caption
 * @returns {{destroyed: boolean, kind: string, what: string, strong: boolean, parsed: boolean}}
 */
export function destructionVerdict(caption) {
  const text = typeof caption === 'string' ? caption.trim() : ''
  const none = { destroyed: false, kind: 'normal', what: '', strong: false, parsed: false }
  if (text === '') return none

  const jsonText = text.startsWith('{') ? text : (text.match(/\{[\s\S]*\}/) || [''])[0]
  if (jsonText !== '') {
    try {
      const data = JSON.parse(jsonText)
      const destroyed = data?.destroyed === true || data?.destroyed === 'true'
      const kind = typeof data?.kind === 'string' ? data.kind.trim().toLowerCase() : 'normal'
      const what = typeof data?.what === 'string' ? data.what.trim() : ''
      return { destroyed, kind, what: what.slice(0, 40), strong: destroyed && kind === 'gore', parsed: true }
    } catch {
      // 不是合法 JSON：交给下面的关键词兜底，绝不因为解析失败就当「破坏」。
    }
  }

  const hits = DESTRUCTION_WORDS.filter((word) => text.includes(word))
  const mild = MILD_WORDS.filter((word) => text.includes(word))
  const destroyed = hits.length > 0 && !(hits.length === 0 && mild.length > 0)
  return {
    destroyed,
    kind: destroyed ? 'gore' : 'normal',
    what: text.slice(0, 40),
    strong: destroyed && hits.length >= 1,
    parsed: false,
  }
}

/**
 * The gate behind every salient wake.
 *
 * State is deliberately tiny and explicit: a ring of analysis timestamps, the
 * last confirmed wake, the hold deadline and one pending (unconfirmed) verdict.
 * Every method takes the clock, so tests can drive a whole session in
 * microseconds.
 *
 * @returns {object} gate
 */
export function createSalientGate() {
  const state = {
    calls: [],
    lastWakeAt: 0,
    holdUntil: 0,
    pending: null,
    wakes: 0,
    suppressed: 0,
  }

  /** Drop analysis timestamps older than the budget window. */
  function prune(now, windowMs = 600000) {
    state.calls = state.calls.filter((at) => now - at < windowMs)
    return state.calls
  }

  return {
    /** 是不是还在「刚叫过，先别说」的窗口里。 */
    holdActive(now) {
      return state.holdUntil > 0 && now < state.holdUntil
    },

    /** 这一次分析能不能做（预算）。 */
    analysisAllowed({ now, maxPer10Min = SALIENT_DEFAULTS.maxPer10Min } = {}) {
      const calls = prune(now)
      const cap = Math.max(0, Math.min(60, Math.round(Number(maxPer10Min) || 0)))
      return { allowed: cap === 0 ? false : calls.length < cap, used: calls.length, cap }
    },

    /** 记下一次分析消耗。 */
    noteAnalysis(now) {
      prune(now)
      state.calls.push(now)
      return state.calls.length
    },

    /**
     * 一次「主体被破坏」的结论要不要变成唤醒。
     *
     * `corroboration` 是画面侧的独立证据（血腥快通道命中，或这一次本身就是
     * 换镜/白闪）。有它就直接放行；没有它就要求 `voteWindowMs` 内有第二票——
     * 单张图里的一团深红太容易是滤镜。
     */
    verdict({ now, destroyed, strong = false, corroboration = false, gapMs = SALIENT_DEFAULTS.gapMs, voteWindowMs = SALIENT_DEFAULTS.voteWindowMs, maxPer10Min = SALIENT_DEFAULTS.maxPer10Min } = {}) {
      if (!destroyed) {
        state.pending = null
        return { wake: false, reason: 'not-destroyed' }
      }
      const calls = prune(now)
      const cap = Math.max(0, Math.min(60, Math.round(Number(maxPer10Min) || 0)))
      if (cap === 0 || calls.length > cap) return { wake: false, reason: 'budget' }
      const gap = Math.max(0, Number(gapMs) || 0)
      if (state.lastWakeAt > 0 && now - state.lastWakeAt < gap) return { wake: false, reason: 'gap' }

      const corroborated = corroboration === true || strong === true
      const second = state.pending !== null && now - state.pending.at <= Math.max(0, Number(voteWindowMs) || 0)
      if (!corroborated && !second) {
        state.pending = { at: now }
        return { wake: false, reason: 'one-vote' }
      }
      state.pending = null
      return { wake: true, reason: corroborated ? 'corroborated' : 'two-vote' }
    },

    /** 叫过一次之后进入静默窗口。 */
    noteWake(now, holdMs = SALIENT_DEFAULTS.holdMs) {
      state.lastWakeAt = now
      state.wakes += 1
      const hold = Math.max(0, Number(holdMs) || 0)
      state.holdUntil = hold > 0 ? now + hold : 0
      return state.holdUntil
    },

    /** 一次普通唤醒被这次主动唤醒压掉。 */
    noteSuppressed() {
      state.suppressed += 1
      return state.suppressed
    },

    /** 只读快照，状态行和复盘用。 */
    snapshot(now) {
      return {
        used: prune(now).length,
        wakes: state.wakes,
        suppressed: state.suppressed,
        holdActive: this.holdActive(now),
      }
    },

    reset() {
      state.calls = []
      state.lastWakeAt = 0
      state.holdUntil = 0
      state.pending = null
      state.wakes = 0
      state.suppressed = 0
    },
  }
}

/**
 * The instruction sent with a salience frame.
 *
 * It forbids description on purpose: the same model also writes the gentle
 * `[画面]` supplement, and a model that is invited to "describe" will report a
 * red wall as a crime scene.
 *
 * @returns {string}
 */
export function salientPrompt() {
  return [
    '只看这一个画面，判断画面主体有没有被破坏（断头、被砍、爆裂、撕裂、肢解、身体残缺）。',
    '只回答一行 JSON，不要解释：',
    '{"destroyed": true 或 false, "kind": "gore" 或 "flash" 或 "reveal" 或 "normal", "what": "不超过15字的中文"}',
    '不确定就回答 destroyed=false。红色灯光、血迹斑点、滤镜不算主体被破坏。',
  ].join('\n')
}
