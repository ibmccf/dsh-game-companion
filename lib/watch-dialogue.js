/** Resolve the destination only when an automatic notice is ready to send. */
export function createWatchDialogueRouter({ controller, dedicated, shadow, fallbackId }) {
  const dedicatedId = 'session-game-companion-watch'
  let boundId = ''
  const pending = new Map()

  function bind(agent) {
    const id = agent?.session?.header?.id ?? agent?.session?.id ?? agent?.id
    if (typeof id === 'string' && id && id !== dedicatedId && id !== fallbackId) boundId = id
  }

  async function recover(service, id) {
    const result = await service.resolveAgent(id)
    if (result.agent) return result.agent
    if (result.error?.code === 'session/not-found') return null
    throw result.error ?? new Error('Unable to resolve watch session')
  }

  async function destination(service, preferred, id, valid) {
    if (preferred) {
      const agent = await recover(service, preferred)
      if (agent) return agent
    }
    const existing = await recover(service, id)
    if (existing || !valid()) return existing
    const created = await service.create({ sessionId: id })
    // The Host may omit its optional title service. A title failure should
    // leave this session reusable and must not block its first reminder.
    if (typeof service.rename === 'function') {
      try { await service.rename({ sessionId: created.sessionId, title: '肥鱼实况' }) } catch {}
    }
    return recover(service, created.sessionId)
  }

  async function resolve(valid) {
    if (shadow() || !valid()) return null
    const service = controller()
    if (!service) throw new Error('会话控制器不可用，无法发送盯屏提醒')
    const useDedicated = dedicated()
    const preferred = useDedicated ? '' : boundId
    const id = useDedicated ? dedicatedId : fallbackId
    const key = JSON.stringify([id, preferred])
    const stillValid = () => !shadow() && dedicated() === useDedicated && valid()
    let request = pending.get(key)
    if (!request) {
      request = destination(service, preferred, id, stillValid).finally(() => pending.delete(key))
      pending.set(key, request)
    }
    const agent = await request
    if (!stillValid() || (!useDedicated && preferred !== boundId)) return null
    // A deleted binding resolves to the fallback. Its replies must follow the same route.
    if (preferred && (agent?.session?.header?.id ?? agent?.session?.id ?? agent?.id) === fallbackId) boundId = ''
    return agent
  }

  function targetId() { return dedicated() ? dedicatedId : boundId || fallbackId }

  return { bind, resolve, targetId }
}
