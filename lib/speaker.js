/**
 * Who is speaking, as far as one line can tell.
 *
 * The 2026-12-05 review: the companion repeatedly treated a portrait as the
 * speaker. A crying reaction portrait next to a line made it say "she laughed
 * and said she had no regrets"; a new frame's portrait inherited the previous
 * speaker's line. The reliable evidence is explicit: a self-introduction, or a
 * name used as a vocative at the start of a line. A portrait proves presence,
 * not authorship.
 *
 * This module extracts that evidence and merges names into one cast without
 * guessing aliases (墨庚/小黑 must be linked by the game's own wording, not by
 * the plugin's assumption).
 *
 * @module dsh-game-companion/lib/speaker
 */

const SELF_INTRO_RES = [
  /我叫\s*([\u4e00-\u9fff]{2,4}?)(?=[，,。！？啦呢啊吧…\s]|$)/gu,
  /我的名字(?:是|叫)\s*([\u4e00-\u9fff]{2,4}?)(?=[，,。！？啦呢啊吧…\s]|$)/gu,
  /我是\s*([\u4e00-\u9fff]{2,4}?)(?=[，,。！？啦呢啊吧…\s]|$)/gu,
]

const ADDRESS_RE = /^([\u4e00-\u9fff]{2,4})[，,：:]/u

function pushName(list, name) {
  const value = String(name || '').trim()
  if (value.length < 2) return
  if (!list.includes(value)) list.push(value)
}

/**
 * @param {object} [input]
 * @param {string} [input.text]
 * @param {boolean} [input.portrait] a portrait/立绘 was visible for this frame
 * @returns {{level: 'self'|'addressed'|'portrait'|'none', names: string[]}}
 */
export function speakerEvidence({ text = '', portrait = false } = {}) {
  const line = String(text === undefined || text === null ? '' : text)
  const names = []
  for (const re of SELF_INTRO_RES) {
    re.lastIndex = 0
    for (const match of line.matchAll(re)) pushName(names, match[1])
  }
  if (names.length > 0) return { level: 'self', names }
  const address = ADDRESS_RE.exec(line.trim())
  if (address) return { level: 'addressed', names: [address[1]] }
  if (portrait === true) return { level: 'portrait', names: [] }
  return { level: 'none', names: [] }
}

/**
 * A small cast table: one entity per explicit name, with the evidence that
 * introduced it. Aliases are only linked when the caller supplies the relation
 * (`link`), because "the black-haired man" being 小黑 is a story inference.
 *
 * @param {object} [options]
 * @param {number} [options.limit]
 */
export function createCast({ limit = 40 } = {}) {
  const cap = Math.max(1, Math.min(200, Math.round(Number(limit) || 40)))
  let seq = 0
  const entities = new Map()

  function keyOf(name) {
    return String(name || '').normalize('NFKC').replace(/[\s·・|｜:：]+/gu, '').toLowerCase()
  }

  function ensure(name, at) {
    const key = keyOf(name)
    if (key === '') return null
    let entity = entities.get(key)
    if (entity === undefined) {
      seq += 1
      entity = {
        id: 'ch-' + String(seq).padStart(3, '0'),
        name: String(name).trim(),
        key,
        aliases: [],
        firstSeen: at,
        lastSeen: at,
        evidence: [],
        selfIntroduced: false,
      }
      entities.set(key, entity)
      while (entities.size > cap) entities.delete(entities.keys().next().value)
    }
    entity.lastSeen = at
    return entity
  }

  /**
   * Observe one line. Returns the speaker level and the entity ids mentioned.
   *
   * @param {object} input
   * @param {string} input.text
   * @param {number} [input.at]
   * @param {string} [input.evId]
   * @param {boolean} [input.portrait]
   */
  function observe({ text = '', at = Date.now(), evId = '', portrait = false } = {}) {
    const evidence = speakerEvidence({ text, portrait })
    const ids = []
    for (const name of evidence.names) {
      const entity = ensure(name, Number(at) || Date.now())
      if (entity === null) continue
      if (evidence.level === 'self') entity.selfIntroduced = true
      if (evId !== '' && !entity.evidence.includes(evId)) entity.evidence.push(evId)
      ids.push(entity.id)
    }
    return { level: evidence.level, names: evidence.names, entityIds: ids }
  }

  /** Link two names as the same person. Only call when the game says so. */
  function link(name, alias) {
    const left = ensure(name, Date.now())
    const right = ensure(alias, Date.now())
    if (left === null || right === null || left === right) return null
    for (const item of [right.name, ...right.aliases]) {
      if (!left.aliases.includes(item) && item !== left.name) left.aliases.push(item)
    }
    left.selfIntroduced = left.selfIntroduced || right.selfIntroduced
    left.evidence = [...new Set([...left.evidence, ...right.evidence])]
    entities.delete(right.key)
    return left
  }

  function list() {
    return [...entities.values()].map((entity) => ({ ...entity, aliases: [...entity.aliases], evidence: [...entity.evidence] }))
  }

  function reset() {
    seq = 0
    entities.clear()
  }

  return { observe, link, list, reset, size: () => entities.size }
}
