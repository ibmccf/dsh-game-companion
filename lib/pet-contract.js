/**
 * What may reach a pet bubble — and how long it may be.
 *
 * The 2026-12-05 review found two separate failures:
 *
 *  - a reply of 114 visible characters reached the bubble and the TTS, because
 *    three different caps coexisted (prompt 60, wake 120, pet 120);
 *  - one reply kept writing `user[肥鱼实况] …` and a copy of the next prompt after
 *    its first sentence, and the prefix rule happily showed it.
 *
 * The contract is therefore one place that every automatic bubble passes
 * through: normalise, reject prompt/role leakage, then cut to a grapheme budget
 * that fits next to the player while they watch. The chat answer is untouched —
 * the player still gets the full text in the conversation; only the bubble and
 * its speech are constrained.
 *
 * 2026-12-07 的复查又看到另一种形态的同一类损失：三句话的回复只留下第一句，后面
 * 的线索连气泡都没出现。splitPetText 把「超长就截断」改成「按句拆条」——一条回复
 * 拆成至多三条气泡，每条仍受同一个字素预算；字和标点都不丢，只有真的排不下才硬切
 * 或丢段。shapePetLine 保持原样，现有调用点继续用它，拆条是新增的第二条路径。
 *
 * Pure and dependency free so it can be replayed offline.
 *
 * @module dsh-game-companion/lib/pet-contract
 */

/** Normal proactive companion line: short enough to read in one glance. */
export const PET_LINE_CAP = 28

/** Puzzle line: one extra clause is allowed so a clue can name its relation. */
export const PET_PUZZLE_CAP = 32

/** HUD-fact line: same as a normal line; a fact needs no ornament. */
export const PET_FACT_CAP = 28

/** Minimum gap between two spoken lines; a burst is what trips provider 429s. */
export const PET_SPEAK_MIN_GAP_MS = 8_000

/**
 * Decide whether a line should be spoken.
 *
 * A provider rate limit (the 2026-12-05 run: 28 of 139 synthesis calls returned
 * HTTP 429) must not cost the bubble. Speech is skipped while the provider is
 * backing off, or when recent lines already used the voice channel; the bubble
 * still appears and the degradation is logged by the caller.
 *
 * @param {object} [input]
 * @param {boolean} [input.wanted] speech was requested and enabled
 * @param {number} [input.now]
 * @param {number} [input.lastSpokenAt]
 * @param {number} [input.backoffUntil]
 * @param {number} [input.minGapMs]
 * @returns {{speak: boolean, reason: string}}
 */
export function speechPlan({
  wanted = false,
  now = 0,
  lastSpokenAt = 0,
  backoffUntil = 0,
  minGapMs = PET_SPEAK_MIN_GAP_MS,
} = {}) {
  if (!wanted) return { speak: false, reason: 'off' }
  if (Number(now) < Number(backoffUntil)) return { speak: false, reason: 'backoff' }
  const gap = Math.max(0, Number(minGapMs) || 0)
  if (Number(lastSpokenAt) > 0 && Number(now) - Number(lastSpokenAt) < gap) {
    return { speak: false, reason: 'spacing' }
  }
  return { speak: true, reason: '' }
}

/**
 * Text that can only have come from a prompt, a role header or a previous reply.
 * A companion line is never allowed to echo these back into the bubble.
 */
const LEAK_PATTERNS = [
  { re: /user\s*\[/iu, reason: 'role-header' },
  { re: /\[\s*(?:user|assistant|system|肥鱼实况)\s*\]/iu, reason: 'role-header' },
  { re: /【\s*(?:解谜扩展|谜题|肥鱼实况)/u, reason: 'prompt-template' },
  { re: /回复规则|你是坐在玩家旁边的|本条消息已附图|不要直接给答案|（如果值得说|记得以\s*$/u, reason: 'prompt-template' },
  { re: /game_(?:look|events|clues|memory|puzzle|world|classify)/iu, reason: 'tool-name' },
  // 内部状态不是台词：上一局把「OCR 只到 0.73」「记进线索本」说给了玩家听。
  // 玩家主动问答的镜像路径可放行这一条：他问的就是这些内部细节，念给他听是应答，
  // 不是模型自言自语把内部状态说出口。自动陪看句仍按默认拦截。
  { re: /线索本|置信度|\bOCR\b|ev_\d{3,}|决策日志|采样帧|帧池/u, reason: 'internal-state', internalState: true },
  { re: /<\/?[a-z][a-z0-9-]*(?:\s[^>]*)?>/iu, reason: 'markup' },
]

/**
 * Why this raw text may not be shown at all, or '' when it is merely long.
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {boolean} [options.allowInternalState] 玩家主动问答专用：放行内部状态词
 *   （线索本/OCR/决策日志…），其余泄漏模式（角色头、提示词模板、工具名、标记）仍拦截。
 * @returns {string}
 */
export function leakReason(raw, { allowInternalState = false } = {}) {
  const text = String(raw === undefined || raw === null ? '' : raw)
  if (text.trim() === '') return ''
  for (const pattern of LEAK_PATTERNS) {
    if (allowInternalState && pattern.internalState) continue
    if (pattern.re.test(text)) return pattern.reason
  }
  return ''
}

/** Count user-perceived characters (emoji, combining marks and ZWJ stay whole). */
export function graphemeLength(text) {
  const value = String(text === undefined || text === null ? '' : text)
  if (value === '') return 0
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    let count = 0
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
    for (const _ of segmenter.segment(value)) count += 1
    return count
  }
  return Array.from(value).length
}

/** Split into user-perceived characters. */
export function graphemes(text) {
  const value = String(text === undefined || text === null ? '' : text)
  if (value === '') return []
  if (typeof Intl !== 'undefined' && typeof Intl.Segmenter === 'function') {
    const segmenter = new Intl.Segmenter('zh', { granularity: 'grapheme' })
    return Array.from(segmenter.segment(value), (part) => part.segment)
  }
  return Array.from(value)
}

/**
 * Strip what a bubble cannot render: code fences, markdown images/links/marks,
 * bold markers and line breaks. The result is one display line.
 */
export function cleanPetText(raw) {
  return String(raw === undefined || raw === null ? '' : raw)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[`*_#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
}

const SENTENCE_ENDS = '。！？'

/**
 * Shape one model text into a bubble line.
 *
 * Order matters: a prompt/role leak is rejected even if its visible part would
 * be short, because the leak is a sign the reply itself is malformed. A clean
 * long line is shortened at the last sentence boundary that fits, otherwise at
 * the budget (reserving one grapheme for the ellipsis).
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {number} [options.limit] grapheme budget
 * @param {boolean} [options.allowInternalState] 同 leakReason：仅玩家主动问答镜像放行。
 * @returns {{ok: boolean, text: string, reason: string, limit: number, shortened: boolean, chars: number}}
 */
export function shapePetLine(raw, { limit = PET_LINE_CAP, allowInternalState = false } = {}) {
  const cap = Math.max(4, Math.min(80, Math.round(Number(limit) || PET_LINE_CAP)))
  const leak = leakReason(raw, { allowInternalState })
  if (leak !== '') return { ok: false, text: '', reason: leak, limit: cap, shortened: false, chars: 0 }
  const cleaned = cleanPetText(raw)
  // Stripping markdown can reassemble a template ("回**复规则**" -> "回复规则"),
  // so the cleaned text is checked too; a prompt leak is a malformed reply.
  const cleanedLeak = cleaned !== raw ? leakReason(cleaned, { allowInternalState }) : ''
  if (cleanedLeak !== '') return { ok: false, text: '', reason: cleanedLeak, limit: cap, shortened: false, chars: 0 }
  if (cleaned === '') return { ok: false, text: '', reason: 'empty', limit: cap, shortened: false, chars: 0 }
  const chars = graphemes(cleaned)
  if (chars.length <= cap) {
    return { ok: true, text: cleaned, reason: '', limit: cap, shortened: false, chars: chars.length }
  }
  // Prefer the first complete sentence that fits: a companion line is one
  // thought, and the prompt asks for the reaction before the detail.
  let cutAt = -1
  for (let i = 0; i < Math.min(chars.length, cap); i += 1) {
    if (SENTENCE_ENDS.includes(chars[i])) {
      cutAt = i + 1
      break
    }
  }
  if (cutAt > 0) {
    return { ok: true, text: chars.slice(0, cutAt).join(''), reason: '', limit: cap, shortened: true, chars: cutAt }
  }
  // No usable boundary: cut inside the budget and keep the ellipsis inside it.
  const body = chars.slice(0, Math.max(1, cap - 1)).join('').replace(/[\s，、,；;：:]+$/u, '')
  const text = body + '…'
  return { ok: true, text, reason: '', limit: cap, shortened: true, chars: graphemeLength(text) }
}

// ---------------------------------------------------------------------------
// 按句拆条：一条回复可以连着弹几条气泡，而不是只留下第一句
// ---------------------------------------------------------------------------

/** 句末标点：最自然的断点，标点跟着上一段走。 */
const SENTENCE_BREAKS = new Set(['。', '！', '？', '!', '?', '…'])

/** 句内次要断点：一句话自己放不下时按它们再拆，读起来仍是同一句。 */
const CLAUSE_BREAKS = new Set(['，', ',', '、', '；', ';'])

/** 收尾符号：右引号、右括号跟着前一个字走，不能落到下一段的开头。 */
const TRAILING_MARKS = new Set(['”', '’', '」', '』', '）', ')', '】', ']', '》', '〉', '〕', '}', '"', "'", '～', '~'])

/**
 * 断点之后仍属于同一个停顿、应当留在前一段的符号。
 *
 * 「？！」「……」是同一个停顿，右引号、空格也是；句末标点后面紧跟的逗号、
 * 分号同样要跟着走，否则「了！；了的」会拆出以「；」开头的一条气泡。
 */
const ATTACHED_AFTER_BREAK = new Set([...SENTENCE_BREAKS, ...CLAUSE_BREAKS, ...TRAILING_MARKS, '：', ':', ' '])

/** 短于这个字数的段并进邻段：「……」「什么？」单独成条看起来像故障。 */
const MIN_SEGMENT_CHARS = 6

/** 默认最多三条：再多就不是「一眼看完」，而是在气泡里刷屏。 */
const PET_SPLIT_SEGMENTS = 3

/**
 * 按给定的标点切分，标点（连同紧随的右引号、右括号、空格）留在前一段。
 *
 * @param {string[]} chars graphemes
 * @param {Set<string>} breaks 断点标点
 * @returns {string[][]} 连续切分，拼回去与输入逐字相同
 */
function splitAtBreaks(chars, breaks) {
  const parts = []
  let start = 0
  let i = 0
  while (i < chars.length) {
    if (!breaks.has(chars[i])) {
      i += 1
      continue
    }
    let end = i + 1
    while (end < chars.length && ATTACHED_AFTER_BREAK.has(chars[end])) end += 1
    parts.push(chars.slice(start, end))
    start = end
    i = end
  }
  if (start < chars.length) parts.push(chars.slice(start))
  return parts
}

/**
 * 硬切：留一格放省略号，切到预算内。
 *
 * 这里故意不复用 shapePetLine：它会优先停在句中遇到的句号上，那样切出来的段不带
 * 省略号，「后面还有内容被丢掉」就看不出来了；拆条要的是「预算内 + 一定带省略号」。
 *
 * @param {string} text 超过预算、且没有可用断点的一段
 * @param {number} cap
 * @returns {string}
 */
function hardCut(text, cap) {
  const chars = graphemes(text)
  const head = chars.slice(0, Math.max(1, cap - 1)).join('')
  // 沿用 shapePetLine 兜底的修剪方式：省略号前面不拖一个停顿符号。
  const body = head.replace(/[\s，、,；;：:]+$/u, '')
  // 整段都是停顿符号时 body 会被修剪空，退回不修剪的切法，至少留下可见的一格。
  return (body === '' ? head : body) + '…'
}

/**
 * 拆一句：放得下就是一句；放不下先按逗号/顿号/分号拼装，连它们都没有才硬切。
 *
 * @param {string[]} chars 一个整句的 graphemes
 * @param {number} cap
 * @returns {{parts: string[], lost: boolean}} lost=true 表示这一句的尾部被硬切掉了
 */
function splitSentence(chars, cap) {
  const parts = []
  let current = ''
  for (const piece of splitAtBreaks(chars, CLAUSE_BREAKS)) {
    const text = piece.join('')
    const size = graphemeLength(text)
    if (size > cap) {
      // 逗号也救不回来：硬切这一句，剩余部分按「不丢字（除硬切时）」丢弃。
      if (current !== '') parts.push(current)
      parts.push(hardCut(text, cap))
      return { parts, lost: true }
    }
    // 贪心合到预算为止：同一句的逗号分句是连着读的，没必要一个逗号一段。
    if (current !== '' && graphemeLength(current) + size > cap) {
      parts.push(current)
      current = text
    } else {
      current += text
    }
  }
  if (current !== '') parts.push(current)
  return { parts, lost: false }
}

/**
 * 把过短的段并进邻段：优先并进上一段（读起来是同一句的后半截），上一段放不下
 * 时再并进下一段；并完仍短就继续并，直到再没有能放下的邻段。
 *
 * 字数跟着段一起走，不在比较时重新数：数一次要走一遍 Intl.Segmenter，两千个
 * 两字短句的极端输入里重复数一次就是几秒，而这里只需要「合并前后的字数」。
 *
 * @param {string[]} segments
 * @param {number} cap
 * @returns {string[]}
 */
function mergeShortSegments(segments, cap) {
  const items = segments.map((text) => ({ text, size: graphemeLength(text) }))
  let i = 0
  while (items.length > 1 && i < items.length) {
    if (items[i].size >= MIN_SEGMENT_CHARS) {
      i += 1
      continue
    }
    if (i > 0 && items[i - 1].size + items[i].size <= cap) {
      items[i - 1].text += items[i].text
      items[i - 1].size += items[i].size
      items.splice(i, 1)
      // 合并后可能仍然过短，回退一格接着看这一段。
      i = Math.max(0, i - 1)
      continue
    }
    if (i + 1 < items.length && items[i].size + items[i + 1].size <= cap) {
      items[i].text += items[i + 1].text
      items[i].size += items[i + 1].size
      items.splice(i + 1, 1)
      continue
    }
    i += 1
  }
  return items.map((item) => item.text)
}

/** 把一段的末字换成省略号：尾段被丢弃时用，不追加字，满预算的段也不会溢出。 */
function markTruncated(text) {
  const chars = graphemes(text)
  if (chars.length === 0) return '…'
  chars[chars.length - 1] = '…'
  return chars.join('')
}

/**
 * 把一条放不进单个气泡的回复按句拆成几条气泡。
 *
 * 顺序与 shapePetLine 一致：先判泄漏（泄漏的回复整体不可用，拆条也救不回来），
 * 再清洗成一行。整段放得下就原样返回一段——一条能说完的话不该让玩家连点三次。
 * 放不下时按句末标点（。！？!?…）拆；某一句自己还超预算，再按逗号/顿号/分号
 * 拆；连这些都没有才硬切，省略号算在预算里。
 *
 * 取舍：
 *  - 一句就是一段，不跨句拼接：先反应、后解释的节奏比把气泡塞满重要；
 *  - 标点跟随上一段，拆完拼回去必须与清洗后的原文逐字相同（硬切、丢段除外）；
 *  - 短于 6 字的段并进邻段，「……」「什么？」单独成条会被玩家当成故障；
 *  - 硬切只截断当前这一句，后面的句子照常成条：气泡是逐条出现的，后半句不该
 *    因为前半句没标点就一起消失；
 *  - 段数超过 maxSegments 时从尾部丢，并把最后一段的末字改成省略号——追加省略号
 *    会让已经满预算的段溢出，所以「改」而不是「加」。
 *
 * @param {unknown} raw model text
 * @param {object} [options]
 * @param {number} [options.limit] grapheme budget of every bubble
 * @param {number} [options.maxSegments] how many bubbles one reply may occupy
 * @param {boolean} [options.allowInternalState] 同 leakReason：仅玩家主动问答镜像放行。
 * @returns {{ok: boolean, reason: string, segments: string[], shortened: boolean, chars: number, dropped: number}}
 */
export function splitPetText(raw, { limit = PET_LINE_CAP, maxSegments = PET_SPLIT_SEGMENTS, allowInternalState = false } = {}) {
  const cap = Math.max(4, Math.min(80, Math.round(Number(limit) || PET_LINE_CAP)))
  const maxSeg = Math.max(1, Math.min(8, Math.round(Number(maxSegments) || PET_SPLIT_SEGMENTS)))
  const fail = (reason) => ({ ok: false, reason, segments: [], shortened: false, chars: 0, dropped: 0 })
  const leak = leakReason(raw, { allowInternalState })
  if (leak !== '') return fail(leak)
  const cleaned = cleanPetText(raw)
  if (cleaned === '') return fail('empty')
  const chars = graphemes(cleaned)
  // 一条放得下就一条：能一句话说完，就不该拆成三条让玩家连点。
  if (chars.length <= cap) {
    return { ok: true, reason: '', segments: [cleaned], shortened: false, chars: chars.length, dropped: 0 }
  }
  const candidates = []
  let lost = false
  for (const sentence of splitAtBreaks(chars, SENTENCE_BREAKS)) {
    const text = sentence.join('')
    if (graphemeLength(text) <= cap) {
      candidates.push(text)
      continue
    }
    const cut = splitSentence(sentence, cap)
    for (const part of cut.parts) candidates.push(part)
    if (cut.lost) lost = true
  }
  const merged = mergeShortSegments(candidates, cap)
  let dropped = 0
  let segments = merged
  if (merged.length > maxSeg) {
    dropped = merged.length - maxSeg
    segments = merged.slice(0, maxSeg)
    segments[segments.length - 1] = markTruncated(segments[segments.length - 1])
  }
  return {
    ok: true,
    reason: '',
    segments,
    // 与 shapePetLine 的 shortened 同义：有内容没能显示出来（被硬切或被丢段）。
    shortened: lost || dropped > 0,
    chars: segments.reduce((sum, part) => sum + graphemeLength(part), 0),
    dropped,
  }
}

// ---------------------------------------------------------------------------
// 原样托管：只清洗、只判泄漏，不裁切也不拆条
// ---------------------------------------------------------------------------

/**
 * 把一段回复洗成一行，但不碰长度——留给桌宠自己按它的气泡宽度拆。
 *
 * 2026-12-10 的诉求：鱼你一起自己会按 `bubbleMaxChars` 拆条、自己排队，所以
 * 这一侧再切一次（28 字、最多三条）只是先把内容丢掉一段，再排一次队就是把
 * 同一件事做两遍。托管后整段原文直接递过去。
 *
 * 保留的只有两件与长度无关的事：把 Markdown 洗成可显示的一行，以及拒绝把
 * 提示词、角色头或工具名当成台词说给玩家听——那不是裁切，是「这句话根本不该
 * 出现」，托管出去只会让桌宠念一段 prompt。
 *
 * @param {unknown} raw
 * @param {object} [options]
 * @param {boolean} [options.allowInternalState] 同 leakReason：仅玩家主动问答镜像放行。
 * @returns {{ok: boolean, text: string, reason: string, chars: number}}
 */
export function preparePetText(raw, { allowInternalState = false } = {}) {
  const source = String(raw === undefined || raw === null ? '' : raw)
  const leak = leakReason(source, { allowInternalState })
  if (leak !== '') return { ok: false, text: '', reason: leak, chars: 0 }
  const cleaned = cleanPetText(source)
  // 去掉 Markdown 可能把模板重新拼出来（"回**复规则**" → "回复规则"），所以清洗后再判一次。
  const cleanedLeak = cleaned === source ? '' : leakReason(cleaned, { allowInternalState })
  if (cleanedLeak !== '') return { ok: false, text: '', reason: cleanedLeak, chars: 0 }
  if (cleaned === '') return { ok: false, text: '', reason: 'empty', chars: 0 }
  return { ok: true, text: cleaned, reason: '', chars: graphemeLength(cleaned) }
}
