#!/usr/bin/env node
/**
 * debrief.mjs — turn one陪看 session into a repeatable debrief folder.
 *
 *   node tools/debrief.mjs --session <session.v4.jsonl.zstd|.jsonl> \
 *     --frames <plugin frames dir> \
 *     --attachments ~/.dsh/attachments/v1/objects \
 *     --out debrief-YYYY-MM-DD-roundN \
 *     [--title "《作品名》"] [--python <python.exe>] [--limit 45]
 *
 * Output (inside --out):
 *   index.html          timeline: prompt, attached frame, reply, raw prompt
 *   data.json           {generatedAt, session, stats, items, frames}
 *   images/NN.png       frames attached to the wakes (from the attachment store)
 *   frames/NN.png       raw sampler frames copied from --frames
 *   frames.json         UTC sampler filenames -> local HH:MM:SS
 *   frames/contact-sheet.png   thumbnails grid (needs python + Pillow)
 *
 * The parser reads the session v4 event stream: `user/message` events whose
 * `data.source.kind === 'game-companion'` are wakes; the assistant text that
 * follows belongs to that wake. System reminders (runtime-context,
 * skill-catalog, time-context, repeat-tool-reminder) must not detach the reply.
 */
import { copyFileSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { homedir } from 'node:os'
import { basename, dirname, extname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import zlib from 'node:zlib'

const HERE = dirname(fileURLToPath(import.meta.url))
// Resolve per machine: nothing user-specific is baked into the repo.
const HOME = homedir()
const DEFAULT_ATTACHMENTS = join(HOME, '.dsh', 'attachments', 'v1', 'objects')
const DEFAULT_PYTHON = join(HOME, '.dsh', 'dsh-runtimes', 'dsh-primary-runtime', 'dependencies', 'python', 'python.exe')
const ZSTD_MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])

const USAGE = `Usage:
  node tools/debrief.mjs --session <session.v4.jsonl.zstd|.jsonl> --out <dir> [options]

Options:
  --session <path>       session log (.jsonl or zstd-compressed .jsonl.zstd)  [required]
  --out <dir>            output folder (created if missing)                   [required]
  --frames <dir>         plugin sampler frames directory (all *.png copied)
  --attachments <dir>    attachment object store (default: ${DEFAULT_ATTACHMENTS})
  --title <text>         title shown in index.html, e.g. "《天香與小百合》"
  --python <path>        python.exe for the contact sheet
                         (fallback: $DSH_PYTHON, then ${DEFAULT_PYTHON})
  --limit <n>            reply length limit counted in stats (default 45)
  --cols <n>             contact sheet columns (default 6)
  --logs <dir>           plugin logs directory (decisions-*.jsonl / evidence-*.jsonl);
                         adds the puzzle dimension: hints, spoiler blocks, suppressions
  --since <time>         only items at/after this time: HH:MM (same day) or ISO
  --until <time>         only items before this time: HH:MM (same day) or ISO
  -h, --help             show this help
`

function fail(message, code = 1) {
  console.error('debrief: ' + message)
  process.exit(code)
}

function parseArgs(argv) {
  const opts = {}
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '-h' || arg === '--help') {
      console.log(USAGE)
      process.exit(0)
    }
    if (!arg.startsWith('--')) fail('unexpected argument: ' + arg + '\n\n' + USAGE, 2)
    const key = arg.slice(2)
    const next = argv[i + 1]
    if (next === undefined || next.startsWith('--')) opts[key] = true
    else { opts[key] = next; i += 1 }
  }
  return opts
}

/** Split a concatenated zstd stream into frames by magic and decompress each. */
function decompressZstdFrames(buffer) {
  const starts = []
  for (let i = 0; i <= buffer.length - 4; i++) {
    if (buffer[i] === 0x28 && buffer[i + 1] === 0xb5 && buffer[i + 2] === 0x2f && buffer[i + 3] === 0xfd) starts.push(i)
  }
  if (starts.length === 0) throw new Error('not a zstd stream (no frame magic found)')
  const chunks = []
  for (let i = 0; i < starts.length; i++) {
    const begin = starts[i]
    const end = i + 1 < starts.length ? starts[i + 1] : buffer.length
    try {
      chunks.push(zlib.zstdDecompressSync(buffer.subarray(begin, end)))
    } catch {
      // A false-positive magic inside a frame can produce a bad slice; fall back
      // to decompressing from this position to the end of the buffer instead.
      try { chunks.push(zlib.zstdDecompressSync(buffer.subarray(begin))) } catch { /* skip */ }
    }
  }
  if (chunks.length === 0) throw new Error('could not decompress any zstd frame')
  return Buffer.concat(chunks)
}

function countJsonLines(text) {
  let n = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try { JSON.parse(line); n += 1 } catch { /* ignore */ }
  }
  return n
}

/** Read the session log, decompressing zstd (single- or multi-frame). */
function readSessionText(path) {
  const buffer = readFileSync(path)
  const byExt = path.toLowerCase().endsWith('.zstd')
  const byMagic = buffer.length >= 4 && buffer[0] === 0x28 && buffer[1] === 0xb5 && buffer[2] === 0x2f && buffer[3] === 0xfd
  if (!byExt && !byMagic) return buffer.toString('utf8')

  // Single-shot first: Node decompresses to the first frame only when the log
  // is a concatenation of independently compressed frames.
  let single = ''
  try { single = zlib.zstdDecompressSync(buffer).toString('utf8') } catch { /* fall through */ }
  const magicCount = (() => {
    let n = 0
    for (let i = 0; i <= buffer.length - 4; i++) {
      if (buffer[i] === 0x28 && buffer[i + 1] === 0xb5 && buffer[i + 2] === 0x2f && buffer[i + 3] === 0xfd) n += 1
    }
    return n
  })()
  const singleLines = countJsonLines(single)
  if (magicCount <= 1 || singleLines > 1) return single
  // Multi-frame log: single-shot only returned the header frame.
  return decompressZstdFrames(buffer).toString('utf8')
}

function loadEvents(path) {
  const text = readSessionText(path)
  const events = []
  let bad = 0
  for (const line of text.split('\n')) {
    if (line.trim() === '') continue
    try { events.push(JSON.parse(line)) } catch { bad += 1 }
  }
  if (events.length === 0) fail('session log has no readable events: ' + path)
  if (bad > 0) console.warn(`debrief: warning: skipped ${bad} unparseable line(s)`)
  return events
}

const clock = (ms) => new Date(ms).toLocaleTimeString('zh-CN', { hour12: false })
const textOf = (event) => (event.data?.content || [])
  .filter((part) => part?.type === 'text')
  .map((part) => String(part.text || '')).join('\n').trim()
const imageOf = (event) => (event.data?.content || []).find((part) => part?.type === 'image')?.attachment || null

const SYSTEM_REMINDERS = new Set(['runtime-context', 'skill-catalog', 'time-context', 'repeat-tool-reminder'])

/** One item per companion turn (wake / hello), with the reply that follows it. */
function buildItems(events) {
  const items = []
  let current = null
  for (const event of events) {
    if (event.type === 'user/message') {
      const sourceKind = String(event.data?.source?.kind || '')
      if (SYSTEM_REMINDERS.has(sourceKind)) continue // must not detach the pending reply
      const prompt = textOf(event)
      const companion = sourceKind === 'game-companion'
      const kind = prompt.includes('肥鱼实况') ? 'wake'
        : prompt === '陪我看' ? 'hello'
          : companion ? 'wake'
            : 'chat'
      if (kind === 'chat') { current = null; continue }
      current = {
        time: Number(event.time) || 0,
        kind,
        prompt,
        image: companion ? imageOf(event) : null,
        reply: '',
        replyParts: [],
      }
      items.push(current)
    } else if (event.type === 'assistant/message' && current) {
      const parts = event.data?.message?.content || event.data?.content || []
      for (const part of parts) {
        if (part?.type === 'text' && String(part.text || '').trim() !== '') current.replyParts.push(String(part.text).trim())
      }
    }
  }
  for (const item of items) item.reply = [...new Set(item.replyParts)].join('\n\n').trim()
  return items
}

/** Prompt text before the model instruction starts. */
const INSTRUCTION_START_RE = /。你是坐在玩家旁边|。前后若出现矛盾|（本条消息已附图|（如果值得说|【解谜扩展|。分析|。请先调用/

function promptContent(prompt) {
  const text = String(prompt === undefined || prompt === null ? '' : prompt)
  const match = INSTRUCTION_START_RE.exec(text)
  return match === null ? text : text.slice(0, match.index)
}

function cleanPromptField(value) {
  const text = String(value === undefined || value === null ? '' : value)
  const match = INSTRUCTION_START_RE.exec(text)
  if (match === null) return text.trim()
  const kept = text.slice(0, match.index)
  // The cut marker usually starts with the period that closed the game line;
  // keep it so the debrief gist still reads as a finished sentence.
  return (match[0].startsWith('。') ? kept + '。' : kept).trim()
}

/** Parse the wake header: 画面变化 / 屏幕文字 / 音频 / 语音 / 响声 / 最近台词. */
export function parseWake(prompt) {
  const clean = promptContent(prompt)
  const bodyMatch = /\[肥鱼实况[^\]]*\]\s*([\s\S]*?)(?:（本条消息已附图|。分析|。请先调用|。你刚说过|$)/.exec(clean)
  const body = bodyMatch ? bodyMatch[1] : clean
  const change = /画面变化\s*([\d.]+)\s*%/.exec(body)
  const screen = /屏幕文字：([^；\n]*)/.exec(body)
  const audio = /音频：([^；\n。]*)/.exec(body)
  const sound = /响声：([^；\n。]*)/.exec(body)
  const directSpeech = /(?:^|；)语音：([^；\n。]*)/.exec(body)
  // Wakes list dialogue as 最近语音：[HH:MM:SS]line / …; banter uses 最近 30 秒的台词.
  const recentSpeech = /最近语音：([\s\S]*?)(?:。你是坐在玩家旁边|。前后若出现矛盾|。你刚说过|（本条消息已附图|$)/.exec(clean)
    || /最近 30 秒的台词（带时间码）：([\s\S]*?)(?:。你刚说过|。前后若出现矛盾|$)/.exec(clean)
  const speech = directSpeech
    ? directSpeech[1].trim()
    : (recentSpeech ? recentSpeech[1].replace(/\s+/g, ' ').trim().slice(0, 240) : '')
  return {
    change: change ? Number(change[1]) : null,
    screen: cleanPromptField(screen ? screen[1] : ''),
    audio: cleanPromptField(audio ? audio[1] : (sound ? sound[1] : '')),
    speech: cleanPromptField(speech),
  }
}

/** HH:MM or ISO → epoch ms. HH:MM borrows the day from `reference`. */
function parseTimeBound(value, reference) {
  const raw = String(value === undefined || value === null ? '' : value).trim()
  if (raw === '') return null
  if (/^\d{1,2}:\d{2}(:\d{2})?$/.test(raw)) {
    const [hours, minutes] = raw.split(':').map(Number)
    const base = new Date(reference)
    base.setHours(hours, minutes, 0, 0)
    return base.getTime()
  }
  const parsed = Date.parse(raw)
  return Number.isFinite(parsed) ? parsed : null
}

/** Keep only the items inside the requested clock window (for a single round). */
function filterWindow(items, since, until) {
  if (since === undefined && until === undefined) return items
  const reference = items.length > 0 ? items[0].time : Date.now()
  const from = parseTimeBound(since, reference)
  const to = parseTimeBound(until, reference)
  return items.filter((item) => (from === null || item.time >= from) && (to === null || item.time <= to))
}

/**
 * What kind of moment is this, and what was it roughly about?
 *
 * Heuristic on purpose: the plugin cannot see the picture, so the gist is built
 * from the screen text and speech it did record. This is the part a human reads
 * before opening the images.
 *
 * @param {object} item built item with parseWake fields applied
 * @returns {{type: string, gist: string}}
 */
export function describeItem(item) {
  const reply = String(item.reply || '')
  const screen = cleanPromptField(item.screen)
  const speech = cleanPromptField(item.speech)
  const audio = cleanPromptField(item.audio)
  const hasFrame = Boolean(item.frame || item.image)
  let type = '待机'
  if (item.kind === 'hello') type = '开场'
  else if (/End\s*\d|结局|ending/i.test(screen + speech)) type = '结局'
  else if (/字幕志愿者|ありがとう|谢谢观看|制作名单|credits|staff/i.test(screen + speech)) type = '片尾/名单'
  else if (/咱们来玩|今天来玩|来玩一下|开场|hello everyone/i.test(speech)) type = '开场'
  else if (/惊吓|尖叫|白闪|scream|knock|heartbeat|alarm/i.test(audio)) type = '惊吓/紧张'
  else if (speech !== '') type = item.change !== null && item.change >= 30 ? '对话/转场' : '对话'
  else if (screen !== '') type = '画面文字'
  else if (item.change !== null && item.change >= 30) type = hasFrame ? '转场/CG' : '转场'
  else if (hasFrame) type = '画面/CG'
  // The overlay notice and 🧩 replies are the two puzzle-originated moments.
  if (String(item.prompt || '').includes('[肥鱼实况·解谜]') || /^\s*🧩/u.test(reply)) type = '线索/解谜'
  const source = speech !== '' ? speech : screen
  const gist = source !== ''
    ? source.replace(/\s+/g, ' ').slice(0, 180)
    : '（没有读到文字或语音，只有画面变化）'
  return { type, gist }
}

function copyImages(items, attachments) {
  const dir = join(OUT_DIR, 'images')
  mkdirSync(dir, { recursive: true })
  if (!existsSync(attachments)) {
    console.warn('debrief: warning: attachments dir not found: ' + attachments)
    return 0
  }
  let n = 0
  for (const item of items) {
    if (!item.image) continue
    const id = String(item.image.attachmentId || '').replace(/^sha256:/, '')
    if (!/^[0-9a-f]{64}$/.test(id)) continue
    const src = join(attachments, id.slice(0, 2), id)
    if (!existsSync(src)) continue
    n += 1
    const name = String(n).padStart(2, '0') + '.png'
    const dest = join(dir, name)
    if (!existsSync(dest)) copyFileSync(src, dest)
    item.frame = 'images/' + name
  }
  return n
}

function copyFrames(framesDir) {
  const outDir = join(OUT_DIR, 'frames')
  mkdirSync(outDir, { recursive: true })
  const manifest = []
  if (!framesDir) return manifest
  if (!existsSync(framesDir)) {
    console.warn('debrief: warning: frames dir not found: ' + framesDir)
    return manifest
  }
  const names = readdirSync(framesDir).filter((name) => name.toLowerCase().endsWith('.png')).sort()
  names.forEach((name, index) => {
    const n = String(index + 1).padStart(2, '0')
    const dest = join(outDir, n + '.png')
    if (!existsSync(dest)) copyFileSync(join(framesDir, name), dest)
    const match = /frame-(\d{4})-(\d{2})-(\d{2})T(\d{2})-(\d{2})-(\d{2})-(\d{3})Z/.exec(name)
    const localTime = match
      ? clock(Date.UTC(+match[1], +match[2] - 1, +match[3], +match[4], +match[5], +match[6]))
      : ''
    manifest.push({ n, file: 'frames/' + n + '.png', utc: name, localTime })
  })
  writeFileSync(join(OUT_DIR, 'frames.json'), JSON.stringify(manifest, null, 2), 'utf8')
  return manifest
}

function resolvePython(explicit) {
  const candidates = [
    explicit,
    process.env.DSH_PYTHON,
    DEFAULT_PYTHON,
    '/usr/bin/python3',
    '/usr/local/bin/python3',
    '/usr/bin/python',
  ].filter((value) => typeof value === 'string' && value.trim() !== '')
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate
  }
  // Bare command names: the OS resolves them from PATH.
  for (const name of ['python3', 'python']) {
    const probe = spawnSync(name, ['--version'], { stdio: 'ignore' })
    if (!probe.error && probe.status === 0) return name
  }
  return null
}

function renderContactSheet(framesDir, manifest, python, cols) {
  if (manifest.length === 0) {
    console.warn('debrief: warning: no sampler frames, contact sheet skipped')
    return false
  }
  if (python === null) {
    console.warn('debrief: warning: python not found, contact sheet skipped')
    return false
  }
  const script = join(HERE, 'contact_sheet.py')
  if (!existsSync(script)) {
    console.warn('debrief: warning: contact_sheet.py missing next to debrief.mjs, skipped')
    return false
  }
  const out = join(framesDir, 'contact-sheet.png')
  const result = spawnSync(python, [script, '--frames-dir', framesDir, '--manifest', join(OUT_DIR, 'frames.json'), '--out', out, '--cols', String(cols)], { stdio: 'inherit' })
  if (result.error || result.status !== 0) {
    console.warn('debrief: warning: contact sheet failed: ' + (result.error ? result.error.message : 'exit ' + result.status))
    return false
  }
  return existsSync(out)
}

const escapeHtml = (value) => String(value).replace(/[&<>"]/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[char]))
const replyLine = (text) => String(text || '').split('\n')[0].trim()
const isMarked = (text) => /^🐟/.test(replyLine(text))
const isSilent = (text) => String(text || '').trim() === '无'
const isSilentWithNote = (text) => {
  const whole = String(text || '').trim()
  return whole !== '无' && /^无/u.test(whole)
}
const charLength = (text) => String(text || '').replace(/\s/g, '').length

function median(values) {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]
}

/**
 * Read every JSONL log of one kind from the plugin logs directory.
 *
 * @param {string} dir
 * @param {RegExp} pattern
 * @returns {object[]}
 */
function readJsonlLogs(dir, pattern) {
  const rows = []
  let names = []
  try {
    names = readdirSync(dir).filter((name) => pattern.test(name)).sort()
  } catch {
    return rows
  }
  for (const name of names) {
    let text = ''
    try {
      text = readFileSync(join(dir, name), 'utf8').replace(/^\uFEFF/, '')
    } catch {
      continue
    }
    for (const line of text.split(/\r?\n/)) {
      if (line.trim() === '') continue
      try {
        rows.push(JSON.parse(line))
      } catch {
        // one broken line should not lose the whole log
      }
    }
  }
  return rows
}

/**
 * The puzzle dimension of a debrief: every hint the player asked for, every
 * blocked spoiler, every suppressed watch action, and the evidence index.
 *
 * @param {{decisions?: object[], evidence?: object[]}} logs
 * @returns {object}
 */
function buildPuzzleStats({ decisions = [], evidence = [] } = {}) {
  const hints = decisions.filter((row) => row.kind === 'hint')
  const blocks = decisions.filter((row) => row.kind === 'spoiler-block')
  const suppresses = decisions.filter((row) => row.kind === 'puzzle-suppress')
  const suppressedByReason = {}
  for (const row of suppresses) {
    const key = String(row.reason || row.suppressed || 'unknown')
    suppressedByReason[key] = (suppressedByReason[key] || 0) + 1
  }
  const frames = new Set(evidence.map((row) => String(row.frame || '')).filter((path) => path !== ''))
  return {
    hints: hints.map((row) => ({
      time: row.t,
      puzzleId: row.puzzleId || '',
      from: row.from ?? 0,
      to: row.hintLevel ?? row.to ?? 0,
      playerRequest: String(row.playerRequest || '').slice(0, 120),
    })),
    hintAdvances: hints.length,
    spoilerBlocks: blocks.map((row) => ({ time: row.t, outlet: row.outlet || '', puzzleId: row.puzzleId || '' })),
    spoilerBlockCount: blocks.length,
    suppressed: suppresses.length,
    suppressedByReason,
    notices: decisions.filter((row) => row.kind === 'puzzle-notice').length,
    solvableNotices: decisions.filter((row) => row.kind === 'puzzle-solvable').length,
    solved: decisions.filter((row) => row.kind === 'puzzle-solved').length,
    contentRevisions: decisions
      .filter((row) => row.kind === 'content-revised')
      .map((row) => ({ time: row.t, roomId: row.roomId || '', from: row.from || '', to: row.to || '' })),
    worldHereChanges: decisions.filter((row) => row.kind === 'world-here').length,
    evidenceLines: evidence.length,
    evidenceFrames: frames.size,
  }
}

function buildStats(items, manifest, limit) {  const wakes = items.filter((item) => item.kind === 'wake')
  const replies = wakes.map((item) => item.reply).filter((reply) => reply !== '')
  const markedLengths = replies.filter(isMarked).map(charLength)
  return {
    items: items.length,
    wakes: wakes.length,
    hello: items.filter((item) => item.kind === 'hello').length,
    withFrames: items.filter((item) => Boolean(item.frame)).length,
    replies: replies.length,
    marked: replies.filter(isMarked).length,
    silent: replies.filter(isSilent).length,
    silentWithNote: replies.filter(isSilentWithNote).length,
    medianLen: median(markedLengths),
    maxLen: markedLengths.length > 0 ? Math.max(...markedLengths) : 0,
    overLimit: replies.filter((reply) => charLength(reply) > limit).length,
    noReply: wakes.filter((item) => !item.reply).length,
    samplerFrames: manifest.length,
    t0: items.length > 0 ? clock(items[0].time) : '',
    t1: items.length > 0 ? clock(items[items.length - 1].time) : '',
  }
}

function renderHtml({ title, stats, items, limit, puzzle = null }) {
  const cards = items.map((item, index) => {
    const kindLabel = item.kind === 'wake' ? '唤醒 · 含附图' : '对话'
    const head = item.kind === 'wake'
      ? `画面变化 ${item.change ?? '—'}%${item.screen ? ` · 屏幕文字「${item.screen}」` : ''}`
      : (item.prompt || '').slice(0, 60)
    const reply = item.reply || '（本轮没有文字回复）'
    const flag = item.kind !== 'wake' ? ''
      : isSilent(item.reply) ? '<span class="flag silent">回「无」</span>'
        : isMarked(item.reply) ? '<span class="flag marked">🐟 播报</span>'
          : isSilentWithNote(item.reply) ? '<span class="flag note">无 + 说明</span>'
            : ''
    const speech = item.speech ? `<p class="speech">语音：${escapeHtml(item.speech)}</p>` : ''
    return `
  <section class="card">
    <header><span class="seq">${String(index + 1).padStart(2, '0')}</span>
      <span class="time">${clock(item.time)}</span>
      <span class="kind ${item.kind}">${kindLabel}${item.type ? ' · ' + escapeHtml(item.type) : ''}</span>${flag}</header>
    <p class="head">${escapeHtml(head)}</p>
    <p class="gist">看了什么：${escapeHtml(item.gist || '（未记录文字/语音）')}</p>
    <p class="meta">音频：${escapeHtml(item.audio || '—')}${item.change != null ? ` ｜ 变化 ${item.change}%` : ''}</p>
    ${speech}
    ${item.frame ? `<figure><img src="${item.frame}" loading="lazy" alt="第 ${index + 1} 帧"><figcaption>${escapeHtml(item.frame)}</figcaption></figure>` : ''}
    <div class="reply"><b>回复</b><pre>${escapeHtml(reply)}</pre></div>
    <details><summary>这条请求的完整原文</summary><pre class="raw">${escapeHtml(item.prompt)}</pre></details>
  </section>`
  }).join('\n')

  const day = items.length > 0 ? new Date(items[0].time).toLocaleDateString('zh-CN') : ''
  const puzzleHtml = puzzle
    ? `<section class="card puzzle"><header><b>解谜维度</b></header>
  <div class="stats">
    <div class="stat">提示推进 <b>${puzzle.hintAdvances}</b></div>
    <div class="stat">剧透拦截 <b>${puzzle.spoilerBlockCount}</b></div>
    <div class="stat">已解 <b>${puzzle.solved}</b></div>
    <div class="stat">抑制 <b>${puzzle.suppressed}</b></div>
    <div class="stat">可解通知 <b>${puzzle.solvableNotices}</b></div>
    <div class="stat">证据 <b>${puzzle.evidenceLines}</b> 行 / ${puzzle.evidenceFrames} 帧</div>
  </div>
  ${puzzle.hints.length > 0 ? `<ul>${puzzle.hints.slice(-10).map((row) => `<li>L${escapeHtml(String(row.from))}→L${escapeHtml(String(row.to))} · ${escapeHtml(row.playerRequest || '（无原话）')}</li>`).join('')}</ul>` : '<p class="meta">这一局没有提高过提示等级。</p>'}
  ${puzzle.spoilerBlocks.length > 0 ? `<p class="meta">拦截出口：${puzzle.spoilerBlocks.map((row) => escapeHtml(row.outlet)).join('、')}</p>` : ''}
  ${puzzle.contentRevisions.length > 0 ? `<p class="meta">内容改判：${puzzle.contentRevisions.map((row) => escapeHtml(row.roomId + ':' + row.from + '→' + row.to)).join('、')}</p>` : ''}
  ${puzzle.suppressedByReason && Object.keys(puzzle.suppressedByReason).length > 0 ? `<p class="meta">抑制原因：${escapeHtml(Object.entries(puzzle.suppressedByReason).map(([reason, count]) => reason + '×' + count).join('、'))}</p>` : ''}
</section>`
    : ''
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<title>${escapeHtml(title)} · 陪看复盘 ${escapeHtml(day)}</title>
<style>
:root{color-scheme:dark}
body{margin:0;padding:28px 22px 60px;background:#0f1117;color:#e6e8ee;font:14px/1.6 "Segoe UI","Microsoft YaHei UI",system-ui}
main{max-width:980px;margin:0 auto}
h1{font-size:22px;margin:0 0 4px}
.sub{color:#8b92a4;font-size:13px;margin-bottom:18px}
.stats{display:flex;gap:10px;flex-wrap:wrap;margin-bottom:22px}
.stat{background:#171a22;border:1px solid #262b38;border-radius:10px;padding:8px 12px;font-size:12.5px;color:#c9cedb}
.stat b{color:#4f8cff}
.card{background:#171a22;border:1px solid #262b38;border-radius:14px;padding:14px 16px;margin-bottom:16px}
.card header{display:flex;gap:10px;align-items:baseline;margin-bottom:8px}
.seq{color:#4f8cff;font-weight:700}
.time{color:#8b92a4;font-size:12px;font-variant-numeric:tabular-nums}
.kind{font-size:11px;border:1px solid #33405c;color:#9fb4dd;border-radius:999px;padding:1px 8px}
.kind.hello{border-color:#3a6b4a;color:#9fddb4}
.flag{font-size:11px;border-radius:999px;padding:1px 8px;border:1px solid #33405c}
.flag.silent{border-color:#3d3d4a;color:#8b92a4}
.flag.marked{border-color:#2f5d8a;color:#7fb6e8}
.flag.note{border-color:#6b4a3a;color:#ddb49f}
.head{margin:0 0 4px;color:#cfd5e2}
.gist{margin:0 0 4px;color:#aeb8cc;font-size:12.5px}
.meta{margin:0;color:#6f7789;font-size:12px}
.speech{margin:6px 0 0;padding:6px 10px;border-left:2px solid #33405c;background:#12151c;color:#a9b6cf;font-size:12.5px;white-space:pre-wrap}
figure{margin:8px 0}
figure img{width:100%;border-radius:10px;border:1px solid #2b3140;display:block}
figcaption{color:#5b6274;font-size:11px;margin-top:4px}
.reply b{color:#8b92a4;font-size:12px;font-weight:600}
.reply pre{margin:4px 0 0;white-space:pre-wrap;color:#dfe3ec;font-family:inherit}
details{margin-top:8px}
summary{cursor:pointer;color:#6f7789;font-size:12px}
pre.raw{white-space:pre-wrap;word-break:break-word;background:#12151c;border:1px solid #262b38;border-radius:8px;padding:10px;color:#9aa3b5;font-size:12px;margin-top:6px}
</style></head><body><main>
<h1>${escapeHtml(title)} · 陪看复盘</h1>
<div class="sub">${escapeHtml(day)} ${escapeHtml(stats.t0)}–${escapeHtml(stats.t1)} · 共 ${stats.items} 条输入，${stats.withFrames} 张附图</div>
<div class="stats">
  <div class="stat">唤醒 <b>${stats.wakes}</b></div>
  <div class="stat">对话 <b>${stats.hello}</b></div>
  <div class="stat">🐟 播报 <b>${stats.marked}</b></div>
  <div class="stat">回「无」 <b>${stats.silent}</b></div>
  <div class="stat">中位字数 <b>${stats.medianLen}</b></div>
  <div class="stat">超 ${limit} 字 <b>${stats.overLimit}</b></div>
  <div class="stat">采样帧 <b>${stats.samplerFrames}</b></div>
</div>
${puzzleHtml}
${cards}
</main></body></html>`
}

function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.session === undefined || opts.out === undefined) {
    console.error(USAGE)
    process.exit(2)
  }
  const sessionPath = resolve(String(opts.session))
  if (!existsSync(sessionPath)) fail('session file not found: ' + sessionPath)
  OUT_DIR = resolve(String(opts.out))
  mkdirSync(OUT_DIR, { recursive: true })

  const attachments = opts.attachments === undefined ? DEFAULT_ATTACHMENTS : String(opts.attachments)
  const framesDir = opts.frames === undefined ? '' : resolve(String(opts.frames))
  const title = opts.title === undefined ? '陪看复盘' : String(opts.title)
  const limit = opts.limit === undefined ? 45 : Math.max(1, Math.round(Number(opts.limit) || 45))
  const cols = opts.cols === undefined ? 6 : Math.max(1, Math.round(Number(opts.cols) || 6))
  const logsDir = opts.logs === undefined ? '' : resolve(String(opts.logs))

  const events = loadEvents(sessionPath)
  const session = events.find((event) => event.type === 'session')
  const sessionId = session?.data?.id || session?.id || basename(sessionPath)

  let items = buildItems(events)
  if (items.length === 0) console.warn('debrief: warning: no game-companion wake found in this session')

  for (const item of items) {
    if (item.kind !== 'wake') continue
    Object.assign(item, parseWake(item.prompt))
  }
  items = filterWindow(items, opts.since, opts.until)
  for (const item of items) Object.assign(item, describeItem(item))
  if (items.length === 0) fail('no item inside the requested --since/--until window')

  const imageCount = copyImages(items, attachments)
  const manifest = copyFrames(framesDir)
  const python = resolvePython(opts.python === undefined || opts.python === true ? undefined : String(opts.python))
  const sheet = renderContactSheet(join(OUT_DIR, 'frames'), manifest, python, cols)

  const stats = buildStats(items, manifest, limit)
  // The puzzle dimension follows the same clock window as the timeline, otherwise
  // an earlier test session's hints would be counted into this round.
  const windowFrom = items.length > 0 ? items[0].time : 0
  const windowTo = items.length > 0 ? items[items.length - 1].time : Date.now()
  const inWindow = (row) => {
    const stamp = Number(row && row.t)
    return Number.isFinite(stamp) && stamp >= windowFrom && stamp <= windowTo
  }
  const puzzleStats = logsDir === ''
    ? null
    : buildPuzzleStats({
      decisions: readJsonlLogs(logsDir, /^decisions-.*\.jsonl$/).filter(inWindow),
      evidence: readJsonlLogs(logsDir, /^evidence-.*\.jsonl$/).filter(inWindow),
    })
  const exported = items.map((item) => ({
    time: item.time,
    clock: clock(item.time),
    kind: item.kind,
    type: item.type ?? '',
    gist: item.gist ?? '',
    prompt: item.prompt,
    reply: item.reply,
    change: item.change ?? null,
    screen: item.screen ?? '',
    audio: item.audio ?? '',
    speech: item.speech ?? '',
    frame: item.frame ?? null,
  }))

  writeFileSync(join(OUT_DIR, 'index.html'), renderHtml({ title, stats, items: exported, limit, puzzle: puzzleStats }), 'utf8')
  writeFileSync(join(OUT_DIR, 'data.json'), JSON.stringify({
    generatedAt: new Date().toISOString(),
    session: sessionId,
    sessionFile: sessionPath,
    stats,
    ...(puzzleStats === null ? {} : { puzzle: puzzleStats }),
    items: exported,
    frames: manifest,
  }, null, 2), 'utf8')

  console.log(JSON.stringify(stats, null, 2))
  console.log('debrief: wrote ' + OUT_DIR + ' (images:' + imageCount + ', frames:' + manifest.length + ', contactSheet:' + (sheet ? 'yes' : 'no') + ')')
}

let OUT_DIR = ''
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main()
