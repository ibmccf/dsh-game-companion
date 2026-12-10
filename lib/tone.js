/**
 * 给一句已经写好的搭子台词挂一点点「人味」。
 *
 * 算法来自 dsh-fish-tone（MIT，Copyright (c) 2026 dsh-fish-tone contributors，
 * https://github.com/MX3a48c5/dsh-fish-tone），按气泡场景裁过：
 *
 *   - 只保留「句尾尾巴」和「犹豫」两样；废话、语病层、微标记、结构腔一律不搬。
 *   - 只加字，不删字、不改标点、不改数字。
 *   - 犹豫只挂在第二句及以后：气泡的第一句必须从第一个字开始说话（🐟 已经在
 *     外面拼好了），在句首顿一下会把一句话读成卡壳。
 *   - 结果超过气泡预算就整句放弃，宁可不说，也不截断原句。
 *
 * 纯函数，无 I/O，同一个 seed 永远给同一个结果。
 *
 * @module dsh-game-companion/lib/tone
 */
import { graphemeLength } from './pet-contract.js'

/** 三档里只留两档：气泡不需要 max（max 会塞废话）。 */
const LEVELS = Object.freeze({
  off: { tail: 0, hes: 0 },
  light: { tail: 0.15, hes: 0.4 },
  normal: { tail: 0.32, hes: 0.7 },
})

/** 句尾语气词，权重来自上游对 100 万条中文语料的统计。 */
const PARTICLES = [
  { ch: '啊', weight: 4 },
  { ch: '啦', weight: 1 },
  { ch: '嘛', weight: 1, ok: (s) => !WH_WORD.test(s) },
  { ch: '吧', weight: 2, ok: (s) => !WH_WORD.test(s) && isSuggestion(s) },
]

/** 特指问后面挂「吧」「嘛」会变成病句（"你干什么了吧"）。 */
const WH_WORD = /(什么|怎么|怎样|咋|哪|谁|为啥|为什么|多少|几|干嘛|何时)/
const SUGGEST_HEAD = /^\s*(那就|就这样|先|不如|要不|还是|干脆|直接|咱|建议|不妨|再|快)/
const SUGGEST_TAIL = /(一下|看看|试试|想想|再说|加油)$/

/** 形容词收尾 + 程度副词，才是「挺麻烦的」这种能挂「的」的评价句。 */
const ADJ_TAIL = new Set([...'好对行差快慢大小多少难易累忙怪冷热香甜苦远近高低久早晚真假强弱'])
const ADJ_TAIL_WORDS = new Set([
  '麻烦', '好看', '好听', '好玩', '好吃', '好用', '舒服', '离谱', '抽象',
  '恶心', '省事', '靠谱', '闹心', '上头', '带感', '漂亮', '干净', '简单',
  '复杂', '稳定', '流畅', '粗糙', '无聊', '有意思', '没意思',
])
const DEGREE = /(挺|很|蛮|特别|非常|太|真|有点|够|最|更)/

/** 已经带语气词的句尾不再挂。 */
const ALREADY_SOFT = new Set([...'吧的啦嘛啊呀哦呢么吗呗'])
/** 句尾是这些东西时不挂（引出下文、并列、括号）。 */
const BAD_TAIL = '：:，,、；;（(【[「'
/** 句尾的方括号表情：尾巴要挂到它前面。 */
const TRAILING_EMOJI = /(\[[^\]]{1,12}\]|\([^)]{1,12}\)|（[^）]{1,12}）|[´｀ω･∇^_]{2,})$/
/**
 * 硬禁区：代码块、行内代码、链接。任何情况下都整句不动——气泡里出现这些，
 * 不是台词而是误抓进来的内容，挂个「啊」只会更怪。
 */
const HARD_SPAN = /(```|~~~|`[^`]+`|https?:\/\/\S+)/u
/**
 * 软禁区：中文引号、冒号、数字。默认同样整句不动（气泡里出现它们多半是线索、
 * 「角色：台词」格式或标签）；但剧情向游戏几乎句句带引号，所以留了
 * `guardSpans` 开关。关掉后句尾的数字/字母检查仍然生效，不会出现「2413 啊」。
 */
const SOFT_SPAN = /([「」『』：:]|\d)/u
/** 中文判断。 */
const CJK = /[\u3400-\u4dbf\u4e00-\u9fff]/
/**
 * 死亡、告别、疼痛这类句子不加语气尾巴。
 *
 * 场景分类器会把「她死了那么多次，最后换来的，是三个人一起站着」判成普通对话，
 * 因为整句没有情绪词；但给这种句子挂个「啦」就是出戏。所以内容自己再拦一道：
 * 宁可少挂，也不要在一句悼词后面笑出来。
 */
const SERIOUS = /(死|杀|墓|葬|遗|亡|尸|血|哭|泪|疼|痛|自杀|上吊|牺牲|去世|夭折|夭亡|永别|诀别|告别|再见|对不起|原谅|最后一面|离开这个世界|不想活)/

const HESITATIONS = ['嗯……', '呃，', '……', '这个，']

/**
 * mulberry32：同一个 seed 给同一串数，插件因此可复现、可测试。
 * @param {number} seed
 * @returns {() => number}
 */
export function mulberry32(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/** 把一行切成「句子本体 + 它后面的分隔符」，分隔符原样保留。 */
export function splitSentences(line) {
  const out = []
  const re = /([^。！？!?…；;]+)([。！？!?…；;]*)/g
  let match
  while ((match = re.exec(line)) !== null) {
    if (match[0] === '') break
    out.push({ body: match[1], sep: match[2] })
  }
  return out
}

/** 这句话本身是不是在提建议 / 让人做事（只有这种句子挂「吧」才是人话）。 */
export function isSuggestion(sentence) {
  const text = String(sentence ?? '').replace(TRAILING_EMOJI, '').trim()
  return SUGGEST_HEAD.test(text) || SUGGEST_TAIL.test(text)
}

/** 这一句能不能挂尾巴（挂上去不能变成病句）。 */
export function canTakeParticle(sentence, options = {}) {
  const guardSpans = options.guardSpans !== false
  const raw = String(sentence ?? '').trim()
  const text = raw.replace(TRAILING_EMOJI, '').trim()
  if ([...text].length < 4) return false
  if (!CJK.test(text)) return false
  if (HARD_SPAN.test(text)) return false
  if (guardSpans && SOFT_SPAN.test(text)) return false
  const last = text[text.length - 1]
  if (ALREADY_SOFT.has(last)) return false
  if (BAD_TAIL.includes(last)) return false
  if (/[\dA-Za-z]/.test(last)) return false
  return true
}

/** 「的」只挂在「程度副词 + 形容词」的评价句上；比较句不挂。 */
function canTakeDe(text) {
  if (!ADJ_TAIL.has(text[text.length - 1]) && !ADJ_TAIL_WORDS.has(text.slice(-2))) return false
  if (!DEGREE.test(text)) return false
  if (/比|不如/.test(text)) return false
  if (text.includes('的')) return false
  return true
}

/** 这一句能挂哪些尾巴（重复项就是权重）。 */
function tailCandidates(body) {
  const text = String(body).replace(TRAILING_EMOJI, '').trim()
  const out = []
  for (const particle of PARTICLES) {
    if (particle.ok && !particle.ok(text)) continue
    for (let i = 0; i < (particle.weight ?? 1); i += 1) out.push(particle.ch)
  }
  if (canTakeDe(text)) out.push('的', '的', '的', '的')
  return out
}

/**
 * 给一句台词挂尾巴 / 犹豫。
 *
 * @param {string} text 已经去掉 🐟/🧩 标记的正文
 * @param {{ strength?: 'off'|'light'|'normal', seed?: number, limit?: number,
 *   guardSpans?: boolean, guardSerious?: boolean }} [options]
 *   `guardSpans`（默认 true）关掉后，带中文引号/冒号/数字的句子也能挂尾巴；
 *   `guardSerious`（默认 true）关掉后，带死亡/告别类词的句子也能挂。
 * @returns {string} 原句，或加上一两个字之后的句子；超预算时原样返回
 */
export function toneLine(text, options = {}) {
  const source = String(text ?? '')
  const level = LEVELS[options.strength] ?? LEVELS.light
  if (level.tail === 0 && level.hes === 0) return source
  const limit = Number(options.limit)
  const seed = Number.isFinite(options.seed) ? options.seed : 7
  const guardSpans = options.guardSpans !== false
  const guardSerious = options.guardSerious !== false
  if (source.trim() === '' || !CJK.test(source) || HARD_SPAN.test(source)) return source
  if (guardSpans && SOFT_SPAN.test(source)) return source
  if (guardSerious && SERIOUS.test(source)) return source

  const units = splitSentences(source)
  if (units.length === 0) return source
  // 短句（评论式的一行）不需要犹豫铺垫，真人不这么说话。
  const shortText = source.length < 40
  const rng = mulberry32(seed)
  const eligible = units.map((unit) => canTakeParticle(unit.body, { guardSpans }))

  // 正向：只跟前一条鱼握手。邻居挂了尾巴，我也更容易挂。
  let prevTail = false
  for (let i = 0; i < units.length; i += 1) {
    if (!eligible[i]) { prevTail = false; continue }
    const probability = level.tail + (prevTail ? 0.25 : 0)
    if (rng() < probability) {
      const candidates = tailCandidates(units[i].body)
      units[i].tail = candidates[Math.floor(rng() * candidates.length)]
      prevTail = true
    } else {
      prevTail = false
    }
  }

  // 反向：只跟后一条鱼握手，让犹豫按邻居传开。第一句不顿：气泡要从第一个字开口。
  let nextHes = false
  for (let i = units.length - 1; i >= 0; i -= 1) {
    if (i === 0 || !eligible[i]) { nextHes = false; continue }
    let probability = i === units.length - 1 ? level.hes : level.hes * 0.3
    if (shortText) probability *= 0.4
    if (nextHes) probability += 0.2
    if (rng() < probability) {
      units[i].hes = HESITATIONS[Math.floor(rng() * HESITATIONS.length)]
      nextHes = true
    } else {
      nextHes = false
    }
  }

  let out = ''
  for (const unit of units) {
    let body = unit.body
    if (unit.hes) body = unit.hes + body.replace(/^\s+/, '')
    if (unit.tail) {
      const trimmed = body.replace(/\s+$/, '')
      const emoji = TRAILING_EMOJI.exec(trimmed)
      body = emoji ? trimmed.slice(0, emoji.index) + unit.tail + emoji[0] : trimmed + unit.tail
    }
    out += body + unit.sep
  }

  // 硬闸：只加字、不改字；超预算就放弃，绝不截断。
  if (out === source) return source
  if ([...out].length <= [...source].length) return source
  if (Number.isFinite(limit) && limit > 0 && graphemeLength(out) > limit) return source
  return out
}
