/** A rolling low percentile, not a subtraction: changes above the floor keep their full weight. */
export function createNoiseFloor({ size = 128, warmup = 16 } = {}) {
  const samples = []
  return {
    floor(fixedThreshold) {
      if (samples.length < warmup) return 0
      const sorted = [...samples].sort((a, b) => a - b)
      return Math.min(0.02, fixedThreshold, sorted[Math.floor((sorted.length - 1) * 0.1)])
    },
    push(ratio) {
      if (!Number.isFinite(ratio) || ratio < 0 || ratio > 1) return
      samples.push(ratio)
      if (samples.length > size) samples.shift()
    },
    reset() { samples.length = 0 },
  }
}
