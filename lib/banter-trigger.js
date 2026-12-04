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
