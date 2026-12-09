/**
 * Retention tiers: "keep roughly the last N minutes" → the four ring sizes.
 *
 * Every ring is count-based (PNG frames on disk, frame records in memory, OCR
 * text lines, timeline events), so a wall-clock target can only be converted
 * through an assumed cadence. The constants below are the cadence measured on a
 * real session: 200 saved frames had a median gap of 4 s (p75 5 s, p90 10 s),
 * one subtitle line arrives at most every 6 s (a repeat is suppressed for 4 s),
 * and a timeline event lands about every 2 s once frames, text and speech are
 * counted together.
 *
 * Pure module: no Node APIs and no plugin state, so the Host can use it for the
 * effective values and the configuration page for the estimate it shows next to
 * the buttons.
 */

/** Seconds between two saved frames. */
export const SECONDS_PER_FRAME = 4
/** Seconds between two distinct subtitle lines. */
export const SECONDS_PER_LINE = 6
/** Seconds between two timeline events (frame + text + speech, averaged). */
export const SECONDS_PER_EVENT = 2

/** The preset tiers, in button order, and the minutes each one means. */
export const RETENTION_PRESETS = Object.freeze({ '15m': 15, '30m': 30, '60m': 60 })
/** `retentionPreset` value that hands control back to the four raw numbers. */
export const RETENTION_CUSTOM = 'custom'

/**
 * Hard caps, mirroring the bounds the configuration page accepts.
 *
 * They are sized for a 5-hour look-back (18 000 s ÷ 4 s per frame = 4500
 * frames): long-form testing runs a whole evening, and a dropped frame cannot
 * be re-captured later. Disk cost is accepted on purpose — 4500 frames is
 * roughly 1.9 GB at the measured 414 KB average.
 *
 * The tiers (15 / 30 / 60 minutes) are unaffected: they only ever derive from
 * their own minutes, so raising these caps never changes a preset.
 */
export const RETENTION_LIMITS = Object.freeze({
  keepFrames: 4500,
  keepTextEvents: 3000,
  eventCapacity: 9000,
})

/** Planning estimate, calibrated against the old 3 s throttle / 4 s median.
 * At zero throttle use the capture backend's nominal cadence as a lower bound.
 */
export function plannedFrameSeconds(minGapMs, sourcePeriodMs = 1000) {
  return Math.max(sourcePeriodMs, minGapMs + 1000) / 1000
}

/** Advisory headroom after budgeting for a complete ring (not a hard quota). */
export function frameDiskWatermark(freeBytes, estimatedRingBytes, reserveBytes = 1024 ** 3) {
  if (!Number.isFinite(freeBytes) || freeBytes < 0) return { state: 'unknown', freeBytes: null, reserveBytes }
  const afterRingBytes = freeBytes - estimatedRingBytes
  return { state: afterRingBytes < reserveBytes ? 'low' : 'ok', freeBytes, reserveBytes, afterRingBytes }
}

/** Average PNG size used when the frame folder has too few samples. */
export const DEFAULT_FRAME_BYTES = 420 * 1024

/** True for a known tier key ('15m' / '30m' / '60m'). */
export function isRetentionPreset(value) {
  return typeof value === 'string' && Object.prototype.hasOwnProperty.call(RETENTION_PRESETS, value)
}

/** Minutes a tier means, or null when the four raw numbers are in charge. */
export function retentionMinutes(preset) {
  return isRetentionPreset(preset) ? RETENTION_PRESETS[preset] : null
}

/**
 * Ring sizes for a wall-clock target, clamped to what the page accepts.
 * The optional cadence lets the Host size both frame rings for denser sampling.
 *
 * @param {number} minutes
 * @param {number} [secondsPerFrame]
 * @returns {{minutes:number,keepFrames:number,frameHistory:number,keepTextEvents:number,eventCapacity:number}}
 */
export function retentionPlan(minutes, secondsPerFrame = SECONDS_PER_FRAME) {
  const value = Math.max(1, Math.round(Number(minutes) || 0))
  const span = value * 60
  const cadence = Number.isFinite(secondsPerFrame) && secondsPerFrame > 0 ? secondsPerFrame : SECONDS_PER_FRAME
  const clamp = (raw, min, max) => Math.max(min, Math.min(max, Math.ceil(raw)))
  return {
    minutes: value,
    keepFrames: clamp(span / cadence, 1, RETENTION_LIMITS.keepFrames),
    frameHistory: clamp(span / cadence, 2, RETENTION_LIMITS.keepFrames),
    keepTextEvents: clamp(span / SECONDS_PER_LINE, 20, RETENTION_LIMITS.keepTextEvents),
    eventCapacity: clamp(span / SECONDS_PER_EVENT, 50, RETENTION_LIMITS.eventCapacity),
  }
}

/**
 * Disk the frame ring is likely to hold. Only PNG frames are counted: text and
 * events live in memory, so they cost no disk.
 *
 * @param {{keepFrames:number}} plan
 * @param {number} [frameBytes] observed average size of one frame
 */
export function estimateDiskBytes(plan, frameBytes = DEFAULT_FRAME_BYTES) {
  const frames = plan !== null && plan !== undefined && Number.isFinite(plan.keepFrames) ? plan.keepFrames : 0
  const size = Number.isFinite(frameBytes) && frameBytes > 0 ? frameBytes : DEFAULT_FRAME_BYTES
  return Math.round(frames * size)
}

/** 414 KB / 1.4 MB / 1.8 GB — one decimal below 100, whole numbers in between. */
export function formatBytes(bytes) {
  const value = Math.max(0, Number(bytes) || 0)
  if (value < 1024) return `${Math.round(value)} B`
  const kb = value / 1024
  if (kb < 1024) return `${Math.round(kb)} KB`
  const mb = kb / 1024
  if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`
  return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
}
