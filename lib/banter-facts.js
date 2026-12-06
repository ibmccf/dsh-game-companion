/** Conservative events from trusted, timestamped OCR; no inference from idle or sound. */
const WAVE = /^(?:第\s*(\d{1,3})\s*[波轮]|(?:当前\s*)?波次\s*[:：]?\s*(\d{1,3})(?:\s*\/\s*\d{1,3})?|(?:current\s+)?wave\s+(\d{1,3})(?:\s*\/\s*\d{1,3})?)$/iu
const OBJECTIVE = /^([\p{L}\p{N}][\p{L}\p{N} ·]{0,17}?)\s*[:：]?\s*(\d{1,3})\s*\/\s*(\d{1,3})$/u
const OBJECTIVE_NAME = /^(?:目标\s*[:：]?\s*|任务\s*[:：]?\s*|收集\s*[:：]?\s*|objective\b|collect\b|王之颅)/iu
const VICTORY = /^(?:胜利|战斗胜利|挑战成功|游戏胜利|关卡完成|通关成功|victory|stage clear)[!！。]?$/iu
const DEFEAT = /^(?:战斗失败|挑战失败|游戏失败|defeat|game over)[!！。]?$/iu
const RETURN = /^(?:返回标题|回到标题|返回主菜单|return to title|back to title)$/iu
const NEW_RUN = /^(?:开始游戏|新游戏|开始新一局|new game|start game)$/iu

export function readGameFacts(lines) {
  const rows = (Array.isArray(lines) ? lines : []).map((line) => ({
    text: String(typeof line === 'string' ? line : line?.text || '').normalize('NFKC').trim(),
    score: typeof line === 'string' ? null : line?.score,
  })).filter(({ score }) => score == null || score === 0 || score >= 0.68)
  const result = []
  for (const { text } of rows) {
    const wave = WAVE.exec(text)
    const objective = OBJECTIVE.exec(text)
    const outcome = VICTORY.test(text) ? 'victory' : DEFEAT.test(text) ? 'defeat' : ''
    if (wave) {
      const number = Number(wave[1] || wave[2] || wave[3])
      if (number > 0) result.push({ kind: 'wave', key: 'wave:' + number, text: '当前第 ' + number + ' 波', number, priority: 1 })
    } else if (objective && OBJECTIVE_NAME.test(objective[1]) && Number(objective[3]) > 0 && Number(objective[2]) === Number(objective[3])) {
      const target = objective[1].trim()
      result.push({ kind: 'objective', key: 'objective:' + target.toLowerCase() + ':' + Number(objective[3]), text: target + ' ' + Number(objective[3]) + '/' + Number(objective[3]), priority: 2 })
    } else if (outcome && (rows.some((other) => RETURN.test(other.text)) || /^(?:游戏|战斗|挑战|关卡|通关|stage |game )/iu.test(text))) {
      result.push({ kind: 'result', key: 'result:' + outcome, text: outcome === 'victory' ? '本局结算：胜利' : '本局结算：失败', priority: 3 })
    } else if (NEW_RUN.test(text)) {
      result.push({ kind: 'boundary', key: 'new-run' })
    }
  }
  return [...new Map(result.map((item) => [item.key, item])).values()]
}

export function createFactTracker({ ttlMs = 25_000, gapMs = 9000 } = {}) {
  const pending = new Map()
  const consumed = new Set()
  let previous = new Map()
  let previousAt = 0
  let boundary = 0
  let maxWave = 0
  let run = 0
  function clear({ newRun = true } = {}) {
    pending.clear()
    previous.clear()
    previousAt = 0
    boundary = 0
    if (newRun) {
      consumed.clear()
      maxWave = 0
      run += 1
    }
  }
  function observe(lines, { at, sampleId, frame = '' } = {}) {
    if (!Number.isFinite(at) || at <= previousAt || sampleId == null) return []
    for (const [id, fact] of pending) if (fact.expiresAt <= at) pending.delete(id)
    const reading = readGameFacts(lines)
    const isBoundary = reading.some((item) => item.kind === 'boundary')
    if (isBoundary) {
      if (boundary === 1) {
        clear()
        boundary = 2
      } else if (boundary === 0) {
        boundary = 1
      }
      previousAt = at
      previous.clear()
      return []
    }
    boundary = 0
    const current = new Map(reading.map((item) => [item.key, { sampleId, at }]))
    const found = []
    for (const item of reading) {
      const earlier = previous.get(item.key)
      if (!earlier || earlier.sampleId === sampleId || at - earlier.at > gapMs) continue
      const id = run + ':' + item.key
      if (consumed.has(id) || pending.has(id) || (item.kind === 'wave' && item.number < maxWave)) continue
      if (item.kind === 'wave') {
        maxWave = item.number
        for (const [key, fact] of pending) if (fact.kind === 'wave') pending.delete(key)
      }
      if (item.kind === 'result') pending.clear()
      const fact = { ...item, id, observedAt: at, expiresAt: at + ttlMs, evidence: { frame, sampleId } }
      pending.set(id, fact)
      found.push(fact)
    }
    previousAt = at
    previous = current
    return found
  }
  function next(now = Date.now()) {
    for (const [id, fact] of pending) if (fact.expiresAt <= now) pending.delete(id)
    return [...pending.values()].sort((a, b) => b.priority - a.priority || b.observedAt - a.observedAt)[0] || null
  }
  function consume(fact) {
    pending.delete(fact.id)
    consumed.add(fact.id)
    if (consumed.size > 200) consumed.delete(consumed.values().next().value)
  }
  return { clear, observe, next, consume }
}

export function composeFactMessage({ fact, avoided = [] }) {
  const avoid = avoided.slice(-5).map((line) => String(line).slice(0, 40)).join(' / ')
  return '[肥鱼实况·事实吐槽] 下面只有已观察到的游戏画面文字，不是用户发言。\n'
    + '【事实】' + fact.text + '\n' + (avoid ? '刚说过（别重复）：' + avoid + '\n' : '')
    + '只对这条事实自然反应一句，40 字内；不推断操作、外观、人物或剧情，不针对玩家本人；没有值得说的就回「无」，否则以 🐟 开头。'
}
