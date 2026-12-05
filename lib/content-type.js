/**
 * Content-type classification: is this room the story, a bonus mode, an easter
 * egg, the credits, or a debug leftover?
 *
 * A horror game's finale often looks like the main story until a menu appears; a
 * special room looks like an easter egg until you notice it is a bonus menu. So
 * the record is allowed to be *revised*, but a revision must write `history` —
 * silently overwriting an earlier classification would make a debrief lie about
 * what the plugin believed and when.
 *
 * Pure and evidence-driven: the model supplies observed features, the plugin
 * turns them into a type + confidence, and a later observation can overturn it.
 *
 * @module dsh-game-companion/lib/content-type
 */

export const CONTENT_TYPES = Object.freeze([
  'main_story',
  'bonus',
  'bonus_menu',
  'easter_egg',
  'credits',
  'debug',
])

const LABELS = Object.freeze({
  main_story: '主线',
  bonus: '附加内容',
  bonus_menu: '特典菜单',
  easter_egg: '彩蛋',
  credits: '制作名单',
  debug: '调试残留',
})

/** Readable Chinese label for a content type. */
export function contentTypeLabel(type) {
  return LABELS[type] || String(type || '未知')
}

/**
 * Classify one room from observed features.
 *
 * Order matters: debug/credits are unambiguous, a menu beats "bonus", and the
 * default is the main story. `confidence` is a small authored score, not a
 * probability; it exists so a low-confidence guess can be revised more readily.
 *
 * @param {object} features
 * @param {boolean} [features.debug]
 * @param {boolean} [features.credits]
 * @param {boolean} [features.menu]
 * @param {boolean} [features.bonus]
 * @param {boolean} [features.fourthWall]
 * @param {string} [features.name]
 * @param {string[]} [features.evidence]
 * @returns {{contentType: string, confidence: number, evidence: string[], reason: string}}
 */
export function classifyContent(features = {}) {
  const evidence = Array.isArray(features.evidence)
    ? [...new Set(features.evidence.map((id) => String(id).trim()).filter(Boolean))]
    : []
  if (features.debug === true) {
    return { contentType: 'debug', confidence: 0.95, evidence, reason: '调试文本/开发菜单' }
  }
  if (features.credits === true) {
    return { contentType: 'credits', confidence: 0.95, evidence, reason: '滚动制作名单/版权页' }
  }
  if (features.menu === true) {
    return { contentType: 'bonus_menu', confidence: 0.8, evidence, reason: '可交互菜单（选项/光标）' }
  }
  if (features.bonus === true) {
    return { contentType: 'bonus', confidence: 0.65, evidence, reason: '非主线的附加房间' }
  }
  if (features.fourthWall === true) {
    return { contentType: 'easter_egg', confidence: 0.6, evidence, reason: '打破第四面墙/对玩家说话' }
  }
  return {
    contentType: 'main_story',
    confidence: 0.5,
    evidence,
    reason: features.name ? '未发现特典/菜单证据（' + String(features.name).slice(0, 20) + '）' : '未发现特殊证据',
  }
}

/**
 * Validate one stored classification record.
 *
 * @param {object} input
 * @param {number} [at]
 * @returns {object|null}
 */
export function normalizeClassification(input = {}, at = Date.now()) {
  const roomId = String(input.roomId || '').trim()
  if (roomId === '') return null
  const contentType = CONTENT_TYPES.includes(input.contentType) ? input.contentType : 'main_story'
  const history = Array.isArray(input.history)
    ? input.history.slice(-20).map((entry) => ({
      t: Number(entry && entry.t) || 0,
      contentType: CONTENT_TYPES.includes(entry && entry.contentType) ? entry.contentType : 'main_story',
      reason: String((entry && entry.reason) || '').slice(0, 120),
      evidence: Array.isArray(entry && entry.evidence) ? entry.evidence.slice(0, 10) : [],
    }))
    : []
  return {
    roomId,
    name: String(input.name || '').slice(0, 40),
    contentType,
    confidence: Number.isFinite(Number(input.confidence)) ? Math.max(0, Math.min(1, Number(input.confidence))) : 0.5,
    evidence: Array.isArray(input.evidence) ? input.evidence.slice(0, 20) : [],
    reason: String(input.reason || '').slice(0, 120),
    history,
    updatedAt: Number(input.updatedAt) || at,
  }
}

/**
 * Merge a new classification into the record, writing history on a change.
 *
 * @param {object|null} previous the stored record, if any
 * @param {object} next raw classification (see classifyContent)
 * @param {number} [at]
 * @returns {{record: object, changed: boolean, from: string|null}}
 */
export function revise(previous, next, at = Date.now()) {
  const normalized = normalizeClassification({
    roomId: next.roomId,
    name: next.name,
    contentType: next.contentType,
    confidence: next.confidence,
    evidence: next.evidence,
    reason: next.reason,
    history: previous && Array.isArray(previous.history) ? previous.history : [],
    updatedAt: at,
  }, at)
  if (normalized === null) return { record: null, changed: false, from: null }
  const from = previous ? String(previous.contentType || '') : null
  const changed = from !== null && from !== normalized.contentType
  if (changed) {
    normalized.history = [
      ...normalized.history,
      {
        t: Number(previous.updatedAt) || at,
        contentType: previous.contentType,
        reason: String(previous.reason || '').slice(0, 120),
        evidence: Array.isArray(previous.evidence) ? previous.evidence.slice(0, 10) : [],
      },
    ].slice(-20)
  }
  return { record: normalized, changed, from }
}

/**
 * One line for the prompt: what has been classified so far.
 *
 * @param {object[]} records
 * @param {{budget?: number}} [options]
 * @returns {string}
 */
export function formatContentDigest(records, { budget = 200 } = {}) {
  const list = Array.isArray(records) ? records : []
  if (list.length === 0) return ''
  const lines = list.slice(0, 8).map((record) => {
    const label = contentTypeLabel(record.contentType)
    const mark = record.confidence >= 0.8 ? '' : '（待确认）'
    return (record.name ? record.name + '：' : record.roomId + '：') + label + mark
  })
  let text = lines.join('；')
  if (text.length > budget) text = text.slice(0, Math.max(0, budget - 1)) + '…'
  return text
}
