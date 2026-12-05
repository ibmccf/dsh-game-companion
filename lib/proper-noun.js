/**
 * Candidate proper nouns: which repeated strings are worth treating as a person
 * or a place, and which are just frequent words?
 *
 * No speaker markup is trusted here. Every game spells the speaker differently
 * (`〈名字〉`, `【名字】`, a name box, a colour change), so hard-coding one is how a
 * plugin ends up misreading every other game. What *is* general is the shape of
 * the problem: a cast member's name recurs, in different sentences, with
 * different neighbours, and often next to a quoting or naming cue. Frequent
 * ordinary words recur too — but they keep the same neighbours ("什么都",
 * "我觉得"), while a name keeps its characters and swaps what surrounds it.
 *
 * So this module produces *candidates with evidence*, never verdicts: counts,
 * how many lines, which sources (OCR vs ASR), boundary freedom, naming cues,
 * and two sample lines. "Is this a person, a place, or just the word for
 * 'library'" is a judgement about meaning, and that belongs to the model reading
 * the samples — the plugin only narrows a page of text down to a few strings.
 *
 * Pure computation over fed lines, so a test can replay a transcript.
 *
 * @module dsh-game-companion/lib/proper-noun
 */

/**
 * Letters that are almost never part of a name; an n-gram containing one is skipped.
 *
 * Kept to function words and pronoun-ish pieces. Deliberately NOT a "common word"
 * list: `小` and `一` sit inside real names, and an over-eager stop set deletes
 * the very candidates the tracker exists to find.
 */
const STOP_CHARS = new Set(
  ('的了着过吗呢吧啊哦嗯呀哈是在有和与就都也还很太没不我你他她它它们这那哪'
    + '谁怎么为以于之其而及或但如因所被把给从对到得个位些么啦嘛哇诶呃')
    .split(''),
)

/**
 * Ordinary Chinese words that recur as often as a name but are never a proper
 * noun. A general-language list, not a game glossary: it exists so "知道" and
 * "自己" cannot outrank a character, and it does not need to grow every round.
 */const COMMON_WORDS = new Set([
  '自己', '知道', '已经', '现在', '之前', '之后', '以后', '以前', '时候', '时间',
  '东西', '事情', '地方', '感觉', '声音', '房间', '头发', '眼睛', '身体', '男人',
  '女人', '孩子', '朋友', '朋友', '同学', '老师', '父母', '妈妈', '爸爸', '孩子',
  '什么', '怎么', '为什么', '因为', '所以', '如果', '但是', '可是', '然后', '而且',
  '还有', '就是', '不是', '没有', '可以', '不能', '不会', '不要', '应该', '必须',
  '一定', '可能', '也许', '其实', '真的', '非常', '特别', '有点', '一点', '一些',
  '这里', '那里', '哪里', '这个', '那个', '哪个', '这样', '那样', '怎样', '这么',
  '那么', '我们', '你们', '他们', '她们', '它们', '大家', '别人', '每个', '所有',
  '全部', '开始', '结束', '继续', '回来', '起来', '下来', '出来', '进来', '过来',
  '看到', '听到', '觉得', '认为', '发现', '记得', '忘记', '喜欢', '讨厌', '担心',
  '害怕', '高兴', '难过', '生气', '奇怪', '危险', '安全', '重要', '简单', '困难',
  '一样', '一起', '一直', '一下', '一次', '一边', '一早', '晚上', '早上', '白天',
  '今天', '明天', '昨天', '现在', '刚才', '马上', '突然', '终于', '已经', '还是',
  '只是', '不过', '然后', '接着', '于是', '结果', '虽然', '即使', '无论', '除了',
  '关于', '对于', '作为', '成为', '进行', '出现', '发生', '存在', '需要', '希望',
  '听见', '看见', '告诉', '回答', '问道', '说着', '笑着', '看着', '想着', '站着',
  '一次', '两个', '三个', '一个', '一半', '十分', '非常', '一起', '一边', '一端',
  '小时', '分钟', '秒', '进入', '高峰', '结局', '游戏', '恐怖', '通常', '一句',
  '一段', '一边', '一条', '一片', '一半', '一直', '一些', '有点', '不会', '不能',
  '已经', '还是', '就是', '只是', '不过', '真的', '好像', '似乎', '大概', '差不多',
  '设定', '剧情', '故事', '画面', '台词', '玩家', '主角', '角色', '名字', '名字',
])

/** Cues that a string is being *used* as a name. Anchored: the cue must end where the term starts. */
const NAME_BEFORE = /(叫|名叫|自称|名字是|我就是|我是|这是|称呼)$/

/**
 * A word never starts with a modal or an auxiliary: "我是要迎面" is a sentence
 * about wanting to face something, not a person called 要迎面.
 */
const BAD_TERM_START = new Set('要会能可在有是把被给对从和与就也都还又不没很太更最先再才只请让使'.split(''))
const NAME_AFTER = /^(说|道|问|答|笑|喊|叫|看着|说着|笑着|来到|走进|离开)/
const HONORIFIC = /^(さん|ちゃん|くん|様|先生|小姐|同学|大人|老师|君|酱|桑)/

/**
 * Nickname-shaped strings: 阿X / 小X / 老X. This is a common pattern in Chinese
 * and in Chinese translations of Japanese games, and it is a *bonus*, not a rule
 * — a string without it can still be a name if the evidence is strong enough.
 */
const PROPER_SHAPE = /^(阿|小|老)[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]{1,2}$/u

/** Credits and production words: a recurring line from the ending crawl is not a character. */
const CREDIT_RE = /(素材|提供|制作|出演|声优|配音|翻译|字幕|効果音|效果音|音楽|音乐|音人|作曲|编曲|作詞|作词|DOVA|SYNDROME|otosozai)/i

const OPEN_BRACKETS = '「『“"【〈《（('
const CLOSE_BRACKETS = '」』”"】〉》）)'

/** Longest n-gram considered (a name is rarely longer than this). */
const MAX_TERM = 6

/** Shortest n-gram considered. */
const MIN_TERM = 2

/** How many characters of context a sample keeps. */
const SAMPLE_CHARS = 48

/** How many distinct strings the tracker remembers before pruning the tail. */
const MAX_TRACKED = 400

/** Is this character one a name could be built from? */
function isTermChar(char) {
  return /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(char)
}

/**
 * Split one fed block into line-sized units.
 *
 * Subtitles arrive with sentence punctuation and ASR arrives without any, so the
 * splitter has to handle both: punctuation where present, and the whole block as
 * one line otherwise.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function splitLines(text) {
  const raw = String(text === undefined || text === null ? '' : text)
  if (raw.trim() === '') return []
  const parts = raw.split(/[。！？!?；;\n]+/u).map((part) => part.trim()).filter((part) => part !== '')
  return parts.length > 0 ? parts : [raw.trim()]
}

/** Would this string make sense as a proper-noun candidate at all? */
function isTermShaped(term) {
  if (term.length < MIN_TERM || term.length > MAX_TERM) return false
  if ([...term].some((char) => STOP_CHARS.has(char))) return false
  if (BAD_TERM_START.has(term[0])) return false
  if (COMMON_WORDS.has(term)) return false
  if (CREDIT_RE.test(term)) return false
  return true
}

/**
 * Enumerate the plausible n-grams of one line with their local context.
 *
 * One line contributes at most one count per n-gram: a word repeated ten times in
 * one subtitle is one sighting of the word, and letting raw occurrences inflate
 * the count would push noise up the list.
 *
 * @param {string} line
 * @returns {{term: string, left: string, right: string, nameCtx: number, quoted: number, proper: number, sample: string}[]}
 */
export function scanLine(line) {
  const text = String(line || '')
  const found = []
  const seen = new Set()
  for (const match of text.matchAll(/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu)) {
    const run = match[0]
    const base = match.index === undefined ? 0 : match.index
    for (let size = MIN_TERM; size <= Math.min(MAX_TERM, run.length); size += 1) {
      for (let start = 0; start + size <= run.length; start += 1) {
        const term = run.slice(start, start + size)
        if (seen.has(term) || !isTermShaped(term)) continue
        seen.add(term)
        const abs = base + start
        const before = abs > 0 ? text.slice(abs - 1, abs) : ''
        const after = text.slice(abs + size, abs + size + 1)
        const left = start > 0 ? run[start - 1] : before
        const right = start + size < run.length ? run[start + size] : after
        // Naming cues: read the few characters in front of the term, and the few
        // behind it. Brackets are stripped first so `〈唐天香〉说` still reads as a
        // name followed by a speech verb, whichever markup the game uses.
        const cue = text.slice(Math.max(0, abs - 4), abs).replace(/[「『“"【〈《（(「]+$/u, '')
        const tail = text.slice(abs + size, abs + size + 4).replace(/^[」』”"】〉》）)」]+/u, '')
        let nameCtx = 0
        if (NAME_BEFORE.test(cue)) nameCtx += 1
        if (NAME_AFTER.test(tail)) nameCtx += 1
        if (HONORIFIC.test(tail)) nameCtx += 1
        let quoted = 0
        if (OPEN_BRACKETS.includes(before)) quoted += 1
        if (CLOSE_BRACKETS.includes(after)) quoted += 1
        const proper = PROPER_SHAPE.test(term) ? 1 : 0
        const from = Math.max(0, abs - Math.floor(SAMPLE_CHARS / 4))
        found.push({
          term,
          left,
          right,
          nameCtx,
          quoted,
          proper,
          sample: text.slice(from, from + SAMPLE_CHARS).trim(),
        })
      }
    }
  }
  return found
}

/** How varied a string's neighbourhood is (distinct neighbours). */
function variety(neighbours) {
  return neighbours.size
}

/**
 * Score one entry for ranking. Only ever compared within one tracker.
 *
 * Naming evidence outweighs raw frequency on purpose: a character introduced
 * twice ("我是小诺"…"小诺就是玩家") is a better candidate than a word that
 * merely appears eight times ("小时"). Frequency is still there to break ties.
 *
 * @param {object} entry
 * @returns {number}
 */
function scoreEntry(entry) {
  return entry.nameCtx * 12
    + entry.proper * 10
    + entry.quoted
    + entry.count * 1.5
    + entry.lines.size
    + entry.sources.size * 3
    + Math.min(variety(entry.left), 5)
    + Math.min(variety(entry.right), 5)
}

/**
 * How strong the evidence is: a naming cue or nickname shape beats a string that
 * only appears inside a bracket, which in turn beats a string that is merely
 * free-floating.
 *
 * @param {object} entry
 * @returns {'name'|'proper'|'quoted'|'freedom'}
 */
function evidenceOf(entry) {
  if (entry.nameCtx > 0) return 'name'
  if (entry.proper > 0) return 'proper'
  if (entry.quoted >= 2) return 'quoted'
  return 'freedom'
}

/**
 * Is this entry supported enough to be worth showing?
 *
 * Repetition alone is not enough (frequent ordinary words repeat too), and one
 * naming cue is not enough either ("我是玩家" is not a cast entry). Evidence has
 * to come from more than one line, and from at least one of: a naming cue, a
 * nickname shape, a repeated bracket occurrence (many games only show the name in
 * a name box), or free boundaries on both sides.
 *
 * @param {object} entry
 * @param {{minCount: number, minLines: number, minNeighbourVariety: number}} limits
 * @returns {boolean}
 */
function qualifies(entry, limits) {
  if (entry.count < limits.minCount) return false
  if (entry.lines.size < limits.minLines) return false
  if (entry.samples.length === 0) return false
  if (entry.nameCtx > 0 || entry.proper > 0) return true
  // A bracket that shows up around the same short string on several lines is how
  // many games render a speaker name; one bracket alone is just UI.
  if (entry.quoted >= 2) return true
  return variety(entry.left) >= limits.minNeighbourVariety
    && variety(entry.right) >= limits.minNeighbourVariety
}

/**
 * Drop candidates that are only fragments of a stronger, overlapping candidate.
 *
 * "小诺就是" and "小诺" both qualify on counts; the longer one exists only because
 * the shorter one does. Keep the better-scoring (usually shorter, freer) string so
 * the list does not spend its space on prefixes.
 *
 * @param {object[]} ranked entries, best first
 * @returns {object[]}
 */
export function dedupeCandidates(ranked) {
  const kept = []
  for (const entry of ranked) {
    const covered = kept.some((other) => {
      if (!other.term.includes(entry.term) && !entry.term.includes(other.term)) return false
      // Same support means the shorter string is the word and the longer is a
      // fragment of a sentence around it.
      return other.score >= entry.score
    })
    if (!covered) kept.push(entry)
  }
  return kept
}

/**
 * Collect candidates over a session.
 *
 * @param {object} [options]
 * @param {number} [options.minCount] sightings before a string is considered
 * @param {number} [options.minLines] distinct lines required
 * @param {number} [options.minNeighbourVariety] distinct neighbours on both sides for the freedom rule
 * @param {number} [options.maxCandidates] how many the list returns
 * @param {(text: string) => boolean} [options.isJunk] extra line filter (host UI, credits…)
 * @returns {{
 *   feed: (input: {text: string, source?: string, at?: number}) => void,
 *   top: (options?: {limit?: number}) => object[],
 *   takeNew: (options?: {limit?: number}) => object[],
 *   known: () => string[],
 *   reset: () => void,
 *   size: () => number,
 * }}
 */
export function createCandidateTracker(options = {}) {
  const limits = {
    minCount: Number.isFinite(options.minCount) ? options.minCount : 2,
    minLines: Number.isFinite(options.minLines) ? options.minLines : 2,
    minNeighbourVariety: Number.isFinite(options.minNeighbourVariety) ? options.minNeighbourVariety : 3,
  }
  const maxCandidates = Number.isFinite(options.maxCandidates) ? options.maxCandidates : 8
  const isJunk = typeof options.isJunk === 'function' ? options.isJunk : () => false
  /** @type {Map<string, object>} */
  let entries = new Map()
  let announced = new Set()
  let lineSeq = 0

  function reset() {
    entries = new Map()
    announced = new Set()
    lineSeq = 0
  }

  function feed(input) {
    const text = String((input && input.text) || '')
    if (text.trim() === '' || isJunk(text)) return
    const source = String((input && input.source) || 'ocr')
    const at = Number((input && input.at) || 0) || Date.now()
    for (const line of splitLines(text)) {
      if (isJunk(line)) continue
      lineSeq += 1
      const lineId = lineSeq
      for (const hit of scanLine(line)) {
        let entry = entries.get(hit.term)
        if (entry === undefined) {
          entry = {
            term: hit.term,
            count: 0,
            lines: new Set(),
            sources: new Set(),
            left: new Map(),
            right: new Map(),
            nameCtx: 0,
            quoted: 0,
            proper: 0,
            samples: [],
            firstAt: at,
            lastAt: at,
          }
          entries.set(hit.term, entry)
        }
        entry.count += 1
        entry.lines.add(lineId)
        entry.sources.add(source)
        entry.left.set(hit.left, (entry.left.get(hit.left) || 0) + 1)
        entry.right.set(hit.right, (entry.right.get(hit.right) || 0) + 1)
        entry.nameCtx += hit.nameCtx
        entry.quoted += hit.quoted
        entry.proper += hit.proper
        entry.lastAt = at
        if (hit.sample !== '' && !entry.samples.includes(hit.sample) && entry.samples.length < 2) {
          entry.samples.push(hit.sample)
        }
      }
    }
    if (entries.size > MAX_TRACKED) prune()
  }

  /** Forget the least-supported strings so a long session cannot grow forever. */
  function prune() {
    const ranked = [...entries.values()].sort((a, b) => scoreEntry(b) - scoreEntry(a))
    entries = new Map(ranked.slice(0, Math.floor(MAX_TRACKED / 2)).map((entry) => [entry.term, entry]))
    if (announced.size > MAX_TRACKED) announced = new Set()
  }

  function top(opts = {}) {
    const limit = Number.isFinite(opts.limit) ? opts.limit : maxCandidates
    const strongOnly = opts.strong === true
    const ranked = [...entries.values()]
      .filter((entry) => qualifies(entry, limits))
      .map((entry) => ({
        term: entry.term,
        count: entry.count,
        lines: entry.lines.size,
        sources: [...entry.sources],
        nameCtx: entry.nameCtx,
        quoted: entry.quoted,
        proper: entry.proper,
        evidence: evidenceOf(entry),
        leftVariety: variety(entry.left),
        rightVariety: variety(entry.right),
        score: scoreEntry(entry),
        firstAt: entry.firstAt,
        lastAt: entry.lastAt,
        samples: entry.samples.slice(),
      }))
      .filter((candidate) => !strongOnly || candidate.evidence !== 'freedom')
      .sort((a, b) => b.score - a.score)
    return dedupeCandidates(ranked).slice(0, limit)
  }

  /** Candidates that just became visible and have not been mentioned yet. */
  function takeNew(opts = {}) {
    const limit = Number.isFinite(opts.limit) ? opts.limit : 3
    const fresh = peekNew(opts).slice(0, limit)
    markAnnounced(fresh.map((candidate) => candidate.term))
    return fresh
  }

  /** Same as takeNew but leaves the "already mentioned" state untouched. */
  function peekNew(opts = {}) {
    const limit = Number.isFinite(opts.limit) ? opts.limit : 3
    return top({ limit: maxCandidates, strong: opts.strong === true })
      .filter((candidate) => !announced.has(candidate.term))
      .slice(0, limit)
  }

  /**
   * Mark candidates as already surfaced.
   *
   * Called after the message actually went out: a wake that failed to send must
   * not swallow the one hint that would have introduced a character.
   *
   * @param {string[]} terms
   */
  function markAnnounced(terms) {
    for (const term of terms || []) announced.add(String(term))
  }

  return {
    feed,
    top,
    takeNew,
    peekNew,
    markAnnounced,
    known: () => top({ limit: maxCandidates }).map((candidate) => candidate.term),
    reset,
    size: () => entries.size,
  }
}
