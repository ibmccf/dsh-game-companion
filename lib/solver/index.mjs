/**
 * Deterministic puzzle solvers: the part of "solving" that must not be guessed.
 *
 * The model reads the screen and words the hint; this module answers the narrow
 * question "given these constraints, how many assignments satisfy them?" and
 * *never* hands the answer back through a tool. Candidates stay inside the plugin
 * (they go into the spoiler vault); the model only sees `status` and `count`.
 *
 * Pure and dependency-free. Each solver returns the same envelope:
 *
 *   { status: 'unique'|'multiple'|'none'|'invalid'|'unavailable',
 *     count, candidates?, reason, elapsedMs }
 *
 * `none` is a verdict about the *constraints*, not an invitation to relax them:
 * in a horror puzzle it usually means an OCR digit was misread, and the prompt
 * tells the model to re-check the evidence frame.
 *
 * @module dsh-game-companion/lib/solver
 */

export const KINDS = Object.freeze([
  'permutation',
  'combination',
  'arithmetic',
  'sequence',
  'base',
  'classicalCipher',
  'sliding',
  'smt',
])

/** State cap for the sliding puzzle: BFS explodes well before this. */
export const MAX_SLIDING_STATES = 200_000

/** Default cap on internally enumerated candidates. */
export const DEFAULT_MAX_CANDIDATES = 20

const now = () => Date.now()

const text = (value) => String(value === undefined || value === null ? '' : value).trim()

function fail(status, reason, started) {
  return { status, count: 0, reason, elapsedMs: now() - started }
}

// ---------------------------------------------------------------------------
// Constraint DSL (spec §8.1)
// ---------------------------------------------------------------------------

function valueOf(side, assignment) {
  if (!side || typeof side !== 'object') return undefined
  if ('const' in side) return side.const
  if ('var' in side) return assignment[Number(side.var)]
  if ('set' in side) return Array.isArray(side.set) ? side.set : []
  return undefined
}

function compare(op, left, right) {
  switch (op) {
    case 'eq': return left === right
    case 'ne': return left !== right
    case 'lt': return left < right
    case 'gt': return left > right
    case 'lte': return left <= right
    case 'gte': return left >= right
    case 'in': return Array.isArray(right) && right.some((item) => item === left)
    default: return null
  }
}

/**
 * Validate the DSL before touching any solver.
 *
 * @param {object} spec
 * @returns {{ok: boolean, reason: string}}
 */
export function validateSpec(spec) {
  if (!spec || typeof spec !== 'object' || Array.isArray(spec)) return { ok: false, reason: 'constraints 必须是对象' }
  const kind = text(spec.kind)
  if (!KINDS.includes(kind)) return { ok: false, reason: '未知的 kind：' + (kind || '(空)') + '（可选 ' + KINDS.join('/') + '）' }
  if (spec.domain !== undefined && (typeof spec.domain !== 'object' || spec.domain === null || Array.isArray(spec.domain))) {
    return { ok: false, reason: 'domain 必须是对象' }
  }
  if (spec.constraints !== undefined && !Array.isArray(spec.constraints)) return { ok: false, reason: 'constraints 必须是数组' }
  if (['permutation', 'combination', 'arithmetic'].includes(kind)) {
    const domain = spec.domain
    const hasLength = domain && Number.isFinite(Number(domain.length)) && Number(domain.length) > 0
    const hasValues = domain && Array.isArray(domain.values) && domain.values.length > 0
    if (!hasLength && !hasValues) return { ok: false, reason: kind + ' 需要 domain.length 或 domain.values' }
  }
  const constraints = Array.isArray(spec.constraints) ? spec.constraints : []
  for (const [index, rule] of constraints.entries()) {
    if (!rule || typeof rule !== 'object' || typeof rule.op !== 'string') {
      return { ok: false, reason: '第 ' + (index + 1) + ' 条约束缺少 op' }
    }
    const op = rule.op
    if (['eq', 'ne', 'lt', 'gt', 'lte', 'gte', 'in'].includes(op)) {
      if (!rule.lhs || !rule.rhs) return { ok: false, reason: '第 ' + (index + 1) + ' 条约束缺少 lhs/rhs' }
    } else if (op === 'sum') {
      if (!Array.isArray(rule.vars) || !Number.isFinite(Number(rule.eq))) {
        return { ok: false, reason: '第 ' + (index + 1) + ' 条 sum 约束需要 vars 与 eq' }
      }
    } else if (op === 'parity') {
      if (!Number.isInteger(Number(rule.var))) return { ok: false, reason: '第 ' + (index + 1) + ' 条 parity 约束需要 var' }
    } else if (op === 'concat') {
      if (!Array.isArray(rule.vars)) return { ok: false, reason: '第 ' + (index + 1) + ' 条 concat 约束需要 vars' }
      if (typeof rule.matches !== 'string') return { ok: false, reason: '第 ' + (index + 1) + ' 条 concat 约束需要 matches 正则' }
      try {
        new RegExp(rule.matches)
      } catch {
        return { ok: false, reason: '第 ' + (index + 1) + ' 条 concat 的 matches 不是合法正则' }
      }
    } else if (op === 'max_first') {
      // no payload
    } else if (op === 'all_different') {
      // no payload
    } else {
      return { ok: false, reason: '第 ' + (index + 1) + ' 条约束的 op 不认识：' + op }
    }
  }
  return { ok: true, reason: '' }
}

/** Does one assignment satisfy every constraint? */
export function satisfies(assignment, constraints = []) {
  for (const rule of constraints) {
    const op = rule.op
    if (op === 'sum') {
      const total = rule.vars.reduce((sum, index) => sum + (Number(assignment[Number(index)]) || 0), 0)
      if (total !== Number(rule.eq)) return false
    } else if (op === 'max_first') {
      const first = Number(assignment[0])
      for (let i = 1; i < assignment.length; i += 1) if (Number(assignment[i]) >= first) return false
    } else if (op === 'all_different') {
      if (new Set(assignment).size !== assignment.length) return false
    } else if (op === 'parity') {
      const value = Number(assignment[Number(rule.var)])
      if (!Number.isFinite(value)) return false
      if ((value % 2 === 1) !== (rule.odd !== false)) return false
    } else if (op === 'concat') {
      const joined = rule.vars.map((index) => String(assignment[Number(index)])).join('')
      if (!new RegExp(rule.matches).test(joined)) return false
    } else {
      const left = valueOf(rule.lhs, assignment)
      const right = valueOf(rule.rhs, assignment)
      const ok = compare(op, left, right)
      if (ok === null || ok !== true) return false
    }
  }
  return true
}

// ---------------------------------------------------------------------------
// Enumerators
// ---------------------------------------------------------------------------

function* permutations(values, length, distinct) {
  const picked = []
  const used = new Set()
  function* walk() {
    if (picked.length === length) {
      yield picked.slice()
      return
    }
    const seen = new Set()
    for (const value of values) {
      if (distinct && used.has(value)) continue
      if (!distinct && seen.has(value)) continue
      seen.add(value)
      used.add(value)
      picked.push(value)
      yield* walk()
      picked.pop()
      used.delete(value)
    }
  }
  yield* walk()
}

function* combinations(values, length) {
  const picked = []
  function* walk(start) {
    if (picked.length === length) {
      yield picked.slice()
      return
    }
    for (let i = start; i < values.length; i += 1) {
      picked.push(values[i])
      yield* walk(i + 1)
      picked.pop()
    }
  }
  yield* walk(0)
}

function numericDomain(domain = {}, fallbackLength) {
  const raw = Array.isArray(domain.values) ? domain.values : null
  const values = raw !== null ? raw.map(Number).filter(Number.isFinite) : null
  const length = Number.isFinite(Number(fallbackLength))
    ? Math.max(1, Math.round(Number(fallbackLength)))
    : (values !== null ? values.length : 4)
  return { values, length }
}

function collect(generator, constraints, maxCandidates, deadline) {
  const candidates = []
  let scanned = 0
  for (const candidate of generator) {
    scanned += 1
    if ((scanned & 255) === 0 && now() > deadline) return { candidates, timedOut: true }
    if (satisfies(candidate, constraints)) {
      candidates.push(candidate)
      if (candidates.length > maxCandidates) return { candidates, overflow: true }
    }
  }
  return { candidates, timedOut: false }
}

function envelope(candidates, started, { overflow = false } = {}) {
  const elapsedMs = now() - started
  if (candidates.length === 0) {
    return { status: 'none', count: 0, reason: '约束自相矛盾；线索可能读错，请回看证据帧', elapsedMs }
  }
  if (candidates.length > 1 && overflow) {
    return { status: 'multiple', count: candidates.length, reason: '候选超过上限，线索不足', elapsedMs }
  }
  return {
    status: candidates.length === 1 ? 'unique' : 'multiple',
    count: candidates.length,
    candidates,
    reason: candidates.length === 1 ? '' : '线索不足，存在多个满足约束的解',
    elapsedMs,
  }
}

// ---------------------------------------------------------------------------
// Solvers
// ---------------------------------------------------------------------------

function solveArrangement(spec, started, options, combinadic) {
  const constraints = Array.isArray(spec.constraints) ? spec.constraints : []
  const { values, length } = numericDomain(spec.domain, spec.domain && spec.domain.length)
  const pool = values === null ? Array.from({ length: 10 }, (_, i) => i) : values
  if (pool.length === 0) return fail('invalid', 'domain.values 为空', started)
  if (!combinadic && length > pool.length && spec.domain && spec.domain.distinct !== false) {
    return fail('invalid', 'permutation 的长度大于可选值个数', started)
  }
  const generator = combinadic
    ? combinations(pool, length)
    : permutations(pool, length, !(spec.domain && spec.domain.distinct === false))
  const { candidates, timedOut, overflow } = collect(generator, constraints, options.maxCandidates, started + options.timeoutMs)
  if (timedOut) return fail('unavailable', '枚举超时；线索不足或约束太宽', started)
  return envelope(candidates, started, { overflow })
}

function solveSequence(spec, started) {
  const domain = spec.domain && typeof spec.domain === 'object' ? spec.domain : {}
  const terms = (Array.isArray(domain.terms) ? domain.terms : []).map(Number).filter(Number.isFinite)
  if (terms.length < 3) return fail('invalid', 'sequence 需要至少 3 个已知项（domain.terms）', started)
  const typed = text(domain.type).toLowerCase()
  const nexts = []
  const diff = terms[1] - terms[0]
  const sameDiff = terms.every((value, index) => index === 0 || value - terms[index - 1] === diff)
  const ratio = terms[1] / terms[0]
  const sameRatio = Number.isFinite(ratio) && ratio !== 0 && terms.every((value, index) => index === 0 || value / terms[index - 1] === ratio)
  const fib = terms.every((value, index) => index < 2 || value === terms[index - 1] + terms[index - 2])
  const prime = terms.every((value) => isPrime(value))
  if (typed === '' || typed === 'auto' || typed === 'arithmetic' || typed === 'ap') {
    if (sameDiff) nexts.push(terms[terms.length - 1] + diff)
  }
  if (typed === '' || typed === 'auto' || typed === 'geometric' || typed === 'gp') {
    if (sameRatio) nexts.push(Math.round(terms[terms.length - 1] * ratio * 1e6) / 1e6)
  }
  if (typed === '' || typed === 'auto' || typed === 'fibonacci') {
    if (fib) nexts.push(terms[terms.length - 1] + terms[terms.length - 2])
  }
  if (typed === '' || typed === 'auto' || typed === 'prime') {
    if (prime) nexts.push(nextPrime(terms[terms.length - 1]))
  }
  const unique = [...new Set(nexts)]
  if (unique.length === 0) return fail('none', '无法从已知项确定数列规则', started)
  if (unique.length > 1) {
    return { status: 'multiple', count: unique.length, reason: '多套规则都成立（等差/等比/斐波那契/质数）', elapsedMs: now() - started }
  }
  const expected = domain.next
  if (expected !== undefined && Number(expected) !== unique[0]) {
    return fail('none', '推导出的下一项与 domain.next 不符', started)
  }
  return { status: 'unique', count: 1, candidates: [unique[0]], reason: '', elapsedMs: now() - started }
}

function isPrime(value) {
  const n = Number(value)
  if (!Number.isInteger(n) || n < 2) return false
  for (let i = 2; i * i <= n; i += 1) if (n % i === 0) return false
  return true
}

function nextPrime(value) {
  let candidate = Math.floor(Number(value)) + 1
  while (!isPrime(candidate)) candidate += 1
  return candidate
}

function solveBase(spec, started) {
  const domain = spec.domain && typeof spec.domain === 'object' ? spec.domain : {}
  const raw = text(domain.value)
  if (raw === '') return fail('invalid', 'base 需要 domain.value', started)
  const from = Number.isFinite(Number(domain.from)) ? Math.round(Number(domain.from)) : 10
  const to = Number.isFinite(Number(domain.to)) ? Math.round(Number(domain.to)) : 2
  if (from < 2 || from > 36 || to < 2 || to > 36) return fail('invalid', '进制必须在 2–36 之间', started)
  const n = parseInt(raw, from)
  if (!Number.isFinite(n)) return fail('invalid', 'domain.value 不是合法的 ' + from + ' 进制数', started)
  const converted = n.toString(to).toUpperCase()
  const expected = text(domain.expected).toUpperCase()
  if (expected !== '' && expected !== converted) return fail('none', '换算结果与 domain.expected 不符', started)
  return { status: 'unique', count: 1, candidates: [converted], elapsedMs: now() - started, reason: '' }
}

const MORSE = {
  A: '.-', B: '-...', C: '-.-.', D: '-..', E: '.', F: '..-.', G: '--.', H: '....', I: '..', J: '.---',
  K: '-.-', L: '.-..', M: '--', N: '-.', O: '---', P: '.--.', Q: '--.-', R: '.-.', S: '...', T: '-',
  U: '..-', V: '...-', W: '.--', X: '-..-', Y: '-.--', Z: '--..',
  0: '-----', 1: '.----', 2: '..---', 3: '...--', 4: '....-', 5: '.....', 6: '-....', 7: '--...', 8: '---..', 9: '----.',
}

function caesar(textValue, shift) {
  return textValue.replace(/[a-z]/gi, (ch) => {
    const base = ch >= 'a' && ch <= 'z' ? 97 : 65
    return String.fromCharCode(((ch.charCodeAt(0) - base - shift + 26 * 4) % 26) + base)
  })
}

function affine(textValue, a, b) {
  const modInverse = (value, mod) => {
    for (let i = 1; i < mod; i += 1) if ((value * i) % mod === 1) return i
    return null
  }
  const inverse = modInverse(((a % 26) + 26) % 26, 26)
  if (inverse === null) return null
  return textValue.replace(/[a-z]/gi, (ch) => {
    const base = ch >= 'a' && ch <= 'z' ? 97 : 65
    const x = ch.charCodeAt(0) - base
    return String.fromCharCode(((inverse * (x - b + 26 * 4)) % 26) + base)
  })
}

function railFenceDecode(textValue, rails) {
  const r = Math.max(2, Math.round(rails))
  const pattern = []
  let rail = 0
  let step = 1
  for (let i = 0; i < textValue.length; i += 1) {
    pattern.push(rail)
    if (rail === 0) step = 1
    else if (rail === r - 1) step = -1
    rail += step
  }
  const rows = Array.from({ length: r }, () => [])
  const counts = Array.from({ length: r }, () => 0)
  for (const p of pattern) counts[p] += 1
  let offset = 0
  for (let i = 0; i < r; i += 1) {
    rows[i] = textValue.slice(offset, offset + counts[i]).split('')
    offset += counts[i]
  }
  const out = []
  for (const p of pattern) out.push(rows[p].shift())
  return out.join('')
}

function solveCipher(spec, started) {
  const domain = spec.domain && typeof spec.domain === 'object' ? spec.domain : {}
  const cipher = text(domain.cipher).toLowerCase() || 'caesar'
  const input = text(domain.text)
  if (input === '') return fail('invalid', 'classicalCipher 需要 domain.text', started)
  if (cipher === 'caesar') {
    const expected = text(domain.expected)
    if (Number.isFinite(Number(domain.shift))) {
      const plain = caesar(input, Math.round(Number(domain.shift)))
      if (expected !== '' && plain.toUpperCase() !== expected.toUpperCase()) return fail('none', '凯撒位移解出的文本与 expected 不符', started)
      return { status: 'unique', count: 1, candidates: [plain], reason: '', elapsedMs: now() - started }
    }
    if (expected !== '') {
      const hits = []
      for (let shift = 1; shift < 26; shift += 1) if (caesar(input, shift).toUpperCase() === expected.toUpperCase()) hits.push(shift)
      if (hits.length === 0) return fail('none', '没有任何位移能解出 expected', started)
      if (hits.length > 1) return { status: 'multiple', count: hits.length, reason: '多个位移都成立', elapsedMs: now() - started }
      return { status: 'unique', count: 1, candidates: [caesar(input, hits[0])], reason: '', elapsedMs: now() - started }
    }
    return { status: 'unavailable', count: 0, reason: '凯撒需要 domain.shift 或 domain.expected 才能定解', elapsedMs: now() - started }
  }
  if (cipher === 'affine') {
    const a = Math.round(Number(domain.a))
    const b = Math.round(Number(domain.b))
    if (!Number.isFinite(a) || !Number.isFinite(b)) return fail('invalid', 'affine 需要 domain.a 与 domain.b', started)
    const plain = affine(input, a, b)
    if (plain === null) return fail('invalid', 'affine 的 a 与 26 不互质，无法解密', started)
    const expected = text(domain.expected)
    if (expected !== '' && plain.toUpperCase() !== expected.toUpperCase()) return fail('none', '仿射解出的文本与 expected 不符', started)
    return { status: 'unique', count: 1, candidates: [plain], reason: '', elapsedMs: now() - started }
  }
  if (cipher === 'morse') {
    const upper = input.toUpperCase()
    const decoded = upper.split(/\s+/).map((code) => {
      const hit = Object.entries(MORSE).find(([, value]) => value === code)
      return hit ? hit[0] : '?'
    }).join('')
    const expected = text(domain.expected).toUpperCase()
    if (expected !== '' && decoded !== expected) return fail('none', '摩斯解码结果与 expected 不符', started)
    return { status: 'unique', count: 1, candidates: [decoded], reason: '', elapsedMs: now() - started }
  }
  if (cipher === 'railfence') {
    if (!Number.isFinite(Number(domain.rails))) return fail('invalid', 'railfence 需要 domain.rails', started)
    const decoded = railFenceDecode(input, Number(domain.rails))
    const expected = text(domain.expected)
    if (expected !== '' && decoded.toUpperCase() !== expected.toUpperCase()) return fail('none', '栅栏解码结果与 expected 不符', started)
    return { status: 'unique', count: 1, candidates: [decoded], reason: '', elapsedMs: now() - started }
  }
  return fail('unavailable', '不支持的古典密码：' + cipher + '（支持 caesar/affine/morse/railfence）', started)
}

function solveSliding(spec, started, options) {
  const domain = spec.domain && typeof spec.domain === 'object' ? spec.domain : {}
  const start = Array.isArray(domain.start) ? domain.start.map(Number) : null
  const goal = Array.isArray(domain.goal) ? domain.goal.map(Number) : null
  if (!start || !goal || start.length !== goal.length) return fail('invalid', 'sliding 需要等长的 domain.start 与 domain.goal', started)
  const size = Math.round(Math.sqrt(start.length))
  if (size * size !== start.length) return fail('invalid', 'sliding 的格子数必须是完全平方数', started)
  const key = (board) => board.join(',')
  const goalKey = key(goal)
  if (key(start) === goalKey) return { status: 'unique', count: 1, candidates: [start], reason: '', elapsedMs: now() - started }
  // Level BFS: stop after the first level that reaches the goal, so a solvable
  // board does not pay for exploring the whole 9!/2 state space. The state cap
  // still protects against an unsolvable board.
  let frontier = [start]
  const seen = new Set([key(start)])
  let solutions = 0
  while (frontier.length > 0) {
    if (seen.size > MAX_SLIDING_STATES) return fail('unavailable', '滑块状态超过 ' + MAX_SLIDING_STATES + ' 上限', started)
    if (now() - started > options.timeoutMs) return fail('unavailable', '滑块搜索超时', started)
    const nextFrontier = []
    for (const board of frontier) {
      const zero = board.indexOf(0)
      const row = Math.floor(zero / size)
      const col = zero % size
      for (const [dr, dc] of [[-1, 0], [1, 0], [0, -1], [0, 1]]) {
        const r = row + dr
        const c = col + dc
        if (r < 0 || r >= size || c < 0 || c >= size) continue
        const next = board.slice()
        next[zero] = next[r * size + c]
        next[r * size + c] = 0
        const nextKey = key(next)
        if (seen.has(nextKey)) continue
        seen.add(nextKey)
        if (nextKey === goalKey) {
          solutions += 1
          continue
        }
        nextFrontier.push(next)
      }
    }
    if (solutions > 0) break
    frontier = nextFrontier
  }
  if (solutions === 0) return fail('none', '从初始局面无法到达目标局面', started)
  return { status: solutions === 1 ? 'unique' : 'multiple', count: solutions, reason: solutions === 1 ? '' : '存在多条最短路径', elapsedMs: now() - started }
}

// ---------------------------------------------------------------------------
// Public entry points
// ---------------------------------------------------------------------------

/**
 * Solve one puzzle specification.
 *
 * @param {object} spec §8.1 DSL
 * @param {{maxCandidates?: number, timeoutMs?: number}} [options]
 * @returns {{status: string, count: number, candidates?: any[], reason: string, elapsedMs: number}}
 */
export function solve(spec, { maxCandidates = DEFAULT_MAX_CANDIDATES, timeoutMs = 2000 } = {}) {
  const started = now()
  const checked = validateSpec(spec)
  if (!checked.ok) return { status: 'invalid', count: 0, reason: checked.reason, elapsedMs: now() - started }
  const options = {
    maxCandidates: Math.max(1, Math.min(1000, Math.round(Number(maxCandidates) || DEFAULT_MAX_CANDIDATES))),
    timeoutMs: Math.max(50, Math.min(60000, Math.round(Number(timeoutMs) || 2000))),
  }
  try {
    switch (spec.kind) {
      case 'permutation':
        return solveArrangement(spec, started, options, false)
      case 'combination':
        return solveArrangement(spec, started, options, true)
      case 'arithmetic':
        return solveArrangement(spec, started, options, false)
      case 'sequence':
        return solveSequence(spec, started)
      case 'base':
        return solveBase(spec, started)
      case 'classicalCipher':
        return solveCipher(spec, started)
      case 'sliding':
        return solveSliding(spec, started, options)
      default:
        return { status: 'unavailable', count: 0, reason: 'kind=' + spec.kind + ' 需要 Z3 侧车', elapsedMs: now() - started }
    }
  } catch (error) {
    return { status: 'invalid', count: 0, reason: error instanceof Error ? error.message : String(error), elapsedMs: now() - started }
  }
}

/**
 * Does a candidate the player typed satisfy this spec?
 *
 * Used by `game_puzzle verify`. Deliberately boolean-only: the caller must not
 * learn which other candidates exist.
 *
 * @param {object} spec
 * @param {string|number[]} candidate
 * @returns {{match: boolean, reason: string}}
 */
export function verify(spec, candidate) {
  const checked = validateSpec(spec)
  if (!checked.ok) return { match: false, reason: checked.reason }
  const kind = spec.kind
  const raw = Array.isArray(candidate) ? candidate : String(candidate === undefined || candidate === null ? '' : candidate)
  if (kind === 'permutation' || kind === 'combination' || kind === 'arithmetic') {
    const { values, length } = numericDomain(spec.domain, spec.domain && spec.domain.length)
    const pool = values === null ? Array.from({ length: 10 }, (_, i) => i) : values
    const digits = Array.isArray(raw)
      ? raw.map(Number)
      : raw.replace(/[^\d]/g, '').split('').map(Number)
    if (digits.length !== length) return { match: false, reason: '候选长度不是 ' + length }
    const allowed = new Set(pool)
    if (digits.some((digit) => !Number.isFinite(digit) || !allowed.has(digit))) return { match: false, reason: '候选里有不在 domain.values 里的数字' }
    const constraints = Array.isArray(spec.constraints) ? spec.constraints : []
    if (kind === 'combination' && [...digits].sort((a, b) => a - b).join() !== digits.join()) {
      return { match: false, reason: '组合类答案需要升序（或按线索规定的顺序）' }
    }
    const ok = satisfies(digits, constraints)
    return ok ? { match: true, reason: '' } : { match: false, reason: '不满足约束' }
  }
  const result = solve(spec, { maxCandidates: 50 })
  if (result.status !== 'unique') return { match: false, reason: '无法唯一定解，不能验证（' + result.status + '）' }
  const answer = result.candidates[0]
  const normalize = (value) => String(Array.isArray(value) ? value.join('') : value).replace(/\s+/g, '').toUpperCase()
  return normalize(answer) === normalize(raw)
    ? { match: true, reason: '' }
    : { match: false, reason: '与解不一致' }
}

/** Readable Chinese label for a solver status. */
export function statusLabel(status) {
  switch (status) {
    case 'unique': return '唯一解'
    case 'multiple': return '多个候选（线索不足）'
    case 'none': return '无解（线索可能读错，请回看证据帧）'
    case 'invalid': return '约束 DSL 不合法'
    case 'unavailable': return '求解器不可用'
    default: return String(status || '未知')
  }
}
