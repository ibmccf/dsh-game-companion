/** Conservative extraction of story facts that matter to a mystery. */

const PATTERNS = [
  { re: /(原来|其实|真相|说明|意味着|证明|揭示)/, reason: 'revelation', weight: 1 },
  { re: /(不是.{0,10}而是|两个世界|两个.{0,6}(人|身份|登里|和树|恋人|情侣)|一对)/, reason: 'identity', weight: 2 },
  { re: /(已经|早就|原来|其实).{0,16}(死|死亡|身亡|遇难|车祸|事故)/, reason: 'death', weight: 2 },
  { re: /(死|死亡|身亡|遇难|车祸|事故).{0,12}(新闻|报道|说|揭示|原来)/, reason: 'death', weight: 2 },
  { re: /(连接|连通|入口|出口|传送|通往|机关|密码|钥匙|门后)/, reason: 'world-rule', weight: 2 },
  { re: /(只有.{0,14}才|禁止|必须|规律|规则|顺序|不能.{0,8}(打开|离开|回头|说话|关门|出去))/, reason: 'rule', weight: 2 },
]

function normalize(value) {
  return String(value === undefined || value === null ? '' : value)
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 120)
}

/**
 * Return only strong narrative clues; ordinary dialogue should stay out.
 * @param {string} text
 * @param {{max?: number}} [options]
 * @returns {{value: string, confidence: number, reason: string}[]}
 */
export function extractNarrativeClues(text, { max = 3 } = {}) {
  const value = normalize(text)
  if (value.length < 6 || value.length > 160) return []
  let score = 0
  const reasons = []
  for (const pattern of PATTERNS) {
    if (!pattern.re.test(value)) continue
    score += pattern.weight
    if (!reasons.includes(pattern.reason)) reasons.push(pattern.reason)
  }
  if (score < 2) return []
  const confidence = Math.min(0.95, 0.55 + score * 0.1)
  return [{ value, confidence, reason: reasons.join('+') }].slice(0, Math.max(1, Math.round(Number(max) || 3)))
}
