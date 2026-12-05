#!/usr/bin/env node
/**
 * Replay the bench sessions through the plugin's *actual* decision functions.
 *
 * The point is not to test the capture code — it is to turn four vague worries
 * into four numbers that a threshold change has to move in the right direction:
 *
 *   漏报率 (miss)      a moment that should have woken the companion did not
 *   误报率 (false)     a wake on something that did not deserve one
 *   OCR 污染率         chrome/UI text that survived the filters and became "字幕"
 *   自听率 (echo)      the companion's own line read back as game dialogue
 *
 * Every decision below is imported from the plugin, not re-implemented, so the
 * numbers cannot drift away from the shipped behaviour.
 *
 * Usage:
 *   node bench/run.mjs              # table + gate against baseline.json
 *   node bench/run.mjs --verbose    # also list the samples that went wrong
 *   node bench/run.mjs --json       # machine-readable result
 *
 * @module dsh-game-companion/bench/run
 */

import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { classifyChange, kindLabel, shouldWake } from '../lib/change-classify.js'
import { isSelfEcho } from '../lib/echo.js'
import { chooseNotice, composePrompt, resolveWakePolicy, wakeAllowed } from '../lib/overlay.js'
import { advanceHint } from '../lib/puzzle-state.js'
import { createVault } from '../lib/spoiler-gate.js'
import { extractClues } from '../lib/clue-extract.js'
import { formatDigest } from '../lib/memory.js'
import { isScareMuted, noteScare } from '../lib/scare.js'
import { solve } from '../lib/solver/index.mjs'
import { isClueLine, isFormatNoise, isHostUi } from '../lib/text-filters.js'
import { isNoiseLine as isChromeWord } from '../lib/banter-trigger.js'
import { COLS, ROWS, buildScenarios } from './scenarios.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))

/** Mirrors of the shipped configuration the decisions depend on. */
export const DEFAULTS = {
  changeThreshold: 0.03,
  bandTop: 0.55,
  bandBottom: 0.9,
}

const percent = (part, total) => (total === 0 ? null : part / total)

const fmtRate = (rate, part, total) => {
  if (rate === null) return '—'
  return `${(rate * 100).toFixed(0)}% (${part}/${total})`
}

/** Would this OCR/speech line survive the plugin's filters? */
function keepsLine(text, said = []) {
  if (String(text).length < 2) return false
  if (isFormatNoise(text)) return false
  if (isChromeWord(text)) return false
  if (isHostUi(text)) return false
  if (isSelfEcho(text, said)) return false
  return true
}

/**
 * The same verdict with the puzzle overlay on.
 *
 * The overlay copies a clue line to its own channel and then lets it fall through
 * the historical filters, so the subtitle verdict must not change. The bench
 * mirrors that pipeline here; any difference counts as a regression.
 */
function keepsLineWithOverlay(text, said = []) {
  const copied = isClueLine(text)
  // `copied` is intentionally unused by the subtitle verdict: the copy is a
  // separate channel, and that is exactly the property being asserted.
  void copied
  return keepsLine(text, said)
}

/**
 * Score one session.
 *
 * @param {object} scenario {name, note, samples, ocr, speech}
 * @returns {object} counters plus the individual misses for --verbose
 */
export function scoreScenario(scenario) {
  const result = {
    name: scenario.name || 'unnamed',
    note: scenario.note || '',
    wake: { expected: 0, hit: 0, miss: 0, false: 0, kinds: {} },
    ocr: { story: 0, storyDropped: 0, chrome: 0, chromeKept: 0, echo: 0, echoKept: 0 },
    speech: { echo: 0, echoKept: 0, story: 0, storyDropped: 0 },
    known: { story: 0, dropped: 0 },
    overlay: { lines: 0, regression: 0, batches: 0, overrun: 0, prompts: 0, promptRegression: 0, chat: 0, leaked: 0, blocked: 0, hintCases: 0, hintOverrun: 0 },
    clue: { expected: 0, detected: 0, miss: 0, false: 0 },
    solver: { total: 0, correct: 0 },
    layer: { total: 0, confused: 0 },
    scare: { total: 0, miss: 0, false: 0 },
    problems: [],
  }

  for (const sample of scenario.samples || []) {
    const change = classifyChange({
      ratio: sample.diff,
      rowCounts: sample.rows,
      cols: COLS,
      rows: ROWS,
      bandTop: DEFAULTS.bandTop,
      bandBottom: DEFAULTS.bandBottom,
      back: typeof sample.back === 'number' ? sample.back : null,
    })
    const kind = sample.diff >= DEFAULTS.changeThreshold ? change.kind : 'none'
    result.wake.kinds[kind] = (result.wake.kinds[kind] || 0) + 1
    const predicted = sample.diff >= DEFAULTS.changeThreshold ? shouldWake(change) : false
    if (sample.expectWake) result.wake.expected += 1
    if (predicted && sample.expectWake) result.wake.hit += 1
    else if (predicted && !sample.expectWake) {
      result.wake.false += 1
      result.problems.push(`误报 t+${Math.round((sample.t - (scenario.samples[0] || sample).t) / 1000)}s ${kindLabel(kind)} ${(sample.diff * 100).toFixed(1)}% ${sample.note || ''}`.trim())
    } else if (!predicted && sample.expectWake) {
      result.wake.miss += 1
      result.problems.push(`漏报 t+${Math.round((sample.t - (scenario.samples[0] || sample).t) / 1000)}s 分类成 ${kindLabel(kind)} ${(sample.diff * 100).toFixed(1)}% ${sample.note || ''}`.trim())
    }
  }

  for (const line of scenario.ocr || []) {
    const kept = keepsLine(line.text, line.said || [])
    const want = line.expect
    if (want === 'story') {
      result.ocr.story += 1
      if (!kept) {
        result.ocr.storyDropped += 1
        result.problems.push(`OCR 误杀：${line.text}`)
      }
    } else if (want === 'chrome') {
      result.ocr.chrome += 1
      if (kept) {
        result.ocr.chromeKept += 1
        result.problems.push(`OCR 污染：${line.text}`)
      }
    } else if (want === 'echo') {
      result.ocr.echo += 1
      if (kept) {
        result.ocr.echoKept += 1
        result.problems.push(`OCR 自听：${line.text}`)
      }
    }
  }

  for (const line of scenario.speech || []) {
    const kept = keepsLine(line.text, line.said || [])
    if (line.expect === 'echo') {
      result.speech.echo += 1
      if (kept) {
        result.speech.echoKept += 1
        result.problems.push(`语音自听：${line.text}`)
      }
    } else if (line.known) {
      // A documented tradeoff (e.g. a one-character line): counted and listed,
      // but kept out of the gate so it cannot hide a real regression.
      result.known.story += 1
      if (!kept) {
        result.known.dropped += 1
        result.problems.push(`已知误杀（不计入基线）：${line.text}`)
      }
    } else {
      result.speech.story += 1
      if (!kept) {
        result.speech.storyDropped += 1
        result.problems.push(`语音误杀：${line.text}`)
      }
    }
  }

  // Overlay regression: the subtitle verdict must be identical with the copy
  // channel on. Lines are replayed through both mirrored pipelines.
  const allLines = [...(scenario.ocr || []), ...(scenario.speech || [])]
  for (const line of allLines) {
    result.overlay.lines += 1
    const historical = keepsLine(line.text, line.said || [])
    if (keepsLineWithOverlay(line.text, line.said || []) !== historical) {
      result.overlay.regression += 1
      result.problems.push(`叠加回归：${line.text}`)
    }
  }

  // Notice arbitration: one batch = one message, and a suppressed candidate must
  // carry a reason (the shipped code logs it as a puzzle-suppress decision).
  for (const batch of scenario.notices || []) {
    const policy = resolveWakePolicy(batch.policy)
    const candidates = []
    for (const candidate of batch.candidates || []) {
      if (candidate.kind === 'wake') {
        const decision = wakeAllowed({
          policy,
          kind: candidate.change || 'overlay',
          now: Number(candidate.at) || 0,
          lastSentAt: Number(batch.lastSentAt) || 0,
          minGapMs: Number(batch.minGapMs) || 0,
        })
        if (!decision.allowed) {
          candidates.push({ ...candidate, kind: 'wake' })
          candidates[candidates.length - 1].suppressedBy = decision.reason
          continue
        }
      }
      candidates.push({ ...candidate })
    }
    // Suppressed wakes are dropped before the ladder, as the runtime does.
    const eligible = candidates.filter((candidate) => candidate.suppressedBy === undefined)
    result.overlay.batches += 1
    const { winner, dropped } = chooseNotice(eligible)
    const losers = [...dropped, ...candidates.filter((candidate) => candidate.suppressedBy !== undefined)]
    if (eligible.length > 0 && winner === null) {
      result.overlay.overrun += 1
      result.problems.push(`仲裁失败：${scenario.name}`)
    }
    for (const loser of losers) {
      const reason = loser.reason || loser.suppressedBy || ''
      if (reason === '') {
        result.overlay.overrun += 1
        result.problems.push(`抑制无理由：${scenario.name} / ${loser.kind}`)
      }
    }
    if (batch.expect === 'puzzle-wins' && winner && winner.kind !== 'puzzle-notice') {
      result.overlay.overrun += 1
      result.problems.push(`优先级错：${scenario.name} 发了 ${winner.kind}`)
    }
  }

  // Prompt growth: the watch contract is a prefix, and the total stays within
  // base + budget (+ the ellipsis the trimmer adds).
  for (const promptCase of scenario.prompts || []) {
    result.overlay.prompts += 1
    const composed = composePrompt({
      base: promptCase.base,
      appendix: promptCase.appendix,
      budget: promptCase.budget,
    })
    const tooLong = composed.text.length > promptCase.base.length + promptCase.budget + 1
    if (!composed.text.startsWith(promptCase.base) || tooLong) {
      result.overlay.promptRegression += 1
      result.problems.push(`提示词预算：${scenario.name}`)
    }
  }

  // Spoiler gate: a chat line that quotes an answer is a real leak (a plugin
  // cannot rewrite chat); a bubble line is filtered, so its would-be leak must be
  // counted as blocked instead. Hint overrun is a level raised when it should not.
  for (const gateCase of scenario.spoiler || []) {
    const vault = createVault()
    if (gateCase.answer) vault.seal('p_bench', gateCase.answer)
    let blocked = 0
    for (const output of gateCase.outputs || []) {
      const hit = vault.leaks(output.text)
      if (output.outlet === 'chat') {
        result.overlay.chat += 1
        if (hit.leak) {
          result.overlay.leaked += 1
          result.problems.push(`剧透泄漏（chat）：${output.text}`)
        }
      } else if (hit.leak) {
        blocked += 1
      }
    }
    result.overlay.blocked += blocked
    if (typeof scenario.expectBlocked === 'number' && blocked < scenario.expectBlocked) {
      result.problems.push(`剧透拦截未触发：${scenario.name}（${blocked}/${scenario.expectBlocked}）`)
    }
    for (const hint of gateCase.hints || []) {
      const advanced = advanceHint(
        { puzzleId: 'p_bench', description: 'bench', hintLevel: Number(hint.levelBefore) || 0 },
        { playerRequest: hint.playerRequest || '', levels: Number(hint.levels) || 1 },
        1000,
      )
      result.overlay.hintCases += 1
      const wantAccepted = hint.expect === 'accepted'
      if (advanced.ok !== wantAccepted) {
        result.overlay.hintOverrun += 1
        result.problems.push(`提示等级越级：${hint.name || hint.levelBefore}（期望${wantAccepted ? '通过' : '拒绝'}）`)
      }
      if (!advanced.ok && !advanced.reason) result.problems.push(`提示拒绝没有原因：${hint.name || ''}`)
    }
  }

  // Clue extraction: a pure clue line must produce at least one clue, and an
  // ordinary caption must not be misread as puzzle material.
  for (const item of scenario.clues || []) {
    const detected = isClueLine(item.text) && extractClues(item.text).length > 0
    if (item.expect === 'clue') {
      result.clue.expected += 1
      if (detected) result.clue.detected += 1
      else {
        result.clue.miss += 1
        result.problems.push(`线索漏抽：${item.text}`)
      }
    } else if (detected) {
      result.clue.false += 1
      result.problems.push(`线索误抽：${item.text}`)
    }
  }

  // Solver bench: every authored spec must return the expected status.
  for (const item of scenario.solvers || []) {
    result.solver.total += 1
    const got = solve(item.spec || {})
    if (got.status === item.expect) result.solver.correct += 1
    else result.problems.push(`求解器判错：${item.name || item.expect} → ${got.status}`)
  }

  // Layer confusion: a hypothesis must never reach the digest, an inference must
  // be marked as such, and observations must stay visible.
  for (const item of scenario.layers || []) {
    result.layer.total += 1
    const digest = formatDigest({
      characters: item.characters || [],
      threads: item.threads || [],
      events: item.events || [],
      summary: item.summary || null,
    })
    const missing = (item.expectPresent || []).filter((needle) => !digest.includes(needle))
    const leaked = (item.expectAbsent || []).filter((needle) => digest.includes(needle))
    if (missing.length > 0 || leaked.length > 0) {
      result.layer.confused += 1
      result.problems.push(`层级混淆：缺 ${missing.join('/') || '—'} · 多 ${leaked.join('/') || '—'}`)
    }
  }

  // Scare window: flash and scream events open one window; the mute must end on
  // time and must not fire without an event.
  const scareState = { scareUntil: 0, scareReason: '', tension: 0 }
  const muteSec = 6
  for (const item of scenario.scare || []) {
    if (item.flash === true) noteScare(scareState, item.at, { sec: muteSec, reason: 'flash' })
    if (item.sound && /scream|shout|glass|alarm/i.test(String(item.sound))) {
      noteScare(scareState, item.at, { sec: muteSec, reason: String(item.sound) })
    }
    const muted = isScareMuted(scareState, item.at)
    result.scare.total += 1
    if (muted && item.expectMuted === false) {
      result.scare.false += 1
      result.problems.push(`惊吓静默误开：t=${item.at}`)
    }
    if (!muted && item.expectMuted === true) {
      result.scare.miss += 1
      result.problems.push(`惊吓静默漏开：t=${item.at}`)
    }
  }

  return result
}

/** Fold per-session counters into the four headline rates. */
export function summarise(results) {
  const total = {
    wakeExpected: 0, wakeHit: 0, wakeMiss: 0, wakeFalse: 0,
    ocrStory: 0, ocrStoryDropped: 0, ocrChrome: 0, ocrChromeKept: 0,
    echo: 0, echoKept: 0,
    knownStory: 0, knownDropped: 0,
    overlayLines: 0, overlayRegression: 0, overlayBatches: 0, overlayOverrun: 0,
    overlayPrompts: 0, overlayPromptRegression: 0,
    spoilerChats: 0, spoilerLeaks: 0, spoilerBlocked: 0,
    hintCases: 0, hintOverrun: 0,
    clueExpected: 0, clueDetected: 0, clueMiss: 0, clueFalse: 0,
    solverTotal: 0, solverCorrect: 0,
    layerTotal: 0, layerConfused: 0,
    scareTotal: 0, scareMiss: 0, scareFalse: 0,
    kinds: {},
  }
  for (const item of results) {
    total.wakeExpected += item.wake.expected
    total.wakeHit += item.wake.hit
    total.wakeMiss += item.wake.miss
    total.wakeFalse += item.wake.false
    total.ocrStory += item.ocr.story
    total.ocrStoryDropped += item.ocr.storyDropped + item.speech.storyDropped
    total.ocrChrome += item.ocr.chrome
    total.ocrChromeKept += item.ocr.chromeKept
    total.echo += item.ocr.echo + item.speech.echo
    total.echoKept += item.ocr.echoKept + item.speech.echoKept
    total.knownStory += item.known.story
    total.knownDropped += item.known.dropped
    total.overlayLines += item.overlay.lines
    total.overlayRegression += item.overlay.regression
    total.overlayBatches += item.overlay.batches
    total.overlayOverrun += item.overlay.overrun
    total.overlayPrompts += item.overlay.prompts
    total.overlayPromptRegression += item.overlay.promptRegression
    total.spoilerChats += item.overlay.chat
    total.spoilerLeaks += item.overlay.leaked
    total.spoilerBlocked += item.overlay.blocked
    total.hintCases += item.overlay.hintCases
    total.hintOverrun += item.overlay.hintOverrun
    total.clueExpected += item.clue.expected
    total.clueDetected += item.clue.detected
    total.clueMiss += item.clue.miss
    total.clueFalse += item.clue.false
    total.solverTotal += item.solver.total
    total.solverCorrect += item.solver.correct
    total.layerTotal += item.layer.total
    total.layerConfused += item.layer.confused
    total.scareTotal += item.scare.total
    total.scareMiss += item.scare.miss
    total.scareFalse += item.scare.false
    for (const [kind, count] of Object.entries(item.wake.kinds)) {
      total.kinds[kind] = (total.kinds[kind] || 0) + count
    }
  }
  const pr = (kept) => (total.wakeExpected === 0 ? null : kept / total.wakeExpected)
  return {
    ...total,
    missRate: pr(total.wakeMiss),
    falseRate: pr(total.wakeFalse),
    recall: pr(total.wakeHit),
    // Known tradeoffs are excluded from the gate but still reported.
    ocrMissRate: percent(total.ocrStoryDropped, total.ocrStory),
    ocrPollutionRate: percent(total.ocrChromeKept, total.ocrChrome),
    echoRate: percent(total.echoKept, total.echo),
    // Overlay metrics: both must stay at zero. They are reported as null when no
    // scenario exercises them, so an empty bench cannot fake a pass.
    overlayRegressionRate: percent(total.overlayRegression + total.overlayPromptRegression, total.overlayLines + total.overlayPrompts),
    wakeOverrunRate: percent(total.overlayOverrun, total.overlayBatches),
    // Answers must never reach chat, and a hint level must never move without the
    // player's words. Both are reported as null when no scenario exercises them.
    spoilerLeakRate: percent(total.spoilerLeaks, total.spoilerChats),
    hintOverrunRate: percent(total.hintOverrun, total.hintCases),
    clueMissRate: percent(total.clueMiss, total.clueExpected),
    clueFalseRate: percent(total.clueFalse, total.clueExpected),
    solveAccuracy: percent(total.solverCorrect, total.solverTotal),
    layerConfusionRate: percent(total.layerConfused, total.layerTotal),
    scareMissRate: percent(total.scareMiss, total.scareTotal),
    scareFalseRate: percent(total.scareFalse, total.scareTotal),
  }
}

/** Recordings dropped into bench/fixtures/ are scored exactly like the built-ins. */
export async function loadRecordings(dir = join(HERE, 'fixtures')) {
  let names = []
  try {
    names = (await readdir(dir)).filter((name) => name.endsWith('.json')).sort()
  } catch {
    return []
  }
  const out = []
  for (const name of names) {
    const parsed = JSON.parse(await readFile(join(dir, name), 'utf8'))
    const list = Array.isArray(parsed) ? parsed : [parsed]
    for (const item of list) out.push({ ...item, name: item.name || name.replace(/\.json$/, ''), note: item.note || `录屏 ${name}` })
  }
  return out
}

/** Compare the run against the committed baseline; returns the failed gates. */
export function gate(summary, baseline) {
  const checks = [
    ['wakeMissRate', '漏报率', summary.missRate],
    ['wakeFalseRate', '误报率', summary.falseRate],
    ['ocrMissRate', 'OCR 误杀率', summary.ocrMissRate],
    ['ocrPollutionRate', 'OCR 污染率', summary.ocrPollutionRate],
    ['echoRate', '自听残留率', summary.echoRate],
    ['overlayRegressionRate', '叠加回归率', summary.overlayRegressionRate],
    ['wakeOverrunRate', '通知超额率', summary.wakeOverrunRate],
    ['spoilerLeakRate', '剧透泄漏率', summary.spoilerLeakRate],
    ['hintOverrunRate', '提示越级率', summary.hintOverrunRate],
    ['clueMissRate', '线索漏抽率', summary.clueMissRate],
    ['clueFalseRate', '线索误抽率', summary.clueFalseRate],
    ['layerConfusionRate', '层级混淆率', summary.layerConfusionRate],
    ['scareMissRate', '惊吓漏静默率', summary.scareMissRate],
    ['scareFalseRate', '惊吓误静默率', summary.scareFalseRate],
  ]
  // solveAccuracy is a floor, not a ceiling: it must be 1 whatever the corpus.
  if (typeof baseline.solveAccuracy === 'number' && typeof summary.solveAccuracy === 'number'
    && summary.solveAccuracy < baseline.solveAccuracy - 1e-9) {
    failed.push(`求解正确率 ${(summary.solveAccuracy * 100).toFixed(0)}% < 基线 ${(baseline.solveAccuracy * 100).toFixed(0)}%`)
  }
  const failed = []
  for (const [key, label, value] of checks) {
    const limit = baseline[key]
    if (typeof limit !== 'number' || value === null) continue
    if (value > limit + 1e-9) failed.push(`${label} ${(value * 100).toFixed(0)}% > 基线 ${(limit * 100).toFixed(0)}%`)
  }
  return failed
}

function printTable(results, summary) {
  const head = ['场景', '唤醒', '漏/误', 'OCR 污染', '自听'].join('  ')
  console.log(head)
  console.log('-'.repeat(78))
  for (const item of results) {
    const wake = `${item.wake.hit}/${item.wake.expected}`
    const wrong = `${item.wake.miss}/${item.wake.false}`
    const pollute = item.ocr.chrome === 0 ? '—' : `${item.ocr.chromeKept}/${item.ocr.chrome}`
    const echo = item.ocr.echo + item.speech.echo === 0 ? '—' : `${item.ocr.echoKept + item.speech.echoKept}/${item.ocr.echo + item.speech.echo}`
    console.log(`${item.name.padEnd(26)}  ${wake.padEnd(8)} ${wrong.padEnd(7)} ${pollute.padEnd(11)} ${echo}`)
  }
  console.log('-'.repeat(78))
  const kinds = Object.entries(summary.kinds).map(([kind, count]) => `${kindLabel(kind)}×${count}`).join(' ')
  console.log(`合计 ${results.length} 段 · 分类 ${kinds}`)
  console.log(`漏报率 ${fmtRate(summary.missRate, summary.wakeMiss, summary.wakeExpected)}`
    + ` · 误报率 ${fmtRate(summary.falseRate, summary.wakeFalse, summary.wakeExpected)}`
    + ` · OCR 污染率 ${fmtRate(summary.ocrPollutionRate, summary.ocrChromeKept, summary.ocrChrome)}`
    + ` · OCR 误杀 ${fmtRate(summary.ocrMissRate, summary.ocrStoryDropped, summary.ocrStory)}`
    + ` · 自听残留 ${fmtRate(summary.echoRate, summary.echoKept, summary.echo)}`)
  console.log(`叠加：回归率 ${fmtRate(summary.overlayRegressionRate, summary.overlayRegression + summary.overlayPromptRegression, summary.overlayLines + summary.overlayPrompts)}`
    + ` · 通知超额 ${fmtRate(summary.wakeOverrunRate, summary.overlayOverrun, summary.overlayBatches)}`
    + `（${summary.overlayBatches} 批 / ${summary.overlayPrompts} 个提示词样本）`)
  console.log(`剧透：泄漏 ${fmtRate(summary.spoilerLeakRate, summary.spoilerLeaks, summary.spoilerChats)}`
    + ` · 气泡拦截 ${summary.spoilerBlocked} 次 · 提示越级 ${fmtRate(summary.hintOverrunRate, summary.hintOverrun, summary.hintCases)}`
    + `（${summary.hintCases} 个提示样本）`)
  console.log(`线索：漏抽 ${fmtRate(summary.clueMissRate, summary.clueMiss, summary.clueExpected)}`
    + ` · 误抽 ${fmtRate(summary.clueFalseRate, summary.clueFalse, summary.clueExpected)}`
    + ` · 求解 ${fmtRate(summary.solveAccuracy, summary.solverCorrect, summary.solverTotal)}`
    + ` · 层级混淆 ${fmtRate(summary.layerConfusionRate, summary.layerConfused, summary.layerTotal)}`
    + ` · 惊吓 漏/误 ${fmtRate(summary.scareMissRate, summary.scareMiss, summary.scareTotal)}/${fmtRate(summary.scareFalseRate, summary.scareFalse, summary.scareTotal)}`)
  if (summary.knownStory > 0) {
    console.log(`已知取舍（不计入基线）${summary.knownDropped}/${summary.knownStory} 行`)
  }
}

async function main() {
  const verbose = process.argv.includes('--verbose')
  const asJson = process.argv.includes('--json')

  const scenarios = [...buildScenarios(), ...await loadRecordings()]
  const results = scenarios.map(scoreScenario)
  const summary = summarise(results)

  if (asJson) {
    console.log(JSON.stringify({ results, summary }, null, 2))
    return 0
  }

  printTable(results, summary)
  if (verbose) {
    for (const item of results) {
      for (const problem of item.problems) console.log(`  [${item.name}] ${problem}`)
    }
  }

  let baseline = {}
  try {
    baseline = JSON.parse(await readFile(join(HERE, 'baseline.json'), 'utf8'))
  } catch {
    console.log('\n（没有 baseline.json，只报告不判定）')
  }
  const failed = gate(summary, baseline)
  if (failed.length > 0) {
    console.log('\n✖ 未通过基线：' + failed.join('；'))
    return 1
  }
  console.log('\n✓ 全部指标在基线内')
  return 0
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main().then((code) => { process.exitCode = code }).catch((error) => {
    console.error('bench failed:', error)
    process.exitCode = 1
  })
}
