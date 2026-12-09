/**
 * Text/line-driven wake scoring for the companion.
 *
 * Why this module exists: the watch wake is driven by the *picture*. A
 * role-playing game tells its most important beats with a static background and a
 * text box, so the picture never changes enough to wake anybody — the
 * 2026-12-07 《星期一》 session went 89 seconds without a frame while a character
 * confessed and said goodbye on screen. The subtitle OCR, the clue scan and ASR
 * had every one of those lines, but nothing read them to decide "is this worth
 * interrupting the player for".
 *
 * This module is that decision, as a pure function: a 0–100 information score
 * plus hard filters, so the same input always decides the same way and the
 * bench/replay can verify a real session offline.
 *
 * Scoring is deliberately additive and coarse. It answers "would a person want
 * this line pointed out?" — not "what does the line mean". The caller owns
 * rate limits, de-duplication and quota; nothing here touches I/O.
 *
 * @module dsh-game-companion/lib/text-wake
 */

import { extractClues } from './clue-extract.js'
import { extractNarrativeClues } from './narrative-clue.js'
import { isNoiseLine } from './banter-trigger.js'
import { isCreditsText, isMenuText } from './scene-style.js'
import { isFormatNoise, isHostUi } from './text-filters.js'

/** Defaults for the new configuration fields; the schema mirrors these numbers. */
export const TEXT_WAKE_DEFAULTS = Object.freeze({
  minScore: 45,
  gapSec: 30,
  maxPer10Min: 6,
  staticSec: 20,
  dedupeSec: 180,
  clusterSec: 20,
  kinds: 'ocr,clue,asr',
  /**
   * Tiered weights for the three "someone is talking *at* me" beats. The
   * 2026-12-08 《扭曲的脸》 review measured a plain question at 18 points against a
   * 45 threshold, so a streamer asking "这怎么回事？" could never wake the
   * companion on its own. These are page-adjustable.
   */
  questionScore: 25,
  surpriseScore: 20,
  selfAskScore: 30,
  /** A question/surprise may jump the normal wake gap; this is its own floor. */
  urgentBypass: true,
  urgentMinGapSec: 8,
  /**
   * The score an urgent beat needs. Its own weights are 20–30, so holding it to
   * the normal 45 would make "疑问 +25" unreachable by construction: the weight
   * and the floor have to move together.
   */
  urgentMinScore: 25,
})

/** How many characters a candidate must carry to be considered at all. */
const MIN_EFFECTIVE_CHARS = 4

/**
 * Host/browser chrome that is not story text. The bilibili page copies every
 * scan on the 2026-12-07 run: title tabs, the uploader name, a login prompt and
 * the URL were all stored as "clues". A wake must never be built from those.
 */
const CHROME_RE = /bilibili|pilokio|哔哩|验证你的身份|个人空间|https?:\/\/|BV[0-9A-Za-z]{8,}|【[^】]{0,20}】|已关闭弹幕|发送|倍速|全屏|弹幕设置|字幕设置|首页|番剧|会员购|下载客户端|未经作者授权|禁止转载|游戏中心|漫画赛事|投稿|热门推荐|人正在看/i

/** A line that is only a bare number or timecode is a counter, not dialogue. */
const BARE_NUMBER_RE = /^[\s\d:./%+\-—－:：,，、|]+$/

/** Ending / credits / failure cards: always worth one notice, regardless of score. */
const BOUNDARY_RE = /(game\s*over|游戏结束|全结局|通关|通关画面|制作名单|制作者|制作组|staff|credits|结局|the\s*end|true\s*end)/i

/**
 * Strong story vocabulary. The score counts *distinct words* (not matches):
 * one "死" is a word, three different words is a scene.
 */
const STORY_WORD_RE = /(死|杀|上吊|自尽|遗弃|尸体|葬礼|墓|亡|牺牲|血|再见|告别|道谢|保重|永别|离开这个世界|来生|抛弃|孤单|寂寞|孤独|害怕|痛苦|哭|对不起|原谅|恨|想念|等了|一个人|没人|谁都没有|孩子|女儿|儿子|宝宝|怀孕|原来|其实|我是|真名|身份|曾经|以前|秘密|真相|不能|必须|禁止|规则|顺序|只有|否则|千万|记住|遗书|遗言|日记|镜子|钥匙|密码|机关|锁|信件|照片|地图|笔记)/g


/** "I love you□" style text tables: many short tokens on one line. */
const TOKEN_SPLIT_RE = /[\s,，、/|·・;；]+/u

/**
 * A line that asks something.
 *
 * A question mark is decisive. Without one, only the interrogative *patterns*
 * count — a bare 什么/谁/哪里 is ordinary dialogue ("什么都没有"), and treating
 * those as questions is what made every third line look like a question.
 */
const QUESTION_RE = /[?？]|是不是|为什么|怎么会|怎么那么|怎么还|难道|莫非|该不会|能不能|可不可以|有没有(人|什么)|你说(呢|吧)|对吧|对吧？/

/** Surprise, fright or disbelief in the speaker's own words. */
const SURPRISE_RE = /卧槽|我去|天哪|天啊|不是吧|不会吧|居然|竟然|怎么可能|我的天|吓(死|一跳|人)|好可怕|太可怕|怎么会|不对劲|怪怪的|糟糕|完了/

/** Thinking out loud: the speaker asks and answers themself in one breath. */
const SELF_ASK_RE = /等等|不对|难道|该不会|莫非|也就是说|所以(说)?|原来|换言之/

/**
 * Which of the three "talking at me" beats does this line carry?
 *
 * Pure so the page weights and the bench can be reasoned about separately. A
 * self-ask is a question plus a second thought in the same line — the streamer
 * working something out loud, which is the moment a companion is most wanted.
 *
 * @param {string} text
 * @returns {{question: boolean, surprise: boolean, selfAsk: boolean}}
 */
export function classifyTextWake(text) {
  const value = String(text === undefined || text === null ? '' : text)
  const question = QUESTION_RE.test(value)
  const surprise = SURPRISE_RE.test(value)
  // Two question marks, or a question that then answers itself.
  const selfAsk = question && (SELF_ASK_RE.test(value) || (value.match(/[?？]/g) || []).length >= 2)
  return { question, surprise, selfAsk }
}

/** Normalize one line for the de-dupe key: no punctuation, no case, no width. */
export function normalizeTextWakeLine(text) {
  return String(text === undefined || text === null ? '' : text)
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[\s\u3000]+/g, '')
    .replace(/[，。！？、；：,.!?;:""''「」『』（）()【】\[\]…—\-~·]/g, '')
    .slice(0, 160)
}

/**
 * How much of a line is real content (CJK or alphanumeric), used by the filters.
 * @param {string} text
 * @returns {number}
 */
export function effectiveChars(text) {
  const value = String(text || '')
  const cjk = (value.match(/[\u4e00-\u9fff]/g) || []).length
  const word = (value.match(/[0-9A-Za-z]/g) || []).length
  return cjk + word
}

/**
 * How many distinct story words the line carries, capped at 3.
 * @param {string} text
 * @returns {number}
 */
export function storyHits(text) {
  const value = String(text || '')
  const seen = new Set()
  for (const match of value.matchAll(STORY_WORD_RE)) {
    seen.add(match[0])
    if (seen.size >= 3) return 3
  }
  return seen.size
}

/**
 * Score one text candidate.
 *
 * @param {object} input
 * @param {string} input.text the line as read
 * @param {'ocr'|'clue'|'asr'} [input.source]
 * @param {number} [input.confidence] OCR/ASR confidence 0–1
 * @param {string} [input.emotion] ASR emotion tag ('fear', 'sad', 'cry' …)
 * @param {boolean} [input.insideVideo] clue-region flag; false means outside the player
 * @param {boolean} [input.lowConfidence] ASR marked the transcript unusable as a fact
 * @param {object} [input.weights] page overrides for the tiered "talking at me" weights
 * @returns {{score: number, parts: Object<string, number>, skip: string, boundary: boolean, urgent: boolean, beats: object}}
 */
export function scoreTextWake({ text = '', source = 'ocr', confidence = 1, emotion = '', insideVideo = true, lowConfidence = false, weights = {} } = {}) {
  const value = String(text === undefined || text === null ? '' : text).trim()
  const parts = {}
  const weight = (name) => {
    const raw = Number(weights[name])
    return Number.isFinite(raw) ? Math.max(0, Math.min(80, raw)) : TEXT_WAKE_DEFAULTS[name]
  }
  const done = (score, skip = '', boundary = false, urgent = false, beats = {}) => ({
    score: Math.max(0, Math.min(100, Math.round(score))),
    parts,
    skip,
    boundary,
    urgent,
    beats,
  })
  if (value === '') return done(0, 'empty')
  // A low-confidence transcript may still be shown as context, but never as a
  // reason to wake: it is exactly the "invented line out of music" case.
  if (lowConfidence === true) return done(0, 'low-confidence')
  if (Number.isFinite(Number(confidence)) && Number(confidence) < 0.5) return done(0, 'low-confidence')
  if (source === 'clue' && insideVideo === false) return done(0, 'outside-video')

  // Boundary cards outrank everything else, including the "too short" filter:
  // an ending card, the credits or a GAME OVER is the one moment the companion
  // must not miss even though the picture barely moved.
  if (BOUNDARY_RE.test(value) || isCreditsText(value)) {
    parts.boundary = 100
    return done(100, '', true)
  }

  if (effectiveChars(value) < MIN_EFFECTIVE_CHARS) return done(0, 'too-short')
  if (BARE_NUMBER_RE.test(value)) return done(0, 'number-only')
  if (isHostUi(value) || isFormatNoise(value) || isNoiseLine(value)) return done(0, 'noise')
  if (CHROME_RE.test(value)) return done(0, 'chrome')
  if (isMenuText(value)) return done(0, 'menu')

  let score = 0

  // 1. Structured clues (numbers, dates, roman numerals, colours, directions…).
  const clues = extractClues(value, { max: 8 })
  const kinds = new Set(clues.map((clue) => clue.kind))
  if (kinds.size >= 3) { score += 30; parts.clues = 30 } else if (kinds.size === 2) { score += 22; parts.clues = 22 } else if (kinds.size === 1) { score += 12; parts.clues = 12 }

  // 2. A full row of short tokens — a cipher/table line such as
  //    「一 二 三 四 五 爱 七 八 九」 or 「我爱你□」.
  const tokens = value.split(TOKEN_SPLIT_RE).filter((token) => token !== '')
  if (tokens.length >= 5 && tokens.every((token) => [...token].length <= 2) && new Set(tokens).size >= 3) {
    const row = tokens.length >= 7 ? 45 : 40
    score += row
    parts.row = row
  }

  // 3. Narrative clues the puzzle layer already trusts (death, identity, rules…).
  if (extractNarrativeClues(value).length > 0) { score += 25; parts.narrative = 25 }

  // 4. Story vocabulary, counted by distinct word so one word cannot carry a line.
  const hits = storyHits(value)
  if (hits >= 3) { score += 38; parts.story = 38 } else if (hits === 2) { score += 30; parts.story = 30 } else if (hits === 1) { score += 18; parts.story = 18 }

  // 5. A question is usually a beat the player should answer.
  const beats = classifyTextWake(value)
  const questionWeight = weight('questionScore')
  if (beats.question && questionWeight > 0) { score += questionWeight; parts.question = questionWeight }

  // 6. Emotion from the acoustic tagger, or a line written as a cry. A line the
  //    speaker is openly startled by outranks a merely sad one: it is happening
  //    now, and the companion is meant to react to it.
  const emotionText = String(emotion || '').toLowerCase()
  const surpriseWeight = weight('surpriseScore')
  if (beats.surprise || ['fear', 'surprise', 'anger'].includes(emotionText)) {
    if (surpriseWeight > 0) { score += surpriseWeight; parts.surprise = surpriseWeight }
  } else if (['sad', 'cry'].includes(emotionText)) {
    score += 10
    parts.emotion = 10
  }

  // 7. Thinking out loud: ask + answer in one line is the strongest "talk to me"
  //    signal available from text alone.
  const selfAskWeight = weight('selfAskScore')
  if (beats.selfAsk && selfAskWeight > 0) { score += selfAskWeight; parts.selfAsk = selfAskWeight }

  // 8. A complete sentence (not a fragment of a menu or a label).
  if (effectiveChars(value) >= 12) { score += 8; parts.long = 8 }

  // These may jump the normal wake gap (see evaluateTextWakes): they are
  // momentary events, and waiting 30 seconds makes the answer wrong, not late.
  // A fear/surprise tag from the acoustic model counts as one of them: the words
  // can be calm while the voice is not.
  const startled = ['fear', 'surprise', 'anger'].includes(emotionText)
  const urgent = beats.selfAsk || beats.surprise || beats.question || startled
  return done(score, '', false, urgent, beats)
}

/**
 * De-dupe key for a line: two OCR readings of the same subtitle collapse here.
 * @param {string} text
 * @returns {string}
 */
export function textWakeDedupeKey(text) {
  return normalizeTextWakeLine(text)
}

/**
 * Merge candidates that landed within one beat into the lines of a single wake.
 *
 * Newest last, oldest dropped first, and adjacent near-duplicates removed so a
 * subtitle that was re-read three times is one line.
 *
 * @param {{text: string, at?: number}[]} lines
 * @param {object} [options]
 * @param {number} [options.maxLines]
 * @param {number} [options.maxChars]
 * @returns {{text: string, at?: number}[]}
 */
export function mergeTextWakeLines(lines, { maxLines = 5, maxChars = 480 } = {}) {
  const list = Array.isArray(lines) ? lines.filter((line) => line && String(line.text || '').trim() !== '') : []
  const out = []
  for (const line of list) {
    const text = String(line.text).trim().slice(0, 80)
    const previous = out.length > 0 ? out[out.length - 1] : null
    if (previous !== null) {
      const same = normalizeTextWakeLine(previous.text) === normalizeTextWakeLine(text)
      if (same) continue
    }
    out.push({ ...line, text })
  }
  let kept = out.slice(-Math.max(1, Math.round(Number(maxLines) || 5)))
  let total = kept.reduce((sum, line) => sum + line.text.length + 1, 0)
  while (kept.length > 1 && total > maxChars) {
    const dropped = kept.shift()
    total -= dropped.text.length + 1
  }
  return kept
}

/**
 * Build the wake prompt for a merged beat.
 *
 * The shape is a data prefix plus one short instruction: the companion contract
 * (one sentence, the 🐟 marker, no narration) is appended by the caller's prompt
 * assembly, exactly like a picture wake.
 *
 * @param {{text: string, at?: number}[]} lines
 * @param {object} [options]
 * @param {(at: number) => string} [options.clock] timestamp formatter
 * @param {'ocr'|'clue'|'asr'|''} [options.source]
 * @returns {{text: string, lines: number}}
 */
export function composeTextWake({ lines = [], clock = (at) => String(at), source = '', boundary = false } = {}) {
  const merged = mergeTextWakeLines(lines)
  if (merged.length === 0) return { text: '', lines: 0 }
  const stamps = merged.map((line) => Number(line.at) || 0).filter((at) => at > 0)
  const from = stamps.length > 0 ? clock(Math.min(...stamps)) : ''
  const to = stamps.length > 0 ? clock(Math.max(...stamps)) : ''
  const range = from === '' ? '' : from === to ? from : from + '–' + to
  const head = '[字幕新信息]' + (range === '' ? '' : ' ' + range) + '（共 ' + merged.length + ' 句）'
  const body = merged.map((line) => '- ' + (source === 'asr' ? '听到：' : '') + line.text).join('\n')
  const tail = boundary === true
    ? '\n（这一局到结局/制作名单了：说一句定性或告别，并接回前面的一句话或伏笔；值得说就以 🐟 开头。）'
    : '\n（有想接的话，只回一句 8–20 字的反应；情绪段轻声，不复述、不解释、不剧透后续。朋友正聊得自然，或只有一段听写反复同一句，都可以只回「无」。值得说就以 🐟 开头。）'
  return { text: head + '\n' + body + tail, lines: merged.length }
}
