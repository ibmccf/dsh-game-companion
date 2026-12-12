/**
 * Structural wiring for the frame-level OCR read ranges (ocrFrameMode).
 *
 * `lib/scene-ocr.js` owns the pure decisions (see scene-ocr.test.mjs); this file
 * reads the plugin source because the risk here is a silent disconnect: a config
 * field nobody reads, an OCR branch that never reaches the recorder, a sweep
 * timer that is never armed or stopped, or a settings row that saves a value the
 * runtime does not understand. Those regressions only show up as "the middle of
 * the screen is still never read".
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const here = dirname(fileURLToPath(import.meta.url))
const read = (name) => readFileSync(join(here, '..', name), 'utf8')
const source = read('index.js')
const client = read('client/client.js')
const service = read('ocr/service.py')

test('the three config fields are declared, read, settable and reported', () => {
  for (const field of ['ocrFrameMode', 'ocrFrameSweepSec', 'ocrFrameDedupe']) {
    assert.match(source, new RegExp(field + ': z\\.'), 'schema field ' + field)
    assert.match(source, new RegExp('args\\.' + field), 'set argument ' + field)
    assert.match(source, new RegExp("'" + field + "'"), 'tool parameter ' + field)
  }
  assert.match(source, /const ocrFrameMode = \(\) => normalizeOcrFrameMode\(readOption\(config, 'ocrFrameMode', 'band'\)\)/)
  assert.match(source, /const ocrFrameSweepSec = \(\) => Math\.round\(numberOption\(readOption\(config, 'ocrFrameSweepSec'/)
  assert.match(source, /const ocrFrameDedupe = \(\) => readOption\(config, 'ocrFrameDedupe', true\) !== false/)
  // Tool parameters are what the model can write; a field missing there cannot be
  // set from a conversation even though the schema and the page accept it.
  assert.match(source, /ocrFrameMode: \{ type: 'string', enum: \['band', 'full', 'change'\]/)
  assert.match(source, /ocrFrameSweepSec: \{ type: 'number'/)
  assert.match(source, /ocrFrameDedupe: \{ type: 'boolean'/)
})

test('an unknown mode is rejected on write and ignored on legacy read', () => {
  assert.match(source, /if \(!isOcrFrameMode\(args\.ocrFrameMode\)\) \{\n\s+throw new Error\('ocrFrameMode 不合法：需要 band \/ full \/ change/)
  assert.match(source, /patch\.ocrFrameMode = normalizeOcrFrameMode\(args\.ocrFrameMode\)/)
  assert.match(source, /patch\.ocrFrameSweepSec = Math\.round\(numberOption\(args\.ocrFrameSweepSec, 0, MAX_FRAME_SWEEP_SEC, DEFAULT_FRAME_SWEEP_SEC\)\)/)
  assert.match(source, /patch\.ocrFrameDedupe = args\.ocrFrameDedupe/)
  // The status/report side must show it, otherwise a typo in the page looks saved.
  assert.match(source, /ocrFrameMode: ocrFrameMode\(\),/)
  assert.match(source, /ocrFrameStats: sceneFrameSummary\(watcher\.sceneFrame\)/)
  assert.match(source, /ocrFrameMode: ocrFrameMode\(\),\n\s+ocrFrameSweepSec: ocrFrameSweepSec\(\),\n\s+ocrFrameDedupe: ocrFrameDedupe\(\),/, 'config snapshot for debrief/decision log')
  assert.match(source, /文字读取：\$\{frameLabel\}/)
})

test('the band path stays the default fallback; cloud full-frame is the only cloud frame path', () => {
  // The branch sits before every band engine branch, so 'band' still runs the
  // historical code byte-for-byte; the local frame path only claims rapidocr.
  const branch = source.indexOf('const frameMode = ocrFrameMode()')
  const flash = source.indexOf('if (engine === FLASH_OCR_ENGINE) {')
  assert.ok(branch > 0 && branch < flash, 'frame branch must precede the band engine branches')
  assert.match(source, /if \(engine === 'rapidocr'\) \{\n\s+const availability = ocrFrameAvailability\(\)\n\s+if \(availability\.ok\) return ocrFrameAndRecord\(agent, token\)\n\s+noteOcrFrameFallback\(availability\.reason\)/)
  assert.match(source, /\} else if \(engine === FLASH_OCR_ENGINE && frameMode === 'full'\) \{/)
  assert.match(source, /noteOcrFrameFallback\('cloud-consent-required'\)/)
  assert.match(source, /\} else if \(engine === FLASH_OCR_ENGINE\) \{[\s\S]*noteOcrFrameFallback\('cloud-change-needs-rapidocr'\)[\s\S]*\} else \{\n\s+noteOcrFrameFallback\('engine:' \+ engine\)/)
  assert.match(source, /function noteOcrFrameFallback\(reason\) \{/)
  assert.match(source, /kind: 'ocr-frame-fallback'/)
})

test('a frame pass saves the cropped game picture and asks the local service', () => {
  assert.match(source, /async function ocrFrameAndRecord\(agent, token\) \{/)
  assert.match(source, /const saved = await saveFromAgent\(agent, watcher\.settings\.maxWidth\)/)
  assert.match(source, /await fetch\(`\$\{ocrServiceUrl\(\)\}\/ocr-scene`/)
  assert.match(source, /const parsed = parseSceneResponse\(await response\.json\(\)\)/)
  assert.match(source, /body: JSON\.stringify\(payload\)/)
  assert.match(source, /if \(!plan\.full\) payload\.references = \[reference\]/)
  // The crop gate must exist for browser/desktop sources: full-frame OCR of an
  // address bar is exactly what the band was built to avoid.
  assert.match(source, /function ocrFrameAvailability\(\) \{/)
  assert.match(source, /sceneFrameGate\(\{\n\s+sourceMode: source\.mode,\n\s+processName: source\.proc,/)
})

test('frame lines reach the recorder with position-aware de-duplication', () => {
  assert.match(source, /const candidates = dedupe \? sceneDedupe\.filter\(parsed\.lines, at\) : parsed\.lines/)
  assert.match(source, /plan\.full \? 'frame-full' : 'frame-change'/)
  assert.match(source, /positionAware: true,/)
  assert.match(source, /emitGapMs: dedupe \? 0 : 4000,/)
  assert.match(source, /onReject: \(reason\) => \{ rejected\[reason\] = \(Number\(rejected\[reason\]\) \|\| 0\) \+ 1 \}/)
  // recordOcrLines itself must accept the option, not just the caller.
  assert.match(source, /function recordOcrLines\(lines, at, label = 'band', frame = '', insideVideo = false, reviewInsideVideo = insideVideo, options = \{\}\) \{/)
  assert.match(source, /const positionAware = options\.positionAware === true/)
  assert.match(source, /positionBucket\(raw && raw\.box \? raw\.box : null\)/)
})

test('one pass leaves one decision row with the verification counters', () => {
  assert.match(source, /void appendDecision\(scenePassDecision\(\{/)
  // The row shape itself (kind:'ocr-frame', counters) is pinned in scene-ocr.test.mjs.
  assert.match(source, /scenePassDecision,/)
  assert.match(source, /kept: recorded\.length,/)
  assert.match(source, /filtered,\n\s+rejected,/)
  assert.match(source, /kind: 'ocr-frame-error',/)
})

test('the change mode has a sweep clock that is armed and stopped with the watch', () => {
  assert.match(source, /let ocrFrameSweepTimer = null/)
  assert.match(source, /function stopOcrFrameSweep\(\) \{/)
  assert.match(source, /function armOcrFrameSweep\(delayMs = null\) \{/)
  assert.match(source, /watcher\.sceneFrame\.sweepDue = true\n\s+kickOcr\(\)/)
  // Watch start arms it; watch stop and config switches stop it.
  assert.match(source, /armPuzzleScan\(1000\)\n\s+\/\/ Frame mode 'change' also needs a clock/)
  assert.match(source, /if \(watcher\.running && generation === watcher\.generation\) armOcrFrameSweep\(1000\)/)
  assert.match(source, /stopPuzzleScan\(\)\n\s+stopOcrFrameSweep\(\)/)
  assert.match(source, /resetOcrFrameState\('stop'\)/)
})

test('a new watch session and a live mode switch reset the baseline picture', () => {
  assert.match(source, /resetOcrFrameState\('start'\)/)
  assert.match(source, /if \(nextOcrFrameMode !== appliedOcrFrameMode\) \{/)
  assert.match(source, /resetOcrFrameState\('mode-change'\)\n\s+if \(watcher\.running\) armOcrFrameSweep\(500\)/)
  assert.match(source, /function resetOcrFrameState\(reason = ''\) \{/)
  assert.match(source, /sceneDedupe\.reset\(\)/)
  // The baseline PNG is ours; the band cleanup must take it too.
  assert.match(source, /const reference = watcher\.sceneFrame\.refPath\n\s+if \(reference !== '' && !watcher\.pinnedFrames\.has\(reference\)\)/)
  assert.match(source, /copyFile\(saved\.path, candidatePath\)/)
})

test('the settings page offers the switch group and its conditional rows', () => {
  for (const field of ['ocrFrameMode', 'ocrFrameSweepSec', 'ocrFrameDedupe']) {
    assert.match(client, new RegExp("'" + field + "'"), 'FIELDS entry ' + field)
  }
  assert.match(client, /const ocrFrameModeValue = value => \['full', 'change'\]\.includes\(value\) \? value : 'band'/)
  assert.match(client, /next\.ocrFrameMode = ocrFrameModeValue\(next\.ocrFrameMode\)/)
  assert.match(client, /next\.ocrFrameSweepSec = 20/)
  assert.match(client, /next\.ocrFrameDedupe = true/)
  assert.match(client, /if \(key === 'ocrFrameMode'\) value = ocrFrameModeValue\(value\)/)
  assert.match(client, /if \(key === 'ocrFrameSweepSec'\) value = clamp\(Number\(value\), 0, 300, 20\)/)
  // The switch group itself, and the two modes that only make sense off-band.
  assert.match(client, /label: '读取范围'/)
  assert.match(client, /'字幕条带（默认）'/)
  assert.match(client, /'游戏画面全域'/)
  assert.match(client, /'变化区域（省算力）'/)
  assert.match(client, /ocrFrameMode === 'change'\n\s+\? h\(Row, \{ label: '补扫间隔（秒）'/)
  assert.match(client, /ocrFrameMode !== 'band'\n\s+\? h\(Row, \{ label: '文字去重'/)
  assert.match(client, /ocrFrameMode === 'band' && !xiaomiOcr && !flashOcr && h\(Row, \{ label: '一次读几帧'/)
  assert.match(client, /ocrFrameMode === 'band' && !xiaomiOcr && !flashOcr && h\(Row, \{ label: '对话带缓冲'/)
  assert.match(client, /变化区域需要本地 RapidOCR/)
  assert.match(client, /游戏画面全域走云端时，需要先勾选下方的「允许整帧上云」/)
})

test('the OCR service exposes the /ocr-scene protocol the plugin calls', () => {
  assert.match(service, /POST \/ocr-scene \(JSON\)\s+-> \{"lines", "regions", "full", "ms", "w", "h"\}/)
  assert.match(service, /def scene_regions\(image, references\):/)
  assert.match(service, /def recognize_scene\(engine, image, references\):/)
  assert.match(service, /if path in \("\/ocr", "\/ocr-region", "\/ocr-batch", "\/ocr-scene"\):/)
  assert.match(service, /if path == "\/ocr-scene":/)
  assert.match(service, /"regions": scene\["regions"\],/)
  // raw_lines must give the pixel box the scene path maps back to the frame.
  assert.match(service, /out\.append\(\{"text": text, "centre": centre, "score": score, "box": box\}\)/)
})

test('the whole-picture cloud path is a separate, consent-gated permission', () => {
  for (const field of ['ocrFrameCloudConsent', 'ocrFrameCloudMaxPer10Min']) {
    assert.match(source, new RegExp(field + ': z\\.'), 'schema field ' + field)
    assert.match(source, new RegExp('args\\.' + field), 'set argument ' + field)
    assert.match(source, new RegExp("'" + field + "'"), 'tool parameter ' + field)
  }
  assert.match(source, /ocrFrameCloudConsent: z\.boolean\(\)\.default\(false\)/)
  assert.match(source, /ocrFrameCloudMaxPer10Min: z\.number\(\)\.default\(6\)/)
  assert.match(source, /const ocrFrameCloudConsent = \(\) => readOption\(config, 'ocrFrameCloudConsent', false\) === true/)
  assert.match(source, /const ocrFrameCloudMaxPer10Min = \(\) => Math\.round\(numberOption\(readOption\(config, 'ocrFrameCloudMaxPer10Min', 6\), 0, 60, 6\)\)/)
  assert.match(source, /ocrFrameCloudConsent: \{ type: 'boolean'/)
  assert.match(source, /ocrFrameCloudMaxPer10Min: \{ type: 'number'/)
  // The screen/browser source must be cropped before anything leaves the machine.
  assert.match(source, /function ocrFrameCloudAvailability\(\) \{/)
  assert.match(source, /reason: 'cloud-crop-required'/)
  assert.match(source, /async function ocrFrameCloudAndRecord\(agent, token\) \{/)
  assert.match(source, /if \(!ocrFrameCloudConsent\(\)\) \{\n\s+noteOcrFrameFallback\('cloud-consent-required'\)/)
  assert.match(source, /async function saveFrameWithinBudget\(agent, token, maxBytes = FLASH_FRAME_MAX_BYTES\) \{/)
  assert.match(source, /flashOcr\.recognizeFrame\(bytes, \{/)
  assert.match(source, /'frame-cloud'/)
  assert.match(source, /engine: FLASH_OCR_ENGINE,\n\s+bytes: bytes\.length/)
  assert.match(source, /function cloudFrameQuota\(at = Date\.now\(\)\) \{/)
  assert.match(source, /kind: 'ocr-frame-cloud-skip'/)
  // Cloud full-frame is only reachable through the frame branch, never the band.
  assert.match(source, /engine === FLASH_OCR_ENGINE && frameMode === 'full'/)
  assert.match(source, /noteOcrFrameFallback\('cloud-change-needs-rapidocr'\)/)
  // A live engine/consent switch stops the local sweep and re-arms nothing for cloud.
  assert.match(source, /nextOcrFrameEngine !== appliedOcrFrameEngine \|\| nextOcrFrameConsent !== appliedOcrFrameConsent/)
  assert.match(source, /ocrFrameMode\(\) !== 'change' \|\| ocrEngine\(\) !== 'rapidocr'/)
  // Status and the debrief snapshot must carry the new permission.
  assert.match(source, /ocrFrameCloudConsent: ocrFrameCloudConsent\(\),\n\s+ocrFrameCloudMaxPer10Min:/)
  assert.match(source, /云端 DeepSeek 整帧（≤/)
})

test('the settings page exposes the cloud consent only for full + DeepSeek Flash', () => {
  assert.match(client, /'ocrFrameCloudConsent', 'ocrFrameCloudMaxPer10Min'/)
  assert.match(client, /next\.ocrFrameCloudConsent = false/)
  assert.match(client, /next\.ocrFrameCloudMaxPer10Min = 6/)
  assert.match(client, /if \(key === 'ocrFrameCloudConsent'\) value = value === true/)
  assert.match(client, /if \(key === 'ocrFrameCloudMaxPer10Min'\) value = clamp\(Number\(value\), 0, 60, 6\)/)
  assert.match(client, /flashOcr && ocrFrameMode === 'full'/)
  assert.match(client, /'允许整帧上云（DeepSeek Flash）'/)
  assert.match(client, /'每 10 分钟整帧上云次数'/)
  assert.match(client, /变化区域需要本地 RapidOCR/)
  assert.match(client, /requires\('允许整帧上云\|每 10 分钟整帧上云次数'/)
})

test('the local Xiaomi model may read the whole picture without an upload consent', () => {
  // Permission here is local: the model runs on this machine, so there is no
  // consent switch — but it still only sees the captureRect-cropped game frame.
  assert.match(source, /engine === 'xiaomi-ocr' && frameMode === 'full'/)
  assert.match(source, /if \(availability\.ok\) return ocrFrameXiaomiAndRecord\(agent, token\)/)
  assert.match(source, /noteOcrFrameFallback\('xiaomi-change-needs-rapidocr'\)/)
  assert.match(source, /async function ocrFrameXiaomiAndRecord\(agent, token\) \{/)
  assert.match(source, /const result = await recognizeXiaomiFrame\(saved\.path, stillCurrent\)/)
  assert.match(source, /'frame-xiaomi'/)
  assert.match(source, /engine: 'xiaomi-ocr',/)
  assert.match(source, /async function recognizeXiaomiFrame\(path, stillCurrent\) \{/)
  assert.match(source, /recognizeFrame\(bytes, \{ signal: request\.signal \}\)/)
  // Same 2 MiB model cap, via the shared downscaling saver.
  assert.match(source, /saveFrameWithinBudget\(agent, token, XIAOMI_OCR_MAX_BYTES\)/)
  // A generative whole-picture label must never become evidence or a clue.
  assert.match(source, /engine === 'frame-cloud' \|\| engine === 'frame-xiaomi'/)
  assert.match(source, /本地小米 OCR 整帧（慢，仅上下文，不写证据）/)
})

test('the settings page lets the local Xiaomi model use the full read range', () => {
  assert.match(client, /const xiaomiFull = xiaomiOcr && ocrFrameMode === 'full'/)
  assert.match(client, /ocrFrameSupported = ocrEngine === 'rapidocr' \|\| xiaomiFull/)
  assert.match(client, /本地小米 OCR 整帧：画面不出本机/)
  // The model is slow and generative, so the page must say so before the player
  // picks it for a whole-picture read.
  assert.match(client, /不写证据、不进线索本/)
})

test('the Xiaomi OCR module exposes a frame read with its own prompt and budget', () => {
  const xiaomi = read('lib/xiaomi-ocr.js')
  const xiaomiTest = read('tests/xiaomi-ocr.test.mjs')
  assert.match(xiaomi, /export const XIAOMI_OCR_MAX_BYTES = MAX_IMAGE_BYTES/)
  assert.match(xiaomi, /export const XIAOMI_FRAME_MAX_OUTPUT_TOKENS = 512/)
  assert.match(xiaomi, /export const XIAOMI_FRAME_TIMEOUT_MS = 60_000/)
  assert.match(xiaomi, /const FRAME_TASK_PROMPT = 'Extract the text in the image\. Transcribe every clearly legible piece of on-screen text/u)
  assert.match(xiaomi, /async recognizeFrame\(imageBytes, \{ signal \} = \{\}\) \{/)
  assert.match(xiaomi, /num_predict: XIAOMI_FRAME_MAX_OUTPUT_TOKENS/)
  // The raw template must still be the upstream single-image one.
  assert.match(xiaomi, /const FRAME_PROMPT = `<\|im_start\|>user\\n\[img-0\]\$\{FRAME_TASK_PROMPT\}/)
  assert.match(xiaomiTest, /whole-picture reading uses the frame prompt/)
})
