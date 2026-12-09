// DSH one-shot adapter. No Agent, inbox, tools or Session events are involved.
const skippedCodes = new Set(['NO_ADAPTER', 'MISSING_CREDENTIAL', 'AUTH', 'INVALID_MODEL_INFO', 'INVALID_CALL_CONFIG'])

export async function runSilentReviewCall({ llm, selection, messages, signal, maxOutputTokens }) {
  if (typeof llm?.prepareCall !== 'function') return { skipped: 'no-llm' }
  const provider = selection?.provider
  const model = selection?.model
  if (!provider || !model) return { skipped: 'no-route' }
  signal.throwIfAborted()
  try {
    const call = await llm.prepareCall({ provider, model, maxTokens: maxOutputTokens, temperature: 0.2 }, signal, (controls, info) => {
      const efforts = info.reasoning?.efforts ?? []
      const id = efforts.find((effort) => /^(off|none|disabled)$/i.test(effort.id))?.id ?? efforts[0]?.id
      return id === undefined ? controls : { ...controls, reasoningEffort: id }
    })
    signal.throwIfAborted()
    const request = Object.freeze({ ...call.config, system: messages[0].content, messages: Object.freeze([
      Object.freeze({ role: 'user', content: Object.freeze([Object.freeze({ type: 'text', text: messages[1].content })]) }),
    ]), signal })
    let text = ''
    let toolCalls = false
    let finishReason
    let usage
    for await (const chunk of call.stream(request)) {
      signal.throwIfAborted()
      if (chunk.type === 'tool-call-delta' || (chunk.type === 'block-start' && chunk.blockType === 'tool-call')) toolCalls = true
      if (chunk.type === 'text-delta') {
        text += chunk.text
        if (Buffer.byteLength(text, 'utf8') > 4096) return { finishReason: 'oversized', usage }
      }
      if (chunk.type === 'usage') usage = chunk.usage
      if (chunk.type !== 'finish') continue
      finishReason = chunk.reason.kind
      if (finishReason === 'error') {
        const code = chunk.reason.failure?.code
        if (code === 'RATE_LIMIT' || code === 'HTTP_429') throw Object.assign(new Error('rate-limit'), { status: 429 })
        if (skippedCodes.has(code)) return { skipped: 'unavailable-route' }
        throw new Error('silent-review-model-error')
      }
      if (finishReason === 'tool-calls') toolCalls = true
    }
    signal.throwIfAborted()
    return { text, finishReason, toolCalls: toolCalls ? ['unexpected'] : [], usage }
  } catch (error) {
    signal.throwIfAborted()
    if (error?.code === 'RATE_LIMIT' || error?.code === 'HTTP_429') throw Object.assign(new Error('rate-limit'), { status: 429 })
    if (skippedCodes.has(error?.code)) return { skipped: 'unavailable-route' }
    throw error
  }
}
