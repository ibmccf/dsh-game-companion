/** Provenance gate for the puzzle evidence channel; does not classify dialogue. */
import { calendarDateSpans, extractClues } from './clue-extract.js'
import { extractNarrativeClues } from './narrative-clue.js'

// Exact signatures of the host's prompt/settings, not broad words such as
// “记忆”, “桌宠”, “Unity”, or “唤醒” that can belong to a real game.
const HOST_PROMPT = /^(?:[【\[]\s*解谜扩展\s*[·・:：]|你是坐在玩家旁边的看剧搭子[，,]|数字\s*[/／]\s*符号\s*[/／]\s*日期\s*[/／]\s*颜色\s*[/／]\s*方向是线索|本局线索\s*[:：])/u
const HOST_BRAND = /^(?:(?:d[l]?e{1,2}pseek\s*harness|dsh)(?:\s+v?\d+(?:\.\d+)*)?|肥鱼实况)$/iu
const HOST_LABELS = new Map([
  ['插件市场', 'plugins'], ['安装、启用和配置插件1', 'plugin-help'], ['默认工作区', 'workspace'],
  ['default-workspace', 'workspace'], ['新建会话', 'sessions'],
  ['自动化任务', 'tasks'], ['桌宠配置', 'pet'], ['清空记忆陪我看', 'memory'],
  ['唤醒提示词', 'wake-prompt'], ['使用自定义唤醒提示词', 'wake-prompt'],
  ['最短提醒间隔(秒)', 'wake-settings'], ['变化阈值', 'capture-settings'],
  ['采样间隔', 'capture-settings'], ['识别引擎', 'capture-settings'],
])
const HOST_COUNTER = /^\d+\s*轮\s*\d+\s*步(?:\s*[·・|]\s*\d+(?:\.\d+)?\s*tok\s*\/\s*s)?$/iu

// Full-line host chrome that is never game text, even when it is the only OCR
// line in the frame. The 2026-12-05 review found the balance/reset pair and the
// Bilibili growth timer contributing date/number clues (`2026/12/6`, `0573`,
// `34 / 33`), and the capture device name being treated as ordinary prose.
const HOST_UI_LINE = /^(?:余额(?:\s*[¥￥]\s*\d+(?:\.\d+)?)?|重置\s*[:：]\s*\d{4}\/\d{1,2}\/\d{1,2}\s*\d{1,2}:\d{2}:\d{2}|(?:周末时段|工作日|全谷价).*(?:全谷价|进入高峰|小时)|.*小时\s*\d+\s*分后进入高峰|采集中.*(?:Steam Streaming Speakers|Loopback\]?)|好友列表|个性装扮|同城交友)$/u

// Self-describing chrome, still recognizable if OCR returned a line fragment.
const UNITY_VERSION = /(?:^|\s[-–—|]\s)Unity\s+\d{4}\.\d+\.\d+(?:[abfp]\d+(?:c\d+)?)?(?:\s+(?:Personal|Professional|Pro|Student|Enterprise))?(?:\s*<\s*(?:DX\s*\d+|DirectX\s*\d+)\s*>)?$/iu
const ENGINE_BUILD = /^\d{4}\.\d+\.\d+[abfp]\d+(?:c\d+)?(?:\s+(?:Personal|Professional|Pro|Student|Enterprise))?(?:\s*<\s*DX\s*\d+\s*>)?$/iu
const PLATFORM_LIST = /^(?:Windows,\s*Mac,\s*Linux|<\s*(?:DX\s*\d+|DirectX\s*\d+)\s*>)$/iu
const PLAYER_CHROME = /^(?:\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?)(?:\s*\/\s*\d{1,2}\s*:\s*\d{2}(?:\s*:\s*\d{2})?)?$|^(?:2160P|1080P|720P|4K)(?:\s*(?:高清|超清|HDR))?$|^\d+\s*人正在看$/iu

const normalize = (value) => String(value ?? '').normalize('NFKC').replace(/\s+/gu, ' ').trim()

/** Decide whether a standalone short number warrants an automatic notice. */
export function shortNumberNoticeAllowed(values, { region, processName, insideVideo } = {}) {
  if (!/^\d{1,2}$/u.test(normalize(values))) return true
  if (['host', 'title', 'titlebar', 'player-chrome'].includes(region)) return false
  const browser = /^(?:msedge|chrome|chromium|firefox|brave|vivaldi|opera|iexplore|safari)(?:\.exe)?$/iu.test(processName || '')
  // A browser capture can include counters and controls. With no verified
  // player crop, keep the evidence for review but don't announce the number.
  return !browser || insideVideo === true
}

/** Detect corroborated host chrome using OCR text from one capture only. */
export function hasClueHostChrome(lines = []) {
  const groups = new Set()
  let brand = false
  let prompt = false
  for (const item of lines) {
    const text = normalize(typeof item === 'string' ? item : item?.text)
    brand ||= HOST_BRAND.test(text)
    prompt ||= HOST_PROMPT.test(text)
    const group = HOST_LABELS.get(text)
    if (group) groups.add(group)
  }
  return (groups.size >= 3 || ((brand || prompt) && groups.size >= 1))
}

function isKnownWindowTitle(line, windowTitle, wide) {
  if (UNITY_VERSION.test(line) || ENGINE_BUILD.test(line) || PLATFORM_LIST.test(line)) return true
  const title = normalize(windowTitle)
  // Exact or chrome-stripped equality only; never drop a clue because its
  // digits are somewhere inside the title (e.g. a door number of `2413`).
  return wide && title.length >= 12 && /[^\d]/u.test(title) && line.toLowerCase() === title.toLowerCase()
}

/**
 * Decide before evidence/log/enqueue. `frameLines` must be from the same image;
 * pass `hostFrame` if the caller already established the source or classified
 * the same image. `region: 'title'|'titlebar'|'host'` represents a positively
 * identified chrome strip, not simply text near the top of a game.
 *
 * Ordinary scan prose can still be kept as unstructured evidence. The caller
 * must not treat an eligible line with `clues: []` as a fresh structured clue.
 */
export function clueEligibility(text, {
  source = 'scan', captureMode, region, windowTitle, hostFrame = false, frameLines = [],
} = {}) {
  const raw = String(text ?? '')
  const line = normalize(raw)
  const reject = (reason) => ({ eligible: false, reason, clues: [] })
  const accept = (reason, clues = []) => ({ eligible: true, reason, clues })
  if (line === '') return reject('empty')
  const visual = source !== 'asr'
  const wide = visual && (captureMode === 'screen' || region === 'full' || region === 'clue')
  if (visual && (region === 'host' || hostFrame || hasClueHostChrome(frameLines)
    || HOST_PROMPT.test(line) || HOST_BRAND.test(line) || HOST_LABELS.has(line) || HOST_COUNTER.test(line) || HOST_UI_LINE.test(line))) return reject('host-chrome')
  if (visual && (region === 'title' || region === 'titlebar' || isKnownWindowTitle(line, windowTitle, wide))) return reject('window-title')
  if (wide && PLAYER_CHROME.test(line)) return reject('player-chrome')

  const clues = visual ? extractClues(raw) : []
  if (clues.length > 0) return accept('structured', clues)
  if (visual && calendarDateSpans(raw).some(({ valid }) => !valid)) return reject('invalid-date')
  if (extractNarrativeClues(line).length > 0) return accept('narrative')
  if (source === 'scan' && /\p{L}/u.test(line)) return accept('scan-text')
  return reject('not-clue')
}
