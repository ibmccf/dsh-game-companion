/**
 * Game cards: one readable summary per game, for the cross-game digest.
 *
 * A card answers "which game was that, and what happened there" in a single line
 * the `[全局记忆]` block can afford:
 *
 *   《AMANI》｜已完结｜伊那瑪许愿变强进入梦中：母亲被指婚外恋后病倒，歐佩失声…｜未解：许愿的代价
 *
 * The card is built from the per-game state (`summary.json`, `events.json`,
 * `threads.json`, `characters.json`) and is deliberately deterministic: no model,
 * no clock beyond the injected `now`, no filesystem. That is what lets M1 (manual
 * backfill) and M2 (model-written recap) share one shape — M2 only upgrades the
 * body and `meta.quality` from `skeleton` to `model`.
 *
 * A skeleton card is not a worse summary of the story; it is the residue that
 * still answers the question when no model was available: where the player got to,
 * what the last beats were, what is still open.
 *
 * @module dsh-game-companion/lib/global-card
 */

import { endingMarkerOf } from './ending-marker.js'
import { globalCardKey } from './global-memory.js'

/** Hard cap of a card body; it has to coexist with another card in 360 chars. */
export const CARD_MAX_CHARS = 300
/** Display cap of the game name inside the digest. */
export const CARD_GAME_MAX_CHARS = 24
/** Skeleton cards read the newest few events, not the whole game. */
export const CARD_SKELETON_EVENTS = 3

const TITLE_RE = /《([^》\n]{1,24})》/u
const BROWSER_SUFFIXES = [
  /\s*和另外\s*\d+\s*个页面.*$/u,
  /\s*[-–—]\s*个人\s*[-–—]\s*Microsoft\s*Edge.*$/iu,
  /\s*[-–—]\s*(?:Microsoft\s*Edge|Google\s*Chrome|Mozilla\s*Firefox|Chromium).*$/iu,
  /[_ ]哔哩哔哩.*$/u,
  /_bilibili.*$/iu,
]

/** Character count that matches what the digest budget counts (CJK = 1). */
const countChars = (text) => [...String(text)].length
const clipChars = (text, max) => {
  const chars = [...String(text)]
  return chars.length > max ? chars.slice(0, Math.max(0, max - 1)).join('') + '…' : chars.join('')
}
const clean = (text) => String(text === undefined || text === null ? '' : text).replace(/\s+/gu, ' ').trim()

/**
 * A window title made human: strip the browser chrome, the Bilibili suffix and
 * the trailing 8-hex space id, then keep it short.
 */
export function cleanScopeTitle(value) {
  let title = clean(value)
  for (const pattern of BROWSER_SUFFIXES) title = title.replace(pattern, '')
  title = title.replace(/_[0-9a-f]{8}$/iu, '')
  title = title.replace(/_+$/u, '').replace(/_/gu, ' ').replace(/\s+/gu, ' ').trim()
  return title
}

/**
 * The game's name, best effort:
 *   1. `state.summary.game` (a v2 recap written with a title);
 *   2. the first 《…》 in the recap (that is where 0.18 summaries put it);
 *   3. the newest 《…》 in the last events (ending cards, ED replay);
 *   4. the cleaned window title.
 *
 * A title found in the recap is preferred on purpose: the recap is written for
 * exactly this question, while an event may quote a book that appears *inside*
 * the story.
 */
export function gameNameOf({ summary = null, events = [], scopeTitle = '', scope = '' } = {}) {
  const named = clean(summary && summary.game)
  if (named !== '') return clipChars(named, CARD_GAME_MAX_CHARS)
  const recap = clean(summary && summary.text)
  const fromRecap = recap.match(TITLE_RE)
  if (fromRecap !== null) return clipChars(fromRecap[1], CARD_GAME_MAX_CHARS)
  const recent = (Array.isArray(events) ? events : [])
    .filter((item) => item && item.summary)
    .slice(-8)
    .reverse()
  for (const event of recent) {
    const hit = clean(event.summary).match(TITLE_RE)
    if (hit !== null) return clipChars(hit[1], CARD_GAME_MAX_CHARS)
  }
  const cleaned = cleanScopeTitle(scopeTitle || scope)
  if (cleaned !== '') return clipChars(cleaned, CARD_GAME_MAX_CHARS)
  return clipChars(clean(scope), CARD_GAME_MAX_CHARS)
}

/**
 * Completions that survive inside a full sentence.
 *
 * `endingMarkerOf` only accepts a short card that sits alone on its line, which is
 * the right rule for a wake. An event summary is a sentence ("画面停在 Happy End
 * 的结局卡"), so the card needs a second, looser net: it decides a display word,
 * not a wake, and a wrong "进行中" is the harmless direction.
 */
const FINISHED_PHRASE_RE = /(?:\b(?:TRUE|TURE|BAD|GOOD|NORMAL|HAPPY|GREAT|PERFECT|SAD|DARK|DEAD|ANOTHER|ALTERNATIVE|FALSE)\s*END\b|\bEND\s*\d+\b|结局卡|片尾(?:标题|名单|字幕)|STAFF|通关|全结局)/iu

/** True when the run looks finished: an ending card or an explicit completion in the newest beats. */
export function finishedPhase(events = [], limit = 4) {
  const recent = (Array.isArray(events) ? events : [])
    .filter((item) => item && item.summary)
    .slice(-limit)
    .reverse()
  return recent.some((event) => endingMarkerOf(event.summary) !== null || FINISHED_PHRASE_RE.test(clean(event.summary)))
}

/** Drop a leading 《title》： that would just repeat the card's own prefix. */
function stripLeadingTitle(text) {
  return String(text).replace(/^\s*《[^》\n]{1,24}》\s*[：:，,、\-—]?\s*/u, '').trim()
}

/** Last three beats as one sentence; the skeleton body when there is no recap. */
function skeletonBody(events) {
  const recent = (Array.isArray(events) ? events : [])
    .filter((item) => item && item.summary && item.layer !== 'hypothesis')
    .slice(-CARD_SKELETON_EVENTS)
    .map((item) => clipChars(clean(item.summary), 60).replace(/[。；;]\s*$/u, ''))
  return recent.join('；')
}

/** Open questions, newest first, short enough to ride after a card body. */
function openQuestions(threads, limit = 2) {
  const list = (Array.isArray(threads) ? threads : [])
    .filter((item) => item && item.question && item.status !== 'closed' && item.layer !== 'hypothesis')
    .slice(-limit)
  return list.map((item) => clipChars(clean(item.question), 18))
}

/**
 * Turn facts that are already in the global store back into per-game state.
 *
 * This is the migration path: an older store has no summary.json to read, only
 * one-liners, so the card has to be rebuilt from them. Character lines keep the
 * `name：role` shape they were written with; anything else stays text.
 */
export function cardStateFromFacts(facts = []) {
  const list = (Array.isArray(facts) ? facts : []).filter(Boolean)
  const summaryFact = list
    .filter((fact) => fact.kind === 'summary' && clean(fact.text) !== '')
    .sort((a, b) => (Number(b.updatedAt) || 0) - (Number(a.updatedAt) || 0))[0] || null
  const summary = summaryFact === null ? null : {
    text: summaryFact.text,
    at: Number(summaryFact.at) || 0,
    coversAt: Number(summaryFact.meta?.coversAt) || 0,
    game: clean(summaryFact.meta?.game),
    phase: summaryFact.meta?.phase === 'finished' ? 'finished' : '',
    spine: [],
  }
  const splitRole = (text) => {
    const match = /^([^：:]{1,20})[：:]\s*(.*)$/u.exec(clean(text))
    return match === null
      ? { name: clean(text).slice(0, 20), role: '' }
      : { name: match[1].trim(), role: match[2].trim().slice(0, 24) }
  }
  const characters = list.filter((fact) => fact.kind === 'character').map((fact) => {
    const lastSeenAt = Number(fact.updatedAt) || Number(fact.at) || 0
    return { ...splitRole(fact.text), known: true, ...(lastSeenAt > 0 ? { lastSeenAt } : {}) }
  })
  const events = list.filter((fact) => fact.kind === 'event').map((fact) => ({
    summary: clean(fact.text),
    at: Number(fact.at) || Number(fact.updatedAt) || 0,
    layer: fact.layer,
  }))
  const threads = list
    .filter((fact) => fact.kind === 'thread' || fact.kind === 'resolve')
    .map((fact) => ({ question: clean(fact.text), status: fact.kind === 'resolve' ? 'closed' : 'open', layer: fact.layer }))
  return { summary, events, threads, characters }
}

/** Build one card out of stored facts, for stores written before cards existed. */
export function buildCardFromFacts({ scope, scopeTitle = '', facts = [], now = Date.now(), source = 'backfill' } = {}) {
  return buildGameCard({ scope, scopeTitle, state: cardStateFromFacts(facts), now, source })
}
/**
 * Build one card from a per-game state. Returns null when the space has nothing
 * worth a card (a browser tab the model never wrote anything about).
 *
 * @param {object} input
 * @param {string} input.scope       memory space id (directory name)
 * @param {string} [input.scopeTitle] window title as recorded
 * @param {object} [input.state]     { summary, events, threads, characters }
 * @param {number} [input.now]
 * @param {string} [input.source]    auto | manual | backfill
 * @param {string} [input.phase]     override playing|finished
 * @returns {null | {scope: string, scopeTitle: string, kind: 'summary', key: string, text: string, meta: object}}
 */
export function buildGameCard({ scope, scopeTitle = '', state = {}, now = Date.now(), source = 'backfill', phase = '' } = {}) {
  const space = clean(scope)
  if (space === '') return null
  const summary = state.summary && typeof state.summary === 'object' && clean(state.summary.text) !== '' ? state.summary : null
  const events = Array.isArray(state.events) ? state.events : []
  const threads = Array.isArray(state.threads) ? state.threads : []
  const characters = Array.isArray(state.characters) ? state.characters : []
  const recap = summary ? stripLeadingTitle(clean(summary.text)) : ''
  const cast = characters
    .filter((item) => item && item.name && item.known !== false)
    .map((item) => clean(item.name))
    .filter(Boolean)
    .slice(0, 6)
  // A cast is content too: some runs only ever got names recorded (a demo, or a
  // session that ended before the first event was written). One line is still
  // better than an empty global memory for a game the player actually played.
  const body = recap !== '' ? recap : (skeletonBody(events) || (cast.length > 0 ? '已知人物：' + cast.join('、') : ''))
  if (body === '') return null

  const game = gameNameOf({ summary, events, scopeTitle, scope: space })
  const recapFinished = recap !== '' && FINISHED_PHRASE_RE.test(recap)
  const finished = phase === 'finished'
    || (phase !== 'playing' && (summary?.phase === 'finished' || recapFinished || finishedPhase(events)))
  const phaseName = finished ? 'finished' : 'playing'
  const open = openQuestions(threads)
  const prefix = '《' + game + '》｜' + (finished ? '已完结' : '进行中') + '｜'
  let tail = open.length > 0 ? '｜未解：' + open.join('、') : ''
  let bodyBudget = CARD_MAX_CHARS - countChars(prefix) - countChars(tail)
  if (bodyBudget < 60) {
    tail = ''
    bodyBudget = CARD_MAX_CHARS - countChars(prefix)
  }
  const text = prefix + clipChars(body, Math.max(20, bodyBudget)) + tail

  const coversAt = Number(summary?.coversAt) > 0
    ? Number(summary.coversAt)
    : Number(summary?.at) > 0
      ? Number(summary.at)
      : events.reduce((max, item) => Math.max(max, Number(item?.at) || 0), 0)
        || characters.reduce((max, item) => Math.max(max, Number(item?.lastSeenAt) || 0), 0)
        || now

  return {
    scope: space,
    scopeTitle: clean(scopeTitle) || space,
    kind: 'summary',
    key: globalCardKey(space),
    text,
    meta: {
      game,
      phase: phaseName,
      ...(cast.length > 0 ? { cast } : {}),
      ...(open.length > 0 ? { open } : {}),
      coversAt,
      rev: Math.max(1, Number(summary?.rev) || 1),
      source: source === 'manual' || source === 'auto' ? source : 'backfill',
      quality: summary ? 'model' : 'skeleton',
    },
  }
}
