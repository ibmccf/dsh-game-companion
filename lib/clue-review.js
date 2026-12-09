import { extractClues } from './clue-extract.js'
import { clueSourceNoise } from './clue-eligibility.js'

export { clueSourceNoise }

const maxCandidates = 6
const maxSupport = 6
const maxRecentRows = 100
const maxChanges = 6
const correctionWindowMs = 15_000
const highConfidence = 0.85
const lowConfidence = 0.75
const clean = (value) => typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : ''
const active = (clue) => clue?.clueId && clue.layer === 'observation' && !clue.quarantined && clue.status !== 'quarantined'
const linked = (clue, puzzles) => Boolean(clue.linkedPuzzles?.length || puzzles.some((puzzle) => puzzle.clues?.includes(clue.clueId)))
const sourceScope = (row) => clean(row?.contextId || row?.provenance?.contextId)
const sceneScope = (row) => clean(row?.sceneId || row?.provenance?.sceneId)
const validTime = (row) => Number.isFinite(row?.t) && row.t > 0
const positiveVideo = (row) => row?.insideVideo === true || row?.provenance?.insideVideo === true

function nearby(a, b) {
  return validTime(a) && validTime(b) && Math.abs(a.t - b.t) <= correctionWindowMs
}

function differsByOne(oldValue, value) {
  const before = [...oldValue]
  const after = [...value]
  if (Math.abs(before.length - after.length) > 1) return false
  if (before.length === after.length) return before.filter((char, index) => char !== after[index]).length === 1
  const longer = before.length > after.length ? before : after
  const shorter = before.length > after.length ? after : before
  const difference = shorter.findIndex((char, index) => char !== longer[index])
  return difference === -1 || shorter.slice(difference).every((char, index) => char === longer[difference + index + 1])
}

function readings(row, kind) {
  return row?.source === 'ocr' && !clueSourceNoise(row)
    ? extractClues(clean(row.text)).filter((item) => item.kind === kind)
    : []
}

// Require the same token slot in an otherwise identical line and enough
// surrounding text to distinguish a field label from a bare code or timer.
function slot(row, reading) {
  const line = clean(row.text)
  const before = line.slice(0, reading.span[0]).trimEnd()
  const after = line.slice(reading.span[1]).trimStart()
  return (before + after).match(/\p{L}/gu)?.length >= 2 ? JSON.stringify([before, after]) : ''
}

function possibleSupport(clue, oldRows, row) {
  const original = clean(clue.value)
  return oldRows.some((old) => nearby(old, row) && (!sourceScope(old) || !sourceScope(row) || sourceScope(old) === sourceScope(row))
    && (!sceneScope(old) || !sceneScope(row) || sceneScope(old) === sceneScope(row)))
    && readings(row, clue.kind).some((item) => differsByOne(original, item.value))
}

function makeLookup(evidence) {
  if (typeof evidence === 'function') return evidence
  const byId = new Map()
  for (const row of evidence) {
    if (!row?.evId) continue
    byId.set(row.evId, byId.has(row.evId) ? null : row)
  }
  return (id) => byId.get(id)
}

/** Select a bounded set of suspicious observations and possible OCR corroboration. */
export function selectClueReviewCandidates({ clues = [], puzzles = [], evidence = [], limit = maxCandidates } = {}) {
  const lookup = makeLookup(evidence)
  const ranked = []
  const recentRows = evidence.filter((row) => row?.evId && lookup(row.evId) && row.source === 'ocr' && validTime(row))
    .sort((a, b) => b.t - a.t).slice(0, maxRecentRows)
  for (const clue of clues.filter(active)) {
    const evidenceIds = [...new Set(clue.evidence ?? [])]
    if (!evidenceIds.length) continue
    const oldRows = evidenceIds.map(lookup).filter(Boolean)
    const noiseCount = oldRows.filter((row) => clueSourceNoise(row)).length
    const supportIds = recentRows.filter((row) => !evidenceIds.includes(row.evId)
      && possibleSupport(clue, oldRows, row)).slice(0, maxSupport).map((row) => row.evId)
    if (!noiseCount && !supportIds.length) continue
    const reason = noiseCount === evidenceIds.length ? 'external-evidence' : noiseCount ? 'mixed-evidence' : 'possible-ocr-error'
    ranked.push({ clueId: clue.clueId, kind: clue.kind, value: clue.value, location: clue.location || '', evidenceIds,
      supportIds, linked: linked(clue, puzzles), reason, lastSeen: clue.lastSeen || 0 })
  }
  const priority = { 'external-evidence': 0, 'mixed-evidence': 1, 'possible-ocr-error': 2 }
  const count = Number.isSafeInteger(limit) ? Math.max(0, Math.min(maxCandidates, limit)) : maxCandidates
  return ranked.sort((a, b) => priority[a.reason] - priority[b.reason] || b.lastSeen - a.lastSeen)
    .slice(0, count).map(({ lastSeen: _lastSeen, ...candidate }) => candidate)
}

function corroborated(clue, value, oldRows, supportRows, candidateRows) {
  if (!differsByOne(clean(clue.value), clean(value)) || oldRows.some((row) => !row)) return false
  const frames = new Set()
  const times = new Set()
  for (const row of supportRows) {
    if (!row || !row.frame || !validTime(row) || !(row.score >= highConfidence) || !positiveVideo(row)) continue
    const corrected = readings(row, clue.kind).find((item) => item.value === clean(value))
    const context = corrected && slot(row, corrected)
    if (!context) continue
    const aligns = oldRows.every((old) => {
      if (!old.frame || old.frame === row.frame || old.t === row.t || !nearby(old, row) || !positiveVideo(old)
        || !(old.score > 0 && old.score <= lowConfidence) || !sourceScope(old) || sourceScope(old) !== sourceScope(row)
        || !sceneScope(old) || sceneScope(old) !== sceneScope(row) || !old.region || old.region !== row.region) return false
      const original = readings(old, clue.kind).find((item) => item.value === clean(clue.value))
      return original && slot(old, original) === context
    })
    const conflictingReading = candidateRows.some((other) => positiveVideo(other) && nearby(other, row)
      && sourceScope(other) === sourceScope(row) && sceneScope(other) === sceneScope(row) && other.region === row.region
      && readings(other, clue.kind).some((item) => item.value !== clean(value) && slot(other, item) === context))
    if (aligns && !conflictingReading && !frames.has(row.frame) && !times.has(row.t)) {
      frames.add(row.frame)
      times.add(row.t)
    }
  }
  return frames.size >= 2
}

/** Validate only proposals tied to the sent candidates and recheck against live rows. */
export function validateClueReviewChanges({ changes = [], candidates = [], clues = [], puzzles = [], evidence = [] } = {}) {
  if (!Array.isArray(changes) || changes.length > maxChanges) return []
  const lookup = makeLookup(evidence)
  const sent = new Map(candidates.map((candidate) => [candidate.clueId, candidate]))
  const decisions = []
  for (const change of changes) {
    if (!change || !['quarantine', 'correct'].includes(change.action)) continue
    if (changes.filter((other) => other?.clueId === change.clueId).length !== 1) continue
    const candidate = sent.get(change.clueId)
    const matches = clues.filter((item) => item.clueId === change.clueId)
    const [clue] = matches
    if (!candidate || matches.length !== 1 || !active(clue) || candidate.value !== clue.value || candidate.kind !== clue.kind) continue
    const oldIds = [...new Set(clue.evidence ?? [])]
    if (!oldIds.length || oldIds.length !== candidate.evidenceIds.length || oldIds.some((id) => !candidate.evidenceIds.includes(id))) continue
    const allowed = change.action === 'quarantine' ? candidate.evidenceIds : candidate.supportIds
    const refs = change.evidenceIds
    if (!Array.isArray(refs) || !refs.length || new Set(refs).size !== refs.length
      || refs.some((id) => typeof id !== 'string' || !allowed?.includes(id) || !lookup(id))) continue
    const oldRows = oldIds.map(lookup)
    const decision = { action: change.action, clueId: clue.clueId, evidenceIds: [...refs], status: 'suggestion', reason: '' }
    const isLinked = linked(clue, puzzles)
    if (change.action === 'quarantine') {
      decision.reason = isLinked ? 'linked-clue' : oldRows.every((row) => row && clueSourceNoise(row)) ? 'external-evidence' : 'ambiguous-source'
      if (decision.reason === 'external-evidence') {
        decision.status = 'apply'
        decision.evidenceIds = oldIds
      }
    } else {
      const value = typeof change.value === 'string' ? change.value.trim() : ''
      const support = refs.map(lookup)
      if (!value || value.length > 80 || /[\p{Cc}\p{Cf}]/u.test(value) || clean(value) === clean(clue.value)
        || !support.every((row) => readings(row, clue.kind).some((item) => item.value === clean(value)))) continue
      decision.value = clean(value)
      const conflict = clues.some((row) => row.clueId !== clue.clueId && row.kind === clue.kind && clean(row.value) === decision.value)
      const otherRows = Array.isArray(evidence) ? evidence.filter((row) => row && !oldIds.includes(row.evId)) : (candidate.supportIds ?? []).map(lookup)
      decision.reason = isLinked ? 'linked-clue' : conflict ? 'duplicate-value'
        : corroborated(clue, value, oldRows, support, otherRows) ? 'corroborated-ocr' : 'ambiguous-ocr'
      if (decision.reason === 'corroborated-ocr') decision.status = 'apply'
    }
    decisions.push(decision)
  }
  return decisions
}
