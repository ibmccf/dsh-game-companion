import { randomUUID } from 'node:crypto'

/** A delivery is one review segment. Facts are immutable; analysis is a separate row. */
export function createWatchRecord() {
  let pending = null
  return {
    pending: () => pending,
    stage(facts, directory) {
      if (pending) return null
      pending = { id: randomUUID(), facts, directory, delivered: false, writing: false }
      return pending
    },
    delivered(segment) { if (pending === segment) segment.delivered = true },
    discard(segment) { if (pending === segment) pending = null },
    async conclude(id, text, write) {
      const segment = pending
      if (!segment || segment.id !== id || !segment.delivered || segment.writing) return false
      const analysis = String(text ?? '').trim()
      if (!analysis || /^(待补(?:分析)?|待分析|没看|未分析)[。.]?$/.test(analysis)) return false
      segment.writing = true
      try {
        await write(segment, analysis.slice(0, 1600))
        if (pending === segment) pending = null
        return true
      } finally {
        segment.writing = false
      }
    },
  }
}

export function watchRecordMarkdown(rows) {
  const notes = new Map(rows.filter(row => row.kind === 'analysis').map(row => [row.id, row.text]))
  const close = new Map(rows.filter(row => row.kind === 'not-delivered').map(row => [row.id, row.reason]))
  const clock = at => new Date(at).toISOString()
  return ['# 逐段观看记录', ...rows.filter(row => row.kind === 'facts').map(row => {
    const { from, to, frames = [], speech = [] } = row
    return [`## ${clock(from)} → ${clock(to)} (${row.id})`, '### 采集事实',
      ...frames.map(frame => `- 画面 ${clock(frame.at)}：${frame.path}`),
      ...speech.map(line => `- 语音 ${clock(line.at)}：${line.text}`),
      ...(frames.length === 0 ? ['- 无存帧可引用；不代表画面没有变化。'] : []),
      '### 模型分析', notes.get(row.id) ?? (close.has(row.id) ? '没有交付：' + close.get(row.id) : '未提交')].join('\n')
  })].join('\n\n') + '\n'
}
