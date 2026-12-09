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
const browserProcess = /^(?:msedge|chrome|chromium|firefox|brave|vivaldi|opera|iexplore|safari)(?:\.exe)?$/iu
const outsideRegions = new Map([
  ['host', 'host-chrome'], ['title', 'window-title'], ['titlebar', 'window-title'],
  ['browser', 'browser-chrome'], ['browser-chrome', 'browser-chrome'], ['address-bar', 'address-bar'],
  ['player-chrome', 'player-chrome'], ['outside-video', 'outside-video'],
])
const browserChrome = /^(?:新建标签页|在地址栏中搜索|搜索或输入网址|输入网址或搜索|new tab|search or type a url|search google or type a url)$/iu
const videoAddress = /^(?:(?:https?:\/\/)?(?:(?:www\.|m\.)?bilibili\.com\/video\/(?:BV[1-9A-HJ-NP-Za-km-z0-9]{10}|av\d+)|(?:www\.|m\.)?youtube\.com\/(?:watch\?v=|shorts\/)[\w-]{11}|youtu\.be\/[\w-]{11})(?:[/?&#][^\s]*)?)$/iu
const fullAddress = /^(?:https?:\/\/|www\.)[^\s]+$/iu
const videoId = /^(?:BV[1-9A-HJ-NP-Za-km-z0-9]{10}|av\d+)$/iu

/** Positive source identification for an OCR row. Unknown and in-video text remain eligible for review. */
export function clueSourceNoise({ text, source = 'ocr', region, insideVideo, provenance, processName, windowTitle } = {}) {
  if (!['ocr', 'scan', 'clue'].includes(source)) return ''
  const label = typeof provenance === 'string' ? provenance : provenance?.region
  const explicit = outsideRegions.get(label) || outsideRegions.get(region)
  if (insideVideo === true || provenance?.insideVideo === true) return ''
  if (explicit) return explicit
  if (insideVideo === false || provenance?.insideVideo === false) return 'outside-video'
  const line = normalize(text)
  if (!line) return ''
  if (HOST_PROMPT.test(line) || HOST_COUNTER.test(line) || HOST_UI_LINE.test(line)) return 'host-chrome'
  if (UNITY_VERSION.test(line) || ENGINE_BUILD.test(line) || PLATFORM_LIST.test(line)) return 'window-title'
  if (videoAddress.test(line)) return 'video-url'
  const browser = browserProcess.test(processName || '')
  if (browser && fullAddress.test(line)) return 'address-bar'
  if (browser && videoId.test(line)) return 'video-id'
  if (browser && browserChrome.test(line)) return 'browser-chrome'
  if (browser && /(?:[-–—|]\s*)(?:Google Chrome|Microsoft Edge|Mozilla Firefox|Brave|Vivaldi|Opera)$/iu.test(line)
    && line.toLowerCase() === normalize(windowTitle).toLowerCase()) return 'window-title'
  return ''
}

/** Decide whether a standalone short number warrants an automatic notice. */
export function shortNumberNoticeAllowed(values, { region, processName, insideVideo, includeThreeDigits = false } = {}) {
  const short = includeThreeDigits ? /^\d{1,3}$/u : /^\d{1,2}$/u
  if (!short.test(normalize(values))) return true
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
  source = 'scan', captureMode, region, windowTitle, processName, insideVideo, provenance, hostFrame = false, frameLines = [],
} = {}) {
  const raw = String(text ?? '')
  const line = normalize(raw)
  const reject = (reason) => ({ eligible: false, reason, clues: [] })
  const accept = (reason, clues = []) => ({ eligible: true, reason, clues })
  if (line === '') return reject('empty')
  const visual = source !== 'asr'
  const sourceNoise = clueSourceNoise({ text: raw, source, region, windowTitle, processName, insideVideo, provenance })
  if (sourceNoise) return reject(sourceNoise)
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
