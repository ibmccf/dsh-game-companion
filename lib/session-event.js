/**
 * Read one Host session event without assuming a single envelope shape.
 *
 * The 2026-12-05 review found the plugin listening for `event.data.message`
 * while the real `user/message` records for that session were flat
 * (`data: { role, content, source, id }`). A player question therefore never
 * reached `notePlayerAsk`, so banter never deferred and the notice ladder never
 * saw a player ask. The reply mirror had the same assumption.
 *
 * This module accepts both shapes:
 *
 *   nested: { data: { message: { role, content, source, id } } }
 *   flat:   { data: { role, content, source, id } }
 *
 * and returns a small normalized message. Pure, so a recorded session line can
 * be replayed in a test.
 *
 * @module dsh-game-companion/lib/session-event
 */

function normalizeContent(content) {
  if (typeof content === 'string') return content
  if (!Array.isArray(content)) return ''
  let text = ''
  for (const block of content) {
    if (block && block.type === 'text' && typeof block.text === 'string') text += block.text + ' '
  }
  return text
}

/**
 * Normalize a session message object.
 *
 * @param {unknown} raw
 * @returns {{role: string, id: string, source: object|null, content: Array|string, text: string}|null}
 */
export function normalizeSessionMessage(raw) {
  if (raw === null || typeof raw !== 'object') return null
  const role = typeof raw.role === 'string' ? raw.role : ''
  const hasContent = Array.isArray(raw.content) || typeof raw.content === 'string'
  if (role === '' && !hasContent) return null
  return {
    role,
    id: typeof raw.id === 'string' ? raw.id : '',
    source: raw.source && typeof raw.source === 'object' ? raw.source : null,
    content: raw.content,
    text: normalizeContent(raw.content).trim(),
  }
}

/**
 * Read a message from either envelope. `data.message` wins when it is a real
 * message; otherwise the flat `data` is treated as the message.
 *
 * @param {unknown} event
 * @returns {{role: string, id: string, source: object|null, content: Array|string, text: string}|null}
 */
export function sessionMessageOf(event) {
  if (event === null || typeof event !== 'object') return null
  const data = event.data && typeof event.data === 'object' ? event.data : null
  if (data === null) return null
  const nested = normalizeSessionMessage(data.message)
  if (nested !== null) return nested
  return normalizeSessionMessage(data)
}

/** The user message in this event, or null when it is not a user turn. */
export function userMessageOf(event) {
  const message = sessionMessageOf(event)
  if (message === null || message.role !== 'user') return null
  return message
}

/** The assistant text in this event, or '' when the event carries none. */
export function assistantTextOf(event) {
  const message = sessionMessageOf(event)
  if (message === null || message.role !== 'assistant') return ''
  return message.text
}

/** Source kind from a message, normalized to '' when absent. */
export function messageSourceKind(message) {
  const source = message && message.source
  return source && typeof source.kind === 'string' ? source.kind : ''
}
