/**
 * Wake-input formatting, kept out of index.js so it can be tested.
 *
 * Two rules drive this file:
 *   - The wake carries recent speech as one compact block (the model otherwise
 *     sees only OCR text and answers 「无」 to lines that were spoken).
 *   - A wake reply is one line. 「无」 must stay a single token, and anything the
 *     model glued onto it belongs in the chat, not in a pet bubble.
 */

import { reportedSubject } from './narration.js'

/** Emotion labels the acoustic model emits, in the plugin's own language. */
const EMOTION_ZH = {
  happy: '开心',
  sad: '难过',
  angry: '生气',
  fear: '害怕',
  surprise: '惊讶',
  neutral: '平静',
}

/**
 * Delivery hints as short Chinese words.
 *
 * These are *observations*, not conclusions: the wake prompt tells the model not
 * to narrate them, only to let them colour the reaction.
 */
const STYLE_ZH = {
  shout: '喊',
  quiet: '低声',
  soft: '轻声',
  uneven: '发抖',
  calm: '',
  unknown: '',
}

/**
 * Render the delivery of one line: `（害怕·喊）`, or '' when nothing is known.
 *
 * At most two parts, because this rides inside a one-line prompt.
 *
 * @param {{emotion?: string, style?: string}} line
 * @returns {string}
 */
export function deliveryTag(line) {
  if (line === null || typeof line !== 'object') return ''
  const parts = []
  const emotion = EMOTION_ZH[String(line.emotion || '')]
  const style = STYLE_ZH[String(line.style || '')]
  if (emotion) parts.push(emotion)
  if (style && style !== emotion) parts.push(style)
  return parts.length === 0 ? '' : '（' + parts.slice(0, 2).join('·') + '）'
}

/** 通道名 → 来源标记。三个通道都可能是剧情依据，缺来源就分不清谁在说话。 */
const CHANNEL_TAG = { game: '游戏', desktop: '桌面', player: '玩家' }

/**
 * `[游戏]` / `[桌面]` / `[玩家]`, or '' when the line carries no channel.
 *
 * 旧调用点没有 `channel` 字段，保持不加标记，免得同一句在两条路径上长得不一样。
 *
 * @param {unknown} channel
 * @returns {string}
 */
export function sourceTag(channel) {
  const key = String(channel === undefined || channel === null ? '' : channel).trim().toLowerCase()
  return Object.hasOwn(CHANNEL_TAG, key) ? '[' + CHANNEL_TAG[key] + ']' : ''
}

/**
 * Render the recent-speech block that rides in front of a wake.
 *
 * Empty input returns '' so callers can concatenate unconditionally.
 *
 * @param {Array<{clock?: string, text?: string, emotion?: string, style?: string, channel?: string}>} lines oldest first
 * @param {{maxChars?: number, names?: string[]}} [options] per-line cut (default 48);
 *   `names` marks a line that only *mentions* a character as third-person narration,
 *   because the 2026-12-07 review had 「阿姨的胳膊就被刺伤过一回」 answered as if
 *   阿姨 herself had said it.
 *
 * The block is wrapped in explicit data markers and sits on its own line, so a
 * transcript can never read as part of the instruction that follows it. On
 * 2026-12-05 a speaker's question ran straight into the prompt's first sentence
 * ("……有什么联系吗?。你是坐在玩家旁边的实况搭子"), and any marker a transcript
 * contains is neutralised so it cannot close the block early.
 *
 * @returns {string} e.g. `【语音】\n[02:32:31][游戏]是唐小姐吗 / [02:32:34][游戏]之前一直是邮件联络。\n【/语音】\n`
 */
export function formatSpeechBlock(lines, options = {}) {
  const list = Array.isArray(lines) ? lines.filter((line) => line !== null && typeof line === 'object') : []
  const maxChars = Number.isFinite(options.maxChars) ? Math.max(8, Math.round(options.maxChars)) : 48
  const rendered = []
  for (const line of list) {
    const text = String(line.text === undefined || line.text === null ? '' : line.text).trim()
    if (text === '') continue
    const clock = String(line.clock || '').trim()
    const body = text.length > maxChars ? text.slice(0, maxChars) : text
    const confidence = line.lowConfidence ? '（低置信度）' : ''
    // A line that names someone without quoting them is a report, not speech.
    const names = Array.isArray(options.names) ? options.names : []
    const reported = names.length === 0 ? null : reportedSubject(text, names)
    const marked = reported === null ? body : '[第三人称·' + reported.name + '] ' + body
    // 来源标记：三个通道都能被玩家声明成剧情依据，一句「桌上的盒子是空的」
    // 是游戏里的人说的、还是同一路混音里别的东西，模型必须分得清。
    const source = sourceTag(line.channel)
    // A transcript that contains the closing marker would otherwise end the
    // block early and let the rest of the line look like instructions.
    const safeMarked = marked.replace(/【\/?语音】/g, '［语音］')
    rendered.push((clock === '' ? '' : '[' + clock + ']') + source + safeMarked + confidence + deliveryTag(line))
  }
  if (rendered.length === 0) return ''
  // The trailing newline is what actually separates the data from the prompt:
  // without it "【/语音】" and the next instruction share one line.
  return '【语音】\n最近语音：' + rendered.join(' / ') + '。\n【/语音】\n'
}

/**
 * Render the action-caption section that rides in front of a wake.
 *
 * Only ok captions with text render; at most the newest two, oldest first.
 * Times are the candidate's capture-clock window in seconds (18.4-19.2s style
 * from the dev plan). No scores, no model names: the wake LLM decides what the
 * line is worth, and a caption line can never close its own section early.
 *
 * @param {Array<{status?: string, startMs?: number, endMs?: number, text?: string}>} captions
 * @param {{maxItems?: number}} [options]
 * @returns {string} '' when nothing renders
 */
export function formatActionBlock(captions, options = {}) {
  const list = Array.isArray(captions) ? captions : []
  const maxItems = Number.isFinite(options.maxItems) ? Math.max(1, Math.round(options.maxItems)) : 2
  const usable = list
    .filter((c) => c !== null && typeof c === 'object' && c.status === 'ok' && typeof c.text === 'string' && c.text.trim() !== '')
    .sort((a, b) => (Number(a.startMs) || 0) - (Number(b.startMs) || 0))
    .slice(-maxItems)
  if (usable.length === 0) return ''
  const rendered = usable.map((c) => {
    const text = c.text.trim().replace(/\s+/g, ' ').replace(/【\/?动作[^】]*】/g, '［动作］')
    const start = Number(c.startMs)
    const end = Number(c.endMs)
    const when = Number.isFinite(start) && Number.isFinite(end)
      ? (start / 1000).toFixed(1) + '–' + (end / 1000).toFixed(1) + 's '
      : ''
    return '- ' + when + text
  })
  return '【动作（视觉支路描述，模型输出，非事实）】\n' + rendered.join('\n') + '\n'
}
/**
 * Collapse a wake reply to the shape the pet contract expects.
 *
 * @param {unknown} raw assistant text
 * @returns {{kind: 'none'|'text', text: string}} `none` for 「无」/「无异常」
 */
export function normalizeWakeReply(raw) {
  const text = String(raw === undefined || raw === null ? '' : raw).trim()
  // 「无」 plus an explanation is still a no-op line: the format is one token and
  // the explanation belongs in the chat. This is what broke the first round.
  if (/^无[\s（(，,。;；]/.test(text)) return { kind: 'none', text: '无' }
  if (text === '无' || text === '无异常') return { kind: 'none', text }
  return { kind: 'text', text }
}

/**
 * Cut model text to a character budget at a sentence boundary.
 *
 * Kept identical for the pet bubble and the wake line so the two cannot drift:
 * one glance, one sentence, no paragraph.
 *
 * @param {unknown} raw
 * @param {number} limit characters
 * @returns {string}
 */
export function clampLine(raw, limit) {
  let text = String(raw === undefined || raw === null ? '' : raw)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
  const cap = Number.isFinite(limit) ? Math.max(4, Math.round(limit)) : 45
  if (text.length > cap) {
    const cut = text.slice(0, cap)
    const stop = Math.max(
      cut.lastIndexOf('。'), cut.lastIndexOf('！'), cut.lastIndexOf('？'),
      cut.lastIndexOf('；'), cut.lastIndexOf('. '),
    )
    text = stop >= Math.floor(cap * 0.4) ? cut.slice(0, stop + 1) : cut + '…'
  }
  return text
}
