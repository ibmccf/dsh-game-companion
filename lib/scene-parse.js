/**
 * 把「区域模板 + OCR 行」折成几句可以引用的场景事实。
 *
 * 为什么要有这一层：OCR 只交回文字、行心纵向分率和置信度，模型想问「物品栏
 * 里有什么、地图标的是哪儿」还得自己在整屏文字里翻；而区域模板（HUD /
 * 物品栏 / 地图）是玩家早就画好的东西。把两者对起来，就能不引入视觉模型、
 * 不多截一张图，把「屏幕上写着的状态」压成几条可复述的事实。
 *
 * 这里只做归属与清洗：不猜物品、不补数字、不按置信度丢证据。落不进任何区域
 * 的行不静默吞掉，而是作为 unknown 交还——丢不丢是上层的策略，不是解析的
 * 职责。区域之间也不设优先级：模板叠在一起时同一行会各归各的区域，这比偷偷
 * 挑一个「更可信」的区域可预测（代价见 linesInRegion：只有 y 时，纵向重叠的
 * 两块区域会共享同一行）。
 *
 * 坐标约定：OCR 行的 y 是行心除以整图高度的分率（ocr/service.py 的
 * lines_from_result 就是这么算的），区域模板同样用 0..1 分率保存，才能跨
 * 窗口尺寸复用；需要像素的调用方自己传 unit 与 height。
 *
 * 纯函数、无时钟、无文件：录屏数据可以离线重放，测试也不依赖环境。
 *
 * @module dsh-game-companion/lib/scene-parse
 */

/** 区域模板认识的三块故事区域；其他键在 buildFacts 里按通用文字区处理。 */
const STORY_ROLES = ['hud', 'inventory', 'map']

/** 每个区域最多留几条：再多就不是事实，而是把 OCR 原文又抄了一遍。 */
const REGION_FACT_LIMIT = 4

/** 一次最多交回几条事实：给 prompt 留预算。 */
const DEFAULT_MAX_FACTS = 12

/** 浮点容差：0.1 + 0.9 会算成 1.0000000000000002。 */
const EPSILON = 1e-9

/** 摘要里的区域名；text 是给没有专门角色的文字区留的出口。 */
const KIND_LABELS = { hud: '状态栏', inventory: '物品栏', map: '地图', text: '文字' }

/** 分率保留 6 位：4K 图上误差远小于一个像素，却让返回值稳定、可比较。 */
const FRACTION_DIGITS = 6
const FRACTION_SCALE = 10 ** FRACTION_DIGITS

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function roundFraction(value) {
  return Math.round(value * FRACTION_SCALE) / FRACTION_SCALE
}

/**
 * 读取一个有限数字；空串、布尔、数组一律算缺失。
 * 取舍：Number('') 等于 0，直接转型会把「没填」当成 0，所以字符串先判空。
 */
function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string') {
    const text = value.trim()
    if (text === '') return null
    const number = Number(text)
    return Number.isFinite(number) ? number : null
  }
  return null
}

/** 空值表示「这块区域没配」，和「配错了」要分开：前者安静，后者要 warning。 */
function isAbsent(value) {
  if (value === undefined || value === null) return true
  return typeof value === 'string' && value.trim() === ''
}

/** 把空白压成一个空格并去首尾，避免 OCR 的缩进把去重拆成两条。 */
function collapse(text) {
  return String(text ?? '').replace(/[\s\u3000]+/gu, ' ').trim()
}

/** 去重键：宽字符归一 + 小写，全角半角、大小写只算一条。 */
function dedupeKey(text) {
  return text.normalize('NFKC').toLowerCase()
}

/** warning 里回显原值，太长就截断，别让一条配置错误刷满一整屏。 */
function previewValue(value) {
  try {
    const text = JSON.stringify(value)
    if (typeof text !== 'string') return '?'
    return text.length > 48 ? text.slice(0, 45) + '…' : text
  } catch {
    return '?'
  }
}

/**
 * 把字符串 / 数组 / 对象三种写法都读成四个数字。
 * 只负责形状，不管单位：分率与像素的边界由调用方决定。
 */
function readRectNumbers(value) {
  if (typeof value === 'string') {
    const parts = value.split(',').map((part) => part.trim())
    if (parts.length !== 4) return { numbers: null, error: '不是 x,y,w,h 四段数字' }
    const numbers = parts.map(toNumber)
    if (numbers.some((number) => number === null)) return { numbers: null, error: '不是 x,y,w,h 四段数字' }
    return { numbers, error: '' }
  }
  if (Array.isArray(value)) {
    if (value.length !== 4) return { numbers: null, error: '不是 [x,y,w,h] 四个数字' }
    const numbers = value.map(toNumber)
    if (numbers.some((number) => number === null)) return { numbers: null, error: '不是 [x,y,w,h] 四个数字' }
    return { numbers, error: '' }
  }
  if (isPlainObject(value)) {
    const numbers = [toNumber(value.x), toNumber(value.y), toNumber(value.w), toNumber(value.h)]
    if (numbers.some((number) => number === null)) return { numbers: null, error: '缺少 x/y/w/h 或数值非法' }
    return { numbers, error: '' }
  }
  return { numbers: null, error: '不是 x,y,w,h 字符串或 {x,y,w,h} 对象' }
}

/**
 * 读一块「分率矩形」并做越界校验。
 * 取舍：越界就丢掉而不是夹到边上——夹边会把一个量错的位置伪装成有效模板，
 * 之后每帧都读错地方，比直接报 warning 难查得多。
 */
function readFractionRect(value) {
  const parsed = readRectNumbers(value)
  if (parsed.numbers === null) return { rect: null, error: parsed.error }
  const [x, y, w, h] = parsed.numbers
  if (!(w > 0) || !(h > 0)) return { rect: null, error: '宽高必须大于 0' }
  if (x < -EPSILON || y < -EPSILON || x + w > 1 + EPSILON || y + h > 1 + EPSILON) {
    return { rect: null, error: '超出 0..1 的分率范围（像素值请先换算）' }
  }
  const left = roundFraction(Math.max(0, x))
  const top = roundFraction(Math.max(0, y))
  const width = roundFraction(Math.min(w, 1 - left))
  const height = roundFraction(Math.min(h, 1 - top))
  if (!(width > 0) || !(height > 0)) return { rect: null, error: '区域太小' }
  return { rect: { x: left, y: top, w: width, h: height }, error: '' }
}

/**
 * linesInRegion 的矩形读取：字符串 / 数组 / 对象都收，对象允许只写 y/h
 * 表示一条横向长条（字幕带）；x 与 w 要么都给，要么都不给。
 */
function readRegionRect(rect) {
  if (isPlainObject(rect)) {
    const y = toNumber(rect.y)
    const h = toNumber(rect.h)
    if (y === null || h === null) return { rect: null, band: false, error: '缺少 y/h 或数值非法' }
    if (isAbsent(rect.x) && isAbsent(rect.w)) return { rect: { y, h }, band: true, error: '' }
    const x = toNumber(rect.x)
    const w = toNumber(rect.w)
    if (x === null || w === null) return { rect: null, band: false, error: 'x 与 w 必须同时给出' }
    return { rect: { x, y, w, h }, band: false, error: '' }
  }
  const parsed = readRectNumbers(rect)
  if (parsed.numbers === null) return { rect: null, band: false, error: parsed.error }
  const [x, y, w, h] = parsed.numbers
  return { rect: { x, y, w, h }, band: false, error: '' }
}

/** 行的文字：对象读 .text，纯字符串原样用（后者没有 y，只能进 unknown）。 */
function lineText(line) {
  if (typeof line === 'string') return line
  if (line !== null && typeof line === 'object') return String(line.text ?? '')
  return ''
}

/** 行的纵向分率；缺失时给 0，排序用，不代表它真的在顶上。 */
function lineY(line) {
  if (line === null || typeof line !== 'object') return 0
  const y = toNumber(line.y)
  return y === null ? 0 : y
}

/** 正则字面量要转义的字符。 */
function escapePattern(text) {
  return text.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&')
}

/**
 * 把图标占位换成中文。
 * 取舍：用一次正则替换（键按长度倒序）而不是逐个 split/join——逐个替换时，
 * 换出来的中文可能被下一条规则再次命中，出现预料之外的二次替换。替换值交给
 * 回调函数返回，避免值里的 $ 被当成替换语法。
 */
function applyIcons(text, iconMap) {
  if (!isPlainObject(iconMap)) return collapse(text)
  const pairs = Object.entries(iconMap)
    .filter(([from, to]) => typeof from === 'string' && from.trim() !== ''
      && (typeof to === 'string' || typeof to === 'number'))
    .sort((left, right) => right[0].length - left[0].length)
  if (pairs.length === 0) return collapse(text)
  const lookup = new Map(pairs.map(([from, to]) => [from, String(to)]))
  const pattern = new RegExp(pairs.map(([from]) => escapePattern(from)).join('|'), 'gu')
  return collapse(String(text).replace(pattern, (match) => lookup.get(match) ?? match))
}

/**
 * 归一化区域模板。
 *
 * 输入可以混着写：'x,y,w,h' 字符串、{x, y, w, h} 对象、[x, y, w, h] 数组都收；
 * 空值表示没配，安静地留 null；其余（少一段、不是数字、宽高为 0、负数、超出
 * 0..1）丢掉并给一条中文 warning——配置错误要让玩家看见，而不是变成「为什么
 * 一直读不到 HUD」。
 *
 * 只认 hud / inventory / map 三个角色，未知键原样忽略，方便以后加模板而不
 * 影响老配置。单位固定是分率：buildFacts 拿它的结果直接过滤 OCR 行。
 *
 * @param {unknown} input 形如 { hud: '0.02,0.03,0.2,0.1', inventory: {x,y,w,h}, map: '' }
 * @returns {{hud: {x:number,y:number,w:number,h:number}|null, inventory: {x:number,y:number,w:number,h:number}|null, map: {x:number,y:number,w:number,h:number}|null, warnings: string[]}}
 */
export function normalizeRegions(input) {
  const result = { hud: null, inventory: null, map: null, warnings: [] }
  if (input === undefined || input === null) return result
  if (!isPlainObject(input)) {
    result.warnings.push('区域配置应为对象（例如 hud: 0.02,0.03,0.2,0.1），已忽略')
    return result
  }
  for (const role of STORY_ROLES) {
    const value = input[role]
    if (isAbsent(value)) continue
    const parsed = readFractionRect(value)
    if (parsed.rect === null) {
      result.warnings.push(role + ': ' + previewValue(value) + ' ' + parsed.error + '，已忽略')
      continue
    }
    result[role] = parsed.rect
  }
  return result
}

/**
 * 取出一条矩形里纵向上落进去的 OCR 行。
 *
 * 判断只用 y：服务端返回的行只有行心（相对整图高度的分率），没有横向位置，
 * 所以矩形真正生效的只有 y..y+h 这一段；meta 会注明 vertical-only，免得
 * 调用方以为横向也筛过。行对象如果也带 x（分率），并且区域给全了 x/w，才会
 * 顺带按 x 过滤（此时 mode 变成 rect）——这是给以后带框的 OCR 留的路。
 *
 * unit='px' 时矩形按像素算：行 y 先乘 height 换成像素；没传 height 就干脆
 * 不过滤并说明原因，不拿一个猜出来的比例凑合。
 *
 * 返回的行按 y 升序（阅读顺序），且不改动入参数组。
 *
 * @param {object[]} lines [{ text, y, score }]，y 是相对整图高度的分率
 * @param {unknown} rect {x,y,w,h}、{y,h} 长条，或 'x,y,w,h' 字符串
 * @param {object} [options]
 * @param {'fraction'|'px'} [options.unit] 默认 fraction
 * @param {number} [options.height] unit='px' 时的整图高度（像素）
 * @param {number} [options.width] unit='px' 且行带 x 时的整图宽度（像素）
 * @returns {{lines: object[], meta: {unit: 'fraction'|'px', rect: object|null, mode: 'rect'|'vertical-only'|'none', verticalOnly: boolean, matched: number, note: string}}}
 */
export function linesInRegion(lines, rect, { unit = 'fraction', height = 0, width = 0 } = {}) {
  const mode = unit === 'px' ? 'px' : 'fraction'
  const meta = { unit: mode, rect: null, mode: 'none', verticalOnly: true, matched: 0, note: '' }
  const source = Array.isArray(lines) ? lines : []
  const shape = readRegionRect(rect)
  if (shape.rect === null) {
    meta.note = '区域不可用：' + shape.error
    return { lines: [], meta }
  }
  const region = shape.rect
  if (!(region.h > 0) || (!shape.band && !(region.w > 0))) {
    meta.note = '区域宽或高为 0，已跳过'
    return { lines: [], meta }
  }
  meta.rect = shape.band
    ? { y: region.y, h: region.h }
    : { x: region.x, y: region.y, w: region.w, h: region.h }

  let scale = 1
  if (mode === 'px') {
    const pixels = toNumber(height)
    if (pixels === null || pixels <= 0) {
      meta.note = '像素区域需要传入 height（整图高度），未过滤'
      return { lines: [], meta }
    }
    scale = pixels
  }
  const pixelsWide = mode === 'px' ? toNumber(width) : null
  const widthScale = pixelsWide !== null && pixelsWide > 0 ? pixelsWide : 0

  const top = region.y
  const bottom = region.y + region.h
  const left = shape.band ? 0 : region.x
  const right = shape.band ? 1 : region.x + region.w

  const vertical = []
  for (const line of source) {
    if (line === null || typeof line !== 'object') continue
    const y = toNumber(line.y)
    if (y === null) continue
    const yValue = mode === 'px' ? y * scale : y
    if (yValue < top - EPSILON || yValue > bottom + EPSILON) continue
    const x = shape.band ? null : toNumber(line.x)
    let xValue = null
    if (x !== null) xValue = mode === 'px' ? (widthScale > 0 ? x * widthScale : null) : x
    vertical.push({ line, xValue })
  }

  // 只有矩形带了 x/w、而且这一屏每一行都有 x，才谈得上横向过滤；否则老实
  // 声明 vertical-only，别让调用方以为横向也筛过。
  const horizontal = !shape.band && vertical.length > 0 && vertical.every((item) => item.xValue !== null)
  const rows = horizontal
    ? vertical.filter((item) => item.xValue >= left - EPSILON && item.xValue <= right + EPSILON)
    : vertical
  meta.mode = horizontal ? 'rect' : 'vertical-only'
  meta.verticalOnly = !horizontal
  meta.matched = rows.length
  const sorted = rows
    .map((item) => item.line)
    .sort((leftLine, rightLine) => (toNumber(leftLine.y) ?? 0) - (toNumber(rightLine.y) ?? 0))
  return { lines: sorted, meta }
}

/**
 * 把整屏 OCR 行按区域模板归并成事实。
 *
 * 每个区域：先按纵向归属取行，再把图标占位换成中文，去重后按 y 排序，最多留
 * 4 条；同一段文字被独立读到两次是两条支持（evidence: 2），而不是两条事实。
 * 区域顺序固定为 hud → inventory → map → 其他键，总数到 maxFacts 为止，这样
 * prompt 预算可预期；不做跨区域打分，因为「哪块区域更重要」没有可靠依据，猜
 * 错比截断更糟。
 *
 * regions 可以直接喂 normalizeRegions 的结果，也可以喂原始字符串/对象；本函数
 * 不产生 warning（校验走 normalizeRegions），配错的值当没配。hud / inventory /
 * map 之外的键（例如 text）记成 kind: text，给没有专门角色的文字区留个出口。
 *
 * 分数不过滤：低分行照样进 sourceLines，是否采信交给上层。
 *
 * @param {object} input
 * @param {object[]} [input.lines] [{ text, y, score }]；纯字符串只可能进 unknown
 * @param {object} [input.regions] 区域模板，分率矩形
 * @param {Record<string, string|number>} [input.iconMap] 如 { '@key': '钥匙', '*': '火把' }
 * @param {number} [input.maxFacts] 事实总上限，默认 12
 * @returns {{facts: Array<{kind: 'hud'|'inventory'|'map'|'text', text: string, evidence: 1|2, sourceLines: object[]}>, unknown: string[]}}
 */
export function buildFacts({ lines = [], regions = {}, iconMap = {}, maxFacts = DEFAULT_MAX_FACTS } = {}) {
  const source = Array.isArray(lines) ? lines : []
  const wanted = toNumber(maxFacts)
  const limit = wanted === null ? DEFAULT_MAX_FACTS : Math.max(0, Math.floor(wanted))
  const plan = []
  if (isPlainObject(regions)) {
    for (const role of STORY_ROLES) {
      if (isAbsent(regions[role])) continue
      const parsed = readFractionRect(regions[role])
      if (parsed.rect !== null) plan.push({ kind: role, rect: parsed.rect })
    }
    // 模板之外的键仍可能是「一块文字区」：给它 kind: text 比丢掉好，但排在三块
    // 故事区域之后，避免它抢走预算。
    for (const role of Object.keys(regions)) {
      if (STORY_ROLES.includes(role) || isAbsent(regions[role])) continue
      const parsed = readFractionRect(regions[role])
      if (parsed.rect !== null) plan.push({ kind: 'text', rect: parsed.rect })
    }
  }

  const facts = []
  const inside = new Set()
  for (const region of plan) {
    const rows = linesInRegion(source, region.rect).lines
    for (const line of rows) inside.add(line)
    // 到了上限也要把 inside 收全，否则被上限挡下的行会被误报成 unknown。
    if (facts.length >= limit) continue
    const grouped = new Map()
    for (const line of rows) {
      const text = applyIcons(lineText(line), iconMap)
      if (text === '') continue
      const key = dedupeKey(text)
      const seen = grouped.get(key)
      if (seen === undefined) {
        grouped.set(key, { text, y: lineY(line), count: 1, sourceLines: [line] })
        continue
      }
      // 同一个 OCR 结果被重复塞进来不算两条独立证据。
      if (seen.sourceLines.includes(line)) continue
      seen.count += 1
      seen.sourceLines.push(line)
    }
    const ordered = [...grouped.values()].sort((left, right) => left.y - right.y)
    for (const group of ordered.slice(0, REGION_FACT_LIMIT)) {
      if (facts.length >= limit) break
      facts.push({
        kind: region.kind,
        text: group.text,
        evidence: group.count >= 2 ? 2 : 1,
        sourceLines: group.sourceLines,
      })
    }
  }

  const unknown = []
  const unknownSeen = new Set()
  for (const line of source) {
    if (inside.has(line)) continue
    const text = collapse(lineText(line))
    if (text === '' || unknownSeen.has(text)) continue
    unknownSeen.add(text)
    unknown.push(text)
  }
  return { facts, unknown }
}

/**
 * 把事实压成一行中文，给不能看列表的地方（气泡、提示）用。
 *
 * 同区域的多条用「、」连，不同区域用「；」隔开；重复的文字只留一次；空输入
 * 返回空串而不是「无」，让调用方自己决定说什么。顺序照事实传入的顺序走，
 * buildFacts 的结果天然是 hud → inventory → map 的阅读顺序。
 *
 * @param {Array<{kind?: string, text?: string}>} facts
 * @returns {string}
 */
export function describeFacts(facts) {
  const list = Array.isArray(facts) ? facts : []
  const groups = new Map()
  for (const fact of list) {
    if (fact === null || typeof fact !== 'object') continue
    const text = collapse(fact.text)
    if (text === '') continue
    const kind = Object.hasOwn(KIND_LABELS, fact.kind) ? fact.kind : 'text'
    const texts = groups.get(kind) ?? []
    const key = dedupeKey(text)
    if (!texts.some((item) => item.key === key)) texts.push({ key, text })
    groups.set(kind, texts)
  }
  return [...groups.entries()]
    .map(([kind, texts]) => KIND_LABELS[kind] + '：' + texts.map((item) => item.text).join('、'))
    .join('；')
}
