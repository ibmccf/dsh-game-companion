#!/usr/bin/env node
/**
 * End-to-end smoke for the semantic layer: client + index + de-dupe + recall.
 *
 * The unit tests use fake vectors; this talks to a real sidecar with a real
 * model, so it is the only check that proves the pieces agree on shapes (512
 * floats, unit length), on caching, and on what a threshold actually decides.
 *
 * Usage:
 *   python embed/service.py --port 8769
 *   node tools/semantic-smoke.mjs [--endpoint http://127.0.0.1:8769]
 *
 * @module dsh-game-companion/tools/semantic-smoke
 */

import { createEmbedClient } from '../lib/embed-client.js'
import { planDedup, selectRecall } from '../lib/semantic.js'

function arg(name, fallback) {
  const index = process.argv.indexOf('--' + name)
  return index === -1 ? fallback : process.argv[index + 1]
}

const endpoint = String(arg('endpoint', 'http://127.0.0.1:8769')).replace(/\/+$/, '')
const checks = []
const check = (name, ok) => { checks.push({ name, ok }) }

const client = createEmbedClient({ endpoint, timeoutMs: 2000 })
const health = await client.health()
check('sidecar answers /health', health !== null)
if (health === null || health.model === null) {
  for (const item of checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.name)
  console.log('FAIL no model loaded; run tools/get-embed-model.ps1 first')
  process.exit(1)
}
check('a model is loaded with 512 dimensions', health.dim === 512)

// Invented near-paraphrases exercise both thresholds without using archived replies.
const texts = [
  '港口的灯塔在大雾中亮起，给晚归的船只指路。',
  '海港的灯塔穿透浓雾，为夜里归港的船引路。',
  '烘焙前把面团放入冰箱冷藏半小时。',
]
const first = await client.embed(texts)
check('embed returns one vector per text', first !== null && first.vectors.length === texts.length)
const unit = first !== null && first.vectors.every((vector) => {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
  return Math.abs(norm - 1) < 1e-3
})
check('every vector is unit length', unit)

const second = await client.embed(texts)
check('the cache returns the same vectors', second !== null && second.vectors[0].every((value, index) => Math.abs(value - first.vectors[0][index]) < 1e-6))

const [candidate, related, unrelated] = first.vectors
const strict = planDedup({
  candidate: { text: texts[0], at: 1000, vector: candidate },
  recent: [{ text: texts[1], at: 900, vector: related }],
  threshold: 0.92,
})
check('0.92 does not call a paraphrase a duplicate', strict.duplicate === false)
const loose = planDedup({
  candidate: { text: texts[0], at: 1000, vector: candidate },
  recent: [{ text: texts[1], at: 900, vector: related }],
  threshold: 0.6,
})
check('0.60 does call it a duplicate', loose.duplicate === true)

const recall = selectRecall({
  hits: [
    { text: texts[1], at: 0, score: strict.bestScore, kind: 'memory' },
    { text: texts[2], at: 0, score: 0.2, kind: 'subtitle' },
  ],
  topN: 3,
  budget: 180,
  now: 100000,
})
// selectRecall ranks and budgets; the threshold is the caller's job, so the
// related line must come first and the block must fit the budget.
check('recall ranks the related line first and fits the budget',
  recall.lines[0].text === texts[1] && recall.chars <= 180)

for (const item of checks) console.log((item.ok ? 'PASS ' : 'FAIL ') + item.name)
const failed = checks.filter((item) => !item.ok).length
console.log(failed === 0 ? 'all semantic checks passed' : failed + ' check(s) failed')
process.exit(failed === 0 ? 0 : 1)
