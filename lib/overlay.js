/**
 * Overlay policy: the puzzle extension sits on top of the watch companion.
 *
 * The historical mode switch was "watch OR puzzle". This module encodes the
 * replacement idea: watch always runs; the puzzle layer may add notices and may
 * *suppress* watch actions under configured policies, but it must never rewrite
 * them. Every rule here is pure, so the bench and the tests decide the same way
 * the plugin does.
 *
 * Three actions are recognised (from the modification plan):
 *  - additive: new channel / tool / field — allowed, and the default;
 *  - suppressible: hold back a watch action, only with a config knob and a log;
 *  - rewrite: change a watch branch, threshold or default — forbidden.
 *
 * @module dsh-game-companion/lib/overlay
 */

/** Wake policy: how the companion behaves when a scene change arrives. */
export const WAKE_POLICIES = Object.freeze(['coexist', 'quiet', 'passive'])

/** Banter policy: whether commentary yields to puzzle events. */
export const BANTER_POLICIES = Object.freeze(['keep', 'defer', 'off'])

/** OCR lock priority: whose pass wins when only one can run. */
export const OCR_PRIORITIES = Object.freeze(['subtitle', 'clue'])

/** Priority ladder for notices that would land at the same moment. */
export const NOTICE_PRIORITY = Object.freeze({
  player: 5,
  puzzle: 4,
  wake: 3,
  banter: 2,
})

/** How long a puzzle event keeps banter in "defer" mode. */
export const DEFER_WINDOW_MS = 90_000

const DEFAULT_WAKE_POLICY = 'coexist'
const DEFAULT_BANTER_POLICY = 'defer'
const DEFAULT_OCR_PRIORITY = 'subtitle'

function asString(value) {
  return String(value === undefined || value === null ? '' : value).trim().toLowerCase()
}

/**
 * @param {unknown} value raw config value
 * @returns {'coexist'|'quiet'|'passive'}
 */
export function resolveWakePolicy(value) {
  const text = asString(value)
  return WAKE_POLICIES.includes(text) ? text : DEFAULT_WAKE_POLICY
}

/**
 * @param {unknown} value raw config value
 * @returns {'keep'|'defer'|'off'}
 */
export function resolveBanterPolicy(value) {
  const text = asString(value)
  return BANTER_POLICIES.includes(text) ? text : DEFAULT_BANTER_POLICY
}

/**
 * @param {unknown} value raw config value
 * @returns {'subtitle'|'clue'}
 */
export function resolveOcrPriority(value) {
  const text = asString(value)
  return OCR_PRIORITIES.includes(text) ? text : DEFAULT_OCR_PRIORITY
}

/** Ladder aliases: the runtime talks in event kinds, the ladder in categories. */
const NOTICE_ALIASES = Object.freeze({
  'puzzle-notice': 'puzzle',
  clue: 'puzzle',
  wake: 'wake',
  'text-wake': 'wake',
  banter: 'banter',
  player: 'player',
})

/**
 * Rank one notice kind. Unknown kinds lose against known ones.
 *
 * @param {string} kind 'player'|'puzzle'|'puzzle-notice'|'wake'|'banter'
 * @returns {number}
 */
export function noticePriority(kind) {
  const key = NOTICE_ALIASES[String(kind || '').toLowerCase()] || String(kind || '').toLowerCase()
  return Object.prototype.hasOwnProperty.call(NOTICE_PRIORITY, key) ? NOTICE_PRIORITY[key] : 0
}

/**
 * Pick one notice out of the candidates that landed at the same moment.
 *
 * The ladder: player ask > puzzle notice > watch wake > banter. Ties inside the
 * same priority go to the older candidate, so a queue that filled up does not
 * starve its first item.
 *
 * @param {{kind: string, at?: number, text?: string}[]} candidates
 * @returns {{winner: object|null, dropped: object[]}}
 */
export function chooseNotice(candidates) {
  const list = Array.isArray(candidates) ? candidates.filter(Boolean) : []
  if (list.length === 0) return { winner: null, dropped: [] }
  const ranked = list
    .map((candidate) => ({ candidate, priority: noticePriority(candidate.kind), at: Number(candidate.at) || 0 }))
    .sort((a, b) => (b.priority - a.priority) || (a.at - b.at))
  const winner = ranked[0].candidate
  const dropped = ranked.slice(1).map((entry) => ({
    ...entry.candidate,
    reason: 'priority:' + entry.candidate.kind,
  }))
  return { winner, dropped }
}

/**
 * May a watch wake go out under the current policy?
 *
 * `quiet` keeps the wake but raises the bar: only real scene changes (a cut or a
 * partial repaint) qualify, and the gap doubles. `passive` refuses every wake;
 * the caller logs the suppression instead of dropping it silently.
 *
 * @param {object} input
 * @param {'coexist'|'quiet'|'passive'} input.policy
 * @param {string} [input.kind] change kind ('cut'|'partial'|'overlay'|…)
 * @param {number} input.now
 * @param {number} [input.lastSentAt]
 * @param {number} [input.minGapMs]
 * @param {boolean} [input.doubled]
 * @returns {{allowed: boolean, reason: string, gapMs: number}}
 */
export function wakeAllowed({ policy = DEFAULT_WAKE_POLICY, kind = '', now = 0, lastSentAt = 0, minGapMs = 0, doubled = false } = {}) {
  const resolved = resolveWakePolicy(policy)
  const gap = Math.max(0, Number(minGapMs) || 0) * (doubled || resolved === 'quiet' ? 2 : 1)
  if (resolved === 'passive') return { allowed: false, reason: 'policy:passive', gapMs: gap }
  if (resolved === 'quiet') {
    const worthy = kind === 'cut' || kind === 'partial'
    if (!worthy) return { allowed: false, reason: 'policy:quiet-kind', gapMs: gap }
    if (lastSentAt > 0 && now - lastSentAt < gap) return { allowed: false, reason: 'policy:quiet-gap', gapMs: gap }
  }
  return { allowed: true, reason: '', gapMs: gap }
}

/**
 * May a text/line-driven wake go out under the current overlay policy?
 *
 * This is a second, additive channel: the picture did not change enough to wake
 * anybody, but the dialogue carried something worth a sentence. The rules mirror
 * `wakeAllowed` while staying out of it — `wakeAllowed` is a structural contract
 * the mode-isolation tests pin, so the watch branch is not edited here.
 *
 * - `coexist`: allow (the caller's own gap/score gates still apply).
 * - `quiet`: allow only with a clearly strong line and double the gap.
 * - `passive`: never (the player asked the companion to speak only when spoken to).
 *
 * @param {object} input
 * @param {'coexist'|'quiet'|'passive'} [input.policy]
 * @param {number} [input.score] the candidate's information score
 * @param {number} [input.minScore] the configured threshold
 * @param {number} [input.gapMs] the caller's text-wake gap
 * @param {boolean} [input.doubled] tension quiet doubles the gap too
 * @returns {{allowed: boolean, reason: string, gapMs: number, minScore: number}}
 */
export function textWakeAllowed({ policy = DEFAULT_WAKE_POLICY, score = 0, minScore = 45, gapMs = 0, doubled = false } = {}) {
  const resolved = resolveWakePolicy(policy)
  const gap = Math.max(0, Number(gapMs) || 0) * (doubled || resolved === 'quiet' ? 2 : 1)
  if (resolved === 'passive') return { allowed: false, reason: 'policy:passive', gapMs: gap, minScore: Number(minScore) || 0 }
  if (resolved === 'quiet') {
    const needed = Math.min(100, (Number(minScore) || 0) + 15)
    if (Number(score) < needed) return { allowed: false, reason: 'policy:quiet-score', gapMs: gap, minScore: needed }
    return { allowed: true, reason: '', gapMs: gap, minScore: needed }
  }
  return { allowed: true, reason: '', gapMs: gap, minScore: Number(minScore) || 0 }
}

/**
 * Should a banter beat yield to the puzzle layer?
 *
 * `keep` never yields, `off` always does (the player asked for silence), and
 * `defer` yields while a puzzle event is fresh or the player just spoke, because
 * a joke at that moment competes with the thing they are thinking about.
 *
 * @param {object} input
 * @param {'keep'|'defer'|'off'} input.policy
 * @param {number} input.now
 * @param {number} [input.lastPuzzleChangeAt]
 * @param {number} [input.lastPlayerAskAt]
 * @param {number} [input.windowMs]
 * @returns {{allowed: boolean, reason: string}}
 */
export function banterAllowed({ policy = DEFAULT_BANTER_POLICY, now = 0, lastPuzzleChangeAt = 0, lastPlayerAskAt = 0, windowMs = DEFER_WINDOW_MS } = {}) {
  const resolved = resolveBanterPolicy(policy)
  if (resolved === 'off') return { allowed: false, reason: 'policy:off' }
  if (resolved === 'keep') return { allowed: true, reason: '' }
  const fresh = (stamp) => Number(stamp) > 0 && Number(now) - Number(stamp) <= windowMs
  if (fresh(lastPuzzleChangeAt)) return { allowed: false, reason: 'policy:defer-puzzle' }
  if (fresh(lastPlayerAskAt)) return { allowed: false, reason: 'policy:defer-player' }
  return { allowed: true, reason: '' }
}

/**
 * Compose a prompt as base + appendix, leaving the base untouched.
 *
 * The watch contract lives in the base (the 15–45 character companion sentence),
 * so it is never edited or re-ordered; the appendix is what the extension adds
 * and what the budget trims. Trimming works from the end, which is where the
 * least important lines are.
 *
 * @param {object} input
 * @param {string} input.base
 * @param {string} [input.appendix]
 * @param {number} [input.budget]
 * @returns {{text: string, appendixChars: number, trimmed: boolean}}
 */
export function composePrompt({ base = '', appendix = '', budget = 300 } = {}) {
  const head = String(base === undefined || base === null ? '' : base)
  const tailRaw = String(appendix === undefined || appendix === null ? '' : appendix)
  const limit = Number.isFinite(Number(budget)) ? Math.max(0, Math.min(800, Math.round(Number(budget)))) : 300
  if (tailRaw === '' || limit === 0) return { text: head, appendixChars: 0, trimmed: tailRaw !== '' }
  if (tailRaw.length <= limit) return { text: head + tailRaw, appendixChars: tailRaw.length, trimmed: false }
  const cut = tailRaw.slice(0, Math.max(0, limit - 1)) + '…'
  return { text: head + cut, appendixChars: cut.length, trimmed: true }
}

/**
 * Choose the capture width for `game_look`.
 *
 * Watch behaviour is unchanged: 640 unless the caller asked for `hd`. The puzzle
 * layer only raises it when the call is explicitly for reading a clue, because a
 * 640-wide frame turns `2413` into `241B` but also costs the watch path tokens.
 *
 * @param {object} input
 * @param {boolean} [input.hd]
 * @param {boolean} [input.forClue]
 * @param {number} [input.maxWidth] explicit caller override
 * @param {number} input.configuredWidth
 * @returns {number}
 */
export function pickLookWidth({ hd = false, forClue = false, maxWidth, configuredWidth = 1280 } = {}) {
  if (Number.isFinite(Number(maxWidth))) return Number(maxWidth)
  const configured = Number(configuredWidth) > 0 ? Number(configuredWidth) : 1280
  return hd === true || forClue === true ? configured : Math.min(640, configured)
}

/**
 * Decide whether a pass may take the OCR lock.
 *
 * The lock is a single slot: the dialogue band and the clue scan share the OCR
 * sidecar, and two concurrent calls starve each other. The default priority is
 * the subtitle: a scan that finds the lock taken skips this round rather than
 * queueing. With `clue` priority the subtitle pass yields one round (and says so
 * in the log), which is the only branch that can cost the watch channel a line.
 *
 * @param {object} input
 * @param {'subtitle'|'clue'} input.owner who wants the lock
 * @param {'subtitle'|'clue'} [input.priority]
 * @param {'subtitle'|'clue'|null} [input.holder] who holds it (null = free)
 * @returns {{acquire: boolean, reason: string}}
 */
export function ocrLockDecision({ owner = 'subtitle', priority = DEFAULT_OCR_PRIORITY, holder = null } = {}) {
  const resolved = resolveOcrPriority(priority)
  if (holder === null) return { acquire: true, reason: '' }
  if (owner === 'clue') {
    // The scan never preempts a subtitle pass, whatever the policy says.
    return { acquire: false, reason: 'scan-skip' }
  }
  if (holder === 'clue') {
    return { acquire: false, reason: resolved === 'clue' ? 'subtitle-yield' : 'subtitle-busy' }
  }
  return { acquire: false, reason: 'subtitle-busy' }
}
