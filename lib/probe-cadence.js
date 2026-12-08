/**
 * Probe cadence arithmetic.
 *
 * SKELETON ONLY — nothing calls this yet; the wiring steps live in
 * `docs/P0_IMPLEMENTATION_PLAN.md` (item P0-2).
 *
 * Why this deserves its own module: screen mode re-spawns powershell.exe on
 * every `tick`, and the sampler only re-arms after the tick finishes, so the
 * configured `intervalMs` is a delay *between* probes, not the probe period. The
 * observed period is therefore `intervalMs + spawn + probe`, and the plugin has
 * never had a place to say that out loud. Window mode's long-lived agent samples
 * at `fps`, so the two paths differ by roughly an order of magnitude.
 *
 * Pure arithmetic: no clock, no I/O, so the comparison is testable.
 */

/** Spawn cost measured on the author's machine (`lib/capture-agent.ps1` header). */
export const SCREEN_PROBE_SPAWN_MS = { min: 600, max: 1500, typical: 1000 }

/** Interval the sampler uses by default, as a delay after the previous pass. */
export const DEFAULT_INTERVAL_MS = 1500

/**
 * Period of one screen-mode probe: the wait plus the one-shot capture.
 *
 * @param {object} [input]
 * @param {number} [input.intervalMs] configured delay between passes
 * @param {number} [input.spawnMs] powershell.exe spawn + script bootstrap
 * @param {number} [input.probeMs] the probe itself (already covered by spawnMs on most machines)
 * @returns {{periodMs: number, hz: number}} effective period and rate
 */
export function screenProbePeriodMs({ intervalMs = DEFAULT_INTERVAL_MS, spawnMs = SCREEN_PROBE_SPAWN_MS.typical, probeMs = 0 } = {}) {
  // A zero wait is meaningful ("probe back-to-back"), but a zero spawn cost is
  // not: the process always costs something, so an unusable spawn falls back to
  // the measured typical value instead of flattering the result.
  const wait = nonNegative(intervalMs, DEFAULT_INTERVAL_MS)
  const spawn = positiveOr(spawnMs, SCREEN_PROBE_SPAWN_MS.typical)
  const probe = nonNegative(probeMs, 0)
  const periodMs = wait + spawn + probe
  return { periodMs, hz: periodMs > 0 ? Math.round((1000 / periodMs) * 1000) / 1000 : 0 }
}

/**
 * Period of the long-lived agent path.
 *
 * @param {object} [input]
 * @param {number} [input.fps] agent sampling rate
 * @returns {{periodMs: number, hz: number}} effective period and rate
 */
export function agentProbePeriodMs({ fps = 8 } = {}) {
  const rate = nonNegative(fps, 8)
  const hz = rate > 0 ? rate : 8
  return { periodMs: Math.round(1000 / hz), hz }
}

/**
 * Compare the two paths for one machine.
 *
 * @param {object} [input]
 * @param {number} [input.intervalMs] screen-mode delay
 * @param {number} [input.spawnMs] screen-mode spawn cost
 * @param {number} [input.probeMs] screen-mode probe cost beyond spawn
 * @param {number} [input.agentFps] agent sampling rate
 * @returns {{screen: {periodMs: number, hz: number}, agent: {periodMs: number, hz: number}, speedup: number, faster: 'agent'|'screen'|'equal'}}
 */
export function cadenceComparison({ intervalMs = DEFAULT_INTERVAL_MS, spawnMs = SCREEN_PROBE_SPAWN_MS.typical, probeMs = 0, agentFps = 8 } = {}) {
  const screen = screenProbePeriodMs({ intervalMs, spawnMs, probeMs })
  const agent = agentProbePeriodMs({ fps: agentFps })
  const speedup = agent.periodMs > 0 ? Math.round((screen.periodMs / agent.periodMs) * 100) / 100 : 0
  const faster = speedup > 1 ? 'agent' : speedup < 1 ? 'screen' : 'equal'
  return { screen, agent, speedup, faster }
}

/** Coerce a possibly-missing number into 0 or a sane default. */
function nonNegative(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  return number > 0 ? number : 0
}

/** Coerce a cost that cannot be zero: anything unusable returns the fallback. */
function positiveOr(value, fallback) {
  const number = Number(value)
  if (!Number.isFinite(number) || number <= 0) return fallback
  return number
}
