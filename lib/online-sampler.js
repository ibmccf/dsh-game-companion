/** Online visual sampler. Coverage is conditional on successful capture, not a promise that the source never stalls. */
export function createOnlineSampler({ units = 0.3, maxGapMs = 6000, frameLimit = 0 } = {}) {
  let start = null, last = null, accumulated = 0, saved = 0, largestGapMs = 0
  return {
    observe({ at, ratio = 0, minGapMs = 0, floor = 0 }) {
      start ??= at
      if (frameLimit > 0 && saved >= frameLimit) return 'limit'
      if (Number.isFinite(ratio) && ratio > floor) accumulated += Math.min(1, ratio)
      const gap = at - (last ?? start)
      if (last !== null && gap < minGapMs) return null
      if (accumulated >= units) return 'change'
      if (last === null || gap >= Math.max(maxGapMs, minGapMs)) return 'fill'
      return null
    },
    commit(at) {
      if (start !== null) largestGapMs = Math.max(largestGapMs, at - (last ?? start))
      last = at
      accumulated = 0
      saved += 1
    },
    resetSource() {
      start = null
      last = null
      accumulated = 0
    },
    snapshot(now, minGapMs = 0) {
      return { saved, lastAt: last, maxGapMs: Math.max(maxGapMs, minGapMs), largestGapMs,
        sinceLastMs: start === null ? null : Math.max(0, now - (last ?? start)),
        limited: frameLimit > 0 && saved >= frameLimit }
    },
  }
}
