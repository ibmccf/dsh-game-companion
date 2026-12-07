/**
 * Trigger policy for banter beats.
 *
 * Two rhythms, one switch:
 *
 *   lines   the chatty one — every N lines of real dialogue is enough. Cheap and
 *           constant; the risk is commenting on nothing in particular.
 *   events  the quiet one — a beat needs salience: several lines of dialogue, a
 *           big picture change, or a sound that means something just happened.
 *
 * Both share the same material (stamped lines) and the same noise filter: the OCR
 * band also sees player chrome, watermark credits and menu labels, and in the
 * chatty rhythm those used to count as dialogue. Counting them made the companion
 * fire on "发送 / 稿件举报" — see `CHROME`.
 *
 * Cadence is the third rhythm, and it is about timing rather than material: how
 * long to stay quiet after a beat. A fixed `banterEverySec` cannot tell an idle
 * stretch from a death scene, so `nextGapMs` samples a window and stretches it
 * per scene, per player input and per line length; the reason tags on that
 * function are the audit trail for why a given gap was chosen.
 *
 * Pure computation, no timers, no screen access.
 *
 * @module dsh-game-companion/lib/banter-trigger
 */

import { matchForms } from './hanzi.js'

/**
 * Player chrome that OCR reads out of the dialogue band. Exact matches only:
 * a story line that happens to contain "回复" must survive.
 *
 * Written in Simplified; `isNoiseLine` also tries the Traditional spelling of the
 * candidate through `lib/hanzi.js`, so 「關閉彈幕」 is caught without a second list.
 */
const CHROME = new Set([
  '发送', '回复', '举报', '稿件举报', '记笔记', '笔记', '分享', '点赞', '投币', '收藏', '关注', '订阅',
  '弹幕', '关闭弹幕', '已关闭弹幕', '打开弹幕', '倍速', '高清', '超清', '标清', '字幕', '字幕组',
  '全屏', '退出全屏', '播放', '暂停', '继续播放', '音量', '静音', '设置', '确认', '取消', '保存',
  '登录', '注册', '评论', '置顶', '热门', '最新', '更多', '展开', '收起', '返回', '退出',
  '开始游戏', '继续游戏', '新游戏', '读取存档', '加载中', '菜单', '选项', '存档', '读档', '退出游戏',
  '上一集', '下一集', '选集', '自动', '循环', '画质', '清晰度',
])

/** Lines that carry no story at all: counters, percentages, timestamps. */
const NUMERIC_ONLY = /^[\d\s%.:：/／+\-—~～]+$/
/**
 * Chrome that arrives with numbers attached, so an exact-match set cannot hold it.
 * Kept to shapes the game never uses for dialogue: a host turn/step counter, and
 * a file/menu label.
 */
const CHROME_PATTERNS = [
  /^\d+\s*轮\s*\d+\s*步/,     // host: 38轮145步
  /^文件\s*\d+$/,              // menu/file label: 文件5
  /^\d+\s*步$/,                // step counter alone
]
/** Host chrome that leaks in when the desktop itself is being captured. */
const HOST_RATE = /\btok\/s\b|\bfps\b/i

/**
 * Is this OCR/ASR line player chrome rather than dialogue?
 *
 * Deliberately conservative: only an exact chrome string, a number-only line, or
 * a one-character fragment is dropped. A false negative (chrome counted as
 * dialogue) costs one dull beat; a false positive (dialogue dropped) hides the
 * story, so the bar for dropping is high.
 *
 * The chrome test runs over both spellings, so a Traditional subtitle from a game
 * with Traditional text still matches the Simplified whitelist. The text itself is
 * never converted — only this comparison sees the normalised form.
 *
 * @param {string} text
 * @returns {boolean}
 */
export function isNoiseLine(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim()
  if (raw === '') return true
  // One or two characters are labels, counters or fragments; no beat material.
  const flat = raw.replace(/[^\p{L}\p{N}]+/gu, '')
  if (flat.length < 2) return true
  if (NUMERIC_ONLY.test(raw)) return true
  if (matchForms(raw).some((form) => CHROME.has(form))) return true
  if (CHROME_PATTERNS.some((re) => re.test(raw))) return true
  if (HOST_RATE.test(raw)) return true
  // "1080P 高清" / "4人正在看" style: chrome with a number attached.
  if (/^\d+\s*(人|P|p|次|万|千)/.test(raw) && raw.length <= 8) return true
  return false
}

/** Audio tags that mean "something just happened". */
const SPIKY_AUDIO = /突发|尖叫|轰鸣|压迫|爆炸|巨响|吓/

/**
 * How much this moment deserves a remark, 0–1.
 *
 * Weights are a product decision, not a measurement: dialogue is the main signal
 * (half the score at three lines), a large picture change adds a quarter, and a
 * spike in the sound track adds the last quarter. Three flat dialogue lines alone
 * (0.5) sit right at the default threshold of 50 — one more push tips it over.
 *
 * @param {object} input
 * @param {number} [input.contentLines] dialogue lines seen since the last beat
 * @param {number} [input.motionRatio] strongest picture change since the last beat, 0–1
 * @param {string} [input.audioTag] latest audio tags, joined with "/"
 * @returns {{ score: number, parts: { dialogue: number, motion: number, audio: number } }}
 */
export function scoreBeat({ contentLines = 0, motionRatio = 0, audioTag = '' } = {}) {
  const lines = Math.max(0, Number(contentLines) || 0)
  const motion = Math.max(0, Number(motionRatio) || 0)

  const dialogue = Math.min(1, lines / 3) * 0.5
  const picture = Math.min(1, motion / 0.25) * 0.25
  const audio = SPIKY_AUDIO.test(String(audioTag || '')) ? 0.25 : 0

  const score = dialogue + picture + audio
  return {
    score: Math.round(score * 100) / 100,
    parts: {
      dialogue: Math.round(dialogue * 100) / 100,
      motion: Math.round(picture * 100) / 100,
      audio: Math.round(audio * 100) / 100,
    },
  }
}

// ---------------------------------------------------------------------------
// Cadence: how long the companion stays quiet after a beat.
// ---------------------------------------------------------------------------

/**
 * Lower edge of the hard clamp, in ms.
 *
 * The same 45 s floor the fixed `notifyMinGapMs` already used: two real-time
 * channels that disagree about "too soon" is how a wake and a banter end up
 * back to back.
 */
const CADENCE_MIN_MS = 45_000

/**
 * Upper edge of the hard clamp, in ms.
 *
 * Five minutes already reads as "it stopped watching". The emotional base
 * window tops out at 260 s, so this ceiling only catches stacked bonuses — it is
 * a stop-loss, not a target.
 */
const CADENCE_MAX_MS = 300_000

/** Default base window in seconds, used when the caller passes no configuration. */
const CADENCE_BASE_SEC = 75
const CADENCE_BASE_MAX_SEC = 130

/**
 * How much a scene stretches the base window.
 *
 * `scare` is 1 on purpose: the scare gate already owns the silence after a jump
 * scare, and a second, longer mute stacked on top would push the follow-up past
 * the moment it describes. `dialogue` is the default and needs no entry.
 */
const SCENE_FACTOR = Object.freeze({ emotional: 2, revelation: 1.4, scare: 1 })

/** A player input this recent means they are reading, not listening. */
const BUSY_WINDOW_MS = 8_000
const BUSY_BONUS_MS = 30_000

/** Reading time bought by a long line: 4 s per 10 characters, capped at 20 s. */
const LONG_LINE_UNIT_CHARS = 10
const LONG_LINE_UNIT_MS = 4_000
const LONG_LINE_BONUS_MAX_MS = 20_000

/**
 * A configured window in seconds, or the default when the value is unusable.
 *
 * @param {number} value seconds
 * @param {number} fallback seconds
 * @returns {number}
 */
function windowSec(value, fallback) {
  const n = Number(value)
  return Number.isFinite(n) && n > 0 ? n : fallback
}

/**
 * Clamp an injected draw into [0, 1].
 *
 * @param {number} value
 * @returns {number}
 */
function drawUnit(value) {
  // 注入的 random 是给测试和回放用的：越界或写坏时夹回 0–1，节奏不能算出负间隔。
  if (!Number.isFinite(value)) return 0.5
  return value < 0 ? 0 : value > 1 ? 1 : value
}

/**
 * How long the companion should stay quiet after a beat.
 *
 * A fixed timer is wrong in both directions: it keeps nudging through a death
 * scene and it blanks a chase. The base window is sampled rather than fixed, so
 * two consecutive beats never fall on the same rhythm and the companion stops
 * sounding metronomic, then stretched:
 *
 *   emotional  ×2       a farewell needs room; a joke twenty seconds later stings
 *   revelation ×1.4     a twist needs a beat to land before the next remark
 *   scare      ×1       already muted upstream — see `SCENE_FACTOR`
 *   busy       +30 s    the player pressed a key within 8 s: reading, not listening
 *   long line  +4 s/10  a 40-character line takes longer to read than "嗯"
 *
 * Multiplication happens before the additions on purpose: the scene factor
 * scales the base window, while the busy bonus and the reading time are real
 * seconds that should not be doubled by an emotional scene as well.
 *
 * @param {object} [input]
 * @param {string} [input.sceneKind] 'dialogue' | 'emotional' | 'revelation' | 'scare'
 * @param {number} [input.playerBusyAt] epoch ms of the player's last input, 0 = unknown
 * @param {number} [input.now] epoch ms of "now"
 * @param {number} [input.lastLineChars] visible characters of the line being answered
 * @param {() => number} [input.random] 0–1 draw, injectable so a replay is deterministic
 * @returns {{ gapMs: number, reason: string }} the gap and a short audit tag
 */
export function nextGapMs({
  sceneKind = 'dialogue',
  playerBusyAt = 0,
  now = 0,
  lastLineChars = 0,
  random = Math.random,
} = {}) {
  return nextGapMsFromConfig({ sceneKind, playerBusyAt, now, lastLineChars, random })
}

/**
 * `nextGapMs` with the base window coming from configuration.
 *
 * `banterEverySec` became a single number because a fixed timer only needed a
 * point; an adaptive rhythm needs a window, and the user's "minimum gap between
 * two beats" knob still has to mean something. `baseSec`/`maxSec` are that
 * window's edges, in seconds. When the upper edge falls below the lower one the
 * upper edge is raised to it, not the other way round: `baseSec` is the "never
 * sooner than" promise, and honouring a mis-typed `maxSec` would break it.
 *
 * The [45 s, 300 s] clamp stays hard. Configuration may move the window inside
 * it, not remove the floor — a zero gap turns every beat into chatter — or the
 * ceiling, which keeps the companion from disappearing for the rest of the scene.
 *
 * @param {object} [input]
 * @param {number} [input.baseSec] lower edge of the base window, in seconds; 0 or a non-number means unset (default 75)
 * @param {number} [input.maxSec] upper edge of the base window, in seconds; 0 or a non-number means unset (default 130)
 * @param {string} [input.sceneKind] passed through to `nextGapMs`
 * @param {number} [input.playerBusyAt] passed through to `nextGapMs`
 * @param {number} [input.now] passed through to `nextGapMs`
 * @param {number} [input.lastLineChars] passed through to `nextGapMs`
 * @param {() => number} [input.random] passed through to `nextGapMs`
 * @returns {{ gapMs: number, reason: string }}
 */
export function nextGapMsFromConfig({
  sceneKind = 'dialogue',
  playerBusyAt = 0,
  now = 0,
  lastLineChars = 0,
  random = Math.random,
  baseSec = CADENCE_BASE_SEC,
  maxSec = CADENCE_BASE_MAX_SEC,
} = {}) {
  const lowSec = windowSec(baseSec, CADENCE_BASE_SEC)
  let highSec = windowSec(maxSec, CADENCE_BASE_MAX_SEC)
  // 上沿低于下沿时抬高上沿，不压低它：baseSec 是「最少隔多久」的承诺，
  // 迁就写错的 maxSec 会让伴读比玩家允许的更早开口（窗口塌成一个点也好过违约）。
  if (highSec < lowSec) highSec = lowSec

  const draw = typeof random === 'function' ? random : Math.random
  const unit = drawUnit(Number(draw()))
  const baseMs = lowSec * 1000 + (highSec - lowSec) * 1000 * unit

  const kind = String(sceneKind === undefined || sceneKind === null ? 'dialogue' : sceneKind).trim().toLowerCase()
  const factor = Object.hasOwn(SCENE_FACTOR, kind) ? SCENE_FACTOR[kind] : 1

  // playerBusyAt=0 表示「没有记录」，不能当成刚操作过：刚开局的 now 只有几秒，
  // 把「不知道」当「刚操作」会让整局第一次吐槽永远晚 30 秒。
  // 用绝对值是因为跨进程取到的时间戳可能比本进程快几秒，差几秒仍算「刚操作过」。
  const busyAt = Number(playerBusyAt)
  const at = Number(now)
  const playerJustActed = Number.isFinite(busyAt) && busyAt > 0 && Number.isFinite(at) && Math.abs(at - busyAt) < BUSY_WINDOW_MS

  const chars = Math.max(0, Math.floor(Number(lastLineChars) || 0))
  const longLineMs = Math.min(LONG_LINE_BONUS_MAX_MS, Math.floor(chars / LONG_LINE_UNIT_CHARS) * LONG_LINE_UNIT_MS)

  // 先乘后加：场景系数放大的是基础等待；玩家的 30 秒和读长句的 4 秒是真实时间，
  // 不该被情绪段再翻一次倍。
  const raw = baseMs * factor + (playerJustActed ? BUSY_BONUS_MS : 0) + longLineMs

  // 日志里只报一个短标签：单个原因给具体标签，叠在一起只说 combo，不编造组合名。
  // scare 按 ×1 处理，所以它只落在 base 上，标签表里没有单独的 scare。
  const tags = []
  if (factor !== 1) tags.push(kind)
  if (playerJustActed) tags.push('busy')
  if (longLineMs > 0) tags.push('long-line')
  const reason = tags.length === 0 ? 'base' : tags.length === 1 ? tags[0] : 'combo'

  // 上下限写死：配置只能挪窗口，不能把下限调到 0（变成话痨），也不能把上限拖到十分钟。
  const gapMs = Math.round(Math.min(CADENCE_MAX_MS, Math.max(CADENCE_MIN_MS, raw)))

  return { gapMs, reason }
}
