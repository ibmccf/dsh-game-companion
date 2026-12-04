/**
 * Traditional → Simplified normalisation, **for matching only**.
 *
 * The game under test ships Traditional subtitles while the chrome whitelist is
 * written in Simplified, so 「關閉彈幕」 sailed past a filter that already knew
 * 「关闭弹幕」. Keeping a second whitelist would mean every future addition has to
 * be written twice and drift apart; converting the candidate string once is the
 * cheaper invariant.
 *
 * Two limits are deliberate:
 *
 *   1. The map is **partial**. It covers player chrome and the most common
 *      dialogue characters, not the whole script. A blanket 覆→复 or 乾→干
 *      corrupts real words (覆盖, 乾隆), and this module never needs to read a
 *      novel.
 *   2. The result is **never displayed or stored**. Subtitles stay exactly as the
 *      game drew them; only the comparison sees the converted form.
 *
 * This is not OpenCC and should not grow into it: if a future feature needs real
 * conversion, take a dependency rather than expanding this table.
 *
 * @module dsh-game-companion/lib/hanzi
 */

/**
 * Whole-word forms where a character-level rule would be wrong or where the
 * Traditional wording differs beyond glyph substitution.
 *
 * 回覆→回复 is here instead of a 覆→复 rule because 覆 is correct in 覆盖.
 */
const PHRASES = [
  ['回覆', '回复'],
  ['全螢幕', '全屏'],
  ['螢幕', '屏幕'],
  ['儲存', '保存'],
  ['載入中', '加载中'],
  ['登入', '登录'],
  // 設定 and 设置 are different words, not two spellings of 设定.
  ['設定', '设置'],
]

/** Character-level substitutions. Pairs are [traditional, simplified]. */
const CHARS = [
  // chrome vocabulary
  ['發', '发'], ['舉', '举'], ['報', '报'], ['記', '记'], ['筆', '笔'], ['點', '点'],
  ['讚', '赞'], ['幣', '币'], ['關', '关'], ['訂', '订'], ['閱', '阅'], ['彈', '弹'],
  ['閉', '闭'], ['標', '标'], ['螢', '荧'], ['暫', '暂'], ['繼', '继'], ['續', '续'],
  ['靜', '静'], ['設', '设'], ['確', '确'], ['認', '认'], ['儲', '储'], ['註', '注'],
  ['冊', '册'], ['評', '评'], ['論', '论'], ['頂', '顶'], ['熱', '热'], ['門', '门'],
  ['開', '开'], ['遊', '游'], ['戲', '戏'], ['讀', '读'], ['檔', '档'], ['載', '载'],
  ['單', '单'], ['選', '选'], ['項', '项'], ['動', '动'], ['環', '环'], ['畫', '画'],
  ['質', '质'],
  // common dialogue characters: enough to keep short lines comparable
  ['這', '这'], ['個', '个'], ['們', '们'], ['說', '说'], ['麼', '么'], ['時', '时'],
  ['會', '会'], ['來', '来'], ['對', '对'], ['過', '过'], ['還', '还'], ['進', '进'],
  ['種', '种'], ['實', '实'], ['現', '现'], ['裡', '里'], ['與', '与'], ['為', '为'],
  ['沒', '没'], ['無', '无'], ['問', '问'], ['間', '间'], ['見', '见'], ['應', '应'],
  ['該', '该'], ['頭', '头'], ['體', '体'], ['聲', '声'], ['聽', '听'], ['話', '话'],
  ['語', '语'], ['讓', '让'], ['給', '给'], ['從', '从'], ['東', '东'], ['車', '车'],
  ['錢', '钱'], ['兒', '儿'], ['兩', '两'], ['幾', '几'], ['樣', '样'], ['誰', '谁'],
  ['帶', '带'], ['處', '处'], ['邊', '边'], ['遠', '远'], ['離', '离'], ['麼', '么'],
]

const PHRASE_MAP = new Map(PHRASES)
const CHAR_MAP = new Map(CHARS)
const CHAR_PATTERN = new RegExp('[' + CHARS.map(([trad]) => trad).join('') + ']', 'g')

/**
 * Convert a string to Simplified for comparison.
 *
 * Unknown characters pass through unchanged, so mixed and non-Chinese text is
 * safe. Idempotent: converting an already-Simplified string is a no-op.
 *
 * @param {string} text
 * @returns {string}
 */
export function toSimplified(text) {
  const raw = String(text === undefined || text === null ? '' : text)
  if (raw === '') return ''

  let out = raw
  for (const [from, to] of PHRASE_MAP) out = out.split(from).join(to)

  return out.replace(CHAR_PATTERN, (ch) => CHAR_MAP.get(ch) || ch)
}

/**
 * Both spellings of a line, de-duplicated, for matching against a whitelist.
 *
 * Callers check `forms.some(...)` instead of writing the comparison twice.
 *
 * @param {string} text
 * @returns {string[]}
 */
export function matchForms(text) {
  const raw = String(text === undefined || text === null ? '' : text).trim()
  if (raw === '') return []
  const simplified = toSimplified(raw)
  return simplified === raw ? [raw] : [raw, simplified]
}
