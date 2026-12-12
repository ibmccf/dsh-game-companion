/**
 * Game companion: gives a model eyes on a game while the user plays a
 * story-driven puzzle game, plus a cheap scene-change log.
 *
 * Two capture modes, both configurable from the plugin's own page:
 *   - `screen`  the whole virtual desktop (all monitors), no window name needed;
 *   - `window`  one window, matched by title regex and/or process name.
 *
 * Two tools:
 *   - `game_look`   captures one frame now and returns its path; the model then
 *                   reads it with the ordinary `read_image` tool.
 *   - `game_watch`  reports the background sampler that only grabs a coarse
 *                   colour grid per tick. A PNG is written only when the picture
 *                   actually moves, so idle scenes cost nothing.
 *
 * The 盯屏 switch in the sidebar is the single entry point for every capture
 * feature: only the player turns it on or off, no tool can start it, and while
 * it is off nothing samples the screen, transcribes audio, or wakes the model.
 *
 * The plugin never sends input to the game and never speaks on its own: it hands
 * the model eyes and a memory of motion, and the conversation stays user-led.
 *
 * Two constraints shape this file:
 *   - A profile bundle is linked from the caller's workspace, so Node resolves
 *     bare imports from the workspace upward and cannot see `@deepseek-ai/*`
 *     inside the Desktop `app.asar`. Tool definitions are therefore plain objects
 *     with raw JSON Schema, and the one Host schema package this file needs
 *     (schemastery, for a configuration form) is imported by absolute file URL
 *     from the running installation. Without it the tools still work; the form
 *     is simply not declared.
 *   - The Host aborts on an uncaught exception, so every timer callback catches.
 *
 * @module dsh-game-companion
 */

import { randomUUID } from 'node:crypto'
import { spawn } from 'node:child_process'
import { access, appendFile, copyFile, mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile } from 'node:fs/promises'
import { basename, dirname, isAbsolute, join, resolve } from 'node:path'
import { CaptureAgent } from './lib/agent-client.js'
import { cadenceComparison } from './lib/probe-cadence.js'
import { createWatchRecord, watchRecordMarkdown } from './lib/watch-record.js'
import { resultState } from './lib/result-state.js'
import { createNoiseFloor } from './lib/noise-floor.js'
import { createOnlineSampler } from './lib/online-sampler.js'
import { lookGate } from './lib/look-gate.js'
import { createCaptureProvenance } from './lib/capture-provenance.js'
import { createWgcAgent } from './lib/wgc-agent.js'
import { captureWindowPreview, createWindowPreviewRoute } from './lib/window-preview.js'
import {
  DEFAULT_WINDOW_CAPTURE_BACKEND,
  isWindowCaptureBackend,
  normalizeWindowCaptureBackend,
  probeWgcCapability,
} from './lib/wgc-capture.js'
import { composeFactMessage, createFactTracker } from './lib/banter-facts.js'
import { composeBanterMessage } from './lib/banter.js'
import { isNoiseLine as isChromeLine, nextGapMsFromConfig, scoreBeat } from './lib/banter-trigger.js'
import { createPetQueue } from './lib/pet-queue.js'
import { PET_FACT_CAP, PET_LINE_CAP, PET_PUZZLE_CAP, graphemeLength, preparePetText, shapePetLine, splitPetText, speechPlan } from './lib/pet-contract.js'
import { chatReplyToPetSegments } from './lib/chat-mirror.js'
import { IDLE_ANIMATIONS, PET_MARKER, PUZZLE_MARKER, TAG_ANIMATIONS, petReplyHint, parsePetReply, splitMarker } from './lib/pet-tag.js'
import { endingMarkerOf } from './lib/ending-marker.js'
import { isEndingWakeFresh, isRepeatedScreenOnly, isSceneSuppressed, isWrapUpDue } from './lib/wake-gate.js'
import {
  appendEvent,
  formatDigest,
  nextSummary,
  normalizeCharacter,
  normalizeEvent,
  normalizeThread,
  summaryGuard,
  upsertCharacter,
  upsertThread,
} from './lib/memory.js'
import {
  addGlobalFact,
  compactGlobalStore,
  forgetGlobalFact,
  formatGlobalDigest,
  globalArchiveStats,
  globalCardKey,
  globalMemoryStorePath,
  globalStoreStats,
  loadGlobalStore,
  pruneGlobalStore,
  saveGlobalStore,
  searchGlobalFacts,
} from './lib/global-memory.js'
import { buildGameCard } from './lib/global-card.js'
import { evaluateConsolidation, summaryWatermark, CONSOLIDATE_LIMITS } from './lib/memory-consolidate.js'
import { runConsolidationAttempt } from './lib/consolidate-runner.js'
import { createSelfEchoRing, isSelfEcho, ECHO_CLAUSE_DEFAULTS } from './lib/echo.js'
import { clueEligibility, hasClueHostChrome, shortNumberNoticeAllowed } from './lib/clue-eligibility.js'
import { cleanMemorySpace, memorySpaceFromVideoTitle, videoPartitionFromTitle } from './lib/memory-space.js'
import { MAX_HOTWORDS, formatAliasText, formatHotwordText, mergeAliases, mergeHotwords, parseAliasText, parseHotwordText, removeHotwords } from './lib/hotwords.js'
import { isClueLine, isFormatNoise, isHostUi } from './lib/text-filters.js'
import { createOcrClueConfirmation } from './lib/ocr-clue-confirmation.js'
import {
  DEFAULT_FRAME_SWEEP_SEC,
  MAX_FRAME_SWEEP_SEC,
  OCR_FRAME_MODE_LABELS,
  createSceneDedupe,
  isBrowserProcess,
  isOcrFrameMode,
  normalizeOcrFrameMode,
  parseSceneResponse,
  planScenePass,
  positionBucket,
  sceneCropKey,
  sceneFrameGate,
  sceneFrameSummary,
  scenePassDecision,
} from './lib/scene-ocr.js'
import { createCandidateTracker } from './lib/proper-noun.js'
import { MODE_PUZZLE, resolveMode } from './lib/mode.js'
import {
  banterAllowed,
  chooseNotice,
  composePrompt,
  ocrLockDecision,
  pickLookWidth,
  resolveBanterPolicy,
  resolveOcrPriority,
  resolveWakePolicy,
  textWakeAllowed,
  wakeAllowed,
} from './lib/overlay.js'
import { extractNarrativeClues } from './lib/narrative-clue.js'
import {
  TEXT_WAKE_DEFAULTS,
  classifyTextWake,
  composeTextWake,
  mergeTextWakeLines,
  scoreTextWake,
  textWakeDedupeKey,
} from './lib/text-wake.js'
import { classifyScene, isCreditsText, isMenuText } from './lib/scene-style.js'
import { allowedAsrChannels, channelLabel, channelStartPayload, dedupeChannels, describeRouting, normalizeChannels, resolveRouting, speechPolicy, storyAudioReady, summarizeChannels } from './lib/audio-channels.js'
import { matchesWindowAudioBinding, sameWindowAudioTarget, verifiedWindowAudioTarget } from './lib/window-audio.js'
import { createBranchRuntime } from './lib/branch-runtime.js'
import { tagToEmotion } from './lib/pet-emotion.js'
import { DEEPSEEK_ASR_ENGINE as ASR_ENGINE_DEEPSEEK, CLOUD_ASR_MIN_GAP_MS, cloudAsrEnabledForWatch, cloudAsrSegmentFresh, isCloudAsrEngine, transcribeWithDeepSeek } from './lib/deepseek-asr.js'
import {
  QWEN_ASR_DEFAULT_BASE_URL,
  QWEN_ASR_DEFAULT_MODEL,
  QWEN_ASR_CREDENTIAL_REF,
  QWEN_ASR_ENGINE as ASR_ENGINE_QWEN_CLOUD,
  buildQwenVocabulary,
  clearQwenCloudKey,
  hasQwenCloudKey,
  normalizeQwenBaseUrl,
  qwenCredentialState,
  storeQwenCloudKey,
  transcribeWithQwen,
} from './lib/qwen-asr.js'
import { DEEPSEEK_KEY_HELP, hasDeepSeekCloudKey } from './lib/deepseek-cloud.js'
import { farewellMarkerOf } from './lib/farewell.js'
import { createEmbedClient } from './lib/embed-client.js'
import { collectRecallCorpus, cosineUnit, planDedup, selectRecall } from './lib/semantic.js'
import { PROACTIVE_HOLD_MS, holdsProactiveTurn } from './lib/proactive-hold.js'
import { buildFacts, describeFacts, normalizeRegions } from './lib/scene-parse.js'
import { BUDGET_WINDOW_MS, MAX_FRAME_AGE_MS, VISION_STATS_EMPTY, bumpVisionStats, fallbackLine, normalizeVisionConfig, probeOllamaModel, requestOllamaCaption, shouldCaption, warmOllamaModel } from './lib/vision-client.js'
import { SALIENT_DEFAULTS, createSalientGate, decodeCells, destructionVerdict, goreSignature, salientPrompt } from './lib/gore-watch.js'
import { createCaptionTracker } from './lib/vision-caption.js'
import { createXiaomiOcr, XIAOMI_OCR_MAX_BYTES } from './lib/xiaomi-ocr.js'
import { createFlashOcr, FLASH_FRAME_MAX_BYTES, FLASH_OCR_ENGINE, FLASH_OCR_MAX_BYTES, flashSubtitleCrop, matchesFlashSubtitleCrop } from './lib/deepseek-flash-ocr.js'
import { intersectionOverUnion, validateCaptureRect } from './lib/rect-fit.js'
import { DEBRIEF_TEMPLATE, buildDialogue, buildTimeline, filterWindow, framesToCopy, parseJsonl, renderPrompt, renderStats, summarize } from './lib/debrief.js'
import { createSceneEvidence } from './lib/scene-evidence.js'
import { isBoundaryState, sceneStateOf } from './lib/scene-state.js'
import { createVisualEvents } from './lib/visual-events.js'
import { createDeliveryLedger } from './lib/delivery-ledger.js'
import { HINT_AUTH_TTL_MS, createPuzzleScope } from './lib/puzzle-scope.js'
import { createSegmentTracker } from './lib/segment.js'
import { createCast, speakerEvidence } from './lib/speaker.js'
import { messageSourceKind, sessionMessageOf, userMessageOf } from './lib/session-event.js'
import { createEvidenceStore, durableFrame } from './lib/evidence.js'
import { isScanDue, scanIntervalMs } from './lib/scan.js'
import { solve as solvePuzzleSpec, statusLabel as solverStatusLabel, validateSpec as validateSolverSpec, verify as verifyPuzzleSpec } from './lib/solver/index.mjs'
import { createZ3Client } from './lib/solver/z3-client.js'
import { HINT_LEVELS, SPOILER_FALLBACK, createVault } from './lib/spoiler-gate.js'
import {
  acquireItem,
  formatWorldDigest,
  inferHere,
  normalizeItem,
  normalizeRoom,
  linkRooms,
  upsertRoom,
  useItem,
} from './lib/world-model.js'
import {
  classifyContent,
  contentTypeLabel,
  formatContentDigest,
  normalizeClassification,
  revise as reviseContentType,
} from './lib/content-type.js'
import {
  CLUE_KINDS,
  advanceHint,
  formatPuzzleDigest,
  linkClueToPuzzle,
  markSolved,
  upsertClue,
  upsertPuzzle,
} from './lib/puzzle-state.js'
import { isScareMuted, isScareSound, isScareVoice, noteScare, pickScareReactionLine, scareReactionAllowed, tensionFromAudio, buildFlashWakeText, buildScareWakeText } from './lib/scare.js'
import { SCARE_FRAME_WINDOW_MS, createScareGate } from './lib/scare-gate.js'
import { deliveryTag, formatActionBlock, formatSpeechBlock, normalizeWakeReply, sourceTag } from './lib/wake-input.js'
import { effectiveWakePrompt, VISUAL_ENTITY_CHECK, WAKE_PROMPT_PRESETS, resolveWakePrompt, resolveWakePromptPreset } from './lib/wake-prompts.js'
import { resolveCaptureRect } from './lib/capture-rect.js'
import { findBox, fractionsOf, nextRelocation } from './lib/video-box.js'
import {
  DEFAULT_FRAME_BYTES,
  RETENTION_CUSTOM,
  RETENTION_PRESETS,
  estimateDiskBytes,
  formatBytes,
  frameDiskWatermark,
  plannedFrameSeconds,
  isRetentionPreset,
  retentionMinutes,
  retentionPlan,
} from './lib/retention.js'
import { createEventQueue } from './lib/event-queue.js'
import {
  chooseSheetColumns,
  formatOffsetSeconds,
  formatSpanSeconds,
  planWakeImages,
  sheetColumnsByCount,
  sheetManifestHeader,
  sheetTimeline,
} from './lib/sheet-plan.js'
import {
  classifyChange,
  classifyChange2,
  kindLabel,
  rowCountsFromCells,
  shouldWake,
} from './lib/change-classify.js'
import { buildOutline } from './lib/outline.js'
import { GLYPH_SHARE, MIN_GLYPH_PX, pngSize, sheetLegibility, zoomLegibility } from './lib/legibility.js'
import { createPetBackend, createStandaloneSettingsCache, DSH_PET_ROUTE, STANDALONE_DEFAULT_PORT, standaloneLifetime } from './lib/pet-backend.js'
import { DELIVERY_OUTCOMES, classifyDelivery, createEndpointBackoff, deliveryEndpointKey } from './lib/delivery-outcome.js'
import { createOfflineHold, createPetHealth } from './lib/pet-health.js'
import { planEchoRegistration } from './lib/pet-echo.js'
import { FISH_WITHU_PUZZLE_CUE, fishWithUScript, fishWithuLineLimit } from './lib/fish-withu-script.js'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  GRID_COLS,
  GRID_ROWS,
  captureFrame,
  changedRatio,
  defaultFrameDir,
  listWindows,
  pruneFrames,
  resolveFrameDir,
} from './lib/capture.js'

import { createWatchDialogueRouter } from './lib/watch-dialogue.js'
import { createSilentReview } from './lib/silent-review.js'
import { clueSourceNoise, selectClueReviewCandidates, validateClueReviewChanges } from './lib/clue-review.js'
import { runSilentReviewCall } from './lib/silent-review-host.js'
import { toneLine } from './lib/tone.js'

export const name = 'game-companion'
export const inject = ['tools', 'systemPrompt']

/** Bumped whenever behavior changes, so status can prove which loaded generation answered. */
export const BUILD = 64

/** Where the schema library was finally resolved from, surfaced by `game_config`. */
let schemaSource = 'unresolved'

/**
 * Load the Harness's own schemastery so the plugin can declare a `Config` schema
 * the settings form understands.
 *
 * Bundled packages live inside the Desktop `app.asar`, which a workspace-linked
 * bundle cannot reach through a bare specifier. `DSH_INSTALL_DIR` is only set for
 * shell calls, not for the Host process itself, so the candidate list also walks
 * the running executable's `resources` directory; a plain `dsh web` install
 * resolves the bare specifier instead. Failure is survivable: the tools keep
 * working, only the settings form cannot be exposed for this entry.
 * @returns {Promise<object|undefined>} the schema library, when resolvable
 */
async function loadSchemastery() {
  const candidates = []
  const toUrl = (path) => pathToFileURL(path).href
  const installDir = process.env.DSH_INSTALL_DIR
  if (installDir) {
    candidates.push({ source: 'DSH_INSTALL_DIR', specifier: toUrl(join(dirname(installDir), 'schemastery', 'lib', 'index.mjs')) })
  }
  const execDir = dirname(process.execPath || '')
  for (const resources of [join(execDir, 'resources', 'app.asar'), join(execDir, 'resources', 'app')]) {
    for (const root of [join(resources, 'dsh', 'node_modules'), join(resources, 'node_modules')]) {
      candidates.push({
        source: root,
        specifier: toUrl(join(root, '@deepseek-ai', 'schemastery', 'lib', 'index.mjs')),
      })
    }
  }
  candidates.push({ source: 'bare specifier', specifier: '@deepseek-ai/schemastery' })
  for (const candidate of candidates) {
    try {
      const module = await import(candidate.specifier)
      const schema = module.default ?? module
      if (typeof schema === 'function' && typeof schema.object === 'function') {
        schemaSource = candidate.source
        return schema
      }
    } catch {
      // Try the next location.
    }
  }
  return undefined
}

const z = await loadSchemastery()

/**
 * Deployment knobs. Every field is `volatile`, so the settings form edits them
 * live: the plugin is not remounted and the next tool call reads the new value.
 * Absent schemastery this export is undefined and the loader keeps the values
 * opaque, which is why every read below tolerates a plain value.
 */
export const Config = z === undefined
  ? undefined
  : z.object({
    captureMode: z.string().default('screen').volatile(),
    /** Window-mode frame backend: BitBlt is the existing GDI copy; WGC is the
     *  Windows Graphics Capture path and needs the native helper. Inert while
     *  captureMode is screen. */
    windowCaptureBackend: z.string().default(DEFAULT_WINDOW_CAPTURE_BACKEND).volatile(),
    windowTitle: z.string().default('').volatile(),
    processName: z.string().default('').volatile(),
    interpreterHint: z.string().default('').volatile(),
    maxWidth: z.number().default(1280).volatile(),
    keepFrames: z.number().default(60).volatile(),
    frameHistory: z.number().default(60).volatile(),
    eventCapacity: z.number().default(500).volatile(),
    keepTextEvents: z.number().default(200).volatile(),
    /** '15m' | '30m' | '60m' overrides the four numbers; 'custom' uses them as typed. */
    retentionPreset: z.string().default('custom').volatile(),
    keepOcrBands: z.number().default(6).volatile(),
    ocrBatchSize: z.number().default(3).volatile(),
    muteAfter: z.number().default(3).volatile(),
    /** UI gate: the 缓存与保留 group stays collapsed until this is on. */
    showMemorySettings: z.boolean().default(false).volatile(),
    intervalMs: z.number().default(1500).volatile(),
    fps: z.number().default(8).volatile(),
    autoCrop: z.boolean().default(true).volatile(),
    ocrEngine: z.string().default('rapidocr').volatile(),
    ocrQuality: z.union([z.const('standard'), z.const('high')]).default('standard').volatile(),
    ocrXiaomiPort: z.number().step(1).min(1024).max(65535).default(11434).volatile(),
    ocrLanguage: z.string().default('').volatile(),
    ocrServicePort: z.number().default(8765).volatile(),
    audioSource: z.string().default('').volatile(),
    audioServicePort: z.number().default(8766).volatile(),
    /** '' off | 'faster-whisper' | 'qwen3-asr' | 'http-api' | 'dsh-speech'. */
    asrEngine: z.string().default('').volatile(),
    asrQwenDevice: z.union([z.const('cpu'), z.const('cuda')]).default('cpu').volatile(),
    asrQwenModelPath: z.string().default('').volatile(),
    asrQwenPython: z.string().default('').volatile(),
    asrModel: z.string().default('').volatile(),
    asrDevice: z.string().default('cuda').volatile(),
    asrComputeType: z.string().default('int8_float16').volatile(),
    asrLanguage: z.string().default('zh').volatile(),
    asrApiUrl: z.string().default('').volatile(),
    asrApiKeyEnv: z.string().default('').volatile(),
    /** 千问AI平台（platform.qianwenai.com）的 Qwen-ASR（"千问云 ASR"）。 */
    asrQwenCloudBaseUrl: z.string().default(QWEN_ASR_DEFAULT_BASE_URL).volatile(),
    /** 旧版明文 Key，仅作读取兜底；新 Key 保存在 DSH 凭据库（DASHSCOPE_API_KEY）。 */
    asrQwenCloudApiKey: z.string().default('').volatile(),
    asrQwenCloudModel: z.string().default(QWEN_ASR_DEFAULT_MODEL).volatile(),
    asrVadThreshold: z.number().default(-42).volatile(),
    /** Hearing tags: emotion + acoustic event for each utterance (needs the
     *  SenseVoice weights; missing weights only mean no emotion, never no text). */
    asrTags: z.boolean().default(true).volatile(),
    /** Pre-roll kept before each utterance, in ms (0 = off). */
    asrPrerollMs: z.number().default(0).volatile(),
    /** Cancel the pet generation when the player asks (A3); false restores the old "let it finish" behaviour. */
    petInterruptOnAsk: z.boolean().default(true).volatile(),
    /**
     * B path of A3: a line from the player's own microphone also cancels the
     * pet. Off by default because the microphone channel is off by default and
     * a false positive would cut a line the player wanted to hear.
     */
    petInterruptOnVoice: z.boolean().default(false).volatile(),
    /** Drop transcripts the model invented out of music or noise. */
    asrArtifactFilter: z.boolean().default(true).volatile(),
    /** Speech gate: auto (Silero when installed) | silero | energy. */
    asrVad: z.string().default('auto').volatile(),
    /** Discrete sound events (knock, footsteps, alarm …) from the AudioSet tagger. */
    asrSounds: z.boolean().default(true).volatile(),
    asrTagModel: z.string().default('').volatile(),
    asrSoundModel: z.string().default('').volatile(),
    /**
     * 动作候选支路（2026-12-11 计划）。off 不启动任何工作进程、不申请低清帧；
     * shadow 只写决策日志与证据引用，零玩家输出、零配额消耗；assist 只把候选
     * 附加给既有交付，不改变原仲裁结论。
     */
    actionMode: z.union([z.const('off'), z.const('shadow'), z.const('assist')]).default('off').volatile(),
    actionModel: z.union([z.const('baseline'), z.const('movinet_a0'), z.const('movinet_a2')]).default('baseline').volatile(),
    actionFps: z.number().default(5).volatile(),
    actionWindowMs: z.number().default(3000).volatile(),
    actionStrideMs: z.number().default(1000).volatile(),
    actionQueueBlocks: z.number().default(2).volatile(),
    actionRetainDebugFrames: z.boolean().default(false).volatile(),
    actionWorkerTimeoutMs: z.number().default(5000).volatile(),
    /**
     * 动作描述支路（2026-12-11 开发计划）：把动作候选 episode 的人物动作描述交给
     * 本地/云端 VLM，只产出观察、不做提醒决定。off 不复制帧、不调用模型；shadow 只写
     * 事件与状态日志、不注入唤醒；on 把最近两条描述注入唤醒输入。全部 volatile。
     */
    actionCaption: z.union([z.const('off'), z.const('shadow'), z.const('on')]).default('off').volatile(),
    actionCaptionModel: z.string().default('qwen3-vl:2b-instruct').volatile(),
    actionCaptionMaxPer10Min: z.number().default(6).volatile(),
    actionCaptionTimeoutMs: z.number().default(12000).volatile(),
    actionCaptionStripFrames: z.number().default(8).volatile(),
    actionCaptionBackend: z.union([z.const('local'), z.const('cloud')]).default('local').volatile(),
    actionCaptionCloudUrl: z.string().default('').volatile(),
    actionCaptionCloudModel: z.string().default('').volatile(),
    /** 只存环境变量名，绝不存 key 本体（与 asrApiKeyEnv 同一套做法）。 */
    actionCaptionCloudKeyEnv: z.string().default('').volatile(),
    actionCaptionCloudTimeoutMs: z.number().default(15000).volatile(),
    actionCaptionCloudMaxPer10Min: z.number().default(6).volatile(),
    /** 云端会把拼图条带发往第三方：必须显式同意。 */
    actionCaptionCloudConsent: z.boolean().default(false).volatile(),
    actionCaptionCloudAllowUncropped: z.boolean().default(false).volatile(),
    /** 默认关：描述文本不进任何日志文件。打开后每条 ok 描述的全文写进 action-shadow 决策日志行（captionText），仅供本机回看。 */
    actionCaptionLogText: z.boolean().default(false).volatile(),
    /**
     * 音乐描述支路（2026-12-11 计划）。取源是原生助手的 48 kHz 并行旁路，
     * 不是 16 kHz 转写流的重采样。off 时不启动侧车、不加载权重。
     */
    musicMode: z.union([z.const('off'), z.const('shadow'), z.const('assist')]).default('off').volatile(),
    musicModel: z.union([z.const('mert_v1_95m'), z.const('baseline_mfcc')]).default('mert_v1_95m').volatile(),
    musicWindowMs: z.number().default(5000).volatile(),
    musicStrideMs: z.number().default(2500).volatile(),
    musicServicePort: z.number().default(8770).volatile(),
    musicMinScore: z.number().default(0.55).volatile(),
    /** 逗号分隔的标签 id 白名单；空表示没有可校准的标签（probe 模式）。 */
    musicLabels: z.string().default('').volatile(),
    /** Comma-separated names the transcriber should hear correctly (and that
     *  auto-character memory treats as cast on first sighting). */
    asrHotwords: z.string().default('').volatile(),
    /** Store hotwords in the current game/video memory space. */
    asrHotwordsByVideo: z.boolean().default(false).volatile(),
    /**
     * 动态热词：让模型把确认过的人名写进当前游戏的空间，下一句转写就用上。
     * 关着时 game_memory action=hotwords 只读不写——热词表是转写提示词，
     * 谁来改、什么时候改，应该由玩家决定。
     */
    dynamicHotwords: z.boolean().default(false).volatile(),
    /** Transcripts below this confidence are context-only. */
    asrMinConfidence: z.number().default(0.55).volatile(),
    /** OCR band: the dialogue box inside the captured window, as height fractions
     *  of the capture. The default keeps bilibili's player chrome out of the read. */
    ocrBandTop: z.number().default(0.55).volatile(),
    ocrBandBottom: z.number().default(0.9).volatile(),
    /** 'x,y,w,h' relative to the capture; wins over the two fractions when set. */
    ocrBandRect: z.string().default('').volatile(),
    /**
     * Which part of the picture OCR reads:
     *   'band'   — the subtitle band (default; today's behaviour);
     *   'full'   — the whole cropped game picture on every triggered pass;
     *   'change' — only the regions that changed since the last read, with a
     *              full-frame sweep every ocrFrameSweepSec seconds.
     * 'change' needs the local RapidOCR sidecar (region crops + line boxes).
     * 'full' also accepts the local xiaomi-ocr Ollama model (nothing leaves the
     * machine, slow, generative context only) and deepseek-flash once the player
     * turns on ocrFrameCloudConsent. A browser/desktop source still needs a
     * verified player crop; until then the band pipeline keeps running unchanged.
     */
    ocrFrameMode: z.string().default('band').volatile(),
    /** Full-frame sweep interval for ocrFrameMode='change' (0–300 s; 0 = off). */
    ocrFrameSweepSec: z.number().default(DEFAULT_FRAME_SWEEP_SEC).volatile(),
    /** Text + position de-duplication for the frame modes: report once while shown. */
    ocrFrameDedupe: z.boolean().default(true).volatile(),
    /**
     * 整帧上云同意开关（默认关）。
     *
     * 只有 ocrFrameMode='full' 且 ocrEngine='deepseek-flash' 时生效：把经
     * captureRect/播放器裁剪后的整帧游戏画面发给 DeepSeek 官方视觉接口。
     * 字幕条带路径的「只发字幕裁图」承诺不受影响。整屏模式或浏览器窗口在
     * 没有裁剪时不会上传（避免把桌面/地址栏送出去）。
     */
    ocrFrameCloudConsent: z.boolean().default(false).volatile(),
    /** 整帧上云每 10 分钟的次数上限（0 = 不限；默认 6）。 */
    ocrFrameCloudMaxPer10Min: z.number().default(6).volatile(),
    /** 'x,y,w,h' relative to the capture, used for every saved frame: crop to the
     *  video area so page chrome and a floating pet panel never reach the model.
     *  Pixels are anchored to one window size; fractions (0–1) are recomputed per
     *  frame and survive a resize or a DPI change. */
    captureRect: z.string().default('').volatile(),
    /** Automatically relocate the video rectangle inside a changing browser layout. */
    autoVideoBox: z.boolean().default(false).volatile(),
    /** How often to inspect a coarse color grid for a moved video box (5–120 s). */
    videoBoxIntervalSec: z.number().default(10).volatile(),
    /** Process names whose windows are painted black in every frame and OCR band.
     *  Off by default: the desktop-pet panel is mostly transparent, so painting
     *  its whole rect black would erase real picture. Crop with captureRect
     *  instead; keep this for small overlays that really cover the game. */
    maskWindows: z.string().default('').volatile(),
    /** Keep sampling the same window handle instead of re-matching every frame. */
    lockWindow: z.boolean().default(true).volatile(),
    /** How much recent speech rides in front of a wake, and its hard caps. */
    wakeSpeechSec: z.number().default(15).volatile(),
    wakeSpeechLines: z.number().default(4).volatile(),
    wakeMaxChars: z.number().default(120).volatile(),
    /**
     * Record a character when a declared ASR hotword is seen twice. Off by
     * default: OCR also reads the credits and the overlay text, and every one of
     * those became an empty "character" in an earlier build.
     */
    memoryAutoCharacter: z.boolean().default(false).volatile(),
    autoNotify: z.boolean().default(false).volatile(),
    wakeWithImage: z.boolean().default(true).volatile(),
    /** Where the companion's one-liners are shown: off | dsh-pet | webhook | standalone | fish-withu. */
    petBackend: z.string().default('off').volatile(),
    petEndpoint: z.string().default('').volatile(),
    /** standalone app port (its default 17890); token empty reads the app config. */
    standalonePort: z.number().default(STANDALONE_DEFAULT_PORT).volatile(),
    standaloneToken: z.string().default('').volatile(),
    petName: z.string().default('main').volatile(),
    petDurationMs: z.number().default(8000).volatile(),
    petMaxChars: z.number().default(28).volatile(),
    petOnlyMarked: z.boolean().default(true).volatile(),
    /** 气泡的「人味」后处理：只加语气尾巴，不发言、不改事实。默认关。 */
    toneEnabled: z.boolean().default(false).volatile(),
    toneStrength: z.string().default('light').volatile(),
    /**
     * 人味后处理的两道「整句不动」保护。默认开，保持原有行为；剧情向游戏里
     * 引号和冒号几乎句句都有，可以关掉第一道，只保留代码/链接的硬保护。
     */
    toneGuardSpans: z.boolean().default(true).volatile(),
    toneGuardSerious: z.boolean().default(true).volatile(),
    petSpeak: z.boolean().default(true).volatile(),
    /** Let the pet act: trailing （吓）/（困）/… tags become dsh-pet animations. */
    petAnimations: z.boolean().default(true).volatile(),
    /**
     * 鱼你一起专用：把六种标签翻译成她的情绪参数和 〔身体指令〕，谜题提示会带头
     * 〔眼镜 竖食指〕。关掉就只发文字，另外两种后端不受影响。
     */
    fishWithUScript: z.boolean().default(true).volatile(),
    /**
     * 鱼你一起专用：在句子里前置 (轻笑)(喘气)(叹气)(清嗓子) 这类语气词。只对
     * MiniMax speech-2.8 系列生效，而且真的会出声，所以默认关。
     */
    fishWithUTone: z.boolean().default(false).volatile(),
    /** 鱼你一起：只播带有效尾标签的模型自动 🐟 陪看句；默认关。 */
    fishWithURequireTag: z.boolean().default(false).volatile(),
    /** Append-only decision log (<outDir or plugin>/logs/decisions-YYYY-MM-DD.jsonl). */
    decisionLog: z.boolean().default(true).volatile(),
    petWithFrame: z.boolean().default(false).volatile(),
    /** Mirror chat answers (player-typed questions) onto the pet bubble too. */
    petChatReplyEnabled: z.boolean().default(true).volatile(),
    /** Banter mode: off, or 'lines' to react to the dialogue itself. */
    banterMode: z.string().default('off').volatile(),
    hudRect: z.string().default('').volatile(),
    banterShadow: z.boolean().default(false).volatile(),
    dedicatedWatchDialogue: z.boolean().default(false).volatile(),
    /** Record would-send wakes/banter without delivering them (offline review). */
    shadowMode: z.boolean().default(false).volatile(),
    trustAudioSource: z.boolean().default(false).volatile(),
    banterEverySec: z.number().default(90).volatile(),
    banterWindowSec: z.number().default(30).volatile(),
    /** Beat rhythm: 'lines' (chatty) or 'events' (only when the moment scores). */
    banterTrigger: z.string().default('lines').volatile(),
    banterMinScore: z.number().default(50).volatile(),
    /** Banter instruction: empty means the built-in one; the 🐟 rule is always appended. */
    useCustomBanterPrompt: z.boolean().default(false).volatile(),
    banterPrompt: z.string().default('').volatile(),
    /** 'adaptive' lets scene, player activity and the last line length space the beats. */
    banterPace: z.string().default('adaptive').volatile(),
    /** Split a long reply into at most N bubbles instead of cutting it; 0 keeps cutting. */
    petSplitSegments: z.number().default(3).volatile(),
    /**
     * 裁切与排队都交给桌宠自己：整段原样递过去，由它按自己的气泡宽度拆条并
     * 入队。只对能在自己那一侧拆条的后端（鱼你一起）生效。
     */
    petDelegateToPet: z.boolean().default(false).volatile(),
    /** How many remembered facts ride next to each character in the digest. */
    memoryFactsPerCharacter: z.number().default(2).volatile(),
    /** Audio channels: a legacy source string, or JSON [{channel,source,enabled,weight}]. */
    audioChannels: z.string().default('').volatile(),
    /** Extra change criteria: a hot local block or a changed area also counts. */
    changeLocalCut: z.boolean().default(true).volatile(),
    changeAreaCut: z.boolean().default(true).volatile(),
    /** Scene regions (JSON {hud,inventory,map}) and icon replacement map. */
    sceneRegions: z.string().default('').volatile(),
    sceneIconMap: z.string().default('').volatile(),
    /** Small VLM: off by default; captions only on demand, never on every frame. */
    visionVlm: z.boolean().default(false).volatile(),
    visionVlmModel: z.string().default('').volatile(),
    visionVlmMaxPer10Min: z.number().default(6).volatile(),
    /**
     * How long one caption may take. The module default (4000 ms) was tuned for a
     * sidecar that no longer exists; a 2B vision model on CPU needs closer to ten
     * seconds, and at 4 s every call in the 2026-12-08 review timed out (129/129).
     * Read live through visionConfig(), so raising it applies without a reload.
     */
    visionVlmTimeoutMs: z.number().default(12000).volatile(),
    visionVlmPort: z.number().default(8768).volatile(),
    /**
     * 小 VLM 主动唤醒：只在「画面主体被破坏」时报一次，带当时那一帧。
     * 关着的时候它只做补充描述，不说话。
     */
    visionSalient: z.boolean().default(false).volatile(),
    visionSalientMaxPer10Min: z.number().default(12).volatile(),
    visionSalientGapSec: z.number().default(8).volatile(),
    /** 主动唤醒后压掉普通画面唤醒的时长；这一段里同一件事只说一遍。 */
    visionSalientHoldSec: z.number().default(6).volatile(),
    /** 定时巡场：画面没有新文字时也按间隔看一眼，结果只补充描述、不叫醒。 */
    visionAmbient: z.boolean().default(false).volatile(),
    visionAmbientSec: z.number().default(30).volatile(),
    /** 刚发生过一次带图唤醒时，巡场先安静这么久，别重看同一帧。 */
    visionAmbientAfterWakeSec: z.number().default(6).volatile(),
    visionAmbientMaxPer10Min: z.number().default(20).volatile(),
    /** 血腥/闪光快通道：低于常规阈值也存帧，只留证据、不唤醒。 */
    goreFastChannel: z.boolean().default(false).volatile(),
    /**
     * 谁来定 captureRect：off | heuristic（网格找播放器）| model（模型看唤醒图写入）。
     * 留空时回落到旧的 autoVideoBox 布尔。
     */
    videoBoxSource: z.string().default('').volatile(),
    captureRectModelMaxPer10Min: z.number().default(3).volatile(),
    captureRectModelMinIoU: z.number().default(0.85).volatile(),
    captureRectModelMinArea: z.number().default(0.15).volatile(),
    captureRectModelMaxArea: z.number().default(0.95).volatile(),
    captureRectModelAspectMin: z.number().default(0.5).volatile(),
    captureRectModelAspectMax: z.number().default(2.6).volatile(),
    captureRectModelHoldSec: z.number().default(300).volatile(),
    captureRectModelAllowClear: z.boolean().default(true).volatile(),
    captureRectModelHistory: z.number().default(3).volatile(),
    captureRectModelVerifySec: z.number().default(15).volatile(),
    /** Semantic memory (experiment): off by default; shadow mode only logs. */
    semanticEnabled: z.boolean().default(false).volatile(),
    semanticShadow: z.boolean().default(true).volatile(),
    semanticDedup: z.boolean().default(true).volatile(),
    semanticDedupThreshold: z.number().default(0.92).volatile(),
    semanticDedupWindowSec: z.number().default(600).volatile(),
    semanticRecall: z.boolean().default(true).volatile(),
    semanticRecallThreshold: z.number().default(0.6).volatile(),
    semanticRecallTopN: z.number().default(3).volatile(),
    semanticRecallBudget: z.number().default(180).volatile(),
    semanticModelPath: z.string().default('').volatile(),
    semanticTimeoutMs: z.number().default(300).volatile(),
    semanticServicePort: z.number().default(8769).volatile(),
    /** Story memory: one space per game, written by the model, read on every wake. */
    memoryEnabled: z.boolean().default(true).volatile(),
    memorySpace: z.string().default('').volatile(),
    /** Use the real capture-window title as the memory space; window mode only. */
    memoryByVideoTitle: z.boolean().default(false).volatile(),
    memoryWritesPer10Min: z.number().default(3).volatile(),
    /** Automatic recap at a story boundary: one background call, off by default. */
    memoryConsolidate: z.boolean().default(false).volatile(),
    /** Global memory: cross-game, cross-session facts; optional, off by default. */
    globalMemoryEnabled: z.boolean().default(false).volatile(),
    globalMemoryAutoWrite: z.boolean().default(true).volatile(),
    globalMemoryInject: z.boolean().default(true).volatile(),
    globalMemoryMaxChars: z.number().default(360).volatile(),
    globalMemoryMaxFacts: z.number().default(800).volatile(),
    globalMemoryRecallLimit: z.number().default(6).volatile(),
    globalMemoryRetentionDays: z.number().default(0).volatile(),
    globalMemoryCompactEnabled: z.boolean().default(true).volatile(),
    globalMemoryMaxFactsPerScope: z.number().default(120).volatile(),
    globalMemoryArchive: z.boolean().default(true).volatile(),
    globalMemoryArchiveKeepDays: z.number().default(180).volatile(),
    /** raw = mirror every game_memory write; card = only recaps; off = nothing. */
    globalMemoryMirrorMode: z.string().default('card').volatile(),
    globalMemoryDigestCards: z.number().default(2).volatile(),
    /** Wake instruction preset: buddy | narrator | custom. Empty uses legacy flags. */
    wakePromptPreset: z.string().default('').volatile(),
    /** Legacy custom flag kept for old profiles. */
    useCustomWakePrompt: z.boolean().default(false).volatile(),
    wakePrompt: z.string().default('').volatile(),
    notifyMinGapMs: z.number().default(45000).volatile(),
    notifyUnlimited: z.boolean().default(false).volatile(),
    notifyMaxPer10Min: z.number().default(10).volatile(),
    changeThreshold: z.number().default(0.03).volatile(),
    /**
     * Long-baseline diff: compare the grid with a sample 3–5 seconds old.
     *
     * A slow fade or a gradual pan moves every cell by a few levels per 125 ms
     * sample, so the pairwise diff never crosses changeThreshold and the change
     * is invisible. The 2026-12-07 《星期一》 run lost the first seconds of a
     * black-to-lit transition this way. Window/WGC mode only; other backends
     * simply never publish a long baseline.
     */
    changeDrift: z.boolean().default(true).volatile(),
    changeDriftSec: z.number().default(4).volatile(),
    minGapMs: z.number().default(3000).volatile(),
    /**
     * P0 skeleton switches (see docs/P0_IMPLEMENTATION_PLAN.md). Every default
     * reproduces today's behaviour; no call site reads them yet, so declaring
     * them cannot change what the plugin does.
     */
    sheetColumnsPolicy: z.string().default('legibility').volatile(),
    wakeSheet: z.boolean().default(false).volatile(),
    screenProbeAgent: z.boolean().default(true).volatile(),
    requireLook: z.boolean().default(false).volatile(),
    requireSegmentAnalysis: z.boolean().default(false).volatile(),
    onlineSampling: z.boolean().default(false).volatile(),
    sampleChangeUnits: z.number().default(0.3).volatile(),
    sampleMaxGapMs: z.number().default(6000).volatile(),
    sampleFrameLimit: z.number().default(0).volatile(),
    /**
     * Text/line-driven wake (the "the picture didn't move but the dialogue did"
     * channel). Scored from OCR/clue/ASR text that is already captured: no extra
     * screenshot, no capture lock. Off by default would hide the whole fix, but
     * it is inert until autoNotify is on.
     */
    textWakeEnabled: z.boolean().default(true).volatile(),
    silentReviewEnabled: z.boolean().default(false).volatile(),
    textWakeMinScore: z.number().default(TEXT_WAKE_DEFAULTS.minScore).volatile(),
    textWakeGapSec: z.number().default(TEXT_WAKE_DEFAULTS.gapSec).volatile(),
    textWakeMaxPer10Min: z.number().default(TEXT_WAKE_DEFAULTS.maxPer10Min).volatile(),
    textWakeKinds: z.string().default(TEXT_WAKE_DEFAULTS.kinds).volatile(),
    textWakeStaticSec: z.number().default(TEXT_WAKE_DEFAULTS.staticSec).volatile(),
    textWakeDedupeSec: z.number().default(TEXT_WAKE_DEFAULTS.dedupeSec).volatile(),
    /**
     * Tiered weights: a question, an open surprise, and a "ask + answer in one
     * breath" line are the three moments a companion is actually wanted. Before
     * 2026-12-08 all three were worth 10 points against a 45 threshold, so they
     * could never wake on their own.
     */
    textWakeQuestionScore: z.number().default(TEXT_WAKE_DEFAULTS.questionScore).volatile(),
    textWakeSurpriseScore: z.number().default(TEXT_WAKE_DEFAULTS.surpriseScore).volatile(),
    textWakeSelfAskScore: z.number().default(TEXT_WAKE_DEFAULTS.selfAskScore).volatile(),
    /** Let those three jump the normal gap; they are events, not scenery. */
    textWakeUrgentBypass: z.boolean().default(TEXT_WAKE_DEFAULTS.urgentBypass).volatile(),
    textWakeUrgentMinGapSec: z.number().default(TEXT_WAKE_DEFAULTS.urgentMinGapSec).volatile(),
    textWakeUrgentMinScore: z.number().default(TEXT_WAKE_DEFAULTS.urgentMinScore).volatile(),
    /** Compare a transcript clause by clause before calling it someone else's line. */
    echoSplitSentences: z.boolean().default(ECHO_CLAUSE_DEFAULTS.splitSentences).volatile(),
    echoMinClauseLength: z.number().default(ECHO_CLAUSE_DEFAULTS.minClauseLength).volatile(),
    echoMinClauseSimilarity: z.number().default(ECHO_CLAUSE_DEFAULTS.minClauseSimilarity).volatile(),
    /**
     * Unconfirmed flash: the scare gate rejects a visual-only flash on purpose
     * (it would mute the companion), but the player asked for the picture to be
     * looked at. This channel wakes the model with a short "something flashed"
     * prompt and its own budget, and never writes the mute window.
     */
    flashWakeEnabled: z.boolean().default(true).volatile(),
    flashWakeGapSec: z.number().default(60).volatile(),
    flashWakeMaxPer10Min: z.number().default(4).volatile(),
    /** A confirmed scare asks the model for the line, not a canned one. */
    scareWakeEnabled: z.boolean().default(true).volatile(),
    scareWakeFallbackSec: z.number().default(4).volatile(),
    /** Shadow run for the text channel only: log what it would have said. */
    textWakeShadow: z.boolean().default(false).volatile(),
    /**
     * A busy target session used to drop the wake. Merge instead: keep one
     * pending notice, append later ones, deliver after the queue drains.
     */
    wakeMergeWhileBusy: z.boolean().default(true).volatile(),
    outDir: z.string().default('').volatile(),
    /**
     * 'watch' (default): the companion reacts to picture changes.
     * 'horror-puzzle': evidence-first puzzle partner — quiet unless asked or a
     * clue lands, never computes answers in the prompt, never spoils.
     */
    gameMode: z.string().default('watch').volatile(),
    /** Puzzle-mode settings; inert while gameMode is watch. */
    puzzleGameId: z.string().default('').volatile(),
    puzzlePlaythrough: z.string().default('').volatile(),
    /** Static scan interval in seconds; 0 disables the scan channel. */
    puzzleScanSec: z.number().default(30).volatile(),
    /** Where the clue channel reads: full | band | x,y,w,h. */
    puzzleClueRegion: z.string().default('full').volatile(),
    /** Gamma/CLAHE enhancement for dark horror scenes. */
    puzzleOcrEnhance: z.boolean().default(true).volatile(),
    /** Hard cap for one puzzle-mode reply. */
    puzzleMaxChars: z.number().default(120).volatile(),
    /** Independent write budget for clues and puzzles. */
    puzzleWritesPer10Min: z.number().default(12).volatile(),
    puzzleSolverPort: z.number().default(8767).volatile(),
    puzzleEvidenceKeep: z.number().default(500).volatile(),
    /** Mute window after a jump scare, in seconds; 0 disables it. */
    puzzleScareMuteSec: z.number().default(6).volatile(),
    /** Allow one short scared line and pet action after a jump scare. */
    puzzleScareReaction: z.boolean().default(false).volatile(),
    /** Double the notice gap while the mix is tense. */
    puzzleTensionQuiet: z.boolean().default(true).volatile(),
    /** Log blocked spoilers and hint advances. */
    puzzleSpoilerLog: z.boolean().default(true).volatile(),
    /** Minimum gap between two clue notices, in seconds; 0 means every new clue. */
    puzzleNoticeGapSec: z.number().default(120).volatile(),
    /** Hint level a puzzle starts at: 0 none, 1 point at an object, 2 relate two clues, 3 method, 4 partial answer, 5 full answer. */
    puzzleHintDefault: z.number().default(2).volatile(),
    /**
     * Overlay policies. The puzzle layer may suppress watch actions, but only
     * through these knobs and only with a `puzzle-suppress` log line; it never
     * rewrites a watch branch (see lib/overlay.js).
     */
    puzzleWakePolicy: z.string().default('coexist').volatile(),
    puzzleBanterPolicy: z.string().default('defer').volatile(),
    puzzlePromptBudget: z.number().default(300).volatile(),
    puzzleOcrPriority: z.string().default('subtitle').volatile(),
    puzzleSpoilerGuard: z.boolean().default(true).volatile(),
    puzzleShareQuota: z.boolean().default(true).volatile(),
    puzzleTotalWritesPer10Min: z.number().default(20).volatile(),
  })

const LOOK_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    mode: {
      type: 'string',
      enum: ['screen', 'window'],
      description: 'Capture the whole desktop or one window, overriding the configured mode.',
    },
    windowTitle: {
      type: 'string',
      description: 'Window-title regex for window mode, overriding the configured one.',
    },
    processName: {
      type: 'string',
      description: 'Process name for window mode, such as `Game.exe` or `*Rusty*`; overrides the configured one.',
    },
    region: {
      type: 'string',
      description: "Optional 'x,y,w,h' pixel crop; overrides every other target when set.",
    },
    maxWidth: {
      type: 'integer',
      description: 'Longest edge of the saved PNG. Smaller is cheaper; 1280 keeps UI text legible.',
    },
    hd: {
      type: 'boolean',
      description: 'Return the full configured width (default 1280) instead of the 640-wide preview. Use it to read small text, signs or messages.',
    },
    frames: {
      type: 'integer',
      description: 'Instead of one frame, return a grid of the last N saved frames (2–9), oldest to newest — "what happened in the last few moments" in one picture. Each cell is listed with a cell number, a clock time, its offset in seconds from the first cell, how much changed and what kind of change; the list carries the sheet\'s total span, so a burst and a pause can be told apart.',
    },
    cell: {
      type: 'string',
      description: 'A cell from the last frames:N sheet ("01".."09"): re-send that exact moment enlarged instead of looking at the screen now. Uses the saved frame, so it still works a few seconds later.',
    },
    full: {
      type: 'boolean',
      description: 'With cell: enlarge the whole frame instead of just the dialogue band (default). The band is what makes subtitles readable.',
    },
    forClue: {
      type: 'boolean',
      description: 'Puzzle overlay: this look is for reading a clue. Keeps the full configured width, returns an evId for the frame and warns when the glyph height is too small to trust.',
    },
  },
}

const LOOK_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    path: { type: 'string' },
    window: { type: 'string' },
    width: { type: 'integer' },
    height: { type: 'integer' },
    bytes: { type: 'integer' },
    text: { type: 'string' },
    sheetFrames: { type: 'integer' },
    cell: { type: 'string' },
    cols: { type: 'integer' },
    cellWidth: { type: 'integer' },
    cellHeight: { type: 'integer' },
    sheetWidth: { type: 'integer' },
    bandPx: { type: 'integer' },
    glyphPx: { type: 'number' },
    readable: { type: 'boolean' },
    evId: { type: 'string' },
    textNote: { type: 'string' },
    manifest: { type: 'array', items: { type: 'string' } },
    manifestHeader: { type: 'string' },
    spanSec: { type: 'number' },
    offsetSec: { type: 'number' },
    sheetSpanSec: { type: 'number' },
    recent: {
      type: 'object',
      additionalProperties: true,
      properties: {
        seconds: { type: 'number' },
        ocr: { type: 'array', items: { type: 'object', additionalProperties: true } },
        speech: { type: 'array', items: { type: 'object', additionalProperties: true } },
        motionCount: { type: 'integer' },
      },
    },
  },
  required: ['path', 'window', 'width', 'height', 'bytes'],
}

const WATCH_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'bind'],
      description: 'status = report the sampler state without changing it. bind = bind the calling session as the destination for automatic watch notices (call this first when the player says 陪我看 / 开始陪看 / 陪我看这个, so notices come back to this session instead of creating a fallback 肥鱼实况 session; without a binding the current fallback behaviour creates one). Turning 盯屏 on or off is still the player\'s own switch in the sidebar — bind never starts or stops the sampler.',
    },
  },
  required: ['action'],
}

const CAPTURE_RECT_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['set', 'clear', 'read'],
      description: 'set = write a crop for the game/video area; clear = back to the whole window; read = inspect the current state without writing.',
    },
    rect: {
      type: 'string',
      description: 'For action=set: "x,y,w,h" as fractions of the capture (0–1), e.g. "0.14,0.28,0.73,0.45". Read the wake image and estimate the player rectangle; never send pixels.',
    },
    reason: {
      type: 'string',
      description: 'One short line: what on that frame told you the crop was wrong (browser chrome, player moved, subtitle bar included).',
    },
    confidence: { type: 'number', description: '0–1, how sure you are about the rectangle.' },
  },
  required: ['action'],
}

const CAPTURE_RECT_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    ok: { type: 'boolean' },
    reason: { type: 'string' },
    source: { type: 'string' },
    rect: { type: 'array', items: { type: 'number' } },
    previous: { type: 'array', items: { type: 'number' } },
    history: { type: 'integer' },
    writesLeft: { type: 'integer' },
    pixelRect: { type: 'array', items: { type: 'number' } },
    message: { type: 'string' },
  },
  required: ['ok', 'reason', 'source'],
}

/**
 * Delivery verdicts for the pet backend, keyed by endpoint.
 *
 * The five classes come from `lib/delivery-outcome.js`; the counts are per
 * verdict and the backoff fields are present only while that endpoint is
 * backing off. This is what makes "the pet said nothing" explainable from
 * `game_watch status` without reading the decision log.
 */
const PET_DELIVERY_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    endpoint: { type: 'string' },
    counts: {
      type: 'object',
      additionalProperties: true,
      properties: {
        OK: { type: 'integer' },
        SKIP: { type: 'integer' },
        'SOFT-FAIL': { type: 'integer' },
        THROTTLE: { type: 'integer' },
        FAIL: { type: 'integer' },
      },
    },
    backoffMs: { type: 'integer' },
    attempts: { type: 'integer' },
    /** 1 while a newest line is held for a known-down app. */
    held: { type: 'integer' },
  },
  required: ['endpoint', 'counts'],
}

/**
 * The standalone app's cached availability, from `lib/pet-health.js`.
 *
 * `ageMs` is how old the last observation is, `stale` says the cache no longer
 * gates anything, and `state` is the app's own vocabulary (connected / starting
 * / not-running / token-error / protocol-mismatch / error). Reads never touch
 * the network — `game_watch status` must stay free.
 */
const PET_HEALTH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    state: { type: 'string' },
    online: { type: 'boolean' },
    ageMs: { type: 'integer' },
    stale: { type: 'boolean' },
    detail: { type: 'string' },
  },
  required: ['state', 'online', 'ageMs', 'stale'],
}

const WATCH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    running: { type: 'boolean' },
    /** Present only for action=bind: whether the calling session is now the watch destination. */
    bound: { type: 'boolean' },
    boundSessionId: { type: 'string' },
    bindMessage: { type: 'string' },
    mode: { type: 'string' },
    actualWindowTitle: { type: 'string' },
    capture: { type: 'object', additionalProperties: true },
    memoryIdentity: { type: 'object', additionalProperties: true },
    samples: { type: 'integer' },
    changes: { type: 'integer' },
    cuts: { type: 'integer' },
    lastKind: { type: 'string' },
    latestPath: { type: 'string' },
    newestFrameAgeSeconds: { type: 'integer' },
    lastChangeAgeSeconds: { type: 'integer' },
    lastTickAgeSeconds: { type: 'integer' },
    build: { type: 'integer' },
    engine: { type: 'string' },
    /** A capture setting that will make the companion see its own window. */
    warning: { type: 'string' },
    fps: { type: 'number' },
    textEvents: { type: 'integer' },
    notifies: { type: 'integer' },
    skipped: { type: 'integer' },
    wakeImages: { type: 'integer' },
    probeCadence: { type: 'object', additionalProperties: true },
    lookGate: { type: 'string' },
    pendingSegment: { type: 'string' },
    watchRecordError: { type: 'string' },
    channels: { type: 'object', additionalProperties: true },
    sampling: { type: 'object', additionalProperties: true },
    captureRect: {
      type: 'object',
      additionalProperties: false,
      properties: {
        configured: { type: 'string' },
        status: { type: 'string' },
        note: { type: 'string' },
      },
      required: ['configured', 'status'],
    },
    pet: {
      type: 'object',
      additionalProperties: false,
      properties: {
        backend: { type: 'string' },
        said: { type: 'integer' },
        error: { type: 'string' },
        delivery: PET_DELIVERY_OUTPUT,
        health: PET_HEALTH_OUTPUT,
      },
      required: ['backend', 'said'],
    },
    banter: {
      type: 'object',
      additionalProperties: false,
      properties: {
        mode: { type: 'string' },
        count: { type: 'integer' },
      },
      required: ['mode', 'count'],
    },
    /** Puzzle overlay policies and suppression counters (absent when off). */
    overlay: {
      type: 'object',
      additionalProperties: true,
    },
    inbound: {
      type: 'object',
      additionalProperties: false,
      properties: {
        status: { type: 'string' },
        nextTurn: { type: 'integer' },
        nextStep: { type: 'integer' },
        plugin: { type: 'integer' },
        total: { type: 'integer' },
      },
      required: ['nextTurn', 'nextStep', 'plugin', 'total'],
    },
    recentText: { type: 'string' },
    audioTags: { type: 'string' },
    error: { type: 'string' },
  },
  required: ['running', 'mode', 'samples', 'changes', 'latestPath'],
}

const AUDIO_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    running: { type: 'boolean' },
    source: { type: 'string' },
    device: { type: 'string' },
    sound: { type: 'object', additionalProperties: true },
    /** Per-channel routing (A2): which source each channel actually got. */
    routing: { type: 'object', additionalProperties: true },
    events: { type: 'array', items: { type: 'object', additionalProperties: true } },
    error: { type: 'string' },
  },
  required: ['running', 'source', 'events'],
}

const SPEECH_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    running: { type: 'boolean' },
    loading: { type: 'boolean' },
    engine: { type: 'string' },
    /** Which gate decides what reaches the transcriber: silero | energy. */
    vad: { type: 'string' },
    vadNote: { type: 'string' },
    /** Emotion tagger state (model present or not). */
    tags: { type: 'object', additionalProperties: true },
    /** Transcripts dropped because the model invented them. */
    artifacts: { type: 'integer' },
    asrChannels: { type: 'object', additionalProperties: true },
    lastArtifact: { type: 'string' },
    sound: { type: 'object', additionalProperties: true },
    events: { type: 'array', items: { type: 'object', additionalProperties: true } },
    error: { type: 'string' },
  },
  required: ['running', 'engine', 'events'],
}

const CONFIG_PARAMETERS = {
  type: 'object',
  additionalProperties: false,
  properties: {
    action: {
      type: 'string',
      enum: ['status', 'set'],
      description: 'status reports whether the Host serves this plugin\'s settings namespace and the current values; set persists the fields given below.',
    },
    captureMode: { type: 'string', enum: ['screen', 'window'], description: 'Capture target to save.' },
    windowCaptureBackend: { type: 'string', enum: ['bitblt', 'wgc'], description: "Window-mode frame backend: 'bitblt' (the existing GDI copy, default) or 'wgc' (Windows Graphics Capture, needs the installed window capture component). Independent of captureMode." },
    windowTitle: { type: 'string', description: 'Window-title regex to save (window mode).' },
    processName: { type: 'string', description: 'Process name to save (window mode).' },
    intervalMs: { type: 'number', description: 'Sampler interval in milliseconds (500–60000).' },
    changeThreshold: { type: 'number', description: 'Share of cells that must change before a frame is saved (0.001–1).' },
    minGapMs: { type: 'number', description: 'Minimum gap between two processed motion events (a saved frame and its wake), in milliseconds (0–600000, default 3000). A large value throttles the saved-frame rate: the observed 3.3 s cadence at the default comes from this cap, not from the capture itself. Lower it for denser frames, 0 disables the cap. Read live, so it also applies while 盯屏 is already running.' },
    sheetColumnsPolicy: { type: 'string', enum: ['count', 'legibility'], description: 'How a contact sheet picks its column count. legibility (default) prefers two columns and uses another layout only when needed for the 16 px target; count uses two columns up to four frames and three above.' },
    wakeSheet: { type: 'boolean', description: 'Attach a two-column temporal sheet and its largest-change source frame to a visual wake. Off by default; falls back to one image if a sheet cannot be delivered.' },
    screenProbeAgent: { type: 'boolean', description: 'Use the persistent capture agent in screen mode instead of one-shot PowerShell probes. Window capture continues to use its selected agent.' },
    requireLook: { type: 'boolean', description: 'Withhold the next automatic delivery until the previous visual delivery was acknowledged. Off preserves legacy reminders.' },
    changeDrift: { type: 'boolean', description: 'Also detect slow fades and gradual pans by comparing with a sample a few seconds old (long-baseline diff). Window capture only; a fast cut still uses the normal path.' },
    changeDriftSec: { type: 'number', description: 'How many seconds back the long baseline looks (3–5, default 4).' },
    changeLocalCut: { type: 'boolean', description: 'Also treat a hot 3x2 block as real motion (a small dialogue box, an item appearing). A subtitle rewrite never counts.' },
    changeAreaCut: { type: 'boolean', description: 'Also treat a scattered but wide change (about 4% of cells) as real motion.' },
    requireSegmentAnalysis: { type: 'boolean', description: 'Require a persisted game_watch_note conclusion before the next automatic delivery.' },
    onlineSampling: { type: 'boolean', description: 'Use online change integration and static coverage frames on the next watch.' },
    sampleChangeUnits: { type: 'number', description: 'Cumulative changed area for a visual sample (0.01–30).' },
    sampleMaxGapMs: { type: 'number', description: 'Coverage target in ms (500–60000), also bounded by minGapMs and the actual probe period.' },
    sampleFrameLimit: { type: 'integer', description: 'Stop automatic frame recording after this many frames (0 = no session cap).' },
    keepFrames: { type: 'number', description: 'How many PNG frames stay on disk (1–4500; 4500 frames ≈ 5 h at the measured 4 s cadence).' },
    frameHistory: { type: 'number', description: 'How many frame records stay in memory; the pool game_look frames:N draws from (2–4500).' },
    eventCapacity: { type: 'number', description: 'Event queue capacity (50–9000; 9000 ≈ 5 h). Read when the queue is created: on plugin load and on each 盯屏 switch-on.' },
    keepTextEvents: { type: 'number', description: 'How many OCR text events are kept (20–3000; 3000 ≈ 5 h of dialogue).' },
    retentionPreset: { type: 'string', enum: ['15m', '30m', '60m', 'custom'], description: 'Retention tier: 15m/30m/60m derive keepFrames, frameHistory, eventCapacity and keepTextEvents from the measured cadence; custom (default) uses the four numbers as typed.' },
    keepOcrBands: { type: 'number', description: 'Dialogue-band images buffered for the next batched OCR call (2–12).' },
    ocrBatchSize: { type: 'number', description: 'How many moments one OCR call reads at once (1–6). Larger covers more, but each call takes longer.' },
    muteAfter: { type: 'number', description: 'Repeat count after which a low-information line is silenced (2–20).' },
    autoNotify: { type: 'boolean', description: 'Wake the model when the scene changes (proactive reminders).' },
    textWakeEnabled: { type: 'boolean', description: 'Also wake on lines that matter when the picture stands still (subtitle OCR, clue scan, speech). Off keeps the picture-only behaviour; inert unless autoNotify is on.' },
    silentReviewEnabled: { type: 'boolean', description: 'Run short background model calls to organize recent clues and review delivered companion replies without speaking. Off by default; independent of autoNotify.' },
    textWakeMinScore: { type: 'number', description: 'Information score a line needs before it may wake the model (20–100, default 45).' },
    textWakeGapSec: { type: 'number', description: 'Minimum gap between two text wakes, in seconds (15–600, default 30).' },
    textWakeMaxPer10Min: { type: 'number', description: 'Text wakes per ten-minute window; 0 means unlimited (default 6). Kept apart from notifyMaxPer10Min so picture wakes cannot starve this channel.' },
    textWakeKinds: { type: 'string', description: 'Comma-separated text sources that may wake: ocr (dialogue band), clue (clue scan), asr (speech).' },
    textWakeStaticSec: { type: 'number', description: 'After a picture wake, stay quiet this many seconds so the two channels never double up (0–120, default 20).' },
    textWakeDedupeSec: { type: 'number', description: 'How long a line (or a near-identical reading) is remembered so it cannot wake twice (30–600, default 180).' },
    textWakeShadow: { type: 'boolean', description: 'Log what the text channel would have said without sending it.' },
    wakeMergeWhileBusy: { type: 'boolean', description: 'When the target session is backed up, merge wakes into one pending message and deliver it later instead of dropping them.' },
    wakePromptPreset: { type: 'string', enum: ['buddy', 'narrator', 'custom'], description: 'Wake instruction preset: buddy = reactive companion, narrator = detail/mechanic explainer, custom = your own wakePrompt.' },
    useCustomWakePrompt: { type: 'boolean', description: 'Legacy custom flag. Prefer wakePromptPreset=custom for new configurations.' },
    wakePrompt: { type: 'string', description: 'Custom wake instruction, up to 1200 characters. Empty falls back to the buddy preset.' },
    petBackend: { type: 'string', enum: ['off', 'dsh-pet', 'webhook', 'standalone', 'fish-withu'], description: 'Where the companion shows its one-liners: the dsh-pet desktop pet, a generic webhook (for a hand-written Live2D window), the standalone-pet desktop app, the dsh-fish-withu ("鱼你一起") desktop pet (in-process, no token), or off.' },
    petEndpoint: { type: 'string', description: 'Base URL for the pet backend. Empty means the local dsh-pet at http://127.0.0.1:<host port>; ignored by standalone.' },
    petName: { type: 'string', description: 'dsh-pet: which pet to address (default main). Ignored by standalone.' },
    standalonePort: { type: 'number', description: 'Port the standalone desktop pet listens on (127.0.0.1 only, 1024–65535, default ' + STANDALONE_DEFAULT_PORT + ').' },
    standaloneToken: { type: 'string', description: 'Pairing token of the standalone desktop pet (48 hex chars). Empty reads it from %LOCALAPPDATA%\\dsh-standalone-pet\\config.json; fill it when the app uses a different profile or the file is unreadable.' },
    petDurationMs: { type: 'number', description: 'How long the pet keeps the line on screen, in milliseconds (1000–60000).' },
    petInterruptOnAsk: { type: 'boolean', description: 'Cancel the standalone pet generation when the player asks (default true). Off restores "let the current line finish".' },
    petInterruptOnVoice: { type: 'boolean', description: 'Also cancel when the player\'s own microphone picks up speech (default false; the mic channel is off by default and without AEC the pet can hear its own TTS).' },
    petMaxChars: { type: 'number', description: 'Longest line shown in the pet bubble, in visible characters (16–28). Longer replies are cut at a sentence boundary; the hard cap is 28 for watch lines and 32 for puzzle lines.' },
    petOnlyMarked: { type: 'boolean', description: 'Only show a wake reply on the pet when the model marked it worth telling (starts with 🐟). Off shows every reply.' },
    toneEnabled: { type: 'boolean', description: 'Add one small humanising particle (啊/啦/嘛/的) to watch bubbles. Deterministic, only adds characters, never speaks; off by default.' },
    toneStrength: { type: 'string', enum: ['light', 'normal'], description: 'How often the tone layer adds a particle (light = about one in six lines).' },
    toneGuardSpans: { type: 'boolean', description: 'Tone layer guard: leave any line containing Chinese quotes 「」『』, a colon or a digit untouched (that shape is usually a clue or a "name: line" label). On by default; turn off for story games whose dialogue is full of quotes. Code blocks and links stay protected either way.' },
    toneGuardSerious: { type: 'boolean', description: 'Tone layer guard: leave any line containing death/farewell words (死/杀/血/哭/告别/对不起 …) untouched, so a eulogy never gets a cheerful particle. On by default.' },
    petSpeak: { type: 'boolean', description: 'Let the pet read the line aloud with its own TTS (dsh-pet supports `speak`).' },
    petAnimations: { type: 'boolean', description: 'Let the pet act: a trailing （吓）（困）（吃）（乐）（尬）（疑） on a line plays the matching dsh-pet animation, and an occasional 「无」 reply earns a thinking beat.' },
    fishWithUScript: { type: 'boolean', description: 'Fish with U only: translate those six tags into her emotion parameter and 〔body cue〕 (puzzle hints get 〔眼镜 竖食指〕). On by default; off sends plain text.' },
    fishWithUTone: { type: 'boolean', description: 'Fish with U only: prepend an interjection like (轻笑)/(喘气) for the voice. Only MiniMax speech-2.8 models honour it, and it is audible, so it defaults off.' },
    fishWithURequireTag: { type: 'boolean', description: 'Fish with U only, off by default: automatically speak model watch replies only if they start with 🐟. The trailing action tag is optional and only picks the gesture; a reply without 🐟 stays in chat. Puzzle hints, direct chat mirroring and fixed scare lines are unchanged.' },
    petWithFrame: { type: 'boolean', description: 'Attach the newest frame to the pet line. Off by default: the player is already looking at that frame.' },
    petChatReplyEnabled: { type: 'boolean', description: 'In Highlights only, also send replies to the player’s questions in the watch session to the pet. Default on. All replies always includes chat and preserves this preference.' },
    banterMode: { type: 'string', enum: ['off', 'lines', 'facts'], description: 'Off, dialogue lines, or confirmed HUD facts (replaces generic background reactions; use hudRect).' },
    visionVlm: { type: 'boolean', description: 'Add one local-Ollama caption to a wake whose frame OCR could not read. Off by default; never delays the wake (bounded grace, cached per frame).' },
    visionVlmModel: { type: 'string', description: "Installed Ollama vision model, e.g. qwen3.5:0.8b or qwen3-vl:2b-instruct. Hosted/cloud tags are refused." },
    visionVlmPort: { type: 'number', description: 'Loopback Ollama port (default 11434). The old skeleton port 8768 is treated as 11434.' },
    visionVlmMaxPer10Min: { type: 'number', description: 'Caption budget per ten minutes (0–60, default 6).' },
    visionVlmTimeoutMs: { type: 'number', description: 'How long one small-VLM caption may take, in milliseconds (1000–60000, default 12000). The module default of 4000 was tuned for a sidecar that no longer exists; on a 2B model it made every call time out (129/129 on 2026-12-08). Read live, so a change applies to the next caption without a reload.' },
    visionSalient: { type: 'boolean', description: 'Small VLM may wake the model itself, but only when the picture shows the subject being destroyed (beheading, bursting, tearing). The wake carries that very frame plus the caption; everything else stays a supplement.' },
    visionSalientMaxPer10Min: { type: 'number', description: 'How many VLM-initiated wakes are allowed per ten minutes (1–60, default 12).' },
    visionSalientGapSec: { type: 'number', description: 'Minimum gap between two VLM-initiated wakes, in seconds (2–120, default 8).' },
    visionSalientHoldSec: { type: 'number', description: 'After a VLM-initiated wake, suppress the ordinary picture wake for this long, in seconds (0–60, default 6).' },
    visionAmbient: { type: 'boolean', description: 'Let the small VLM look at the newest sampled frame on an interval even when OCR read text; the result only rides along as a supplement, it never wakes the model by itself.' },
    visionAmbientSec: { type: 'number', description: 'Ambient analysis interval in seconds (10–300, default 30).' },
    visionAmbientAfterWakeSec: { type: 'number', description: 'Stay quiet this many seconds after an image wake, so the VLM does not re-read the same frame (0–120, default 6).' },
    visionAmbientMaxPer10Min: { type: 'number', description: 'Ambient analysis budget per ten minutes (1–120, default 20). Separate from the wake caption budget.' },
    goreFastChannel: { type: 'boolean', description: 'Low-threshold gore/flash channel: save a frame when one block suddenly turns dark red or a hard white flash lands, even below the normal change threshold. It only keeps the evidence and never wakes the model.' },
    videoBoxSource: { type: 'string', enum: ['', 'off', 'heuristic', 'model'], description: "Who decides the captureRect crop: off, heuristic (find the largest player-like rectangle in a coarse colour grid) or model (the model writes fractions after seeing a wake frame). Empty falls back to the legacy autoVideoBox switch." },
    captureRectModelMaxPer10Min: { type: 'number', description: 'How many model-written crops are allowed per ten minutes (1–10, default 3).' },
    captureRectModelMinIoU: { type: 'number', description: 'A new crop must differ this much from the current one (IoU below it) before it is written; above it the write is treated as jitter (0.5–0.99, default 0.85).' },
    captureRectModelMinArea: { type: 'number', description: 'Smallest accepted crop area, as a share of the window (0.05–0.5, default 0.15).' },
    captureRectModelMaxArea: { type: 'number', description: 'Largest accepted crop area, as a share of the window (0.5–1, default 0.95).' },
    captureRectModelAspectMin: { type: 'number', description: 'Minimum accepted width/height ratio for a model-written crop (default 0.5).' },
    captureRectModelAspectMax: { type: 'number', description: 'Maximum accepted width/height ratio for a model-written crop (default 2.6).' },
    captureRectModelHoldSec: { type: 'number', description: 'After a model-written crop the heuristic tracker stays paused this long, so the two writers cannot pull against each other (0–600, default 300).' },
    captureRectModelAllowClear: { type: 'boolean', description: 'Let the model clear the crop back to the whole window when it judges there is nothing to crop (default true).' },
    captureRectModelHistory: { type: 'number', description: 'How many previous crops are kept for rollback (1–10, default 3).' },
    captureRectModelVerifySec: { type: 'number', description: 'Wait this long, then check the model-written crop against the next sampled grid; a mismatch rolls it back (0–60, default 15).' },
    hudRect: { type: 'string', description: 'x,y,w,h of the facts HUD, relative to the window client area.' },
    banterShadow: { type: 'boolean', description: 'Log facts and would-send decisions without sending.' },
    dedicatedWatchDialogue: { type: 'boolean', description: 'Route automatic watch notices to a reusable dedicated conversation.' },
    shadowMode: { type: 'boolean', description: 'Shadow run: compose wakes and banter, log what would have been said, but never send it. Use for a first pass after tuning.' },
    shadowMode: { type: 'boolean', description: 'Shadow run: compose wakes and banter, log what would have been said, but never send it. Use for a first pass after tuning.' },
    trustAudioSource: { type: 'boolean', description: 'Use configured audio as story material only if you have verified it belongs to the capture target.' },
    banterEverySec: { type: 'number', description: 'Minimum gap between two banter beats, in seconds (30–600).' },
    banterPace: { type: 'string', enum: ['adaptive', 'fixed'], description: 'adaptive spaces beats by scene, recent player activity and the last line length; fixed keeps banterEverySec exactly.' },
    petSplitSegments: { type: 'number', description: 'Split a reply into at most N complete bubbles only when it does not fit one bubble; a line under the limit stays whole, and commas or quotes are never split points. 0 keeps the historical cut.' },
    petDelegateToPet: { type: 'boolean', description: 'Fish with U only, off by default: hand the whole reply over and let the pet split and queue it. The companion then trims nothing and keeps no bubble queue of its own — her bubbleMaxChars and her queue decide. Prompt/role-leak rejection still applies.' },
    banterWindowSec: { type: 'number', description: 'How much recent dialogue a beat is built from, in seconds (10–120).' },
    banterTrigger: { type: 'string', enum: ['lines', 'events'], description: 'Beat rhythm. lines = chatty: two lines of real dialogue is enough. events = quiet: the moment must clear banterMinScore (dialogue volume + picture change + a spike in the audio).' },
    banterMinScore: { type: 'number', description: 'Only for banterTrigger=events: the 0–100 salience threshold a beat must clear (20–100). Default 50.' },
    useCustomBanterPrompt: { type: 'boolean', description: 'Replace the default banter instruction with banterPrompt. The 🐟 marker rule is appended either way.' },
    banterPrompt: { type: 'string', description: 'Custom banter instruction, up to 300 characters. Empty falls back to the default. Write only the instruction: the stamped dialogue and the "do not repeat" note are supplied by the plugin.' },
    memoryEnabled: { type: 'boolean', description: 'Keep story memory for this game: who is who, what happened, what is still unresolved. The digest rides in front of every wake.' },
    memorySpace: { type: 'string', description: 'Folder name for this game\'s memory, up to 40 characters. Empty derives one from processName/windowTitle, or from the real window title when memoryByVideoTitle is on.' },
    memoryByVideoTitle: { type: 'boolean', description: 'Use the real capture-window title as the memory partition. Window mode only; intended for videos whose titles change less often than game titles. Default false.' },
    memoryFactsPerCharacter: { type: 'number', description: 'How many remembered facts ride next to each character in the digest (0–2). 0 keeps the four-line digest.' },
    memoryWritesPer10Min: { type: 'number', description: 'How many NEW memory entries may be created per 10 minutes (1–20). Updates and thread closures are always allowed.' },
    memoryConsolidate: { type: 'boolean', description: 'Memory consolidation (experimental, off by default): at an ending card, after about six new story beats, when the game is left, or after half an hour without a recap, make ONE background model call that folds the new material into a 120–400 character recap and updates the global game card. Never speaks, never competes with the player\'s turn, and does nothing when the switch is off.' },
    globalMemoryEnabled: { type: 'boolean', description: 'Global memory (off by default): cross-game, cross-session facts. When on, each game\'s summary and facts are also written to memory/_global/global-memory.json so a question about an older game can be answered from a newer one.' },
    globalMemoryAutoWrite: { type: 'boolean', description: 'When global memory is on, mirror every successful game_memory write into the global store automatically. Turn off to only keep what the model writes with global_memory.' },
    globalMemoryInject: { type: 'boolean', description: 'Inject a short global digest (latest summary per game + a few recent facts) in front of every wake. Budget is governed by globalMemoryMaxChars.' },
    globalMemoryMaxChars: { type: 'number', description: 'Character budget for the injected global digest (120–1200, default 360).' },
    globalMemoryMaxFacts: { type: 'number', description: 'How many facts the global store keeps before pruning the oldest non-summary entries (20–5000, default 800).' },
    globalMemoryRecallLimit: { type: 'number', description: 'Default number of facts returned by global_memory search (1–20, default 6).' },
    globalMemoryRetentionDays: { type: 'number', description: 'Drop non-summary global facts older than this many days (0 = keep forever).' },
    globalMemoryCompactEnabled: { type: 'boolean', description: 'Compress the global store as it grows: one summary per game, a per-game fact budget, and the overflow moved to the monthly archive instead of being silently dropped. Default on.' },
    globalMemoryMaxFactsPerScope: { type: 'number', description: 'How many facts one game may keep in the hot global store before the oldest events go to the archive (20–1000, default 120).' },
    globalMemoryArchive: { type: 'boolean', description: 'Keep compressed-away facts in memory/_global/archive/archive-YYYY-MM.jsonl so nothing is destroyed. Default on.' },
    globalMemoryArchiveKeepDays: { type: 'number', description: 'Delete archive files older than this many days (0 = keep forever, default 180).' },
    globalMemoryMirrorMode: { type: 'string', enum: ['card', 'raw', 'off'], description: 'What each game_memory write copies into the global store: card = only recaps, one card per game (default), raw = every fact (0.18 behaviour), off = nothing. With card, game_memory action=consolidate and the backfill tools still write the card.' },
    globalMemoryDigestCards: { type: 'number', description: 'How many game cards the injected global digest may show (0–4, default 2). Cards are one line per game; facts only fill in for games without a card.' },
    semanticEnabled: { type: 'boolean', description: 'Semantic memory (experiment): cosine de-duplication and recall. Off by default; when off nothing starts and behaviour matches the old version.' },
    semanticShadow: { type: 'boolean', description: 'Shadow mode: score and log what would have been dropped or recalled, never change the output.' },
    semanticDedup: { type: 'boolean', description: 'Drop an automatic pet line whose cosine to a recent line is at or above the threshold. Chat replies and 🧩 puzzle lines are never dropped.' },
    semanticDedupThreshold: { type: 'number', description: 'Cosine threshold for semantic de-duplication (0.60–0.99). Higher is stricter; 0.92 is roughly "the same sentence".' },
    semanticDedupWindowSec: { type: 'number', description: 'Only compare with lines said in this window (0–3600 seconds).' },
    semanticRecall: { type: 'boolean', description: 'Inject up to a few related memories into the wake as a recall block.' },
    semanticRecallThreshold: { type: 'number', description: 'Minimum cosine for a recall hit (0.30–0.95).' },
    semanticRecallTopN: { type: 'number', description: 'Maximum recall lines injected per wake (1–5).' },
    semanticRecallBudget: { type: 'number', description: 'Character budget for the recall block (0–400).' },
    semanticModelPath: { type: 'string', description: 'Model directory; empty auto-detects embed/models/bge-small-zh-v1.5-int8.' },
    semanticTimeoutMs: { type: 'number', description: 'Per-call timeout for the embed sidecar (50–2000 ms); a timeout opens the circuit breaker.' },
    semanticServicePort: { type: 'number', description: 'Embed sidecar port (1024–65535, default 8769).' },
    notifyMinGapMs: { type: 'number', description: 'Minimum gap between two proactive reminders, in milliseconds (0–3600000). 0 means no minimum: every qualifying change may wake the model.' },
    notifyUnlimited: { type: 'boolean', description: 'Drop the per-window reminder cap entirely: real-time mode, one wake per change.' },
    notifyMaxPer10Min: { type: 'number', description: 'Reminder cap per ten-minute window while notifyUnlimited is off; 0 also means unlimited.' },
    asrHotwords: { type: 'string', description: 'Comma-separated names the transcriber should get right (also used as cast hints for auto-memory).' },
    asrHotwordsByVideo: { type: 'boolean', description: 'Store and load hotwords in the current game/video memory space instead of using only the global list.' },
    dynamicHotwords: { type: 'boolean', description: 'Let the model add confirmed names to this game\'s hotword list (and record 听错→正确 spellings) while watching. Off: the list is read-only from the tool.' },
    asrMinConfidence: { type: 'number', description: 'ASR confidence floor (0–1). Lower-confidence transcripts remain context-only and do not become facts or clues.' },
    asrTags: { type: 'boolean', description: 'Tag each utterance with emotion and acoustic event (SenseVoice weights required; missing weights only mean no emotion, never no text).' },
    asrArtifactFilter: { type: 'boolean', description: 'Drop transcripts the model invented out of music or noise (watermarks, loops, impossible speech rate).' },
    asrVad: { type: 'string', enum: ['auto', 'silero', 'energy'], description: 'Speech gate: auto uses Silero when its ONNX model is installed, energy is the old loudness threshold.' },
    asrSounds: { type: 'boolean', description: 'Name discrete sound events (knock, footsteps, alarm …) with the AudioSet tagger.' },
    asrTagModel: { type: 'string', description: 'Directory of the SenseVoice ONNX model. Empty uses asr/models/sherpa-onnx-sense-voice-…' },
    asrSoundModel: { type: 'string', description: 'Directory of the audio-tagging ONNX model. Empty uses asr/models/sherpa-onnx-ced-mini-audio-tagging-…' },
    ocrBandTop: { type: 'number', description: 'OCR band top edge as a fraction of the capture (0–1). Default 0.55.' },
    ocrBandBottom: { type: 'number', description: 'OCR band bottom edge as a fraction of the capture (0–1). Default 0.9.' },
    ocrBandRect: { type: 'string', description: "'x,y,w,h' OCR band relative to the capture; wins over the fractions when set." },
    ocrFrameMode: { type: 'string', enum: ['band', 'full', 'change'], description: "Which part of the picture OCR reads: band = the subtitle band (default, cheapest and unchanged); full = the whole cropped game picture every triggered pass (sees prompts in the middle of the screen, highest OCR cost); change = only the changed regions since the last read, with a full-frame sweep every ocrFrameSweepSec seconds (everyday mode). full works with the local RapidOCR engine, with the local xiaomi-ocr Ollama model (nothing leaves the machine, but slow and generative: recorded as context, never evidence), or with deepseek-flash when ocrFrameCloudConsent is on. change needs the local RapidOCR engine (region crops + line boxes). A browser window needs a verified player crop (or a manual captureRect) before a frame read; until then it falls back to the band." },
    ocrFrameSweepSec: { type: 'number', description: 'Full-frame sweep interval for ocrFrameMode=change, in seconds (0–300; 0 disables the timed sweep). Default 20. A sweep also happens on the first pass, after a scene cut and when the player crop moves.' },
    ocrFrameDedupe: { type: 'boolean', description: 'Frame modes: report a line once while it stays on screen, keyed by text + position; the same text reappearing after it disappeared is recorded again. Default on.' },
    ocrFrameCloudConsent: { type: 'boolean', description: 'Whole-picture cloud consent (default false). Only with ocrFrameMode=full AND ocrEngine=deepseek-flash: the captureRect-cropped game picture (never the desktop or an uncropped browser window) is sent to the official DeepSeek vision API. The subtitle band path keeps its own "subtitle crop only" guarantee. Off keeps the band fallback.' },
    ocrFrameCloudMaxPer10Min: { type: 'number', description: 'Whole-picture cloud reads allowed per ten minutes (0–60; 0 = unlimited; default 6). Each read costs image tokens.' },
    captureRect: { type: 'string', description: "'x,y,w,h' crop applied to every saved frame (the video area). Pixels (0,0,900,500) are anchored to one window size and rescaled after a resize; fractions (0.078,0.329,0.442,0.421) are recomputed per frame and never go stale. Empty keeps the whole window." },
    autoVideoBox: { type: 'boolean', description: 'Find the largest player-like rectangle in the window and move captureRect after it is seen in two consecutive checks. Useful when page layout or scroll changes.' },
    videoBoxIntervalSec: { type: 'number', description: 'Seconds between low-resolution player-box checks while watching (5–120). Default 10.' },
    maskWindows: { type: 'string', description: "Comma-separated process/title names painted black in every frame. Empty by default: the desktop-pet panel is mostly transparent, so crop with captureRect instead." },
    lockWindow: { type: 'boolean', description: 'Sample one window handle until it disappears instead of re-matching the window every frame.' },
    wakeSpeechSec: { type: 'number', description: 'How many seconds of recent speech ride in front of a wake (5–120).' },
    wakeSpeechLines: { type: 'number', description: 'How many recent speech lines ride in front of a wake (1–10).' },
    wakeMaxChars: { type: 'number', description: 'Hard cap for one wake line, in characters (20–120). Default 120; built-in prompts still ask for concise replies.' },
    memoryAutoCharacter: { type: 'boolean', description: 'Record a character automatically when a declared ASR hotword is seen twice. Speaker markup differs per game, so only the hotword list is trusted.' },
    gameMode: { type: 'string', enum: ['watch', 'horror-puzzle'], description: 'watch = the companion (the default). horror-puzzle = adds the puzzle overlay on top of the watch companion (clue channel, evidence ids, clue/puzzle tables, hint discipline); watch settings are not overridden, and the overlay only suppresses a wake/banter through its own policy fields.' },
    puzzleGameId: { type: 'string', description: 'Puzzle state key, up to 40 characters: clue and puzzle files live under memory/<space>/puzzle/<gameId>/<playthrough>/. Empty uses default.' },
    puzzlePlaythrough: { type: 'string', description: 'Playthrough or save slot, up to 24 characters, so a second run does not inherit the first one\'s clues.' },
    puzzleScanSec: { type: 'number', description: 'Static clue scan interval in seconds (0–300). 0 disables the scan channel.' },
    puzzleClueRegion: { type: 'string', description: 'Where the clue channel reads: full, band, or x,y,w,h.' },
    puzzleOcrEnhance: { type: 'boolean', description: 'Gamma/CLAHE enhancement for dark horror scenes in the clue channel.' },
    puzzleMaxChars: { type: 'number', description: 'Hard cap for one puzzle-mode reply (40–300).' },
    puzzleWritesPer10Min: { type: 'number', description: 'Independent write budget for clue/puzzle state per 10 minutes (1–60).' },
    puzzleSolverPort: { type: 'number', description: 'Optional Z3 solver sidecar port (1024–65535).' },
    puzzleEvidenceKeep: { type: 'number', description: 'In-memory evidence ring capacity (50–5000).' },
    puzzleScareMuteSec: { type: 'number', description: 'Mute window after a jump scare, in seconds (0–60). 0 disables it.' },
    puzzleScareReaction: { type: 'boolean', description: 'Allow one short scared line and the （吓） pet action after a jump scare. Default false.' },
    puzzleTensionQuiet: { type: 'boolean', description: 'Double the clue-notice gap while the mix is tense.' },
    puzzleSpoilerLog: { type: 'boolean', description: 'Log blocked spoilers and hint advances.' },
    puzzleNoticeGapSec: { type: 'number', description: 'Minimum gap between two clue notices, in seconds (0–3600). 0 means every new clue may notify.' },
    puzzleHintDefault: { type: 'number', description: 'Hint level a puzzle starts at: 0 none, 1 point at an object, 2 relate two clues, 3 method, 4 masked partial, 5 full answer (0–5).' },
    puzzleWakePolicy: { type: 'string', enum: ['coexist', 'quiet', 'passive'], description: 'How the puzzle overlay treats watch wakes: coexist keeps them, quiet raises the bar, passive suppresses them (each suppression is logged).' },
    puzzleBanterPolicy: { type: 'string', enum: ['keep', 'defer', 'off'], description: 'How banter treats puzzle events: keep ignores them, defer yields while a puzzle event is fresh, off silences banter.' },
    puzzlePromptBudget: { type: 'number', description: 'Character budget for the puzzle appendix appended to the wake prompt (0–800). The base watch contract is never trimmed.' },
    puzzleOcrPriority: { type: 'string', enum: ['subtitle', 'clue'], description: 'Who owns the OCR lock: subtitle (default, a scan skips) or clue (the subtitle pass yields one round, logged).' },
    puzzleSpoilerGuard: { type: 'boolean', description: 'Filter answer leaks from outgoing lines once the spoiler vault exists (watch lines included).' },
    puzzleShareQuota: { type: 'boolean', description: 'Share notifyMinGapMs and the per-10-minute notice cap between watch wakes and puzzle notices.' },
    puzzleTotalWritesPer10Min: { type: 'number', description: 'Hard cap shared by clue and puzzle writes per 10 minutes (1–200).' },
    actionMode: { type: 'string', enum: ['off', 'shadow', 'assist'], description: 'Action-candidate branch: off (default; starts nothing, requests no frames), shadow (log candidates, evidence refs and what it would have decided; no player output, no quota), or assist (attach a candidate to an existing delivery only). Its candidates are model output, never a fact.' },
    actionModel: { type: 'string', enum: ['baseline', 'movinet_a0', 'movinet_a2'], description: 'Which action model the worker loads. baseline is local frame differencing (no weights, must be beaten before a model ships); movinet_a0/a2 are streaming MoViNet variants and fall back to baseline when weights are missing.' },
    actionFps: { type: 'number', description: 'Low-resolution frame rate the action branch requests from the capture agent (1–10, default 5). Independent of the change-detection sampler.' },
    actionWindowMs: { type: 'number', description: 'Action window length in milliseconds (2000–6000, default 3000). The window is scored as it fills; a half-filled window never nominates.' },
    actionStrideMs: { type: 'number', description: 'Step between action windows in milliseconds (500–2000, default 1000). Overlapping windows are recomputed each stride and that cost counts against the budget.' },
    actionQueueBlocks: { type: 'number', description: 'How many pending frame blocks the action branch may hold (1–6, default 2). Overflow drops the oldest block and records a time gap instead of copying frames.' },
    actionRetainDebugFrames: { type: 'boolean', description: 'Keep the low-resolution frames a candidate cites as evidence (default false). Debug samples need a separate authorization, a retention period and a delete path.' },
    actionWorkerTimeoutMs: { type: 'number', description: 'How long one frame block may take before the block is dropped and the branch backs off (1000–30000, default 5000).' },
    actionCaption: { type: 'string', enum: ['off', 'shadow', 'on'], description: 'Action-caption branch: off (default; copies no frames, calls no model), shadow (descriptions go to the event timeline and status logs only, never into wakes), or on (the newest two captions are injected into wake input). Descriptions are model output, never facts; this branch never wakes anyone by itself.' },
    actionCaptionModel: { type: 'string', description: 'Local Ollama vision model for captions (default qwen3-vl:2b-instruct). Hosted/cloud aliases are refused.' },
    actionCaptionMaxPer10Min: { type: 'number', description: 'Local caption calls allowed per 10 minutes (0–60, default 6). Excess episodes are skipped as skipped:quota.' },
    actionCaptionTimeoutMs: { type: 'number', description: 'Local caption timeout in ms (1000–60000, default 12000). Timed-out captions are abandoned, never retried.' },
    actionCaptionStripFrames: { type: 'number', description: 'Cells in the composed frame strip (4–8, default 8; 6 renders as 2 rows x 3 cols).' },
    actionCaptionBackend: { type: 'string', enum: ['local', 'cloud'], description: 'Caption backend: local Ollama (default, images never leave this machine) or cloud OpenAI-compatible API. Switching backend never changes nomination or injection.' },
    actionCaptionCloudUrl: { type: 'string', description: 'Cloud vision API base URL, https only (e.g. https://api.example.com/v1). Empty keeps cloud unavailable.' },
    actionCaptionCloudModel: { type: 'string', description: 'Cloud vision model id. Empty keeps cloud unavailable.' },
    actionCaptionCloudKeyEnv: { type: 'string', description: 'Name of the environment variable holding the cloud API key (e.g. QWEN_API_KEY). The key itself is never stored in the profile.' },
    actionCaptionCloudTimeoutMs: { type: 'number', description: 'Cloud caption timeout in ms (1000–60000, default 15000). Failures are dropped, never retried or re-sent locally.' },
    actionCaptionCloudMaxPer10Min: { type: 'number', description: 'Cloud caption calls allowed per 10 minutes (0–60, default 6); a separate budget from the local one.' },
    actionCaptionCloudConsent: { type: 'boolean', description: 'Explicit consent to send strip images to the cloud endpoint. The image leaves this machine. Default false = never send.' },
    actionCaptionCloudAllowUncropped: { type: 'boolean', description: 'Allow cloud strips in screen-capture mode without a captureRect crop. Default false refuses those sends (refused:no-crop).' },
    actionCaptionLogText: { type: 'boolean', description: 'Write full caption text into the decision log (captionText on action-shadow rows). Local debugging only; default false keeps description text out of every log file.' },
    musicMode: { type: 'string', enum: ['off', 'shadow', 'assist'], description: 'Music-description branch: off (default), shadow (log labels, scores, latency and decisions; never speaks) or assist (append one description to an existing delivery only). Never an independent wake.' },
    musicModel: { type: 'string', enum: ['mert_v1_95m', 'baseline_mfcc'], description: 'mert_v1_95m uses the frozen MERT-v1-95M encoder plus a lightweight head; baseline_mfcc is the cheap-feature control that must be beaten before music features justify their cost.' },
    musicWindowMs: { type: 'number', description: 'Audio window length for the music branch (3000–8000 ms, default 5000).' },
    musicStrideMs: { type: 'number', description: 'Step between music windows (1000–5000 ms, default 2500).' },
    musicServicePort: { type: 'number', description: 'Loopback port of the music sidecar (1024–65535, default 8770).' },
    musicMinScore: { type: 'number', description: 'Score a music label needs before it may be reported as a specific type (0–1, default 0.55). Below it the branch says it cannot tell instead of guessing.' },
    musicLabels: { type: 'string', description: 'Comma-separated label ids the music head was calibrated for (at most six). Empty keeps probe mode: only music presence and feature summaries, with labelsCalibrated=false.' },
  },
  required: ['action'],
}

const CONFIG_OUTPUT = {
  type: 'object',
  additionalProperties: false,
  properties: {
    namespace: { type: 'boolean' },
    schemaLoaded: { type: 'boolean' },
    schemaSource: { type: 'string' },
    applied: { type: 'boolean' },
    values: { type: 'object', additionalProperties: true },
    namespaces: { type: 'array', items: { type: 'string' } },
    message: { type: 'string' },
  },
  required: ['namespace', 'schemaLoaded', 'schemaSource', 'namespaces'],
}

/** Background sampler state; a plugin instance owns at most one watcher. */
/** Clear the text-wake and busy-merge queues between watch sessions. */
function resetTextWakeState() {
  const textState = watcher.textWake
  if (textState.timer !== null) clearTimeout(textState.timer)
  textState.timer = null
  textState.pending = []
  textState.recent = []
  textState.lastSentAt = 0
  textState.windowStart = 0
  textState.count = 0
  textState.lastSkip = ''
  const busy = watcher.busyWake
  if (busy.timer !== null) clearTimeout(busy.timer)
  busy.timer = null
  busy.text = ''
  busy.since = 0
  busy.count = 0
  busy.inFlight = false
  busy.options = {}
  watcher.lastDriftAt = 0
}

const watcher = {  running: false,
  busy: false,
  samples: 0,
  changes: 0,
  lastChangeAt: 0,
  lastFrameAt: 0,
  lastCells: null,
  /** The grid two samples back, so a one-frame flash can be recognised. */
  cells2: null,
  lastPath: '',
  lastRatio: 0,
  /** Gap before the next beat, rolled once per beat when banterPace is adaptive. */
  banterGapMs: 0,
  /** Cast names used to mark third-person speech lines, cached per few seconds. */
  castNames: [],
  castNamesAt: 0,
  /** Last region OCR read (only this path keeps each line's y) for scene facts. */
  sceneLines: [],
  sceneLinesAt: 0,
  /** Timestamps of recent VLM calls, so the per-10-minute budget is enforced. */
  visionCalls: [],
  /** Outcome of the newest caption, surfaced by the configuration page self-check. */
  lastCaptionAt: 0,
  lastCaptionReason: '',
  /** Counters behind the status line: attempts vs captions, so "129 calls, 0 captions" is visible. */
  visionStats: { ...VISION_STATS_EMPTY },
  /** Length of the last line sent, so a long paragraph buys a longer silence. */
  lastBanterChars: 0,
  /** What the last change was: cuts, partial motion, overlay text or a flash. */
  lastKind: '',
  /** Scene cuts seen since the switch was turned on. */
  cuts: 0,
  /** Gate for motion events (a save is not the only thing that costs a line). */
  lastEventAt: 0,
  /** The last change that could still turn out to be a flash: {event, frame, change}. */
  lastMotion: null,
  /** Frame pool of the newest contact sheet, so a cell number stays resolvable. */
  lastSheet: null,
  frames: [],
  /** Evidence frames pinned against rolling pruning: path -> last pinned at. */
  pinnedFrames: new Map(),
  error: '',
  settings: null,
  runningAgent: false,
  engine: '',
  textEvents: [],
  lastText: '',
  /** Unified motion/ocr/speech stream; created per plugin instance in apply(). */
  queue: null,
  /** Recently captured OCR band files, used to batch several moments per call. */
  ocrBands: [],
  /**
   * Frame-level OCR state (ocrFrameMode full/change).
   *
   * `refPath` is the last picture that was successfully read: the change mode
   * diffs against it, so it already covers both a sudden prompt and a slow
   * fade-in. `cropKey`/`cutsAtRef` invalidate that baseline when the geometry
   * changed. The counters feed the status line, the decision log answers "how
   * many OCR calls and how many new lines per minute" after the session.
   */
  sceneFrame: {
    mode: 'band',
    dedupe: true,
    refPath: '',
    refAt: 0,
    cropKey: '',
    cutsAtRef: 0,
    lastSweepAt: 0,
    sweepDue: false,
    passes: 0,
    fullPasses: 0,
    changePasses: 0,
    kept: 0,
    lastAt: 0,
    lastMs: 0,
    lastReason: '',
    lastRegions: 0,
    lastLines: 0,
    fallbackReason: '',
    /** Whole-picture cloud budget: window start and reads already sent. */
    cloudWindowStart: 0,
    cloudCount: 0,
    cloudQuotaLoggedAt: 0,
    error: '',
  },
  /** Line-level de-duplication: normalised text -> {key, hits, firstAt, emitted}. */
  seenLines: new Map(),
  /** Session repeat counter, used to silence watermarks and the host UI. */
  repeatCounts: new Map(),
  mutedRepeats: new Set(),
  /** Last time a tool call arrived; the wake path uses it to notice silence. */
  lastAgentCallAt: 0,
  notifyMisses: 0,
  notifyExhausted: false,
  /** Wakes dropped because the target session was already backed up. */
  notifySkipped: 0,
  /** Wakes whose message carried an attached frame. */
  wakeImages: 0,
  /** When the last image-carrying wake went out; it counts as "the model saw it". */
  lastImageWakeAt: 0,
  /** 小 VLM 巡场：上次分析时间、上次分析过的帧、上一张 64x36 网格（血腥快通道用）。 */
  lastAmbientAt: 0,
  lastAmbientFrame: '',
  /** 巡场只说了「没被破坏」时留下的那句话，供下一轮唤醒当补充描述。 */
  lastCaption: '',
  lastDensity: null,
  /** 上一次快通道存帧的时间：同一个红闪不重复存。 */
  lastGoreAt: 0,
  /** 主动唤醒后压掉普通唤醒的截止时间，以及被压掉的次数。 */
  salientHoldUntil: 0,
  salientSuppressed: 0,
  /** 这一帧已经由主动唤醒说过了，普通唤醒不要再补一遍。 */
  salientSaidFrame: '',
  /** 被压住的普通唤醒：id -> 计时器，停表时统一取消。 */
  heldWakes: new Map(),
  wakeHoldSeq: 0,
  /** Last notice sent to the owning session; the pet echo window starts here. */
  lastWakeAt: 0,
  /** Lines already sent to the pet backend. */
  petSaid: 0,
  petLastText: '',
  /** Last time a wordless beat was played, so 「无」 cannot mime every wake. */
  lastIdleAnimAt: 0,
  petError: '',
  /**
   * Delivery verdicts per class (OK / SKIP / SOFT-FAIL / THROTTLE / FAIL).
   *
   * A silent pet had two indistinguishable causes before this: the model chose
   * 「无」, or the bubble was composed but never accepted. The per-line verdict
   * lives in the decision log; these counters make the reason visible in
   * `game_watch status` and the config page without reading the log.
   */
  petOutcomes: { OK: 0, SKIP: 0, 'SOFT-FAIL': 0, THROTTLE: 0, FAIL: 0 },
  /** Banter beats: dialogue lines seen, last beat time, beats sent. */
  linesSinceBanter: 0,
  lastBanterAt: 0,
  banterCount: 0,
  /**
   * A banter beat is being composed right now.
   *
   * Without this flag every OCR batch that lands in the same second passes the
   * "long enough since the last beat" gate while the first one is still awaiting
   * `sendNotice`, and a single moment injects ten notices (round 5: 10 in one
   * second, 16 in another).
   */
  banterBusy: false,
  /** Identity of the beat whose answer will arrive next, so input and output pair up in the log. */
  beatSeq: 0,
  /** The last few lines the model actually said (banter or wake reply). */
  recentBanter: [],
  /** Current scene policy for reply style and auto-silence. */
  scene: { kind: 'dialogue', state: 'narrative', until: 0, reason: '' },
  /**
   * Ending-card bookkeeping (lib/ending-marker.js).
   *
   * `endingSeenAt` marks the run as finished. A title/menu screen after it earns
   * one wrap-up wake (`wrapUpPending` → `wrapUpSent`), because the 2026-12-07
   * 《黑暗小红帽》 session went silent for the last 40 seconds — ending, return to
   * title and the streamer's goodbye all happened after the final wake.
   */
  endingSeenAt: 0,
  lastEndingWakeAt: 0,
  lastEndingMarker: '',
  wrapUpPending: false,
  wrapUpSent: false,
  /** Screen text of the last wake: an identical reading is not a reason to wake. */
  lastWakeScreen: '',
  lastWakeScreenAt: 0,
  /**
   * Text/line wake state.
   *
   * `pending` collects candidate lines for the current beat (a few seconds);
   * `recent` remembers what was already sent so the same subtitle cannot wake
   * twice; `count`/`windowStart` are the per-10-minute budget. This channel is
   * additive: it never replaces or rewrites the picture wake.
   */
  textWake: {
    pending: [],
    timer: null,
    lastSentAt: 0,
    windowStart: 0,
    count: 0,
    recent: [],
    lastSkip: '',
  },
  /** Long-baseline drift bookkeeping: last time a drift event was raised. */
  lastDriftAt: 0,
  /** Unconfirmed-flash wake ledger: its own gap and 10-minute budget. */
  flashWake: { lastAt: 0, windowStart: 0, count: 0, lastConfirmedAt: 0 },
  /** A merged wake waiting for the target session to drain (sendNotice busy path). */
  busyWake: { text: '', since: 0, count: 0, timer: null, inFlight: false, options: {} },
  /** A few recent distinct subtitle lines, so a wake carries the last beats too. */
  recentScreenLines: [],
  /** Bumped on a real segment boundary (menu/credits/transition/external); queued pet lines from an older segment are dropped. */
  segmentSeq: 0,
  /** TTS is rate-limited/failing; skip speech but keep the bubble until this passes. */
  petSpeakBackoffUntil: 0,
  /** Last line actually sent to TTS; prevents a burst from tripping a provider 429. */
  lastPetSpeakAt: 0,
  /**
   * Horror-puzzle state. Only touched while `puzzleMode()` is on; a watch-mode
   * session leaves it empty, which is what keeps the two products separate.
   */
  puzzle: {
    /** Structured clues seen this session: {clueId, kind, value, text, at, band}. */
    clues: [],
    clueSeq: 0,
    /** When the last clue landed, and when the last notice about one went out. */
    lastClueAt: 0,
    lastNoticeAt: 0,
    /** Jump-scare mute window (lib/scare.js owns the rule). */
    scareUntil: 0,
    scareReason: '',
    /** Optional one-shot scared line + action after a jump scare. */
    lastScareReactionAt: 0,
    scareReactionPending: false,
    scareReactionSeq: 0,
    /** Last confirmed scare (the gate rejects visual-only candidates). */
    lastConfirmedScareAt: 0,
    lastConfirmedScareReason: '',
    lastNarrativeClueAt: 0,
    /** Coarse 0..1 tension, used to slow notices down instead of muting them. */
    tension: 0,
    /** Static scan bookkeeping: last pass, whether one is in flight, last error. */
    lastScanAt: 0,
    scanBusy: false,
    lastScanError: '',
    /** Overlay bookkeeping: suppressions, pending arbitrated notice, player asks. */
    suppressed: 0,
    pendingNotice: null,
    lastNoticeSentAt: 0,
    lastPlayerAskAt: 0,
    /** Message id of the latest real player ask; hint authorization needs it. */
    lastPlayerAskId: '',
    lastPuzzleChangeAt: 0,
    /** Clue-line de-dupe, independent from the subtitle channel's seenLines. */
    seenClues: new Map(),
  },
  /** Largest picture change since the last beat, 0–1; the 'events' rhythm uses it. */
  peakMotion: 0,
  ocrBusy: false,
  /** Who holds the OCR lock: 'subtitle' | 'clue' | null. Arbitration reads this. */
  ocrOwner: null,
  /** Last OCR failure, kept apart from `error` so the self-check can name it. */
  ocrError: '',
  audioRunning: false,
  audioDevice: '',
  /** Resolved per-channel routing (A2), or null when it was never probed. */
  audioRouting: null,
  audioEvents: [],
  audioNextId: 0,
  asrNextId: 0,
  lastAudioTag: '',
  audioError: '',
  /** Sound-event tagger state, reported by `/start` and refreshed by polling. */
  soundReady: false,
  soundError: '',
  /** Last ASR status payload (vad engine, artifact count, tagger state). */
  asrInfo: null,
  /**
   * Last lines transcribed by the Host (dsh-speech). The sidecar's own event
   * ring stays empty in that mode, so `game_speech status` reads this instead.
   */
  dshSpeechRecent: [],
  notifyAgent: null,
  notifyAt: 0,
  /** Last notice that actually carried data; the "did it look?" baseline. */
  dataNoticeAt: 0,
  notifyCount: 0,
  notifyWindowStart: 0,
  fps: 0,
  lastTickAt: 0,
  generation: 0,
}

/**
 * Delivery backoff per pet endpoint, shared by every bubble.
 *
 * The 2026-12-05/08 reviews could not tell a silent desktop pet from a pet that
 * was never asked: a `dsh-pet` /broadcast answers HTTP 200 even when it rejects
 * the line, and every failure was flattened into one `error` string. Failures
 * now cost 30s × 2^(n-1) (capped at 5 minutes) for *that endpoint only* — a
 * closed standalone app must not silence a webhook the player is also using.
 */
const endpointBackoff = createEndpointBackoff()

/**
 * Every live loop handle. `stopWatcher` clears the whole set, so a `start` after
 * a reload or a missed clear can never leave a second sampler ticking.
 */
const loopTimers = new Set()
let titlePollTimer = null

/**
 * Read one configuration value. Volatile fields arrive as accessors that must be
 * read with `get()`; a plain value passes through so an unparsed config still
 * works.
 * @param {unknown} source the row config handed to `apply`
 * @param {string} key field name
 * @param {unknown} fallback value when the field is absent
 * @returns {unknown}
 */
function readOption(source, key, fallback) {
  if (source === null || typeof source !== 'object') return fallback
  const field = source[key]
  if (field === undefined || field === null) return fallback
  if (typeof field === 'object' && typeof field.get === 'function') {
    const value = field.get()
    return value === undefined ? fallback : value
  }
  return field
}

/**
 * Normalize numbers so a bad config can never break a capture.
 * @param {unknown} value
 * @param {number} min
 * @param {number} max
 * @param {number} fallback
 * @returns {number}
 */
function numberOption(value, min, max, fallback) {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed)) return fallback
  return Math.min(max, Math.max(min, parsed))
}

/**
 * Resolve the effective capture target for one call.
 * @param {object} config row config
 * @param {{ mode?: string, windowTitle?: string, processName?: string, region?: string, maxWidth?: number }} overrides
 * @returns {{ mode: 'screen'|'window', backend: 'bitblt'|'wgc'|'', windowTitle: string, processName: string, region: string, maxWidth: number }}
 */
function resolveTarget(config, overrides = {}) {
  const requestedMode = overrides.mode === 'screen' || overrides.mode === 'window'
    ? overrides.mode
    : readOption(config, 'captureMode', 'screen')
  const mode = requestedMode === 'window' ? 'window' : 'screen'
  return {
    mode,
    // Which window backend takes the frames. Independent of the range: screen
    // mode is backend-free and must not inherit a stale window choice.
    backend: mode === 'window'
      ? normalizeWindowCaptureBackend(readOption(config, 'windowCaptureBackend', DEFAULT_WINDOW_CAPTURE_BACKEND))
      : '',
    // Full-screen capture must not inherit a stale window/process filter.
    windowTitle: mode === 'window' ? String(overrides.windowTitle ?? readOption(config, 'windowTitle', '')) : '',
    processName: mode === 'window' ? String(overrides.processName ?? readOption(config, 'processName', '')) : '',
    region: String(overrides.region ?? ''),
    maxWidth: Math.round(numberOption(
      overrides.maxWidth ?? readOption(config, 'maxWidth', 1280),
      480,
      4096,
      1280,
    )),
  }
}

/**
 * Milliseconds since an epoch timestamp, or null when it never happened.
 * @param {number} at
 * @returns {number|null}
 */
function ageMs(at) {
  return at > 0 ? Date.now() - at : null
}

/**
 * Make a tool result safe to serialize.
 *
 * OCR/ASR text occasionally contains lone UTF-16 surrogates (a half-decoded
 * glyph), and the Host validates tool results as lossless JSON: one bad string
 * makes the whole tool call fail with "value is not lossless JSON". NaN/Infinity
 * have the same effect. Sanitize at the output boundary, never at the input.
 *
 * @param {unknown} value
 * @returns {unknown}
 */
function jsonSafe(value) {
  if (typeof value === 'string') {
    return typeof value.toWellFormed === 'function' ? value.toWellFormed() : value
  }
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map((item) => (item === undefined ? null : jsonSafe(item)))
  if (value && typeof value === 'object') {
    const out = {}
    for (const [key, item] of Object.entries(value)) {
      if (item !== undefined) out[key] = jsonSafe(item)
    }
    return out
  }
  return value
}

/**
 * Human-readable age, because a model reasons better about "12 秒前" than about
 * an epoch millisecond count.
 * @param {number|null} ms
 * @returns {string}
 */
function describeAge(ms) {
  if (ms === null) return 'never'
  if (ms < 1500) return 'just now'
  if (ms < 60000) return `${Math.round(ms / 1000)} 秒前`
  return `${Math.round(ms / 60000)} 分钟前`
}

/** Stop the sampler, drop every pending loop handle, and retire in-flight passes. */
function stopWatcher() {
  for (const handle of loopTimers) clearTimeout(handle)
  loopTimers.clear()
  if (titlePollTimer !== null) {
    clearTimeout(titlePollTimer)
    titlePollTimer = null
  }
  watcher.puzzle.scareReactionPending = false
  watcher.running = false
  // A probe already awaiting PowerShell must not touch the counters after stop.
  watcher.generation += 1
}

/**
 * Register the tools and the companion guidance.
 * @param {import('@deepseek-ai/cordis').Context} ctx
 * @param {unknown} rawConfig the row's `config` object
 */
/**
 * Snapshot of the last applied configuration, kept across re-applies so a changed
 * setting is logged even when it was changed from the configuration page (which
 * re-applies the plugin rather than calling a tool).
 */
let lastAppliedSnapshot = null

export function apply(ctx, rawConfig) {
  const config = rawConfig
  const framesDir = () => resolveFrameDir(String(readOption(config, 'outDir', '')))
  // Live save throttle; zero disables it. This does not set the probe cadence.
  const minGapMs = () => Math.round(numberOption(readOption(config, 'minGapMs', 3000), 0, 600000, 3000))
  /**
   * Retention tier. 'custom' (or anything unknown) hands control to the four raw
   * numbers below; a tier derives all four from the target minutes instead, so
   * the page can offer "keep about 15 / 30 / 60 minutes" without asking the
   * player to type ring sizes.
   */
  const retentionPreset = () => {
    const raw = String(readOption(config, 'retentionPreset', RETENTION_CUSTOM)).trim()
    return isRetentionPreset(raw) ? raw : RETENTION_CUSTOM
  }
  const retentionCadence = () => plannedFrameSeconds(minGapMs(),
    readOption(config, 'captureMode', 'screen') === 'window' || readOption(config, 'screenProbeAgent', true) === true
      ? 1000 / fpsOption()
      : numberOption(readOption(config, 'intervalMs', 1500), 500, 60000, 1500))
  /** Derived ring sizes for the active tier, or null in custom mode. */
  const retentionPlanNow = () => {
    const minutes = retentionMinutes(retentionPreset())
    return minutes === null ? null : retentionPlan(minutes, retentionCadence())
  }
  /** The four numbers as typed, ignoring any tier (used by the page's estimate). */
  const rawKeepFrames = () => Math.round(numberOption(readOption(config, 'keepFrames', 60), 1, 4500, 60))
  const rawFrameHistory = () => Math.round(numberOption(readOption(config, 'frameHistory', 60), 2, 4500, 60))
  const rawEventCapacity = () => Math.round(numberOption(readOption(config, 'eventCapacity', 500), 50, 9000, 500))
  const rawKeepTextEvents = () => Math.round(numberOption(readOption(config, 'keepTextEvents', 200), 20, 3000, 200))
  /** Frames kept on disk: the tier wins, otherwise the typed number. */
  const keepFrames = () => {
    const plan = retentionPlanNow()
    return plan === null ? rawKeepFrames() : plan.keepFrames
  }
  /** In-memory frame records; also the pool `game_look frames:N` draws from. */
  const frameHistory = () => {
    const plan = retentionPlanNow()
    return plan === null ? rawFrameHistory() : plan.frameHistory
  }
  /** Event queue capacity. Read when the queue is created, i.e. on load or 盯屏 on. */
  const eventCapacity = () => {
    const plan = retentionPlanNow()
    return plan === null ? rawEventCapacity() : plan.eventCapacity
  }
  /** OCR text events kept for `game_look` / `game_events` / speech fusion. */
  const keepTextEvents = () => {
    const plan = retentionPlanNow()
    return plan === null ? rawKeepTextEvents() : plan.keepTextEvents
  }

  /**
   * Average size of one saved PNG, sampled from the newest frames in the frame
   * folder and cached for a minute. Only the configuration page's disk estimate
   * uses it; the sampler never pays for this.
   */
  let frameByteSample = { at: 0, bytes: 0, count: 0 }
  async function averageFrameBytes() {
    const now = Date.now()
    if (frameByteSample.count > 0 && now - frameByteSample.at < 60000) return frameByteSample.bytes
    try {
      const dir = framesDir()
      const names = (await readdir(dir))
        .filter((name) => /^frame-.*\.png$/.test(name))
        .sort()
        .slice(-300)
      const sizes = await Promise.all(names.map(async (name) => {
        try {
          return (await stat(join(dir, name))).size
        } catch {
          return 0
        }
      }))
      const usable = sizes.filter((size) => size > 0)
      if (usable.length < 5) return frameByteSample.count > 0 ? frameByteSample.bytes : DEFAULT_FRAME_BYTES
      const bytes = Math.round(usable.reduce((sum, size) => sum + size, 0) / usable.length)
      frameByteSample = { at: now, bytes, count: usable.length }
      return bytes
    } catch {
      return DEFAULT_FRAME_BYTES
    }
  }
  async function frameDiskStatus(keep = keepFrames(), frameBytes) {
    const estimatedRingBytes = estimateDiskBytes({ keepFrames: keep }, frameBytes ?? await averageFrameBytes())
    let dir = framesDir()
    let freeBytes = null
    while (true) {
      try {
        const { bavail, bsize } = await statfs(dir)
        freeBytes = bavail * bsize
        break
      } catch (error) {
        const parent = dirname(dir)
        if (error?.code !== 'ENOENT' || parent === dir) break
        dir = parent
      }
    }
    return { estimatedRingBytes, plannedFrameSeconds: retentionCadence(), ...frameDiskWatermark(freeBytes, estimatedRingBytes) }
  }
  /** Dialogue-band images kept for the next batched OCR call. */
  const keepOcrBands = () => Math.round(numberOption(readOption(config, 'keepOcrBands', 6), 2, 12, 6))
  /** How many moments one OCR call reads (each extra frame costs inference time). */
  const ocrBatchSize = () => Math.round(numberOption(readOption(config, 'ocrBatchSize', 3), 1, 6, 3))
  /**
   * Which read range OCR uses. A legacy row has no field and must keep the band;
   * an unknown value must not silently switch the whole OCR path off.
   */
  const ocrFrameMode = () => normalizeOcrFrameMode(readOption(config, 'ocrFrameMode', 'band'))
  /** Timed full-frame sweep for change mode; 0 disables it (only change reads it). */
  const ocrFrameSweepSec = () => Math.round(numberOption(readOption(config, 'ocrFrameSweepSec', DEFAULT_FRAME_SWEEP_SEC), 0, MAX_FRAME_SWEEP_SEC, DEFAULT_FRAME_SWEEP_SEC))
  /** Text + position de-duplication for the frame modes; on by default. */
  const ocrFrameDedupe = () => readOption(config, 'ocrFrameDedupe', true) !== false
  /** Explicit consent to send the cropped whole game picture to DeepSeek. */
  const ocrFrameCloudConsent = () => readOption(config, 'ocrFrameCloudConsent', false) === true
  /** Whole-picture cloud reads allowed per ten minutes; 0 means unlimited. */
  const ocrFrameCloudMaxPer10Min = () => Math.round(numberOption(readOption(config, 'ocrFrameCloudMaxPer10Min', 6), 0, 60, 6))
  /** Repeat count after which a low-information line is silenced. */
  const muteAfter = () => Math.round(numberOption(readOption(config, 'muteAfter', 3), 2, 20, 3))
  const fpsOption = () => Math.round(numberOption(readOption(config, 'fps', 8), 1, 20, 8))
  const autoCropOption = () => readOption(config, 'autoCrop', true) !== false
  /**
   * Which repeated strings might be names.
   *
   * The tracker never decides "this is a character": it narrows the transcript to
   * a handful of repeated strings with samples, and the model reads the samples
   * and judges meaning. That separation is deliberate — speaker markup differs
   * per game, and "is this a person or a place" is not a statistical question.
   */
  const nounTracker = createCandidateTracker({
    isJunk: (line) => isFormatNoise(line) || isHostUi(line),
  })
  // The shared picture-text-sound stream. Rebuilt per instance so a reload never
  // inherits ids or events from the previous generation.
  watcher.queue = createEventQueue({ capacity: eventCapacity() })
  watcher.ocrBands = []
  watcher.seenLines = new Map()
  watcher.repeatCounts = new Map()
  watcher.mutedRepeats = new Set()
  /**
   * Frame-mode de-duplication ("text + position") lives for one plugin instance,
   * exactly like seenLines: a reload starts with nothing on screen.
   */
  const sceneDedupe = createSceneDedupe()
  resetOcrFrameState('apply')
  watcher.textEvents = []
  watcher.notifyMisses = 0
  watcher.notifyExhausted = false
  /**
   * A generative transcription is dialogue context, never a pixel measurement:
   * it cannot corroborate a clue or correct ASR. Both frame-mode labels belong
   * here too (`frame-cloud` from the DeepSeek vision path, `frame-xiaomi` from
   * the local Ollama model); otherwise the whole-picture text would be recorded
   * as if it were evidence.
   */
  const isGeneratedOcr = (engine) => engine === 'xiaomi-ocr' || engine === FLASH_OCR_ENGINE
    || engine === 'frame-cloud' || engine === 'frame-xiaomi'
  const configuredOcrEngine = () => {
    const value = String(readOption(config, 'ocrEngine', 'rapidocr')).toLowerCase()
    return ['windows', 'rapidocr', 'xiaomi-ocr', FLASH_OCR_ENGINE].includes(value) ? value : 'off'
  }
  const ocrEngine = () => {
    const saved = configuredOcrEngine()
    const started = watcher.running ? watcher.settings?.ocrEngine : undefined
    if (saved === 'off') return 'off'
    // The cloud backend may only start after an explicit Watch restart. A
    // switch away from it stops uploads immediately, even before a restart.
    if (started === FLASH_OCR_ENGINE) {
      if (saved !== started) return saved
      return watcher.settings.flashOcrRevoked ? 'off' : started
    }
    return started && (isGeneratedOcr(started) || isGeneratedOcr(saved)) ? started : saved
  }
  const configuredXiaomiOcrPort = () => Math.round(numberOption(readOption(config, 'ocrXiaomiPort', 11434), 1024, 65535, 11434))
  const xiaomiOcrPort = () => watcher.running ? watcher.settings?.ocrXiaomiPort ?? configuredXiaomiOcrPort() : configuredXiaomiOcrPort()
  let xiaomiOcrRequest = null
  let xiaomiOcrRetryAt = 0
  const flashOcr = createFlashOcr(ctx)
  function resetSubtitleOcr() {
    xiaomiOcrRequest?.abort()
    xiaomiOcrRetryAt = 0
    flashOcr.reset()
  }
  const configuredOcrQuality = () => readOption(config, 'ocrQuality', 'standard') === 'high' ? 'high' : 'standard'
  const ocrQuality = () => watcher.running ? watcher.settings?.ocrQuality || configuredOcrQuality() : configuredOcrQuality()
  const ocrServicePort = () => Math.round(numberOption(readOption(config, 'ocrServicePort', 8765), 1024, 65535, 8765))
  const ocrLanguage = () => String(readOption(config, 'ocrLanguage', ''))

  // ---- fast capture path -------------------------------------------------
  // A long-lived PowerShell agent does GDI BitBlt in-process, so one frame costs
  // milliseconds instead of the 0.6-1.5 s a fresh powershell.exe costs. It is
  // created on first use and reused for the life of the plugin instance.
  const agentState = { agent: null, kind: '', pending: null, broken: false, lastError: '', saving: false, dimension: null, offFrame: null, title: '', ambientTimer: null }

  /** Which agent kind the next start should use; the watch freezes it. */
  function desiredAgentKind(override) {
    if (override === 'wgc' || override === 'bitblt') return override
    if (watcher.running && watcher.settings !== null && (watcher.settings.backend === 'wgc' || watcher.settings.backend === 'bitblt')) {
      return watcher.settings.backend
    }
    return resolveTarget(config).backend === 'wgc' ? 'wgc' : 'bitblt'
  }

  /** Swap the singleton agent when the configured backend changes. */
  async function disposeAgent() {
    const agent = agentState.agent
    agentState.agent = null
    agentState.kind = ''
    if (agent === null) return
    if (typeof agent.dispose === 'function') await agent.dispose().catch(() => {})
    else if (typeof agent.stop === 'function') await agent.stop().catch(() => {})
  }

  /**
   * Get (or create) the capture agent for the active backend. Concurrent callers
   * share one creation promise: two agents polling at once made commands race
   * and hung the caller. The backend is frozen at 盯屏 start; a change disposes
   * the previous agent before the other kind is created.
   */
  async function getAgent(backendOverride) {
    const desired = desiredAgentKind(backendOverride)
    if (agentState.broken && desired === 'bitblt') throw new Error(agentState.lastError || 'capture agent unavailable')
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (agentState.pending !== null) {
        await agentState.pending.catch(() => {})
        continue
      }
      if (agentState.agent !== null && agentState.kind === desired) {
        await agentState.agent.ensure()
        return agentState.agent
      }
      if (agentState.agent !== null) await disposeAgent()
      const creation = (async () => {
        const agent = desired === 'wgc' ? createWgcAgent() : new CaptureAgent()
        agent.onError((message) => {
          watcher.error = message
          if (watcher.runningAgent && /exited|closed/i.test(message)) {
            noteCapture({
              captureStatus: 'error',
              captureReason: desired === 'wgc' ? 'wgc_agent_exited' : 'native_agent_exited',
              sourceMode: watcher.settings?.mode,
            })
          }
        })
        try {
          await agent.ensure()
        } catch (error) {
          if (desired === 'bitblt') {
            agentState.broken = true
            agentState.lastError = error instanceof Error ? error.message : String(error)
          }
          throw error
        }
        agentState.agent = agent
        agentState.kind = desired
        return agent
      })()
      agentState.pending = creation
      try {
        return await creation
      } finally {
        if (agentState.pending === creation) agentState.pending = null
      }
    }
    throw new Error('could not create a capture agent')
  }

  /** Translate the resolved target into agent start options. */
  function agentOptions(target, fps, tolerance) {
    const region = target.region
      ? String(target.region).split(',').map(Number)
      : null
    const masks = maskWindows().map((proc) => ({ proc }))
    return {
      mode: target.mode,
      title: target.windowTitle,
      proc: target.processName,
      region: Array.isArray(region) && region.length === 4 && region.every(Number.isFinite) ? region : null,
      fps,
      grid: [GRID_COLS, GRID_ROWS],
      tolerance,
      // Sample one handle: re-matching by process name every frame is what made
      // the sampler jump to DSH's own window while the browser was in front.
      lock: lockWindow(),
      // Long-baseline diff for slow fades: 0 disables it.
      longBaselineMs: changeDrift() ? changeDriftSec() * 1000 : 0,
      // The pet bubble floats above the game; painting it black keeps its own
      // previous line out of both the picture and the OCR read.
      mask: masks,
    }
  }

  /**
   * Validity state of the `captureRect` crop.
   *
   * A fraction is recomputed from the current capture size on every call, so it
   * follows a resize and a DPI change. A pixel rect is anchored to the size it
   * was measured at and rescaled when the window changes; only a result too
   * small to use is dropped, and the note says why. `status`/`note` surface in
   * `game_watch status`, and the first rescale of a size change is logged once.
   */
  const captureScope = createCaptureProvenance()
  const videoBoxState = {
    confirmed: null, pending: null, verified: false,
    /** 模型写过的旧框，最新的一版在末尾；回滚从这里取。 */
    history: [],
    /** 最近十分钟的写入时间戳，预算用。 */
    modelWrites: [],
    /** 模型最后一次写入的时间；heuristic 在这之后让位 captureRectModelHoldSec 秒。 */
    modelAt: 0,
    /** 等待复核的框：{rect, previous, at, reason}。 */
    pendingVerify: null,
    lastReject: '',
  }
  const factTracker = createFactTracker()
  const scareGate = createScareGate()
  const sceneEvidence = createSceneEvidence()
  const puzzleScope = createPuzzleScope()
  const segmentTracker = createSegmentTracker()
  const visualEvents = createVisualEvents()
  const cast = createCast()
  /** One cached local-VLM caption for the newest frame; see lib/vision-caption.js. */
  const captionTracker = createCaptionTracker({ ttlMs: 30_000, graceMs: 2500 })
  /** 主体被破坏的主动唤醒闸门：预算、间隔、两票、事后静默。见 lib/gore-watch.js。 */
  const salientGate = createSalientGate()
  const selfSaid = createSelfEchoRing()
  const suppressLog = new Map()
  let captureLogKey = ''
  let factsReadyAt = 0
  let factsBusy = false
  let hudAnchor = null
  let activeDelivery = null
  let companionTurnToken = null
  const pendingDeliveries = createDeliveryLedger({ limit: 24 })
  const captureToken = () => captureScope.token()
  const captureValid = (token = captureToken()) => watcher.running && captureScope.valid(token)
  const captureAccepted = (meta, token) => watcher.running && captureScope.accepts(meta, token)

  /**
   * 裁剪框的写入者。
   *
   * `videoBoxSource` 是新的三档开关；留空时回落到旧的 `autoVideoBox` 布尔，
   * 老配置因此不需要迁移。两个写入者互斥：谁在写，另一个就别动。
   */
  const videoBoxSource = () => {
    const configured = String(readOption(config, 'videoBoxSource', '')).trim().toLowerCase()
    if (configured === 'off' || configured === 'heuristic' || configured === 'model') return configured
    return readOption(config, 'autoVideoBox', false) === true ? 'heuristic' : 'off'
  }
  const autoVideoBox = () => videoBoxSource() === 'heuristic'
  const modelVideoBox = () => videoBoxSource() === 'model'
  const videoBoxIntervalMs = () => Math.round(numberOption(readOption(config, 'videoBoxIntervalSec', 10), 5, 120, 10) * 1000)
  const captureRectModelMaxPer10Min = () => Math.round(numberOption(readOption(config, 'captureRectModelMaxPer10Min', 3), 1, 10, 3))
  const captureRectModelMinIoU = () => numberOption(readOption(config, 'captureRectModelMinIoU', 0.85), 0.5, 0.99, 0.85)
  const captureRectModelMinArea = () => numberOption(readOption(config, 'captureRectModelMinArea', 0.15), 0.05, 0.5, 0.15)
  const captureRectModelMaxArea = () => numberOption(readOption(config, 'captureRectModelMaxArea', 0.95), 0.5, 1, 0.95)
  const captureRectModelAspectMin = () => numberOption(readOption(config, 'captureRectModelAspectMin', 0.5), 0.2, 2, 0.5)
  const captureRectModelAspectMax = () => numberOption(readOption(config, 'captureRectModelAspectMax', 2.6), 1, 5, 2.6)
  const captureRectModelHoldSec = () => Math.round(numberOption(readOption(config, 'captureRectModelHoldSec', 300), 0, 600, 300))
  const captureRectModelAllowClear = () => readOption(config, 'captureRectModelAllowClear', true) !== false
  const captureRectModelHistorySize = () => Math.round(numberOption(readOption(config, 'captureRectModelHistory', 3), 1, 10, 3))
  const captureRectModelVerifySec = () => Math.round(numberOption(readOption(config, 'captureRectModelVerifySec', 15), 0, 60, 15))

  /** 主动唤醒开关：同时要求小 VLM 本身是开的，否则等于空转。 */
  const visionSalient = () => readOption(config, 'visionSalient', false) === true && visionConfig().enabled
  const visionAmbient = () => readOption(config, 'visionAmbient', false) === true && visionConfig().enabled
  const goreFastChannel = () => readOption(config, 'goreFastChannel', false) === true
  /**
   * 两条影子支路的开关（2026-12-11 计划）。默认 off：不 spawn、不申请帧、不加载
   * 权重。shadow 只写决策日志；assist 只允许附加到既有交付。取值非法一律回落 off，
   * 因为一个拼错的档位不该悄悄把分支打开。
   */
  const branchMode = (key) => {
    const value = String(readOption(config, key, 'off') ?? 'off').trim().toLowerCase()
    return value === 'shadow' || value === 'assist' ? value : 'off'
  }
  const actionMode = () => branchMode('actionMode')
  const musicMode = () => branchMode('musicMode')
  // 动作描述档位没有 assist：shadow=只记录，on=注入唤醒。拼错一律回落 off。
  const actionCaption = () => {
    const value = String(readOption(config, 'actionCaption', 'off') ?? 'off').trim().toLowerCase()
    return value === 'shadow' || value === 'on' ? value : 'off'
  }
  const actionRawFrames = () => actionMode() !== 'off' || actionCaption() !== 'off'
  // Keep profile names here: runtime.start maps actionQueueBlocks to maxQueueBlocks.
  // Feeding that mapped object back into start would silently reset the queue limit.
  const branchConfigValues = () => ({
    actionMode: actionMode(),
    actionModel: readOption(config, 'actionModel', 'baseline'),
    actionFps: readOption(config, 'actionFps', 5),
    actionWindowMs: readOption(config, 'actionWindowMs', 3000),
    actionStrideMs: readOption(config, 'actionStrideMs', 1000),
    actionQueueBlocks: readOption(config, 'actionQueueBlocks', 2),
    actionRetainDebugFrames: readOption(config, 'actionRetainDebugFrames', false),
    actionWorkerTimeoutMs: readOption(config, 'actionWorkerTimeoutMs', 5000),
    actionCaption: actionCaption(),
    actionCaptionModel: readOption(config, 'actionCaptionModel', 'qwen3-vl:2b-instruct'),
    actionCaptionMaxPer10Min: readOption(config, 'actionCaptionMaxPer10Min', 6),
    actionCaptionTimeoutMs: readOption(config, 'actionCaptionTimeoutMs', 12000),
    actionCaptionStripFrames: readOption(config, 'actionCaptionStripFrames', 8),
    actionCaptionBackend: readOption(config, 'actionCaptionBackend', 'local') === 'cloud' ? 'cloud' : 'local',
    actionCaptionCloudUrl: readOption(config, 'actionCaptionCloudUrl', ''),
    actionCaptionCloudModel: readOption(config, 'actionCaptionCloudModel', ''),
    actionCaptionCloudKeyEnv: readOption(config, 'actionCaptionCloudKeyEnv', ''),
    actionCaptionCloudTimeoutMs: readOption(config, 'actionCaptionCloudTimeoutMs', 15000),
    actionCaptionCloudMaxPer10Min: readOption(config, 'actionCaptionCloudMaxPer10Min', 6),
    actionCaptionCloudConsent: readOption(config, 'actionCaptionCloudConsent', false) === true,
    actionCaptionCloudAllowUncropped: readOption(config, 'actionCaptionCloudAllowUncropped', false) === true,
    actionCaptionLogText: readOption(config, 'actionCaptionLogText', false) === true,
    // 只喂云端门禁：screen 模式必须有裁剪才允许发条带（计划 §4.2）。
    captureMode: readOption(config, 'captureMode', 'screen') === 'window' ? 'window' : 'screen',
    hasCaptureRect: String(readOption(config, 'captureRect', '') ?? '').trim() !== '',
    musicMode: musicMode(),
    musicModel: readOption(config, 'musicModel', 'mert_v1_95m'),
    musicWindowMs: readOption(config, 'musicWindowMs', 5000),
    musicStrideMs: readOption(config, 'musicStrideMs', 2500),
    musicServicePort: readOption(config, 'musicServicePort', 8770),
    musicMinScore: readOption(config, 'musicMinScore', 0.55),
    musicLabels: readOption(config, 'musicLabels', ''),
  })
  let branchRuntime = null
  const ensureBranchRuntime = () => {
    if (branchRuntime !== null) return branchRuntime
    const root = dirname(fileURLToPath(import.meta.url))
    branchRuntime = createBranchRuntime({
      root,
      python: join(root, 'ml', 'venv', 'Scripts', 'python.exe'),
      log: (kind, payload) => appendDecision({ t: Date.now(), kind, ...payload }),
      onAssist: (branch, payload) => appendDecision({
        t: Date.now(),
        kind: 'branch-assist',
        branch,
        // assist 的第一阶段只记录「本来会附加什么」，投递仍走原仲裁，避免
        // 一条未经复核的候选直接变成玩家看到的台词。
        delivered: false,
        payload,
      }),
      // Shadow 的「本来会怎样」必须基于真实时间：普通通道最近一次唤醒的时刻。
      // 写死成 true 会让每条候选都变成 would-merge，等于没有判定。
      baselineWakeAt: () => watcher.notifyAt,
      // 描述只进事件时间线（kind=action），不进 decisions 日志、不触发任何唤醒。
      onActionCaption: (entry) => {
        if (watcher.queue === null || !entry) return
        watcher.queue.add('action', {
          candidateId: entry.candidateId ?? null,
          startMs: entry.startMs ?? null,
          endMs: entry.endMs ?? null,
          text: entry.text,
          confidence: entry.confidence ?? null,
          evidenceRefs: Array.isArray(entry.frameRefs) ? entry.frameRefs : [],
          epoch: entry.epoch ?? null,
        })
      },
    })
    return branchRuntime
  }
  const verifiedBranchCapture = () => verifiedWindowAudioTarget(captureScope.snapshot())
  const startShadowBranches = async () => {
    const values = branchConfigValues()
    if (values.actionMode === 'off' && values.musicMode === 'off' && values.actionCaption === 'off') return null
    return ensureBranchRuntime().start(values, verifiedBranchCapture())
  }
  const stopShadowBranches = async (reason) => {
    if (branchRuntime === null) return null
    return branchRuntime.stop(reason)
  }
  const salientMaxPer10Min = () => Math.round(numberOption(readOption(config, 'visionSalientMaxPer10Min', SALIENT_DEFAULTS.maxPer10Min), 1, 60, SALIENT_DEFAULTS.maxPer10Min))
  const salientGapMs = () => Math.round(numberOption(readOption(config, 'visionSalientGapSec', 8), 2, 120, 8) * 1000)
  const salientHoldMs = () => Math.round(numberOption(readOption(config, 'visionSalientHoldSec', 6), 0, 60, 6) * 1000)
  const ambientIntervalMs = () => Math.round(numberOption(readOption(config, 'visionAmbientSec', 30), 10, 300, 30) * 1000)
  const ambientAfterWakeMs = () => Math.round(numberOption(readOption(config, 'visionAmbientAfterWakeSec', 6), 0, 120, 6) * 1000)
  const ambientMaxPer10Min = () => Math.round(numberOption(readOption(config, 'visionAmbientMaxPer10Min', 20), 1, 120, 20))

  function resetVideoBox() {
    Object.assign(videoBoxState, {
      confirmed: null, pending: null, verified: false,
      history: [], modelWrites: [], modelAt: 0, pendingVerify: null, lastReject: '',
    })
  }

  function observeVideoBox(frame) {
    if (videoBoxSource() === 'off' || frame.sourceMode !== 'window' || typeof frame.density !== 'string') return false
    const gw = 64
    const gh = 36
    const cells = Buffer.from(frame.density, 'base64')
    // 模型刚写过：heuristic 让位。也顺手把待复核的框拿这张网格验一下。
    if (videoBoxState.pendingVerify !== null) verifyModelBox(cells, gw, gh)
    if (!autoVideoBox()) return false
    if (videoBoxState.modelAt > 0 && Date.now() - videoBoxState.modelAt < captureRectModelHoldSec() * 1000) return false
    const previous = videoBoxState.confirmed
    const box = findBox({ cells, gw, gh, previous, sourceWidth: frame.sourceW, sourceHeight: frame.sourceH })
    const detected = box ? fractionsOf(box, gw, gh) : null
    const next = nextRelocation({ detected, confirmed: previous, pending: videoBoxState.pending })
    const { confirmed, pending, changed } = next
    Object.assign(videoBoxState, { confirmed, pending, verified: Boolean(detected && confirmed && !pending) })
    if (!changed) return false
    const oldBands = watcher.ocrBands
    watcher.ocrBands = []
    for (const band of oldBands) {
      if (!watcher.pinnedFrames.has(band.path)) void rm(band.path, { force: true }).catch(() => {})
    }
    void appendDecision({ t: Date.now(), kind: 'video-box',
      action: previous ? 'relocated' : 'locked',
      rect: confirmed, sampleId: frame.sampleId })
    return true
  }

  /**
   * 校验并写入模型给的裁剪框。
   *
   * 规则在 lib/rect-fit.js 里（纯函数、单测过）；这里只负责时机与副作用：只收
   * 带图唤醒后两分钟内的写入、看预算、写历史、记 decision、安排一次复核。
   * 拒绝时一定回一句为什么——被悄悄丢弃的写入，事后和「模型没写」无法区分。
   *
   * @param {{rect: string|number[], reason?: string, confidence?: number}} input
   * @returns {{ok: boolean, rect?: number[]|null, previous?: number[]|null, reason: string}}
   */
  function writeModelCaptureRect(input = {}) {
    if (!modelVideoBox()) return { ok: false, reason: 'source-not-model' }
    const now = Date.now()
    // 写入只发生在一张唤醒图之后的两分钟内：没有帧，就没有判断的资格。
    if (watcher.lastImageWakeAt === 0 || now - watcher.lastImageWakeAt > 120_000) {
      return { ok: false, reason: 'no-recent-wake' }
    }
    videoBoxState.modelWrites = videoBoxState.modelWrites.filter((at) => now - at < 600_000)
    if (videoBoxState.modelWrites.length >= captureRectModelMaxPer10Min()) return { ok: false, reason: 'budget' }

    const checked = validateCaptureRect({
      rect: input.rect,
      current: videoBoxState.confirmed,
      limits: {
        minArea: captureRectModelMinArea(),
        maxArea: captureRectModelMaxArea(),
        aspectMin: captureRectModelAspectMin(),
        aspectMax: captureRectModelAspectMax(),
        minIoU: captureRectModelMinIoU(),
      },
    })
    if (!checked.ok) {
      videoBoxState.lastReject = checked.reason
      return { ok: false, reason: checked.reason, rect: checked.rect }
    }

    const proposed = checked.rect
    const current = videoBoxState.confirmed
    const previous = current === null ? null : current.slice()
    if (previous !== null) {
      videoBoxState.history.push(previous)
      while (videoBoxState.history.length > captureRectModelHistorySize()) videoBoxState.history.shift()
    }
    Object.assign(videoBoxState, {
      confirmed: proposed, pending: null, verified: true,
      modelAt: now, lastReject: '',
      pendingVerify: { rect: proposed, previous, at: now, reason: String(input.reason || '').slice(0, 60) },
    })
    videoBoxState.modelWrites.push(now)
    void appendDecision({
      t: now, kind: 'video-box', action: 'model-set', rect: proposed,
      previous, reason: String(input.reason || '').slice(0, 60),
      confidence: Number.isFinite(Number(input.confidence)) ? Number(input.confidence) : undefined,
    })
    return { ok: true, rect: proposed, previous, reason: 'ok' }
  }

  /** 模型判断「这画面不该裁」时清空回整窗；同样只在模型模式与唤醒窗口内。 */
  function clearModelCaptureRect(input = {}) {
    if (!modelVideoBox()) return { ok: false, reason: 'source-not-model' }
    if (!captureRectModelAllowClear()) return { ok: false, reason: 'clear-disabled' }
    const now = Date.now()
    if (watcher.lastImageWakeAt === 0 || now - watcher.lastImageWakeAt > 120_000) {
      return { ok: false, reason: 'no-recent-wake' }
    }
    const previous = videoBoxState.confirmed === null ? null : videoBoxState.confirmed.slice()
    if (previous !== null) {
      videoBoxState.history.push(previous)
      while (videoBoxState.history.length > captureRectModelHistorySize()) videoBoxState.history.shift()
    }
    Object.assign(videoBoxState, {
      confirmed: null, pending: null, verified: false,
      modelAt: now, pendingVerify: null, lastReject: '',
    })
    void appendDecision({
      t: now, kind: 'video-box', action: 'model-clear', previous,
      reason: String(input.reason || '').slice(0, 60),
    })
    return { ok: true, rect: null, previous, reason: 'ok' }
  }

  /**
   * 复核一次模型写的框：拿下一张网格重新找播放器，差太多就回滚。
   *
   * 没有检测结果时什么都不做——找不到播放器不等于框是错的（全屏画面本来
   * 就找不到「播放器」），把这种情况当失败会让模型每次全屏都被回滚。
   */
  function verifyModelBox(cells, gw, gh) {
    const pending = videoBoxState.pendingVerify
    if (pending === null) return
    const waitMs = captureRectModelVerifySec() * 1000
    if (Date.now() - pending.at < waitMs) return
    videoBoxState.pendingVerify = null
    if (waitMs === 0) return
    let detected = null
    try {
      const box = findBox({ cells, gw, gh, previous: pending.rect })
      detected = box ? fractionsOf(box, gw, gh) : null
    } catch {
      detected = null
    }
    if (detected === null) return
    if (intersectionOverUnion(pending.rect, detected) >= 0.5) return
    // 回滚：优先回到写入前的框，没有就退到历史里的上一版。
    const back = pending.previous !== null ? pending.previous : (videoBoxState.history.pop() ?? null)
    Object.assign(videoBoxState, {
      confirmed: back, pending: null, verified: back !== null,
      modelAt: back === null ? 0 : Date.now() - captureRectModelHoldSec() * 1000,
      lastReject: 'verify-mismatch',
    })
    void appendDecision({ t: Date.now(), kind: 'video-box', action: 'model-revert',
      rect: back, rejected: pending.rect, detected })
  }

  /** 转成当前窗口尺寸的像素框。 */
  function activeVideoRect(size = agentState.dimension) {
    const box = videoBoxState.confirmed
    if (videoBoxSource() === 'off' || !box || !size?.width || !size?.height) return null
    const x = Math.round(box[0] * size.width)
    const y = Math.round(box[1] * size.height)
    const w = Math.min(size.width - x, Math.round(box[2] * size.width))
    const h = Math.min(size.height - y, Math.round(box[3] * size.height))
    return w > 8 && h > 8 ? [x, y, w, h] : null
  }

  function isInsideVideoRect(rect) {
    const video = activeVideoRect()
    if (!videoBoxState.verified || !video || !rect) return false
    const [x, y, w, h] = rect
    const [left, top, width, height] = video
    return x >= left && y >= top && x + w <= left + width && y + h <= top + height
  }

  // A native game window is itself the source. Browser/desktop text must be
  // inside a verified player box or the player's explicit, resolved crop.
  function reviewOcrRegion(rect, insideVideo) {
    if (insideVideo) return true
    const source = captureScope.snapshot()
    if (source.mode === 'window' && source.proc && !/^(?:msedge|chrome|chromium|firefox|brave|vivaldi|opera|iexplore|safari)(?:\.exe)?$/i.test(source.proc)) return true
    const crop = resolvedCaptureRect()
    if (crop.status !== 'active' || !crop.rect || !rect) return false
    const [x, y, w, h] = rect
    const [left, top, width, height] = crop.rect
    return x >= left && y >= top && x + w <= left + width && y + h <= top + height
  }

  /** Use the player box when available; otherwise use the user's static rect. */
  function resolvedCaptureRect(size = agentState.dimension) {
    const fallback = resolveCaptureRect({ rectString: String(readOption(config, 'captureRect', '')).trim(),
      size, anchor: captureRectState.anchor })
    const dynamic = activeVideoRect(size)
    if (dynamic) return { rect: dynamic, anchor: fallback.anchor, status: 'active',
      note: '播放器自动裁剪 ' + dynamic.join(',') }
    return fallback
  }

  /** Remove companion-authored messages that are still waiting in the inbox. */
  function removeQueuedCompanionMessages() {
    const inbox = watcher.notifyAgent?.inbox
    if (typeof inbox?.remove !== 'function' || !Array.isArray(inbox.nextTurn)) return 0
    let removed = 0
    for (const message of [...inbox.nextTurn]) {
      if (message?.source?.kind !== 'game-companion') continue
      try {
        inbox.remove(message.id)
        pendingDeliveries.drop(message.id)
        const segment = watchRecord.pending()
        if (segment?.messageId === message.id) cancelWatchSegment('removed-from-inbox')
        removed += 1
      } catch {
        /* already claimed by the driver */
      }
    }
    return removed
  }

  /**
   * A real player message wins over any automatic output that has not been
   * delivered yet: drop the waiting bubble, the notice batch and the queued
   * companion turns. Otherwise the player's answer competes with a stale wake
   * (2026-12-05: auto lines and player turns interleaved by up to a minute).
   */
  function dropPendingAutoWork(reason = 'player-message') {
    const dropped = petQueueFor().clear()
    const queued = removeQueuedCompanionMessages()
    stopNoticeQueue()
    pendingDeliveries.clear()
    activeDelivery = null
    if (dropped !== null || queued > 0) {
      void appendDecision({
        t: Date.now(),
        kind: 'player-interrupt',
        reason,
        droppedPet: dropped === null ? '' : String(dropped.text || '').slice(0, 60),
        droppedQueued: queued,
      })
    }
  }

  function clearCaptureInputs() {
    abortCloudAsrPoll()
    clueEvidenceScope = randomUUID()
    resetSilentReview()
    noiseFloor.reset()
    onlineSampler?.resetSource()
    lastLookAt = 0
    watcher.dataNoticeAt = 0
    watcher.lastImageWakeAt = 0
    watcher.notifyMisses = 0
    strictLookState = 'no-data'
    cancelWatchSegment('capture-source-changed')
    lastRecordedAt = Date.now()
    watcher.queue?.clear()
    watcher.frames = []
    watcher.lastSheet = null
    watcher.lastPath = ''
    watcher.lastFrameAt = 0
    watcher.flashWake.lastAt = 0
    watcher.flashWake.windowStart = 0
    watcher.flashWake.count = 0
    watcher.flashWake.lastConfirmedAt = 0
    watcher.lastText = ''
    watcher.textEvents = []
    watcher.seenLines.clear()
    watcher.mutedRepeats.clear()
    watcher.repeatCounts.clear()
    watcher.lastMotion = null
    watcher.lastAudioTag = ''
    watcher.audioEvents = []
    watcher.dshSpeechRecent = []
    watcher.linesSinceBanter = 0
    watcher.peakMotion = 0
    watcher.lastWakeAt = 0
    watcher.endingSeenAt = 0
    watcher.lastEndingWakeAt = 0
    watcher.lastEndingMarker = ''
    watcher.wrapUpPending = false
    watcher.wrapUpSent = false
    watcher.lastWakeScreen = ''
    watcher.lastWakeScreenAt = 0
    resetTextWakeState()
    watcher.recentScreenLines = []
    activeDelivery = null
    removeQueuedCompanionMessages()
    pendingDeliveries.clear()
    watcher.recentBanter = []
    setScene('dialogue', 0)
    watcher.segmentSeq = 0
    watcher.petSpeakBackoffUntil = 0
    watcher.lastPetSpeakAt = 0
    resetPetDelivery()
    scareGate.reset()
    sceneEvidence.reset()
    puzzleScope.reset()
    segmentTracker.reset()
    visualEvents.reset()
    cast.reset()
    nounTracker.reset()
    autoCharacterHits.clear()
    watcher.puzzle.lastPuzzleChangeAt = 0
    watcher.puzzle.lastPuzzleChangeSource = null
    watcher.puzzle.lastPlayerAskAt = 0
    watcher.puzzle.lastPlayerAskId = ''
    watcher.puzzle.scareReactionPending = false
    watcher.puzzle.lastConfirmedScareAt = 0
    watcher.puzzle.lastConfirmedScareReason = ''
    watcher.puzzle.lastNarrativeClueAt = 0
    watcher.puzzle.lastNoticeAt = 0
    watcher.puzzle.scareUntil = 0
    watcher.puzzle.tension = 0
    stopNoticeQueue()
    petQueueFor().clear()
    factTracker.clear({ newRun: false })
  }

  function noteCapture(meta) {
    if (!watcher.running) return
    const before = captureScope.snapshot()
    const { changed, state } = captureScope.update(meta)
    if (state.status === 'ok') {
      if (state.w > 0 && state.h > 0) agentState.dimension = { width: state.w, height: state.h }
      if (before.status !== 'ok') watcher.error = ''
    }
    if (!changed) return
    requestWindowAudioBinding(state)
    videoBoxState.pending = null
    videoBoxState.verified = false
    if (state.status === 'ok' && (agentState.hwnd !== state.hwnd || agentState.pid !== state.pid
      || agentState.title !== state.title)) resetVideoBox()
    resetSubtitleOcr()
    clearCaptureInputs()
    if (state.status !== 'ok') {
      // No usable source right now: drop this frame's inputs and keep automatic
      // lines quiet until a sample verifies again. This is a retry, not a pause.
      setScene('external-ui', Date.now() + 5_000, state.reason || 'capture-failed')
    }
    const logKey = [state.status, state.reason, state.hwnd, state.pid, state.title].join('|')
    if (logKey !== captureLogKey) {
      captureLogKey = logKey
      void appendDecision({ t: Date.now(), kind: 'capture-source', gate: 'capture-provenance', ...state })
    }
    if (state.status === 'ok' && state.mode === 'window') {
      const nextVideoPartition = memoryByVideoTitle() ? videoPartitionFromTitle(state.title) : ''
      const changedTarget = agentState.hwnd !== state.hwnd || agentState.pid !== state.pid
        || (nextVideoPartition !== '' && nextVideoPartition !== videoPartitionFromTitle(agentState.title))
      agentState.hwnd = state.hwnd
      agentState.pid = state.pid
      if (changedTarget) {
        factTracker.clear()
        // The configured numbers did not change, so the measurement reference
        // must not either: a pixel rect is rescaled from it, and a fraction
        // ignores it. Re-anchoring here would silently apply old numbers to a
        // differently sized window after a retitle.
        hudAnchor = null
        const oldTitle = agentState.title
        agentState.title = state.title
        if (nextVideoPartition !== '') videoPartitionFrozen = nextVideoPartition
        evidence.clear()
        resetMemoryScopedState(oldTitle, state.title, 'verified-target')
      } else {
        agentState.title = state.title
        if (nextVideoPartition !== '') videoPartitionFrozen = nextVideoPartition
        if (!puzzleLoaded) queuePuzzleLoad()
      }
    } else if (state.status === 'ok' && before.status !== 'ok' && !puzzleLoaded) {
      queuePuzzleLoad()
    }
  }

  const captureRectState = { anchor: null, status: 'off', note: '', loggedNote: '' }

  /** Drop the measurement reference: the configured rect itself changed. */
  function resetCaptureRectAnchor() {
    captureRectState.anchor = null
    captureRectState.status = 'off'
    captureRectState.note = ''
    captureRectState.loggedNote = ''
  }

  /**
   * Record a resolved crop state, logging the first rescale of a size change.
   *
   * The note changes only when the window size (or a failure) changes, so the
   * log gets one line per resize instead of one per frame. Fractions produce no
   * note and therefore never log.
   */
  function noteCaptureRect(resolved) {
    captureRectState.anchor = resolved.anchor
    captureRectState.status = resolved.status
    captureRectState.note = resolved.note
    if (resolved.scaled !== true || resolved.note === captureRectState.loggedNote) return
    captureRectState.loggedNote = resolved.note
    void appendDecision({
      t: Date.now(),
      kind: 'capture-rect',
      action: 'rescaled',
      anchor: resolved.anchor,
      size: agentState.dimension,
      rect: resolved.rect,
    })
  }

  /** Save the agent's newest frame into the frames directory. */
  async function saveFromAgent(agent, maxWidth, sampleId, local = null) {
    const dir = framesDir()
    const stamp = new Date().toISOString().replace(/[:.]/g, '-')
    const path = join(dir, `frame-${stamp}-${randomUUID().slice(0, 8)}.png`)
    await mkdir(dir, { recursive: true })
    const dimension = local ? local.dimension : agentState.dimension
    const size = dimension && dimension.width > 0 && dimension.height > 0
      ? { width: dimension.width, height: dimension.height }
      : null
    const resolved = local ? resolveCaptureRect({ size }) : resolvedCaptureRect(size)
    if (!local) noteCaptureRect(resolved)
    const saved = resolved.rect === null
      ? await agent.save(path, maxWidth, autoCropOption(), { sampleId })
      : await agent.save(path, maxWidth, false, { rect: resolved.rect, sampleId })
    if (!saved || saved.ok !== true) throw new Error('capture agent could not save the frame')
    return { path, bytes: saved.bytes, content: saved.content, width: saved.w, height: saved.h, capture: saved }
  }

  /** Compare text ignoring punctuation, spaces, and symbols. */
  function normalizeForCompare(text) {
    return String(text).replace(/[\s\p{P}\p{S}]/gu, '')
  }

  /** Character-bigram Jaccard similarity, robust to dropped characters. */
  function textSimilarity(left, right) {
    const a = normalizeForCompare(left)
    const b = normalizeForCompare(right)
    if (a.length === 0 || b.length === 0) return 0
    if (a === b) return 1
    if (a.length < 2 || b.length < 2) return 0
    const grams = (value) => {
      const set = new Set()
      for (let index = 0; index + 1 < value.length; index += 1) set.add(value.slice(index, index + 2))
      return set
    }
    const leftGrams = grams(a)
    const rightGrams = grams(b)
    let shared = 0
    for (const gram of leftGrams) if (rightGrams.has(gram)) shared += 1
    return (2 * shared) / (leftGrams.size + rightGrams.size)
  }

  /**
   * Fuse speech transcripts with on-screen subtitles for the same time window.
   * When both describe the same line, the subtitle wins (OCR reads crisp text);
   * when they differ, the subtitle is probably unrelated page text and the
   * transcript is kept. `ocrEvents` are {at, text}; `asrEvents` are {t, durSec, text}.
   */
  function fuseSpeechWithSubtitles(asrEvents, ocrEvents, options = {}) {
    const threshold = typeof options.threshold === 'number' ? options.threshold : 0.45
    const lookaheadMs = typeof options.lookaheadMs === 'number' ? options.lookaheadMs : 1500
    const reuseGuardMs = typeof options.reuseGuardMs === 'number' ? options.reuseGuardMs : 8000
    const usedAt = new Map()
    return asrEvents.map((event) => {
      const start = Number(event.t) || 0
      const duration = Math.max(0, Number(event.durSec) || 0) * 1000
      const candidates = ocrEvents.filter((subtitle) => {
        const at = Number(subtitle.at) || 0
        return at >= start - 1000 && at <= start + duration + lookaheadMs
      })
      let best = null
      let bestScore = 0
      for (const subtitle of candidates) {
        const score = textSimilarity(event.text, subtitle.text)
        if (score > bestScore) {
          bestScore = score
          best = subtitle
        }
      }
      const reusedRecently = best !== null
        && usedAt.has(best.at)
        && start - usedAt.get(best.at) < reuseGuardMs
      if (best !== null && bestScore >= threshold && !reusedRecently) {
        usedAt.set(best.at, start)
        const rest = { ...event }
        delete rest.lowConfidence
        return {
          ...rest,
          text: best.text,
          source: 'ocr',
          similarity: Number(bestScore.toFixed(3)),
          asrText: event.text,
        }
      }
      return { ...event, source: 'asr', ...(best !== null ? { similarity: Number(bestScore.toFixed(3)) } : {}) }
    })
  }

  // ---- picture text: line-level de-duplication ---------------------------
  // Format-only noise that can never be a dialogue line. Word lists were tried
  // and abandoned upstream: OCR mangles watermarks (bilibili -> LiliLili), so a
  // list cannot keep up. What does work is the repeat counter below.
  // The same filters the bench measures live in lib/text-filters.js, so a
  // regression there shows up as a bench number instead of a bad subtitle.
  const isNoiseLine = isFormatNoise
  const cjkCount = (text) => (String(text).match(/[\u4e00-\u9fff]/g) || []).length

  /**
   * Turn one OCR result's lines into events, one line at a time.
   *
   * Why line level: joining a whole band into one string makes every frame look
   * different (watermark + subtitle), so nothing can ever be de-duplicated. Per
   * line, a near-identical reading merges into one key, repeats are silenced,
   * and a line that is still on screen is not reported twice.
   *
   * @returns {string[]} the lines actually accepted, oldest first
   */
  function recordOcrLines(lines, at, label = 'band', frame = '', insideVideo = false, reviewInsideVideo = insideVideo, options = {}) {
    if (!captureValid()) return []
    if (hasClueHostChrome(lines)) {
      if (puzzleMode()) noteSuppress('ocr', 'host-chrome')
      if (typeof options.onReject === 'function') options.onReject('host-chrome')
      return []
    }
    const accepted = []
    // A generative transcription is useful dialogue context, not a pixel-level
    // measurement or corroboration for clues, speaker identity, or ASR fusion.
    const generated = isGeneratedOcr(label)
    // Frame modes key a line by text *and* position, so the same word in two
    // places is two lines; the band pipeline keeps its historical text-only key.
    const positionAware = options.positionAware === true
    // Frame modes usually arrive already filtered by createSceneDedupe(): a line
    // that is new or came back should be recorded even when it was said two
    // seconds ago, so the historical 4 s guard becomes configurable.
    const emitGapMs = Number.isFinite(Number(options.emitGapMs)) ? Math.max(0, Number(options.emitGapMs)) : 4000
    const reject = typeof options.onReject === 'function' ? options.onReject : null
    for (const raw of lines) {
      const text = normalizeText(String(raw && raw.text !== undefined ? raw.text : '')).trim().slice(0, 200)
      if (text.length < 2) { if (reject) reject('short'); continue }
      if (dropSelfEcho(text, at, 'ocr')) { if (reject) reject('self-echo'); continue }
      const origin = clueEvidenceOrigin(reviewInsideVideo)
      if (clueSourceNoise({ ...origin, source: 'ocr', region: label, text })) { if (reject) reject('clue-noise'); continue }
      const eligibility = clueEligibility(text, { ...origin, source: 'ocr', region: label })
      if (['host-chrome', 'window-title', 'player-chrome'].includes(eligibility.reason)) { if (reject) reject(eligibility.reason); continue }
      // Puzzle overlay: a pure clue line is *copied* to the clue channel and then
      // falls through to the historical filters untouched. `2413` is still
      // format noise for the subtitle channel, exactly as before; it is only the
      // copy that survives, so the watch input stays byte-identical.
      if (!generated && puzzleMode() && (isClueLine(text) || eligibility.clues.some((clue) => clue.kind === 'date' && clue.value === text))) {
        recordClueLine(text, at, label, typeof raw.score === 'number' ? raw.score : 0, { frame, eligibility, insideVideo, reviewInsideVideo })
      }
      // World model: a known room name in the line is evidence for "here". This
      // is additive and gated; it never changes the subtitle verdict.
      if (!generated && puzzleMode()) noteWorldObservation(text, at)
      if (isNoiseLine(text) || isChromeLine(text) || isHostUi(text)) { if (reject) reject('noise'); continue }
      const keyText = normalizeForCompare(text)
      if (keyText.length === 0) { if (reject) reject('empty-key'); continue }
      const bucket = positionAware ? positionBucket(raw && raw.box ? raw.box : null) : ''
      const key = positionAware ? keyText + '\u0001' + bucket : keyText

      // Merge near-identical variants ('你好' vs '你妤') into one key so they do
      // not each count as a fresh line.
      let useKey = key
      for (const [known, state] of watcher.seenLines) {
        // Frame-mode keys only merge inside their own cell; band-mode entries are
        // isolated from frame-mode entries when the player switches modes live.
        if (positionAware ? state.bucket !== bucket : state.bucket !== undefined) continue
        const knownText = state.text !== undefined ? state.text : known
        if (Math.abs(knownText.length - keyText.length) > 8) continue
        if (textSimilarity(knownText, keyText) >= 0.82) {
          useKey = known
          state.hits += 1
          state.lastAt = at
          break
        }
      }
      let state = watcher.seenLines.get(useKey)
      if (state === undefined) {
        state = { hits: 1, firstAt: at, lastAt: at, emittedAt: 0, text: keyText, ...(positionAware ? { bucket } : {}) }
        watcher.seenLines.set(useKey, state)
      }
      if (watcher.mutedRepeats.has(useKey)) { if (reject) reject('muted-repeat'); continue }
      // A watermark or a fixed UI label shows up pass after pass with no CJK to
      // speak of. Dialogue almost never repeats three times in a row.
      if (state.hits >= muteAfter() && cjkCount(text) < 2) {
        watcher.mutedRepeats.add(useKey)
        if (reject) reject('muted-repeat')
        continue
      }
      // Still the same line on screen: already reported, do not repeat it.
      if (state.emittedAt > 0 && at - state.emittedAt < emitGapMs) { if (reject) reject('same-line'); continue }
      state.emittedAt = at

      watcher.lastText = text
      const event = { text, at, band: label, hits: state.hits }
      // In puzzle mode a subtitle line is evidence too: "the game said X at
      // 14:02" must be checkable against a frame, exactly like a clue.
      const lineEvidence = frame && !generated ? noteEvidence({
        ...origin,
        t: at,
        source: 'ocr',
        frame,
        region: label,
        text,
        score: typeof raw.score === 'number' ? raw.score : 0,
        kind: 'line',
      }) : ''
      if (lineEvidence !== '') {
        event.evId = lineEvidence
        cast.observe({ text, at, evId: lineEvidence })
        maybeRecordNarrativeClue(text, lineEvidence, at, 'ocr')
      }
      if (watcher.queue !== null) watcher.queue.add('ocr', event)
      watcher.textEvents.push({ at, text, ...(generated ? { band: label } : {}) })
      if (watcher.textEvents.length > keepTextEvents()) watcher.textEvents.shift()
      accepted.push(text)
      if (generated) {
        // Retain the line for the timeline/companion, but do not persist facts,
        // infer scene state, or drive text wakes from uncorroborated decoding.
        noteDialogueLine(text)
        continue
      }
      noteScreenLine(text, at)
      noteSceneText(text, at)
      noteDialogueLine(text)
      noteCandidateText(text, 'ocr')
      noteTextForWake(text, at, 'ocr', {
        confidence: typeof raw.score === 'number' && raw.score > 0 ? raw.score : 1,
        evId: lineEvidence,
        frame,
        reviewInsideVideo,
      })
      if (!isCreditsText(text) && !isMenuText(text)) void maybeAutoCharacters(text)
    }
    // Keep the de-dupe table bounded; long sessions would otherwise grow it.
    if (watcher.seenLines.size > 400) {
      const cutoff = at - 120_000
      for (const [key, state] of watcher.seenLines) {
        if (state.emittedAt > 0 && state.lastAt < cutoff) watcher.seenLines.delete(key)
      }
    }
    return accepted
  }

  /**
   * Note a possible scare as a candidate.
   *
   * 2026-12-05 review: a visual `flash` used to write the mute window and fire a
   * scared line immediately. The retained frames show black narration, save
   * menus and ordinary dialogue behind those flashes, while a real face cut was
   * suppressed. The gate below decides whether the signal is allowed to become a
   * scare; a candidate that is merely `insufficient` has no side effect at all.
   *
   * @param {number} at epoch ms
   * @param {string} reason 'flash' | 'sound' | 'speech' | 'scene'
   * @param {object} [options]
   * @returns {object|null} the gate decision
   */
  function noteScareSignal(at, reason, options = {}) {
    if (!puzzleMode()) return null
    const frameAt = Number(watcher.lastFrameAt) || 0
    const frameAge = frameAt > 0 ? Math.abs(Number(at) - frameAt) : null
    // An expired scene policy is just narrative again: a stale "menu" must not
    // reject scares for the rest of the session.
    const sceneKind = watcher.scene.until > Number(at) ? watcher.scene.kind : 'narrative'
    const decision = scareGate.observe({
      at,
      kind: reason,
      sceneKind,
      trustedAudio: observedAudioTrusted(),
      soundIsScare: options.soundIsScare === true,
      speechIsScare: options.speechIsScare === true,
      hasFrame: frameAge !== null && frameAge <= SCARE_FRAME_WINDOW_MS,
      frameAgeMs: frameAge,
      segmentSeq: watcher.segmentSeq,
    })
    void appendDecision({
      t: Date.now(),
      kind: 'scare-candidate',
      candidateId: decision.candidateId,
      status: decision.status,
      trigger: reason,
      reason: decision.reason,
      observedAt: at,
      scene: sceneKind,
      hasFrame: decision.hasFrame,
      trustedAudio: decision.trustedAudio,
      frameAgeMs: decision.frameAgeMs,
    })
    if (decision.status !== 'confirmed') {
      // The gate will not confirm a visual-only flash, and it must not (a false
      // confirmation mutes the companion). But "the screen just flashed" is
      // still an event the player asked us to look at, so it gets its own
      // low-key channel: one short look, its own budget, no mute window.
      if (reason === 'flash' && decision.reason === 'visual-only') void flashWake(at, decision)
      return decision
    }
    noteScare(watcher.puzzle, at, { sec: puzzleScareMuteSec(), reason: decision.reason })
    watcher.flashWake.lastConfirmedAt = at
    watcher.puzzle.lastConfirmedScareAt = at
    watcher.puzzle.lastConfirmedScareReason = decision.reason
    scheduleScareReaction(at, reason, decision.reason, decision.candidateId)
    return decision
  }

  /** May a model `（吓）` tag play an animation right now (a confirmed scare)? */
  function scareTagAllowed(at = Date.now()) {
    return scareGate.tagAllowed(at, undefined, { segmentSeq: watcher.segmentSeq })
  }

  /**
   * Wake the model on a flash the gate refused to confirm.
   *
   * Deliberately separate from the scare path: no mute window, no `（吓）` tag,
   * its own gap and per-10-minute budget, and it never competes with a confirmed
   * scare that just fired. Every refusal is logged so a quiet flash is explainable.
   */
  async function flashWake(at, decision) {
    if (!flashWakeEnabled()) return
    const now = Date.now()
    const state = watcher.flashWake
    if (state.lastConfirmedAt > 0 && now - state.lastConfirmedAt < 8_000) {
      void appendDecision({ t: now, kind: 'flash-wake', status: 'suppressed', reason: 'scare-just-fired', candidateId: decision.candidateId })
      return
    }
    if (state.lastAt > 0 && now - state.lastAt < flashWakeGapSec() * 1000) {
      void appendDecision({ t: now, kind: 'flash-wake', status: 'suppressed', reason: 'gap', candidateId: decision.candidateId })
      return
    }
    if (now - state.windowStart > 600_000) { state.windowStart = now; state.count = 0 }
    const cap = flashWakeMaxPer10Min()
    if (cap > 0 && state.count >= cap) {
      void appendDecision({ t: now, kind: 'flash-wake', status: 'suppressed', reason: 'cap', candidateId: decision.candidateId })
      return
    }
    if (isScareMutedNow(now)) {
      void appendDecision({ t: now, kind: 'flash-wake', status: 'suppressed', reason: 'scare-mute', candidateId: decision.candidateId })
      return
    }
    const sceneKind = currentScene(now)
    if (sceneKind === 'credits' || sceneKind === 'menu' || sceneKind === 'external') {
      void appendDecision({ t: now, kind: 'flash-wake', status: 'suppressed', reason: 'scene:' + sceneKind, candidateId: decision.candidateId })
      return
    }
    const text = buildFlashWakeText({ hint: '' })
    // The flash frame itself is the point: the newest saved frame is the flash,
    // not the scene before or after it.
    const newest = watcher.frames.length > 0 ? watcher.frames[watcher.frames.length - 1] : null
    const frameAt = Number(newest?.at) || (Number(watcher.lastFrameAt) || 0)
    const frame = newest !== null && Math.abs(now - frameAt) <= 3_000 ? String(newest.path || '') : ''
    state.lastAt = now
    state.count += 1
    const bookkeeping = () => {
      watcher.notifyAt = now
      watcher.notifyCount += 1
      void appendDecision({
        t: Date.now(),
        kind: 'flash-wake',
        status: 'sent',
        candidateId: decision.candidateId,
        scene: sceneKind,
        withImage: frame !== '',
        count10m: state.count,
      })
    }
    if (shadowMode()) {
      void appendDecision({ t: now, kind: 'flash-wake', status: 'shadow', candidateId: decision.candidateId })
      return
    }
    const options = { withSilentReview: false, ...(frame !== '' ? { withImage: true, framePath: frame } : {}) }
    try {
      if (puzzleMode()) requestNotice({ kind: 'flash-wake', text, options: { ...options, token: captureToken() }, onSent: bookkeeping })
      else if (await sendNotice(text, options)) bookkeeping()
    } catch (error) {
      void appendDecision({ t: Date.now(), kind: 'flash-wake', status: 'error', reason: error instanceof Error ? error.message.slice(0, 80) : String(error) })
    }
  }

  /** Is the companion inside a scare window right now (puzzle mode only)? */
  function isScareMutedNow(at = Date.now()) {
    return puzzleMode() && isScareMuted(watcher.puzzle, at)
  }

  /** Schedule the one optional scared line + action after a confirmed scare. */
  function scheduleScareReaction(at, trigger, reason, candidateId = '') {
    if (!puzzleScareReaction()) return
    const decision = scareReactionAllowed({
      enabled: true,
      now: at,
      lastAt: watcher.puzzle.lastScareReactionAt,
      pending: watcher.puzzle.scareReactionPending,
    })
    if (!decision.allowed) {
      if (decision.reason !== 'disabled') {
        void appendDecision({ t: Date.now(), kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: decision.reason })
      }
      return
    }
    if (petBackendKind() === 'off') {
      void appendDecision({ t: Date.now(), kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'pet-off' })
      return
    }
    watcher.puzzle.lastScareReactionAt = at
    watcher.puzzle.scareReactionPending = true
    watcher.puzzle.scareReactionSeq += 1
    const seq = watcher.puzzle.scareReactionSeq
    const token = captureToken()
    const handle = setTimeout(() => {
      loopTimers.delete(handle)
      if (!captureValid(token)) return
      watcher.puzzle.scareReactionPending = false
      detach(deliverScareReaction(at, trigger, seq, token, candidateId), 'scare-reaction')
    }, decision.delayMs)
    if (typeof handle.unref === 'function') handle.unref()
    loopTimers.add(handle)
  }

  /** Deliver one immediate scare reaction; normal scare mute still owns every other outlet. */
  async function deliverScareReaction(at, trigger, seq, token, candidateId = '') {
    const now = Date.now()
    if (!captureValid(token) || (banterMode() === 'facts' && banterShadow())) return
    if (!puzzleMode()) {
      void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'mode-off' })
      return
    }
    if (!puzzleScareReaction()) {
      void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'disabled' })
      return
    }
    if (petBackendKind() === 'off') {
      void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'pet-off' })
      return
    }
    if (watcher.puzzle.lastPlayerAskAt > 0 && now - watcher.puzzle.lastPlayerAskAt < 5_000) {
      void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'player-ask' })
      return
    }
    const queue = petQueueFor().state(now)
    if (queue.showing || queue.pending !== null) {
      void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'pet-busy' })
      return
    }
    // Model first: a canned line cannot see what just happened. The canned pool
    // stays as a fallback for the case where no reply lands in time (the pet is
    // the one outlet allowed to speak during the mute window, so silence there
    // reads as a broken companion rather than as restraint).
    if (scareWakeEnabled() && !shadowMode()) {
      const text = buildScareWakeText({ trigger, soundTags: String(watcher.lastAudioTag || '') })
      if (puzzleSpoilerGuard() && vault.size() > 0 && vault.leaks(text).leak) {
        void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'spoiler' })
        return
      }
      const before = String(watcher.petLastText || '')
      const since = Date.now()
      let settled = false
      const fallbackSec = scareWakeFallbackSec()
      const fallback = fallbackSec > 0
        ? setTimeout(() => {
          loopTimers.delete(fallbackHandle)
          if (settled) return
          settled = true
          // Did the model answer? A changed pet line means it did, and the canned
          // line would then be a second, dumber reaction to the same scare.
          const answered = String(watcher.petLastText || '') !== before
          if (answered) {
            void appendDecision({ t: Date.now(), kind: 'scare-reaction', candidateId, status: 'wake-answered', trigger, delayMs: Date.now() - since })
            return
          }
          detach(deliverCannedScareReaction(at, trigger, seq, token, candidateId, 'fallback'), 'scare-reaction')
        }, fallbackSec * 1000)
        : null
      const fallbackHandle = fallback
      if (fallback !== null && typeof fallback.unref === 'function') fallback.unref()
      if (fallback !== null) loopTimers.add(fallback)
      const options = { withSilentReview: false, token }
      const sent = puzzleMode()
        ? (requestNotice({ kind: 'scare-wake', text, options, onSent: () => {
          watcher.notifyAt = Date.now()
          watcher.notifyCount += 1
          void appendDecision({ t: Date.now(), kind: 'scare-reaction', candidateId, status: 'wake-sent', trigger, delayMs: Date.now() - since })
        } }), true)
        : await sendNotice(text, options)
      if (sent === false) {
        if (fallback !== null) { clearTimeout(fallback); loopTimers.delete(fallback) }
        settled = true
        void appendDecision({ t: Date.now(), kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'wake-send-failed' })
        return
      }
      watcher.puzzle.lastScareReactionAt = at
      return
    }
    await deliverCannedScareReaction(at, trigger, seq, token, candidateId, 'canned')
  }

  /** The canned scared line: legacy path, and the fallback when no wake lands. */
  async function deliverCannedScareReaction(at, trigger, seq, token, candidateId = '', mode = 'canned') {
    const now = Date.now()
    if (!captureValid(token) || !puzzleMode() || !puzzleScareReaction()) return
    if (petBackendKind() === 'off') return
    const line = pickScareReactionLine(trigger, seq, watcher.petLastText)
    if (shadowMode()) {
      void appendDecision({ t: now, kind: 'scare-shadow', candidateId, trigger, text: line })
      return
    }
    if (puzzleSpoilerGuard() && vault.size() > 0 && vault.leaks(line).leak) {
      void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'spoiler' })
      return
    }
    // dsh-pet plays the tag as an animation; fish-withu translates it into her
    // `surprised` emotion plus a 〔＞＜〕 cue and therefore follows its own switch
    // rather than 「配合动作」.
    const scareAnimation = (petBackendKind() === 'dsh-pet' && petAnimations())
      || (petBackendKind() === 'fish-withu' && fishWithUScriptEnabled())
    const anim = scareAnimation ? TAG_ANIMATIONS.吓 : null
    const sent = await petSay(line, null, { animation: anim, limit: PET_LINE_CAP, priority: 4, ttlMs: 4_000 })
    if (!sent) {
      void appendDecision({ t: now, kind: 'scare-reaction', candidateId, status: 'suppressed', trigger, reason: 'pet-send-failed' })
      return
    }
    watcher.lastBanterChars = graphemeLength(line)
    scheduleNextBanterGap(currentScene())
    watcher.recentBanter.push(line)
    while (watcher.recentBanter.length > 5) watcher.recentBanter.shift()
    void appendDecision({
      t: Date.now(),
      kind: 'scare-reaction',
      candidateId,
      status: mode === 'fallback' ? 'fallback-sent' : 'sent',
      trigger,
      text: line,
      marker: 'fish',
      anim,
      delayMs: Math.max(0, Date.now() - at),
    })
  }

  /**
   * Put one puzzle line on the clue channel.
   *
   * Deliberately does *not* touch the dialogue stream: no `textEvents`, no
   * `noteDialogueLine`, no candidate-noun feed, no auto-character. A clue is not
   * something the game said; it is something the player has to read.
   *
   * @param {string} text the whole line, already normalized
   * @param {number} at epoch ms
   * @param {string} [label] where it was read ('band', 'full', 'clue', …)
   * @param {number} [score] OCR confidence when the engine reported one
   * @param {object} [options]
   * @param {string} [options.frame] frame path to cite (defaults to the newest frame)
   */
  function recordClueLine(text, at, label = 'band', score = 0, options = {}) {
    if (!captureValid() || !puzzleLoaded || !canUseObservedMemory() || !options.frame) return
    const origin = clueEvidenceOrigin(options.insideVideo || options.reviewInsideVideo)
    if (clueSourceNoise({ ...origin, source: 'ocr', region: label, text })) return
    const verdict = options.eligibility || clueEligibility(text, { ...origin, source: 'scan', region: label })
    if (!verdict.eligible) return
    // In an unverified browser crop a bare meter, counter or URL fragment is
    // ambiguous. Keep labeled readings (e.g. 门牌 117) for review.
    const unverifiedCounter = !shortNumberNoticeAllowed(text, { region: label, processName: origin.processName,
      insideVideo: origin.insideVideo === true, includeThreeDigits: true })
    const extracted = unverifiedCounter ? verdict.clues.filter((clue) => clue.kind !== 'number') : verdict.clues
    // One evidence entry per line: the clue values share the same moment and the
    // same frame, and an id per value would triple the log for one observation.
    const evidenceEntry = evidence.add({
      ...origin,
      t: at,
      source: 'ocr',
      frame: options.frame,
      region: label,
      text,
      score,
      kind: 'clue',
    })
    void appendEvidenceLog(evidenceEntry)
    if (verdict.clues.length > 0 && (extracted.length === 0 || !confirmOcrClue({ ...origin, region: label, text, frame: options.frame, at, score }))) {
      // Keep the candidate inspectable, but don't give it a clue digest,
      // a puzzle event, or an automatic clue wake before confirmation.
      pinEvidenceFrame(evidenceEntry.evId, at)
      return
    }
    if (extracted.length === 0 && verdict.reason === 'narrative') {
      maybeRecordNarrativeClue(text, evidenceEntry.evId, at, 'ocr')
    }
    const clues = []
    for (const clue of extracted) {
      watcher.puzzle.clueSeq += 1
      clues.push({
        clueId: 'c' + String(watcher.puzzle.clueSeq).padStart(4, '0'),
        evId: evidenceEntry.evId,
        kind: clue.kind,
        value: clue.value,
        text,
        at,
        band: label,
        score,
      })
    }
    if (clues.length > 0) {
      pinEvidenceFrame(evidenceEntry.evId, at)
      watcher.puzzle.clues.push(...clues)
      // Keep the session ring bounded; the digest only shows the newest anyway.
      if (watcher.puzzle.clues.length > 200) {
        watcher.puzzle.clues.splice(0, watcher.puzzle.clues.length - 200)
      }
      // Persist into the game's clue table as an observation (it cites evidence).
      // Duplicates merge, so a clue that stays on screen is one row, not fifty.
      let added = false
      for (const clue of clues) {
        const merged = upsertClue(puzzleState.clues, {
          kind: clue.kind,
          value: clue.value,
          evidence: [clue.evId],
          evidenceScope: clueEvidenceScope,
          layer: 'observation',
        }, at)
        puzzleState.clues = merged.clues
        if (merged.created) added = true
      }
      if (added) void savePuzzleState('clue-observed')
      else refreshPuzzleDigest()
    }
    watcher.puzzle.lastClueAt = at
    // The clue channel has its own de-dupe: it must not borrow the subtitle
    // channel's seenLines/muteAfter, which would let it change watch behaviour.
    const clueKey = clues.map((clue) => clue.kind + ':' + clue.value).join('|')
    if (clueKey !== '') {
      const previous = watcher.puzzle.seenClues.get(clueKey)
      if (previous !== undefined && at - previous < CLUE_REPEAT_WINDOW_MS) return
      watcher.puzzle.seenClues.set(clueKey, at)
      // Only a fresh observation counts as a puzzle event for `defer`; otherwise
      // a clue that stays on screen would keep banter muted indefinitely.
      watcher.puzzle.lastPuzzleChangeAt = at
      watcher.puzzle.lastPuzzleChangeSource = { kind: 'structured', evId: evidenceEntry.evId }
      if (watcher.puzzle.seenClues.size > 200) {
        for (const [key, stamp] of watcher.puzzle.seenClues) {
          if (at - stamp > CLUE_REPEAT_WINDOW_MS * 4) watcher.puzzle.seenClues.delete(key)
        }
      }
    }
    if (watcher.queue !== null) {
      watcher.queue.add('clue', {
        text,
        at,
        band: label,
        evId: evidenceEntry.evId,
        clues: clues.map((clue) => ({ kind: clue.kind, value: clue.value })),
      })
    }
    // The clue scan is the main reader of story text in puzzle mode: a wall note
    // or a diary page has no structured clue value but is exactly what the player
    // should be told about while the picture stands still.
    noteTextForWake(text, at, 'clue', {
      confidence: typeof score === 'number' && score > 0 ? score : 1,
      evId: evidenceEntry.evId,
      frame: options.frame,
      insideVideo: options.insideVideo !== false,
      structured: clues.length > 0,
      reviewInsideVideo: options.reviewInsideVideo,
    })
    // A scanned wall note is still evidence even when it contains no clue value;
    // only an actual clue deserves a decision-log line and a notice.
    if (clues.length > 0) {
      void appendDecision({
        t: Date.now(),
        kind: 'clue',
        band: label,
        evId: evidenceEntry.evId,
        text: text.slice(0, 80),
        values: clues.map((clue) => clue.value).join('/').slice(0, 80),
      })
      maybePuzzleNotify(clues, options.insideVideo)
    }
  }

  /**
   * One gentle notice when a clue lands, and never a second one too soon.
   *
   * Puzzle mode is passive: no scene-change chatter, no banter. The single
   * exception is a new clue, because the player may genuinely not have noticed
   * it — and even that is rate-limited (default one per two minutes) and silenced
   * during a scare.
   *
   * @param {object[]} clues new clues
   * @param {string} text the source line
   */
  const NARRATIVE_CLUE_GAP_MS = 20_000

  /** Capture strong story facts as text clues without turning every line into one. */
  function maybeRecordNarrativeClue(text, evId, at, source) {
    if (!puzzleMode() || !puzzleLoaded || !captureValid() || !canUseObservedMemory() || evId === '' || isHostUi(text) || isChromeLine(text) || isCreditsText(text) || isMenuText(text)) return
    if (source === 'asr' && !observedAudioTrusted()) return
    const verdict = clueEligibility(text, { source, captureMode: watcher.settings?.mode, windowTitle: agentState.title })
    if (['host-chrome', 'window-title', 'player-chrome'].includes(verdict.reason)) return
    if (at - watcher.puzzle.lastNarrativeClueAt < NARRATIVE_CLUE_GAP_MS) return
    const found = extractNarrativeClues(text)
    if (found.length === 0) return
    pinEvidenceFrame(evId, at)
    const room = worldState.rooms.find((entry) => entry.roomId === worldState.here)
    const created = []
    for (const candidate of found) {
      const merged = upsertClue(puzzleState.clues, {
        kind: 'text',
        value: candidate.value,
        location: room ? room.name : '',
        evidence: [evId],
        evidenceScope: clueEvidenceScope,
        layer: 'observation',
      }, at)
      puzzleState.clues = merged.clues
      if (merged.created) created.push({ ...merged.clue, evId })
    }
    if (created.length === 0) return
    watcher.puzzle.lastNarrativeClueAt = at
    watcher.puzzle.lastPuzzleChangeAt = at
    watcher.puzzle.lastPuzzleChangeSource = { kind: 'narrative', evId }
    void savePuzzleState('narrative-clue')
    void appendDecision({
      t: Date.now(),
      kind: 'narrative-clue',
      source,
      evId,
      values: created.map((clue) => clue.value).join('/').slice(0, 160),
    })
    maybePuzzleNotify(created)
  }

  /** Record one suppressed watch action; nothing is ever dropped silently. */
  function noteSuppress(kind, reason) {
    watcher.puzzle.suppressed += 1
    const now = Date.now()
    const trigger = reason === 'policy:defer-puzzle' ? watcher.puzzle.lastPuzzleChangeSource : null
    const key = [captureToken(), kind, reason, trigger?.evId || ''].join(':')
    if (now - (suppressLog.get(key) ?? -Infinity) < 60_000) return
    if (suppressLog.size >= 80) suppressLog.delete(suppressLog.keys().next().value)
    suppressLog.set(key, now)
    void appendDecision({
      t: Date.now(),
      kind: 'puzzle-suppress',
      suppressed: String(kind || ''),
      reason: String(reason || ''),
      ...(trigger ? { trigger } : {}),
      wakePolicy: puzzleWakePolicy(),
      banterPolicy: puzzleBanterPolicy(),
    })
  }

  /**
   * Record that the player wrote to the companion themselves.
   *
   * The overlay uses this for `defer` (a joke right after the player asks a
   * question is noise) and for the notice ladder. Plugin-authored wake messages
   * carry `source.kind === 'game-companion'` and must not count as a player turn.
   *
   * @param {string} text the player's message, when available
   * @param {number} [at]
   */
  function notePlayerAsk(text, at = Date.now(), messageId = '') {
    if (reviewActive()) silentReview.deferUntil(Date.now() + 4_000)
    watcher.puzzle.lastPlayerAskAt = at
    watcher.puzzle.lastPlayerAskId = String(messageId || '')
    // A player who asks owns the moment: anything the companion was about to
    // say is now stale (2026-12-07: a queued line landed after the player asked).
    // Bumping the segment drops the queue exactly like a scene change does.
    watcher.segmentSeq += 1
    const interrupted = readOption(config, 'petInterruptOnAsk', true) === true ? interruptPetPlayback('player-ask') : false
    if (!interrupted && petBackendKind() !== 'off') {
      void appendDecision({ t: at, kind: 'playback-interrupt', reason: 'player-ask' })
    }
    puzzleScope.noteAsk({ messageId: watcher.puzzle.lastPlayerAskId, text: String(text || ''), at })
    void appendDecision({ t: at, kind: 'player-ask', chars: String(text || '').length, hasMessageId: watcher.puzzle.lastPlayerAskId !== '' })
  }

  /**
   * Queue one notice candidate and arbitrate the batch a moment later.
   *
   * Two channels can want to speak in the same second (a scene change woke the
   * companion while a clue landed). Sending both is what the modification plan
   * calls a double-notice; a short batch window is enough to pick one, and the
   * loser is logged as a suppression rather than silently dropped.
   *
   * @param {{kind: string, text: string, options?: object, onSent?: Function, meta?: object}} candidate
   */
  function requestNotice(candidate) {
    if (!puzzleMode() || !captureValid() || (banterMode() === 'facts' && banterShadow())) return false
    const entry = { ...candidate, options: { token: captureToken(), ...candidate.options }, at: Number(candidate.at) || Date.now() }
    watcher.puzzle.pendingNotice = entry
    pendingNotices.push(entry)
    if (noticeTimer === null) {
      noticeTimer = setTimeout(() => {
        noticeTimer = null
        detach(flushNotices(), 'notices')
      }, NOTICE_BATCH_MS)
      if (typeof noticeTimer.unref === 'function') noticeTimer.unref()
    }
    return true
  }

  /**
   * Run a background helper without letting a rejection escape.
   *
   * The Host treats an unhandled promise rejection as fatal: one thrown error
   * inside a fire-and-forget helper exits the whole app (observed 2026-12-05,
   * when a frame handler threw). Background work therefore always goes through
   * here; failures land in watcher.error and the decision log, and the next
   * frame / clue / beat simply tries again.
   *
   * @param {Promise<unknown>|unknown} task
   * @param {string} label which background job this was, for the log
   * @returns {Promise<unknown>}
   */
  function detach(task, label) {
    return Promise.resolve(task).catch((error) => {
      watcher.error = error instanceof Error ? error.message : String(error)
      void appendDecision({
        t: Date.now(),
        kind: 'background-error',
        label: String(label || ''),
        error: String(watcher.error).slice(0, 160),
      })
    })
  }

  /** Send the winner of the current batch, log every loser. */
  async function flushNotices() {
    const batch = pendingNotices.splice(0, pendingNotices.length)
    watcher.puzzle.pendingNotice = null
    if (batch.length === 0) return
    const { winner, dropped } = chooseNotice(batch)
    for (const item of dropped) noteSuppress(item.kind, item.reason || 'priority')
    if (!winner) return
    if (isScareMutedNow()) {
      noteSuppress(winner.kind, 'scare')
      return
    }
    const sent = await sendNotice(winner.text, { ...winner.options, puzzleOnly: winner.kind === 'puzzle-notice' })
    if (!sent) {
      noteSuppress(winner.kind, 'send-failed')
      return
    }
    watcher.puzzle.lastNoticeSentAt = Date.now()
    // A watch wake owns its own quota bookkeeping (its onSent runs the historical
    // path); only an overlay-originated notice consumes the shared counters here.
    if (puzzleShareQuota() && winner.kind !== 'wake') {
      watcher.notifyAt = Date.now()
      watcher.notifyCount += 1
    }
    if (typeof winner.onSent === 'function') winner.onSent()
  }

  function maybePuzzleNotify(clues, insideVideo = false) {
    if (!puzzleMode() || clues.length === 0) return
    if (!watcher.running) return
    const now = Date.now()
    if (isScareMutedNow(now)) {
      noteSuppress('puzzle-notice', 'scare')
      return
    }
    if (currentScene(now) === 'credits' || currentScene(now) === 'menu') {
      noteSuppress('puzzle-notice', 'scene:' + currentScene(now))
      return
    }
    if (inboxDepth().total >= 4) return
    let gapMs = puzzleNoticeGapSec() * 1000
    if (puzzleTensionQuiet() && watcher.puzzle.tension >= 0.7) gapMs *= 2
    if (gapMs > 0 && now - watcher.puzzle.lastNoticeAt < gapMs) return
    // Shared quota: a puzzle notice consumes the same gap as a watch wake.
    if (puzzleShareQuota() && watcher.notifyAt > 0 && now - watcher.notifyAt < notifyMinGapMs()) {
      noteSuppress('puzzle-notice', 'shared-gap')
      return
    }
    const values = clues.map((clue) => clue.value).slice(0, 4).join(' / ')
    if (!shortNumberNoticeAllowed(values, { region: clues[0].band, processName: captureScope.snapshot().proc, insideVideo })) {
      noteSuppress('puzzle-notice', 'short-number-ui-or-unverified')
      return
    }
    const evidenceIds = [...new Set(clues.map((clue) => clue.evId).filter(Boolean))]
    const digest = puzzleDigestCache !== '' ? puzzleDigestCache : ''
    const recent = watcher.puzzle.clues.slice(-6)
      .map((clue) => '[' + clockOf(clue.at) + '] ' + clue.value + '（' + clue.kind + '）')
      .join('；')
    const textOut = '[谜题]\n' + (digest || '最近线索：' + (recent || values))
      + (evidenceIds.length > 0 ? '\n证据：' + evidenceIds.join('、') + '（需要时用 game_evidence get 取帧核对）' : '')
      + '\n\n'
      + '[肥鱼实况·解谜] 画面/字幕里出现了线索：' + values + '。'
      + '不要直接给答案；如果它和正在解的机关有关，用一句话点出可以往哪个方向想。'
      + '（如果值得说，把这句话以 ' + PUZZLE_MARKER + ' 开头；没什么值得说的就只回「无」，不要加 ' + PUZZLE_MARKER + '。）'
    if (puzzleSpoilerGuard() && vault.size() > 0 && vault.leaks(textOut).leak) {
      // Defensive: the notice is built from clues, not answers, so this only fires
      // if a clue value happens to equal a sealed answer. Drop it rather than leak.
      void appendDecision({ t: Date.now(), kind: 'spoiler-block', outlet: 'notice', puzzleId: vault.leaks(textOut).puzzleId })
      return
    }
    const frame = evidenceIds.map((id) => evidence.get(id)).find((item) => item?.frame && item.source !== 'asr' && now >= item.t && now - item.t < PUZZLE_NOTICE_FRAME_MAX_AGE_MS)
    const frameIsFresh = Boolean(frame)
    const frameAge = frame ? now - frame.t : null
    const textWithImage = textOut + '\n' + VISUAL_ENTITY_CHECK + '\n（已附线索来源画面。）'
    requestNotice({
      kind: 'puzzle-notice',
      text: textOut,
      ...(frameIsFresh ? { options: { withImage: true, textWithImage, framePath: frame.frame, token: captureToken(), expiresAt: frame.t + PUZZLE_NOTICE_FRAME_MAX_AGE_MS } } : {}),
      meta: { values, evidenceIds, frameAttached: frameIsFresh, frameAgeMs: frameAge },
      onSent: () => {
        watcher.puzzle.lastNoticeAt = Date.now()
        void appendDecision({
          t: Date.now(),
          kind: 'puzzle-notice',
          values,
          chars: textOut.length,
          frameAttached: frameIsFresh,
          frameAgeMs: frameAge,
        })
      },
    })
  }

  /**
   * Tell the model that a puzzle just became solvable.
   *
   * The notification says "unique solution, sealed" and never the answer: the
   * model's job at this moment is to decide whether a hint is appropriate, not to
   * read the answer out.
   *
   * @param {object} puzzle
   */
  function notifyPuzzleSolvable(puzzle) {
    if (!puzzleMode() || !watcher.running) return
    const now = Date.now()
    if (isScareMutedNow(now)) {
      noteSuppress('puzzle-notice', 'scare')
      return
    }
    if (currentScene(now) === 'credits' || currentScene(now) === 'menu') {
      noteSuppress('puzzle-notice', 'scene:' + currentScene(now))
      return
    }
    const gapMs = puzzleNoticeGapSec() * 1000
    if (gapMs > 0 && now - watcher.puzzle.lastNoticeAt < gapMs) return
    const textOut = '[谜题]\n' + (puzzleDigestCache || '')
      + '\n\n[肥鱼实况·解谜] 谜题「' + puzzle.description + '」的约束现在有唯一解；答案已封存，不会出现在对话里。'
      + '不要说出答案；如果玩家在卡着，用一句 🧩 点一下该看哪条线索。'
      + '（如果值得说，把这句话以 ' + PUZZLE_MARKER + ' 开头；没什么值得说的就只回「无」，不要加 ' + PUZZLE_MARKER + '。）'
    if (puzzleSpoilerGuard() && vault.size() > 0 && vault.leaks(textOut).leak) {
      void appendDecision({ t: Date.now(), kind: 'spoiler-block', outlet: 'notice', puzzleId: puzzle.puzzleId })
      return
    }
    requestNotice({
      kind: 'puzzle-notice',
      text: textOut,
      onSent: () => {
        watcher.puzzle.lastNoticeAt = Date.now()
        void appendDecision({ t: Date.now(), kind: 'puzzle-solvable', puzzleId: puzzle.puzzleId, chars: textOut.length })
      },
    })
  }

  /**
   * Everything the companion noticed in the last N seconds, oldest first.
   */
  function recentSummary(seconds = 10) {
    const win = Math.max(1, Math.min(300, Math.round(Number(seconds) || 10)))
    const read = watcher.queue === null
      ? { events: [] }
      : watcher.queue.read({ lastSec: win, limit: 200 })
    const events = Array.isArray(read.events) ? read.events : []
    const clock = (event) => new Date(event.at).toTimeString().slice(0, 8)
    const motion = events.filter((event) => event.kind === 'motion')
    return {
      seconds: win,
      ocr: events.filter((event) => event.kind === 'ocr').slice(-20).map((event) => ({ clock: clock(event), at: Number(event.at) || 0, text: event.text, ...(isGeneratedOcr(event.band) ? { band: event.band } : {}) })),
      speech: events.filter((event) => event.kind === 'speech').slice(-20).map((event) => ({
        clock: clock(event),
        at: Number(event.at) || 0,
        text: event.text,
        // The same label the sidecar attached; without it every line reaching
        // the wake looked like game audio and the channel de-dupe was a no-op.
        ...(event.channel ? { channel: event.channel } : {}),
        ...(event.storyEligible === true ? { storyEligible: true } : {}),
        ...(event.emotion ? { emotion: event.emotion } : {}),
        ...(event.style ? { style: event.style } : {}),
        ...(Number.isFinite(Number(event.durSec)) ? { durSec: Number(event.durSec) } : {}),
        // The wake gate needs to know how sure the transcriber was. Dropping
        // these here made every line look equally trustworthy, so a 0.17
        // fragment and a 0.92 line were injected the same way.
        ...(Number.isFinite(Number(event.confidence)) ? { confidence: Number(event.confidence) } : {}),
        ...(event.lowConfidence ? { lowConfidence: true } : {}),
        ...(event.evId ? { evId: event.evId } : {}),
      })),
      // Text appearing is a motion event too, but counting it as "the picture
      // changed" is what made a quiet dialogue scene look busy.
      motionCount: motion.filter((event) => event.change !== 'overlay').length,
      overlayCount: motion.filter((event) => event.change === 'overlay').length,
      cuts: motion.filter((event) => event.change === 'cut').length,
    }
  }

  /**
   * Capture the dialogue band now and keep it for the next batch.
   *
   * One OCR call costs a fixed second or two regardless of image height, while a
   * subtitle lives for ~2.6 s; stacking three moments into one call is the only
   * way to read all of them without paying three times.
   */
  async function captureBand(agent, token, { keep = true } = {}) {
    const dir = framesDir()
    await mkdir(dir, { recursive: true })
    const path = join(dir, `ocr-band-${Date.now()}-${Math.random().toString(16).slice(2, 6)}.png`)
    const options = bandOptions()
    const insideVideo = isInsideVideoRect(options.rect)
    const reviewInsideVideo = reviewOcrRegion(options.rect, insideVideo)
    const band = await agent.saveBand(path, options)
    if (!captureAccepted(band, token) || band.ok !== true) {
      if (band?.ok) await rm(path, { force: true }).catch(() => {})
      return null
    }
    const captured = { path, at: band.sampledAt, capture: band, insideVideo, reviewInsideVideo }
    if (!keep) return captured
    watcher.ocrBands.push(captured)
    while (watcher.ocrBands.length > keepOcrBands()) {
      const dropped = watcher.ocrBands.shift()
      if (!watcher.pinnedFrames.has(dropped.path)) await rm(dropped.path, { force: true }).catch(() => {})
    }
    return captured
  }

  /** Delete the temporary OCR band images this instance wrote to the frames dir. */
  async function cleanupOcrBands() {
    const dir = framesDir()
    watcher.ocrBands = []
    try {
      const names = await readdir(dir)
      for (const name of names) {
        if (!name.startsWith('ocr-band-') || watcher.pinnedFrames.has(join(dir, name))) continue
        await rm(join(dir, name), { force: true }).catch(() => {})
      }
    } catch {
      /* housekeeping: a leftover file must never break a capture */
    }
    // Frame-mode baseline pictures are ours too: a stop must not leave one behind.
    const reference = watcher.sceneFrame.refPath
    if (reference !== '' && !watcher.pinnedFrames.has(reference)) await rm(reference, { force: true }).catch(() => {})
  }

  /**
   * Reset the frame-level OCR session state.
   *
   * Called on start, when the mode changes live, and on stop. The reference
   * picture is ours alone (`ocr-scene-ref-*`), so it is deleted; a frame pinned
   * for evidence is left alone, exactly like the band cleanup.
   */
  function resetOcrFrameState(reason = '') {
    const previous = watcher.sceneFrame.refPath
    watcher.sceneFrame = {
      mode: ocrFrameMode(),
      dedupe: ocrFrameDedupe(),
      refPath: '',
      refAt: 0,
      cropKey: '',
      cutsAtRef: Number(watcher.cuts) || 0,
      lastSweepAt: 0,
      sweepDue: false,
      passes: 0,
      fullPasses: 0,
      changePasses: 0,
      kept: 0,
      lastAt: 0,
      lastMs: 0,
      lastReason: '',
      lastRegions: 0,
      lastLines: 0,
      fallbackReason: '',
      cloudWindowStart: 0,
      cloudCount: 0,
      cloudQuotaLoggedAt: 0,
      error: '',
    }
    sceneDedupe.reset()
    if (previous !== '' && !watcher.pinnedFrames.has(previous)) void rm(previous, { force: true }).catch(() => {})
    if (reason !== '' && reason !== 'apply') {
      void appendDecision({ t: Date.now(), kind: 'ocr-frame-reset', reason: String(reason) })
    }
  }

  /**
   * Can the frame modes read the picture without feeding browser chrome back?
   *
   * A native game window is itself the game. A browser window or the desktop can
   * only be read whole once a player crop exists (the confirmed player box or a
   * manual captureRect); until then the band pipeline keeps running.
   */
  function ocrFrameAvailability() {
    const source = captureScope.snapshot()
    const crop = resolvedCaptureRect()
    return {
      ...sceneFrameGate({
        sourceMode: source.mode,
        processName: source.proc,
        cropActive: crop.status === 'active' && Boolean(crop.rect),
      }),
      crop,
    }
  }

  /** Log one fallback per reason instead of on every OCR pass. */
  function noteOcrFrameFallback(reason) {
    const key = String(reason === undefined || reason === null ? '' : reason)
    if (watcher.sceneFrame.fallbackReason === key) return
    watcher.sceneFrame.fallbackReason = key
    void appendDecision({
      t: Date.now(),
      kind: 'ocr-frame-fallback',
      mode: ocrFrameMode(),
      engine: configuredOcrEngine(),
      reason: key,
      ...(key === 'cloud-consent-required' ? { consent: false } : {}),
    })
  }

  /**
   * Crop gate for the whole-picture cloud path.
   *
   * The local frame modes may read a fullscreen desktop (the player chose that
   * source). Cloud upload is stricter: a screen or browser source must be
   * cropped first, otherwise the desktop or the address bar would leave the
   * machine. A native game window is itself the game and needs no crop.
   */
  function ocrFrameCloudAvailability() {
    const source = captureScope.snapshot()
    const crop = resolvedCaptureRect()
    const active = crop.status === 'active' && Boolean(crop.rect)
    const gate = sceneFrameGate({ sourceMode: source.mode, processName: source.proc, cropActive: active })
    if (!gate.ok) return { ...gate, crop }
    if (source.mode !== 'screen' && source.mode !== 'window') return { ok: false, reason: 'unknown-source', crop }
    if (source.mode === 'screen' && !active) return { ok: false, reason: 'cloud-crop-required', crop }
    return { ok: true, reason: gate.reason, crop }
  }

  /**
   * One ten-minute budget for whole-picture uploads.
   *
   * Every read costs image tokens; without a budget a scene that changes often
   * would upload every few seconds. The first skip in a window is logged once.
   */
  function cloudFrameQuota(at = Date.now()) {
    const max = ocrFrameCloudMaxPer10Min()
    const state = watcher.sceneFrame
    const now = Date.now()
    if (state.cloudWindowStart === 0 || now - state.cloudWindowStart >= 600_000) {
      state.cloudWindowStart = now
      state.cloudCount = 0
      state.cloudQuotaLoggedAt = 0
    }
    if (max === 0) return { ok: true, remaining: Infinity }
    if (state.cloudCount >= max) {
      if (state.cloudQuotaLoggedAt !== state.cloudWindowStart) {
        state.cloudQuotaLoggedAt = state.cloudWindowStart
        void appendDecision({ t: at, kind: 'ocr-frame-cloud-skip', reason: 'quota', max })
      }
      return { ok: false, remaining: 0 }
    }
    return { ok: true, remaining: max - state.cloudCount }
  }

  /**
   * Save the cropped game picture, shrinking it if the PNG exceeds the cloud cap.
   *
   * Capture already applies the player crop, so the bytes are the game picture
   * (or the whole game window) and never the desktop. Returns null when the
   * source stopped being current; throws when even the smallest retry is too big.
   */
  async function saveFrameWithinBudget(agent, token, maxBytes = FLASH_FRAME_MAX_BYTES) {
    const cap = Number.isFinite(Number(maxBytes)) && Number(maxBytes) > 0 ? Number(maxBytes) : FLASH_FRAME_MAX_BYTES
    const widths = [watcher.settings.maxWidth, 1024, 768]
      .filter((width, index, all) => Number.isFinite(width) && width > 0 && all.indexOf(width) === index)
    let previousPath = ''
    try {
      for (const width of widths) {
        const saved = await saveFromAgent(agent, width)
        if (previousPath !== '') await rm(previousPath, { force: true }).catch(() => {})
        previousPath = saved.path
        if (!captureAccepted(saved.capture, token)) return null
        const bytes = await stat(saved.path).then((info) => info.size).catch(() => 0)
        if (bytes > 0 && bytes <= cap) return saved
      }
      throw new Error(`整帧 PNG 超过上限（${Math.round(cap / (1024 * 1024))} MiB）`)
    } catch (error) {
      if (previousPath !== '') await rm(previousPath, { force: true }).catch(() => {})
      throw error
    }
  }

  /**
   * One whole-picture cloud OCR pass (`full` + `deepseek-flash`).
   *
   * Only reachable with the player's explicit `ocrFrameCloudConsent`; the
   * subtitle path keeps its own "subtitle crop only" guarantee. The uploaded
   * bytes are exactly the captureRect-cropped game picture that was just saved,
   * and a screen/browser source without any crop is refused before capture.
   *
   * @returns {Promise<string[]>} recorded lines, oldest first
   */
  async function ocrFrameCloudAndRecord(agent, token) {
    const state = watcher.sceneFrame
    const availability = ocrFrameCloudAvailability()
    if (!availability.ok) {
      noteOcrFrameFallback(availability.reason)
      return []
    }
    if (!ocrFrameCloudConsent()) {
      noteOcrFrameFallback('cloud-consent-required')
      return []
    }
    if (!cloudFrameQuota().ok) {
      state.lastReason = 'cloud-quota'
      return []
    }
    await mkdir(framesDir(), { recursive: true })
    if (!captureValid(token)) return []
    try {
      const saved = await saveFrameWithinBudget(agent, token)
      if (saved === null) return []
      const bytes = await readFile(saved.path)
      state.cloudCount += 1
      const insideVideo = isInsideVideoRect(availability.crop.rect)
      const reviewInsideVideo = reviewOcrRegion(availability.crop.rect, insideVideo)
      const result = await flashOcr.recognizeFrame(bytes, {
        sampledAt: saved.capture.sampledAt,
        stillCurrent: () => captureAccepted(saved.capture, token)
          && ocrEngine() === FLASH_OCR_ENGINE
          && ocrFrameMode() === 'full'
          && ocrFrameCloudConsent(),
      })
      if (result === null) return []
      if (!captureValid(token)) return []
      const at = Number(saved.capture.sampledAt) || Date.now()
      const dedupe = ocrFrameDedupe()
      // No boxes from the cloud answer: identity is the line itself, so the
      // tracker still reports it once while it stays on screen and again after
      // it disappears.
      const candidates = dedupe ? sceneDedupe.filter(result.lines, at) : result.lines
      const rejected = {}
      const recorded = recordOcrLines(
        candidates,
        at,
        'frame-cloud',
        saved.path,
        insideVideo,
        reviewInsideVideo,
        {
          positionAware: true,
          emitGapMs: dedupe ? 0 : 4000,
          onReject: (reason) => { rejected[reason] = (Number(rejected[reason]) || 0) + 1 },
        },
      )
      const filtered = Object.values(rejected).reduce((sum, count) => sum + (Number(count) || 0), 0)
      Object.assign(state, {
        mode: 'full',
        dedupe,
        passes: state.passes + 1,
        fullPasses: state.fullPasses + 1,
        kept: state.kept + recorded.length,
        lastAt: at,
        lastMs: result.ms,
        lastReason: 'cloud-full',
        lastRegions: 1,
        lastLines: result.lines.length,
        fallbackReason: '',
        error: '',
      })
      void appendDecision({
        ...scenePassDecision({
          mode: 'full', full: true, reason: 'cloud-full', regions: 1,
          lines: result.lines.length, kept: recorded.length, filtered, rejected,
          at, ms: result.ms,
        }),
        engine: FLASH_OCR_ENGINE,
        bytes: bytes.length,
      })
      return recorded
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error)
      void appendDecision({
        t: Date.now(), kind: 'ocr-frame-error', mode: 'full', engine: FLASH_OCR_ENGINE,
        error: String(state.error).slice(0, 180),
      })
      return []
    }
  }

  /**
   * One whole-picture read with the local Xiaomi Ollama model (`full` only).
   *
   * The player's permission here is not a consent switch: the model runs on this
   * machine and the picture never leaves it. What the picture is allowed to be is
   * the same captureRect-cropped game frame as every other frame path (a browser
   * window still needs a crop). The trade-off is speed and trust: a full picture
   * takes seconds to tens of seconds on CPU, so this is for occasional
   * verification, and the answer is generative context (`frame-xiaomi` is treated
   * as generated: no boxes, no evidence, no clue copy), exactly like the
   * subtitle path of the same engine.
   *
   * @returns {Promise<string[]>} recorded lines, oldest first
   */
  async function ocrFrameXiaomiAndRecord(agent, token) {
    const state = watcher.sceneFrame
    const availability = ocrFrameAvailability()
    if (!availability.ok) {
      noteOcrFrameFallback(availability.reason)
      return []
    }
    await mkdir(framesDir(), { recursive: true })
    if (!captureValid(token)) return []
    try {
      const saved = await saveFrameWithinBudget(agent, token, XIAOMI_OCR_MAX_BYTES)
      if (saved === null) return []
      const at = Number(saved.capture.sampledAt) || Date.now()
      const insideVideo = isInsideVideoRect(availability.crop.rect)
      const reviewInsideVideo = reviewOcrRegion(availability.crop.rect, insideVideo)
      const stillCurrent = () => captureAccepted(saved.capture, token)
        && ocrEngine() === 'xiaomi-ocr'
        && ocrFrameMode() === 'full'
      const result = await recognizeXiaomiFrame(saved.path, stillCurrent)
      if (!result || !stillCurrent() || !captureValid(token)) return []
      const dedupe = ocrFrameDedupe()
      // No boxes from the generative model: identity is the line itself.
      const candidates = dedupe ? sceneDedupe.filter(result.lines, at) : result.lines
      const rejected = {}
      const recorded = recordOcrLines(
        candidates,
        at,
        'frame-xiaomi',
        saved.path,
        insideVideo,
        reviewInsideVideo,
        {
          positionAware: true,
          emitGapMs: dedupe ? 0 : 4000,
          onReject: (reason) => { rejected[reason] = (Number(rejected[reason]) || 0) + 1 },
        },
      )
      const filtered = Object.values(rejected).reduce((sum, count) => sum + (Number(count) || 0), 0)
      Object.assign(state, {
        mode: 'full',
        dedupe,
        passes: state.passes + 1,
        fullPasses: state.fullPasses + 1,
        kept: state.kept + recorded.length,
        lastAt: at,
        lastMs: result.ms,
        lastReason: 'xiaomi-full',
        lastRegions: 1,
        lastLines: result.lines.length,
        fallbackReason: '',
        error: '',
      })
      void appendDecision({
        ...scenePassDecision({
          mode: 'full', full: true, reason: 'xiaomi-full', regions: 1,
          lines: result.lines.length, kept: recorded.length, filtered, rejected,
          at, ms: result.ms,
        }),
        engine: 'xiaomi-ocr',
      })
      return recorded
    } catch (error) {
      state.error = error instanceof Error ? error.message : String(error)
      void appendDecision({
        t: Date.now(), kind: 'ocr-frame-error', mode: 'full', engine: 'xiaomi-ocr',
        error: String(state.error).slice(0, 180),
      })
      return []
    }
  }

  /**
   * One frame-level OCR pass (`ocrFrameMode` full or change).
   *
   * Capture is the same player-cropped frame every other saved picture uses, so
   * the new modes never see the browser chrome the band path was built to
   * avoid. `full` sends that picture alone; `change` sends it together with the
   * last picture that was successfully read, and the service returns only OCR
   * for the regions that differ. The service reads the *original* pixels of
   * those regions — the diff only chooses where to look, it never erases
   * characters.
   *
   * @returns {Promise<string[]>} recorded lines, oldest first
   */
  async function ocrFrameAndRecord(agent, token) {
    const mode = ocrFrameMode()
    const state = watcher.sceneFrame
    if (state.mode !== mode) resetOcrFrameState('mode-change')
    const dir = framesDir()
    await mkdir(dir, { recursive: true })
    await ensureOcrService()
    if (!captureValid(token)) return []
    const availability = ocrFrameAvailability()
    if (!availability.ok) {
      noteOcrFrameFallback(availability.reason)
      return []
    }
    const crop = availability.crop
    const cropKey = sceneCropKey(crop.rect)
    try {
      const saved = await saveFromAgent(agent, watcher.settings.maxWidth)
      if (!captureAccepted(saved.capture, token)) return []
      const at = Number(saved.capture.sampledAt) || Date.now()
      const insideVideo = isInsideVideoRect(crop.rect)
      const reviewInsideVideo = reviewOcrRegion(crop.rect, insideVideo)
      // The baseline: the last picture that was actually read. A sudden prompt
      // and a three-second fade-in both differ from it, so one reference covers
      // both cases the plan calls for.
      let reference = ''
      if (state.refPath !== '') {
        try {
          reference = (await readFile(state.refPath)).toString('base64')
        } catch {
          reference = ''
        }
      }
      const plan = planScenePass({
        mode,
        now: at,
        lastSweepAt: state.lastSweepAt,
        sweepSec: ocrFrameSweepSec(),
        sweepDue: state.sweepDue === true,
        hasReference: reference !== '',
        cropKey,
        referenceCropKey: state.cropKey,
        cutSinceReference: Number(watcher.cuts) > Number(state.cutsAtRef),
      })
      state.sweepDue = false
      const image = (await readFile(saved.path)).toString('base64')
      const payload = { image }
      if (!plan.full) payload.references = [reference]
      const response = await fetch(`${ocrServiceUrl()}/ocr-scene`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(90000),
      })
      if (!response.ok) {
        const detail = await response.text().catch(() => '')
        throw new Error(`ocr scene answered HTTP ${response.status}${detail ? ': ' + detail.slice(0, 120) : ''}`)
      }
      const parsed = parseSceneResponse(await response.json())
      const dedupe = ocrFrameDedupe()
      const candidates = dedupe ? sceneDedupe.filter(parsed.lines, at) : parsed.lines
      const rejected = {}
      const recorded = recordOcrLines(
        candidates,
        at,
        plan.full ? 'frame-full' : 'frame-change',
        saved.path,
        insideVideo,
        reviewInsideVideo,
        {
          // Position-aware keys are what keep two identical buttons apart; the
          // presence tracker above already decided which lines are new, so the
          // historical 4 s repeat guard must not swallow a re-appearance.
          positionAware: true,
          emitGapMs: dedupe ? 0 : 4000,
          onReject: (reason) => { rejected[reason] = (Number(rejected[reason]) || 0) + 1 },
        },
      )
      if (!captureValid(token)) return recorded
      // The picture just read becomes the new baseline. If the copy fails the
      // next pass simply reads the full frame again.
      let refPath = ''
      try {
        const candidatePath = join(dir, `ocr-scene-ref-${randomUUID()}.png`)
        await copyFile(saved.path, candidatePath)
        refPath = candidatePath
      } catch {
        refPath = ''
      }
      const previousRef = state.refPath
      const filtered = Object.values(rejected).reduce((sum, count) => sum + (Number(count) || 0), 0)
      Object.assign(state, {
        mode,
        dedupe,
        refPath,
        refAt: refPath === '' ? 0 : at,
        cropKey,
        cutsAtRef: Number(watcher.cuts) || 0,
        lastSweepAt: plan.full ? at : state.lastSweepAt,
        passes: state.passes + 1,
        fullPasses: state.fullPasses + (plan.full ? 1 : 0),
        changePasses: state.changePasses + (plan.full ? 0 : 1),
        kept: state.kept + recorded.length,
        lastAt: at,
        lastMs: parsed.ms,
        lastReason: plan.reason,
        lastRegions: plan.full ? 1 : parsed.regions.length,
        lastLines: parsed.lines.length,
        fallbackReason: '',
        error: '',
      })
      if (previousRef !== '' && previousRef !== refPath && !watcher.pinnedFrames.has(previousRef)) {
        void rm(previousRef, { force: true }).catch(() => {})
      }
      void appendDecision(scenePassDecision({
        mode,
        full: plan.full,
        reason: plan.reason,
        regions: state.lastRegions,
        lines: parsed.lines.length,
        kept: recorded.length,
        filtered,
        rejected,
        at,
        ms: parsed.ms,
        w: parsed.w,
        h: parsed.h,
      }))
      return recorded
    } catch (error) {
      watcher.sceneFrame.error = error instanceof Error ? error.message : String(error)
      void appendDecision({
        t: Date.now(),
        kind: 'ocr-frame-error',
        mode,
        error: String(watcher.sceneFrame.error).slice(0, 180),
      })
      return []
    }
  }

  /** OCR the newest band plus the recent ones, and record whatever survived. */
  async function ocrAndRecord(agent, token) {
    const engine = ocrEngine()
    if (engine === 'off' || !captureValid(token)) return []
    // Frame modes normally use the local RapidOCR service. The one cloud frame
    // path is 'full' + deepseek-flash, which needs explicit consent because the
    // whole (cropped) picture leaves the machine; the subtitle band path keeps
    // its own "subtitle crop only" guarantee untouched.
    const frameMode = ocrFrameMode()
    if (frameMode !== 'band') {
      if (engine === 'rapidocr') {
        const availability = ocrFrameAvailability()
        if (availability.ok) return ocrFrameAndRecord(agent, token)
        noteOcrFrameFallback(availability.reason)
      } else if (engine === FLASH_OCR_ENGINE && frameMode === 'full') {
        if (!ocrFrameCloudConsent()) noteOcrFrameFallback('cloud-consent-required')
        else {
          const availability = ocrFrameCloudAvailability()
          if (availability.ok) return ocrFrameCloudAndRecord(agent, token)
          noteOcrFrameFallback(availability.reason)
        }
      } else if (engine === FLASH_OCR_ENGINE) {
        // Change mode needs per-region crops and positions; the cloud vision
        // answer has neither, so it stays a local-RapidOCR-only mode.
        noteOcrFrameFallback('cloud-change-needs-rapidocr')
      } else if (engine === 'xiaomi-ocr' && frameMode === 'full') {
        // Local Ollama model: no upload consent needed, but the picture is slow
        // and the answer is generative (no boxes/evidence). Browser windows still
        // wait for a crop so the model is not asked to read an address bar.
        const availability = ocrFrameAvailability()
        if (availability.ok) return ocrFrameXiaomiAndRecord(agent, token)
        noteOcrFrameFallback(availability.reason)
      } else if (engine === 'xiaomi-ocr') {
        noteOcrFrameFallback('xiaomi-change-needs-rapidocr')
      } else {
        noteOcrFrameFallback('engine:' + engine)
      }
    }
    if (engine === FLASH_OCR_ENGINE) {
      const result = await ocrWithFlash(agent, undefined, token)
      if (!result?.current()) return []
      return recordOcrLines(result.lines, result.capture.sampledAt, engine)
    }
    if (engine === 'xiaomi-ocr') {
      if (xiaomiOcrRequest || Date.now() < xiaomiOcrRetryAt) return []
      const current = await captureBand(agent, token, { keep: false })
      if (!current) return []
      const stillCurrent = () => ocrEngine() === engine && captureAccepted(current.capture, token)
      try {
        const result = await recognizeXiaomiBand(current.path, stillCurrent)
        if (!result || !stillCurrent()) return []
        return recordOcrLines(result.lines, current.at, engine, '', current.insideVideo, false)
      } finally {
        await rm(current.path, { force: true }).catch(() => {})
      }
    }
    if (engine === 'windows') {
      const saved = puzzleMode() ? await saveFromAgent(agent, watcher.settings.maxWidth) : null
      if (saved && !captureAccepted(saved.capture, token)) return []
      const ocr = await ocrFromAgent(agent, saved?.capture.sampleId)
      if (!captureAccepted(ocr.capture, token) || hasClueHostChrome(ocr.lines)) return []
      const frame = saved?.capture.sampleId === ocr.capture.sampleId ? saved.path : ''
      // Windows OCR only gives a vertical band; it cannot verify a browser crop horizontally.
      return recordOcrLines(windowsDialogueLines(ocr.lines), ocr.capture.sampledAt, 'windows', frame, false, reviewActive() && reviewOcrRegion(null, false))
    }
    await ensureOcrService()
    if (!captureValid(token)) return []
    const current = await captureBand(agent, token)
    if (!current) return []
    const at = current.at
    const batchSize = Math.max(1, Math.min(6, ocrBatchSize()))
    const recent = watcher.ocrBands.filter((band) => captureAccepted(band.capture, token) && at - band.at <= 3000).slice(-batchSize)
    const chosen = recent.length > 0 ? recent : watcher.ocrBands.slice(-1)
    let lines = []
    let batched = false
    try {
      const images = []
      for (const band of chosen) images.push((await readFile(band.path)).toString('base64'))
      const response = await fetch(`${ocrServiceUrl()}/ocr-batch`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ images, gap: 24 }),
        signal: AbortSignal.timeout(90000),
      })
      if (!response.ok) throw new Error(`ocr batch answered HTTP ${response.status}`)
      const payload = await response.json()
      const raw = Array.isArray(payload.lines) ? payload.lines : []
      lines = raw.map((line) => {
        const index = Number.isInteger(line && line.i) && line.i >= 0 && line.i < chosen.length ? line.i : chosen.length - 1
        return {
          text: normalizeText(line && line.text !== undefined ? line.text : ''),
          score: line && typeof line.score === 'number' ? line.score : 0,
          bandAt: chosen[index].at, bandPath: chosen[index].path, insideVideo: chosen[index].insideVideo,
          reviewInsideVideo: chosen[index].reviewInsideVideo,
        }
      })
      batched = true
    } catch (error) {
      // A batch that fails must not cost us the frame: fall back to one image.
      watcher.error = error instanceof Error ? error.message : String(error)
      if (!captureValid(token)) return []
      const ocr = await ocrSavedRegion(current.path)
      lines = ocr.map((line) => ({ ...line, bandAt: at, bandPath: current.path, insideVideo: current.insideVideo, reviewInsideVideo: current.reviewInsideVideo }))
    }
    if (!captureValid(token)) return []
    const usable = lines.filter((line) => line.text.length > 0 && (line.score === undefined || line.score >= 0.5))
    const groups = new Map()
    for (const line of usable) {
      const when = typeof line.bandAt === 'number' ? line.bandAt : at
      if (!groups.has(when)) groups.set(when, [])
      groups.get(when).push(line)
    }
    const accepted = []
    for (const when of [...groups.keys()].sort((left, right) => left - right)) {
      const group = groups.get(when)
      accepted.push(...recordOcrLines(group, when, batched ? 'band' : 'band-single', group[0].bandPath, group[0].insideVideo, group[0].reviewInsideVideo))
    }
    return accepted
  }

  /** `HH:MM:SS` of a timestamp, shared by the sheet labels and the manifest. */
  function clockOf(at) {
    return new Date(at).toTimeString().slice(0, 8)
  }

  /** `2` -> `02`. Cell numbers are fixed-width so they line up with the picture. */
  function cellNumber(index) {
    return String(index).padStart(2, '0')
  }

  /**
   * One addressable line per cell: `cell 03 | 09:41:12 | +2.5s | 6.3s前 | Δ8.4% | 换镜`.
   *
   * This is the half of the sheet the model reads as text. Without it a sheet is
   * a picture of five moments with no way to say "the third one" — with it the
   * picture becomes an index and a follow-up (`game_look cell:"03"`) can zoom any
   * cell without rescanning the whole scene.
   *
   * The `+2.5s` stamp is seconds since the first cell, and it is what makes the
   * list a timeline: a wall clock says *when* a cell was taken but not how far
   * apart the cells are, so a burst of three changes in two seconds and a change
   * every five seconds read the same. The header carries the total span.
   */
  function cellLine(cell, frame, now, readable = true, offsetSec = 0) {
    const age = Math.max(0, (now - frame.at) / 1000)
    const ageText = age < 10 ? age.toFixed(1) + 's前' : Math.round(age) + 's前'
    const delta = typeof frame.ratio === 'number' ? 'Δ' + (frame.ratio * 100).toFixed(1) + '%' : 'Δ?'
    return 'cell ' + cellNumber(cell) + ' | ' + clockOf(frame.at) + ' | ' + formatOffsetSeconds(offsetSec) + ' | ' + ageText + ' | ' + delta
      + ' | ' + kindLabel(frame.change) + (readable ? '' : ' | zoom')
  }

  /**
   * Compose the last N saved frames into one labelled grid PNG, so "what happened
   * these last few seconds" is a single picture instead of five read_image calls.
   *
   * The sheet is capped at ~1500 px on its long edge so the host does not shrink
   * it a second time (that shrink is what used to destroy the burned-in labels),
   * and every cell is listed as text so it can be referenced later.
   */
  async function buildSheet(count, { frames, fixedCols, wake = false } = {}) {
    const want = Math.max(2, Math.min(9, Math.round(Number(count) || 6)))
    const picked = frames ?? watcher.frames.slice(-want)
    if (picked.length < 2) throw new Error('拼图需要至少两张帧：先让盯屏多跑一会儿，或先用 game_look 截一张。')
    if (!wake) await ensureOcrService()
    const token = captureToken()
    const now = Date.now()
    // Seconds from the first cell, plus the whole span: the manifest lines carry
    // both so the model can answer "did it flicker twice in one second, or once
    // every five seconds" instead of treating the grid as a single instant.
    const timeline = sheetTimeline(picked)
    const maxEdge = 1500
    const labels = picked.map((frame, index) => cellNumber(index + 1) + ' ' + clockOf(frame.at))
    const buffers = []
    for (const frame of picked) buffers.push(await readFile(frame.path))
    // PNG headers are enough for the legibility estimate; nothing is decoded.
    const sizes = buffers.map(pngSize).filter(Boolean)
    const size = sizes.reduce((tallest, next) => !tallest || next.height / next.width > tallest.height / tallest.width ? next : tallest, null)
    const band = bandFractionRect()
    const geometry = {
      frameWidth: size ? size.width : 0,
      frameHeight: size ? size.height : 0,
      maxEdge,
      bandTop: band[1],
      bandBottom: band[1] + band[3],
    }
    const cols = fixedCols ?? (readOption(config, 'sheetColumnsPolicy', 'legibility') === 'count'
      ? sheetColumnsByCount(picked.length)
      : chooseSheetColumns({ ...geometry, count: picked.length }).cols)
    const legible = sheetLegibility({ ...geometry, cols, rows: Math.ceil(picked.length / cols) })
    const images = buffers.map((buffer) => buffer.toString('base64'))
    const response = await fetch(`${ocrServiceUrl()}/sheet`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ images, cols, labels, maxEdge }),
      signal: AbortSignal.timeout(wake ? 250 : 30000),
    })
    if (!response.ok) throw new Error(`sheet endpoint answered HTTP ${response.status}`)
    const bytes = Buffer.from(await response.arrayBuffer())
    // Named like a frame on purpose: pruneFrames() already ages files out by
    // mtime, so a sheet cannot pile up in the frames directory.
    const path = join(framesDir(), `frame-sheet-${new Date().toISOString().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.png`)
    await writeFile(path, bytes)
    if (token !== captureToken()) {
      await rm(path, { force: true }).catch(() => {})
      throw new Error('采集来源已切换，已丢弃旧拼图。')
    }
    // Keep the cell -> moment mapping alive so `cell:"03"` means the same thing
    // on the next call, even though the screen has moved on since.
    watcher.lastSheet = {
      at: now,
      path,
      cols,
      readable: legible.readable,
      spanSec: timeline.spanSec,
      cells: picked.map((frame, index) => ({
        cell: cellNumber(index + 1),
        path: frame.path,
        at: frame.at,
        ratio: frame.ratio,
        change: frame.change || '',
      })),
    }
    return {
      path,
      count: picked.length,
      bytes: bytes.length,
      encoded: wake ? bytes.toString('base64') : undefined,
      detail: wake ? buffers[picked.reduce((best, frame, i) => (frame.ratio ?? -1) >= (picked[best].ratio ?? -1) ? i : best, 0)].toString('base64') : undefined,
      cols,
      readable: legible.readable,
      sheetWidth: pngSize(bytes)?.width ?? 0,
      cellWidth: legible.cellWidth,
      cellHeight: legible.cellHeight,
      bandPx: legible.bandPx,
      glyphPx: legible.glyphPx,
      manifestHeader: sheetManifestHeader({ count: picked.length, spanSec: timeline.spanSec }),
      spanSec: timeline.spanSec,
      manifest: picked.map((frame, index) => cellLine(index + 1, frame, now, legible.readable, timeline.offsets[index])),
    }
  }

  /**
   * The dialogue band as `[x, y, w, h]` fractions of a saved frame.
   *
   * `ocrBandRect` is configured in capture pixels, so it is converted against the
   * size reported at start(); the fraction form is already in this shape.
   */
  function bandFractionRect() {
    const band = bandOptions({ local: true })
    if (Array.isArray(band.rect)) {
      const dimension = agentState.dimension || {}
      const width = Number(dimension.width) || 0
      const height = Number(dimension.height) || 0
      if (width > 0 && height > 0) {
        return [band.rect[0] / width, band.rect[1] / height, band.rect[2] / width, band.rect[3] / height]
      }
    }
    const range = bandFractionRange()
    const top = Math.max(0, Math.min(0.95, range.floor))
    const bottom = Math.max(top + 0.05, Math.min(1, range.ceiling))
    return [0, top, 1, bottom - top]
  }

  /**
   * Re-send one cell of the newest sheet, enlarged.
   *
   * The saved frame is reused instead of the live screen: a question about "cell
   * 03" three seconds late must show that moment, not whatever the player has
   * moved on to. Default crop is the dialogue band, because that is the part a
   * sheet cell cannot make readable.
   */
  async function zoomCell(reference, full) {
    const sheet = watcher.lastSheet
    const digits = String(reference === undefined || reference === null ? '' : reference).replace(/[^0-9]/g, '')
    if (sheet === null || sheet.cells.length === 0) {
      throw new Error('还没有拼图可放大：先用 game_look frames:N 拿一张，再用 cell:"03" 指定其中的格子。')
    }
    const index = Number(digits) - 1
    if (digits === '' || !Number.isInteger(index) || index < 0 || index >= sheet.cells.length) {
      throw new Error('cell 只能是 ' + sheet.cells.map((item) => item.cell).join('/') + '（对应最近一次 frames:N 拼图）。')
    }
    const target = sheet.cells[index]
    await ensureOcrService()
    const rect = full === true ? [0, 0, 1, 1] : bandFractionRect()
    let image
    try {
      image = (await readFile(target.path)).toString('base64')
    } catch {
      // pruneFrames() keeps only the newest N frames; an old sheet can outlive
      // one of its cells.
      throw new Error('那一格的画面已经被清理掉了：重新 game_look frames:N 取一张新拼图，再用 cell 指格子。')
    }
    const response = await fetch(`${ocrServiceUrl()}/zoom`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ image, rect, maxEdge: full === true ? 1280 : 1400 }),
      signal: AbortSignal.timeout(30000),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`zoom endpoint answered HTTP ${response.status}${detail ? ': ' + detail.slice(0, 120) : ''}`)
    }
    const bytes = Buffer.from(await response.arrayBuffer())
    const path = join(framesDir(), `frame-zoom-${new Date().toISOString().replace(/[:.]/g, '-')}.png`)
    await writeFile(path, bytes)
    // The crop is only a zoom if it actually got big enough to read; report what
    // came back instead of assuming the service did the right thing.
    const look = zoomLegibility(pngSize(bytes))
    // Keep the zoom anchored to the same timeline as its sheet: "cell 03" three
    // seconds late should still say it was +2.5s into that sheet.
    const offsetSec = Math.max(0, (target.at - sheet.cells[0].at) / 1000)
    return {
      path,
      bytes: bytes.length,
      cell: target.cell,
      at: target.at,
      ratio: target.ratio,
      change: target.change,
      full: full === true,
      width: look.width,
      height: look.height,
      readable: look.readable,
      offsetSec,
      sheetSpanSec: Number(sheet.spanSec) || 0,
    }
  }

  /** OCR the current frame with the configured engine. */
  async function ocrFrameText(agent, sampleId, { local = false, token = captureToken() } = {}) {
    const engine = ocrEngine()
    if (engine === 'off') return { ms: 0, lines: [] }
    if (engine === 'rapidocr') return ocrWithRapid(agent, sampleId)
    // A one-off override is not the approved Watch source. WGC Watch saves
    // also cannot prove exact sample identity for a manual look/PNG pairing.
    if (engine === FLASH_OCR_ENGINE) {
      return (!local && watcher.settings?.backend !== 'wgc' && await ocrWithFlash(agent, sampleId, token)) || { ms: 0, lines: [] }
    }
    if (engine === 'xiaomi-ocr') {
      if (xiaomiOcrRequest || Date.now() < xiaomiOcrRetryAt) return { ms: 0, lines: [] }
      const path = join(framesDir(), `ocr-band-${randomUUID()}.png`)
      const generation = watcher.generation
      const current = (band) => watcher.running && watcher.generation === generation
        && ocrEngine() === engine && (local || captureAccepted(band, token))
      try {
        const band = await agent.saveBand(path, { ...bandOptions({ local }), sampleId })
        if (band?.ok !== true || band.sampleId !== sampleId || !current(band)) return { ms: 0, lines: [] }
        const result = await recognizeXiaomiBand(path, () => current(band))
        return result && current(band) ? { ...result, capture: band } : { ms: 0, lines: [] }
      } finally {
        await rm(path, { force: true }).catch(() => {})
      }
    }
    return ocrFromAgent(agent, sampleId)
  }

  async function ocrWithFlash(agent, sampleId, token) {
    // Freeze the same target/crop for the lifetime of the upload, including a
    // manual look of the current target. Neither a stale cut nor a crop edit
    // is eligible to update the active transcript.
    const generation = watcher.generation
    const cuts = watcher.cuts
    const segment = watcher.segmentSeq
    const options = bandOptions()
    const cropKey = JSON.stringify(options)
    const dimensions = captureScope.snapshot()
    const crop = flashSubtitleCrop(options, dimensions)
    if (!captureValid(token) || !crop) {
      if (captureValid(token)) throw new Error('DeepSeek Flash 只识别字幕裁剪区；请检查字幕区域，不会上传整帧。')
      return null
    }
    const dir = framesDir()
    const path = join(dir, `ocr-band-flash-${randomUUID()}.png`)
    try {
      await mkdir(dir, { recursive: true })
      const band = await agent.saveBand(path, { rect: crop.rect, maxWidth: crop.maxWidth, sampleId })
      const current = () => {
        const active = captureScope.snapshot()
        return band?.ok === true && (sampleId === undefined || band.sampleId === sampleId)
          && watcher.generation === generation && watcher.cuts === cuts && watcher.segmentSeq === segment
          && ocrEngine() === FLASH_OCR_ENGINE && captureAccepted(band, token)
          && active.w === dimensions.w && active.h === dimensions.h && JSON.stringify(bandOptions()) === cropKey
      }
      if (!current()) return null
      if ((await stat(path)).size > FLASH_OCR_MAX_BYTES) throw new Error('DeepSeek Flash 的字幕裁剪超过 2 MiB，请缩小字幕区域。')
      const bytes = await readFile(path)
      if (!current()) return null
      if (!matchesFlashSubtitleCrop(bytes, crop, band)) throw new Error('DeepSeek Flash 字幕裁剪尺寸与当前采集不符，已跳过上传。')
      const result = await flashOcr.recognize(bytes, { sampledAt: Number(band.sampledAt), stillCurrent: current })
      if (!result || !current()) return null
      watcher.ocrError = ''
      return { ...result, capture: band, current }
    } finally {
      await rm(path, { force: true }).catch(() => {})
    }
  }

  async function recognizeXiaomiBand(path, stillCurrent) {
    if (xiaomiOcrRequest || Date.now() < xiaomiOcrRetryAt || !stillCurrent()) return null
    const request = new AbortController()
    xiaomiOcrRequest = request
    try {
      const file = await stat(path)
      if (file.size > 2 * 1024 * 1024) throw new Error('小米 OCR 字幕裁剪超过 2 MiB，请缩小字幕区域。')
      const bytes = await readFile(path)
      if (!stillCurrent()) return null
      const result = await createXiaomiOcr({ port: xiaomiOcrPort() }).recognize(bytes, { signal: request.signal })
      if (!stillCurrent() || request.signal.aborted) return null
      if (watcher.error === watcher.ocrError) watcher.error = ''
      watcher.ocrError = ''
      return result
    } catch (error) {
      if (request.signal.aborted || !stillCurrent()) return null
      xiaomiOcrRetryAt = Date.now() + 10_000
      watcher.ocrError = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      if (xiaomiOcrRequest === request) xiaomiOcrRequest = null
    }
  }

  /**
   * One whole-picture read with the local Ollama model.
   *
   * Shares the same single-flight request slot and retry backoff as the subtitle
   * path: the model is slow on CPU, so two full-picture calls must never queue
   * behind each other, and a failed call backs off for ten seconds. The capture
   * is already downscaled to the model's byte cap by the caller.
   */
  async function recognizeXiaomiFrame(path, stillCurrent) {
    if (xiaomiOcrRequest || Date.now() < xiaomiOcrRetryAt || !stillCurrent()) return null
    const request = new AbortController()
    xiaomiOcrRequest = request
    try {
      const file = await stat(path)
      if (file.size > XIAOMI_OCR_MAX_BYTES) throw new Error('小米 OCR 整帧超过 2 MiB，无法上送本地模型。')
      const bytes = await readFile(path)
      if (!stillCurrent()) return null
      const result = await createXiaomiOcr({ port: xiaomiOcrPort() }).recognizeFrame(bytes, { signal: request.signal })
      if (!stillCurrent() || request.signal.aborted) return null
      if (watcher.error === watcher.ocrError) watcher.error = ''
      watcher.ocrError = ''
      return result
    } catch (error) {
      if (request.signal.aborted || !stillCurrent()) return null
      xiaomiOcrRetryAt = Date.now() + 10_000
      watcher.ocrError = error instanceof Error ? error.message : String(error)
      throw error
    } finally {
      if (xiaomiOcrRequest === request) xiaomiOcrRequest = null
    }
  }

  /** Strip the spaces Windows OCR inserts between CJK characters. */
  function normalizeText(text) {
    return String(text)
      .replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, '$1')
      .replace(/\s{2,}/g, ' ')
      .trim()
  }

  /**
   * RapidOCR sidecar lifecycle. The service owns the Python/onnxruntime stack;
   * this side starts it on demand, verifies the requested quality, and stops
   * it with Watch or the plugin. A failed model is reported instead of silently
   * switching quality.
   */
  const ocrService = { run: null, stopping: null, lastError: '' }

  function ocrServiceUrl() {
    return `http://127.0.0.1:${ocrServicePort()}`
  }

  /** Start one sidecar for the selected quality and verify the new instance. */
  async function ensureOcrService() {
    if (ocrService.stopping) await ocrService.stopping
    const port = ocrServicePort()
    const quality = ocrQuality()
    if (ocrService.run && (ocrService.run.quality !== quality || ocrService.run.port !== port)) {
      await stopOcrService()
      return ensureOcrService()
    }
    if (ocrService.run?.exited) ocrService.run = null
    if (ocrService.run) return ocrService.run.ready
    const run = { port, quality, instance: randomUUID(), secret: randomUUID(), child: null, exited: false }
    ocrService.run = run
    ocrService.lastError = ''
    run.ready = (async () => {
      const root = dirname(fileURLToPath(import.meta.url))
      const serviceScript = join(root, 'ocr', 'service.py')
      const python = join(root, 'ocr', 'venv', 'Scripts', 'python.exe')
      const { spawn } = await import('node:child_process')
      const { existsSync } = await import('node:fs')
      if (ocrService.run !== run) throw new Error('OCR 已停止')
      if (!existsSync(python)) throw new Error(`RapidOCR venv is missing: ${python}`)
      const child = spawn(python, [serviceScript, '--port', String(port), '--quality', quality, '--instance', run.instance], {
        windowsHide: true, stdio: 'ignore', env: { ...process.env, DSH_OCR_SHUTDOWN_TOKEN: run.secret },
      })
      run.child = child
      run.closed = new Promise((resolveClosed) => child.once('close', resolveClosed))
      child.once('error', (error) => { run.error = error.message; run.exited = true })
      child.once('exit', (code) => { run.error = `OCR 服务已退出（${code ?? '已终止'}）`; run.exited = true })
      const deadline = Date.now() + (quality === 'high' ? 90000 : 30000)
      while (Date.now() < deadline) {
        if (ocrService.run !== run) throw new Error('OCR 已停止')
        if (run.exited) throw new Error(run.error)
        const status = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(1500) })
          .then((response) => response.ok ? response.json() : null).catch(() => null)
        if (status?.instance === run.instance && status.quality === quality) {
          if (status.error) throw new Error(String(status.error))
          if (status.ok) {
            if (ocrService.run !== run) throw new Error('OCR 已停止')
            run.isReady = true
            return true
          }
        }
        await new Promise((resolve) => setTimeout(resolve, 350))
      }
      throw new Error(`OCR ${quality === 'high' ? '高精度档' : '标准档'}启动超时；请检查模型和端口 ${port}，再重新开启盯屏。`)
    })().catch((error) => {
      if (ocrService.run === run) ocrService.lastError = error instanceof Error ? error.message : String(error)
      throw error
    })
    return run.ready
  }

  // ---- semantic sidecar (experiment) --------------------------------------
  // Same shape as the OCR service: start lazily, poll /health, never throw. The
  // difference is that a missing model is a normal state, not an error: the
  // sidecar answers model:null and every caller simply skips its work.
  const semanticService = { child: null, ready: null, client: null, lastError: '', disabledReason: '', retryAt: 0, attempts: 0, index: null, indexDim: 0 }

  /**
   * Start (once) and return the embed client, or null when the feature is off,
   * unconfigured, or the sidecar has no model. Never throws.
   */
  async function ensureSemanticService() {
    if (!semanticEnabled()) return null
    if (semanticService.client !== null) return semanticService.client
    if (semanticService.disabledReason !== '') return null
    if (semanticService.ready !== null) return semanticService.ready
    // A first start pays the Python + onnxruntime import while the machine is
    // also capturing and decoding video. The old 30 s deadline judged that slow
    // start as failure and cached it for the rest of the session, so the feature
    // was dead after one unlucky boot. A retry with backoff costs one attempt.
    if (Date.now() < semanticService.retryAt) return null
    semanticService.ready = (async () => {
      const { join: joinPath, dirname: dirOf } = await import('node:path')
      const { fileURLToPath } = await import('node:url')
      const { spawn } = await import('node:child_process')
      const { existsSync } = await import('node:fs')
      const base = dirOf(fileURLToPath(import.meta.url))
      const script = joinPath(base, 'embed', 'service.py')
      if (!existsSync(script)) throw new Error('embed/service.py is missing')
      // Prefer a dedicated venv, then the ones that already ship onnxruntime.
      const candidates = [
        joinPath(base, 'embed', 'venv', 'Scripts', 'python.exe'),
        joinPath(base, 'ocr', 'venv', 'Scripts', 'python.exe'),
        joinPath(base, 'asr', 'venv', 'Scripts', 'python.exe'),
      ]
      const python = candidates.find((path) => existsSync(path)) || 'python'
      const port = semanticServicePort()
      const args = [script, '--port', String(port)]
      const modelPath = semanticModelPath()
      if (modelPath !== '') args.push('--model', modelPath)
      const child = spawn(python, args, { windowsHide: true, stdio: 'ignore' })
      semanticService.child = child
      semanticService.lastError = ''
      child.on('exit', (code) => {
        semanticService.child = null
        if (code !== 0 && code !== null) semanticService.lastError = 'semantic service exited with ' + code
      })
      // A spawn that never produced a process (missing interpreter, bad path)
      // only emits 'error'; fail fast instead of waiting out the deadline.
      child.on('error', (error) => {
        semanticService.child = null
        semanticService.lastError = error instanceof Error ? error.message : String(error)
      })
      const client = createEmbedClient({ endpoint: semanticUrl(), timeoutMs: semanticTimeoutMs() })
      // Same budget the vision pre-warm gets: a cold CPU-only start is allowed
      // to be slow, it must not be judged as broken.
      const deadline = Date.now() + 180_000
      let lastError = 'semantic service did not become ready'
      while (Date.now() < deadline) {
        // Surface the child's own error ("spawn python ENOENT") instead of only
        // the generic deadline text.
        if (!semanticService.child) throw new Error(semanticService.lastError || lastError)
        const health = await client.health()
        if (health !== null) {
          if (health.model === null) {
            void appendDecision({ t: Date.now(), kind: 'semantic', action: 'disabled', reason: 'no-model', port })
            semanticService.disabledReason = 'no-model'
            return null
          }
          semanticService.client = client
          void appendDecision({ t: Date.now(), kind: 'semantic', action: 'ready', model: health.model, dim: health.dim, port })
          return client
        }
        await new Promise((resolve) => setTimeout(resolve, 300))
      }
      throw new Error(lastError)
    })()
    try {
      return await semanticService.ready
    } catch (error) {
      semanticService.lastError = error instanceof Error ? error.message : String(error)
      semanticService.ready = null
      semanticService.attempts += 1
      // Drop the half-started child: leaving it behind used to keep a sidecar
      // alive that the Host had already given up on, and the retry would have
      // spawned a second one on the same port.
      const stale = semanticService.child
      semanticService.child = null
      if (stale !== null) {
        try { stale.kill() } catch { /* already gone */ }
      }
      const backoff = Math.min(60_000, 10_000 * semanticService.attempts)
      semanticService.retryAt = Date.now() + backoff
      void appendDecision({
        t: Date.now(),
        kind: 'semantic',
        action: 'retry-scheduled',
        attempts: semanticService.attempts,
        retryInMs: backoff,
        error: semanticService.lastError.slice(0, 120),
      })
      return null
    }
  }

  /**
   * Cosine of the line about to be sent against what was said recently.
   *
   * Returns null when the answer is "no opinion": feature off, no model, empty
   * history, or the player just asked something and may be asking for a repeat.
   *
   * @param {string} text
   */
  async function semanticDedupPlan(text) {
    const client = await ensureSemanticService()
    if (client === null) return null
    const recent = watcher.recentBanter.slice(-5)
    if (recent.length === 0) return null
    if (watcher.puzzle.lastPlayerAskAt > 0 && Date.now() - watcher.puzzle.lastPlayerAskAt < 30_000) return null
    const embedded = await client.embed([text, ...recent])
    if (embedded === null) return null
    const [candidate, ...rest] = embedded.vectors
    if (!candidate) return null
    const now = Date.now()
    const lines = recent.map((line, index) => ({ text: line, at: now, vector: rest[index] }))
    return planDedup({
      candidate: { text, at: now, vector: candidate },
      recent: lines,
      threshold: semanticDedupThreshold(),
      windowSec: semanticDedupWindowSec(),
    })
  }

  /**
   * Build the recall block for one wake.
   *
   * Corpus is what this session already has in memory — subtitle lines and the
   * companion's own recent lines — so "刚才那句" can come back after the screen
   * moved on. Long-term memory files are a later batch: mixing them in here
   * would make the first version's quality impossible to attribute.
   *
   * @param {string} screenText
   * @param {string[]} speechLines
   * @returns {Promise<string>} '' when the feature is off or nothing fits
   */
  async function semanticRecallEcho(screenText, speechLines) {
    if (!semanticEnabled() || !semanticRecall()) return ''
    const budget = semanticRecallBudget()
    if (budget <= 0) return ''
    const client = await ensureSemanticService()
    if (client === null) return ''
    const query = [String(screenText || ''), (speechLines || []).slice(-1).join(' ')].filter((part) => part !== '').join(' ').trim()
    if (query === '') return ''
    const now = Date.now()
    // Memory digest lines ride along: the plan's recall source is memory + clues
    // + recent subtitles, and without the memory half "记住前文" cannot work.
    const digest = await memoryDigest()
    const memoryLines = digest === '' ? [] : digest.split('\n')
    const unique = collectRecallCorpus({
      screenLines: watcher.recentScreenLines,
      selfLines: watcher.recentBanter,
      memoryLines,
    })
    if (unique.length === 0) return ''
    const embedded = await client.embed([query, ...unique.map((entry) => entry.text)])
    if (embedded === null) return ''
    const [queryVector, ...vectors] = embedded.vectors
    if (!queryVector) return ''
    const hits = unique.map((entry, index) => ({
      text: entry.text,
      kind: entry.kind,
      at: entry.at,
      score: cosineUnit(queryVector, vectors[index] || []),
    }))
    const picked = selectRecall({ hits, topN: semanticRecallTopN(), budget, now })
    if (picked.lines.length === 0) return ''
    void appendDecision({
      t: now,
      kind: 'semantic',
      action: 'recall',
      lines: picked.lines.length,
      chars: picked.chars,
      top: Number((picked.lines[0].score || 0).toFixed(4)),
    })
    return '（记忆回响：' + picked.lines.map((line) => line.text).join('；') + '）\n'
  }

  /** Stop the sidecar if this plugin started one. */
  function stopSemanticService() {
    const child = semanticService.child
    semanticService.child = null
    semanticService.ready = null
    semanticService.client = null
    semanticService.disabledReason = ''
    semanticService.retryAt = 0
    semanticService.attempts = 0
    semanticService.index = null
    semanticService.indexDim = 0
    if (child !== null) {
      try { child.kill() } catch { /* already gone */ }
    }
  }

  /** Stop the sidecar if this plugin started one. */
  function stopOcrService() {
    if (ocrService.stopping) return ocrService.stopping
    const run = ocrService.run
    ocrService.run = null
    ocrService.lastError = ''
    if (!run?.child || run.exited) return Promise.resolve()
    ocrService.stopping = (async () => {
      // On Windows the venv launcher may proxy a real Python process. Ask
      // that instance to shut down before opening the same port again.
      try {
        for (let attempt = 0; attempt < 8 && !run.exited; attempt++) {
          const response = await fetch(`http://127.0.0.1:${run.port}/shutdown`, {
            method: 'POST', headers: { 'x-dsh-ocr-shutdown-token': run.secret }, signal: AbortSignal.timeout(500),
          }).catch(() => null)
          if (response?.ok) {
            await Promise.race([run.closed, new Promise((resolve) => setTimeout(resolve, 1200))])
            break
          }
          await Promise.race([run.closed, new Promise((resolve) => setTimeout(resolve, 200))])
        }
      } finally {
        if (!run.exited) {
          try { run.child.kill() } catch { /* already gone */ }
          await Promise.race([run.closed, new Promise((resolve) => setTimeout(resolve, 1000))])
        }
        ocrService.stopping = null
      }
    })()
    return ocrService.stopping
  }

  // ---- isolated audio capture and speech recognition -----------------------
  const audioService = { child: null, ready: null, engine: '', windowHelper: '', windowDotnet: '', lastError: '', polling: null }
  const windowAudioToken = randomUUID()
  let cloudAsrPoll = null
  let cloudAsrStarted = false
  let cloudAsrRetryAt = 0
  let cloudAsrNextRequestAt = 0
  function abortCloudAsrPoll() {
    cloudAsrPoll?.abort()
    cloudAsrPoll = null
  }
  function resetCloudAsr() {
    abortCloudAsrPoll()
    cloudAsrStarted = false
    cloudAsrRetryAt = 0
  }

  let activeAudioRoutes = []
  const activeAudioRoute = (channel) => activeAudioRoutes.find((route) => route.channel === channel && route.ready
    && (route.source !== 'window' || sameWindowAudioTarget(route, verifiedWindowAudioTarget(captureScope.snapshot()))))
  function audioEventRoute(event) {
    const route = activeAudioRoute(event?.channel)
    return route && (route.source !== 'window' || matchesWindowAudioBinding(route, event)) ? route : null
  }
  const audioSource = () => String(readOption(config, 'audioSource', ''))
  const audioServicePort = () => Math.round(numberOption(readOption(config, 'audioServicePort', 8766), 1024, 65535, 8766))
  const audioUrl = () => `http://127.0.0.1:${audioServicePort()}`

  /**
   * Speech-to-text engine: '' (off), 'faster-whisper' (local CTranslate2),
   * 'qwen3-asr' (local Qwen3-ASR-0.6B), 'http-api' (OpenAI-compatible endpoint),
   * or 'dsh-speech' (the Host's own
   * SenseVoice service, shipped with the experimental voice-input bundle).
   *
   * 'dsh-speech' is the only engine whose transcription runs in this process:
   * the Python sidecar still captures, cuts utterances and tags emotion, but it
   * hands the WAV to us instead of transcribing it, and we call
   * `ctx.speechToText.transcribe()` — the same local CPU worker the DSH voice
   * input uses. Unknown values degrade to '' so a typo cannot start a channel
   * whose engine nothing implements.
   */
  const ASR_ENGINE_WHISPER = 'faster-whisper'
  const ASR_ENGINE_QWEN = 'qwen3-asr'
  const ASR_ENGINE_HTTP = 'http-api'
  const ASR_ENGINE_DSH = 'dsh-speech'
  const ASR_ENGINES = new Set([ASR_ENGINE_WHISPER, ASR_ENGINE_QWEN, ASR_ENGINE_HTTP, ASR_ENGINE_DSH, ASR_ENGINE_DEEPSEEK, ASR_ENGINE_QWEN_CLOUD])
  const hostAsrEngine = (engine) => engine === ASR_ENGINE_DSH || isCloudAsrEngine(engine)
  const cloudAsrSelectedForWatch = () => watcher.settings?.cloudAsrRevoked !== true
    && cloudAsrEnabledForWatch(watcher.running, watcher.settings?.asrEngine, asrEngine())
  const asrEngine = () => {
    const value = String(readOption(config, 'asrEngine', '')).trim().toLowerCase()
    return ASR_ENGINES.has(value) ? value : ''
  }
  /** 千问AI平台 Qwen-ASR settings; inert unless that engine is chosen. */
  // The engine originally shipped with the Alibaba Bailian host; a saved legacy
  // default must not keep pointing a 千问AI平台 key at the wrong gateway.
  const LEGACY_QWEN_BASE_URLS = new Set(['https://dashscope.aliyuncs.com/api/v1'])
  const asrQwenCloudBaseUrl = () => {
    const value = String(readOption(config, 'asrQwenCloudBaseUrl', QWEN_ASR_DEFAULT_BASE_URL)).trim() || QWEN_ASR_DEFAULT_BASE_URL
    return LEGACY_QWEN_BASE_URLS.has(value) ? QWEN_ASR_DEFAULT_BASE_URL : value
  }
  /** A typed key wins; blank keeps the DASHSCOPE_API_KEY env/credential fallback. */
  const asrQwenCloudApiKey = () => String(readOption(config, 'asrQwenCloudApiKey', '')).trim()
  const asrQwenCloudModel = () => String(readOption(config, 'asrQwenCloudModel', QWEN_ASR_DEFAULT_MODEL)).trim() || QWEN_ASR_DEFAULT_MODEL
  /** Hotwords for Qwen's instant-vocabulary field: confirmed names + fixed spellings. */
  const qwenHotwords = () => {
    const names = [...hotwordList(), ...activeVideoAliases.values()]
    return [...new Set(names.map((name) => String(name || '').trim()).filter((name) => name !== ''))]
  }
  /**
   * The Host's official SenseVoice service, when the voice-input bundle is mounted.
   *
   * `ctx.inject([...], cb)` is the optional-dependency form: the callback runs
   * only while `speechToText` exists, and its disposer clears our handle when the
   * bundle unloads, so a profile without voice input simply keeps this null
   * instead of failing to load. The direct read is a fallback for the first
   * moments before the injected fiber activates.
   */
  let dshSpeechServiceRef = null
  function bindDshSpeechService() {
    if (typeof ctx.inject !== 'function') return
    try {
      ctx.inject(['speechToText'], (child) => {
        const service = child.speechToText
        dshSpeechServiceRef = service && typeof service.resolve === 'function' && typeof service.transcribe === 'function'
          ? service
          : null
        return () => { dshSpeechServiceRef = null }
      })
    } catch {
      dshSpeechServiceRef = null
    }
  }
  function speechToTextService() {
    if (dshSpeechServiceRef !== null) return dshSpeechServiceRef
    try {
      const service = ctx.speechToText
      return service && typeof service.resolve === 'function' && typeof service.transcribe === 'function'
        ? service
        : null
    } catch {
      return null
    }
  }
  bindDshSpeechService()
  /** DSH voice input advertises auto/zh/en/yue/ja/ko; anything else falls back to auto. */
  const DSH_SPEECH_LANGUAGES = new Set(['auto', 'zh', 'en', 'yue', 'ja', 'ko'])
  // ---- semantic memory (experiment) ---------------------------------------
  // Off by default. Every reader below exists so a replay or a test can ask
  // "what would this have done" without starting the sidecar.
  const semanticEnabled = () => readOption(config, 'semanticEnabled', false) === true
  const semanticShadow = () => readOption(config, 'semanticShadow', true) === true
  const semanticDedup = () => readOption(config, 'semanticDedup', true) === true
  const semanticDedupThreshold = () => numberOption(readOption(config, 'semanticDedupThreshold', 0.92), 0.6, 0.99, 0.92)
  const semanticDedupWindowSec = () => Math.round(numberOption(readOption(config, 'semanticDedupWindowSec', 600), 0, 3600, 600))
  const semanticRecall = () => readOption(config, 'semanticRecall', true) === true
  const semanticRecallThreshold = () => numberOption(readOption(config, 'semanticRecallThreshold', 0.6), 0.3, 0.95, 0.6)
  const semanticRecallTopN = () => Math.round(numberOption(readOption(config, 'semanticRecallTopN', 3), 1, 5, 3))
  const semanticRecallBudget = () => Math.round(numberOption(readOption(config, 'semanticRecallBudget', 180), 0, 400, 180))
  const semanticModelPath = () => String(readOption(config, 'semanticModelPath', ''))
  const semanticTimeoutMs = () => Math.round(numberOption(readOption(config, 'semanticTimeoutMs', 300), 50, 2000, 300))
  const semanticServicePort = () => Math.round(numberOption(readOption(config, 'semanticServicePort', 8769), 1024, 65535, 8769))
  const semanticUrl = () => `http://127.0.0.1:${semanticServicePort()}`

  /**
   * 语义记忆服务的实际状态，供状态行使用。
   *
   * 上一轮实测过「配置开着、服务没起（semantic service did not become ready）」，
   * 而状态行里根本没有这一行：玩家以为开着，实际什么都没跑。开与没开必须一眼可分。
   */
  const semanticState = () => ({
    enabled: semanticEnabled(),
    shadow: semanticShadow(),
    ready: semanticService.client !== null,
    reason: semanticService.disabledReason,
    error: semanticService.lastError,
    attempts: semanticService.attempts,
    retryInMs: Math.max(0, semanticService.retryAt - Date.now()),
  })

  function dshSpeechLanguage() {
    const value = String(readOption(config, 'asrLanguage', '')).trim().toLowerCase()
    return DSH_SPEECH_LANGUAGES.has(value) ? value : 'auto'
  }
  /**
   * Is the puzzle overlay enabled?
   *
   * The watch companion always runs; this switch only decides whether the
   * overlay adds its channels and applies its (configured) suppressions. See
   * lib/mode.js for why the old "two exclusive products" semantics was removed.
   */
  const gameMode = () => resolveMode(readOption(config, 'gameMode', 'watch'))
  const puzzleMode = () => gameMode() === MODE_PUZZLE
  /** Watch settings are read straight from config: the overlay never rewrites them. */
  const autoNotify = () => readOption(config, 'autoNotify', false) === true
  /** Attach the newest frame to the wake message, so no game_look round trip is needed. */
  const wakeWithImage = () => readOption(config, 'wakeWithImage', true) !== false
  /**
   * Text/line-driven wake knobs. Separate from the picture wake on purpose: the
   * overlay must be able to tune its score without touching the watch contract.
   */
  const textWakeEnabled = () => readOption(config, 'textWakeEnabled', true) !== false
  const textWakeMinScore = () => Math.round(numberOption(readOption(config, 'textWakeMinScore', TEXT_WAKE_DEFAULTS.minScore), 20, 100, TEXT_WAKE_DEFAULTS.minScore))
  const textWakeGapSec = () => Math.round(numberOption(readOption(config, 'textWakeGapSec', TEXT_WAKE_DEFAULTS.gapSec), 15, 600, TEXT_WAKE_DEFAULTS.gapSec))
  const textWakeMaxPer10Min = () => Math.round(numberOption(readOption(config, 'textWakeMaxPer10Min', TEXT_WAKE_DEFAULTS.maxPer10Min), 0, 30, TEXT_WAKE_DEFAULTS.maxPer10Min))
  const textWakeStaticSec = () => Math.round(numberOption(readOption(config, 'textWakeStaticSec', TEXT_WAKE_DEFAULTS.staticSec), 0, 120, TEXT_WAKE_DEFAULTS.staticSec))
  const textWakeDedupeSec = () => Math.round(numberOption(readOption(config, 'textWakeDedupeSec', TEXT_WAKE_DEFAULTS.dedupeSec), 30, 600, TEXT_WAKE_DEFAULTS.dedupeSec))
  /** Page-tunable weights for question / surprise / self-ask (read at scoring time). */
  const textWakeWeights = () => ({
    questionScore: numberOption(readOption(config, 'textWakeQuestionScore', TEXT_WAKE_DEFAULTS.questionScore), 0, 80, TEXT_WAKE_DEFAULTS.questionScore),
    surpriseScore: numberOption(readOption(config, 'textWakeSurpriseScore', TEXT_WAKE_DEFAULTS.surpriseScore), 0, 80, TEXT_WAKE_DEFAULTS.surpriseScore),
    selfAskScore: numberOption(readOption(config, 'textWakeSelfAskScore', TEXT_WAKE_DEFAULTS.selfAskScore), 0, 80, TEXT_WAKE_DEFAULTS.selfAskScore),
  })
  const textWakeUrgentBypass = () => readOption(config, 'textWakeUrgentBypass', TEXT_WAKE_DEFAULTS.urgentBypass) !== false
  const textWakeUrgentMinGapSec = () => Math.round(numberOption(readOption(config, 'textWakeUrgentMinGapSec', TEXT_WAKE_DEFAULTS.urgentMinGapSec), 0, 120, TEXT_WAKE_DEFAULTS.urgentMinGapSec))
  const textWakeUrgentMinScore = () => Math.round(numberOption(readOption(config, 'textWakeUrgentMinScore', TEXT_WAKE_DEFAULTS.urgentMinScore), 0, 100, TEXT_WAKE_DEFAULTS.urgentMinScore))
  const echoSplitSentences = () => readOption(config, 'echoSplitSentences', ECHO_CLAUSE_DEFAULTS.splitSentences) !== false
  const echoClauseOptions = () => ({
    splitSentences: echoSplitSentences(),
    minClauseLength: Math.round(numberOption(readOption(config, 'echoMinClauseLength', ECHO_CLAUSE_DEFAULTS.minClauseLength), 3, 20, ECHO_CLAUSE_DEFAULTS.minClauseLength)),
    minClauseSimilarity: numberOption(readOption(config, 'echoMinClauseSimilarity', ECHO_CLAUSE_DEFAULTS.minClauseSimilarity), 0.5, 1, ECHO_CLAUSE_DEFAULTS.minClauseSimilarity),
  })
  const flashWakeEnabled = () => readOption(config, 'flashWakeEnabled', true) !== false
  const flashWakeGapSec = () => Math.round(numberOption(readOption(config, 'flashWakeGapSec', 60), 5, 600, 60))
  const flashWakeMaxPer10Min = () => Math.round(numberOption(readOption(config, 'flashWakeMaxPer10Min', 4), 0, 60, 4))
  const scareWakeEnabled = () => readOption(config, 'scareWakeEnabled', true) !== false
  const scareWakeFallbackSec = () => Math.round(numberOption(readOption(config, 'scareWakeFallbackSec', 4), 0, 30, 4))
  const textWakeShadow = () => readOption(config, 'textWakeShadow', false) === true
  /** Which text sources may wake the model: ocr (subtitle band) / clue / asr. */
  const textWakeKinds = () => {
    const raw = String(readOption(config, 'textWakeKinds', TEXT_WAKE_DEFAULTS.kinds) || '')
    const kinds = new Set(raw.split(',').map((kind) => kind.trim().toLowerCase()).filter((kind) => kind !== ''))
    return kinds.size === 0 ? new Set(TEXT_WAKE_DEFAULTS.kinds.split(',')) : kinds
  }
  /** Long-baseline diff (slow fades / gradual pans), window capture only. */
  const changeDrift = () => readOption(config, 'changeDrift', true) !== false
  const changeDriftSec = () => Math.round(numberOption(readOption(config, 'changeDriftSec', 4), 3, 5, 4))
  /** Busy target sessions merge pending wakes instead of dropping them. */
  const wakeMergeWhileBusy = () => readOption(config, 'wakeMergeWhileBusy', true) !== false

  // ---- puzzle overlay knobs (all inert while the overlay is off) ---------
  /**
   * Partition for the current video, frozen for the watch session: opening a
   * search or profile tab must not split story memory or the puzzle notebook,
   * while starting another video should. Only consulted when title
   * partitioning is on and no explicit memorySpace/puzzleGameId is set.
   */
  let videoPartitionFrozen = ''
  const puzzleGameId = () => {
    const raw = String(readOption(config, 'puzzleGameId', '')).trim().slice(0, 40)
    if (raw !== '') return raw
    // Zero-config: with title partitioning on, the notebook follows the video.
    if (memoryByVideoTitle() && (watcher.settings?.mode === 'window' || !watcher.running)) {
      const byVideo = videoPartitionFromTitle(agentState.title)
      if (byVideo !== '') return byVideo
      if (videoPartitionFrozen !== '') return videoPartitionFrozen
    }
    return ''
  }
  const puzzlePlaythrough = () => String(readOption(config, 'puzzlePlaythrough', '')).trim().slice(0, 24)
  const puzzleScanSec = () => Math.round(numberOption(readOption(config, 'puzzleScanSec', 30), 0, 300, 30))
  const puzzleClueRegion = () => String(readOption(config, 'puzzleClueRegion', 'full')).trim() || 'full'
  const puzzleOcrEnhance = () => readOption(config, 'puzzleOcrEnhance', true) !== false
  /** Puzzle replies may explain a step; they are still capped. */
  const puzzleMaxChars = () => Math.round(numberOption(readOption(config, 'puzzleMaxChars', 120), 40, 300, 120))
  const puzzleWritesPer10Min = () => Math.round(numberOption(readOption(config, 'puzzleWritesPer10Min', 12), 1, 60, 12))
  const puzzleTotalWritesPer10Min = () => Math.round(numberOption(readOption(config, 'puzzleTotalWritesPer10Min', 20), 1, 200, 20))
  const puzzleSolverPort = () => Math.round(numberOption(readOption(config, 'puzzleSolverPort', 8767), 1024, 65535, 8767))
  const puzzleEvidenceKeep = () => Math.round(numberOption(readOption(config, 'puzzleEvidenceKeep', 500), 50, 5000, 500))
  const puzzleScareMuteSec = () => Math.round(numberOption(readOption(config, 'puzzleScareMuteSec', 6), 0, 60, 6))
  const puzzleScareReaction = () => readOption(config, 'puzzleScareReaction', false) === true
  const puzzleTensionQuiet = () => readOption(config, 'puzzleTensionQuiet', true) !== false
  const puzzleSpoilerLog = () => readOption(config, 'puzzleSpoilerLog', true) !== false
  /** Light clue notices: at most one per this many seconds (0 = every clue). */
  const puzzleNoticeGapSec = () => Math.round(numberOption(readOption(config, 'puzzleNoticeGapSec', 120), 0, 3600, 120))
  /** Hint level a puzzle starts at; advancing needs the player's own request. */
  const puzzleHintDefault = () => Math.round(numberOption(readOption(config, 'puzzleHintDefault', 2), 0, 5, 2))
  /** Overlay policies: they only ever suppress watch actions, never rewrite them. */
  const puzzleWakePolicy = () => resolveWakePolicy(readOption(config, 'puzzleWakePolicy', 'coexist'))
  const puzzleBanterPolicy = () => resolveBanterPolicy(readOption(config, 'puzzleBanterPolicy', 'defer'))
  const puzzleOcrPriority = () => resolveOcrPriority(readOption(config, 'puzzleOcrPriority', 'subtitle'))
  const puzzlePromptBudget = () => Math.round(numberOption(readOption(config, 'puzzlePromptBudget', 300), 0, 800, 300))
  const puzzleSpoilerGuard = () => readOption(config, 'puzzleSpoilerGuard', true) !== false
  const puzzleShareQuota = () => readOption(config, 'puzzleShareQuota', true) !== false

  /**
   * Evidence behind every puzzle claim, with ids the model can quote.
   *
   * Declared after the puzzle readers on purpose: `puzzleEvidenceKeep()` is a
   * `const` arrow, so touching it during module init would hit the temporal dead
   * zone and take the whole plugin down (observed once in this build).
   * Rebuilt on each watch start so the ring capacity follows the current config;
   * `nextId` lives inside the store and never restarts, so an id from this
   * session can never point at a different moment later.
   */
  let evidence = createEvidenceStore({ capacity: puzzleEvidenceKeep() })
  let clueEvidenceScope = randomUUID()
  const confirmOcrClue = createOcrClueConfirmation()
  let puzzleSaveTail = Promise.resolve()
  let reviewMemory = null

  function clueEvidenceOrigin(insideVideo) {
    return { contextId: clueEvidenceScope, sceneId: `${watcher.segmentSeq}:${watcher.cuts}`,
      processName: captureScope.snapshot().proc || watcher.settings?.processName,
      windowTitle: agentState.title, captureMode: watcher.settings?.mode,
      ...(insideVideo === true ? { insideVideo: true } : {}) }
  }
  /** Pending handle of the static clue scan; null while it is off. */
  let puzzleScanTimer = null
  /** Timed full-frame sweep for ocrFrameMode='change'; null while not armed. */
  let ocrFrameSweepTimer = null
  /** Notice arbitration: a short batch window instead of two messages in one second. */
  const NOTICE_BATCH_MS = 250
  /**
   * How old the newest frame may be and still count as "the scene this clue
   * appeared in". Frames are saved on change, so a quiet dialogue can leave the
   * last one several seconds old; past this the picture is a different moment
   * and attaching it would show the model the wrong room.
   */
  const PUZZLE_NOTICE_FRAME_MAX_AGE_MS = 15_000
  /** How long the same clue value is treated as still on screen (clue channel only). */
  const CLUE_REPEAT_WINDOW_MS = 3_000
  const pendingNotices = []
  let noticeTimer = null

  /** Drop or flush the notice batch when the watch switch turns off. */
  function stopNoticeQueue() {
    if (noticeTimer !== null) {
      clearTimeout(noticeTimer)
      noticeTimer = null
    }
    pendingNotices.length = 0
    watcher.puzzle.pendingNotice = null
  }

  // ---- puzzle state (persisted next to the story memory) -----------------
  /**
   * Clues and puzzles for this game/playthrough.
   *
   * Split from the story memory on purpose: the answer vault and the clue table
   * are puzzle artifacts, and a spoiler rule that mixes them with "who is who"
   * is a spoiler rule that leaks.
   */
  let puzzleState = { clues: [], puzzles: [] }
  /** The `[谜题]` block, cached so the synchronous system prompt can read it. */
  let puzzleDigestCache = ''
  /** Set once the tables have been read from disk; tools load lazily before use. */
  let puzzleLoaded = false
  /** Write budget for model-driven clue/puzzle writes, separate from story memory. */
  const puzzleWriteLog = []

  /**
   * Directory for the puzzle tables.
   *
   * The story memory space is left alone (watch derivation stays authoritative);
   * the overlay nests under `<space>/puzzle/<game>/<playthrough>` so two runs of
   * the same game never inherit each other's answers, and a different game or a
   * different save slot cannot collide.
   */
  const puzzleDir = () => {
    const safe = (value, fallback) => {
      const cleaned = String(value || '').toLowerCase().replace(/[^\p{L}\p{N}_-]+/gu, '_').replace(/^_+|_+$/g, '')
      return cleaned === '' ? fallback : cleaned.slice(0, 40)
    }
    return join(memoryDir(), 'puzzle', safe(puzzleGameId(), 'default'), safe(puzzlePlaythrough(), 'default'))
  }

  /** Old flat directory from before the overlay split; read once for migration. */
  const legacyPuzzleDir = () => join(memoryDir(), 'puzzle')

  // ---- answer vault + optional solver sidecar ---------------------------
  /**
   * Plaintext answers for this process only.
   *
   * The disk file keeps sha256 + masked + revealed metadata; a restart loses the
   * plaintext on purpose (the plugin cannot reveal what it no longer holds), so
   * L4/L5 after a restart asks the player to re-solve first.
   */
  let vault = createVault()
  /** puzzleId → disk-safe vault metadata (never contains the answer). */
  let puzzleVaultMeta = {}
  /** Lazy Z3 sidecar: one attempt per session, never on the hot path. */
  const solverSidecar = { child: null, ready: false, starting: null, error: '', port: 0 }
  const solverScript = join(dirname(fileURLToPath(import.meta.url)), 'solver', 'service.py')

  /** Where the answer metadata lives (same nested puzzle directory). */
  const vaultFile = () => join(puzzleDir(), 'answer-vault.json')

  /** Read the on-disk vault metadata, tolerating a missing file. */
  async function readVaultMeta(dir = puzzleDir()) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'answer-vault.json'), 'utf8'))
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed
    } catch {
      // missing / hand-edited: fall through to empty
    }
    return {}
  }

  /** Persist the disk-safe metadata (never the plaintext). */
  async function saveVaultMeta() {
    try {
      const dir = puzzleDir()
      await mkdir(dir, { recursive: true })
      await writeFile(vaultFile(), JSON.stringify(puzzleVaultMeta, null, 2), 'utf8')
    } catch (error) {
      watcher.error = error instanceof Error ? error.message : String(error)
    }
  }

  /** Reset the in-memory vault for a fresh watch session. */
  function resetVaultForSession() {
    vault = createVault()
    puzzleVaultMeta = {}
  }

  // ---- world model (rooms / items) + content classification --------------
  /**
   * The room graph and item list for this game.
   *
   * Kept beside the clue table (same nested puzzle directory) so a save slot's
   * world does not mix with another run. The model observes; this state keeps the
   * graph consistent.
   */
  let worldState = { rooms: [], here: '', items: [] }
  /** Content-type records (main story / bonus menu / easter egg / credits / debug). */
  let contentTypes = []

  /** Read rooms.json, which stores `{rooms, here}`; tolerate old/corrupt files. */
  async function readWorldFile(dir = puzzleDir()) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'rooms.json'), 'utf8'))
      if (parsed && Array.isArray(parsed.rooms)) {
        return {
          rooms: parsed.rooms.filter((room) => room && typeof room === 'object'),
          here: String(parsed.here || ''),
        }
      }
    } catch {
      // missing: empty world
    }
    return { rooms: [], here: '' }
  }

  /** Persist the world model + content records. */
  async function saveWorldState(reason = 'update') {
    try {
      if (!canUseObservedMemory() || !puzzleLoaded) return
      const dir = puzzleDir()
      const snapshot = [{ rooms: worldState.rooms, here: worldState.here }, worldState.items, contentTypes].map((value) => JSON.stringify(value, null, 2))
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'rooms.json'), snapshot[0], 'utf8')
      await writeFile(join(dir, 'items.json'), snapshot[1], 'utf8')
      await writeFile(join(dir, 'content-types.json'), snapshot[2], 'utf8')
      void appendDecision({
        t: Date.now(),
        kind: 'world-save',
        reason,
        rooms: worldState.rooms.length,
        items: worldState.items.length,
        classifications: contentTypes.length,
      })
    } catch (error) {
      watcher.error = error instanceof Error ? error.message : String(error)
    }
  }

  /** One-line world state for the prompt appendix. */
  const worldDigestLine = () => formatWorldDigest(worldState, { budget: 160 })

  /** One-line content classification for the prompt appendix. */
  const contentDigestLine = () => formatContentDigest(contentTypes, { budget: 120 })

  /**
   * Is a known room name in this line? If it moved us, persist and log it.
   *
   * Cheap, additive and overlay-only: the subtitle channel's verdict is untouched.
   *
   * @param {string} text
   * @param {number} at
   */
  function noteWorldObservation(text, at) {
    if (!puzzleMode() || worldState.rooms.length === 0) return
    const inferred = inferHere(worldState, { text })
    if (inferred.roomId && inferred.roomId !== worldState.here) {
      worldState.here = inferred.roomId
      void saveWorldState('here-observed')
      void appendDecision({ t: at, kind: 'world-here', roomId: inferred.roomId, confidence: inferred.confidence })
      noteVisualCandidate('room', inferred.roomId, at)
    }
  }


  /** Merge a seal result into the metadata (keeping reveal history). */
  function rememberVaultMeta(puzzleId, meta) {
    if (!meta) return
    const previous = puzzleVaultMeta[puzzleId] || {}
    puzzleVaultMeta[puzzleId] = {
      sha256: meta.sha256,
      masked: meta.masked,
      length: meta.length,
      sealedAt: meta.sealedAt,
      revealed: Array.isArray(previous.revealed) ? previous.revealed : [],
    }
  }

  /**
   * Python candidates for the solver sidecar, most likely first.
   *
   * z3 is optional, so a candidate that starts but reports `z3:false` is killed
   * and the next one tried; only when every candidate fails does `ensureZ3()`
   * report unavailable.
   */
  function solverPythonCandidates() {
    const root = dirname(fileURLToPath(import.meta.url))
    const venv = join(root, 'ocr', 'venv', 'Scripts', 'python.exe')
    return [...new Set([
      process.env.DSH_PYTHON || '',
      venv,
      'python',
      'python3',
    ].filter(Boolean))]
  }

  /** Poll the sidecar health endpoint until it answers or the timeout passes. */
  async function waitSolverHealth(port, timeoutMs) {
    const deadline = Date.now() + timeoutMs
    while (Date.now() < deadline) {
      try {
        const response = await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(500) })
        if (response.ok) return true
      } catch {
        // not up yet
      }
      await new Promise((resolve) => setTimeout(resolve, 200))
    }
    return false
  }

  /**
   * Start the Z3 sidecar on demand.
   *
   * @returns {Promise<boolean>} true when a sidecar with a working z3 answers
   */
  async function ensureZ3() {
    if (solverSidecar.ready) return true
    if (solverSidecar.starting !== null) return solverSidecar.starting
    solverSidecar.starting = (async () => {
      const port = puzzleSolverPort()
      solverSidecar.port = port
      const client = createZ3Client({ baseUrl: `http://127.0.0.1:${port}` })
      for (const python of solverPythonCandidates()) {
        let child = null
        try {
          child = spawn(python, [solverScript, '--port', String(port)], { stdio: 'ignore', windowsHide: true })
        } catch {
          continue
        }
        try {
          const up = await waitSolverHealth(port, 4000)
          if (up) {
            const health = await client.health()
            if (health.ok && health.z3) {
              solverSidecar.child = child
              solverSidecar.ready = true
              solverSidecar.error = ''
              return true
            }
          }
        } finally {
          if (solverSidecar.child !== child) {
            try { child.kill() } catch { /* already gone */ }
          }
        }
      }
      solverSidecar.error = 'z3 未安装或侧车启动失败（pip install -r requirements-solver.txt）'
      return false
    })().finally(() => { solverSidecar.starting = null })
    return solverSidecar.starting
  }

  /** Kill the solver sidecar on switch-off; it is lazy, so usually absent. */
  function stopSolverSidecar() {
    if (solverSidecar.child !== null) {
      try { solverSidecar.child.kill() } catch { /* already gone */ }
    }
    solverSidecar.child = null
    solverSidecar.ready = false
  }

  /**
   * Run one spec: Node first, Z3 only when the spec needs it or Node gave up.
   *
   * @param {object} spec
   * @returns {Promise<{status:string,count:number,reason:string,elapsedMs:number,candidates?:any[]}>}
   */
  async function runSolver(spec) {
    const checked = validateSolverSpec(spec)
    if (!checked.ok) return { status: 'invalid', count: 0, reason: checked.reason, elapsedMs: 0 }
    const nodeResult = solvePuzzleSpec(spec, { timeoutMs: 2000 })
    if (spec.kind !== 'smt' && nodeResult.status !== 'unavailable') return nodeResult
    const ready = await ensureZ3()
    if (!ready) {
      return {
        status: 'unavailable',
        count: 0,
        reason: spec.kind === 'smt' ? solverSidecar.error : (nodeResult.reason || solverSidecar.error),
        elapsedMs: nodeResult.elapsedMs,
      }
    }
    const z3 = createZ3Client({ baseUrl: `http://127.0.0.1:${solverSidecar.port}` })
    const result = await z3.solve(spec)
    // The sidecar's /solve intentionally omits candidates; ask for the single
    // candidate when it claims uniqueness, so the plugin can seal it and keep the
    // "unique" promise without the model ever seeing it.
    if (result && result.status === 'unique') {
      const listed = await z3.enumerate(spec, 1)
      if (Array.isArray(listed.items) && listed.items.length === 1) {
        return { ...result, candidates: listed.items }
      }
    }
    return result
  }


  /** Read one JSON array, tolerating a missing or hand-edited file. */
  async function readPuzzleFile(dir, name) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, name), 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  /** Load the clue/puzzle tables and refresh the digest cache. */
  async function loadPuzzleState() {
    const dir = puzzleDir()
    const legacy = legacyPuzzleDir()
    const token = watcher.running ? captureToken() : null
    await puzzleSaveTail
    let clues = await readPuzzleFile(dir, 'clues.json')
    let puzzles = await readPuzzleFile(dir, 'puzzles.json')
    // Migration: builds before the overlay split stored both files directly under
    // <space>/puzzle/. Read them if the nested directory has nothing yet; the next
    // save writes the nested path and the old file is left untouched.
    if (clues.length === 0 && puzzles.length === 0) {
      clues = await readPuzzleFile(legacy, 'clues.json')
      puzzles = await readPuzzleFile(legacy, 'puzzles.json')
    }
    const [meta, world, items, types] = await Promise.all([
      readVaultMeta(dir), readWorldFile(dir), readPuzzleFile(dir, 'items.json'), readPuzzleFile(dir, 'content-types.json'),
    ])
    if (dir !== puzzleDir() || (token !== null && !captureValid(token))) return puzzleState
    puzzleState = { clues, puzzles }
    puzzleVaultMeta = meta
    for (const puzzle of puzzleState.puzzles) {
      if (puzzle && puzzle.vault && puzzle.puzzleId) puzzleVaultMeta[puzzle.puzzleId] = puzzle.vault
    }
    worldState = { ...world, items }
    contentTypes = types
    puzzleLoaded = true
    refreshPuzzleDigest()
    return puzzleState
  }

  /**
   * Make sure the tables are in memory before a tool touches them.
   *
   * The tools work with 盯屏 off, and a write against an empty in-memory state
   * would overwrite the persisted clue file. Lazy loading is what keeps "ask
   * about the puzzle while the switch is off" from destroying the file.
   */
  async function ensurePuzzleLoaded() {
    if (companionTurnToken !== null && !captureValid(companionTurnToken)) throw new Error('这个陪伴回合的采集目标已失效，请重试。')
    if (!canUseObservedMemory()) throw new Error('采集来源或记忆空间未确认，请确认目标或手填屏幕模式的记忆空间。')
    const token = captureToken()
    if (!puzzleLoaded) await loadPuzzleState()
    if (watcher.running && (!captureValid(token) || !puzzleLoaded)) throw new Error('采集目标已切换，请重试。')
  }

  /** Persist the tables, refresh the digest cache, and keep one decision-log line. */
  async function savePuzzleState(reason = 'update') {
    if (!canUseObservedMemory() || !puzzleLoaded) return
    refreshPuzzleDigest()
    watcher.puzzle.lastPuzzleChangeAt = Date.now()
    if (reason !== 'clue-observed' && reason !== 'narrative-clue') watcher.puzzle.lastPuzzleChangeSource = { kind: reason }
    const dir = puzzleDir()
    const snapshot = [puzzleState.clues, puzzleState.puzzles, puzzleVaultMeta].map((value) => JSON.stringify(value, null, 2))
    const counts = { clues: puzzleState.clues.length, puzzles: puzzleState.puzzles.length }
    const save = puzzleSaveTail.then(async () => {
      await mkdir(dir, { recursive: true })
      const path = join(dir, 'clues.json')
      const temporary = join(dir, '.clues-' + randomUUID() + '.tmp')
      try {
        await writeFile(temporary, snapshot[0], 'utf8')
        await rename(temporary, path)
      } finally {
        await rm(temporary, { force: true }).catch(() => {})
      }
      await writeFile(join(dir, 'puzzles.json'), snapshot[1], 'utf8')
      await writeFile(join(dir, 'answer-vault.json'), snapshot[2], 'utf8')
      void appendDecision({
        t: Date.now(),
        kind: 'puzzle-save',
        reason,
        ...counts,
      })
      return true
    }).catch((error) => {
      watcher.error = error instanceof Error ? error.message : String(error)
      return false
    })
    puzzleSaveTail = save
    return save
  }

  /** The puzzle currently in scope, with the level actually authorized. */
  function currentPuzzleFocus() {
    const scope = puzzleScope.snapshot().scope
    if (!scope || !scope.puzzleId) return null
    const puzzle = puzzleState.puzzles.find((row) => row.puzzleId === scope.puzzleId)
    if (!puzzle) return null
    const hint = puzzleScope.hintLevel({
      puzzleId: puzzle.puzzleId,
      segmentSeq: watcher.segmentSeq,
      room: puzzle.location || '',
      at: Date.now(),
    })
    return {
      puzzleId: puzzle.puzzleId,
      description: puzzle.description,
      target: puzzle.target || '',
      level: hint.level,
      authorized: hint.authorized,
    }
  }

  /** Rebuild the cached `[谜题]` block. */
  function refreshPuzzleDigest() {
    try {
      puzzleDigestCache = puzzleMode() ? formatPuzzleDigest(puzzleState, { focus: currentPuzzleFocus() }) : ''
    } catch {
      puzzleDigestCache = ''
    }
  }

  /**
   * Consume one unit of the model's puzzle write budget.
   *
   * Clue observations recorded from the screen bypass this: they are deduplicated
   * and cheap, and suppressing evidence would be worse than a long file. The
   * budget exists for model-authored updates, where a chatty loop is a real risk.
   *
   * @returns {{ok: boolean, reason?: string}}
   */
  function spendPuzzleWrite() {
    const now = Date.now()
    while (puzzleWriteLog.length > 0 && now - puzzleWriteLog[0] > 600_000) puzzleWriteLog.shift()
    if (puzzleWriteLog.length >= puzzleWritesPer10Min()) {
      return { ok: false, reason: '解谜写入预算用完了（' + puzzleWritesPer10Min() + ' 条/10 分钟）；先复用已有线索，或等一会儿再写。' }
    }
    // Second, harder ceiling shared with nothing else: a model that loops through
    // game_clues/game_puzzle cannot outrun it by alternating the two tools.
    if (puzzleWriteLog.length >= puzzleTotalWritesPer10Min()) {
      return { ok: false, reason: '解谜写入总量到顶了（' + puzzleTotalWritesPer10Min() + ' 条/10 分钟）；先读已有线索。' }
    }
    puzzleWriteLog.push(now)
    return { ok: true }
  }

  // ---- wake input knobs ---------------------------------------------------
  /** Names the transcriber should hear right; also the first cast hints for memory. */
  let activeVideoHotwords = ''
  /** Spellings the engine got wrong for those names: 听错→正确, per game. */
  let activeVideoAliases = new Map()
  const asrHotwordsByVideo = () => readOption(config, 'asrHotwordsByVideo', false) === true
  /** 动态热词总开关：关着时热词表只能读，不能由模型追加。 */
  const dynamicHotwords = () => readOption(config, 'dynamicHotwords', false) === true
  const asrMinConfidence = () => Math.min(1, Math.max(0, numberOption(readOption(config, 'asrMinConfidence', 0.55), 0, 1, 0.55)))
  const globalAsrHotwords = () => String(readOption(config, 'asrHotwords', '')).trim().slice(0, 400)
  const asrHotwords = () => asrHotwordsByVideo() && activeVideoHotwords !== '' ? activeVideoHotwords : globalAsrHotwords()
  const hotwordList = () => asrHotwords().split(/[,，;；、\s]+/).map((name) => name.trim()).filter((name) => name.length >= 2).slice(0, 20)
  /** How much recent speech rides in front of a wake; the dialogue lives there. */
  const wakeSpeechSec = () => Math.round(numberOption(readOption(config, 'wakeSpeechSec', 15), 5, 120, 15))
  const wakeSpeechLines = () => Math.round(numberOption(readOption(config, 'wakeSpeechLines', 4), 1, 10, 4))
  /** Hard cap for one wake line: a搭子 one-liner, not a report. */
  const wakeMaxChars = () => Math.round(numberOption(readOption(config, 'wakeMaxChars', 120), 20, 120, 120))
  /** Windows painted black before OCR/capture. Empty by default (see Config note). */
  const maskWindows = () => String(readOption(config, 'maskWindows', '')).split(/[,，;；\s]+/).map((name) => name.trim()).filter((name) => name.length > 0)
  const lockWindow = () => readOption(config, 'lockWindow', true) !== false
  const autoCharacter = () => readOption(config, 'memoryAutoCharacter', false) === true

  /**
   * How the dialogue band is cut out of the capture.
   *
   * `ocrBandRect` wins when it parses; otherwise the two fractions describe a
   * slice of the captured window. The defaults (0.55–0.90) keep a browser
   * player's control strip out of the band, which is what fed 「字草/字莫/倍速
   * 字幕1」 back as if it were dialogue.
   */
  function bandOptions({ local = false } = {}) {
    const rect = String(readOption(config, 'ocrBandRect', '')).trim()
    if (/^\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+$/.test(rect)) {
      const [x, y, w, h] = rect.split(',').map((value) => Math.round(Number(value)))
      if (w > 8 && h > 8) return { rect: [x, y, w, h], maxWidth: 1280 }
    }
    const top = numberOption(readOption(config, 'ocrBandTop', 0.55), 0, 1, 0.55)
    const bottom = numberOption(readOption(config, 'ocrBandBottom', 0.9), 0, 1, 0.9)
    const floor = Math.max(0, Math.min(top, bottom - 0.05))
    const ceiling = Math.min(1, Math.max(bottom, top + 0.05))
    const video = local ? null : activeVideoRect()
    if (video) {
      const [x, y, w, h] = video
      const start = Math.round(h * floor)
      const end = Math.round(h * ceiling)
      if (end - start >= 8) return { rect: [x, y + start, w, end - start], maxWidth: 1280 }
    }
    return { top: floor, bottom: ceiling, maxWidth: 1280 }
  }

  /**
   * The dialogue band as a vertical fraction range of the full frame.
   *
   * Windows OCR reads the whole window, so its line y values are fractions of
   * the frame while the band itself may be an explicit pixel rect; convert the
   * rect against the capture size reported at start().
   */
  function bandFractionRange() {
    const band = bandOptions()
    if (Array.isArray(band.rect)) {
      const height = Number(agentState.dimension && agentState.dimension.height) || 0
      if (height > 0) {
        return { floor: band.rect[1] / height, ceiling: (band.rect[1] + band.rect[3]) / height }
      }
    }
    return {
      floor: typeof band.top === 'number' ? band.top : 0.5,
      ceiling: typeof band.bottom === 'number' ? band.bottom : 1,
    }
  }

  /** Keep only the OCR lines that fall inside the dialogue band. */
  function windowsDialogueLines(lines) {
    const { floor, ceiling } = bandFractionRange()
    return lines.filter((line) => typeof line.y !== 'number' || (line.y >= floor && line.y <= ceiling))
  }

  // ---- pet display -------------------------------------------------------
  // The companion can hand its one-liners to an external window. `dsh-pet` is
  // the shipped backend; `webhook` exists so a hand-written Live2D window can
  // receive the same JSON later; `fish-withu` is the in-process "鱼你一起"
  // desktop pet (dsh-fish-withu). See lib/pet-backend.js for the contract.
  const petBackendKind = () => {
    const value = String(readOption(config, 'petBackend', 'off')).toLowerCase()
    return value === 'dsh-pet' || value === 'webhook' || value === 'standalone' || value === 'fish-withu'
      ? value
      : 'off'
  }
  const petEndpoint = () => String(readOption(config, 'petEndpoint', '')).trim()
  const petName = () => String(readOption(config, 'petName', 'main')).trim() || 'main'
  /** Standalone app listen port; only used by the standalone backend. */
  const standalonePort = () => Math.round(numberOption(readOption(config, 'standalonePort', STANDALONE_DEFAULT_PORT), 1024, 65535, STANDALONE_DEFAULT_PORT))
  /** Empty means "read the app's own config.json" (see lib/pet-backend.js). */
  const standaloneToken = () => String(readOption(config, 'standaloneToken', '')).trim().slice(0, 256)
  /**
   * One logical output stream for the standalone app. generation rises when the
   * watch stops, the backend changes or the source changes; seq is monotonic
   * across the plugin's lifetime (the app rejects a non-increasing seq).
   */
  const standaloneStream = { id: 'dsh-game-companion', generation: 1, seq: 0, active: false, timer: null, lastLogAt: 0 }
  /**
   * The standalone backend, memoised per (port, token, generation).
   *
   * Every caller used to build a fresh one, which re-resolved the app's
   * config.json whenever no token was configured — once per lease tick and once
   * per bubble. One instance per generation shares the settings cache instead;
   * `standaloneBackendFor` is a hoisted declaration further below.
   */
  const standaloneBackend = () => standaloneBackendFor(standaloneStream.generation)
  /** Where a line falls in the app's lifetime table (one place, not per caller). */
  const standaloneLineKind = (entry) => (entry.petWindow === 'puzzle' ? 'puzzle' : entry.petWindow === 'wake' ? 'wake' : 'reply')
  const petDurationMs = () => Math.round(numberOption(readOption(config, 'petDurationMs', 8000), 1000, 60000, 8000))

  /**
   * The dsh-fish-withu pet, or null when that plugin is not loaded.
   *
   * Both plugins run in one Host process, so the "鱼你一起" pet exposes a
   * `fishWithU` service instead of a loopback endpoint. The lookup is lazy:
   * installing, starting or reloading the pet plugin needs no companion restart.
   */
  const petFishWithU = () => {
    try {
      const pet = ctx.get('fishWithU')
      return pet !== null && typeof pet === 'object' ? pet : null
    } catch {
      return null
    }
  }

  /**
   * Her `bubbleMaxChars`, read live from the in-process service.
   *
   * The companion cannot assume 26: the player may have changed it, and a line
   * shaped to the wrong budget either splits on her side or wastes room. A
   * missing/old service falls back to her documented default.
   */
  const fishWithuBubbleLimit = () => {
    try {
      const pet = petFishWithU()
      const snapshot = pet && typeof pet.status === 'function' ? pet.status() : null
      const limit = Number(snapshot && snapshot.config ? snapshot.config.bubbleMaxChars : NaN)
      return Number.isFinite(limit) && limit >= 4 && limit <= 120 ? Math.round(limit) : 26
    } catch {
      return 26
    }
  }

  /**
   * The widest bubble the active backend shows without splitting it again.
   *
   * 2026-12-10 review: splitting used the companion's own cap (28 watch / 32
   * puzzle), but 鱼你一起 wraps at her `bubbleMaxChars` (26 by default). A 26–32
   * glyph line therefore passed our split step and was cut into two bubbles *by
   * her* — the player asked for a rule that never splits a line that already fits
   * a bubble, so our limit has to be her limit.
   *
   * @param {'fish'|'puzzle'|'fact'} marker
   * @returns {number} grapheme budget for one bubble on the active backend
   */
  const petBubbleBudget = (marker) => {
    const cap = marker === 'puzzle' ? PET_PUZZLE_CAP : Math.min(PET_LINE_CAP, petMaxChars())
    if (petBackendKind() !== 'fish-withu') return cap
    return Math.max(8, Math.min(cap, fishWithuBubbleLimit()))
  }

  /**
   * Stop the standalone pet and cancel what it has not played yet.
   *
   * A player who starts talking owns the turn (2026-12-07: a queued line landed
   * after the player asked). The app cancels by generation, so the sequence
   * number has to move forward too — reusing it would be rejected as stale.
   *
   * @param {string} reason short label for the decision log
   * @returns {boolean} true when a cancel was actually requested
   */
  function interruptPetPlayback(reason) {
    if (petBackendKind() !== 'standalone' || !standaloneStream.active) return false
    const backend = standaloneBackend()
    if (typeof backend.updateStream !== 'function') return false
    // The app rejects any generation at or below cancelledUpTo, so the cancel
    // itself takes the next generation and the *following* message needs one
    // more (measured on a live app: sending generation 2 after cancelling 2
    // answered 409 stale-generation).
    const cancelledGeneration = (Number(standaloneStream.generation) || 0) + 1
    standaloneStream.generation = cancelledGeneration + 1
    standaloneStream.seq = (Number(standaloneStream.seq) || 0) + 1
    void appendDecision({ t: Date.now(), kind: 'playback-interrupt', action: 'cancel', reason, generation: cancelledGeneration })
    detach(backend.updateStream({
      generation: cancelledGeneration,
      seq: standaloneStream.seq,
      leaseMs: 0,
      cancelled: true,
      reason: String(reason || 'player-ask').slice(0, 40),
    }).catch(() => null), 'pet-cancel')
    return true
  }
    /** Bubble length cap; a pet bubble is one glance, not a paragraph. */
  const petMaxChars = () => Math.round(numberOption(readOption(config, 'petMaxChars', 28), 16, 28, 28))
  /** Only lines the model explicitly marked as worth telling reach the pet. */
  const petOnlyMarked = () => readOption(config, 'petOnlyMarked', true) !== false
  /**
   * 裁切与排队交给桌宠自己。
   *
   * 鱼你一起自己就会按 `bubbleMaxChars` 拆条、自己排队；这一侧再切一次（28 字、
   * 最多三条）只是先把内容丢掉一段，再排一次队就是把同一件事做两遍。打开后整段
   * 原文直接递过去，本地的气泡预算与 FIFO 都空转。
   *
   * 只对能在自己那一侧拆条并排队的后端生效：dsh-pet 与 webhook 没有这个概念，
   * 关掉预算的话一句 300 字会一次糊在它们的气泡上。
   */
  const petDelegateToPet = () => readOption(config, 'petDelegateToPet', false) === true
  const petDelegatesNative = () => petDelegateToPet() && petBackendKind() === 'fish-withu'
  /** 气泡「人味」：默认关；只作用于 🐟 正文，不碰谜题句和事实句。 */
  const toneEnabled = () => readOption(config, 'toneEnabled', false) === true
  const toneStrength = () => {
    const value = String(readOption(config, 'toneStrength', 'light')).toLowerCase()
    return value === 'normal' ? 'normal' : 'light'
  }
  /** 人味的两道整句保护：默认开；剧情向游戏可以关掉「引号/数字」那一道。 */
  const toneGuardSpans = () => readOption(config, 'toneGuardSpans', true) !== false
  const toneGuardSerious = () => readOption(config, 'toneGuardSerious', true) !== false
  /** 同一拍重试得到同一句：seed 由 beatId 决定，而不是每次随机。 */
  function seedFromBeat(id) {
    let hash = 2166136261
    for (const ch of String(id || '')) {
      hash ^= ch.codePointAt(0) || 0
      hash = Math.imul(hash, 16777619)
    }
    return hash >>> 0
  }
  /** Let the pet read the line aloud through its own TTS. */
  const petSpeak = () => readOption(config, 'petSpeak', true) !== false
  const petAnimations = () => readOption(config, 'petAnimations', true) !== false
  /** 鱼你一起：把六种标签翻译成她的情绪与 〔身体指令〕（默认开）。 */
  const fishWithUScriptEnabled = () => readOption(config, 'fishWithUScript', true) !== false
  /** 鱼你一起：语气词开关（默认关，会真的出声）。 */
  const fishWithUToneEnabled = () => readOption(config, 'fishWithUTone', false) === true
  const fishWithURequireTag = () => readOption(config, 'fishWithURequireTag', false) === true
  // Honor the old Fish with U override until the user explicitly picks a mode.
  const markedRepliesOnly = () => petOnlyMarked() || (petBackendKind() === 'fish-withu' && fishWithURequireTag())
  // The saved chat preference belongs to highlights mode only.
  const petChatReplyEnabled = () => !markedRepliesOnly() || readOption(config, 'petChatReplyEnabled', true) !== false
  const decisionLog = () => readOption(config, 'decisionLog', true) !== false

  // ---- banter mode -------------------------------------------------------
  // "有料判断" keeps the pet quiet; banter is the opposite: it reacts to the
  // dialogue itself, one beat at a time. Off by default.
  const banterMode = () => {
    const mode = String(readOption(config, 'banterMode', 'off')).toLowerCase()
    return mode === 'lines' || mode === 'facts' ? mode : 'off'
  }
  const hudRect = () => String(readOption(config, 'hudRect', '')).trim()
  const dedicatedWatchDialogue = () => readOption(config, 'dedicatedWatchDialogue', false) === true
  const watchDialogue = createWatchDialogueRouter({
    controller: () => ctx.get('sessionController'),
    dedicated: dedicatedWatchDialogue,
    shadow: () => shadowMode(),
    fallbackId: 'session-' + randomUUID(),
  })
  const banterShadow = () => readOption(config, 'banterShadow', false) === true
  /** Shadow run: compose, log, never deliver. */
  const shadowMode = () => readOption(config, 'shadowMode', false) === true
  const silentReviewEnabled = () => readOption(config, 'silentReviewEnabled', false) === true
  let reviewEpoch = 0
  let reviewSince = 0
  let reviewForeground = 0
  const reviewKey = () => JSON.stringify([reviewEpoch, captureToken(), puzzleGameId(), puzzlePlaythrough(), observedAudioTrusted()])
  const reviewActive = () => silentReviewEnabled() && !shadowMode() && captureValid()
  const sessionIdOf = (agent) => agent?.session?.id || agent?.session?.header?.id || agent?.id
  function reviewAgent() {
    const id = watchDialogue.targetId()
    try {
      const registry = ctx.get('agents')
      return registry?.get?.(id)
        ?? registry?.list?.()?.find((agent) => sessionIdOf(agent) === id)
        ?? (sessionIdOf(watcher.notifyAgent) === id ? watcher.notifyAgent : null)
    } catch { return null }
  }
  /**
   * Which chat model answers a wake.
   *
   * The player switches models mid-day, so a latency number is only meaningful
   * next to the model that produced it. The label is read from the session that
   * received the notice; without a selection it stays '' rather than a guess.
   */
  function modelLabelOf(agent) {
    try {
      const selection = agent?.model?.current?.() ?? null
      const provider = String(selection?.provider || '')
      const model = String(selection?.model || '')
      if (model === '') return ''
      return provider === '' ? model : provider + '/' + model
    } catch { return '' }
  }
  const notifyModelLabel = () => modelLabelOf(watcher.notifyAgent)
  const silentReview = createSilentReview({
    getContext: () => {
      const agent = reviewAgent()
      return {
        enabled: reviewActive(), sourceKey: reviewKey(),
        busy: reviewForeground > 0 || agent?.status === 'running' || inboxDepth(agent).total > 0
          || watcher.busyWake.text !== '' || watcher.heldWakes.size > 0 || noticeTimer !== null
          || (watcher.textWake.timer !== null && !textWakeShadow()) || consolidateState.inFlight,
      }
    },
    run: (request) => {
      let llm, selection
      try {
        llm = ctx.get('llm')
        selection = reviewAgent()?.model?.current?.() ?? ctx.get('agentDefaultModel')?.currentSelection?.()
      } catch { return { skipped: 'no-route' } }
      return runSilentReviewCall({ ...request, llm, selection })
    },
    getReviewCandidates: collectReviewCandidates,
    onProposals: applyReviewProposals,
    onDecision: (event) => { void appendDecision({ t: Date.now(), kind: 'silent-review', ...event }) },
  })
  const reviewBatches = new WeakMap()
  const loggedReviewSuggestions = new Set()
  const reviewTerms = (text) => String(text || '').match(/[\p{Script=Han}]{2,}|[a-z\d]{2,}/giu) || []

  function collectReviewCandidates(snapshot) {
    if (snapshot.reason === 'reply' || !snapshot.evidence.some((row) => ['ocr', 'clue', 'asr'].includes(row.source))) return []
    const scope = clueEvidenceScope
    const rows = evidence.list({ limit: 250 }).filter((row) => row.contextId === scope)
    const clues = puzzleLoaded && puzzleMode() ? puzzleState.clues.filter((row) => row.evidenceScope === scope && row.reviewStatus !== 'invalidated') : []
    const trusted = selectClueReviewCandidates({ clues, puzzles: puzzleState.puzzles, evidence: rows, limit: 3 })
    const batch = new Map(trusted.map((candidate) => [candidate.clueId, { candidate, row: clues.find((row) => row.clueId === candidate.clueId) }]))
    const material = snapshot.evidence.filter((row) => ['ocr', 'clue', 'asr'].includes(row.source)).map((row) => row.text).join('\n')
    const related = (text) => reviewTerms(text).some((word) => material.includes(word)
      || (word.length >= 3 && Array.from({ length: word.length - 2 }, (_, i) => word.slice(i, i + 3)).some((part) => material.includes(part))))
    const extra = []
    if (puzzleLoaded && puzzleMode()) {
      for (const row of puzzleState.clues.slice().reverse()) {
        if (extra.length >= 2) break
        if (row.reviewStatus === 'invalidated' || batch.has(row.clueId)) continue
        const suspectedChrome = clueSourceNoise({ ...clueEvidenceOrigin(), source: 'ocr', region: 'clue', text: row.value })
        if (!suspectedChrome && !related(row.value)) continue
        extra.push({ id: row.clueId, kind: '旧线索·仅建议', text: row.value })
      }
    }
    if (reviewMemory?.dir === memoryDir()) {
      const { characters, events, summary } = reviewMemory.state
      const person = characters.find((row) => row.known !== false && [row.name, ...(row.aliases ?? [])].some((name) => name && material.includes(name)))
      if (person) extra.push({ id: 'person-1', kind: '人物·仅建议', text: [person.name, person.role, person.identity, ...(person.facts ?? []).filter((fact) => fact.known !== false).map((fact) => fact.text)].filter(Boolean).join(' ') })
      const story = events.slice().reverse().find((row) => row.known !== false && related(row.summary || row.text))
      const storyText = story?.summary || story?.text || (related(summary?.text) ? summary.text : '')
      if (storyText) extra.push({ id: 'story-1', kind: '剧情·仅建议', text: storyText })
    }
    // Candidate projection creates a new snapshot. Keep the immutable old rows
    // on the shared evidence array, whose identity survives that projection.
    reviewBatches.set(snapshot.evidence, { scope, key: reviewKey(), dir: puzzleDir(), batch })
    return [...trusted.map((row) => ({ id: row.clueId, kind: row.reason === 'external-evidence' ? '线索·外部来源' : '线索·可能误读',
      text: row.reason === 'external-evidence' ? `${row.value}，原读数：${rows.find((item) => row.evidenceIds.includes(item.evId))?.text || ''}` : row.value,
      evidenceIds: row.evidenceIds })), ...extra].filter((row) => !vault.leaks(row.text).leak)
  }

  function applyReviewProposals(proposals, candidates, snapshot) {
    const context = reviewBatches.get(snapshot.evidence)
    if (!context || context.scope !== clueEvidenceScope || context.key !== reviewKey() || context.dir !== puzzleDir() || !reviewActive()) return
    const rows = evidence.list({ limit: 250 }).filter((row) => row.contextId === context.scope)
    const evidenceIds = (proposal) => [...new Set(proposal.refs.flatMap((id) => snapshot.evidence.find((row) => row.id === id)?.evidenceIds || (/^ev_\d+$/.test(id) ? [id] : [])))];
    let changed = false
    for (const proposal of proposals) {
      const sent = candidates.find((candidate) => candidate.id === proposal.id)
      if (!sent || vault.leaks(proposal.text || '').leak || vault.leaks(proposal.reason).leak) continue
      const refs = evidenceIds(proposal)
      if (!refs.length || refs.some((id) => !rows.some((row) => row.evId === id))) continue
      const entry = context.batch.get(proposal.id)
      const action = proposal.action === 'invalidate' ? 'quarantine' : proposal.action
      const [decision] = entry && puzzleLoaded && puzzleMode() && puzzleState.clues.includes(entry.row) && action !== 'suggest'
        ? validateClueReviewChanges({ changes: [{ action, clueId: proposal.id, evidenceIds: refs, value: proposal.text }],
          candidates: [entry.candidate], clues: puzzleState.clues, puzzles: puzzleState.puzzles, evidence: rows }) : []
      const at = Date.now()
      const after = decision?.value ?? proposal.text
      const revision = { at, action, before: entry?.row.value ?? sent.text, ...(after ? { after } : {}),
        evidence: decision?.evidenceIds ?? refs, reason: proposal.reason, basis: decision?.reason || 'model-proposal' }
      const apply = decision?.status === 'apply' && spendPuzzleWrite().ok
      if (apply) {
        const updated = { ...entry.row, reviewHistory: [...(entry.row.reviewHistory ?? []), revision] }
        if (action === 'quarantine') updated.reviewStatus = 'invalidated'
        else {
          updated.value = decision.value
          updated.evidence = decision.evidenceIds
        }
        puzzleState.clues = puzzleState.clues.map((row) => row === entry.row ? updated : row)
        // Evidence remains available in the ring and audit log. The recent
        // automatic puzzle digest must stop quoting the superseded reading.
        watcher.puzzle.clues = watcher.puzzle.clues.filter((row) => !(row.value === entry.row.value && entry.row.evidence.includes(row.evId)))
        changed = true
      }
      const key = JSON.stringify([context.key, sent.kind, proposal.id, revision.before, revision.after, action])
      if (apply || !loggedReviewSuggestions.has(key)) {
        if (loggedReviewSuggestions.size >= 100) loggedReviewSuggestions.delete(loggedReviewSuggestions.values().next().value)
        loggedReviewSuggestions.add(key)
        void appendDecision({ t: at, kind: 'memory-review', status: apply ? 'applied' : 'suggestion', target: proposal.id, targetKind: sent.kind, ...revision })
      }
    }
    if (changed) void savePuzzleState('clue-reviewed').then((saved) => {
      if (!saved) void appendDecision({ t: Date.now(), kind: 'memory-review', status: 'save-failed' })
    })
  }

  function resetSilentReview() {
    reviewMemory = null
    loggedReviewSuggestions.clear()
    reviewEpoch += 1
    reviewSince = Date.now()
    silentReview.reset()
  }
  function silentReviewBlock(token) {
    if (!reviewActive() || !captureValid(token)) return ''
    return silentReview.renderNote({ rejectItem: (item) => puzzleMode() && puzzleSpoilerGuard() && vault.leaks(item.text).leak })
  }
  const silentReviewScopeFields = new Set(['silentReviewEnabled', 'shadowMode', 'puzzleGameId', 'puzzlePlaythrough', 'audioChannels', 'dedicatedWatchDialogue', 'captureRect', 'ocrBandRect', 'videoBoxSource'])
  ctx.on('loader/volatile-update', (paths) => {
    if (paths.some(([key]) => silentReviewScopeFields.has(key))) resetSilentReview()
    if (paths.some(([key]) => ['captureRect', 'ocrBandRect', 'ocrBandTop', 'ocrBandBottom', 'ocrEngine', 'videoBoxSource'].includes(key))) flashOcr.interrupt()
  })
  ctx.on('agent/status', ({ agent, status }) => {
    if (!reviewActive() || sessionIdOf(agent) !== watchDialogue.targetId()) return
    if (status === 'running') silentReview.interrupt()
    else if (status === 'idle') silentReview.wake()
  })
  const banterEverySec = () => Math.round(numberOption(readOption(config, 'banterEverySec', 90), 30, 600, 90))
  /** 'fixed' keeps the old knob; 'adaptive' asks lib/banter-trigger for a beat gap. */
  const banterPace = () => (readOption(config, 'banterPace', 'adaptive') === 'fixed' ? 'fixed' : 'adaptive')
  /**
   * The gap before the next beat.
   *
   * Until the first beat of a session there is no sampled gap, so the configured
   * minimum still applies; after that the gap is rolled once per beat from the
   * scene, the player's recent activity and the length of the last line.
   */
  const banterGapMs = () => {
    if (banterPace() === 'fixed') return Math.max(0, banterEverySec()) * 1000
    const sampled = Number(watcher.banterGapMs)
    if (Number.isFinite(sampled) && sampled > 0) return sampled
    return Math.max(0, banterEverySec()) * 1000
  }
  /** Roll the next gap after a beat: adaptive only, so 'fixed' stays deterministic. */
  function scheduleNextBanterGap(sceneKind = 'dialogue') {
    if (banterPace() === 'fixed') {
      watcher.banterGapMs = 0
      return 0
    }
    const rolled = nextGapMsFromConfig({
      sceneKind,
      now: Date.now(),
      playerBusyAt: watcher.puzzle.lastPlayerAskAt,
      lastLineChars: watcher.lastBanterChars,
      baseSec: banterEverySec(),
      maxSec: Math.max(banterEverySec(), 130),
    })
    watcher.banterGapMs = rolled.gapMs
    return rolled.gapMs
  }
  /** 0 disables splitting, which restores the historical cut-at-budget behaviour. */
  const petSplitSegments = () => Math.round(numberOption(readOption(config, 'petSplitSegments', 3), 0, 3, 3))
  const memoryFactsPerCharacter = () => Math.round(numberOption(readOption(config, 'memoryFactsPerCharacter', 2), 0, 2, 2))
  const changeLocalCut = () => readOption(config, 'changeLocalCut', true) !== false
  const changeAreaCut = () => readOption(config, 'changeAreaCut', true) !== false
  const audioChannelSetting = () => String(readOption(config, 'audioChannels', '')).trim()
  const audioSettingsKey = () => JSON.stringify([audioChannelSetting(), audioSource(), asrEngine(),
    readOption(config, 'asrApiUrl', ''), readOption(config, 'asrApiKeyEnv', '')])
  const audioChannels = () => {
    const raw = audioChannelSetting()
    if (raw === '') return normalizeChannels(audioSource())
    try {
      const parsed = JSON.parse(raw)
      if (Array.isArray(parsed)) return normalizeChannels(parsed)
    } catch { /* malformed explicit config must not reactivate legacy capture */ }
    return { channels: [], warnings: ['invalid-audio-channels'] }
  }
  const audioConfigured = () => audioChannelSetting() !== '' || audioSource() !== ''
  const sceneRegions = () => {
    const raw = readOption(config, 'sceneRegions', '')
    if (typeof raw !== 'string' || raw.trim() === '') return normalizeRegions({})
    try {
      return normalizeRegions(JSON.parse(raw))
    } catch {
      return normalizeRegions({})
    }
  }
  const sceneIconMap = () => {
    const raw = readOption(config, 'sceneIconMap', '')
    if (raw === null || raw === undefined || raw === '') return {}
    if (typeof raw === 'object') return raw
    try {
      const parsed = JSON.parse(String(raw))
      return parsed !== null && typeof parsed === 'object' ? parsed : {}
    } catch {
      return {}
    }
  }
  const visionConfig = () => {
    const configured = Math.round(numberOption(readOption(config, 'visionVlmPort', 11434), 1, 65535, 11434))
    return normalizeVisionConfig({
      enabled: readOption(config, 'visionVlm', false) === true,
      model: readOption(config, 'visionVlmModel', ''),
      maxPer10Min: readOption(config, 'visionVlmMaxPer10Min', 6),
      // Passed explicitly: normalizeVisionConfig falls back to 4000 ms, which no
      // local vision model can meet, so leaving it out is what caused 129/129 timeouts.
      timeoutMs: Math.round(numberOption(readOption(config, 'visionVlmTimeoutMs', 12000), 1000, 60000, 12000)),
      // 8768 was the old sidecar skeleton; Ollama itself listens on 11434.
      port: configured === 8768 ? 11434 : configured,
    })
  }
  const banterWindowSec = () => Math.round(numberOption(readOption(config, 'banterWindowSec', 30), 10, 120, 30))
  /** Beat rhythm: 'events' only when the moment scores high enough. */
  const banterTrigger = () => (String(readOption(config, 'banterTrigger', 'lines')).toLowerCase() === 'events' ? 'events' : 'lines')
  const banterMinScore = () => Math.round(numberOption(readOption(config, 'banterMinScore', 50), 20, 100, 50))
  /** Replace the default banter instruction with the player's own wording. */
  const useCustomBanterPrompt = () => readOption(config, 'useCustomBanterPrompt', false) === true
  const banterPrompt = () => String(readOption(config, 'banterPrompt', '')).trim().slice(0, 300)

  // ---- story memory ---------------------------------------------------------
  const memoryEnabled = () => readOption(config, 'memoryEnabled', true) !== false
  const memoryByVideoTitle = () => readOption(config, 'memoryByVideoTitle', false) === true
  const memoryWritesPer10Min = () => Math.round(numberOption(readOption(config, 'memoryWritesPer10Min', 3), 1, 20, 3))  /** One folder per game or video; the name has to be safe as a path segment. */
  const memorySpace = () => {
    // An explicit space always wins. Otherwise video mode can use the real window
    // title; the puzzle layer nests under whatever story space is active here.
    const raw = String(readOption(config, 'memorySpace', '')).trim()
    if (raw !== '') return cleanMemorySpace(raw)
    if (memoryByVideoTitle() && (watcher.settings?.mode === 'window' || (!watcher.running && agentState.title))) {
      const byVideo = videoPartitionFromTitle(agentState.title)
      if (byVideo !== '') {
        videoPartitionFrozen = byVideo
        return byVideo
      }
      // A search, profile or dashboard tab keeps the current video's space
      // instead of forking a new one for every tab the player opens.
      if (videoPartitionFrozen !== '') return videoPartitionFrozen
      // The first title of a session can be a plain window title (tests, screen
      // mode): keep the historical "any title partitions" contract and freeze
      // it so a later tab switch cannot fork it.
      const legacy = memorySpaceFromVideoTitle(agentState.title)
      if (legacy !== '') {
        videoPartitionFrozen = legacy
        return legacy
      }
    }
    const source = (watcher.running && captureValid() ? captureScope.snapshot().proc : '')
      || String(readOption(config, 'processName', '')).trim()
      || String(readOption(config, 'windowTitle', '')).trim()
      || 'default'
    return cleanMemorySpace(source)
  }
  /** Root directory for all story-memory spaces. */
  const memoryRootDir = () => {
    const out = String(readOption(config, 'outDir', '')).trim()
    return out !== '' ? out : join(dirname(fileURLToPath(import.meta.url)), 'memory')
  }
  /** Base directory: one subfolder per game or video. */
  const memoryDir = () => join(memoryRootDir(), memorySpace())

  // ---- global memory (cross-game, cross-session) -------------------------
  const globalMemoryEnabled = () => readOption(config, 'globalMemoryEnabled', false) === true
  const globalMemoryAutoWrite = () => readOption(config, 'globalMemoryAutoWrite', true) !== false
  const globalMemoryInject = () => readOption(config, 'globalMemoryInject', true) !== false
  const globalMemoryMaxChars = () => Math.round(numberOption(readOption(config, 'globalMemoryMaxChars', 360), 120, 1200, 360))
  const globalMemoryMaxFacts = () => Math.round(numberOption(readOption(config, 'globalMemoryMaxFacts', 800), 20, 5000, 800))
  const globalMemoryRecallLimit = () => Math.round(numberOption(readOption(config, 'globalMemoryRecallLimit', 6), 1, 20, 6))
  const globalMemoryRetentionDays = () => Math.round(numberOption(readOption(config, 'globalMemoryRetentionDays', 0), 0, 3650, 0))
  const globalMemoryRootDir = () => memoryRootDir()
  const globalMemoryCompactEnabled = () => readOption(config, 'globalMemoryCompactEnabled', true) !== false
  const globalMemoryMaxFactsPerScope = () => Math.round(numberOption(readOption(config, 'globalMemoryMaxFactsPerScope', 120), 20, 1000, 120))
  const globalMemoryArchive = () => readOption(config, 'globalMemoryArchive', true) !== false
  const globalMemoryArchiveKeepDays = () => Math.round(numberOption(readOption(config, 'globalMemoryArchiveKeepDays', 180), 0, 3650, 180))
  /** Mirror policy for new writes; unknown values fall back to card mode. */
  const globalMemoryMirrorMode = () => {
    const value = String(readOption(config, 'globalMemoryMirrorMode', 'card')).trim().toLowerCase()
    return value === 'off' || value === 'raw' ? value : 'card'
  }
  const globalMemoryDigestCards = () => Math.round(numberOption(readOption(config, 'globalMemoryDigestCards', 2), 0, 4, 2))
  /**
   * Compaction owns retention when enabled: it archives instead of discarding,
   * and keeps one summary per game plus a per-game budget.
   */
  const globalMemoryPruneOptions = () => (globalMemoryCompactEnabled()
    ? { maxFacts: 1_000_000, retentionDays: 0 }
    : { maxFacts: globalMemoryMaxFacts(), retentionDays: globalMemoryRetentionDays() })

  /** Run one compaction pass and persist the result. */
  async function compactGlobalMemory(root = globalMemoryRootDir()) {
    const store = await loadGlobalStore(root)
    const result = await compactGlobalStore(root, store, {
      maxPerScope: globalMemoryMaxFactsPerScope(),
      maxTotal: globalMemoryMaxFacts(),
      retentionDays: globalMemoryRetentionDays(),
      archive: globalMemoryArchive(),
      archiveKeepDays: globalMemoryArchiveKeepDays(),
      // Card mode owns the store's shape: one record per game, the rest archived.
      cardFirst: globalMemoryMirrorMode() === 'card',
    })
    await saveGlobalStore(root, store)
    return result
  }

  /** The block that rides in front of a wake, or '' when the feature is off. */
  async function globalMemoryDigest(skipScope = '') {
    if (!globalMemoryEnabled() || !globalMemoryInject()) return ''
    try {
      const store = await loadGlobalStore(globalMemoryRootDir())
      pruneGlobalStore(store, globalMemoryPruneOptions())
      return formatGlobalDigest(store, {
        maxChars: globalMemoryMaxChars(),
        maxFacts: 3,
        maxCards: globalMemoryDigestCards(),
        currentScope: memorySpace(),
        skipScope,
      })
    } catch {
      return ''
    }
  }

  /**
   * Mirror one game_memory write into the global store.
   * Only explicit, already-validated writes reach here; nothing is inferred.
   */
  async function mirrorToGlobalMemory(input, space) {
    if (!globalMemoryEnabled() || !globalMemoryAutoWrite()) return
    const kind = String((input && input.kind) || 'event')
    // `card` keeps one record per game: the recap, rebuilt from the saved state so
    // the cast and the open questions ride in its meta. Raw events are exactly what
    // the card replaces; raw mode below is the 0.18 behaviour, kept for debugging.
    const mode = globalMemoryMirrorMode()
    if (mode === 'off') return
    let fact = null
    if (mode === 'card') {
      if (kind !== 'summary') return
      let state = null
      try {
        state = await loadMemory(join(memoryRootDir(), space))
      } catch {
        return
      }
      const card = buildGameCard({
        scope: space,
        scopeTitle: String(agentState.title || space),
        state,
        source: 'manual',
      })
      if (card === null) return
      fact = {
        kind: 'summary',
        key: card.key,
        text: card.text,
        meta: card.meta,
        characters: Array.isArray(card.meta.cast) ? card.meta.cast : [],
      }
    } else if (kind === 'character') {
      const name = String((input && input.name) || '').trim()
      if (name === '') return
      const role = String((input && input.role) || '').trim()
      fact = { kind: 'character', text: role === '' ? name : name + '：' + role, characters: [name] }
    } else if (kind === 'summary') {
      const text = String((input && (input.text ?? input.summary)) || '').trim()
      if (text === '') return
      const coversAt = Number(input && input.coversAt)
      fact = {
        kind: 'summary',
        key: globalCardKey(space),
        text,
        meta: { source: 'manual', ...(Number.isFinite(coversAt) && coversAt > 0 ? { coversAt: Math.round(coversAt) } : {}) },
      }
    } else if (kind === 'thread' || kind === 'resolve') {
      const question = String((input && input.question) || '').trim()
      if (question === '') return
      fact = { kind, text: question }
    } else {
      const text = String((input && input.summary) || '').trim()
      if (text === '') return
      fact = { kind: 'event', text, characters: Array.isArray(input && input.characters) ? input.characters : [] }
    }
    try {
      await addGlobalFact(globalMemoryRootDir(), {
        scope: space,
        scopeTitle: String(agentState.title || space).slice(0, 80),
        layer: ['observation', 'inference', 'hypothesis'].includes(input && input.layer) ? input.layer : 'observation',
        ...fact,
      }, globalMemoryPruneOptions())
      if (globalMemoryCompactEnabled()) await compactGlobalMemory()
    } catch {
      /* a global mirror write must never fail the game memory write */
    }
  }

  // ---- memory consolidation: fold a stretch of story into one recap ---------
  //
  // Policy lives in lib/memory-consolidate.js; this block owns the clock, the one
  // background call and the file writes. Everything is gated on memoryConsolidate
  // (off by default), so with the switch off no timer is ever armed and every
  // write path stays exactly as 0.18 had it.
  const memoryConsolidate = () => readOption(config, 'memoryConsolidate', false) === true
  const consolidateState = {
    timer: null, dueAt: 0, inFlight: false, disabled: false, failures: 0,
    rateLog: [], lastAttemptAt: 0, lastMaterialAt: 0, lastEndingAt: 0,
    watchStartedAt: 0, attempts: 0, lastResult: '',
  }
  const consolidateActive = () => memoryConsolidate() && !shadowMode() && memoryEnabled() && captureValid()
  const silentReviewBusy = () => (typeof silentReview.isRunning === 'function' ? silentReview.isRunning() : false)

  /** Same definition of "the player's turn" the silent review uses. */
  function consolidateFrontBusy() {
    try {
      const agent = reviewAgent()
      return reviewForeground > 0 || agent?.status === 'running' || inboxDepth(agent).total > 0
        || watcher.busyWake.text !== '' || watcher.heldWakes.size > 0 || noticeTimer !== null
        || (watcher.textWake.timer !== null && !textWakeShadow())
    } catch {
      return true
    }
  }

  function clearConsolidateTimer() {
    if (consolidateState.timer !== null) {
      clearTimeout(consolidateState.timer)
      loopTimers.delete(consolidateState.timer)
    }
    consolidateState.timer = null
    consolidateState.dueAt = 0
  }

  /** One timer for all five triggers: an earlier due time wins, a later one waits. */
  function scheduleConsolidate(delayMs = 0) {
    if (!consolidateActive() || consolidateState.disabled) return
    const now = Date.now()
    const due = now + Math.max(0, Math.round(Number(delayMs) || 0))
    if (consolidateState.timer !== null && consolidateState.dueAt <= due) return
    clearConsolidateTimer()
    consolidateState.dueAt = due
    const handle = setTimeout(() => {
      consolidateState.timer = null
      consolidateState.dueAt = 0
      loopTimers.delete(handle)
      void consolidateTick()
    }, Math.max(0, due - now))
    consolidateState.timer = handle
    loopTimers.add(handle)
  }

  function resetConsolidateSession() {
    clearConsolidateTimer()
    consolidateState.disabled = false
    consolidateState.failures = 0
    consolidateState.rateLog = []
    consolidateState.attempts = 0
    consolidateState.lastAttemptAt = 0
    consolidateState.watchStartedAt = Date.now()
    consolidateState.lastMaterialAt = Date.now()
    consolidateState.lastEndingAt = 0
    consolidateState.lastResult = ''
  }

  /** A story write landed: the buffer trigger may now be one event closer. */
  function noteConsolidateMaterial() {
    if (!consolidateActive() || consolidateState.disabled) return
    consolidateState.lastMaterialAt = Date.now()
    scheduleConsolidate(2500)
  }

  /** An ending card reached a delivered wake: leave room for the staff/title lines. */
  function noteConsolidateEnding() {
    if (!consolidateActive() || consolidateState.disabled) return
    consolidateState.lastEndingAt = Date.now()
    consolidateState.lastMaterialAt = Date.now()
    scheduleConsolidate(8000)
  }

  /** Beats the current recap does not cover yet. */
  function consolidateWindow(state) {
    const watermark = summaryWatermark(state.summary)
    const rows = (Array.isArray(state.events) ? state.events : [])
      .filter((item) => item && item.summary && item.layer !== 'hypothesis' && item.known !== false)
      .filter((item) => !(Number(item.at) > 0 && Number(item.at) <= watermark))
    return { uncovered: rows.length, keyUncovered: rows.filter((item) => item.importance === 'key').length }
  }

  async function consolidateTick() {
    if (!consolidateActive() || consolidateState.disabled || consolidateState.inFlight) return
    const space = memorySpace()
    if (space === '') return
    const dir = join(memoryRootDir(), space)
    let state
    try {
      state = await loadMemory(dir)
    } catch {
      return
    }
    // The space may have changed while the files were read; a recap written into
    // the wrong game is worse than a missed opportunity.
    if (!consolidateActive() || memorySpace() !== space) return
    if (silentReviewBusy()) {
      scheduleConsolidate(4000)
      return
    }
    if (consolidateFrontBusy()) {
      scheduleConsolidate(5000)
      return
    }
    const now = Date.now()
    const { uncovered, keyUncovered } = consolidateWindow(state)
    const decision = evaluateConsolidation({
      now,
      endingFresh: consolidateState.lastEndingAt > 0 && now - consolidateState.lastEndingAt < 20_000,
      uncovered,
      keyUncovered,
      sessionAttempts: consolidateState.attempts,
      lastAttemptAt: consolidateState.lastAttemptAt,
      lastSummaryAt: Number(state.summary?.at) || 0,
      watchedMs: consolidateState.watchStartedAt > 0 ? now - consolidateState.watchStartedAt : 0,
      idleMs: consolidateState.lastMaterialAt > 0 ? now - consolidateState.lastMaterialAt : 0,
      rateLog: consolidateState.rateLog,
      inFlight: consolidateState.inFlight,
      shadow: shadowMode(),
      captureValid: captureValid(),
      contentType: 'main_story',
      limits: CONSOLIDATE_LIMITS,
    })
    if (!decision.fire) {
      if (decision.waitMs > 0) scheduleConsolidate(Math.min(decision.waitMs, 60_000))
      return
    }
    await runConsolidation({ space, dir, state, reason: decision.reason })
  }

  /** One attempt. Never throws: a failed recap must stay invisible to the player. */
  async function runConsolidation({ space, dir, state, reason }) {
    if (consolidateState.inFlight || consolidateState.disabled) return false
    if (!memoryConsolidate() || shadowMode() || !memoryEnabled()) return false
    // One background call at a time: the silent review owns the lane if it is mid-flight.
    if (silentReviewBusy()) return false
    // The front turn may have started between the tick's check and this call.
    if (reason !== 'exit' && consolidateFrontBusy()) {
      scheduleConsolidate(5000)
      return false
    }
    let llm
    let selection
    try {
      llm = ctx.get('llm')
      selection = reviewAgent()?.model?.current?.() ?? ctx.get('agentDefaultModel')?.currentSelection?.()
    } catch {
      return false
    }
    if (!llm || !selection) {
      consolidationFailure('no-route')
      return false
    }
    consolidateState.inFlight = true
    consolidateState.lastAttemptAt = Date.now()
    consolidateState.attempts += 1
    consolidateState.rateLog = consolidateState.rateLog
      .filter((stamp) => consolidateState.lastAttemptAt - stamp < 600_000)
      .concat(consolidateState.lastAttemptAt)
    try {
      const result = await runConsolidationAttempt({
        call: (request) => runSilentReviewCall({ ...request, llm, selection }),
        state,
        space,
        title: String(agentState.title || space),
        reason,
        leaks: puzzleMode() && puzzleSpoilerGuard() ? (text) => vault.leaks(text).leak : null,
        model: selection?.provider && selection?.model ? selection.provider + '/' + selection.model : '',
        limits: CONSOLIDATE_LIMITS,
      })
      if (!result.ok) {
        consolidationFailure(result.reason)
        return false
      }
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, 'summary.json'), JSON.stringify(result.summary, null, 2), 'utf8')
      const card = buildGameCard({
        scope: space,
        scopeTitle: String(agentState.title || space),
        state: { ...state, summary: result.summary },
        source: 'auto',
        phase: reason === 'exit' ? 'finished' : '',
      })
      if (card !== null && globalMemoryEnabled()) {
        try {
          await addGlobalFact(globalMemoryRootDir(), {
            scope: card.scope,
            scopeTitle: card.scopeTitle,
            kind: 'summary',
            key: card.key,
            text: card.text,
            meta: card.meta,
            characters: Array.isArray(card.meta.cast) ? card.meta.cast : [],
            layer: 'observation',
          }, globalMemoryPruneOptions())
          if (globalMemoryCompactEnabled()) await compactGlobalMemory()
        } catch {
          /* the recap is already safe on disk; the card can be rebuilt */
        }
      }
      consolidateState.failures = 0
      consolidateState.lastResult = 'ok'
      void appendDecision({
        t: Date.now(), kind: 'memory-consolidate', status: 'ok', reason, space,
        covered: result.snapshot.stats.uncovered, chars: result.summary.text.length, card: card !== null,
      })
      return true
    } catch (error) {
      consolidationFailure(error?.status === 429 ? 'rate-limit' : 'error')
      return false
    } finally {
      consolidateState.inFlight = false
    }
  }

  /** 120 s → 300 s → 600 s; three in a row turn automation off for this session. */
  function consolidationFailure(reason) {
    consolidateState.failures += 1
    consolidateState.lastResult = String(reason || 'unknown').slice(0, 80)
    const wait = reason === 'rate-limit'
      ? 120_000
      : [120_000, 300_000, 600_000][Math.min(2, Math.max(0, consolidateState.failures - 1))]
    if (consolidateState.failures >= 3) {
      consolidateState.disabled = true
      clearConsolidateTimer()
    } else if (consolidateActive()) {
      scheduleConsolidate(wait)
    }
    void appendDecision({
      t: Date.now(), kind: 'memory-consolidate', status: 'failed', reason: consolidateState.lastResult,
      failures: consolidateState.failures, disabled: consolidateState.disabled,
    })
  }

  /**
   * Last chance for a run that is about to disappear: load the old space's files,
   * fold whatever the recap does not cover, and write there. Called before the
   * space is reset and before capture stops, so it never depends on the watcher
   * still running.
   */
  async function flushConsolidation(space = memorySpace(), reason = 'exit') {
    if (!memoryConsolidate() || shadowMode() || !memoryEnabled() || space === '') return false
    if (consolidateState.inFlight || consolidateState.disabled) return false
    // The exit recap counts against the same six-per-session ceiling: a long run
    // must not end up with seven calls because the last one had a special name.
    if (consolidateState.attempts >= CONSOLIDATE_LIMITS.maxPerSession) return false
    const dir = join(memoryRootDir(), space)
    let state
    try {
      state = await loadMemory(dir)
    } catch {
      return false
    }
    if (consolidateWindow(state).uncovered < 1) return false
    return runConsolidation({ space, dir, state, reason })
  }

  const consolidateScopeFields = new Set(['memoryConsolidate', 'memoryEnabled', 'shadowMode', 'globalMemoryEnabled'])
  ctx.on('loader/volatile-update', (paths) => {
    if (!paths.some(([key]) => consolidateScopeFields.has(key))) return
    if (!memoryConsolidate() || shadowMode()) clearConsolidateTimer()
    else scheduleConsolidate(1500)
  })

  function memoryIdentity() {
    const hand = String(readOption(config, 'memorySpace', '')).trim()
    const source = captureScope.snapshot()
    if (watcher.running && !captureValid()) return { space: '', basis: 'target-unconfirmed' }
    if (hand) return { space: cleanMemorySpace(hand), basis: 'manual' }
    if (watcher.running && source.mode !== 'window') return { space: '', basis: 'screen-needs-manual-space' }
    if (watcher.running && !memoryByVideoTitle() && /^(?:msedge|chrome|firefox|chromium|brave|opera|vivaldi)(?:\.exe)?$/i.test(source.proc)) {
      return { space: '', basis: 'browser-needs-title-or-manual-space' }
    }
    if (watcher.running && memoryByVideoTitle() && !source.title.trim()) return { space: '', basis: 'title-unconfirmed' }
    return { space: memorySpace(), basis: memoryByVideoTitle() && agentState.title ? 'title' : source.proc ? 'process' : 'configured-target' }
  }
  const canUseObservedMemory = () => (!watcher.running || captureValid()) && memoryIdentity().space !== ''
  let memorySwitchChain = Promise.resolve()
  function queuePuzzleLoad() {
    if (!puzzleMode() || !canUseObservedMemory()) return Promise.resolve()
    const token = captureToken()
    memorySwitchChain = memorySwitchChain.then(() => {
      if (captureValid(token) && !puzzleLoaded && canUseObservedMemory()) return loadPuzzleState()
    }).catch((error) => { watcher.error = error instanceof Error ? error.message : String(error) })
    return memorySwitchChain
  }

  function stopTitlePoll() {
    if (titlePollTimer !== null) {
      const handle = titlePollTimer
      titlePollTimer = null
      clearTimeout(handle)
      loopTimers.delete(handle)
    }
  }

  function resetMemoryScopedState(previousTitle, nextTitle, reason = 'title-change') {
    // Fold the outgoing space before the title/space changes underneath it; the
    // write goes to the space captured here, not to whatever comes next.
    void flushConsolidation(memorySpace(), 'exit')
    resetSilentReview()
    const space = memorySpace()
    void appendDecision({
      t: Date.now(),
      kind: 'memory-switch',
      reason,
      from: previousTitle,
      to: nextTitle,
      space,
    })
    nounTracker.reset()
    setScene('dialogue', 0)
    watcher.segmentSeq += 1
    scareGate.reset()
    sceneEvidence.reset()
    puzzleScope.reset()
    segmentTracker.reset()
    visualEvents.reset()
    watcher.puzzle.lastConfirmedScareAt = 0
    watcher.puzzle.lastPlayerAskAt = 0
    watcher.puzzle.lastPlayerAskId = ''
    autoCharacterSeen.clear()
    autoCharacterHits.clear()
    memoryWriteLog.length = 0
    puzzleWriteLog.length = 0
    stopNoticeQueue()
    watcher.textEvents = []
    watcher.lastText = ''
    watcher.recentScreenLines = []
    watcher.endingSeenAt = 0
    watcher.lastEndingWakeAt = 0
    watcher.lastEndingMarker = ''
    watcher.wrapUpPending = false
    watcher.wrapUpSent = false
    watcher.lastWakeScreen = ''
    watcher.lastWakeScreenAt = 0
    resetTextWakeState()
    watcher.seenLines.clear()
    watcher.mutedRepeats.clear()
    watcher.repeatCounts.clear()
    puzzleLoaded = false
    puzzleState = { clues: [], puzzles: [] }
    worldState = { rooms: [], here: '', items: [] }
    contentTypes = []
    puzzleDigestCache = ''
    resetVaultForSession()
    detach(reloadVideoHotwords(), 'video-hotwords')
    if (watcher.puzzle) {
      watcher.puzzle.clues = []
      watcher.puzzle.clueSeq = 0
      watcher.puzzle.seenClues = new Map()
      watcher.puzzle.lastClueAt = 0
      watcher.puzzle.lastPuzzleChangeAt = 0
      watcher.puzzle.pendingNotice = null
    }
    if (watcher.running) void queuePuzzleLoad()
  }

  async function readMemoryFile(dir, name) {
    try {
      const parsed = JSON.parse(await readFile(join(dir, name), 'utf8'))
      return Array.isArray(parsed) ? parsed : []
    } catch {
      return []
    }
  }

  /** The whole space. Small by construction: caps live in lib/memory.js. */
  async function loadMemory(dir = memoryDir()) {
    let summary = null
    try {
      const parsed = JSON.parse(await readFile(join(dir, 'summary.json'), 'utf8'))
      if (parsed && typeof parsed === 'object' && typeof parsed.text === 'string') summary = parsed
    } catch {
      summary = null
    }
    return {
      characters: await readMemoryFile(dir, 'characters.json'),
      threads: await readMemoryFile(dir, 'threads.json'),
      events: await readMemoryFile(dir, 'events.json'),
      summary,
    }
  }

  async function listMemorySpaces() {
    const root = memoryRootDir()
    let entries = []
    try { entries = await readdir(root, { withFileTypes: true }) } catch { return [] }
    const rows = []
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      const dir = join(root, entry.name)
      let updatedAt = 0
      try { updatedAt = (await stat(join(dir, 'summary.json'))).mtimeMs } catch {
        try { updatedAt = (await stat(dir)).mtimeMs } catch { /* ignore */ }
      }
      rows.push({ space: entry.name, path: dir, current: entry.name === memorySpace(), updatedAt })
    }
    return rows.sort((a, b) => b.updatedAt - a.updatedAt)
  }

  async function loadVideoHotwords() {
    activeVideoHotwords = ''
    activeVideoAliases = new Map()
    if (!asrHotwordsByVideo() || !canUseObservedMemory()) return
    const dir = memoryDir()
    const token = captureToken()
    try {
      const text = (await readFile(join(dir, 'hotwords.txt'), 'utf8')).trim().slice(0, 400)
      let aliases = new Map()
      try {
        aliases = parseAliasText((await readFile(join(dir, 'hotword-aliases.txt'), 'utf8')).slice(0, 2000))
      } catch {}
      if (dir === memoryDir() && (!watcher.running || captureValid(token))) {
        activeVideoHotwords = text
        activeVideoAliases = aliases
      }
    } catch {
      activeVideoHotwords = ''
      activeVideoAliases = new Map()
    }
  }

  async function saveVideoHotwords(value) {
    const text = String(value === undefined || value === null ? '' : value).trim().slice(0, 400)
    const dir = memoryDir()
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'hotwords.txt'), text + '\n', 'utf8')
    activeVideoHotwords = text
  }

  /** The "听错→正确" map. It never rewrites a transcript; it rides in front of the model. */
  async function saveVideoAliases(map) {
    const dir = memoryDir()
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'hotword-aliases.txt'), formatAliasText(map) + '\n', 'utf8')
    activeVideoAliases = map instanceof Map ? map : new Map()
  }

  async function reloadVideoHotwords() {
    const previous = activeVideoHotwords
    await loadVideoHotwords()
    if (previous === activeVideoHotwords) return
    if (watcher.audioRunning && audioConfigured() && asrEngine() !== '') {
      await stopAudioCapture()
      await startAudioCapture()
    }
  }

  async function saveMemory(state, dir = memoryDir()) {
    await mkdir(dir, { recursive: true })
    await writeFile(join(dir, 'characters.json'), JSON.stringify(state.characters, null, 2), 'utf8')
    await writeFile(join(dir, 'threads.json'), JSON.stringify(state.threads, null, 2), 'utf8')
    await writeFile(join(dir, 'events.json'), JSON.stringify(state.events, null, 2), 'utf8')
    if (state.summary) await writeFile(join(dir, 'summary.json'), JSON.stringify(state.summary, null, 2), 'utf8')
  }

  /** The digest that rides in front of every wake and banter message. */
  /**
   * Names the digest already knows, for the third-person mark on speech lines.
   *
   * Cached for a few seconds because the wake path reads it and the digest reads
   * the same file a moment later; two reads per beat is not worth saving, but
   * two reads per line of a five-line block would be.
   *
   * @returns {Promise<string[]>}
   */
  async function memoryCastNames() {
    const now = Date.now()
    if (watcher.castNamesAt > 0 && now - watcher.castNamesAt < 5000) return watcher.castNames
    if (!memoryEnabled() || !canUseObservedMemory()) return []
    try {
      const state = await loadMemory(memoryDir())
      const names = (Array.isArray(state.characters) ? state.characters : [])
        .filter((item) => item && item.known !== false && item.name)
        .map((item) => String(item.name))
        .slice(0, 12)
      watcher.castNames = names
      watcher.castNamesAt = now
      return names
    } catch {
      return watcher.castNames
    }
  }

  async function memoryDigest() {
    const local = await localMemoryDigest()
    const global = await globalMemoryDigest(local === '' ? '' : memorySpace())
    return [local, global].filter((part) => part !== '').join('\n')
  }

  async function localMemoryDigest() {
    if (!memoryEnabled() || !canUseObservedMemory()) return ''
    const token = captureToken()
    const dir = memoryDir()
    try {
      const state = await loadMemory(dir)
      if (reviewActive() && captureValid(token) && dir === memoryDir()) reviewMemory = { dir, state }
      // Facts ride next to each character, so 「华音(病人)：只记得名字」 is available
      // without a second round trip; 0 keeps the old digest shape exactly.
      return captureValid(token) && dir === memoryDir()
        ? formatDigest(state, { maxFactsPerCharacter: memoryFactsPerCharacter() })
        : ''
    } catch {
      return ''
    }
  }

  /**
   * Append one line to today's decision log.
   *
   * The point is evidence, not telemetry: a debrief built from the session alone
   * can only infer whether the model wrote memory, whether a bubble was replaced
   * and how long a reply took. Those are decisions this plugin makes, so it
   * records them itself. Failures are swallowed — logging must never break play.
   */
  async function appendDecision(entry) {
    if (decisionLog() === false) return
    try {
      const out = String(readOption(config, 'outDir', '')).trim()
      const base = out !== '' ? out : dirname(fileURLToPath(import.meta.url))
      const dir = join(base, 'logs')
      await mkdir(dir, { recursive: true })
      const day = new Date().toISOString().slice(0, 10)
      await appendFile(join(dir, 'decisions-' + day + '.jsonl'), JSON.stringify(entry) + '\n', 'utf8')
    } catch {
      /* a log write is never worth an error in the chat */
    }
  }

  /** Rolling write budget so one chatty beat cannot fill the space. */
  const memoryWriteLog = []

  /**
   * Append one evidence entry to today's evidence log.
   *
   * The in-memory ring is bounded, but a debrief has to replay the whole session:
   * every observation that could become a claim gets one JSONL line with its
   * frame, region and OCR score. Failures are swallowed — logging must never
   * break play.
   *
   * @param {object} entry evidence store entry
   */
  async function appendEvidenceLog(entry) {
    if (decisionLog() === false) return
    try {
      const out = String(readOption(config, 'outDir', '')).trim()
      const base = out !== '' ? out : dirname(fileURLToPath(import.meta.url))
      const dir = join(base, 'logs')
      await mkdir(dir, { recursive: true })
      const day = new Date().toISOString().slice(0, 10)
      await appendFile(join(dir, 'evidence-' + day + '.jsonl'), JSON.stringify(entry) + '\n', 'utf8')
    } catch {
      /* a log write is never worth an error in the chat */
    }
  }

  /**
   * Attach an evidence id to one dialogue/voice observation, in puzzle mode only.
   *
   * Watch mode predates evidence and must keep its exact behaviour, so this is a
   * no-op there — including no extra log writes.
   *
   * @param {object} input
   * @returns {string} the evId, or '' when not in puzzle mode
   */
  function noteEvidence(input) {
    if (!puzzleMode()) return ''
    // 引用必须指向还能打开的帧：OCR 读的是临时 band 裁图，用完即删，
    // 直接引用它会让复盘打包缺帧（上一轮 120 张里缺 20 张，全是 band）。
    const cited = durableFrame((input && input.frame) || '', watcher.lastPath || '')
    const entry = evidence.add({
      ...clueEvidenceOrigin(input?.insideVideo),
      ...input,
      t: Number(input && input.t) || Date.now(),
      source: (input && input.source) || 'ocr',
      frame: cited.frame,
      region: String((input && input.region) || ''),
      text: String((input && input.text) || ''),
      score: Number(input && input.score) || 0,
      kind: (input && input.kind) || 'line',
      ...(Number.isFinite(Number(input && input.legibilityPx)) ? { legibilityPx: Number(input.legibilityPx) } : {}),
    })
    void appendEvidenceLog(entry)
    return entry.evId
  }

  /** Keep a frame that backs a clue until the session ends. */
  function pinEvidenceFrame(evId, at = Date.now()) {
    const entry = evidence.get(String(evId || ''))
    if (!entry || !entry.frame) return
    watcher.pinnedFrames.set(entry.frame, at)
    while (watcher.pinnedFrames.size > 200) {
      const oldest = [...watcher.pinnedFrames.entries()].sort((a, b) => a[1] - b[1])[0]
      if (!oldest) break
      watcher.pinnedFrames.delete(oldest[0])
    }
  }

  /**
   * Receipt for a clue-directed `game_look`.
   *
   * A clue read is a correctness read: the frame gets an evidence id so the model
   * can cite it later, and the legibility estimate says out loud when the glyphs
   * are too small to trust. The watch-default look does not pay for either.
   *
   * @param {string} path saved frame
   * @param {string} text lines the OCR pass read off that frame
   * @returns {Promise<{evId?: string, glyphPx: number, readable: boolean, textNote?: string}>}
   */
  async function clueLookReceipt(path, text) {
    let size = null
    try {
      size = pngSize(await readFile(path))
    } catch {
      size = null
    }
    const glyphPx = size ? Math.round(size.height * GLYPH_SHARE * 10) / 10 : 0
    const readable = glyphPx === 0 ? true : glyphPx >= MIN_GLYPH_PX
    const evId = noteEvidence({
      source: 'ocr',
      frame: path,
      region: 'look',
      text: String(text || '').slice(0, 160),
      kind: 'frame',
      legibilityPx: glyphPx,
    })
    if (evId !== '') pinEvidenceFrame(evId)
    return {
      ...(evId !== '' ? { evId } : {}),
      glyphPx,
      readable,
      ...(readable ? {} : { textNote: '（字高约 ' + glyphPx + 'px，偏小：用 game_look cell 放大，或先把游戏窗口放大再读。）' }),
    }
  }

  /**
   * Settings that change how a session behaves, recorded with every config write.
   *
   * The debrief of a round cannot answer "why did this happen" without the
   * settings that produced it: round 5's analysis blamed a missing echo filter
   * that had existed all along, because the configuration was not in the data.
   */
  function configSnapshot() {
    const key = (name) => readOption(config, name, '')
    return {
      ...branchConfigValues(),
      captureMode: key('captureMode'),
      windowCaptureBackend: normalizeWindowCaptureBackend(key('windowCaptureBackend')),
      windowTitle: String(key('windowTitle') || ''),
      processName: String(key('processName') || ''),
      captureRect: String(key('captureRect') || ''),
      autoVideoBox: autoVideoBox(), videoBoxIntervalSec: videoBoxIntervalMs() / 1000,
      ocrBandRect: String(key('ocrBandRect') || ''),
      ocrFrameMode: ocrFrameMode(),
      ocrFrameSweepSec: ocrFrameSweepSec(),
      ocrFrameDedupe: ocrFrameDedupe(),
      ocrFrameCloudConsent: ocrFrameCloudConsent(),
      ocrFrameCloudMaxPer10Min: ocrFrameCloudMaxPer10Min(),
      lockWindow: key('lockWindow') !== false,
      petBackend: String(key('petBackend') || ''),
      standalonePort: numberOption(key('standalonePort'), 1024, 65535, STANDALONE_DEFAULT_PORT),
      petSpeak: key('petSpeak') !== false,
      fishWithUScript: key('fishWithUScript') !== false,
      fishWithUTone: key('fishWithUTone') === true,
      fishWithURequireTag: fishWithURequireTag(),
      petDelegateToPet: petDelegatesNative(),
      petOnlyMarked: key('petOnlyMarked') !== false,
      audioSource: String(key('audioSource') || ''),
      audioChannels: audioChannelSetting(),
      asrEngine: String(key('asrEngine') || ''),
      asrHotwords: String(key('asrHotwords') || ''),
      asrHotwordsByVideo: key('asrHotwordsByVideo') === true,
      asrMinConfidence: key('asrMinConfidence'),
      asrSounds: key('asrSounds') !== false,
      memoryEnabled: key('memoryEnabled') !== false,
      memoryByVideoTitle: key('memoryByVideoTitle') === true,
      memoryAutoCharacter: key('memoryAutoCharacter') !== false,
      autoNotify: key('autoNotify') === true || key('autoNotify') === 'on',
      textWakeEnabled: key('textWakeEnabled') !== false,
      silentReviewEnabled: silentReviewEnabled(),
      textWakeMinScore: key('textWakeMinScore'),
      textWakeGapSec: key('textWakeGapSec'),
      textWakeMaxPer10Min: key('textWakeMaxPer10Min'),
      textWakeKinds: String(key('textWakeKinds') || ''),
      textWakeStaticSec: key('textWakeStaticSec'),
      textWakeDedupeSec: key('textWakeDedupeSec'),
      textWakeShadow: key('textWakeShadow') === true,
      changeDrift: key('changeDrift') !== false,
      changeDriftSec: key('changeDriftSec'),
      wakeMergeWhileBusy: key('wakeMergeWhileBusy') !== false,
      wakePromptPreset: wakePromptPreset(),
      wakePrompt: customWakePrompt(),
      wakePromptEffective: wakePromptEffective(),
      notifyMinGapMs: key('notifyMinGapMs'),
      notifyUnlimited: key('notifyUnlimited') === true,
      notifyMaxPer10Min: key('notifyMaxPer10Min'),
      banterMode: String(key('banterMode') || 'off'),
      hudRect: hudRect(), banterShadow: banterShadow(), shadowMode: shadowMode(), dedicatedWatchDialogue: dedicatedWatchDialogue(), trustAudioSource: observedAudioTrusted(),
      banterTrigger: String(key('banterTrigger') || ''),
      banterEverySec: key('banterEverySec'),
      banterWindowSec: key('banterWindowSec'),
      wakeSpeechSec: key('wakeSpeechSec'),
      wakeSpeechLines: key('wakeSpeechLines'),
      wakeMaxChars: key('wakeMaxChars'),
      intervalMs: key('intervalMs'),
      changeThreshold: key('changeThreshold'),
      minGapMs: numberOption(key('minGapMs'), 0, 600000, 3000),
      // 小 VLM 的**生效值**而不是配置里的原始值：4000 ms 的模块默认让上一轮
      // 巡场 129/129 全超时，而快照里一个 vision 字段都没有，事后无从解释。
      visionVlm: visionConfig().enabled,
      visionVlmModel: visionConfig().model,
      visionVlmPort: visionConfig().port,
      visionVlmMaxPer10Min: visionConfig().maxPer10Min,
      visionVlmTimeoutMs: visionConfig().timeoutMs,
      visionSalient: visionSalient(),
      visionAmbient: visionAmbient(),
      // P0 骨架开关的生效值：默认关即今天的采集与唤醒行为。
      sheetColumnsPolicy: key('sheetColumnsPolicy') === 'count' ? 'count' : 'legibility',
      wakeSheet: key('wakeSheet') === true,
      screenProbeAgent: key('screenProbeAgent') !== false,
      requireLook: key('requireLook') === true,
      // Which product the session ran as, plus the puzzle knobs. Without these a
      // debrief cannot explain "why did it stay quiet the whole time".
      gameMode: puzzleMode() ? MODE_PUZZLE : 'watch',
      puzzleGameId: String(key('puzzleGameId') || ''),
      puzzlePlaythrough: String(key('puzzlePlaythrough') || ''),
      puzzleScanSec: key('puzzleScanSec'),
      puzzleClueRegion: String(key('puzzleClueRegion') || 'full'),
      puzzleOcrEnhance: key('puzzleOcrEnhance') !== false,
      puzzleMaxChars: key('puzzleMaxChars'),
      puzzleWritesPer10Min: key('puzzleWritesPer10Min'),
      puzzleEvidenceKeep: key('puzzleEvidenceKeep'),
      puzzleScareMuteSec: key('puzzleScareMuteSec'),
      puzzleScareReaction: key('puzzleScareReaction') === true,
      puzzleNoticeGapSec: key('puzzleNoticeGapSec'),
      puzzleHintDefault: key('puzzleHintDefault'),
      // Overlay policies and their result counters: a debrief has to be able to
      // explain a suppressed wake without guessing the settings.
      puzzleWakePolicy: String(key('puzzleWakePolicy') || 'coexist'),
      puzzleBanterPolicy: String(key('puzzleBanterPolicy') || 'defer'),
      puzzlePromptBudget: key('puzzlePromptBudget'),
      puzzleOcrPriority: String(key('puzzleOcrPriority') || 'subtitle'),
      puzzleSpoilerGuard: key('puzzleSpoilerGuard') !== false,
      puzzleShareQuota: key('puzzleShareQuota') !== false,
      puzzleTotalWritesPer10Min: key('puzzleTotalWritesPer10Min'),
      ...(puzzleMode() ? { suppressed: watcher.puzzle.suppressed } : {}),
    }
  }

  /** Keys whose value differs between two snapshots, with before/after pairs. */
  function diffSnapshot(before, after) {
    const changed = []
    const old = {}
    const fresh = {}
    for (const name of Object.keys(after)) {
      if (JSON.stringify(before[name]) === JSON.stringify(after[name])) continue
      changed.push(name)
      old[name] = before[name]
      fresh[name] = after[name]
    }
    return { changed, before: old, after: fresh }
  }

  /** A short id per wake/banter beat, so an input and its answer share one. */
  function nextBeatId() {
    watcher.beatSeq += 1
    return 'b-' + String(watcher.beatSeq).padStart(4, '0')
  }

  /**
   * When a beat could not be delivered, retry this soon instead of waiting the
   * full banter gap: the moment is still current, but not for ninety seconds.
   */
  const banterRetryMs = () => 20_000

  /**
   * Screen-mode capture also sees this window and the pet, so a full desktop is
   * the documented way to have the companion comment on its own chat. Say it out
   * loud in `game_watch status` instead of leaving it to a debrief.
   */
  function captureWarning() {
    const target = watcher.settings === null ? resolveTarget(config) : watcher.settings
    if (target.mode === 'screen') {
      return '全屏采集会把本窗口、桌宠和任务栏一起拍进去；换窗口模式或填 captureRect 可以避免。'
    }
    if (String(readOption(config, 'captureRect', '')).trim() === '') {
      return '未设置 captureRect：桌宠气泡会被拍进画面，并可能在下一轮被 OCR 当成台词。可以填比例，如 0.078,0.329,0.442,0.421。'
    }
    return ''
  }

  /**
   * Append one transcribed line to today's speech log.
   *
   * The ASR sidecar keeps transcripts in memory only, which made a past session
   * impossible to replay or annotate offline. One JSONL line per utterance is
   * cheap and gives the debrief tool a real transcript to work from.
   */
  async function appendSpeech(entry) {
    if (decisionLog() === false) return
    try {
      const out = String(readOption(config, 'outDir', '')).trim()
      const base = out !== '' ? out : dirname(fileURLToPath(import.meta.url))
      const dir = join(base, 'logs')
      await mkdir(dir, { recursive: true })
      const day = new Date().toISOString().slice(0, 10)
      await appendFile(join(dir, 'speech-' + day + '.jsonl'), JSON.stringify(entry) + '\n', 'utf8')
    } catch {
      /* a transcript log is never worth an error in the chat */
    }
  }

  /**
   * Apply one memory write.
   *
   * New entries are rate-limited; updates and thread closures always go through,
   * because suppressing a correction is worse than suppressing a new fact.
   *
   * @returns {Promise<{ok: boolean, reason?: string, created?: boolean, suspected?: string, closed?: boolean}>}
   */
  async function applyMemoryWrite(input, expectedSpace = '', token = null) {
    if (!memoryEnabled()) return { ok: false, reason: 'memory is off' }
    if (!canUseObservedMemory()) return { ok: false, reason: '采集来源或记忆空间未确认，未写入' }
    if (token === null && watcher.running) token = captureToken()
    const current = () => (token === null || captureValid(token)) && (expectedSpace === '' || expectedSpace === memorySpace())
    if (!current()) return { ok: false, reason: 'memory space switched' }
    const dir = memoryDir()
    const state = await loadMemory(dir)
    if (!current()) return { ok: false, reason: 'memory space switched' }
    const now = Date.now()
    const kind = String((input && input.kind) || 'event')
    let created = false
    let suspected
    let closed = false

    if (kind === 'summary') {
      // A chapter recap replaces the previous one and covers everything recorded
      // so far: those events stay on disk for a full read but stop riding in every
      // prompt. This is the only write that shrinks the digest instead of growing it.
      const guard = summaryGuard(state.summary, now)
      if (!guard.ok) {
        return { ok: false, reason: '上一段前情刚写过，' + Math.ceil(guard.waitMs / 1000) + ' 秒后再写；这段时间用 kind=event 逐条记' }
      }
      const next = nextSummary(state.summary, { text: input.text !== undefined ? input.text : input.summary }, now, state.events.length)
      if (!next || next === state.summary) return { ok: false, reason: 'summary needs text' }
      state.summary = next
      if (!current()) return { ok: false, reason: 'memory space switched' }
      await saveMemory(state, dir)
      return { ok: true, created: false, summary: next }
    }

    if (kind === 'character') {
      const normalized = normalizeCharacter(input)
      if (!normalized) return { ok: false, reason: 'character needs a name' }
      const result = upsertCharacter(state.characters, normalized)
      state.characters = result.characters
      created = result.created
      suspected = result.suspected
      if (!created && !result.updated) return { ok: true, created: false, suspected }
    } else if (kind === 'thread') {
      const normalized = normalizeThread(input)
      if (!normalized) return { ok: false, reason: 'thread needs a question' }
      const result = upsertThread(state.threads, normalized, now)
      state.threads = result.threads
      created = result.created
      closed = result.closed
      if (!created && !closed) return { ok: true, created: false }
    } else if (kind === 'resolve') {
      const normalized = normalizeThread({ question: input.question, status: 'closed' })
      if (!normalized) return { ok: false, reason: 'resolve needs a question' }
      const result = upsertThread(state.threads, normalized, now)
      state.threads = result.threads
      closed = result.closed
      if (!closed) return { ok: false, reason: 'no matching open thread' }
    } else {
      const normalized = normalizeEvent({
        ...input,
        importance: classifyScene({ text: input.summary }).kind === 'revelation' ? 'key' : input.importance,
      })
      if (!normalized) return { ok: false, reason: 'event needs a summary' }
      const result = appendEvent(state.events, normalized, now)
      state.events = result.events
      created = result.added
      if (!created) return { ok: true, created: false }
    }

    if (created) {
      while (memoryWriteLog.length > 0 && now - memoryWriteLog[0] > 600_000) memoryWriteLog.shift()
      if (memoryWriteLog.length >= memoryWritesPer10Min()) {
        return { ok: false, reason: 'write budget exhausted (' + memoryWritesPer10Min() + ' new entries per 10 minutes); update an existing entry instead' }
      }
      memoryWriteLog.push(now)
    }

    if (!current()) return { ok: false, reason: 'memory space switched' }
    await saveMemory(state, dir)
    return { ok: true, created, suspected, closed }
  }
  /**
   * Record a character the moment its name is first seen.
   *
   * A visual novel introduces people far faster than a model remembers to call
   * game_memory, so a declared name is recorded for it. The only source this
   * plugin trusts is the player's own `asrHotwords` list: it names the cast in
   * advance, and it is the one place where a token is known to be a person.
   *
   * Speaker markup on screen is deliberately NOT a source. `〈唐天香〉` was one
   * game's convention, another writes `【名字】`, a third puts the name in a
   * separate box; encoding one of those as a general rule just misreads the
   * others. Anything format-specific belongs in the hotword list, not in code.
   *
   * The role stays a placeholder until the model fills it in — an entry with a
   * name is already worth more than an empty cast.
   *
   * Called on both OCR and speech lines; failures are swallowed on purpose.
   */
  const autoCharacterSeen = new Set()
  /** How often a name was seen; one sighting is not enough to be a character. */
  const autoCharacterHits = new Map()
  let autoCharacterChain = Promise.resolve()
  // Memory is read-modify-write; two names seen in the same second would lose
  // one write, so passes run one after another.
  function maybeAutoCharacters(text) {
    const token = captureToken()
    autoCharacterChain = autoCharacterChain.then(() => {
      if (captureValid(token) && canUseObservedMemory()) return autoCharacterPass(text, token)
    }).catch(() => {})
    return autoCharacterChain
  }
  /**
   * Is this string plausibly a person, rather than a line the OCR read wrong?
   *
   * The credits block ("素材提供", "効果音ラボ", "DOVA-SYNDROME") and the overlay
   * counters all look like short names to a naive extractor, so even a declared
   * name needs one guard and a second sighting before it becomes a character.
   */
  function autoCharacterCandidate(name) {
    if (name.length < 2 || name.length > 12) return false
    if (/^(素材|制作|提供|致谢|协力|测试|音楽|音人|效果音|効果音)/.test(name)) return false
    if (isHostUi(name) || isFormatNoise(name)) return false
    const hits = (autoCharacterHits.get(name) || 0) + 1
    autoCharacterHits.set(name, hits)
    return hits >= 2
  }
  async function autoCharacterPass(text, token) {
    if (memoryEnabled() === false || autoCharacter() === false) return
    const space = memorySpace()
    const line = String(text || '')
    const hotwords = hotwordList().filter((name) => line.includes(name))
    // A self-introduction is explicit evidence even without a declared hotword;
    // a portrait alone is not. The name still needs a second sighting guard.
    const intro = speakerEvidence({ text: line })
    const introNames = intro.level === 'self' ? intro.names : []
    const names = [...new Set([...hotwords, ...introNames])]
    for (const raw of names) {
      const name = String(raw).trim()
      if (!captureValid(token)) return
      if (name === '' || autoCharacterSeen.has(name)) continue
      if (!autoCharacterCandidate(name)) continue
      autoCharacterSeen.add(name)
      try {
        const state = await loadMemory()
        const known = state.characters.some((entry) => String(entry && entry.name ? entry.name : '') === name)
        if (known) continue
        const role = introNames.includes(name) ? '（自称，待补）' : '（首次出现，待补）'
        const result = await applyMemoryWrite({ kind: 'character', name, role }, space, token)
        if (result.ok) {
          void appendDecision({ t: Date.now(), kind: 'auto-character', name, selfIntroduced: introNames.includes(name) })
        } else {
          // Budget hit: forget the marker so a later line can try again.
          autoCharacterSeen.delete(name)
        }
      } catch {
        autoCharacterSeen.delete(name)
      }
    }
  }

  const petWithFrame = () => readOption(config, 'petWithFrame', false) === true

  /** The Host's web port, which is where our own routes (and the pet) live. */
  const webPort = () => {
    try {
      const web = ctx.get('webServer')
      const port = web && typeof web.port === 'number' ? web.port : 0
      return port > 0 ? port : 0
    } catch {
      return 0
    }
  }

  const petBase = () => {
    const explicit = petEndpoint()
    if (explicit !== '') return explicit
    const port = webPort()
    return port > 0 ? `http://127.0.0.1:${port}` : ''
  }

  /** Newest frame as a URL the pet can load; served by our own /frame.png route. */
  const frameUrl = () => {
    if (!petWithFrame() || watcher.lastPath === '') return ''
    const base = petBase()
    return base === '' ? '' : `${base}/dsh-game-companion/frame.png`
  }

  // ---- pet availability ---------------------------------------------------
  // The standalone app used to be probed by whoever needed the answer: the 1 Hz
  // lease renewal, the config page and a failed delivery each did their own
  // round trip, so the three could disagree. One cached health state now answers
  // "is the app there" for all of them; the sampler only ever reads it.
  //
  // Settings are resolved once per few seconds instead of once per backend: with
  // `standaloneToken` empty the app's config.json had to be read on every lease
  // tick and every bubble (the same shape as the "read the whole config on every
  // heartbeat" mistake the 2026-12-09 research pass warned about).
  const standaloneSettingsCache = createStandaloneSettingsCache({
    getOptions: () => ({ port: standalonePort(), token: standaloneToken() }),
  })

  /** One memoised standalone backend per (port, token, generation). */
  let standaloneBackendMemo = { key: '', backend: null }
  function standaloneBackendFor(generation = standaloneStream.generation) {
    const port = standalonePort()
    const token = standaloneToken()
    const gen = Number.isInteger(generation) && generation >= 0 ? generation : standaloneStream.generation
    const key = port + '|' + gen + '|' + token
    if (standaloneBackendMemo.backend !== null && standaloneBackendMemo.key === key) return standaloneBackendMemo.backend
    standaloneBackendMemo = {
      key,
      backend: createPetBackend({
        kind: 'standalone',
        port,
        token,
        generation: gen,
        streamId: standaloneStream.id,
        settingsCache: standaloneSettingsCache,
      }),
    }
    return standaloneBackendMemo.backend
  }

  /** Lines composed while the app was down; only the newest survives. */
  const offlineHold = createOfflineHold()
  let petHealthTimer = null
  /** Probe cadence while the app is reachable; while offline this is the only traffic. */
  const PET_HEALTH_INTERVAL_MS = 2000

  const probePetApp = () => {
    const backend = standaloneBackendFor(standaloneStream.generation)
    return typeof backend.probe === 'function'
      ? backend.probe()
      : Promise.resolve({ state: 'error', ok: false, detail: 'no-probe' })
  }

  /**
   * Liveness cache for the standalone app.
   *
   * `onFlip` is the only place recovery is handled: renew the lease, clear the
   * delivery ladder (a stale 30s backoff must not silence the first line after a
   * 3s app restart) and resend the newest held line. The flip log carries the
   * previous state and how long it lasted, so a debrief can explain silence.
   */
  const petHealth = createPetHealth({
    probe: probePetApp,
    onFlip: (flip) => handlePetHealthFlip(flip),
  })

  function handlePetHealthFlip(flip) {
    void appendDecision({
      t: Date.now(),
      kind: 'pet-health',
      from: flip.from,
      to: flip.to,
      detail: String(flip.detail || '').slice(0, 120),
      afterMs: Math.max(0, Math.round(Number(flip.afterMs) || 0)),
    })
    if (flip.to !== 'connected') return
    if (!watcher.running || petBackendKind() !== 'standalone') return
    // The app is back. Its queue/generation state is unknown after being away,
    // so adopt on the next 409 (see deliverPetLine) and renew the lease now.
    endpointBackoff.reset(petEndpointKey())
    watcher.petError = ''
    if (standaloneStream.active) detach(renewStandaloneLease(), 'pet-lease')
    else startStandaloneLease()
    flushOfflineHold()
  }

  /** Resend the newest line composed while offline; older ones are already gone. */
  function flushOfflineHold() {
    const entry = offlineHold.take()
    if (entry === null) return
    const now = Date.now()
    if (entry.expiresAt > 0 && now >= entry.expiresAt) {
      notePetOutcome(DELIVERY_OUTCOMES.SKIP)
      void appendDecision({
        t: now,
        kind: 'pet-delivery',
        beatId: entry.beatId || '',
        status: 'offline-expired',
        outcome: DELIVERY_OUTCOMES.SKIP,
        chars: entry.text.length,
      })
      return
    }
    detach(deliverPetLine(entry), 'pet-line')
  }

  /** Probe on a timer while the standalone app is the backend; never from tick. */
  function armPetHealth() {
    stopPetHealth()
    if (!watcher.running || petBackendKind() !== 'standalone') return
    detach(petHealth.ensure(), 'pet-health')
    const handle = setInterval(() => detach(petHealth.ensure(), 'pet-health'), PET_HEALTH_INTERVAL_MS)
    if (typeof handle.unref === 'function') handle.unref()
    loopTimers.add(handle)
    petHealthTimer = handle
  }

  function stopPetHealth() {
    if (petHealthTimer === null) return
    const handle = petHealthTimer
    petHealthTimer = null
    clearInterval(handle)
    loopTimers.delete(handle)
  }

  /** Start a new watch session with no stale availability evidence. */
  function resetPetAvailability() {
    petHealth.reset()
    offlineHold.clear()
    standaloneBackendMemo = { key: '', backend: null }
  }

  /** Read-only availability snapshot for `game_watch status` and the config page. */
  function petHealthSummary() {
    const view = petHealth.peek()
    return {
      state: view.state,
      online: view.online === true,
      ageMs: Math.max(0, Math.round(Number(view.ageMs) || 0)),
      stale: view.stale === true,
      ...(view.detail ? { detail: String(view.detail).slice(0, 120) } : {}),
    }
  }

  // ---- pet delivery verdicts ---------------------------------------------
  // The backend contract reports `{ ok, error }`; `lib/delivery-outcome.js`
  // turns that into OK / SKIP / SOFT-FAIL / THROTTLE / FAIL and owns the
  // per-endpoint backoff ladder (30s → 5min). This block only keys the table,
  // counts the verdicts and names the decision-log status.
  /** Which endpoint this delivery talks to; the backoff table is keyed by it. */
  const petEndpointKey = () => deliveryEndpointKey({
    kind: petBackendKind(),
    endpoint: petBase(),
    port: standalonePort(),
  })

  /** Count one verdict so a status line can explain a silent pet. */
  function notePetOutcome(outcome) {
    const value = String(outcome || '')
    const key = Object.values(DELIVERY_OUTCOMES).includes(value) ? value : DELIVERY_OUTCOMES.FAIL
    watcher.petOutcomes[key] = (watcher.petOutcomes[key] || 0) + 1
  }

  /** A fresh watch session starts with a clean ledger: an old fault is not evidence. */
  function resetPetDelivery() {
    watcher.petOutcomes = { OK: 0, SKIP: 0, 'SOFT-FAIL': 0, THROTTLE: 0, FAIL: 0 }
    for (const key of Object.keys(endpointBackoff.snapshot())) endpointBackoff.reset(key)
    resetPetAvailability()
  }

  /** Decision-log word for one verdict; existing greps keep working. */
  const deliveryStatusFor = (outcome) => outcome === DELIVERY_OUTCOMES.OK
    ? 'accepted'
    : outcome === DELIVERY_OUTCOMES.SKIP
      ? 'skipped'
      : outcome === DELIVERY_OUTCOMES.SOFT_FAIL
        ? 'soft-fail'
        : outcome === DELIVERY_OUTCOMES.THROTTLE
          ? 'throttled'
          : 'failed'

  /** One-glance delivery state for `game_watch status` and the config page. */
  function petDeliverySummary() {
    const endpoint = petEndpointKey()
    const state = endpointBackoff.state(endpoint)
    const counts = {}
    for (const outcome of Object.values(DELIVERY_OUTCOMES)) counts[outcome] = watcher.petOutcomes[outcome] || 0
    return {
      endpoint,
      counts,
      ...(state.retryInMs > 0 ? { backoffMs: state.retryInMs, attempts: state.attempts } : {}),
      ...(offlineHold.state().count > 0 ? { held: 1 } : {}),
    }
  }

  /**
   * A reply may not be shown as-is: `lib/pet-contract.js` strips markdown,
   * rejects prompt/role leakage and cuts to the grapheme budget. Kept here as a
   * thin seam so the rest of the plugin reads one name.
   */
  function shapeForPet(raw, limit = PET_LINE_CAP, allowInternalState = false) {
    return shapePetLine(raw, {
      limit: Math.min(Number(limit) || PET_LINE_CAP, PET_PUZZLE_CAP),
      allowInternalState: allowInternalState === true,
    })
  }

  // The model prefixes a wake reply with a marker when it is worth showing on the
  // pet; anything without one (including a bare 「无」) stays in the chat only.
  // Both markers are imported from lib/pet-tag.js (🐟 watch, 🧩 puzzle).

  /** HH:MM:SS in local time, for the dialogue stamps. */
  function clockOf(at) {
    const d = new Date(at)
    const pad = (n) => String(n).padStart(2, '0')
    return pad(d.getHours()) + ':' + pad(d.getMinutes()) + ':' + pad(d.getSeconds())
  }

  /**
   * Did this line come out of the pet's own mouth — or the model's own joke?
   *
   * The pet bubble sits inside the captured window, so the text we just showed
   * is read straight back by OCR a second later. Feeding it into the next beat
   * makes the model react to itself; it has been observed roasting its own
   * previous line. The matching itself lives in lib/echo.js so it stays testable.
   */
  function dropSelfEcho(text, at, source) {
    if (!selfSaid.matches(text, at, { source, clause: echoClauseOptions() })) return false
    void appendDecision({ t: Date.now(), kind: 'echo-drop', gate: 'self-echo', source, at, chars: text.length })
    return true
  }

  function isEchoOfSelf(text) {
    return isSelfEcho(text, [watcher.petLastText, ...watcher.recentBanter], echoClauseOptions())
  }

  /**
   * Recent dialogue from the voice track, fused with on-screen subtitles.
   *
   * Fusing matters: ASR mangles names (松崎→宋奇/宋起/冲击), while a subtitle read
   * off the screen carries the exact characters. Each entry keeps a wall-clock
   * stamp so the model can tie a line to the picture it is looking at.
   *
   * @returns {Array<{clock: string, text: string}>} oldest first
   */
  /**
   * Remember one subtitle line for the wake's short replay block.
   *
   * A wake only carries the *newest* screen text, which is why the 2026-12-07
   * session answered 「无」 to wakes whose text was the load screen ("记录 3")
   * while the actual twist line had appeared two reads earlier. Five distinct
   * lines is enough to keep the last beats in view without turning the prompt
   * into a transcript.
   *
   * @param {string} text
   * @param {number} at
   */
  function noteScreenLine(text, at) {
    const clean = String(text || '').trim().slice(0, 60)
    if (clean === '') return
    const list = watcher.recentScreenLines
    if (list.length > 0 && list[list.length - 1].text === clean) return
    list.push({ at, text: clean })
    while (list.length > 6) list.shift()
  }

  /**
   * The replay block: the last few subtitle lines, oldest first.
   *
   * @returns {string} '' when there is only the current line
   */
  function recentScreenBlock() {
    const list = watcher.recentScreenLines.slice(-5)
    if (list.length < 2) return ''
    return '【近期字幕】' + list.map((item) => item.text).join(' / ') + '\n'
  }

  /**
   * An ending card may arrive split across OCR lines.
   *
   * 2026-12-07 recorded `TRUE`, `END3` and `「狼一+` as three separate readings of
   * the same card, and the newest line alone was the mangled title — so looking
   * only at the current text would have missed the ending again. Scan the last
   * few seconds of accepted lines instead.
   *
   * @param {number} now
   * @param {number} [windowMs]
   * @returns {{marker: string, matched: string} | null}
   */
  function endingFromRecentLines(now, windowMs = 20_000) {
    const list = watcher.recentScreenLines
    for (let index = list.length - 1; index >= 0; index -= 1) {
      if (now - (Number(list[index].at) || 0) > windowMs) break
      const hit = endingMarkerOf(list[index].text)
      if (hit !== null) return hit
    }
    return null
  }

  /**
   * Is someone still talking? (lib/proactive-hold.js)
   *
   * The scene gates and the cadence both passed the banter that landed inside
   * the 《妈妈》 goodbye on 2026-12-07: nothing looked at the newest spoken line.
   * A conversation produces a line every second or two, so a short hold after
   * the newest line keeps proactive chatter quiet until the exchange pauses.
   */
  function dialogueHoldNow(now = Date.now()) {
    const lines = recentSpeechLines()
    let newest = 0
    for (const line of lines) {
      const at = Number(line.at) || 0
      if (at > newest) newest = at
    }
    return holdsProactiveTurn({ speechAt: newest, speechCount: lines.length, now, holdMs: PROACTIVE_HOLD_MS })
  }

  function recentSpeechLines() {
    if (watcher.queue === null) return []
    const recent = recentSummary(wakeSpeechSec())
    if (!observedAudioTrusted() || recent.speech.length === 0) return []
    const fused = fuseSpeechWithSubtitles(
      // durSec decides how far ahead a subtitle may sit and still belong to this
      // line. Writing 0 here collapsed that window to the 1.5s lookahead, so a
      // long utterance lost its own subtitle and kept the raw transcript.
      // 每个通道的 story 开关已经在 storyEligible 里判过了：这里不再按 channel
      // 写死 game，否则桌面回环即便被声明成剧情依据也进不了唤醒。
      recent.speech.filter((item) => item.storyEligible === true).map((item) => ({
        t: Number(item.at) || 0,
        durSec: Number(item.durSec) || 0,
        text: item.text,
        // A sidecar that knows which stream a line came from (game/desktop/
        // player) passes the label through untouched; guessing here is what
        // made every line look like game dialogue before.
        ...(typeof item.channel === 'string' && item.channel !== '' ? { channel: item.channel } : {}),
        ...(Number.isFinite(Number(item.confidence)) ? { confidence: Number(item.confidence) } : {}),
        ...(item.lowConfidence ? { lowConfidence: true } : {}),
      })),
      recent.ocr.filter((item) => !isGeneratedOcr(item.band)).map((item) => ({ at: Number(item.at) || 0, text: item.text })),
    )
    const floor = asrMinConfidence()
    return fused
      .filter((item) => {
        const text = String(item.text || '').trim()
        if (text === '' || isNoiseLine(text) || isChromeLine(text) || isEchoOfSelf(text) || isHostUi(text)) return false
        // A transcript the transcriber was unsure about is not dialogue yet.
        // Before this gate the 2026-12-05 session injected 16 of 40 lines below
        // the 0.55 floor (down to 0.17) and marked none of them, so a fragment
        // and a clean line reached the model looking identical. A line that
        // matched an on-screen subtitle already had its marker cleared by
        // fusion, which is what makes it safe to keep.
        if (item.lowConfidence === true) return false
        if (typeof item.confidence === 'number' && item.confidence < floor) return false
        return true
      })
      .slice(-wakeSpeechLines())
      .map((item) => ({
        clock: clockOf(Number(item.t) || Date.now()),
        text: String(item.text).trim().slice(0, 48),
        // 来源跟着行一起走：桌面回环也能被声明成剧情依据，不标来源就分不清
        // 这句是游戏里的人说的，还是同一路混音里别的东西。
        ...(item.channel ? { channel: item.channel } : {}),
        // Delivery travels with the line: "害怕" and "喊" change the reaction, and
        // the fused subtitle keeps the fields because fusion spreads the event.
        ...(item.emotion ? { emotion: item.emotion } : {}),
        ...(item.style ? { style: item.style } : {}),
        ...(item.lowConfidence ? { lowConfidence: true } : {}),
      }))
  }

  /**
   * Recent dialogue lines, the raw material for a banter beat.
   *
   * Deliberately not a flat blob: a joke usually rests on contrast ("这波我必杀他"
   * at 14:02, "你已阵亡" at 14:05), and a blob hides which line came first. Each
   * entry keeps its wall-clock stamp so the caller can format it.
   */
  function recentDialogue(seconds) {
    if (watcher.queue === null) return []
    const events = watcher.queue.read({ lastSec: seconds, limit: 40 }).events || []
    return events
      .filter((event) => event.kind === 'ocr' || (event.kind === 'speech' && event.storyEligible === true))
      .map((event) => ({
        at: Number(event.at) || 0,
        text: String(event.text || '').trim(),
        ...(event.channel ? { channel: event.channel } : {}),
        ...(event.lowConfidence ? { lowConfidence: true } : {}),
      }))
      .filter((line) => line.text !== '')
  }

  /**
   * Banter mode: react to the dialogue itself, one beat at a time.
   *
   * A beat needs a couple of fresh lines, a minimum gap, and a quiet inbox; the
   * model is then asked for one remark, marked so the pet shows and speaks it.
   *
   * Concurrency matters here: OCR lines arrive in batches, so several calls land
   * in the same tick. The gap check used to sit before an `await` and only update
   * after it, which let a single moment send ten notices. The slot is now claimed
   * before anything is awaited, and one beat at a time is enforced by a flag.
   */
  async function maybeBanter() {
    if (banterMode() !== 'lines' || !captureValid() || petBackendKind() === 'off') return
    const token = captureToken()
    // A scare is not a punchline; the same window that silences a wake silences a
    // banter beat.
    if (isScareMutedNow()) {
      if (puzzleMode()) noteSuppress('banter', 'scare')
      return
    }
    const sceneKind = currentScene()
    if (sceneKind === 'scare' || sceneKind === 'credits' || sceneKind === 'menu' || sceneKind === 'revelation' || sceneKind === 'emotional') {
      if (puzzleMode()) noteSuppress('banter', 'scene:' + sceneKind)
      return
    }
    // Overlay policy: commentary may yield to a fresh puzzle event or the
    // player's own question. `keep` keeps the historical cadence.
    if (puzzleMode()) {
      const decision = banterAllowed({
        policy: puzzleBanterPolicy(),
        now: Date.now(),
        lastPuzzleChangeAt: watcher.puzzle.lastPuzzleChangeAt,
        lastPlayerAskAt: watcher.puzzle.lastPlayerAskAt,
      })
      if (!decision.allowed) {
        noteSuppress('banter', decision.reason)
        return
      }
    }
    if (watcher.banterBusy) return
    const now = Date.now()
    if (now - watcher.lastBanterAt < banterGapMs()) return
    // Dialogue in progress wins over a beat that is merely due.
    if (dialogueHoldNow(now)) {
      if (puzzleMode()) noteSuppress('banter', 'dialogue')
      return
    }
    if (inboxDepth().total >= 4) return

    // Two rhythms share everything below; only the "is this moment worth it"
    // test differs. Chatty: two story lines is enough. Quiet: the moment has to
    // score high enough (dialogue volume + picture change + a spike in the mix).
    if (banterTrigger() === 'events') {
      const beat = scoreBeat({
        contentLines: watcher.linesSinceBanter,
        motionRatio: watcher.peakMotion,
        audioTag: observedAudioTrusted() ? watcher.lastAudioTag : '',
      })
      if (beat.score * 100 < banterMinScore()) return
    } else if (watcher.linesSinceBanter < 2) {
      return
    }

    const lines = recentDialogue(banterWindowSec()).filter((line) => !line.lowConfidence && !isEchoOfSelf(line.text) && !isNoiseLine(line.text) && !isChromeLine(line.text))
    if (lines.length === 0) return

    // Keep the stamps: the most useful joke is usually the contrast between two
    // of these lines, and a flat blob hides which one came first.
    const material = lines.slice(-8)
      .map((line) => (line.at > 0 ? '[' + clockOf(line.at) + '] ' : '') + sourceTag(line.channel) + line.text)
      .join(' / ')
    const earlier = watcher.recentBanter.slice(-5)
    const instruction = (useCustomBanterPrompt() ? banterPrompt() : '') + ' ' + classifyScene({ text: material }).style
    let text = composeBanterMessage({
      windowSec: banterWindowSec(),
      material,
      avoided: earlier,
      instruction,
      marker: markedRepliesOnly() ? PET_MARKER : '',
    })
    // Claim the slot and the lines now: the awaits below are where the duplicate
    // beats came from, and a failed send gets an earlier retry instead.
    watcher.banterBusy = true
    watcher.lastBanterAt = now
    watcher.linesSinceBanter = 0
    const beatId = nextBeatId()
    let sent = false
    if (shadowMode()) {
      const digest = await memoryDigest()
      watcher.banterBusy = false
      watcher.banterCount += 1
      watcher.peakMotion = 0
      void appendDecision({
        t: now,
        kind: 'banter-shadow',
        beatId,
        trigger: banterTrigger(),
        lines: lines.length,
        digest: digest.length,
        promptChars: text.length,
        preview: text.slice(0, 160),
      })
      return
    }
    try {
      // Same memory digest the wakes carry: a joke that ignores the cast is the
      // most visible way for the companion to look like it has not been watching.
      const digest = await memoryDigest()
      if (digest !== '') text = '[记忆]\n' + digest + '\n' + text
      sent = await sendNotice(text, { token, beatId })
      if (sent && captureValid(token)) {
        // A beat consumes the motion it reacted to; otherwise one big cut would
        // keep qualifying the next three beats.
        watcher.peakMotion = 0
        // Open the echo window so the model's remark reaches the pet.
        watcher.lastWakeAt = now
        watcher.banterCount += 1
        void appendDecision({
          t: now,
          kind: 'banter',
          beatId,
          trigger: banterTrigger(),
          lines: lines.length,
          avoided: earlier.length,
          digest: digest.length,
          promptChars: text.length,
        })
      } else {
        // Not delivered (inbox full, agent gone): the moment is still current for
        // a few more seconds, so allow one earlier retry instead of a full gap.
        watcher.lastBanterAt = now - banterGapMs() + banterRetryMs()
      }
    } finally {
      watcher.banterBusy = false
      if (!sent) {
        void appendDecision({
          t: now,
          kind: 'banter-attempt',
          beatId,
          trigger: banterTrigger(),
          lines: lines.length,
          promptChars: text.length,
          ok: false,
        })
      }
    }
  }

  /** Write the scene policy and its normalized state. A real boundary state bumps
   * the segment revision (queued pet lines are dropped); an extension of the same
   * state only renews the window. */
  function setScene(kind, until, reason = '') {
    const state = sceneStateOf(kind)
    const now = Date.now()
    const same = watcher.scene.kind === kind && watcher.scene.until > now
    watcher.scene = { kind, state, until, reason }
    if (!same && isBoundaryState(state)) watcher.segmentSeq += 1
  }

  /**
   * @param {string} text
   * @param {number} [at]
   * @param {{source?: 'ocr'|'asr'}} [options] an audio line cannot confirm a scene alone
   */
  function noteSceneText(text, at = Date.now(), options = {}) {
    // An explicit "that's it for today" also ends the session, and it can arrive
    // before the title screen or after the wrap-up wake was already spent
    // (2026-12-07: 「我们下游戏再见拜拜」 at 14:40:36, last notice 14:40:18).
    if (watcher.endingSeenAt > 0 && !watcher.wrapUpSent && !watcher.wrapUpPending) {
      const farewell = farewellMarkerOf(text)
      if (farewell !== null) {
        watcher.wrapUpPending = true
        void appendDecision({ t: Date.now(), kind: 'wrap-up', reason: 'farewell:' + farewell.label })
      }
    }
    // A failure, title or ending card is a run boundary even when the classifier
    // would call it dialogue. It resets the puzzle scope and invalidates queued
    // pet lines; story memory is not wiped here (cast facts stay true).
    const segment = segmentTracker.observe(text, at)
    if (segment.changed) {
      puzzleScope.close()
      const reason = String(text || '').slice(0, 80)
      // An ending is narrative, not a staff roll: it may be commented on, while a
      // real credits list still goes quiet (and is confirmed by scene evidence).
      if (segment.boundary === 'ending') {
        setScene('ending-narrative', 0, reason)
        watcher.endingSeenAt = Date.now()
      } else if (segment.boundary === 'title' && watcher.endingSeenAt > 0) {
        // Ending then title: the run is over. One wrap-up wake is owed so the
        // session's last words are not silence (2026-12-07: 40s of nothing).
        watcher.wrapUpPending = true
        setScene('transition', at + 15_000, reason)
      } else setScene('transition', at + 15_000, reason)
      void appendDecision({ t: Date.now(), kind: 'segment', boundary: segment.boundary, seq: segment.seq, reason })
      noteVisualCandidate('segment', segment.boundary, at)
      return
    }
    // `scare` is decided by the candidate gate, not by this classifier: an audio
    // tag or a line of narration must not suppress wakes or set a mute window on
    // its own. Credits and menus need corroboration too: the last session had a
    // caption watermark alone suppress 63 wake checks, including the face cut at
    // 22:47:53. A single line stays a candidate; two distinct lines (at least one
    // strong) are what make the scene sticky.
    const scene = classifyScene({ text, audio: '', scare: false, tension: 0 })
    if (scene.kind === 'dialogue') return
    if (scene.kind === 'credits' || scene.kind === 'menu') {
      const evidence = sceneEvidence.observe(text, at, { source: options.source })
      if (!evidence.confirmed) return
      const reason = String(text || '').slice(0, 80)
      const same = watcher.scene.kind === scene.kind && watcher.scene.until > at
      if (!same) {
        void appendDecision({
          t: Date.now(),
          kind: 'scene-evidence',
          scene: scene.kind,
          state: sceneStateOf(scene.kind),
          confirmed: true,
          distinct: evidence.distinct,
          strong: evidence.strong,
          reason,
        })
      }
      setScene(scene.kind, at + 30_000, reason)
      noteVisualCandidate('scene', scene.kind + ':' + text, at)
      return
    }
    // An emotional beat lasts as long as a revelation: a farewell is not a
    // six-second remark, and the banter gate must stay shut for the whole scene.
    const duration = scene.kind === 'revelation' || scene.kind === 'emotional' ? 20_000 : 6_000
    setScene(scene.kind, at + duration, String(text || '').slice(0, 80))
  }

  function currentScene(at = Date.now()) {
    if (isScareMutedNow(at)) return 'scare'
    return watcher.scene.until > at ? watcher.scene.kind : 'dialogue'
  }

  /**
   * One line arrived; count it as a beat and try to banter.
   *
   * Only story lines count. OCR also reads player chrome out of the band, and
   * counting "发送 / 稿件举报" as dialogue is what made the chatty rhythm fire on
   * nothing — see lib/banter-trigger.js.
   */
  function noteDialogueLine(text) {
    if (isNoiseLine(text) || isChromeLine(text) || isCreditsText(text) || isMenuText(text)) return
    visualEvents.noteDialogue(Date.now())
    watcher.linesSinceBanter += 1
    if (watcher.linesSinceBanter >= 2) detach(maybeBanter(), 'banter')
  }

  /** Shadow-only record of a no-dialogue visual moment that might deserve a word. */
  function noteVisualCandidate(type, detail, at = Date.now()) {
    const visual = visualEvents.observe({ type, detail, at })
    if (!visual.candidate || !shadowMode()) return
    void appendDecision({
      t: at,
      kind: 'visual-shadow',
      type,
      detail: String(detail || '').slice(0, 120),
      quietForMs: Number.isFinite(visual.quietForMs) ? visual.quietForMs : null,
      reason: visual.reason,
    })
  }

  /**
   * Feed one accepted line to the proper-noun tracker.
   *
   * OCR and ASR both go in, tagged with their source: a string that appears in
   * both is much more likely to be real than one that only exists in a garbled
   * transcription.
   *
   * @param {string} text
   * @param {'ocr'|'asr'} source
   */
  function noteCandidateText(text, source) {
    if (isNoiseLine(text) || isChromeLine(text) || isCreditsText(text) || isMenuText(text)) return
    nounTracker.feed({ text, source, at: Date.now() })
  }

  // One bubble at a time: dsh-pet replaces the bubble on every say, so two
  // replies a few seconds apart left the player reading half a sentence.
  let petQueue = null
  let petTimer = null
  const petQueueFor = () => {
    const hold = Math.max(3000, petDurationMs())
    if (petQueue === null || petQueue.dwellMs !== hold) petQueue = createPetQueue({ dwellMs: hold })
    return petQueue
  }

  /**
   * A normal companion line stops being useful quickly — but "quickly" has to
   * fit the turn that produces it. Ten seconds was shorter than a wake reply
   * with a frame read, so most lines were born expired and never reached the
   * pet (2026-12-08: three of four pushes dropped as `replaced/expired`).
   */
  const PET_LINE_TTL_MS = 40_000
  /**
   * An ending card may not wait behind the reminder cadence, but it also must not
   * re-wake on every OCR re-read of the same screen. One ending wake per window.
   */
  const ENDING_WAKE_GAP_MS = 45_000
  /** A puzzle hint may stay valid while the same puzzle is still on screen. */
  const PET_HINT_TTL_MS = 18_000

  function noteReviewedDelivery(entry, delivery, at) {
    if (!entry.reviewReplyId || !reviewActive() || entry.reviewSource !== reviewKey() || !captureValid(entry.sourceRevision)) return
    if (puzzleMode() && puzzleSpoilerGuard() && vault.leaks(entry.text).leak) return
    silentReview.addReply({ id: entry.reviewReplyId, text: entry.text, delivery, at: Math.min(at, Date.now()) })
  }

  /** Push one entry to the pet backend. Never throws. */
  async function deliverPetLine(entry) {
    const now = Date.now()
    const beatId = entry.beatId || ''
    const log = (status, extra = {}) => appendDecision({
      t: Date.now(),
      kind: 'pet-delivery',
      beatId,
      status,
      chars: entry.text.length,
      segmentSeq: entry.segmentSeq,
      ...extra,
    })
    if (!watcher.running || !captureValid(entry.sourceRevision)) {
      void log('source-changed')
      return false
    }
    if (entry.segmentSeq !== watcher.segmentSeq) {
      void log('segment-changed')
      return false
    }
    if (entry.expiresAt > 0 && now >= entry.expiresAt) {
      void log('expired', { ageMs: now - entry.sourceAt })
      return false
    }
    const backendKind = petBackendKind()
    const standalone = backendKind === 'standalone'
    const endpoint = petEndpointKey()
    // A known-down app is not a send: hold the newest line and let the health
    // flip deliver it. Unknown/stale state still tries — a cache miss must never
    // cost a line.
    if (standalone) {
      const health = petHealth.peek()
      if (!health.stale && !health.online) {
        notePetOutcome(DELIVERY_OUTCOMES.SKIP)
        const held = offlineHold.hold(entry)
        void log('offline-hold', {
          outcome: DELIVERY_OUTCOMES.SKIP,
          reason: 'pet-offline',
          endpoint,
          state: health.state,
          ...(held !== null && held.overwritten > 0 ? { overwritten: held.overwritten } : {}),
        })
        return false
      }
    }
    // A failing endpoint must not be asked again once per beat. The ladder is
    // per endpoint and the skip is logged with the remaining wait, so a silent
    // pet has one explanation instead of "the bubble just did not appear".
    const gate = endpointBackoff.gate(endpoint, now)
    if (gate.gated) {
      notePetOutcome(DELIVERY_OUTCOMES.SKIP)
      void log('backoff-skip', {
        outcome: DELIVERY_OUTCOMES.SKIP,
        reason: 'backoff',
        endpoint,
        attempt: gate.attempts,
        retryAt: gate.retryAt,
        waitMs: gate.waitMs,
      })
      return false
    }
    if (standalone && !standaloneStream.active) startStandaloneLease()
    // Every backend shares the settings cache: resolving the standalone app's
    // config.json once per lease tick and once per bubble is exactly the
    // per-heartbeat config read the research pass warned about.
    let backend = standalone
      ? standaloneBackendFor(standaloneStream.generation)
      : createPetBackend({
        kind: backendKind,
        endpoint: petBase(),
        petName: petName(),
        durationMs: petDurationMs(),
        // Only the fish-withu kind reads this; the lookup stays lazy so a pet
        // plugin that loads (or reloads) later is picked up on the next line.
        fishWithU: () => ctx.get('fishWithU'),
      })
    // A failing/rate-limited TTS should not cost the bubble: speech is skipped
    // while the provider is backing off, and a burst of bubbles is spaced out so
    // the provider is not asked five times in ten seconds (28 of 139 synthesis
    // calls in the 2026-12-05 review returned HTTP 429).
    const plan = speechPlan({
      wanted: entry.speak !== false && petSpeak(),
      now,
      lastSpokenAt: watcher.lastPetSpeakAt,
      backoffUntil: watcher.petSpeakBackoffUntil,
    })
    const wanted = entry.speak !== false && petSpeak()
    const spoken = plan.speak
    const sentAt = Date.now()
    const lifetime = standalone ? standaloneLifetime(standaloneLineKind(entry)) : null
    const payload = {
      text: entry.text,
      imageUrl: frameUrl(),
      speak: spoken,
      startBy: lifetime !== null ? sentAt + lifetime.startByMs : 0,
      expiresAt: lifetime !== null ? sentAt + lifetime.expiresAtMs : (entry.expiresAt > 0 ? entry.expiresAt : 0),
      // The standalone pet picks its animation from this; without it every tag
      // collapsed to neutral (review: 2026-12-07 desktop-pet pass-through gap).
      emotion: entry.emotion || null,
      // B1: the expression name is what a V4 pack draws; the emotion stays for
      // the existing app, which ignores fields it does not know.
      ...(entry.expression ? { expression: entry.expression } : {}),
      animation: entry.animation || null,
      meta: { source: 'game-companion', kind: entry.marker === 'puzzle' ? 'puzzle' : 'reply' },
    }
    // 鱼你一起 speaks her own language: an `emotion` parameter plus inline
    // 〔cue〕 body instructions. Only this backend needs the translation; every
    // other backend keeps the plain payload contract (and ignores the cue).
    if (backendKind === 'fish-withu') {
      const script = fishWithUScript({
        text: entry.text,
        animation: entry.animation,
        emotion: entry.emotion,
        marker: entry.marker,
        petLimit: fishWithuBubbleLimit(),
        wantScript: fishWithUScriptEnabled(),
        wantTone: fishWithUToneEnabled(),
        first: entry.scriptFirst !== false,
        // 托管时整段原文比她一个气泡长得多：那层的「装不下就丢手势」会把提示
        // 谜题句的手势一律判掉。拆条已经在她的 splitText 里，这里只负责加前缀。
        enforceBudget: !petDelegatesNative(),
      })
      payload.text = script.text
      payload.emotion = script.emotion
      // One line per translated bubble explains a gesture later; a disabled or
      // continuation segment is ordinary, so it is not worth a log entry.
      if (script.cue !== '' || script.tone !== '' || script.dropped === 'budget') {
        void appendDecision({
          t: Date.now(),
          kind: 'fish-withu-script',
          beatId,
          marker: entry.marker,
          cue: script.cue,
          tone: script.tone,
          emotion: script.emotion,
          dropped: script.dropped,
          chars: entry.text.length,
        })
      }
    }
    let result = await backend.say(payload)
    // The app remembers the last generation per stream. After an app restart or
    // a stale plugin state it answers 409 with the current generation; adopt it
    // once instead of losing the line.
    if (standalone && !result.ok && result.code === 'stale-generation') {
      const nextGeneration = Number(result.currentGeneration)
      if (Number.isFinite(nextGeneration) && nextGeneration >= 0 && nextGeneration !== standaloneStream.generation) {
        standaloneStream.generation = nextGeneration
        backend = standaloneBackendFor(standaloneStream.generation)
        result = await backend.say(payload)
      }
    }
    // Every send is also an observation: a yes/no answer refreshes the liveness
    // cache without an extra probe (a refusal over HTTP still means "app there").
    if (standalone) petHealth.noteResult(result)
    const verdict = classifyDelivery(result)
    if (verdict.outcome !== DELIVERY_OUTCOMES.OK) {
      if (/429|rate.?limit|too many/i.test(String(result.error || ''))) {
        watcher.petSpeakBackoffUntil = Date.now() + 60_000
      }
      if (result.error !== 'off') watcher.petError = result.error
      notePetOutcome(verdict.outcome)
      const retry = endpointBackoff.record(endpoint, verdict.outcome, Date.now())
      void log(deliveryStatusFor(verdict.outcome), {
        outcome: verdict.outcome,
        code: verdict.code,
        endpoint,
        ...(verdict.httpStatus > 0 ? { httpStatus: verdict.httpStatus } : {}),
        ...(retry && retry.attempts > 0
          ? { attempt: retry.attempts, backoffMs: retry.backoffMs, retryAt: retry.retryAt }
          : {}),
        error: String(verdict.error || '').slice(0, 120),
        spoke: spoken,
      })
      return false
    }
    notePetOutcome(DELIVERY_OUTCOMES.OK)
    endpointBackoff.record(endpoint, DELIVERY_OUTCOMES.OK, Date.now())
    if (wanted && !spoken) void log('tts-degraded', { reason: plan.reason })
    if (backend.kind === 'standalone' && typeof backend.waitForDelivery === 'function') {
      // Sending only means "queued". Register the echo when the app reports
      // bubbleShown/speechStarted, and fall back to the send time (logged) when
      // its event ring cannot be read.
      detach(rememberStandaloneEcho(backend, result, entry, { spoken, sentAt }), 'pet-echo')
    } else {
      selfSaid.remember(entry.text, sentAt, { spoken })
      if (!standalone) noteReviewedDelivery(entry, 'backendAccepted', Date.now())
    }
    if (spoken) watcher.lastPetSpeakAt = sentAt
    watcher.petSaid += 1
    watcher.petError = ''
    void log('accepted', {
      outcome: DELIVERY_OUTCOMES.OK,
      code: verdict.code,
      endpoint,
      spoke: spoken,
      delayMs: Math.max(0, Date.now() - entry.sourceAt),
    })
    // The action belongs to the bubble that was actually accepted; it is not
    // requested before the text is on screen.
    if (entry.animation) detach(sendPetAnim(entry.animation), 'pet-line-anim')
    return true
  }

  /**
   * Renew the standalone stream lease every second (leaseMs=3000).
   *
   * This used to double as the liveness probe and the only place that noticed a
   * closed app. It is now just the write half: a known-down app is skipped (the
   * 2 s health probe is the only traffic until it answers), and every result is
   * fed to the availability cache for free. A failure is logged at most once a
   * minute: a closed app must not flood the decision log.
   */
  async function renewStandaloneLease() {
    if (!watcher.running || petBackendKind() !== 'standalone' || !standaloneStream.active) return
    const health = petHealth.peek()
    if (!health.stale && !health.online) return
    const backend = standaloneBackendFor(standaloneStream.generation)
    const seq = standaloneStream.seq + 1
    standaloneStream.seq = seq
    const result = await backend.updateStream({
      generation: standaloneStream.generation,
      seq,
      leaseMs: 3000,
      cancelled: false,
    })
    petHealth.noteResult(result)
    if (result.ok) {
      if (Number.isFinite(result.generation) && result.generation >= 0) standaloneStream.generation = result.generation
      if (Number.isFinite(result.cancelledUpTo) && result.cancelledUpTo >= standaloneStream.generation) {
        standaloneStream.generation = result.cancelledUpTo + 1
      }
      return
    }
    if (result.code === 'stale-seq' && Number.isFinite(result.seq)) {
      standaloneStream.seq = Math.max(standaloneStream.seq, Number(result.seq))
    }
    if (result.code === 'stale-generation' && Number.isFinite(result.generation)) {
      standaloneStream.generation = Math.max(standaloneStream.generation, Number(result.generation))
    }
    const now = Date.now()
    if (now - standaloneStream.lastLogAt >= 60000) {
      standaloneStream.lastLogAt = now
      void appendDecision({
        t: now,
        kind: 'pet-standalone',
        status: 'lease-failed',
        code: result.code || '',
        error: String(result.error || '').slice(0, 120),
      })
    }
  }

  /** Start the 1s lease renewal loop and the 2s health probe; called on standalone. */
  function startStandaloneLease() {
    stopStandaloneLease()
    if (!watcher.running || petBackendKind() !== 'standalone') return
    standaloneStream.active = true
    const handle = setInterval(() => detach(renewStandaloneLease(), 'pet-lease'), 1000)
    if (typeof handle.unref === 'function') handle.unref()
    loopTimers.add(handle)
    standaloneStream.timer = handle
    armPetHealth()
    detach(renewStandaloneLease(), 'pet-lease')
  }

  function stopStandaloneLease() {
    stopPetHealth()
    if (standaloneStream.timer === null) return
    const handle = standaloneStream.timer
    standaloneStream.timer = null
    clearInterval(handle)
    loopTimers.delete(handle)
  }

  /**
   * Explicitly cancel the current generation and move past it. Called when the
   * watch stops, the backend changes or the capture source changes; the app
   * drops queued lines immediately instead of waiting out the 3s lease.
   */
  async function cancelStandaloneStream(reason) {
    stopStandaloneLease()
    if (!standaloneStream.active) return
    standaloneStream.active = false
    const generation = standaloneStream.generation
    // Move past the cancelled generation before awaiting the HTTP call: a quick
    // stop/start must not send a new message with the cancelled generation.
    standaloneStream.generation = Math.max(generation + 1, 1)
    const seq = standaloneStream.seq + 1
    standaloneStream.seq = seq
    try {
      const backend = standaloneBackendFor(generation)
      const result = await backend.updateStream({ generation, seq, leaseMs: 0, cancelled: true, reason })
      if (!result.ok && result.code === 'stale-seq' && Number.isFinite(result.seq)) {
        standaloneStream.seq = Math.max(standaloneStream.seq, Number(result.seq))
      }
      if (!result.ok && result.code === 'stale-generation' && Number.isFinite(result.generation)) {
        standaloneStream.generation = Math.max(standaloneStream.generation, Number(result.generation))
      }
    } catch {
      /* the app may already be gone; the generation bump below still applies */
    }
    void appendDecision({ t: Date.now(), kind: 'pet-standalone', status: 'cancelled', reason, generation })
  }

  /**
   * Register self-echo for a standalone bubble at the event time the app
   * reports. A failed/timeout event pull degrades to the send-time registration
   * used by the other backends; the fallback is logged and never claims the
   * bubble was shown. No spoken echo is registered without speechStarted.
   */
  async function rememberStandaloneEcho(backend, result, entry, { spoken, sentAt }) {
    let delivery = null
    try {
      delivery = await backend.waitForDelivery(result, { timeoutMs: 3000, intervalMs: 200, needSpeech: spoken === true })
    } catch (error) {
      delivery = { ok: false, reason: 'events-error', error: error instanceof Error ? error.message : String(error) }
    }
    const plan = planEchoRegistration({ delivery, spoken: spoken === true, sentAt })
    if (plan.shownAt > 0) noteReviewedDelivery(entry, 'bubbleShown', plan.shownAt)
    else if (delivery?.ok && Number(delivery.speechAt) > 0) noteReviewedDelivery(entry, 'speechStarted', Number(delivery.speechAt))
    for (const item of plan.entries) selfSaid.remember(entry.text, item.at, { spoken: item.spoken })
    void appendDecision({
      t: Date.now(),
      kind: 'pet-echo',
      beatId: entry.beatId || '',
      mode: plan.mode,
      reason: plan.reason,
      sentAt,
      shownAt: Number(delivery?.shownAt) || 0,
      speechAt: Number(delivery?.speechAt) || 0,
    })
  }

  /** Arm the timer that releases the queued bubble once the current one is due. */
  function schedulePetFlush(at) {
    if (at <= 0) return
    if (petTimer !== null) clearTimeout(petTimer)
    const delay = Math.max(200, at - Date.now())
    petTimer = setTimeout(() => {
      petTimer = null
      if (!watcher.running) return
      const next = petQueueFor().flush(Date.now())
      for (const lost of next.droppedAll || []) {
        void appendDecision({ t: Date.now(), kind: 'pet-delivery', beatId: lost.beatId || '', status: 'dropped-' + next.status })
      }
      if (next.send !== null) detach(deliverPetLine(next.send), 'pet-line')
      schedulePetFlush(next.nextAt)
    }, delay)
    if (typeof petTimer.unref === 'function') petTimer.unref()
  }

  /**
   * Play one animation on the dsh-pet backend.
   *
   * Separate route from the bubble (`/anim` vs `/broadcast`), so a line plus its
   * action is two calls; failures only land in petError and never disturb the chat.
   */
  async function sendPetAnim(name) {
    if (!petAnimations() || petBackendKind() !== 'dsh-pet') return
    const base = petBase()
    if (base === '' || !name) return
    try {
      const response = await fetch(
        `${base}/${DSH_PET_ROUTE}/anim?pet=${encodeURIComponent(petName())}&surface=any`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ name }),
          signal: AbortSignal.timeout(3000),
        },
      )
      const body = await response.json().catch(() => ({}))
      if (!response.ok || body.ok === false) {
        watcher.petError = '动作 ' + name + '：' + (body.message || ('HTTP ' + response.status))
      }
    } catch (error) {
      watcher.petError = '动作 ' + name + '：' + (error instanceof Error ? error.message : String(error))
    }
  }

  /** Every so often, a "nothing worth saying" beat still deserves body language. */
  const PET_IDLE_CHANCE = 0.34
  const PET_IDLE_GAP_MS = 60_000

  function maybeIdleAnim() {
    if (shadowMode()) return
    if (!petAnimations() || petBackendKind() !== 'dsh-pet') return
    const now = Date.now()
    if (now - watcher.lastIdleAnimAt < PET_IDLE_GAP_MS) return
    if (Math.random() > PET_IDLE_CHANCE) return
    watcher.lastIdleAnimAt = now
    const pool = IDLE_ANIMATIONS
    void sendPetAnim(pool[Math.floor(Math.random() * pool.length)])
  }

  /**
   * Show one short line on the configured pet backend, one bubble at a time.
   *
   * Every automatic line passes through the output contract: prompt/role leaks
   * are rejected, the visible text is cut to a grapheme budget, and the queue
   * entry keeps the beat, capture revision, scene and expiry. The action rides
   * on the entry and is requested only after the bubble is accepted.
   *
   * @param {string} text
   * @param {object|null} receipt activeDelivery receipt
   * @param {object} [options] `{ animation, limit, priority, ttlMs, marker, speak }`
   */
  /**
   * Ask the local small VLM for a one-line description, when the player turned it on.
   *
   * Off by default: this is the only place the plugin talks to a second model, and
   * it exists for the frames OCR cannot read. Every refusal path is logged; a
   * missing model is not an error, it is the normal state of a fresh install.
   *
   * @param {'clue-scan'|'no-text-change'|'player-ask'} trigger
   * @param {string} framePath
   * @param {string[]} ocrLines
   * @returns {Promise<object|null>}
   */
  /**
   * Fold one small-VLM outcome into the counters the status line reports.
   *
   * A transport error whose text mentions timeout/abort counts as a timeout:
   * that is the failure mode the 2026-12-08 review hit, and lumping it into
   * "error" would hide it again.
   */
  function noteVision(status, reason = '') {
    const text = String(reason || '')
    const shaped = status === 'error' && /timeout|abort/i.test(text) ? 'timeout' : status
    watcher.visionStats = bumpVisionStats(watcher.visionStats, { status: shaped, reason: text, at: Date.now() })
  }

  async function maybeCaption(trigger, framePath, ocrLines = []) {
    const config = visionConfig()
    if (!config.enabled) return null
    const now = Date.now()
    const calls = (Array.isArray(watcher.visionCalls) ? watcher.visionCalls : []).filter((at) => now - at < 600000)
    watcher.visionCalls = calls
    const decision = shouldCaption({
      config,
      trigger,
      ocrLines: Array.isArray(ocrLines) ? ocrLines : [],
      frameAgeMs: 0,
      callsInWindow: calls.length,
      now,
    })
    if (!decision.use) {
      noteVision('skipped', decision.reason)
      void appendDecision({ t: now, kind: 'vision-caption', trigger, status: 'skipped', reason: decision.reason })
      return null
    }
    watcher.visionCalls.push(now)
    try {
      const request = buildCaptionRequest({ framePath, prompt: '用一句话描述这个游戏画面里发生了什么，不要猜剧情。' })
      const response = await fetch('http://127.0.0.1:' + config.port + '/caption', {
        method: 'POST',
        headers: request.headers,
        body: JSON.stringify(request.body),
        signal: AbortSignal.timeout(config.timeoutMs),
      })
      const json = await response.json().catch(() => null)
      const parsed = parseCaptionResponse(json)
      noteVision(parsed.ok ? 'ok' : 'error', parsed.ok ? '' : parsed.reason)
      void appendDecision({ t: Date.now(), kind: 'vision-caption', trigger, status: parsed.ok ? 'ok' : 'empty', reason: parsed.reason, chars: parsed.caption.length })
      return parsed.ok ? parsed : null
    } catch (error) {
      noteVision('error', error instanceof Error ? error.message : String(error))
      void appendDecision({ t: Date.now(), kind: 'vision-caption', trigger, status: 'unavailable', reason: error instanceof Error ? error.message.slice(0, 80) : String(error).slice(0, 80) })
      return null
    }
  }

  /**
   * The `[画面] …` line a wake may carry, from the local Ollama vision model.
   *
   * Only text-free frames qualify: when OCR already read the screen the model
   * gets the words instead of a second opinion. The caption is cached per frame,
   * so a slow model never holds a wake, and a new frame invalidates the old text.
   */
  async function wakeCaptionBlock({ framePath, sampledAt, uiText, token }) {
    const config = visionConfig()
    if (!config.enabled) return ''
    if (typeof framePath !== 'string' || framePath === '') return ''
    const now = Date.now()
    const calls = (Array.isArray(watcher.visionCalls) ? watcher.visionCalls : []).filter((at) => now - at < BUDGET_WINDOW_MS)
    watcher.visionCalls = calls
    const decision = shouldCaption({
      config,
      trigger: 'no-text-change',
      ocrLines: uiText === '' ? [] : [uiText],
      frameAgeMs: Number.isFinite(sampledAt) && sampledAt > 0 ? Math.max(0, now - sampledAt) : Infinity,
      callsInWindow: calls.length,
    })
    if (!decision.use) {
      void appendDecision({ t: now, kind: 'vision-caption', trigger: 'no-text-change', status: 'skipped', reason: decision.reason })
      return ''
    }
    const result = await captionTracker.attempt({
      framePath,
      sampledAt,
      run: async (signal) => {
        calls.push(Date.now())
        return requestOllamaCaption({
          model: config.model,
          port: config.port,
          framePath,
          signal,
          prompt: '用一句中文描述这个游戏画面里正在发生什么，只写看得见的内容（人物、动作、明显的变化），不要推测剧情，不要给解法。',
        })
      },
    })
    if (result.caption === '') {
      if (result.status !== 'pending' && result.status !== 'busy') {
        watcher.lastCaptionReason = result.reason || result.status
        void appendDecision({ t: Date.now(), kind: 'vision-caption', trigger: 'no-text-change', status: 'unavailable', reason: result.reason || result.status })
      }
      return ''
    }
    if (!captureValid(token) || watcher.lastPath !== framePath) return ''
    watcher.lastCaptionAt = Date.now()
    watcher.lastCaptionReason = ''
    void appendDecision({
      t: Date.now(), kind: 'vision-caption', trigger: 'no-text-change',
      status: result.status === 'cached' || result.status === 'late' ? 'cached' : 'ok',
      chars: result.caption.length, preview: result.caption.slice(0, 60),
    })
    return '[画面] ' + result.caption + '\n'
  }

  /**
   * 小 VLM 的第二条通道：巡场看帧，只在「主体被破坏」时主动叫醒。
   *
   * 为什么不让它自由说话：一个 2B 模型看见红墙就会说成血案。这里把它的输出
   * 收窄成一行 JSON，再用 `destructionVerdict` 读成结论；读不出破坏就只有补充
   * 描述，不会变成唤醒。它的描述永远只是假设层：不进线索簿、不进记忆。
   *
   * @param {{framePath: string, sampledAt: number, changeKind?: string, goreHit?: boolean}} input
   * @returns {Promise<{destroyed: boolean, kind: string, what: string}|null>}
   */
  async function analyzeSalience(input = {}) {
    const framePath = typeof input.framePath === 'string' ? input.framePath : ''
    if (framePath === '') return null
    if (!visionSalient() && !visionAmbient()) return null
    const reviewSource = reviewActive() ? reviewKey() : ''
    const config = visionConfig()
    const now = Date.now()
    // 刚有一次带图唤醒：那一刻的帧模型已经亲眼看过，巡场不必重复。
    if (watcher.lastImageWakeAt > 0 && now - watcher.lastImageWakeAt < ambientAfterWakeMs()) {
      noteVision('skipped', 'after-wake')
      void appendDecision({ t: now, kind: 'vision-salient', status: 'skipped', reason: 'after-wake' })
      return null
    }
    if (watcher.lastAmbientFrame === framePath) return null
    // 分析预算：巡场开着就用巡场的额度，否则用主动唤醒的额度。两个数是两个通道
    // 各自的上限，不能拿大的那个冒充「总预算」，否则关掉一个还按它的额度花钱。
    const analysisCap = visionAmbient() ? ambientMaxPer10Min() : salientMaxPer10Min()
    const budget = salientGate.analysisAllowed({ now, maxPer10Min: analysisCap })
    if (!budget.allowed) {
      noteVision('skipped', 'budget')
      void appendDecision({ t: now, kind: 'vision-salient', status: 'skipped', reason: 'budget', used: budget.used, cap: budget.cap })
      return null
    }
    // 帧太旧就别看了：看一张早就过去的画面只会让描述变成猜。
    const sampledAt = Number(input.sampledAt) || 0
    if (sampledAt > 0 && now - sampledAt > MAX_FRAME_AGE_MS) {
      noteVision('skipped', 'stale')
      void appendDecision({ t: now, kind: 'vision-salient', status: 'skipped', reason: 'stale' })
      return null
    }
    salientGate.noteAnalysis(now)
    watcher.lastAmbientAt = now
    watcher.lastAmbientFrame = framePath
    let result
    try {
      result = await requestOllamaCaption({
        model: config.model,
        port: config.port,
        framePath,
        signal: AbortSignal.timeout(config.timeoutMs),
        prompt: salientPrompt(),
      })
    } catch {
      result = null
    }
    if (!result || result.ok !== true) {
      const reason = (result && result.reason) || 'error'
      noteVision(reason === 'timeout' ? 'timeout' : 'error', reason)
      void appendDecision({ t: Date.now(), kind: 'vision-salient', status: 'unavailable', reason })
      return null
    }
    const verdict = destructionVerdict(result.caption)
    if (reviewSource !== '' && reviewActive() && reviewSource === reviewKey() && verdict.parsed && verdict.what) {
      silentReview.addVisual({ kind: 'summary', text: verdict.what, at: sampledAt || now })
    }
    noteVision('ok')
    void appendDecision({
      t: Date.now(), kind: 'vision-salient', status: verdict.destroyed ? 'destroyed' : 'quiet',
      reason: verdict.kind, preview: verdict.what.slice(0, 60), parsed: verdict.parsed,
    })
    // 不是破坏：只留一句补充描述给下一轮唤醒，不叫醒、不记账。
    if (!verdict.destroyed) {
      watcher.lastCaption = verdict.what
      watcher.lastCaptionAt = Date.now()
      return verdict
    }
    const corroboration = input.goreHit === true || input.changeKind === 'cut' || input.changeKind === 'flash'
    const decision = salientGate.verdict({
      now: Date.now(),
      destroyed: true,
      strong: verdict.strong,
      corroboration,
      gapMs: salientGapMs(),
      voteWindowMs: SALIENT_DEFAULTS.voteWindowMs,
      maxPer10Min: salientMaxPer10Min(),
    })
    if (!decision.wake) {
      void appendDecision({ t: Date.now(), kind: 'vision-salient', status: 'held', reason: decision.reason })
      return verdict
    }
    // 别把过期的那一帧当成「现在」。两次采样以内仍然算现场。
    if (!captureValid() || Date.now() - (Number(input.sampledAt) || Date.now()) > 2 * 1500 + 1500) return verdict
    const holdUntil = salientGate.noteWake(Date.now(), salientHoldMs())
    watcher.salientHoldUntil = holdUntil
    watcher.salientSaidFrame = framePath
    void appendDecision({
      t: Date.now(), kind: 'vision-salient-wake', reason: decision.reason,
      caption: verdict.what.slice(0, 80), frame: framePath, holdUntil,
    })
    detach(maybeNotify({
      // 不传 ratio：主动唤醒不该被写成「换镜 100%」，它带的是另一句话。
      text: '', kind: 'salient', cuts: watcher.cuts, frame: framePath,
      sampledAt: Number(input.sampledAt) || Date.now(),
      salient: { caption: verdict.what, kind: verdict.kind },
    }), 'wake')
    return verdict
  }

  /** 巡场对下一轮唤醒的补充描述：只在几十秒内、且确实有一句话时才带。 */
  function ambientSupplementBlock() {
    if (!visionAmbient() && !visionSalient()) return ''
    if (watcher.lastCaptionAt === 0 || watcher.lastCaption === '') return ''
    if (Date.now() - watcher.lastCaptionAt > 60_000) return ''
    return '[画面近况] ' + String(watcher.lastCaption).slice(0, 60) + '（本地小模型的描述，只作参考）\n'
  }

  /** Load the local vision weights before the first wake needs them. */
  function warmVisionModel() {
    const config = visionConfig()
    if (!config.enabled) return
    void warmOllamaModel({ model: config.model, port: config.port, signal: AbortSignal.timeout(180_000) })
      .then((result) => appendDecision({ t: Date.now(), kind: 'vision-warm', status: result.ok ? 'ok' : 'failed', reason: result.reason }))
      .catch(() => {})
  }

  /** How long one bubble of a split reply stays up before the next one. */
  const PET_SEGMENT_HOLD_MS = 2600
  /** Gap between two bubbles of the same reply: long enough to read, short enough to stay one thought. */
  const PET_SEGMENT_GAP_MS = 1800

  /**
   * Send one reply as a short sequence of complete bubbles.
   *
   * The 2026-12-07 review: 8 of 55 replies were cut mid-sentence, and a bubble
   * that stops at 「更让…」 is worse than a quiet companion. Splitting keeps every
   * sentence whole; only the first bubble speaks, because three TTS calls in a
   * row is exactly what trips the provider's 429.
   *
   * @param {string[]} segments
   * @param {object|null} receipt
   * @param {object} [options] same as petSay
   * @returns {Promise<boolean>} whether the first bubble was accepted
   */
  async function petSaySequence(segments, receipt = null, options = {}) {
    const list = (Array.isArray(segments) ? segments : []).map((item) => String(item || '').trim()).filter((item) => item !== '')
    if (list.length === 0) return false
    if (receipt) options = { ...options, reviewSource: reviewActive() ? reviewKey() : '' }
    let accepted = await petSay(list[0], receipt, { ...options, scriptFirst: true, holdMs: PET_SEGMENT_HOLD_MS })
    for (const segment of list.slice(1)) {
      await new Promise((resolve) => setTimeout(resolve, PET_SEGMENT_GAP_MS))
      if (receipt !== null && typeof receipt.token === 'string' && receipt.token !== '' && !captureValid(receipt.token)) break
      const sent = await petSay(segment, receipt, { ...options, animation: null, scriptFirst: false, speak: false, holdMs: PET_SEGMENT_HOLD_MS })
      accepted = accepted || sent
    }
    return accepted
  }

  /**
   * Mirror the answer to a player-typed question onto the pet.
   *
   * Wakes already echo themselves through `activeDelivery`; a direct chat answer
   * has no beat and used to stay in the chat window only. The bubble gets the
   * first one or two complete sentences (markdown removed) and the same speak
   * switch as every other line (petSpeak).
   *
   * 玩家主动问答例外：内部状态词（决策日志/OCR/线索本…）放行整段念出——他问的
   * 就是这些细节，应答不该被当成模型自言自语拦掉；提示词/角色头等泄漏模式仍拦截。
   */
  async function mirrorChatReplyToPet(message, text) {
    if (petBackendKind() === 'off' || !petChatReplyEnabled()) return false
    const limit = petBubbleBudget('fish')
    const segmentMax = petSplitSegments() > 1 ? Math.min(3, petSplitSegments()) : 1
    // 托管时不在这里挑前一两句：整段交给鱼你一起，它自己按 bubbleMaxChars 拆。
    const plan = chatReplyToPetSegments(text, { limit, maxSegments: segmentMax, delegate: petDelegatesNative(), allowInternalState: true })
    if (!plan.ok) {
      void appendDecision({
        t: Date.now(),
        kind: 'chat-mirror',
        status: 'filtered',
        reason: plan.reason || 'empty',
        chars: String(text === undefined || text === null ? '' : text).length,
      })
      return false
    }
    const receipt = {
      kind: 'chat',
      beatId: '',
      messageId: message && message.id ? String(message.id) : '',
      sourceAt: Date.now(),
      token: captureToken(),
    }
    const options = { limit, marker: 'fish', ttlMs: PET_LINE_TTL_MS, allowInternalState: true }
    const delivered = plan.segments.length > 1
      ? await petSaySequence(plan.segments, receipt, options)
      : await petSay(plan.segments[0], receipt, options)
    void appendDecision({
      t: Date.now(),
      kind: 'chat-mirror',
      // Never report "accepted" for a line the pet layer already dropped: that was
      // exactly what made a missing bubble look like a delivery (2026-12-12).
      status: delivered ? 'accepted' : 'dropped',
      messageId: receipt.messageId,
      chars: plan.text.length,
      segments: plan.segments.length,
      shortened: plan.shortened === true,
    })
    return delivered === true
  }

  async function petSay(text, receipt = null, options = {}) {
    if (petBackendKind() === 'off') return false
    const marker = options.marker || (receipt?.kind === 'fact' ? 'fact' : 'fish')
    const cap = marker === 'puzzle'
      ? PET_PUZZLE_CAP
      : marker === 'fact' ? Math.min(PET_FACT_CAP, petMaxChars()) : Math.min(PET_LINE_CAP, petMaxChars())
    const limit = Math.min(Number(options.limit) || cap, cap)
    // 托管：不设预算、不拆条，只清洗和判泄漏。事实句（HUD 读数）例外——它是
    // 一行数字，本来就不该有长度以外的形态。
    const delegate = petDelegatesNative() && marker !== 'fact'
    // 玩家主动问答镜像时，整段（含 OCR/线索本这类内部状态词）都该念出来；
    // 这条许可要一路带进 petSay，否则这里放行、下面又按「泄漏」拦掉，
    // 镜像日志还会写成 accepted（2026-12-12 复盘）。
    const allowInternalState = options.allowInternalState === true
    // Fish with U hides a 〔cue〕 in the bubble but still counts it toward her
    // bubbleMaxChars, so a watch line is shaped smaller before the cue goes on.
    // A puzzle line keeps its budget on purpose: she splits the hint rather than
    // dropping words.
    const shapedLimit = delegate
      ? 0
      : petBackendKind() === 'fish-withu'
        ? fishWithuLineLimit({
          limit,
          petLimit: fishWithuBubbleLimit(),
          animation: options.animation || null,
          marker,
          wantScript: fishWithUScriptEnabled(),
          wantTone: fishWithUToneEnabled(),
          first: options.scriptFirst !== false,
        })
        : limit
    const shaped = delegate
      ? { ...preparePetText(text, { allowInternalState }), limit: 0, shortened: false }
      : shapeForPet(text, shapedLimit, allowInternalState)
    if (!shaped.ok) {
      void appendDecision({
        t: Date.now(),
        kind: 'pet-outcome',
        beatId: receipt?.beatId || '',
        status: 'filtered',
        reason: shaped.reason,
        chars: 0,
      })
      return false
    }
    const clean = shaped.text
    // 空文本和「与上一条一字不差」都在这里被丢掉。这不是错误，是去重；但以前
    // 它一声不响地 return，事后只能看到气泡没出现、日志里却什么都没有
    // （2026-12-12 复盘）。现在留一行 outcome，原因是可查的。
    if (clean === '' || clean === watcher.petLastText) {
      void appendDecision({
        t: Date.now(),
        kind: 'pet-outcome',
        beatId: receipt?.beatId || '',
        status: 'duplicate',
        reason: clean === '' ? 'empty' : 'same-as-last',
        chars: clean.length,
      })
      return false
    }
    watcher.petLastText = clean
    const sourceAt = Number(receipt?.sourceAt) || Date.now()
    const reviewReplyId = reviewActive() && marker !== 'puzzle' && receipt ? (receipt.messageId || receipt.beatId) : ''
    const ttlMs = Number(options.ttlMs) || (marker === 'puzzle' ? PET_HINT_TTL_MS : PET_LINE_TTL_MS)
    const entry = {
      text: clean,
      beatId: receipt?.beatId || '',
      ...(reviewReplyId ? { reviewReplyId, reviewSource: options.reviewSource ?? reviewKey() } : {}),
      sourceRevision: receipt?.token ?? captureToken(),
      segmentSeq: watcher.segmentSeq,
      sourceAt,
      expiresAt: sourceAt + ttlMs,
      priority: Number(options.priority) || (marker === 'puzzle' || marker === 'fact' ? 2 : 1),
      holdMs: Number(options.holdMs) || 0,
      marker,
      petWindow: marker === 'puzzle' ? 'puzzle' : (receipt?.kind === 'wake' ? 'wake' : 'reply'),
      animation: options.animation || null,
      emotion: options.emotion || null,
      // B1's other half: the V4 pack draws this name. It has to ride on the entry,
      // or the payload spread below never sees it.
      expression: options.expression || null,
      speak: options.speak !== false,
      shortened: shaped.shortened,
      // A cue belongs to the first bubble only: later segments of one reply are
      // continuations, and repeating the gesture on each looks like a twitch.
      scriptFirst: options.scriptFirst !== false,
    }
    if (delegate) {
      // 不排队：直接交给鱼你一起自己的队列。她的 enqueue 只是 push，只有显式
      // interrupt 才会清队，而这条路径永远不带 interrupt，所以到达顺序即播放顺序。
      void appendDecision({
        t: Date.now(),
        kind: 'pet-delegate',
        beatId: entry.beatId,
        marker,
        chars: clean.length,
        segments: 1,
      })
      return deliverPetLine(entry)
    }
    const outcome = petQueueFor().push(entry, Date.now())
    // A queued line is not "replaced" any more (2026-12-10): only an expired
    // entry or an overflowed queue drops something, and both are logged with the
    // reason the player can check later.
    for (const lost of outcome.droppedAll || []) {
      void appendDecision({
        t: Date.now(),
        kind: 'pet-delivery',
        beatId: lost.beatId || '',
        status: outcome.status === 'dropped' ? 'queue-overflow' : 'expired',
        reason: outcome.status,
      })
    }
    if (outcome.status === 'expired' || outcome.status === 'dropped') {
      void appendDecision({ t: Date.now(), kind: 'pet-outcome', beatId: entry.beatId, status: outcome.status })
      if (outcome.send === null) return false
    }
    if (outcome.send !== null) return deliverPetLine(outcome.send)
    schedulePetFlush(outcome.nextAt)
    return true
  }
  /** Wake instruction preset, with the legacy custom flag as a fallback. */
  const legacyUseCustomWakePrompt = () => readOption(config, 'useCustomWakePrompt', false) === true
  const wakePromptPreset = () => resolveWakePromptPreset(readOption(config, 'wakePromptPreset', ''), legacyUseCustomWakePrompt())
  const useCustomWakePrompt = () => wakePromptPreset() === 'custom'
  const customWakePrompt = () => String(readOption(config, 'wakePrompt', '')).trim().slice(0, 1200)
  const wakePrompt = () => resolveWakePrompt({ preset: wakePromptPreset(), custom: customWakePrompt(), useCustom: legacyUseCustomWakePrompt() })
  /**
   * The instruction text the next wake will actually carry, before the runtime
   * additions (scene-style sentence, few-shot pair, marker rule, memory digest).
   * The configuration page shows this exact string, so the page and the wake
   * cannot drift apart again — the page used to keep its own copy of the presets.
   */
  const wakePromptEffective = () => effectiveWakePrompt({
    preset: wakePromptPreset(),
    custom: customWakePrompt(),
    useCustom: legacyUseCustomWakePrompt(),
    extra: VISUAL_ENTITY_CHECK,
  })
  // 0 means "no minimum interval": clearing the box in the config page is not
  // silently turned back into 45 seconds.
  const notifyMinGapMs = () => Math.round(numberOption(readOption(config, 'notifyMinGapMs', 45000), 0, 3600000, 45000))
  /** Real-time mode asks for every change, so the ten-per-window cap is optional. */
  const notifyUnlimited = () => readOption(config, 'notifyUnlimited', false) === true
  /** 0 also means unlimited, so an explicit count of zero behaves like the switch. */
  const notifyMaxPer10Min = () => Math.round(numberOption(readOption(config, 'notifyMaxPer10Min', 10), 0, 1000, 10))
  /** Remember the agent that last drove this plugin, so change notices can wake it. */
  function rememberAgent(exec) {
    const agent = exec && exec.agent
    if (agent && typeof agent.followup === 'function') {
      watchDialogue.bind(agent)
      if (reviewActive() && sessionIdOf(agent) === watchDialogue.targetId() && agent.status === 'running') silentReview.interrupt()
    }
    // Any tool call is proof the model is awake; the wake path uses this to
    // notice a session that stopped answering.
    watcher.lastAgentCallAt = Date.now()
  }

  /**
   * Pending work in the target agent's inbox, as the public Agent API exposes it.
   *
   * `nextTurn` counts whole follow-up turns still waiting; `nextStep` counts input
   * that will be injected at the next step boundary. `plugin` is how many of the
   * pending turns this plugin queued itself.
   */
  function inboxDepth(agent = watcher.notifyAgent) {
    const inbox = agent && agent.inbox
    const nextTurn = inbox && Array.isArray(inbox.nextTurn) ? inbox.nextTurn.length : 0
    const nextStep = inbox && Array.isArray(inbox.nextStep) ? inbox.nextStep.length : 0
    const plugin = inbox && Array.isArray(inbox.nextTurn)
      ? inbox.nextTurn.filter((message) => message && message.source && message.source.kind === 'game-companion').length
      : 0
    return {
      status: agent && typeof agent.status === 'string' ? agent.status : inbox ? 'unknown' : 'unavailable',
      nextTurn,
      nextStep,
      plugin,
      total: nextTurn + nextStep,
    }
  }

  /**
   * Plain text of a queued inbox message, whichever shape the Host uses.
   * @param {object} message
   * @returns {string}
   */
  function noticeTextOf(message) {
    if (!message || typeof message !== 'object') return ''
    if (typeof message.text === 'string') return message.text
    const content = Array.isArray(message.content) ? message.content : []
    return content
      .filter((part) => part && part.type === 'text' && typeof part.text === 'string' && !part.text.startsWith('【场内短笔记】\n'))
      .map((part) => part.text)
      .join('\n')
  }

  /**
   * Collect one already-captured text line as a possible text wake.
   *
   * Called from the three places that already store text: the subtitle OCR
   * recorder, the clue scan recorder and the ASR handler. No screenshot, no OCR
   * request, no capture lock — the line is already in hand. Lines are batched for
   * a moment so one beat becomes one wake instead of one wake per subtitle.
   *
   * @param {string} text
   * @param {number} at epoch ms of the observation
   * @param {'ocr'|'clue'|'asr'} source
   * @param {object} [extra] confidence/emotion/insideVideo/lowConfidence/evId/frame
   */
  function noteTextForWake(text, at, source, extra = {}) {
    if (reviewActive() && extra.reviewEligible !== false && (source !== 'asr' || observedAudioTrusted())
      && at >= reviewSince && at >= captureScope.snapshot().activeSince && !isEchoOfSelf(text)
      && !(puzzleMode() && puzzleSpoilerGuard() && vault.leaks(text).leak)) {
      const insideVideo = extra.reviewInsideVideo ?? extra.insideVideo
      const scored = scoreTextWake({ text, source, ...extra, insideVideo })
      silentReview.addEvidence({ text, at, source, score: scored.score, filterReason: scored.skip,
        insideVideo, structured: extra.structured,
        evidenceIds: extra.evId ? [extra.evId] : [] })
    }
    if (!watcher.running || !autoNotify() || !textWakeEnabled()) return
    if (!textWakeKinds().has(source)) return
    const scored = scoreTextWake({
      text,
      source,
      confidence: extra.confidence,
      emotion: extra.emotion,
      insideVideo: extra.insideVideo,
      lowConfidence: extra.lowConfidence,
      weights: textWakeWeights(),
    })
    if (scored.skip !== '' || scored.score <= 0) return
    const state = watcher.textWake
    state.pending.push({
      text: String(text).trim().slice(0, 160),
      at: Number(at) || Date.now(),
      source,
      score: scored.score,
      parts: scored.parts,
      boundary: scored.boundary,
      // A question / surprise / self-ask may jump the normal gap (configurable).
      urgent: textWakeUrgentBypass() && scored.urgent === true,
      beats: scored.beats || {},
      evId: extra.evId || '',
      frame: extra.frame || '',
    })
    if (state.pending.length > 24) state.pending.splice(0, state.pending.length - 24)
    if (state.timer !== null) return
    state.timer = setTimeout(() => {
      state.timer = null
      detach(evaluateTextWakes(), 'text-wake')
    }, 700)
    if (typeof state.timer.unref === 'function') state.timer.unref()
  }

  /** "HH:MM:SS" in local time, for the line stamps in a text wake. */
  function textWakeClock(at) {
    const date = new Date(Number(at) || Date.now())
    const pad = (value) => String(value).padStart(2, '0')
    return pad(date.getHours()) + ':' + pad(date.getMinutes()) + ':' + pad(date.getSeconds())
  }

  /** Was this line (or a near-identical reading) already carried by a text wake? */
  function textWakeSeenRecently(text, now) {
    const key = textWakeDedupeKey(text)
    if (key === '') return true
    const windowMs = textWakeDedupeSec() * 1000
    const state = watcher.textWake
    state.recent = state.recent.filter((entry) => now - entry.at < windowMs)
    return state.recent.some((entry) => entry.key === key)
  }

  /**
   * Decide whether the collected text deserves one wake, then send it.
   *
   * The picture wake is untouched: this path only adds a notice when the change
   * detectors had nothing to say. Every refusal that the player can tune is
   * logged, so a silent session can be explained afterwards.
   */
  async function evaluateTextWakes() {
    const state = watcher.textWake
    const batch = state.pending.splice(0, state.pending.length)
    if (batch.length === 0) return
    if (!watcher.running || !autoNotify() || !textWakeEnabled() || !captureValid()) return
    const now = Date.now()
    if (now - batch[batch.length - 1].at > 120_000) return

    const fresh = batch.filter((item) => !textWakeSeenRecently(item.text, now))
    if (fresh.length === 0) {
      state.lastSkip = 'duplicate'
      return
    }
    // Remember every fresh line: it feeds both the de-dupe table and the
    // "several lines in one beat" bonus below.
    for (const item of fresh) {
      state.recent.push({ at: now, key: textWakeDedupeKey(item.text), score: item.score, text: item.text })
    }
    if (state.recent.length > 60) state.recent.splice(0, state.recent.length - 60)

    const clusterMs = TEXT_WAKE_DEFAULTS.clusterSec * 1000
    const cluster = state.recent.filter((entry) => now - entry.at <= clusterMs && entry.score >= 18).length
    const clusterBonus = cluster >= 3 ? 20 : 0
    const base = Math.max(...fresh.map((item) => item.score))
    const score = Math.min(100, base + clusterBonus)
    const boundary = fresh.some((item) => item.boundary)
    // An urgent beat is a momentary event: the streamer just asked something or
    // yelped. Answering it 30 seconds later is not a late answer, it is a wrong
    // one. It bypasses the static gap, the shared picture-wake gap and the normal
    // text gap, but still honours its own (much shorter) floor and every cap.
    const urgent = textWakeUrgentBypass() && fresh.some((item) => item.urgent === true)
    // An urgent beat also gets its own score floor: the tiered weights are 20–30,
    // so holding them to the normal 45 would make the tiers unreachable.
    const minScore = urgent ? Math.min(textWakeMinScore(), textWakeUrgentMinScore()) : textWakeMinScore()
    if (!boundary && score < minScore) {
      state.lastSkip = 'low-score'
      return
    }
    if (isScareMutedNow(now)) {
      if (puzzleMode()) noteSuppress('text-wake', 'scare')
      return
    }
    if (!boundary && !urgent) {
      const sceneKind = currentScene(now)
      if (sceneKind === 'credits' || sceneKind === 'menu' || sceneKind === 'external') {
        if (puzzleMode()) noteSuppress('text-wake', 'scene:' + sceneKind)
        return
      }
      // A real picture wake just went out: the player is already being answered.
      if (textWakeStaticSec() > 0 && watcher.lastWakeAt > 0 && now - watcher.lastWakeAt < textWakeStaticSec() * 1000) {
        state.lastSkip = 'static-gap'
        return
      }
    } else if (urgent) {
      // Even urgent must not fire into a menu/credits card.
      const sceneKind = currentScene(now)
      if (sceneKind === 'credits' || sceneKind === 'menu' || sceneKind === 'external') {
        if (puzzleMode()) noteSuppress('text-wake', 'scene:' + sceneKind)
        return
      }
    }
    const policy = puzzleMode() ? puzzleWakePolicy() : 'coexist'
    const tension = puzzleMode() && puzzleTensionQuiet() && watcher.puzzle.tension >= 0.7
    const decision = textWakeAllowed({
      policy,
      score,
      minScore,
      gapMs: (urgent ? textWakeUrgentMinGapSec() : textWakeGapSec()) * 1000,
      doubled: tension && !urgent,
    })
    if (!decision.allowed) {
      if (puzzleMode()) noteSuppress('text-wake', decision.reason)
      state.lastSkip = decision.reason
      return
    }
    if (state.lastSentAt > 0 && now - state.lastSentAt < decision.gapMs) {
      state.lastSkip = 'gap'
      return
    }
    // Shared quota with picture wakes: honour the minimum gap so the two
    // channels do not double up. The 10-minute count stays separate (design
    // review): sharing it is what starved the clue notices in the 2026-12-07 run.
    if (!urgent && puzzleShareQuota() && watcher.notifyAt > 0 && now - watcher.notifyAt < notifyMinGapMs()) {
      if (puzzleMode()) noteSuppress('text-wake', 'shared-gap')
      state.lastSkip = 'shared-gap'
      return
    }
    if (now - state.windowStart > 600_000) {
      state.windowStart = now
      state.count = 0
    }
    const cap = textWakeMaxPer10Min()
    if (cap > 0 && state.count >= cap) {
      state.lastSkip = 'cap'
      return
    }

    // Only lines that carry something ride along with the winning one: a weak
    // fragment must not be quoted back to the model just because a strong line
    // landed in the same beat.
    const carried = fresh.filter((item) => item.score >= 18)
    const lines = mergeTextWakeLines(
      (carried.length > 0 ? carried : fresh).map((item) => ({ text: item.text, at: item.at })),
      { maxLines: 5, maxChars: 480 },
    )
    const composed = composeTextWake({ lines, clock: textWakeClock, source: fresh.every((item) => item.source === 'asr') ? 'asr' : '', boundary })
    if (composed.text === '') return
    const sources = [...new Set(fresh.map((item) => item.source))].join(',')
    const frame = fresh.find((item) => item.frame !== '')?.frame || ''
    if (puzzleSpoilerGuard() && vault.size() > 0 && vault.leaks(composed.text).leak) {
      void appendDecision({ t: now, kind: 'spoiler-block', outlet: 'text-wake', puzzleId: vault.leaks(composed.text).puzzleId })
      return
    }
    const bookkeeping = () => {
      state.lastSentAt = now
      state.count += 1
      watcher.notifyAt = now
      watcher.notifyCount += 1
      void appendDecision({
        t: now,
        kind: 'text-wake',
        score,
        parts: fresh.map((item) => item.parts),
        lines: composed.lines,
        sources,
        cluster,
        boundary,
        urgent,
        beats: fresh.map((item) => item.beats).filter(Boolean),
        gapMs: decision.gapMs,
        ...(puzzleMode() ? { wakePolicy: policy } : {}),
        ...(frame !== '' ? { frame } : {}),
      })
    }
    if (shadowMode() || textWakeShadow()) {
      bookkeeping()
      void appendDecision({ t: now, kind: 'text-wake-shadow', score, lines: composed.lines, preview: composed.text.slice(0, 160) })
      return
    }
    const options = { withSilentReview: true, ...(frame !== '' ? { withImage: true, framePath: frame } : {}) }
    if (puzzleMode()) {
      requestNotice({
        kind: 'text-wake',
        text: composed.text,
        options: { ...options, token: captureToken() },
        onSent: bookkeeping,
      })
      return
    }
    if (await sendNotice(composed.text, options)) bookkeeping()
  }

  /**
   * Queue a wake whose target session is backed up.
   *
   * The 2026-12-07 review found wakes disappearing while the model was inside a
   * long turn: the old code dropped them (or replaced the one queued notice).
   * Now they are appended to one pending message and delivered when the queue
   * drains, so a busy minute costs latency, not content.
   */
  function queueBusyNotice(text, options = {}) {
    if (!wakeMergeWhileBusy()) {
      watcher.notifySkipped += 1
      return false
    }
    const body = String(text || '')
    if (body === '') return false
    const state = watcher.busyWake
    const now = Date.now()
    if (state.text === '') {
      state.text = body
      state.since = now
      state.options = { ...options }
    } else {
      // Keep the newest two sections, cap the whole message so one busy minute
      // cannot turn into a wall of text.
      if (!state.text.includes(body.slice(0, 24))) state.text = state.text + '\n' + body
      if (state.text.length > 3600) state.text = state.text.slice(-3600)
      if (options.withSilentReview) state.options.withSilentReview = true
      state.options.puzzleOnly = state.options.puzzleOnly && options.puzzleOnly === true
    }
    state.count += 1
    void appendDecision({ t: now, kind: 'wake-merge', items: state.count, chars: state.text.length, sinceMs: now - state.since })
    if (state.timer === null) {
      state.timer = setTimeout(() => {
        state.timer = null
        detach(flushBusyNotice(), 'wake-merge')
      }, 4000)
      if (typeof state.timer.unref === 'function') state.timer.unref()
    }
    return true
  }

  /** Deliver the merged pending wake once the target session has room again. */
  async function flushBusyNotice() {
    const state = watcher.busyWake
    if (state.inFlight || state.text === '') return
    if (!watcher.running || !captureValid()) {
      state.text = ''
      state.since = 0
      state.count = 0
      return
    }
    const agent = await watchDialogue.resolve(() => captureValid())
    if (!agent) return
    const now = Date.now()
    if (inboxDepth(agent).total >= 4) {
      if (now - state.since > 180_000) {
        void appendDecision({ t: now, kind: 'wake-drop', reason: 'busy-too-long', chars: state.text.length })
        state.text = ''
        state.since = 0
        state.count = 0
        return
      }
      state.timer = setTimeout(() => {
        state.timer = null
        detach(flushBusyNotice(), 'wake-merge')
      }, 5000)
      if (typeof state.timer.unref === 'function') state.timer.unref()
      return
    }
    const text = state.text
    state.text = ''
    state.since = 0
    state.count = 0
    state.inFlight = true
    try {
      const options = state.options
      state.options = {}
      // A merged message covers several moments; pairing it with the first wake's
      // frame would point the model at the wrong picture, so it goes out as text.
      const sent = await sendNotice(text, { merged: true, withSilentReview: options.withSilentReview === true, puzzleOnly: options.puzzleOnly === true, ...(options.token ? { token: options.token } : {}) })
      void appendDecision({ t: Date.now(), kind: sent ? 'wake-merge-sent' : 'wake-merge-failed', chars: text.length })
      if (!sent && state.text === '') {
        // The queue filled up again between the check and the send: keep the
        // merged text and retry instead of losing it.
        state.text = text
        state.since = Date.now()
        state.options = options
        state.timer = setTimeout(() => {
          state.timer = null
          detach(flushBusyNotice(), 'wake-merge')
        }, 5000)
        if (typeof state.timer.unref === 'function') state.timer.unref()
      }
    } finally {
      state.inFlight = false
    }
  }

  /**
   * Build the wake message content, optionally with the newest frame attached.
   *
   * Attaching the picture saves a whole `game_look` round trip: the model can
   * answer from the message itself instead of calling a tool first. Any failure
   * (no attachment service, unreadable frame, refused image) falls back to text,
   * which is exactly the old behaviour.
   *
   * @returns {{ parts: object[], attached: boolean }}
   */
  async function wakeContent(text, textWithImage, framePath) {
    const fallback = { parts: [{ type: 'text', text }], attached: false }
    if (!wakeWithImage()) return fallback
    const attachments = ctx.get('attachments')
    if (!attachments || typeof attachments.admitPromptContent !== 'function') return fallback
    const frame = watcher.frames.length > 0 ? watcher.frames[watcher.frames.length - 1] : null
    const path = framePath || (frame ? frame.path : watcher.lastPath)
    if (!path) return fallback
    const candidates = framePath
      ? (() => {
          const end = watcher.frames.findLastIndex((entry) => entry.path === framePath) + 1
          return watcher.frames.slice(Math.max(0, end - 4), end)
        })()
      : watcher.frames.slice(-4)
    const plan = planWakeImages({ count: candidates.length, wakeSheet: readOption(config, 'wakeSheet', false) === true, policy: 'count' })
    if (plan.mode === 'sheet+detail') {
      try {
        if (candidates.length < 2) throw new Error('not enough saved frames')
        const sheet = await buildSheet(4, { frames: candidates, fixedCols: plan.sheet.cols, wake: true })
        const parts = await attachments.admitPromptContent([
          { type: 'text', text: (textWithImage || text) + '\n时序拼图：' + sheet.manifestHeader + '（随后是变化最大的原存帧）：\n' + sheet.manifest.join('\n') },
          { type: 'image', data: sheet.encoded, mediaType: 'image/png', name: 'timeline.png' },
          { type: 'image', data: sheet.detail, mediaType: 'image/png', name: 'detail.png' },
        ])
        if (!Array.isArray(parts) || parts.filter((part) => part.type === 'image').length !== 2) throw new Error('sheet attachments refused')
        watcher.wakeImages += 2
        return { parts, attached: true }
      } catch (error) {
        void appendDecision({ t: Date.now(), kind: 'wake-sheet', status: 'fallback', reason: String(error?.message ?? error) })
      }
    }
    try {
      const data = (await readFile(path)).toString('base64')
      const parts = await attachments.admitPromptContent([
        { type: 'text', text: textWithImage || text },
        { type: 'image', data, mediaType: 'image/png', name: 'frame.png' },
      ])
      if (!Array.isArray(parts) || !parts.some((part) => part.type === 'image')) return fallback
      watcher.wakeImages += 1
      return { parts, attached: true }
    } catch (error) {
      // Attaching must never block a wake; text still carries the summary.
      watcher.error = '唤醒附图失败：' + (error instanceof Error ? error.message : String(error))
      return fallback
    }
  }

  /** Whether this Host serves the attachment service the wake path needs. */
  function wakeImageSupport() {
    try {
      const attachments = ctx.get('attachments')
      return Boolean(attachments && typeof attachments.admitPromptContent === 'function')
    } catch {
      return false
    }
  }

  /** Send one notice into the owning session. Returns true when it went out. */
  let watchRecord = createWatchRecord()
  let lastRecordedAt = 0
  let watchRecordError = ''
  const requireSegmentAnalysis = () => readOption(config, 'requireSegmentAnalysis', false) === true
  const writeWatchRecord = async (dir, row) => {
    await mkdir(dir, { recursive: true })
    await appendFile(join(dir, 'watch-record.jsonl'), JSON.stringify(row) + '\n', 'utf8')
  }
  function cancelWatchSegment(reason) {
    const segment = watchRecord.pending()
    if (!segment) return
    watchRecord.discard(segment)
    if (segment.delivered) void writeWatchRecord(segment.directory, {
      kind: 'not-delivered', id: segment.id, t: Date.now(), reason,
    }).catch(() => {})
  }
  let lastLookAt = 0
  let strictLookState = 'no-data'
  let strictDelivering = false
  const requireLook = () => readOption(config, 'requireLook', false) === true
  function lookPermission(now) {
    return lookGate({ now, dataNoticeAt: watcher.dataNoticeAt, lastAgentCallAt: watcher.lastAgentCallAt,
      lastImageWakeAt: watcher.lastImageWakeAt, misses: watcher.notifyMisses, strict: requireLook(), lastLookAt })
  }
  function sendNotice(text, options = {}) {
    if (!reviewActive()) return sendForegroundNotice(text, options)
    reviewForeground += 1
    silentReview.interrupt()
    return sendForegroundNotice(text, options).finally(() => {
      reviewForeground -= 1
      silentReview.wake()
    })
  }
  async function sendForegroundNotice(text, options) {
    if (options.lookReminder) return deliverNotice(text, options)
    const strict = requireLook(), record = requireSegmentAnalysis()
    if (!strict && !record) return deliverNotice(text, options)
    const ledger = watchRecord
    if (strictDelivering || (strict && !lookPermission(Date.now()).release) || (record && ledger.pending())) return false
    if (shadowMode()) return false
    const token = options.token ?? captureToken()
    if (!captureValid(token)) return false
    strictDelivering = true
    const start = Date.now()
    let segment = null, sent = false
    const onDelivered = (at, attached, messageId) => {
      if (segment) {
        segment.messageId = messageId
        ledger.delivered(segment)
      }
      if (!strict) return
      watcher.dataNoticeAt = at
      if (attached) lastLookAt = at + 1
    }
    options = { ...options, onDelivered }
    try {
      if (record) {
        const from = Math.min(start, lastRecordedAt || watchStartAt || start)
        const frames = watcher.frames.filter(frame => frame.at > from && frame.at <= start)
          .map(({ at, path, change }) => ({ at, path, change }))
        const speech = observedAudioTrusted() ? (watcher.queue?.read({ lastSec: Math.max(1, (start - from) / 1000), limit: 500 }).events ?? [])
          .filter(event => event.kind === 'speech' && event.storyEligible === true && event.at > from && event.at <= start)
          .map(({ at, text, channel }) => ({ at, text, ...(channel ? { channel } : {}) })) : []
        segment = ledger.stage({ from, to: start, frames, speech, channels: channelStates() }, memoryDir())
        await writeWatchRecord(segment.directory, { kind: 'facts', id: segment.id, t: start, ...segment.facts })
        watchRecordError = ''
        const note = '\n本段分析（' + segment.id + '）：看完后用 game_watch_note 提交本段结论；没看到也要说明采样缺口，未提交前不会投递下一段。'
        text += note
        options = { ...options, token, recordSegment: true, ...(options.textWithImage ? { textWithImage: options.textWithImage + note } : {}) }
      }
      if (!await deliverNotice(text, options) || !captureValid(token) || watchRecord !== ledger) return false
      sent = true
      if (segment) {
        ledger.delivered(segment)
        lastRecordedAt = start
        void appendDecision({ t: start, kind: 'watch-record', status: 'awaiting-analysis', id: segment.id })
      }
      return true
    } catch (error) {
      watchRecordError = '观看记录写入失败：' + String(error?.message ?? error)
      return false
    } finally {
      if (segment && !sent) {
        ledger.discard(segment)
        await writeWatchRecord(segment.directory, { kind: 'not-delivered', id: segment.id, t: start, reason: 'send-not-confirmed' }).catch(() => {})
      }
      strictDelivering = false
    }
  }
  async function deliverNotice(text, options = {}) {
    const token = options.token ?? captureToken()
    const valid = () => !shadowMode() && captureValid(token) && (!options.expiresAt || Date.now() < options.expiresAt)
    if (!valid()) return false
    try {
      const agent = await watchDialogue.resolve(valid)
      if (!agent || !valid()) return false
      watcher.notifyAgent = agent
      // A session that is already backed up must not get yet another turn
      // queued behind it; the next change will try again once it drains.
      const depth = inboxDepth(agent)
      if (depth.total >= 4) {
        // A backed-up session gets one merged notice later instead of losing
        // this one: the old drop is what made the 2026-12-07 session lose four
        // wakes while the model was inside its first long turn.
        if (options.merged === true || options.recordSegment === true) {
          watcher.notifySkipped += 1
          return false
        }
        queueBusyNotice(text, options)
        return false
      }
      // At most one companion notice may wait: drop the older queued ones so a
      // finished turn never reads three stale "look now" messages in a row. What
      // the older ones were about is merged into this message below instead of
      // disappearing.
      const inbox = agent.inbox
      const squeezed = []
      if (inbox && typeof inbox.remove === 'function' && Array.isArray(inbox.nextTurn)) {
        for (const message of inbox.nextTurn) {
          if (!message || !message.source || message.source.kind !== 'game-companion') continue
          const older = noticeTextOf(message)
          if (older !== '') squeezed.push(older)
          try {
            inbox.remove(message.id)
            pendingDeliveries.drop(message.id)
          } catch {
            /* already claimed by the driver */
          }
        }
      }
      let body = text
      let bodyWithImage = options.textWithImage
      if (squeezed.length > 0) {
        const note = '\n（刚才还提到：' + squeezed.slice(-2).map((line) => line.split('\n')[0].slice(0, 80)).join(' / ') + '）'
        body += note
        if (typeof bodyWithImage === 'string') bodyWithImage += note
      }
      // Apply the outlet contract at the final send, including text wakes, banter and busy merges.
      if (petBackendKind() !== 'off' && !options.puzzleOnly) {
        const rule = '\n' + petReplyHint(markedRepliesOnly(), petAnimations())
        body += rule
        if (typeof bodyWithImage === 'string') bodyWithImage += rule
      }
      const built = options.withImage === true
        ? await wakeContent(body, bodyWithImage, options.framePath)
        : { parts: [{ type: 'text', text: body }], attached: false }
      // The agent API stores this object verbatim as the surface `user/message`
      // event, and the persistence reader refuses a message without a stable
      // identity. Always pass a complete user message, never a bare content bag.
      if (!valid()) return false
      const messageId = randomUUID()
      const notice = { messageId, token, beatId: options.beatId || '', expiresAt: options.expiresAt || 0,
        sourceAt: options.sourceAt || Date.now(), kind: options.fact ? 'fact' : 'notice',
        // The model that took this wake, captured once: a reply can arrive after
        // the player switched models, and a debrief wants the one that answered.
        model: modelLabelOf(agent) }
      pendingDeliveries.stage(messageId, notice)
      const reviewBlock = options.withSilentReview ? silentReviewBlock(token) : ''
      try {
        await agent.followup({
          id: messageId,
          role: 'user',
          content: [
            ...(reviewBlock ? [{ type: 'text', text: reviewBlock + '\n' }] : []),
            ...built.parts.map((part) => {
              // The prompt-admission result is a Host value; persist plain blocks.
              if (part.type === 'image') return { type: 'image', attachment: part.attachment }
              return { type: 'text', text: part.text }
            }),
          ],
          source: { kind: 'game-companion' },
        })
      } catch (error) {
        pendingDeliveries.drop(messageId)
        throw error
      }
      if (!valid()) return false
      const deliveredAt = Date.now()
      options.onDelivered?.(deliveredAt, built.attached, messageId)
      if (built.attached) {
        // The frame travelled with the message, so the model already saw it:
        // this wake must not be followed by a "you did not look" nudge.
        watcher.lastImageWakeAt = Date.now()
      }
      return true
    } catch (error) {
      watcher.error = error instanceof Error ? error.message : String(error)
      return false
    }
  }

  /**
   * Push a short change notice into the session that owns the watcher.
   *
   * Deliberately an instruction, not a data dump: the sampler already wrote the
   * events, so repeating them in the message only costs tokens. If the previous
   * wake produced no tool call, withhold new data and ask for a look first —
   * handing data to a model that has not looked just buys a blind summary. After
   * five silent wakes the watching session stops being woken at all.
   */
  async function maybeNotify(info) {
    if (!autoNotify() || (!requireLook() && watcher.notifyExhausted) || banterMode() === 'facts') return
    if (!captureValid()) return
    const token = captureToken()
    const now = Date.now()
    const salient = info && typeof info.salient === 'object' && info.salient !== null ? info.salient : null
    // 一次主动唤醒之后，普通画面唤醒要让位：同一件事不说两遍。
    // 主动唤醒自己不受这条约束（否则它会把自己的静默窗口当成拒绝）。
    if (salient === null && watcher.salientHoldUntil > now) {
      watcher.salientSuppressed += 1
      salientGate.noteSuppressed()
      void appendDecision({ t: now, kind: 'wake', status: 'suppressed', reason: 'salient-hold', until: watcher.salientHoldUntil })
      return
    }
    if (salient === null && watcher.salientSaidFrame !== '' && info && info.frame === watcher.salientSaidFrame) {
      watcher.salientSuppressed += 1
      salientGate.noteSuppressed()
      void appendDecision({ t: now, kind: 'wake', status: 'suppressed', reason: 'salient-frame-said', frame: watcher.salientSaidFrame })
      return
    }
    if (isScareMutedNow()) {
      if (puzzleMode()) noteSuppress('wake', 'scare')
      return
    }
    const rawText = String((info && info.text) || '')
    // A completion card outranks the cadence and the scene gate. The 2026-12-07
    // 《黑暗小红帽》 run treated `TRUE END 3 「狼一样的男人」` as an ordinary cut, and
    // the wrap-up after it never went out because the title screen counts as a
    // menu. One ending wake per card, and one wrap-up wake per run.
    // The card can be split over several OCR lines, so look back a few seconds.
    const ending = endingMarkerOf(rawText) || endingFromRecentLines(now)
    const endingFresh = isEndingWakeFresh({
      marker: ending === null ? null : ending.marker,
      lastEndingWakeAt: watcher.lastEndingWakeAt,
      lastEndingMarker: watcher.lastEndingMarker,
      now,
      gapMs: ENDING_WAKE_GAP_MS,
    })
    if (ending !== null && watcher.endingSeenAt === 0) watcher.endingSeenAt = now
    const wrapUp = isWrapUpDue({ pending: watcher.wrapUpPending, sent: watcher.wrapUpSent })
    const priority = endingFresh || wrapUp || salient !== null
    const sceneKind = currentScene()
    if (isSceneSuppressed({ sceneKind, priority })) {
      if (puzzleMode()) noteSuppress('wake', 'scene:' + sceneKind)
      return
    }
    // Overlay policy: the wake still exists in coexist mode; passive/quiet only
    // decide whether *this* wake goes out, and every refusal is logged.
    if (puzzleMode()) {
      const decision = wakeAllowed({
        policy: puzzleWakePolicy(),
        kind: typeof (info && info.kind) === 'string' ? info.kind : '',
        now,
        lastSentAt: watcher.notifyAt,
        minGapMs: notifyMinGapMs(),
        doubled: puzzleTensionQuiet() && watcher.puzzle.tension >= 0.7,
      })
      if (!decision.allowed) {
        noteSuppress('wake', decision.reason)
        return
      }
    }
    if (!priority && now - watcher.notifyAt < notifyMinGapMs()) return
    if (now - watcher.notifyWindowStart > 600000) {
      watcher.notifyWindowStart = now
      watcher.notifyCount = 0
    }
    const cap = notifyUnlimited() ? 0 : notifyMaxPer10Min()
    if (!priority && cap > 0 && watcher.notifyCount >= cap) return

    // Full-screen capture also sees DSH's own UI (task badge, sidebar, composer).
    // Those repaints are not game content, so they never deserve a wake-up.
    if (isHostUi(rawText)) return
    // Everything below only looks at story lines. The raw text still decides the
    // wake (a repaint is worth a look), but counters, player chrome and the pet's
    // own bubble must not ride along as "屏幕文字" — that is what made the model
    // comment on "38 轮 145 步·251 tok/s".
    const uiText = rawText
      .split(/[\n。]+/)
      .map((line) => line.trim())
      .filter((line) => line !== '' && !isChromeLine(line) && !isNoiseLine(line) && !isEchoOfSelf(line))
      .join('；')
    const speechLines = recentSpeechLines()
    if (watcher.frames.length > 0) {
      const newest = watcher.frames[watcher.frames.length - 1]
      if (newest && typeof newest.ratio === 'number' && newest.ratio > 0 && newest.ratio < 0.02 && uiText.length === 0 && speechLines.length === 0) return
    }
    // A repeated screen text is not news. The 2026-12-07 session was woken 15
    // times by the load screen's 「记录 3」, which is exactly what pushed the model
    // into describing scenery. Keep the wake only when something else moved (a
    // cut, new speech) or when this line ends / wraps up the run.
    const screenKey = uiText.slice(0, 80)
    if (isRepeatedScreenOnly({
      screenKey,
      lastWakeScreen: watcher.lastWakeScreen,
      speechCount: speechLines.length,
      changeKind: String((info && info.kind) || ''),
      priority,
    })) {
      if (puzzleMode()) noteSuppress('wake', 'repeat-screen')
      return
    }

    const bits = []
    if (salient !== null) {
      // 主动唤醒只带一件事：画面主体被破坏。帧是当时那一帧，不是现在的屏幕。
      bits.push('【小VLM主动】画面主体被破坏（' + String(salient.kind || 'gore') + '）：' + String(salient.caption || '').slice(0, 60))
      bits.push('这一帧就是被破坏的那一下，不是现在的屏幕')
    }
    if (endingFresh) bits.push('【结局标记】' + ending.marker + '：这一局已经走到结局')
    if (wrapUp) bits.push('【收尾】结局后已回到标题/菜单')
    if (info && typeof info.ratio === 'number') {
      // Name the kind: "换镜 41%" and "局部变化 5%" deserve different reactions,
      // and the wake prompt only carries this one prefix. A long-baseline event
      // is a slow fade/pan: call it 渐变 instead of claiming a cut.
      const label = info.drift === true
        ? '渐变'
        : (typeof info.kind === 'string' && info.kind !== '' ? kindLabel(info.kind) : '画面变化')
      bits.push(label + ' ' + (info.ratio * 100).toFixed(1) + '%')
      if (info.kind === 'cut' && Number(info.cuts) > 0) bits.push('本段第 ' + Number(info.cuts) + ' 次换镜')
    }
    if (uiText) bits.push('屏幕文字：' + uiText.slice(0, 60))
    if (observedAudioTrusted() && watcher.lastAudioTag) bits.push('音频：' + watcher.lastAudioTag)
    // Named sound events are the difference between "something happened" and
    // "someone knocked". They arrive as their own timeline kind.
    if (observedAudioTrusted() && watcher.queue !== null) {
      const heard = watcher.queue.read({ lastSec: Math.max(5, wakeSpeechSec()), limit: 40 }).events
        .filter((event) => event.kind === 'sound' && event.storyEligible === true)
        .map((event) => String(event.text || '').trim())
        .filter((name) => name !== '')
      if (heard.length > 0) bits.push('响声：' + [...new Set(heard.slice(-3))].join('/'))
    }
    if (speechLines.length > 0) bits.push('语音 ' + speechLines.length + ' 句')
    if (bits.length === 0) return

    if (requireSegmentAnalysis() && watchRecord.pending()) return
    const gate = lookPermission(now)
    if (!gate.release) {
      watcher.notifyMisses = gate.misses
      if (gate.exhausted) {
        if (requireLook() && strictLookState !== 'exhausted') {
          strictLookState = 'exhausted'
          void appendDecision({ t: now, kind: 'look-gate', status: 'exhausted', misses: gate.misses })
        } else if (!requireLook()) watcher.notifyExhausted = true
        return
      }
      if (requireLook()) {
        strictLookState = 'hold'
        void appendDecision({ t: now, kind: 'look-gate', status: 'hold', misses: gate.misses })
      }
      const nudge = '[肥鱼实况] 上一轮没有看图。请先调用 game_look 看当前画面，再用一句话说值得注意的地方；没有异常就回「无异常」。'
      if (await sendNotice(nudge, { token, lookReminder: true })) watcher.notifyAt = now
      return
    }
    strictLookState = gate.state

    watcher.notifyMisses = 0
    // One reaction, not a report. The old two-paragraph instruction ("第一段
    // 事件标题，第二段补细节") produced picture-observation reports instead of a
    // companion sitting next to the player; the few-shot pair anchors the tone.
    // The built-in preset is the single source of truth: the inline copy used to
    // describe a different companion, so the two could drift apart.
    const defaultInstruction = WAKE_PROMPT_PRESETS.buddy.text
    // Give the model the scene as well as the response, including when to stay quiet.
    const exampleMarker = markedRepliesOnly() ? PET_MARKER : ''
    const fewShot = sceneKind === 'emotional' || sceneKind === 'revelation'
      ? '示例——迟到的朋友连声说对不起，大家接着聊天 → 无。朋友说旧地方拆了还想去看看 → ' + exampleMarker + ' 嗯，我也想回去看一眼。'
        + ' 坏：' + exampleMarker + ' 「一起走」这句话，听得人心里发凉。（把遗言当恐怖桥段，不要学）'
      : '示例——朋友笑着说小时候每天都很开心，话还在往下聊 → 无。几个人互相推谁请客 → ' + exampleMarker + ' 哈哈，到底谁请啊。'
        + ' 坏：' + exampleMarker + ' 画面切回拨号那一拍了：工位旁冒出个气泡…（复述画面，不要学）'
    const selectedInstruction = wakePrompt()
    // The style sentence is chosen from what is on screen *and* what was just
    // said. A farewell and a threat share vocabulary ("一起走", "死亡"), so the
    // recent dialogue is what tells an elegy from a warning.
    const sceneText = sceneKind === 'revelation' || sceneKind === 'emotional'
      ? watcher.scene.reason
      : speechLines.slice(-3).map((line) => line.text).join(' ')
    const sceneStyle = classifyScene({
      text: sceneText,
      audio: watcher.lastAudioTag,
      tension: watcher.puzzle.tension,
    }).style
    // The configuration page previews exactly this string, then the scene-style
    // sentence and the few-shot pair are appended at send time — page text is a
    // prefix of the real instruction, so the two cannot drift apart.
    const instructionBase = selectedInstruction !== '' ? wakePromptEffective() : defaultInstruction + '\n' + VISUAL_ENTITY_CHECK
    const instruction = instructionBase + ' ' + sceneStyle
    const prefix = '[肥鱼实况] ' + bits.join('；') + '。'
    // The dialogue itself, newest last. Timestamps let the model tie a line to
    // the picture it is looking at, and 48 chars per line keeps the prompt small.
    // Mark a line that only mentions a character as a report: the 2026-12-07
    // review had a third-person sentence answered as if that person spoke it.
    const castNames = await memoryCastNames()
    const speechBlock = formatSpeechBlock(speechLines, { maxChars: 48, names: castNames })
    // What the model said last never reached the wake path, so the same opening
    // ("X 一出来就…") could repeat all session. Three lines is enough to break it.
    const recentlySaid = watcher.recentBanter.slice(-3).map((line) => String(line).slice(0, 24))
    const saidBlock = recentlySaid.length === 0
      ? ''
      : '（你刚说过：' + recentlySaid.join(' / ') + '。不要重复这些梗或句式。）'
    const markerRule = markedRepliesOnly()
      ? '（如果值得说，把这句话以 ' + PET_MARKER + ' 开头；没什么值得说的就只回「无」。）'
      : '（直接回复正文，不加鱼标记；没什么值得说的就只回「无」。）'
    // Story memory rides in front: who is who, what is unresolved, what just
    // happened. Without it every wake re-derives the cast from one frame.
    const digest = await memoryDigest()
    if (!captureValid(token)) return
    const memo = digest === '' ? '' : '[记忆]\n' + digest + '\n'
    // The digest is useless if nobody writes to it: the wake says when to write,
    // once, independent of the (customisable) instruction.
    const memoryHint = memoryEnabled() && canUseObservedMemory()
      ? '（遇到新人物或剧情推进，用 game_memory 记一条；剧情告一段落时用 kind=summary 写一段前情，旧的逐条事件就不再占位置。只记游戏明说过的。）'
      : ''
    // Repeated strings that could be a name or a place, introduced once each.
    // The model reads the samples and decides meaning; the plugin only points at
    // candidates, because "is this a person" is not a counting problem.
    const freshNouns = nounTracker.peekNew({ limit: 3, strong: true })
    const nounBlock = freshNouns.length === 0
      ? ''
      : '（第一次见到的专有名词候选：' + freshNouns.map((candidate) => candidate.term).join('、')
        + '。先用 game_memory action=candidates 看它出现的原句，确认是人名/地名再记；普通词不要记。）'
    const sceneBlock = sceneFactBlock()
    // 巡场留下的那句「没被破坏」的描述，只在这一轮当补充；不进线索、不进记忆。
    const ambientBlock = ambientSupplementBlock()
    // 动作描述小节：仅 actionCaption=on 时注入最近两条 ok 描述（shadow 只记录不注入）。
    const actionBlock = actionCaption() === 'on' && branchRuntime !== null
      ? formatActionBlock(branchRuntime.recentActionCaptions())
      : ''
    // A frame the OCR could not read is exactly what the local caption is for.
    const captionBlock = uiText === '' && info && typeof info.frame === 'string'
      ? await wakeCaptionBlock({
        framePath: info.frame,
        sampledAt: Number(info.sampledAt) || 0,
        uiText,
        token,
      })
      : ''
    // The last few subtitle lines, so the wake carries the last beats instead of
    // only the newest OCR reading. This is what keeps 「刚才那句」 available when
    // the screen has already moved on to a load screen.
    const screenBlock = recentScreenBlock()
    // A wrap-up wake has one job: close the session instead of describing a menu.
    const wrapUpHint = wrapUp ? '（这一局要收了：说一句告别或总结，别报画面。）' : ''
    // 主动唤醒只有一件事：这一下画面主体被破坏了。短、轻、不玩梗。
    const salientInfo = info && typeof info.salient === 'object' && info.salient !== null ? info.salient : null
    const salientHint = salientInfo !== null
      ? '（小VLM主动唤醒：只说这一下的反应，短句，不开玩笑，不解释画面，不建议下一步。）'
      : ''
    // 模型负责裁剪时，唤醒图就是唯一的证据：框不对可以自己校准，但不必每帧都改。
    const cropHint = modelVideoBox()
      ? '（这一帧如果明显能看出裁剪不对——浏览器栏目、字幕条、播放器跑出框——可以用 game_capture_rect 写一次 0–1 比例；看不出就不用动。）'
      : ''
    // Recall (experiment): related earlier lines ride in front of the wake, so a
    // long session can call back to something the screen has already left.
    const recallEcho = await semanticRecallEcho(uiText, speechLines)
    const text = memo + recallEcho + prefix + speechBlock + screenBlock + ambientBlock + sceneBlock + captionBlock + actionBlock + instruction + '\n' + fewShot + saidBlock + markerRule + wrapUpHint + salientHint + cropHint + memoryHint + nounBlock
    // With a frame attached the model does not need the game_look round trip.
    // The note goes last so it wins over a custom instruction that still says
    // "call game_look first".
    const textWithImage = memo + recallEcho + prefix + speechBlock + screenBlock + ambientBlock + sceneBlock + captionBlock + actionBlock + instruction + '\n' + fewShot + '（本条消息已附图，直接看，不必再调 game_look。）' + saidBlock + markerRule + wrapUpHint + salientHint + cropHint + memoryHint + nounBlock
    // Overlay appendix: appended after the untouched watch contract, trimmed by
    // its own budget. With the overlay off this is '' and the prompt is exactly
    // the historical string.
    const puzzleAppendix = puzzleMode()
      ? '\n\n【解谜扩展·叠加在陪看上，不改变上面的陪看规则】\n'
        + (puzzleDigestCache !== '' ? '[谜题]\n' + puzzleDigestCache + '\n' : '')
        + (worldDigestLine() !== '' ? '[世界]\n' + worldDigestLine() + '\n' : '')
        + (contentDigestLine() !== '' ? '[内容]\n' + contentDigestLine() + '\n' : '')
        + '数字/符号/日期/颜色/方向是线索；死亡、身份、规则、地点关系等强叙事事实也会自动进入文本线索簿。记录用 game_clues（观察必须带 game_evidence 的 evId），查看本局线索簿用 action=book，登记机关用 game_puzzle。'
        + '房间/道具用 game_world，内容类型用 game_classify；改判必须写理由，插件会记 history。'
        + '三层要分开：观察=游戏明确给出，推断=由观察推出，假设=未验证且不进摘要。'
        + '同一时刻既值得吐槽又值得说线索时，先说线索、吐槽让位；一次只发一句。'
        + '句首用 ' + PUZZLE_MARKER + ' 表示解谜句。' + (markedRepliesOnly() ? '陪看句以 ' + PET_MARKER + ' 开头。' : '陪看句直接写正文。')
        + '提示默认停在 L' + puzzleHintDefault() + '，只有玩家要求才升级，不直接给答案。'
      : ''
    const composed = composePrompt({ base: text, appendix: puzzleAppendix, budget: puzzlePromptBudget() })
    const composedWithImage = composePrompt({ base: textWithImage, appendix: puzzleAppendix, budget: puzzlePromptBudget() })
    const beatId = nextBeatId()
    const wakeBookkeeping = () => {
      if (!captureValid(token)) return
      watcher.notifyAt = now
      if (!requireLook()) watcher.dataNoticeAt = now
      watcher.lastWakeAt = now
      watcher.notifyCount += 1
      watcher.lastWakeScreen = screenKey
      watcher.lastWakeScreenAt = now
      if (endingFresh) { watcher.lastEndingWakeAt = now; watcher.lastEndingMarker = String(ending.marker) }
      if (endingFresh) noteConsolidateEnding()
      if (wrapUp) {
        watcher.wrapUpPending = false
        watcher.wrapUpSent = true
      }
      // Only now are the candidates "mentioned": a wake that never arrived must
      // not swallow the one hint that would have introduced a character.
      nounTracker.markAnnounced(freshNouns.map((candidate) => candidate.term))
      void appendDecision({
        t: now,
        kind: 'wake',
        beatId,
        // The model that will answer this beat: the debrief groups latency by it.
        model: notifyModelLabel(),
        reason: bits.join('；'),
        screen: uiText.slice(0, 200),
        speech: speechLines.map((line) => line.clock + ' ' + line.text).join(' | ').slice(0, 400),
        image: wakeWithImage(),
        ...(info.frame ? { frame: info.frame } : {}),
        ...(info.sampledAt ? { observedAt: info.sampledAt } : {}),
        digest: digest.length,
        promptChars: composed.text.length,
        ...(ending === null ? {} : { ending: ending.marker }),
        ...(wrapUp ? { wrapUp: true } : {}),
        ...(puzzleMode() ? { wakePolicy: puzzleWakePolicy(), appendixChars: composed.appendixChars } : {}),
      })
    }
    if (shadowMode()) {
      // Shadow run: compose exactly what would have been sent, record it, and
      // advance the same cadence counters so the next decision sees realistic
      // gaps. Nothing leaves the plugin.
      watcher.notifyAt = now
      if (!requireLook()) watcher.dataNoticeAt = now
      watcher.lastWakeAt = now
      watcher.notifyCount += 1
      watcher.lastWakeScreen = screenKey
      watcher.lastWakeScreenAt = now
      if (endingFresh) { watcher.lastEndingWakeAt = now; watcher.lastEndingMarker = String(ending.marker) }
      if (endingFresh) noteConsolidateEnding()
      if (wrapUp) {
        watcher.wrapUpPending = false
        watcher.wrapUpSent = true
      }
      nounTracker.markAnnounced(freshNouns.map((candidate) => candidate.term))
      void appendDecision({
        t: now,
        kind: 'wake-shadow',
        beatId,
        model: notifyModelLabel(),
        reason: bits.join('；'),
        screen: uiText.slice(0, 200),
        image: wakeWithImage(),
        digest: digest.length,
        promptChars: composed.text.length,
        ...(ending === null ? {} : { ending: ending.marker }),
        ...(wrapUp ? { wrapUp: true } : {}),
        preview: composed.text.slice(0, 160),
      })
      return
    }
    if (puzzleMode()) {
      // Coexist: the wake is still a candidate, but the puzzle notice can win the
      // same batch. The loser is logged by flushNotices().
      requestNotice({
        kind: 'wake',
        text: composed.text,
        options: { withImage: true, withSilentReview: true, textWithImage: composedWithImage.text, token, beatId, sourceAt: info.sampledAt, framePath: info.frame },
        onSent: wakeBookkeeping,
      })
      return
    }
    if (await sendNotice(text, { withImage: true, withSilentReview: true, textWithImage, token, beatId, sourceAt: info.sampledAt, framePath: info.frame })) {
      wakeBookkeeping()
      // A picture with no text is exactly what OCR cannot describe. The caption
      // is fire-and-forget: it must never delay the bubble or the next wake.
      detach(maybeCaption('no-text-change', info.frame, uiText === '' ? [] : [uiText]), 'vision-caption')
    }
  }

  // The binding exists before the first notice; notifyAgent alone may still point at a previous session.
  const isWatchSession = session => (session?.header?.id || session?.id) === watchDialogue.targetId()
  ctx.on('session/event', async (session, event) => {
    if (petBackendKind() === 'off' || !watcher.running) return
    if (event?.type !== 'assistant/message' || !isWatchSession(session)) return
    const message = sessionMessageOf(event)
    if (!message || message.role !== 'assistant') return
    if (!message.text) return
    const receipt = activeDelivery
    const onlyMarked = markedRepliesOnly()
    if (!receipt) {
      // A stale automatic turn must never be reclassified as a player question.
      if (companionTurnToken !== null && !captureValid(companionTurnToken)) return
      if (onlyMarked && companionTurnToken !== null && splitMarker(message.text).marker !== 'puzzle') return
      if (petChatReplyEnabled()) detach(mirrorChatReplyToPet(message, message.text), 'pet-chat-mirror')
      return
    }
    // Automatic notices use the final visible text block, not intermediate tool commentary.
    const block = Array.isArray(message.content)
      ? message.content.findLast(item => item?.type === 'text' && typeof item.text === 'string' && item.text.trim())
      : { text: message.text }
    if (!captureValid(receipt.token) || Date.now() - receipt.sourceAt > 90_000) {
      activeDelivery = null
      return
    }
    activeDelivery = null
    let value = block.text.trim()
    if (receipt.expiresAt && Date.now() >= receipt.expiresAt) {
      void appendDecision({ t: Date.now(), kind: 'notice-outcome', beatId: receipt.beatId, noticeMessageId: receipt.messageId, assistantMessageId: message.id, status: 'expired', model: receipt.model || '', delayMs: Date.now() - receipt.sourceAt })
      return
    }
    const tagged = parsePetReply(value, {
      onlyMarked, animations: petAnimations(), puzzle: puzzleMode(), fact: receipt.kind === 'fact',
    })
    value = tagged.body
    const replyMarker = tagged.marker
    // Check silence after stripping control tokens, including a stray marker before 「无」.
    const normalized = normalizeWakeReply(value)
    if (normalized.kind === 'none') {
      void appendDecision({ t: Date.now(), kind: 'notice-outcome', beatId: receipt.beatId, noticeMessageId: receipt.messageId, assistantMessageId: message.id, status: 'model-silent', model: receipt.model || '', delayMs: Date.now() - receipt.sourceAt })
      // A wordless beat may still nod, but never over a confirmed scare.
      if (!isScareMutedNow()) maybeIdleAnim()
      return
    }
    if (!tagged.allowed) {
      const reason = replyMarker === 'puzzle' ? 'unexpected-puzzle-marker' : 'missing-fish-marker'
      void appendDecision({ t: Date.now(), kind: 'notice-outcome', beatId: receipt.beatId, noticeMessageId: receipt.messageId, assistantMessageId: message.id, status: 'chat-only', reason, model: receipt.model || '', delayMs: Date.now() - receipt.sourceAt })
      return
    }
    let animation = tagged.anim
    if (animation === TAG_ANIMATIONS.吓 && !scareTagAllowed()) {
      void appendDecision({ t: Date.now(), kind: 'pet-tag', beatId: receipt.beatId, status: 'dropped', tag: tagged.tag, reason: 'no-confirmed-scare' })
      animation = null
    }
    if (value === '') return
    // One output contract for every automatic line: reject prompt/role leakage,
    // then cut to a grapheme budget the player can read in one glance. The budget
    // is the backend's own bubble width, so the split below never hands her a line
    // she has to split again.
    const petLimit = replyMarker === 'puzzle'
      ? petBubbleBudget('puzzle')
      : receipt.kind === 'fact' ? Math.min(PET_FACT_CAP, petBubbleBudget('fish')) : petBubbleBudget('fish')
    // 托管：不拆条、不按预算裁，整段原样交给鱼你一起；她的 bubbleMaxChars 与
    // 她自己的队列决定怎么排。事实句仍然是 HUD 读数，照旧走预算。
    const delegate = petDelegatesNative() && receipt.kind !== 'fact'
    // 人味（可选，默认关）：只给 🐟 正文挂一两个语气字。谜题句、事实句、
    // 惊吓/情绪场景和带数字/引号的句子一律不动；超预算就整句原样保留。
    if (toneEnabled() && replyMarker === 'fish' && receipt.kind !== 'fact'
      && !isScareMutedNow() && currentScene() === 'dialogue'
      && classifyScene({ text: value, tension: watcher.puzzle.tension }).kind === 'dialogue') {
      const toned = toneLine(value, { strength: toneStrength(), seed: seedFromBeat(receipt.beatId || receipt.messageId || ''), limit: delegate ? 0 : petLimit, guardSpans: toneGuardSpans(), guardSerious: toneGuardSerious() })
      if (toned !== value) {
        void appendDecision({ t: Date.now(), kind: 'tone', beatId: receipt.beatId || '', chars: value.length, added: toned.length - value.length, strength: toneStrength() })
        value = toned
      }
    }
    // A long reply used to be cut at the budget; the player saw half a sentence.
    // Now it becomes up to N complete bubbles instead.
    const splitMax = delegate ? 0 : petSplitSegments()
    const split = splitMax > 1 ? splitPetText(value, { limit: petLimit, maxSegments: splitMax }) : null
    const pieces = split !== null && split.ok && split.segments.length > 1 ? split.segments : null
    const shaped = delegate
      ? { ...preparePetText(value), limit: 0, shortened: false }
      : split !== null && split.ok
        ? { ok: true, text: split.segments[0] || '', reason: '', limit: petLimit, shortened: split.shortened, chars: split.chars }
        : shapeForPet(value, petLimit)
    if (!shaped.ok) {
      void appendDecision({ t: Date.now(), kind: 'reply', beatId: receipt.beatId, status: 'filtered', reason: shaped.reason, chars: 0, marker: replyMarker, model: receipt.model || '' })
      return
    }
    value = shaped.text
    // Last line of defence (F-04): a reply may quote an answer the player never
    // asked for. Chat text cannot be rewritten from a plugin, so a leaking chat
    // reply is logged; the bubble copy is always replaced by a neutral line.
    if (puzzleMode() && puzzleSpoilerGuard() && vault.size() > 0) {
      const chatLeak = vault.leaks(block.text)
      if (chatLeak.leak) {
        void appendDecision({ t: Date.now(), kind: 'spoiler-block', outlet: 'chat', puzzleId: chatLeak.puzzleId, chars: block.text.length })
      }
      const bubbleLeak = vault.leaks(value)
      if (bubbleLeak.leak) {
        void appendDecision({ t: Date.now(), kind: 'spoiler-block', outlet: 'bubble', puzzleId: bubbleLeak.puzzleId, chars: value.length })
        value = shapeForPet(SPOILER_FALLBACK, PET_LINE_CAP).text
      }
    }
    // A scare also closes the bubble: a cheerful line over a jump scare reads as
    // if nobody was watching. Logged, because the model did answer.
    if (puzzleMode() && isScareMutedNow()) {
      noteSuppress('pet-bubble', 'scare')
      return
    }
    // NB: the "same line twice" check lives in petSay(), which also owns
    // petLastText. Assigning it here would make the very first send look like a
    // repeat, so every reply was dropped while its animation still played.
    if (value === '') return
    // Semantic de-duplication (experiment, off by default). The exact-string
    // check inside petSay cannot see a reworded template; the cosine to what was
    // said in the last few minutes can. Puzzle lines are exempt because a clue
    // may legitimately repeat, and chat is never dropped — only the bubble.
    if (value !== '' && replyMarker !== 'puzzle' && semanticEnabled() && semanticDedup()) {
      const plan = await semanticDedupPlan(value)
      if (plan !== null && plan.duplicate === true) {
        void appendDecision({
          t: Date.now(),
          kind: 'semantic',
          action: 'dedup',
          score: Number(Number(plan.bestScore || 0).toFixed(4)),
          threshold: semanticDedupThreshold(),
          shadow: semanticShadow(),
          chars: value.length,
          beatId: receipt.beatId,
        })
        if (!semanticShadow()) {
          noteSuppress('pet-bubble', 'semantic-repeat')
          return
        }
      }
    }
    // Remember it: the next beat must not reuse this joke, and OCR will read
    // this exact string back out of the bubble a second from now.
    watcher.recentBanter.push(value)
    while (watcher.recentBanter.length > 5) watcher.recentBanter.shift()
    // The standalone pet takes an explicit emotion; without it every tag collapses
    // to neutral and the six tags look identical there.
    const mood = tagToEmotion(tagged.tag)
    const emotion = animation === null ? null : (mood?.standalone || null)
    // The expression half of B1: a V4 pack draws this name, the current app
    // ignores it, and a pack without that drawing falls back to neutral.
    const expression = animation === null ? null : (mood?.expression || null)
    const sayOptions = {
      animation,
      emotion,
      expression,
      limit: petLimit,
      marker: replyMarker === 'puzzle' ? 'puzzle' : receipt.kind === 'fact' ? 'fact' : 'fish',
    }
    if (pieces !== null) detach(petSaySequence(pieces, receipt, sayOptions), 'pet-say')
    else detach(petSay(value, receipt, sayOptions), 'pet-say')
    void appendDecision({
      t: Date.now(),
      kind: 'reply',
      // The answer and the beat that asked for it share an id, so a debrief can
      // pair input with output without guessing by timestamp. The text itself is
      // logged because otherwise every debrief has to copy the replies by hand.
      beatId: receipt.beatId,
      noticeMessageId: receipt.messageId,
      assistantMessageId: message.id,
      // Model and latency in the same record: a debrief can then answer "which
      // model replied how fast" from one file instead of a timestamp join.
      model: receipt.model || '',
      delayMs: Date.now() - receipt.sourceAt,
      text: value.slice(0, 80),
      chars: value.length,
      marker: replyMarker,
      tag: tagged.tag,
      anim: animation,
      status: 'accepted',
      shortened: shaped.shortened,
      waiting: petQueueFor().state().pending !== null,
    })
  })

  /**
   * The player's own turn.
   *
   * The overlay needs to know when the player asked something (banter defers,
   * the notice ladder ranks a player ask highest). Plugin-authored wakes are also
   * `user/message` events, so they are excluded by their source kind; if this
   * host never surfaces player messages, the fallback is documented in
   * docs/DETAIL.md and the overlay simply keeps its default policy.
   */
  ctx.on('session/event', (session, event) => {
    if (!watcher.running || !event || event.type !== 'user/message') return
    if (!isWatchSession(session)) return
    const normalized = userMessageOf(event)
    if (!normalized) return
    const id = normalized.id
    const sourceKind = messageSourceKind(normalized)
    if (sourceKind === 'game-companion') {
      const staged = pendingDeliveries.take(id)
      activeDelivery = staged && captureValid(staged.token) ? staged : null
      companionTurnToken = staged?.token ?? -1
      return
    }
    // Only the player's own message is a player ask. Runtime-context snapshots,
    // time context and skill catalogs are also `role: user` on this Host; treating
    // them as questions would make banter defer on every turn.
    if (sourceKind !== 'user') return
    dropPendingAutoWork('player-message')
    companionTurnToken = null
    activeDelivery = null
    // A player who asks owns the moment in both modes (A3): the pet must not
    // finish a stale line over the question. The puzzle overlay adds its own
    // bookkeeping on top; the playback interrupt is useful without it too.
    notePlayerAsk(normalized.text.slice(0, 200), Date.now(), normalized.id)
  })


  /**
   * The backend configuration handed to the sidecar. Keeping this in one place
   * is what makes the ASR engine swappable from the configuration page: the
   * sidecar's `create_backend` picks the implementation by `engine`.
   */
  function asrConfig() {
    const engine = asrEngine()
    // The Host-side engine needs none of the Python ASR settings: the sidecar
    // still cuts utterances and tags them, it just stops before transcription.
    if (hostAsrEngine(engine)) {
      return {
        engine,
        ...(engine === ASR_ENGINE_DSH ? { language: dshSpeechLanguage() } : {}),
        // The sidecar never transcribes cloud engines; the model is passed only
        // so its status page can say which cloud model the Host is calling.
        ...(engine === ASR_ENGINE_QWEN_CLOUD ? { model: asrQwenCloudModel() } : {}),
        tags: readOption(config, 'asrTags', true) !== false,
        filterArtifacts: false,
        vadEngine: String(readOption(config, 'asrVad', 'auto')).trim().toLowerCase(),
        tagModel: String(readOption(config, 'asrTagModel', '')).trim(),
        vadThreshold: numberOption(readOption(config, 'asrVadThreshold', -42), -80, 0, -42),
        vadPrerollMs: Math.round(numberOption(readOption(config, 'asrPrerollMs', 0), 0, 1000, 0)),
      }
    }
    if (engine === '') return null
    const root = dirname(fileURLToPath(import.meta.url))
    const qwen = engine === ASR_ENGINE_QWEN
    const configuredModel = String(readOption(config, 'asrModel', '')).trim()
    const language = String(readOption(config, 'asrLanguage', 'zh')).trim()
    return {
      engine,
      ...(qwen ? {
        model: resolve(root, String(readOption(config, 'asrQwenModelPath', '')).trim() || 'asr/models/Qwen3-ASR-0.6B'),
        device: readOption(config, 'asrQwenDevice', 'cpu'),
      } : {
        model: configuredModel || (engine === ASR_ENGINE_WHISPER
          ? join(root, 'asr', 'models', 'faster-whisper-large-v3-turbo') : ''),
        device: String(readOption(config, 'asrDevice', 'cuda')),
        computeType: String(readOption(config, 'asrComputeType', 'int8_float16')),
        apiUrl: String(readOption(config, 'asrApiUrl', '')),
        apiKeyEnv: String(readOption(config, 'asrApiKeyEnv', '')),
      }),
      language: language.toLowerCase() === 'auto' ? '' : language,
      // Names are where Whisper fails hardest; feeding the cast back as a prompt
      // is the cheapest fix (松崎→宋奇/宋起/冲击 in the first round).
      hotwords: asrHotwords(),
      vadThreshold: numberOption(readOption(config, 'asrVadThreshold', -42), -80, 0, -42),
      // Hearing tags: emotion + acoustic event per utterance, and a gate on
      // Whisper's invented lines. All three degrade to "off" on their own when
      // the model or the wheel is missing — they never block transcription.
      tags: readOption(config, 'asrTags', true) !== false,
      filterArtifacts: readOption(config, 'asrArtifactFilter', true) !== false,
      vadEngine: String(readOption(config, 'asrVad', 'auto')).trim().toLowerCase(),
      tagModel: String(readOption(config, 'asrTagModel', '')).trim(),
    }
  }

  /**
   * One recognized line, from either engine.
   *
   * The sidecar path and the Host-side DSH path differ only in where the text
   * came from; everything downstream (evidence, timeline, tension, memory and
   * the speech log) must stay identical, so both call this.
   */
  /**
   * 有任何一个「剧情依据」通道正在采集。
   *
   * 2026-12-10：剧情依据不再是「游戏通道必须是隔离的虚拟输入」这一条写死的规则，
   * 而是每个通道自己的 story 开关（默认只有游戏通道开）。游戏通道经常拿不到——
   * 网页版游戏、没装虚拟线缆、窗口回环绑不上——这时玩家可以把桌面回环声明成
   * 剧情依据，由他承担「这一路确实装着这款游戏」的判断，插件负责在事件里标好来源。
   *
   * 游戏通道自己仍然要求 isolated：那是机器能证明的唯一一件事，开关替代不了它。
   */
  function observedAudioTrusted() { return storyAudioReady(activeAudioRoutes) }
  /** 游戏通道不仅在线，还确实是隔离的那一路。惊吓判定仍然只认它。 */
  const gameAudioIsolated = () => activeAudioRoute('game')?.isolated === true
  /** 玩家声明为剧情依据的通道（中文标签），用于状态行与排错。 */
  const storyChannelLabels = () => audioChannels().channels.filter((route) => route.story === true).map((route) => channelLabel(route.channel))
  /** Debounce for the microphone-driven interrupt (A3, B path). */
  let lastVoiceInterruptAt = 0
  function handleSpeechEvent(event) {
    const text = String((event && event.text) || '').trim()
    if (text === '' || watcher.queue === null || !captureValid()) return
    const route = audioEventRoute(event)
    if (!route) return false
    const at = Number(event.captureStartMs ?? event.t) || 0
    const endAt = Math.max(at, Number(event.captureEndMs) || at + (Number(event.durSec) || 0) * 1000)
    if (at <= 0 || at < captureScope.snapshot().activeSince) return false
    const selfEcho = dropSelfEcho(text, at, 'asr')
    // The sidecar already knows the delivery: how long the line took, whether it
    // was shouted, and what emotion the acoustic model heard. Dropping those
    // fields here is why the wake used to be blind to a line that was screamed
    // rather than spoken.
    const heard = { channel: route.channel, captureMethod: route.captureMethod,
      ...(route.bindingId ? { hwnd: route.hwnd, pid: route.pid, bindingId: route.bindingId } : {}),
      captureStartMs: at, captureEndMs: endAt, ...(selfEcho ? { selfEcho: true } : {}) }
    const confidence = typeof event.confidence === 'number' && Number.isFinite(event.confidence)
      ? Math.max(0, Math.min(1, event.confidence)) : null
    if (confidence !== null) heard.confidence = confidence
    if (confidence !== null && confidence < asrMinConfidence()) heard.lowConfidence = true
    const { storyEligible, playerIntentEligible } = speechPolicy(route, { trusted: observedAudioTrusted(), confidence, floor: asrMinConfidence(), selfEcho })
    heard.storyEligible = storyEligible
    if (Number.isFinite(Number(event.durSec))) heard.durSec = Number(event.durSec)
    if (typeof event.emotion === 'string' && event.emotion !== '' && event.emotion !== 'unknown') heard.emotion = event.emotion
    if (typeof event.style === 'string' && event.style !== '' && event.style !== 'unknown') heard.style = event.style
    if (typeof event.emotionEvent === 'string' && event.emotionEvent !== '' && event.emotionEvent !== 'unknown') heard.voiceEvent = event.emotionEvent
    // Preserve the optional player interruption, but never treat speech as a command.
    if (playerIntentEligible && readOption(config, 'petInterruptOnVoice', false) === true
      && Date.now() - lastVoiceInterruptAt > 2500) {
      lastVoiceInterruptAt = Date.now()
      watcher.segmentSeq += 1
      void interruptPetPlayback('player-voice')
    }
    if (route.channel === 'game' && watcher.lastAudioTag !== '') heard.soundTags = watcher.lastAudioTag
    if (puzzleMode() && storyEligible && isScareVoice(heard)) {
      noteScareSignal(at, 'speech', { speechIsScare: true })
    }
    const speechEvidence = storyEligible ? noteEvidence({
      t: at,
      source: 'asr',
      frame: '',
      region: 'audio',
      text,
      score: 0,
      kind: 'line',
    }) : ''
    if (speechEvidence !== '') {
      heard.evId = speechEvidence
      cast.observe({ text, at, evId: speechEvidence })
      if (!heard.lowConfidence) maybeRecordNarrativeClue(text, speechEvidence, at, 'asr')
    }
    watcher.queue.add('speech', { text, at, ...heard })
    // ASR is the channel that kept working through the 89-second picture gap:
    // the confession was read aloud while no frame changed at all.
    if (storyEligible) {
      noteTextForWake(text, at, 'asr', {
        confidence: heard.confidence,
        emotion: heard.emotion,
        evId: speechEvidence,
      })
    }
    // Puzzle mode keeps a coarse tension estimate so a tense scene slows the
    // clue notices down instead of muting them.
    if (puzzleMode() && storyEligible) {
      watcher.puzzle.tension = tensionFromAudio({
        style: heard.style || '',
        emotion: heard.emotion || '',
        soundTags: heard.soundTags || '',
      })
    }
    if (storyEligible) {
      // The source matters: a transcript alone must not be able to declare a
      // credits or menu scene.
      noteSceneText(text, at, { source: 'asr' })
      noteDialogueLine(text)
      noteCandidateText(text, 'asr')
      if (!isCreditsText(text) && !isMenuText(text)) void maybeAutoCharacters(text)
    }
    void appendSpeech({ t: at, text, id: Number(event && event.id) || 0, ...heard })
    return true
  }

  /**
   * One utterance through the Host's SenseVoice service.
   *
   * The WAV comes from the sidecar as 16 kHz mono PCM16 — exactly what the
   * service validates. `resolve()` pins the registered provider for this call;
   * a missing voice-input bundle, a disabled provider or a full queue all
   * surface as an ordinary error so the caller can report one clear line.
   */
  async function transcribeWithDshSpeech(wavBase64) {
    const service = speechToTextService()
    if (service === null) {
      throw new Error('DSH 内置语音服务不可用：请在插件页启用官方「语音输入」bundle（实验功能），并等 SenseVoice 模型下载完成')
    }
    const spec = service.resolve({ audio: Buffer.from(wavBase64, 'base64'), language: dshSpeechLanguage() })
    const transcript = await service.transcribe(spec, AbortSignal.timeout(20000))
    const inference = Number(transcript && transcript.inferenceSeconds)
    return {
      text: String((transcript && transcript.text) || '').trim(),
      ms: Number.isFinite(inference) ? Math.round(inference * 1000) : 0,
    }
  }

  /**
   * Poll the deferred WAV segments the sidecar queued for the Host engine.
   *
   * Sent one at a time on purpose: the SenseVoice provider serializes inference
   * anyway, and keeping the order means a line's timestamp (captured before the
   * transcription) still lines up with the picture it belongs to.
   */
  async function pollDshSpeechSegments(current) {
    if (speechToTextService() === null) {
      watcher.audioError = 'DSH 内置语音服务不可用：缺少「语音输入」bundle，或它没有启用。'
      return
    }
    await pollHostSpeechSegments(transcribeWithDshSpeech, { current })
  }

  async function pollCloudSpeechSegments(audioCurrent) {
    const token = captureToken()
    if (cloudAsrPoll || !cloudAsrStarted || !captureValid(token) || Date.now() < Math.max(cloudAsrRetryAt, cloudAsrNextRequestAt)) return
    const controller = new AbortController()
    cloudAsrPoll = controller
    const current = () => audioCurrent() && !controller.signal.aborted && cloudAsrStarted && watcher.audioRunning
      && cloudAsrSelectedForWatch() && captureValid(token)
    const fresh = (segment) => current() && audioEventRoute(segment)?.allowCloud === true
      && audioChannels().channels.some((route) => route.channel === segment.channel && route.enabled && route.allowCloud)
      && cloudAsrSegmentFresh(segment, { activeSince: captureScope.snapshot().activeSince })
    // The engine is the one this watch started with, not a half-saved transition.
    const engine = watcher.settings?.asrEngine
    const qwen = engine === ASR_ENGINE_QWEN_CLOUD
    const uploadSignal = () => AbortSignal.any([controller.signal, AbortSignal.timeout(qwen ? 12_000 : 6_000)])
    try {
      await pollHostSpeechSegments((wav) => {
        cloudAsrNextRequestAt = Date.now() + CLOUD_ASR_MIN_GAP_MS
        if (!qwen) return transcribeWithDeepSeek(ctx, wav, { signal: uploadSignal() })
        // Hotwords travel as the Qwen instant-vocabulary field, so the names
        // already confirmed on screen steer this utterance directly.
        return transcribeWithQwen(ctx, wav, {
          baseUrl: asrQwenCloudBaseUrl(),
          model: asrQwenCloudModel(),
          apiKey: asrQwenCloudApiKey(),
          vocabulary: buildQwenVocabulary(qwenHotwords()),
          signal: uploadSignal(),
        })
      }, { current, fresh, signal: controller.signal, cloud: true })
    } catch (error) {
      if (!current()) return
      cloudAsrRetryAt = Date.now() + ([401, 402, 403, 429].includes(error?.status) ? 30_000 : 3_000)
      watcher.audioError = error instanceof Error ? error.message : String(error)
    } finally {
      if (cloudAsrPoll === controller) cloudAsrPoll = null
    }
  }

  async function pollHostSpeechSegments(transcribe, { current = () => true, fresh = current, signal, cloud = false } = {}) {
    const timeout = AbortSignal.timeout(3000)
    const since = watcher.asrNextId
    const response = await fetch(`${audioUrl()}/asr/segments?since=${since}`, {
      signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    })
    if (!response.ok || !current()) return
    const payload = await response.json()
    if (!current()) return
    if (payload && payload.status) watcher.asrInfo = payload.status
    const received = Array.isArray(payload.segments) ? payload.segments : []
    // Cloud ASR is single-flight; leave subsequent ids pending for the next poll.
    // Stale or unauthorized segments advance the cursor without uploading.
    const segments = received
    for (const segment of segments) {
      if (!current()) return
      const id = Number(segment && segment.id) || 0
      if (cloud && id <= watcher.asrNextId) continue
      watcher.asrNextId = Math.max(watcher.asrNextId, id)
      const wav = String((segment && segment.wav) || '')
      if (wav === '' || !audioEventRoute(segment) || !fresh(segment)) continue
      let result
      try {
        result = await transcribe(wav)
      } catch (error) {
        if (cloud) throw error
        watcher.audioError = error instanceof Error ? error.message : String(error)
        continue
      }
      if (!current()) return
      if (cloud) watcher.audioError = ''
      if (result.text === '' || !fresh(segment)) {
        if (cloud) return
        continue
      }
      const entry = {
        id,
        t: Number(segment.t) || 0,
        captureStartMs: segment.captureStartMs,
        captureEndMs: segment.captureEndMs,
        confidence: result.confidence,
        durSec: Number(segment.durSec) || 0,
        channel: segment.channel,
        hwnd: segment.hwnd, pid: segment.pid, bindingId: segment.bindingId,
        db: segment.db,
        style: segment.style,
        emotion: segment.emotion,
        emotionEvent: segment.emotionEvent,
        tagLanguage: segment.tagLanguage,
        text: result.text,
        ms: result.ms,
      }
      if (handleSpeechEvent(entry)) {
        watcher.dshSpeechRecent.push(entry)
        if (watcher.dshSpeechRecent.length > 8) watcher.dshSpeechRecent.shift()
      }
      if (cloud) return
    }
  }

  function qwenPythonPath(root = dirname(fileURLToPath(import.meta.url))) {
    return resolve(root, String(readOption(config, 'asrQwenPython', '')).trim() || 'asr/qwen-venv/Scripts/python.exe')
  }

  async function qwenInstallIssue(model) {
    const python = qwenPythonPath()
    if (!(await stat(python).then((file) => file.isFile(), () => false))) {
      return `Qwen3-ASR Python 环境未找到：${python}；请安装独立运行时，或填写 Qwen Python 路径。`
    }
    if (!(await stat(join(model, 'config.json')).then((file) => file.isFile(), () => false))) {
      return `Qwen3-ASR 模型未找到：${model}；请下载本地权重，或填写 Qwen 模型目录。`
    }
    return ''
  }

  async function windowAudioHelperPath(root = dirname(fileURLToPath(import.meta.url))) {
    if (process.platform !== 'win32') return ''
    const configured = String(process.env.DSH_GAME_COMPANION_WINDOW_AUDIO_HELPER || '').trim()
    const candidates = configured ? (isAbsolute(configured) ? [configured] : []) : [
      join(root, 'audio', 'window-audio-helper', 'WindowAudioProbe.dll'),
      join(root, 'tools', 'window-audio-probe', 'bin', 'Release', 'net8.0', 'WindowAudioProbe.dll'),
    ]
    for (const path of candidates) {
      if (/\.dll$/i.test(path) && await stat(path).then((file) => file.isFile(), () => false)) return path
    }
    return ''
  }

  /**
   * The desktop Host may run with a PATH that predates a .NET install, so the
   * sidecar cannot rely on the bare `dotnet` command. Resolve the launcher once
   * and pass it as an absolute path; the helper is a framework-dependent DLL.
   */
  async function windowAudioDotnetPath() {
    if (process.platform !== 'win32') return ''
    const candidates = []
    const configured = String(process.env.DSH_GAME_COMPANION_DOTNET || '').trim()
    if (configured !== '') candidates.push(configured)
    for (const dir of String(process.env.PATH || '').split(';')) {
      if (dir.trim() !== '') candidates.push(join(dir.trim(), 'dotnet.exe'))
    }
    candidates.push(
      join(process.env.ProgramFiles || 'C:\\Program Files', 'dotnet', 'dotnet.exe'),
      join(process.env.LOCALAPPDATA || '', 'Microsoft', 'dotnet', 'dotnet.exe'),
    )
    for (const path of candidates) {
      if (isAbsolute(path) && /\.exe$/i.test(path)
        && await stat(path).then((file) => file.isFile(), () => false)) return path
    }
    return ''
  }

  /** Start the audio sidecar once and resolve when /health answers. */
  async function ensureAudioService() {
    if (audioService.ready !== null) return audioService.ready
    const engine = asrEngine()
    audioService.engine = engine
    const ready = (async () => {
      const serviceScript = join(dirname(fileURLToPath(import.meta.url)), 'audio', 'service.py')
      const root = dirname(fileURLToPath(import.meta.url))
      const { spawn } = await import('node:child_process')
      const { existsSync } = await import('node:fs')
      // The ASR stack (faster-whisper + CUDA DLLs) lives in its own venv; the
      // feature-only channel can run in the OCR venv. Prefer the ASR venv when
      // an ASR engine is configured so one process serves both.
      const asrPython = join(root, 'asr', 'venv', 'Scripts', 'python.exe')
      const basePython = join(root, 'ocr', 'venv', 'Scripts', 'python.exe')
      // dsh-speech needs no CTranslate2, but it still wants VAD + the emotion
      // tagger; the ASR venv is the one that has sherpa_onnx, so prefer it when
      // present and fall back to the OCR venv for a truly zero-ASR install.
      const qwen = engine === ASR_ENGINE_QWEN
      const qwenPython = qwen ? qwenPythonPath(root) : ''
      // Keep capture/VAD available even when Qwen hasn't been installed yet.
      const python = qwenPython && existsSync(qwenPython) ? qwenPython
        : engine !== '' && existsSync(asrPython) ? asrPython : basePython
      if (!existsSync(python)) throw new Error(`audio sidecar venv is missing: ${python}`)
      const env = { ...process.env }
      if (engine === ASR_ENGINE_DEEPSEEK) delete env.DEEPSEEK_API_KEY
      // Cloud transcription runs in the Host; the sidecar never needs the key.
      if (engine === ASR_ENGINE_QWEN_CLOUD) delete env.DASHSCOPE_API_KEY
      if (qwen && python === qwenPython) {
        env.HF_HUB_OFFLINE = '1'
        env.TRANSFORMERS_OFFLINE = '1'
      }
      if (python === asrPython) {
        // ctranslate2 loads cuBLAS/cuDNN from PATH on Windows.
        const nvidia = join(root, 'asr', 'venv', 'Lib', 'site-packages', 'nvidia')
        env.PATH = [join(nvidia, 'cudnn', 'bin'), join(nvidia, 'cublas', 'bin'), join(nvidia, 'cuda_nvrtc', 'bin'), env.PATH]
          .filter(Boolean)
          .join(';')
      }
      const helper = await windowAudioHelperPath(root)
      const dotnet = helper === '' ? '' : await windowAudioDotnetPath()
      if (audioService.ready !== ready) throw new Error('Audio sidecar startup cancelled')
      audioService.windowHelper = helper
      audioService.windowDotnet = dotnet
      if (helper && dotnet) env.FGC_WINDOW_AUDIO_TOKEN = windowAudioToken
      const child = spawn(python, [serviceScript, '--port', String(audioServicePort()),
        ...(helper ? ['--parent-pid', String(process.pid), '--window-audio-helper', helper] : []),
        ...(dotnet ? ['--window-audio-dotnet', dotnet] : [])], { windowsHide: true, stdio: 'ignore', env })
      audioService.child = child
      child.on('error', (error) => {
        if (audioService.child !== child) return
        audioService.child = null
        audioService.ready = null
        audioService.lastError = error.message
      })
      child.on('exit', (code) => {
        if (audioService.child !== child) return
        audioService.child = null
        audioService.ready = null
        if (code !== 0 && code !== null) audioService.lastError = `audio sidecar exited with code ${code}`
      })
      const deadline = Date.now() + 20000
      let lastError = 'audio sidecar did not become ready'
      while (Date.now() < deadline) {
        if (audioService.child !== child) throw new Error(audioService.lastError || lastError)
        try {
          const response = await fetch(`${audioUrl()}/health`, { signal: AbortSignal.timeout(1500) })
          if (response.ok && (await response.json()).audioProtocol === 2 && audioService.child === child) return true
          if (response.ok) lastError = '音频端口上的侧车不支持三路协议，请检查端口占用。'
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error)
        }
        await new Promise((resolve) => setTimeout(resolve, 400))
      }
      throw new Error(lastError)
    })()
    audioService.ready = ready
    try {
      return await ready
    } catch (error) {
      if (audioService.ready === ready) {
        audioService.lastError = error instanceof Error ? error.message : String(error)
        stopAudioService()
      }
      throw error
    }
  }

  /** Stop the audio sidecar and its polling loop. */
  function stopAudioService() {
    resetCloudAsr()
    if (audioService.polling !== null) {
      clearInterval(audioService.polling)
      audioService.polling = null
    }
    const child = audioService.child
    audioService.child = null
    audioService.ready = null
    audioService.engine = ''
    audioService.windowHelper = ''
    audioService.windowDotnet = ''
    if (child !== null) {
      try { child.kill() } catch { /* already gone */ }
    }
  }

  let audioGeneration = 0
  let audioTransition = Promise.resolve()
  let audioPoll = null
  let audioActiveEngine = ''
  let windowAudioEnabled = false
  let windowAudioAttempt = null
  let windowAudioEpoch = 0
  let windowAudioTransition = Promise.resolve()

  function updateAudioRouting(routing) {
    activeAudioRoutes = routing.channels
    watcher.audioRouting = { routes: routing.channels, warnings: routing.warnings,
      line: describeRouting(routing), channels: summarizeChannels(routing.channels) }
  }

  function transitionAudio(task) {
    const generation = ++audioGeneration
    windowAudioEnabled = false
    windowAudioAttempt = null
    ++windowAudioEpoch
    const current = () => generation === audioGeneration && watcher.running
    resetCloudAsr()
    if (audioActiveEngine === ASR_ENGINE_HTTP) stopAudioService() // revoke queued network work immediately
    audioActiveEngine = ''
    watcher.audioRunning = false
    watcher.audioRouting = null
    activeAudioRoutes = []
    watcher.lastAudioTag = ''
    if (audioService.polling !== null) clearInterval(audioService.polling)
    audioService.polling = null
    const next = audioTransition.then(async () => {
      await windowAudioTransition
      if (generation !== audioGeneration) return
      if (audioService.child !== null) {
        try {
          for (const path of task ? ['/asr/stop', '/channels/stop', '/stop'] : ['/shutdown']) {
            const reply = await fetch(`${audioUrl()}${path}`, { method: 'POST', signal: AbortSignal.timeout(5000) })
            if (!reply.ok) throw new Error(`Audio stop ${path}: HTTP ${reply.status}`)
          }
        } catch { stopAudioService() }
        if (!task) stopAudioService()
      }
      if (task && current()) {
        try { return await task(current, generation) }
        catch (error) {
          if (current()) {
            stopAudioService()
            watcher.audioRunning = false
            activeAudioRoutes = []
            watcher.audioRouting = null
            throw error
          }
        }
      }
    })
    audioTransition = next.catch(() => {})
    return next
  }

  function setWindowAudioRoute(patch) {
    const routes = activeAudioRoutes.map((route) => route.channel === 'game' && route.source === 'window' ? { ...route, ...patch } : route)
    updateAudioRouting({ channels: routes, warnings: watcher.audioRouting?.warnings || [] })
    watcher.audioDevice = watcher.audioRouting.line
    watcher.audioRunning = routes.some((route) => route.ready)
  }

  /** Only swap the game capture stream; desktop, microphone and ASR stay up. */
  function requestWindowAudioBinding(capture = captureScope.snapshot()) {
    if (!watcher.running || !windowAudioEnabled) return
    const target = verifiedWindowAudioTarget(capture)
    if (windowAudioAttempt !== null && (target === null ? windowAudioAttempt.target === null
      : sameWindowAudioTarget(target, windowAudioAttempt.target))) return
    windowAudioAttempt = { target }
    const epoch = ++windowAudioEpoch
    const generation = audioGeneration
    const current = () => watcher.running && windowAudioEnabled && generation === audioGeneration && epoch === windowAudioEpoch
    abortCloudAsrPoll()
    setWindowAudioRoute({ ready: false, isolated: false, deviceName: '', hwnd: undefined, pid: undefined, bindingId: undefined,
      error: '', reason: target ? 'window-starting' : 'window-target-pending' })
    watcher.lastAudioTag = ''
    watcher.soundReady = false
    watcher.soundError = ''
    const request = async (path, body) => {
      const reply = await fetch(`${audioUrl()}${path}`, {
        method: 'POST', headers: { 'content-type': 'application/json', 'x-fgc-window-audio-token': windowAudioToken },
        body: JSON.stringify(body), signal: AbortSignal.timeout(10000),
      })
      if (!reply.ok) throw new Error(`窗口音频 ${path}: HTTP ${reply.status}`)
      return reply.json()
    }
    windowAudioTransition = windowAudioTransition.then(async () => {
      if (!current()) return
      try {
        const stopped = await request('/channels/stop', { channels: ['game'] })
        if (!current()) return
        if (stopped.ok !== true) throw new Error(stopped.error || '无法停止旧的游戏音频')
        if (!target) return
        const binding = { ...target, bindingId: randomUUID() }
        const result = await request('/channels/start', {
          channels: [{ channel: 'game', source: 'window', enabled: true, ...binding }],
          soundTags: readOption(config, 'asrSounds', true) !== false,
          soundModel: String(readOption(config, 'asrSoundModel', '')).trim(),
        })
        if (!current()) return
        const receipt = result?.results?.find((item) => item.channel === 'game')
        if (receipt?.ok !== true || !matchesWindowAudioBinding(binding, receipt)) {
          throw new Error(receipt?.error || result.error || '窗口音频回执与目标不一致')
        }
        setWindowAudioRoute({ ...binding, ready: true, isolated: true, reason: '', error: '',
          deviceName: receipt.device?.name || '跟随盯屏窗口' })
        watcher.soundReady = Boolean(result.sound?.ready ?? result.sound?.enabled)
        watcher.soundError = String(result.sound?.error || '')
      } catch (error) {
        if (current()) {
          // An aborted request may still have started on the sidecar; retire it too.
          await request('/channels/stop', { channels: ['game'] }).catch(() => {})
          if (current()) setWindowAudioRoute({ ready: false, isolated: false, reason: 'start-failed', error: String(error?.message || error) })
        }
      }
    })
  }

  async function probeAudioRouting(plan) {
    const devices = await fetch(`${audioUrl()}/devices`, { signal: AbortSignal.timeout(4000) })
      .then((response) => response.ok ? response.json() : null).catch(() => null)
    return resolveRouting({ ...plan, devices, windowMode: watcher.settings?.mode === 'window',
      windowHelper: Boolean(audioService.windowHelper && audioService.windowDotnet) })
  }

  function startAudioCapture(override) {
    const plan = override == null ? audioChannels() : normalizeChannels(String(override))
    return transitionAudio((current, generation) => startAudioRoutes(plan, current, generation))
  }

  async function startAudioRoutes(plan, current, generation) {
    watcher.audioError = ''
    watcher.audioDevice = ''
    watcher.soundReady = false
    watcher.soundError = ''
    watcher.audioEvents = []
    watcher.dshSpeechRecent = []
    watcher.audioNextId = 0
    watcher.asrNextId = 0
    if (plan.channels.some((route) => route.enabled)) {
      if (audioService.ready !== null && audioService.engine !== asrEngine()) stopAudioService()
      await ensureAudioService()
    }
    if (!current()) return
    const routing = plan.channels.some((route) => route.enabled) ? await probeAudioRouting(plan) : resolveRouting(plan)
    if (!current()) return
    updateAudioRouting(routing)
    const body = channelStartPayload(routing)
    const windowRoute = routing.channels.find((route) => route.reason === 'window-target-pending')
    if (body.channels.length === 0 && !windowRoute) return { running: false, device: null }
    const started = body.channels.length ? await fetch(`${audioUrl()}/channels/start`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...body, soundTags: readOption(config, 'asrSounds', true) !== false,
        soundModel: String(readOption(config, 'asrSoundModel', '')).trim() }),
      signal: AbortSignal.timeout(30000),
    }).then((reply) => reply.json()) : {}
    if (!current()) return
    const results = new Map((Array.isArray(started.results) ? started.results : []).map((item) => [item.channel, item]))
    routing.channels = routing.channels.map((route) => {
      if (!route.ready) return route
      const result = results.get(route.channel)
      if (result?.ok === true) return { ...route, deviceName: result.device?.name || route.deviceName }
      return { ...route, ready: false, reason: 'start-failed', error: result?.error || started.error || 'No capture receipt' }
    })
    updateAudioRouting(routing)
    watcher.audioRunning = routing.channels.some((route) => route.ready)
    watcher.audioDevice = watcher.audioRouting.line
    watcher.soundReady = Boolean(started.sound?.ready ?? started.sound?.enabled)
    watcher.soundError = String(started.sound?.error || '')
    void appendDecision({ t: Date.now(), kind: 'audio-channels', ...watcher.audioRouting })
    if (!watcher.audioRunning && !windowRoute) return { running: false, device: null }
    const speech = asrConfig()
    const external = speech?.engine === ASR_ENGINE_HTTP || isCloudAsrEngine(speech?.engine)
    // Reserve a game ASR lane before binding, so changing windows restarts only capture.
    const asrChannels = allowedAsrChannels(routing.channels.map((route) => route === windowRoute ? { ...route, ready: true } : route), { external })
    const qwenIssue = speech?.engine === ASR_ENGINE_QWEN ? await qwenInstallIssue(speech.model) : ''
    const cloudKeyHelp = speech?.engine === ASR_ENGINE_DEEPSEEK
      ? DEEPSEEK_KEY_HELP
      : '千问云 ASR 需要千问AI平台 API Key：请在 platform.qianwenai.com 控制台获取后保存到 DSH 凭据库，或设置 DASHSCOPE_API_KEY 环境变量。'
    const missingCloudKey = isCloudAsrEngine(speech?.engine) && asrChannels.length > 0
      && cloudAsrSelectedForWatch()
      && !(speech.engine === ASR_ENGINE_DEEPSEEK
        ? await hasDeepSeekCloudKey(ctx)
        : await hasQwenCloudKey(ctx, asrQwenCloudApiKey()))
    if (!current()) return
    // dsh-speech transcribes in the Host; the sidecar still cuts and tags. A
    // missing voice-input bundle is a configuration fault, not a crash: report
    // it once and keep capture + acoustic tags alive.
    if (external && asrChannels.length === 0) {
      watcher.audioError = '没有为任何可用音源授权远程转写。'
    } else if (isCloudAsrEngine(speech?.engine) && !cloudAsrSelectedForWatch()) {
      watcher.audioError = '请重新开关盯屏以启用云端 ASR。'
    } else if (missingCloudKey) {
      watcher.audioError = cloudKeyHelp
    } else if (asrEngine() === ASR_ENGINE_DSH && speechToTextService() === null) {
      watcher.audioError = 'DSH 内置语音服务不可用：请在插件页启用官方「语音输入」bundle（实验功能）。'
    } else if (qwenIssue) {
      watcher.audioError = qwenIssue
    } else if (speech !== null) {
      try {
        audioActiveEngine = speech.engine
        const response = await fetch(`${audioUrl()}/asr/start`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ ...speech, channels: asrChannels }),
          signal: AbortSignal.timeout(120000),
        })
        const started = await response.json().catch(() => ({}))
        if (!current()) return
        if (!response.ok || started.ok !== true) {
          watcher.audioError = String(started.error || 'ASR did not start')
        } else {
          // The sidecar restarts its utterance ids with the session; align the
          // reader so the first lines of a restart are not skipped.
          watcher.asrNextId = 0
          cloudAsrStarted = isCloudAsrEngine(speech.engine) && started?.ok === true
            && (watcher.audioRunning || windowRoute !== undefined) && cloudAsrSelectedForWatch()
          if (cloudAsrStarted) watcher.dshSpeechRecent = []
          if (started && started.vad) watcher.asrInfo = { ...(watcher.asrInfo || {}), engine: asrEngine(), vad: started.vad }
        }
      } catch (error) {
        if (!current()) return
        watcher.audioError = error instanceof Error ? error.message : String(error)
      }
    }
    if (!current()) return
    audioService.polling = setInterval(() => { detach(pollAudioEvents(generation), 'audio-poll') }, 1000)
    if (typeof audioService.polling.unref === 'function') audioService.polling.unref()
    windowAudioEnabled = windowRoute !== undefined
    if (windowAudioEnabled) requestWindowAudioBinding()
    return { running: watcher.audioRunning, device: watcher.audioDevice }
  }

  function stopAudioCapture() { return transitionAudio() }

  /** Single-flight polling; results from an old audio run cannot write to the new one. */
  async function pollAudioEvents(generation) {
    const current = () => generation === audioGeneration && watcher.running
    if (!current() || audioPoll === generation) return
    audioPoll = generation
    const bindingAtPoll = activeAudioRoute('game')
    try {
      const response = await fetch(`${audioUrl()}/events?since=${watcher.audioNextId}`, { signal: AbortSignal.timeout(3000) })
      if (!response.ok) throw new Error(`Audio state: HTTP ${response.status}`)
      const payload = await response.json()
      if (!current()) return
      const live = new Map((Array.isArray(payload.channels) ? payload.channels : []).map((route) => [route.channel, route]))
      const routes = activeAudioRoutes.map((route) => {
        const receipt = live.get(route.channel)
        if (!route.ready) return route
        if (route.source === 'window' && route !== bindingAtPoll) return route
        const verified = route.source !== 'window' || matchesWindowAudioBinding(route, receipt)
        return receipt?.running !== true || !verified
          ? { ...route, ready: false, isolated: false, reason: 'capture-stopped', error: receipt?.lastError || (!verified ? '窗口音频绑定已丢失' : '') } : route
      })
      if (routes.some((route, i) => route !== activeAudioRoutes[i])) {
        updateAudioRouting({ channels: routes, warnings: watcher.audioRouting?.warnings || [] })
        watcher.audioDevice = watcher.audioRouting.line
        watcher.audioRunning = routes.some((route) => route.ready)
        if (!activeAudioRoute('game')) {
          watcher.lastAudioTag = ''
          watcher.soundReady = false
        }
      }
      if (Array.isArray(payload.events) && payload.events.length > 0) {
        for (const event of payload.events) {
          watcher.audioNextId = Math.max(watcher.audioNextId, Number(event.id) || 0)
          const route = audioEventRoute(event)
          if (!route || !captureValid() || !(Number(event.t) >= captureScope.snapshot().activeSince)) continue
          watcher.audioEvents.push(event)
          const storyEligible = speechPolicy(route, { trusted: true }).storyEligible
          if (event.kind !== 'sound' && storyEligible) watcher.lastAudioTag = Array.isArray(event.tags) ? event.tags.join('/') : ''
          // A named sound event ("Knock 0.91") is its own kind: it is not the
          // atmosphere of the moment, it is something that just happened.
          if (event && event.kind === 'sound' && watcher.queue !== null) {
            const names = Array.isArray(event.tags) ? event.tags.filter((name) => name !== '') : []
            if (names.length > 0) {
              watcher.queue.add('sound', {
                at: Number(event.t) || Date.now(),
                text: names.slice(0, 3).join('/'),
                labels: Array.isArray(event.labels) ? event.labels.slice(0, 3) : [],
                channel: route.channel,
                storyEligible,
              })
              // A scream or shattering glass is a candidate, not a scare: the
              // gate confirms it only when the audio source is trusted and a
              // frame from the same moment exists.
              if (puzzleMode() && storyEligible && isScareSound(names) && gameAudioIsolated()) {
                noteScareSignal(Number(event.t) || Date.now(), 'sound', { soundIsScare: true })
              }
            }
          }
        }
        if (watcher.audioEvents.length > 30) watcher.audioEvents.splice(0, watcher.audioEvents.length - 30)
      }
      if (payload.error) watcher.audioError = String(payload.error)
      // Dispatch the engine pinned to this generation, not an unsaved transition.
      if (watcher.audioRunning && audioActiveEngine !== '') {
        if (audioActiveEngine === ASR_ENGINE_DSH) {
          // The Host engine: the sidecar queued WAV segments, we transcribe here.
          await pollDshSpeechSegments(current)
        } else if (isCloudAsrEngine(audioActiveEngine)) {
          await pollCloudSpeechSegments(current)
        } else {
          const speech = await fetch(`${audioUrl()}/asr/events?since=${watcher.asrNextId}`, { signal: AbortSignal.timeout(3000) })
          if (speech.ok) {
            const spoken = await speech.json()
            if (!current()) return
            if (spoken && spoken.status) watcher.asrInfo = spoken.status
            if (Array.isArray(spoken.events)) {
              for (const event of spoken.events) {
                handleSpeechEvent(event)
                watcher.asrNextId = Math.max(watcher.asrNextId, Number(event && event.id) || 0)
              }
            }
          }
        }
      }
    } catch (error) {
      if (current()) {
        watcher.audioError = error instanceof Error ? error.message : String(error)
        watcher.lastAudioTag = ''
      }
    } finally {
      if (audioPoll === generation) audioPoll = null
    }
  }

  // ---- static clue scan (puzzle mode) ------------------------------------

  /** Stop the static clue scan, if it is running. */
  function stopPuzzleScan() {
    if (puzzleScanTimer !== null) {
      clearTimeout(puzzleScanTimer)
      puzzleScanTimer = null
    }
  }

  /**
   * Read the clue region once and record what it says.
   *
   * Unlike the dialogue OCR this reads the whole frame (or a configured
   * rectangle), because a puzzle's clue is as likely to be a number painted on a
   * wall as a subtitle. The saved image is named `frame-clue-…` on purpose:
   * pruneFrames() already ages out `frame-*` files, so scans cannot pile up.
   *
   * @param {object} agent capture agent
   * @param {number} at epoch ms
   * @returns {Promise<{path: string, lines: object[]}>}
   */
  async function ocrClueRegion(agent, at) {
    await ensureOcrService()
    const dir = framesDir()
    await mkdir(dir, { recursive: true })
    const stamp = new Date(at).toISOString().replace(/[:.]/g, '-')
    const path = join(dir, `frame-clue-${stamp}.png`)
    const maxWidth = watcher.settings && Number.isFinite(watcher.settings.maxWidth) ? watcher.settings.maxWidth : 1280
    const region = puzzleClueRegion()
    const rect = /^\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*\d+$/.test(region) ? region.split(',').map(Number) : null
    let saved
    let reviewRect = rect
    let insideVideo = false
    if (region === 'band') {
      const options = bandOptions()
      reviewRect = options.rect
      insideVideo = isInsideVideoRect(options.rect)
      saved = await agent.saveBand(path, options)
    } else if (rect) {
      insideVideo = isInsideVideoRect(rect)
      saved = await agent.save(path, maxWidth, false, { rect })
    } else {
      const crop = resolvedCaptureRect()
      reviewRect = crop.status === 'active' ? crop.rect : null
      insideVideo = isInsideVideoRect(crop.rect)
      // Keep the anchor/status shared with the frame path: whichever resolves
      // first must record the size a pixel rect was measured at.
      noteCaptureRect(crop)
      if (crop.rect && crop.status === 'active') saved = await agent.save(path, maxWidth, false, { rect: crop.rect })
      else if (crop.status !== 'off') return null
      else saved = await agent.save(path, maxWidth, autoCropOption())
    }
    if (!saved || saved.ok !== true) return null
    const reviewInsideVideo = reviewOcrRegion(reviewRect, insideVideo)
    return { path, lines: await ocrSavedRegion(path, puzzleOcrEnhance()), capture: saved, insideVideo, reviewInsideVideo }
  }

  async function ocrSavedRegion(path, enhance = false) {
    const bytes = await readFile(path)
    const payload = { image: bytes.toString('base64') }
    if (enhance) payload.enhance = { gamma: 1.35, clahe: true }
    const response = await fetch(`${ocrServiceUrl()}/ocr-region`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(60000),
    })
    if (!response.ok) {
      const detail = await response.text().catch(() => '')
      throw new Error(`clue OCR answered HTTP ${response.status}${detail ? ': ' + detail.slice(0, 120) : ''}`)
    }
    const result = await response.json()
    const lines = (Array.isArray(result.lines) ? result.lines : [])
      .map((line) => ({
        text: normalizeText(String(line && line.text !== undefined ? line.text : '')).trim(),
        y: line && typeof line.y === 'number' ? line.y : 0,
        score: line && typeof line.score === 'number' ? line.score : 0,
      }))
      .filter((line) => line.text.length >= 2 && line.score >= 0.4)
    // Keep the last region read: it is the only OCR path that preserves the
    // vertical position, which is what scene regions need.
    watcher.sceneLines = lines
    watcher.sceneLinesAt = Date.now()
    return lines
  }

  /**
   * Structured facts for the configured HUD / inventory / map regions.
   *
   * Empty unless the player configured regions *and* a region read happened in
   * the last minute; a stale layout would describe the previous room.
   *
   * @returns {string} one line, or ''
   */
  function sceneFactBlock() {
    const regions = sceneRegions()
    if (regions.hud === null && regions.inventory === null && regions.map === null) return ''
    if (!Array.isArray(watcher.sceneLines) || watcher.sceneLines.length === 0) return ''
    if (Date.now() - watcher.sceneLinesAt > 60000) return ''
    const { facts } = buildFacts({ lines: watcher.sceneLines, regions, iconMap: sceneIconMap() })
    const line = describeFacts(facts)
    return line === '' ? '' : '[场景] ' + line + '\n'
  }

  /**
   * One static scan pass.
   *
   * Shares `watcher.ocrBusy` with the dialogue channel on purpose: two OCR calls
   * at once starve each other, and the dialogue is the more urgent one. A skipped
   * scan is fine — the next tick is one scan interval away (default 30 s).
   */
  async function puzzleScanTick() {
    if (!puzzleMode() || !captureValid() || !puzzleLoaded || !canUseObservedMemory()) return
    const token = captureToken()
    const agent = agentState.agent
    if (agent === null) return
    if (watcher.puzzle.scanBusy) return
    const lock = ocrLockDecision({ owner: 'clue', priority: puzzleOcrPriority(), holder: watcher.ocrOwner })
    if (!lock.acquire) {
      // Default priority: the scan yields to a subtitle pass and tries again next
      // tick instead of queueing behind it. Logged so the skip is visible.
      noteSuppress('clue-scan', lock.reason)
      return
    }
    const at = Date.now()
    watcher.puzzle.scanBusy = true
    watcher.ocrBusy = true
    watcher.ocrOwner = 'clue'
    try {
      const scanned = await ocrClueRegion(agent, at)
      if (!scanned || !captureAccepted(scanned.capture, token) || hasClueHostChrome(scanned.lines)) return
      for (const line of scanned.lines) {
        if (dropSelfEcho(line.text, scanned.capture.sampledAt, 'ocr')) continue
        recordClueLine(line.text, scanned.capture.sampledAt, 'clue', line.score, { frame: scanned.path, insideVideo: scanned.insideVideo, reviewInsideVideo: scanned.reviewInsideVideo })
      }
      watcher.puzzle.lastScanAt = at
      void appendDecision({
        t: Date.now(),
        kind: 'scan',
        lines: scanned.lines.length,
        frame: scanned.path,
      })
    } catch (error) {
      watcher.puzzle.lastScanError = error instanceof Error ? error.message : String(error)
    } finally {
      watcher.puzzle.scanBusy = false
      watcher.ocrBusy = false
      watcher.ocrOwner = null
    }
  }

  /**
   * Arm the next static scan, if the mode and the switch both want one.
   *
   * Same self-rescheduling `setTimeout` + `unref()` shape as the sampler loop: an
   * interval can overlap itself, and a stray handle keeps the Host alive.
   */
  function armPuzzleScan(delayMs = null) {
    stopPuzzleScan()
    if (!puzzleMode() || !watcher.running) return
    const interval = scanIntervalMs(puzzleScanSec())
    if (interval === 0) return
    const generation = watcher.generation
    const wait = delayMs === null ? interval : Math.max(1000, Math.min(interval, Math.round(delayMs)))
    const handle = setTimeout(() => {
      puzzleScanTimer = null
      loopTimers.delete(handle)
      if (!watcher.running || !puzzleMode() || generation !== watcher.generation) return
      void Promise.resolve()
        .then(() => puzzleScanTick())
        .catch((error) => { watcher.error = error instanceof Error ? error.message : String(error) })
        .finally(() => {
          if (watcher.running && puzzleMode() && generation === watcher.generation) armPuzzleScan()
        })
    }, wait)
    if (typeof handle.unref === 'function') handle.unref()
    puzzleScanTimer = handle
    loopTimers.add(handle)
  }

  // ---- frame-mode full sweep (ocrFrameMode='change') ---------------------

  /** Stop the frame-mode full sweep, if it is running. */
  function stopOcrFrameSweep() {
    if (ocrFrameSweepTimer !== null) {
      clearTimeout(ocrFrameSweepTimer)
      ocrFrameSweepTimer = null
    }
  }

  /**
   * Arm the periodic full-frame sweep used by ocrFrameMode='change'.
   *
   * Change-driven OCR only runs when the picture moves, so a prompt that fades
   * in without crossing the change threshold would never be read. The timer asks
   * for a full pass on its own schedule; the actual full/region decision still
   * lives in planScenePass(), which also sweeps on the first pass, after a cut,
   * and when the player crop moved.
   *
   * Same self-rescheduling `setTimeout` + `unref()` shape as the other loops: an
   * interval can overlap itself, and a stray handle keeps the Host alive.
   */
  function armOcrFrameSweep(delayMs = null) {
    stopOcrFrameSweep()
    // Only the local change mode has a timed full read; full mode reads every
    // triggered pass and the cloud path has no region diff at all.
    if (!watcher.running || ocrFrameMode() !== 'change' || ocrEngine() !== 'rapidocr') return
    const sweepMs = ocrFrameSweepSec() * 1000
    if (sweepMs <= 0) return
    const generation = watcher.generation
    const wait = delayMs === null ? sweepMs : Math.max(1000, Math.min(sweepMs, Math.round(delayMs)))
    const handle = setTimeout(() => {
      ocrFrameSweepTimer = null
      loopTimers.delete(handle)
      if (!watcher.running || ocrFrameMode() !== 'change' || ocrEngine() !== 'rapidocr' || generation !== watcher.generation) return
      // Mark the full read before asking for a pass: if the OCR slot is busy the
      // request is dropped but the next change-triggered pass will still sweep.
      watcher.sceneFrame.sweepDue = true
      kickOcr()
      armOcrFrameSweep()
    }, wait)
    if (typeof handle.unref === 'function') handle.unref()
    ocrFrameSweepTimer = handle
    loopTimers.add(handle)
  }

  /** Run RapidOCR on a saved frame; only the dialogue band is sent. */
  async function ocrWithRapid(agent, sampleId) {
    await ensureOcrService()
    const bandPath = join(framesDir(), 'ocr-band-' + randomUUID() + '.png')
    await mkdir(framesDir(), { recursive: true })
    const band = await agent.saveBand(bandPath, { ...bandOptions(), sampleId })
    if (band?.ev === 'blocked') return { capture: band, lines: [] }
    if (!band || band.ok !== true) throw new Error('could not save the OCR band')
    const bytes = await readFile(bandPath)
    await rm(bandPath, { force: true }).catch(() => {})
    const response = await fetch(`${ocrServiceUrl()}/ocr`, {
      method: 'POST',
      headers: { 'content-type': 'image/png' },
      body: bytes,
      signal: AbortSignal.timeout(60000),
    })
    if (!response.ok) throw new Error(`ocr service answered HTTP ${response.status}`)
    const payload = await response.json()
    const lines = Array.isArray(payload.lines) ? payload.lines : []
    return {
      ms: payload.ms,
      capture: band,
      lines: lines
        .map((line) => ({
          text: normalizeText(line && line.text !== undefined ? line.text : ''),
          y: line && typeof line.y === 'number' ? line.y : 0,
          score: line && typeof line.score === 'number' ? line.score : 0,
        }))
        .filter((line) => line.text.length > 0 && line.score >= 0.5),
    }
  }

  /**
   * Windows OCR (Windows.Media.Ocr) through the capture agent: zero install,
   * ~60-80 ms per frame on this machine. Returns normalized lines with their
   * vertical centre as a fraction of image height.
   */
  async function ocrFromAgent(agent, sampleId) {
    const response = await agent.send({ cmd: 'ocr', sampleId }, 30000)
    if (response?.ev === 'blocked') return { capture: response, lines: [] }
    if (!response || response.ok !== true) throw new Error('Windows OCR did not return a result')
    const lines = Array.isArray(response.lines) ? response.lines : []
    return {
      ms: response.ms,
      capture: response,
      lines: lines
        .map((line) => ({
          text: normalizeText(line && line.text !== undefined ? line.text : ''),
          y: line && typeof line.y === 'number' ? line.y : 0,
        }))
        .filter((line) => line.text.length > 0),
    }
  }

  /** Classify one sample's change against the configured dialogue band. */
  function classifySample({ ratio, rowCounts = null, cols = GRID_COLS, rows = GRID_ROWS, back = null, cellsBefore = null, cellsAfter = null }) {
    const range = bandFractionRange()
    const base = classifyChange2({
      ratio,
      rowCounts,
      cols,
      rows,
      bandTop: range.floor,
      bandBottom: range.ceiling,
      back,
      cellsBefore,
      cellsAfter,
    })
    // An overlay is text, and OCR already covers it. Even when two rewritten
    // subtitle rows fill a whole block, this stays a subtitle — otherwise every
    // line of dialogue would earn a wake.
    if (base.kind === 'overlay') return { ...base, localCut: false, areaCut: false }
    const localCut = changeLocalCut() && base.localCut === true
    const areaCut = changeAreaCut() && base.areaCut === true
    return { ...base, localCut, areaCut }
  }

  /**
   * The extra criteria count only for a picture that is already moving: a hot
   * block or a changed area is a reason to look, not a reason to look twice.
   *
   * @param {{kind: string, ratio: number, localCut?: boolean, areaCut?: boolean}} change
   * @returns {boolean}
   */
  function shouldWakeWithCriteria(change) {
    if (shouldWake(change)) return true
    if (change === null || typeof change !== 'object') return false
    if (change.kind === 'overlay' || change.kind === 'flash' || change.kind === 'none') return false
    return change.localCut === true || change.areaCut === true
  }

  /**
   * A flash means the sample *before* this one was the anomaly. Re-label it in
   * the timeline, drop its frame (so a white blink cannot enter a contact sheet
   * or be re-sent as a cell) and take back the cut it may have been counted as.
   */
  function markFlash() {
    const last = watcher.lastMotion
    if (last === null) return
    if (last.event) last.event.change = 'flash'
    if (last.frame !== null) {
      const index = watcher.frames.lastIndexOf(last.frame)
      if (index >= 0) watcher.frames.splice(index, 1)
    }
    if (last.change === 'cut') watcher.cuts = Math.max(0, watcher.cuts - 1)
    watcher.lastMotion = null
  }

  /**
   * Put one classified change on the timeline.
   *
   * `change` says what kind of motion it was, so the model reading `game_events`
   * can tell "the scene changed" from "a line of text appeared" instead of
   * getting forty identical "画面变化 8.4%" rows.
   *
   * @returns {object|null} the queue event, or null while the queue is not built
   */
  function recordMotion(change, frameRecord) {
    if (change.kind === 'cut') flashOcr.interrupt()
    watcher.lastChangeAt = Date.now()
    watcher.lastKind = change.kind
    // Only a picture change feeds the 'events' rhythm: a line of text appearing
    // is not "something happened on screen".
    if (change.kind !== 'overlay') watcher.peakMotion = Math.max(watcher.peakMotion, change.ratio)
    if (change.kind === 'cut') {
      watcher.cuts += 1
      if (reviewActive()) silentReview.addVisual({ kind: 'cut', at: frameRecord?.at ?? watcher.lastChangeAt })
    }
    let event = null
    if (watcher.queue !== null) {
      event = watcher.queue.add('motion', {
        ratio: change.ratio,
        change: change.kind,
        cuts: watcher.cuts,
        ...(change.drift === true ? { drift: true } : {}),
        text: (change.ratio * 100).toFixed(1) + '%',
      })
    }
    watcher.lastMotion = { event, frame: frameRecord || null, change: change.kind }
    return event
  }

  /**
   * Run one OCR pass beside the frame loop.
   *
   * Text appearing is exactly the case that no longer saves a frame (an overlay
   * change is cheaper and cleaner as an event), so OCR must be triggered by the
   * change, not by the save. One pass at a time: a batch of three bands costs
   * seconds and must never hold the sampler hostage.
   */
  function kickOcr() {
    const engine = ocrEngine()
    if (!captureValid() || engine === 'off' || agentState.agent === null) return
    if (engine === 'xiaomi-ocr' && (xiaomiOcrRequest || Date.now() < xiaomiOcrRetryAt)) return
    if (engine === FLASH_OCR_ENGINE && !flashOcr.ready()) return
    const token = captureToken()
    if (watcher.ocrBusy) {
      // A scan holding the lock makes the subtitle pass yield; with the default
      // subtitle priority the scan already skips rather than start, so this only
      // happens under `puzzleOcrPriority='clue'`.
      if (puzzleMode() && watcher.ocrOwner === 'clue') {
        noteSuppress('subtitle-ocr', puzzleOcrPriority() === 'clue' ? 'yield-to-clue' : 'ocr-busy')
      }
      return
    }
    const lock = ocrLockDecision({ owner: 'subtitle', priority: puzzleOcrPriority(), holder: watcher.ocrOwner })
    if (!lock.acquire) {
      if (puzzleMode()) noteSuppress('subtitle-ocr', lock.reason)
      return
    }
    watcher.ocrBusy = true
    watcher.ocrOwner = 'subtitle'
    const generation = watcher.generation
    ocrAttempts += 1
    if (!isGeneratedOcr(engine)) watcher.ocrError = ''
    void ocrAndRecord(agentState.agent, token)
      .catch((error) => {
        if (!captureValid(token)) return
        watcher.ocrError = error instanceof Error ? error.message : String(error)
        watcher.error = watcher.ocrError
      })
      .finally(() => {
        if (watcher.generation !== generation) return
        watcher.ocrBusy = false
        watcher.ocrOwner = null
      })
  }

  /** Target-relative HUD sampling is opt-in and never fed to the clue channel. */
  function maybeSampleFacts(now) {
    if (banterMode() !== 'facts' || !captureValid() || watcher.settings.mode !== 'window'
      || ocrEngine() === 'off' || factsBusy || watcher.ocrBusy || now < factsReadyAt) return
    const resolved = resolveCaptureRect({ rectString: hudRect(), size: agentState.dimension, anchor: hudAnchor })
    hudAnchor = resolved.anchor
    if (!resolved.rect) return
    factsReadyAt = now + 2000
    factsBusy = true
    const token = captureToken()
    detach((async () => {
      const path = join(framesDir(), 'frame-hud-' + randomUUID() + '.png')
      let keep = false
      try {
        await ensureOcrService()
        if (!captureValid(token)) return
        await mkdir(framesDir(), { recursive: true })
        const saved = await agentState.agent.save(path, 1280, false, { rect: resolved.rect })
        if (!saved?.ok || !captureAccepted(saved, token)) return
        const lines = await ocrSavedRegion(path)
        if (!captureAccepted(saved, token) || hasClueHostChrome(lines)) return
        const safe = lines.filter((line) => !isHostUi(line.text) && !dropSelfEcho(line.text, saved.sampledAt, 'ocr'))
        const found = factTracker.observe(safe, { at: saved.sampledAt, sampleId: saved.sampleId, frame: path })
        for (const fact of found) void appendDecision({ t: Date.now(), kind: 'fact-candidate', gate: 'hud-facts', ...fact })
        keep = found.length > 0
        if (keep) await pruneFrames(framesDir(), keepFrames(), { pin: (frame) => watcher.pinnedFrames.has(frame) })
        await maybeFactBanter(token)
      } finally {
        factsBusy = false
        if (!keep) await rm(path, { force: true }).catch(() => {})
      }
    })(), 'hud-facts')
  }

  async function maybeFactBanter(token) {
    if (!captureValid(token) || banterMode() !== 'facts' || !autoNotify() || watcher.banterBusy || isScareMutedNow() || inboxDepth().total > 0) return
    const now = Date.now()
    if (watcher.puzzle.lastPlayerAskAt > 0 && now - watcher.puzzle.lastPlayerAskAt < 30_000) return
    if (puzzleMode() && !banterAllowed({ policy: puzzleBanterPolicy(), now,
      lastPuzzleChangeAt: watcher.puzzle.lastPuzzleChangeAt, lastPlayerAskAt: watcher.puzzle.lastPlayerAskAt }).allowed) return
    if (['scare', 'credits', 'menu', 'revelation', 'emotional'].includes(currentScene()) || now - watcher.lastBanterAt < banterGapMs()) return
    if (dialogueHoldNow(now)) return
    const fact = factTracker.next(now)
    if (!fact || (!banterShadow() && !shadowMode() && petBackendKind() === 'off')) return
    if (!banterShadow() && !shadowMode()) {
      if (now - watcher.notifyWindowStart > 600_000) { watcher.notifyWindowStart = now; watcher.notifyCount = 0 }
      const cap = notifyUnlimited() ? 0 : notifyMaxPer10Min()
      if ((cap > 0 && watcher.notifyCount >= cap) || now - watcher.notifyAt < notifyMinGapMs()) return
    }
    const text = composeFactMessage({ fact, avoided: watcher.recentBanter })
    const beatId = nextBeatId()
    const details = { t: now, beatId, factId: fact.id, ...fact.evidence, promptChars: text.length, observedAt: fact.observedAt }
    if (banterShadow() || shadowMode()) {
      factTracker.consume(fact)
      watcher.lastBanterAt = now
      void appendDecision({ ...details, kind: 'banter-shadow', mode: banterShadow() ? 'facts' : 'shadow', prompt: text.slice(0, 160) })
      return
    }
    watcher.banterBusy = true
    try {
      const ok = await sendNotice(text, { token, beatId, fact: true, expiresAt: fact.expiresAt, sourceAt: fact.observedAt })
      if (!ok || !captureValid(token)) {
        void appendDecision({ ...details, kind: 'banter-attempt', ok: false })
        return
      }
      factTracker.consume(fact)
      watcher.lastBanterAt = now
      watcher.notifyAt = now
      watcher.notifyCount += 1
      watcher.banterCount += 1
      void appendDecision({ ...details, kind: 'banter', trigger: 'facts' })
    } finally {
      watcher.banterBusy = false
    }
  }

  /**
   * One agent frame: classify the change, then save / log / wake by kind.
   *
   * Overlay text never costs a picture or a wake-up (OCR already covers it), a
   * flash is undone retroactively, and only a real picture change reaches
   * `maybeNotify`.
   */
  /**
   * Turn a long-baseline diff into a change the normal pipeline understands.
   *
   * The pairwise diff stayed below the threshold, so the caller would have
   * returned early; the long baseline says the screen did change over several
   * seconds (a fade, a slow pan, lights coming up). The event is raised at most
   * once a second and the usual `minGapMs`/notify gates still apply, so a long
   * fade costs one wake, not one per sample.
   *
   * @param {object} frame
   * @param {number} threshold
   * @returns {{ratio: number, rows: number[]|null, ageMs: number}|null}
   */
  function driftChangeOf(frame, threshold) {
    const ratio = Number(frame.longDiff)
    if (!Number.isFinite(ratio) || ratio < threshold) return null
    const ageMs = Number(frame.longAgeMs) || 0
    if (ageMs < changeDriftSec() * 1000 - 500) return null
    const now = Date.now()
    if (now - watcher.lastDriftAt < 1000) return null
    watcher.lastDriftAt = now
    return { ratio, rows: Array.isArray(frame.longRows) ? frame.longRows : null, ageMs }
  }

  /**
   * 普通画面唤醒的出口。
   *
   * 开着主动唤醒时先压 `visionSalientHoldSec` 秒：同一帧的小 VLM 结论往往就在这
   * 几秒里到。它说「主体被破坏」就由它发，这边取消；它不吭声就到点照发，带上
   * 它的补充描述。压住本身也记账，复盘时能看出晚了几秒、为什么晚。
   *
   * @param {object} info same shape as `maybeNotify`
   */
  function scheduleChangeWake(info) {
    const holdMs = visionSalient() ? salientHoldMs() : 0
    if (holdMs <= 0) {
      detach(maybeNotify(info), 'wake')
      return
    }
    const framePath = String((info && info.frame) || '')
    const generation = watcher.generation
    const id = watcher.wakeHoldSeq + 1
    watcher.wakeHoldSeq = id
    const timer = setTimeout(() => {
      watcher.heldWakes.delete(id)
      if (!watcher.running || watcher.generation !== generation) return
      // 小 VLM 已经就这一帧主动说过一次，普通唤醒不必再补一遍。
      if (framePath !== '' && watcher.salientSaidFrame === framePath) return
      detach(maybeNotify(info), 'wake')
    }, holdMs)
    watcher.heldWakes.set(id, timer)
    void appendDecision({ t: Date.now(), kind: 'wake-hold', holdMs, frame: framePath })
  }

  /**
   * 血腥/闪光快通道存下的证据帧。
   *
   * 它不叫醒任何人：`goreFastChannel` 的承诺就是「先把帧留下来」。但既然帧已经
   * 存好了，开着主动唤醒时顺手让小 VLM 看一眼——这一帧本来就是要找的那一下，
   * 由它决定要不要叫，而不是由 3% 的阈值决定。
   *
   * @param {{signature: {kind: string, share: number}, nowMs: number}} input
   */
  async function saveGoreEvidence(input = {}) {
    if (!watcher.running || agentState.saving || samplingStatus()?.limited) return
    const token = captureToken()
    agentState.saving = true
    try {
      const saved = await saveFromAgent(agentState.agent, watcher.settings.maxWidth)
      if (!captureAccepted(saved.capture, token)) {
        await rm(saved.path, { force: true }).catch(() => {})
        return
      }
      watcher.changes += 1
      watcher.lastFrameAt = saved.capture.sampledAt
      watcher.lastPath = saved.path
      const record = { path: saved.path, at: watcher.lastFrameAt, ratio: 0, change: 'gore-fast', capture: saved.capture }
      watcher.frames.push(record)
      noteSavedSample(record, 'gore-fast')
      if (watcher.frames.length > frameHistory()) watcher.frames.splice(0, watcher.frames.length - frameHistory())
      const signature = input.signature || { kind: '', share: 0 }
      void appendDecision({
        t: Number(input.nowMs) || Date.now(), kind: 'gore-fast',
        change: signature.kind, share: signature.share, frame: saved.path,
      })
      kickOcr(watcher.lastFrameAt)
      if (visionSalient()) {
        detach(analyzeSalience({
          framePath: saved.path,
          sampledAt: saved.capture.sampledAt,
          changeKind: signature.kind === 'flash' ? 'flash' : 'gore',
          goreHit: signature.kind === 'gore',
        }), 'vision-salient')
      }
      await pruneFrames(framesDir(), keepFrames(), { pin: (path) => watcher.pinnedFrames.has(path) })
    } catch (error) {
      watcher.error = error instanceof Error ? error.message : String(error)
    } finally {
      agentState.saving = false
    }
  }

  const noiseFloor = createNoiseFloor()
  function observeNoise(ratio, threshold) {
    const floor = noiseFloor.floor(threshold)
    noiseFloor.push(ratio)
    return floor
  }
  let onlineSampler = null
  let samplingLimitLogged = false
  const samplingConfig = () => ({
    onlineSampling: readOption(config, 'onlineSampling', false) === true,
    sampleChangeUnits: numberOption(readOption(config, 'sampleChangeUnits', 0.3), 0.01, 30, 0.3),
    sampleMaxGapMs: Math.round(numberOption(readOption(config, 'sampleMaxGapMs', 6000), 500, 60000, 6000)),
    sampleFrameLimit: Math.round(numberOption(readOption(config, 'sampleFrameLimit', 0), 0, 1000000, 0)),
  })
  const samplingStatus = () => onlineSampler?.snapshot(Date.now(), minGapMs())
  function sampleReason(at, ratio, floor) {
    const reason = onlineSampler.observe({ at, ratio, floor, minGapMs: minGapMs() })
    if (reason === 'limit' && !samplingLimitLogged) {
      samplingLimitLogged = true
      void appendDecision({ t: at, kind: 'frame-coverage', status: 'stopped', reason: 'session-frame-limit', ...samplingStatus() })
    }
    return reason
  }
  function noteSavedSample(record, reason) {
    if (onlineSampler === null) return
    onlineSampler.commit(record.at)
    void appendDecision({ t: record.at, kind: 'frame-coverage', status: 'saved', reason, frame: record.path })
  }
  async function onAgentFrame(frame) {
    noteCapture(frame)
    // 切窗、裁剪版本变化或超长断帧都会让旧候选失去意义：支路自己清队列并 epoch+1。
    // actionMode=off 但只开动作描述时，描述分支的 epoch 同样要跟随采集变化，
    // 否则 handleCaptureChange 永远不被调用，caption 的 epoch 停在启动值。
    if (actionMode() !== 'off' || actionCaption() !== 'off') void branchRuntime?.handleCaptureChange(captureScope.snapshot())
    const token = captureToken()
    if (!captureAccepted(frame, token)) return
    const boxChanged = observeVideoBox(frame)
    noteProbe(frame.sampledAt || Date.now())
    if (watcher.samples < 64 && frame.i >= 64) void appendDecision({ t: Date.now(), kind: 'probe-cadence', engine: watcher.engine, ...probeCadence() })
    watcher.samples = frame.i
    watcher.lastRatio = frame.diff
    const fixedThreshold = watcher.settings.changeThreshold
    const floor = onlineSampler && !boxChanged ? observeNoise(frame.diff, fixedThreshold) : 0
    if (!watcher.running || agentState.saving) return
    maybeSampleFacts(Date.now())
    const threshold = onlineSampler ? Math.min(fixedThreshold, Math.max(0.004, floor)) : fixedThreshold
    // A slow fade / gradual pan never crosses the pairwise threshold. Compare
    // against the sampled grid a few seconds back (published by the WGC backend);
    // only reach for it when the pairwise diff itself stayed quiet.
    const drift = changeDrift() && !boxChanged && frame.diff < threshold ? driftChangeOf(frame, threshold) : null
    // 血腥/闪光快通道：常规阈值还没到也看一眼粗网格——一块地方突然变深红、或者
    // 整块白光闪过，就先存帧。它只留证据，从不唤醒；唤醒由小 VLM 另外决定。
    let goreHit = false
    if (!boxChanged && goreFastChannel() && typeof frame.density === 'string') {
      const cells = decodeCells(frame.density, 64, 36)
      if (cells !== null) {
        const before = watcher.lastDensity
        watcher.lastDensity = cells
        watcher.lastDensityAt = Date.now()
        if (before !== null) {
          const signature = goreSignature(before, cells, 64, 36)
          if (signature.kind !== '' && Date.now() - watcher.lastGoreAt >= 2000) {
            watcher.lastGoreAt = Date.now()
            goreHit = true
            detach(saveGoreEvidence({ signature, cells, nowMs: Date.now() }), 'gore-fast')
          }
        }
      }
    }
    if (!onlineSampler && !boxChanged && drift === null && frame.diff < threshold) return
    const rows = drift !== null ? drift.rows : (Array.isArray(frame.rows) ? frame.rows : null)
    const change = classifySample({
      ratio: drift !== null ? drift.ratio : frame.diff,
      rowCounts: rows,
      cols: Number(frame.cols) || GRID_COLS,
      rows: rows !== null && rows.length > 0 ? rows.length : GRID_ROWS,
      back: drift !== null ? null : (typeof frame.back === 'number' ? frame.back : null),
    })
    if (drift !== null) change.drift = true
    // Declared before the flash branch: the scare call once sat above this line,
    // which is a temporal-dead-zone ReferenceError on the first white flash. It
    // escaped as an unhandled rejection and killed the Host (round 7, 2026-12-05
    // 19:00 local). The candidate path still uses `now`, so keep the order.
    const now = Date.now()
    if (!boxChanged && change.kind === 'flash') {
      // A visual flash is a candidate, not a scare: the gate decides whether a
      // trusted source can confirm it. Flash alone no longer mutes or plays a
      // scared line (2026-12-05 review: 20/20 reactions came from this path and
      // the retained frames show menus/narration behind most of them).
      noteScareSignal(now, 'flash')
      // Only a picture change can be undone: a subtitle blinking back out is
      // simply not worth an event.
      if (watcher.lastMotion !== null && watcher.lastMotion.change !== 'overlay') markFlash()
      if (!onlineSampler) return
    }
    const meaningful = !boxChanged && change.kind !== 'flash' && (drift !== null || (frame.diff >= threshold && frame.diff > floor))
    let reason = null
    if (onlineSampler) {
      if (meaningful && now - watcher.lastEventAt >= minGapMs()) {
        watcher.lastEventAt = now
        recordMotion(change, null)
        if (change.kind === 'overlay') kickOcr(now)
      }
      const ratio = boxChanged || change.kind === 'flash' || change.kind === 'overlay' ? 0 : (drift?.ratio ?? frame.diff)
      reason = sampleReason(frame.sampledAt || now, ratio, floor)
      if (reason !== 'change' && reason !== 'fill') return
      if (goreHit) return
    } else {
      if (!boxChanged && now - watcher.lastEventAt < minGapMs()) return
      watcher.lastEventAt = now
      if (!boxChanged && drift === null && change.kind === 'overlay') {
        recordMotion(change, null)
        kickOcr(now)
        return
      }
    }
    agentState.saving = true
    try {
      const saved = await saveFromAgent(agentState.agent, watcher.settings.maxWidth)
      if (!captureAccepted(saved.capture, token)) {
        await rm(saved.path, { force: true }).catch(() => {})
        return
      }
      watcher.changes += 1
      watcher.lastFrameAt = saved.capture.sampledAt
      watcher.lastPath = saved.path
      const record = {
        path: saved.path,
        at: watcher.lastFrameAt,
        ratio: Number(change.ratio.toFixed(3)),
        change: change.kind,
        capture: saved.capture,
      }
      watcher.frames.push(record)
      noteSavedSample(record, reason)
      if (!onlineSampler && !boxChanged) recordMotion(change, record)
      kickOcr(watcher.lastFrameAt)
      if (watcher.frames.length > frameHistory()) watcher.frames.splice(0, watcher.frames.length - frameHistory())
      // The timeline got the event either way; only a cut or a big move is worth
      // interrupting the player for.
      if ((onlineSampler ? meaningful && reason === 'change' && change.kind !== 'overlay' : !boxChanged) && shouldWakeWithCriteria(change)) scheduleChangeWake({ ratio: change.ratio, text: watcher.lastText, kind: change.kind, cuts: watcher.cuts, drift: change.drift === true, frame: record.path, sampledAt: record.at })
      // 小 VLM 巡场：每一张新存下来的帧都可能值得看一眼，看完只留补充描述。
      if (reason !== 'fill' && (visionAmbient() || visionSalient())) {
        detach(analyzeSalience({ framePath: record.path, sampledAt: record.at, changeKind: change.kind }), 'vision-salient')
      }
      await pruneFrames(framesDir(), keepFrames(), { pin: (path) => watcher.pinnedFrames.has(path) })
    } catch (error) {
      watcher.error = error instanceof Error ? error.message : String(error)
    } finally {
      agentState.saving = false
    }
  }

  /** Start native sampling for the given settings; throws when the agent fails. */
  async function startNativeWatch(settings) {
    const agent = await getAgent(settings.backend === 'wgc' ? 'wgc' : 'bitblt')
    if (typeof agent.cleanupExpiredRawFrames === 'function') {
      try { await agent.cleanupExpiredRawFrames(join(framesDir(), 'raw-frames')) } catch { /* expiry cleanup is best-effort */ }
    }
    if (typeof agent.onRawDebug === 'function') {
      if (agentState.offRawDebug) agentState.offRawDebug()
      agentState.offRawDebug = agent.onRawDebug((event) => {
        void appendDecision({ t: Date.now(), kind: 'action-debug-retained', count: event.count,
          expiresAt: event.expiresAt, directory: event.dir })
      })
    }
    const generation = watcher.generation
    if (agentState.offCaptureStatus) agentState.offCaptureStatus()
    agentState.offCaptureStatus = agent.onCaptureStatus((meta) => {
      if (generation === watcher.generation) noteCapture(meta)
    })
    // 低清连续帧只在动作支路开启时申请：off 时一个参数都不传，agent 走原路径。
    const rawFrameStart = actionRawFrames()
      ? {
        rawFrameDir: join(framesDir(), 'raw-frames'),
        rawFrameRetainDebug: readOption(config, 'actionRetainDebugFrames', false) === true,
        // Only the manual crop is a native start option. Dynamic player boxes are
        // per-save Host decisions; without a manual crop this branch sees the window.
        rawFrameRect: readOption(config, 'captureRect', ''),
        rawFrameFps: Math.round(numberOption(readOption(config, 'actionFps', 5), 1, 10, 5)),
        rawFrameMaxW: 320,
        rawFrameKeepSec: readOption(config, 'actionRetainDebugFrames', false) === true ? 30 : 6,
      }
      : {}
    const started = await agent.start({ ...agentOptions(settings, settings.fps, 12),
      videoBoxIntervalMs: videoBoxSource() === 'off' ? 0 : videoBoxIntervalMs(),
      ...rawFrameStart })
    if (generation !== watcher.generation) return started
    if (agentState.offFrame !== null) agentState.offFrame()
    agentState.offFrame = agent.onFrame((frame) => {
      // A throw inside the frame handler must never reach the Host: an unhandled
      // rejection is fatal there, so one bad frame would take the whole app down.
      if (generation !== watcher.generation) return
      void onAgentFrame(frame).catch((error) => {
        watcher.error = error instanceof Error ? error.message : String(error)
        void appendDecision({
          t: Date.now(),
          kind: 'frame-error',
          error: String(watcher.error).slice(0, 160),
        })
      })
    })
    if (actionRawFrames() && typeof agent.onRawFrame === 'function') {
      if (agentState.offRawFrame) agentState.offRawFrame()
      agentState.offRawFrame = agent.onRawFrame((line) => {
        if (generation !== watcher.generation) return
        try { branchRuntime?.onRawFrame(line) } catch { /* 支路自身出错不能影响采样 */ }
      })
    }
    agentState.dimension = { width: started.w, height: started.h }
    watcher.runningAgent = true
    watcher.engine = settings.backend === 'wgc' ? 'wgc' : 'native'
    watcher.fps = settings.fps
    watcher.lastRatio = 0
    noteCapture(started)
    startAmbientLoop()
    return started
  }

  /**
   * 定时巡场：画面长时间不动时也要有人看一眼。
   *
   * 采样器只在画面变化时存帧，所以「静止但值得看」的画面（一张立绘、一具
   * 尸体、一行没被 OCR 读到的字）永远等不到分析。这个循环只做一件事：隔
   * `visionAmbientSec` 秒把最新那一帧交给小 VLM；它自己不会叫醒任何人。
   */
  function startAmbientLoop() {
    stopAmbientLoop()
    if (!visionAmbient() && !visionSalient()) return
    const generation = watcher.generation
    agentState.ambientTimer = setInterval(() => {
      if (!watcher.running || watcher.generation !== generation) return
      if (watcher.lastPath === '') return
      if (Date.now() - watcher.lastAmbientAt < ambientIntervalMs()) return
      // 刚带图唤醒过：那一帧模型已经看过，不必再分析一遍。
      if (watcher.lastImageWakeAt > 0 && Date.now() - watcher.lastImageWakeAt < ambientAfterWakeMs()) return
      detach(analyzeSalience({
        framePath: watcher.lastPath,
        sampledAt: watcher.lastFrameAt,
        changeKind: '',
      }), 'vision-salient')
    }, Math.max(5000, Math.min(ambientIntervalMs(), 60_000)))
    if (typeof agentState.ambientTimer.unref === 'function') agentState.ambientTimer.unref()
  }

  /** 停止巡场循环；每次重开都按新配置重建。 */
  function stopAmbientLoop() {
    if (agentState.ambientTimer !== null) {
      clearInterval(agentState.ambientTimer)
      agentState.ambientTimer = null
    }
  }

  /** Stop native sampling and detach the frame listener. */
  function stopNativeWatch() {
    previewRoute.cancel()
    captionTracker.reset()
    stopAmbientLoop()
    stopTitlePoll()
    if (agentState.offCaptureStatus) {
      agentState.offCaptureStatus()
      agentState.offCaptureStatus = null
    }
    if (agentState.offFrame !== null) {
      agentState.offFrame()
      agentState.offFrame = null
    }
    if (agentState.offRawFrame) {
      agentState.offRawFrame()
      agentState.offRawFrame = null
    }
    // The debug-ring receipt is emitted while the WGC host closes, so its
    // listener has to outlive disposeAgent(); the logged directory is what the
    // player uses to find the retained frames afterwards.
    const detachRawDebug = () => {
      if (!agentState.offRawDebug) return
      agentState.offRawDebug()
      agentState.offRawDebug = null
    }
    const agent = agentState.agent
    if (agent !== null) {
      // The WGC host process is the sampler itself; dispose stops and releases
      // it so the next start re-stages and re-spawns instead of reusing a dead
      // protocol. The BitBlt agent is kept for the life of the plugin.
      if (agentState.kind === 'wgc') void disposeAgent().finally(detachRawDebug)
      else if (watcher.runningAgent) void Promise.resolve().then(() => agent.stop()).catch(() => {}).finally(detachRawDebug)
      else detachRawDebug()
    } else detachRawDebug()
    watcher.runningAgent = false
    if (watcher.engine === 'native' || watcher.engine === 'wgc') watcher.engine = ''
  }

  // Pre-warm the capture agent so the first game_look does not pay the
  // PowerShell startup and Add-Type compile. Failure is fine: the look path falls back.
  void getAgent().catch(() => {})

  ctx.effect(() => () => {
    resetSilentReview()
    stopWatcher()
    stopNativeWatch()
    const agent = agentState.agent
    agentState.agent = null
    agentState.kind = ''
    if (agent !== null) void agent.dispose()
    resetSubtitleOcr()
    stopOcrService()
    stopAudioService()
    stopSemanticService()
  })

  ctx.systemPrompt.section({
    name: 'tool:game-companion',
    // Just after the computer-use tool guidance, before MCP servers.
    order: 3050,
    text: ({ scope, toolSet }) => {
      if (ctx.tools.get('game_look', scope, toolSet) === undefined) return ''
      const hint = String(readOption(config, 'interpreterHint', ''))
      const address = hint ? ` Address the player as ${hint}.` : ''
      const puzzleSection = puzzleMode()
        ? ' A puzzle overlay is active on top of the watch companion this session: the watch contract above still holds, and the overlay adds clue reading and hint discipline. '
          + 'Conflict resolution, in order: the player\'s own question first; then a clue worth recording; then a watch remark; then banter. One message = one sentence; '
          + 'open a puzzle sentence with ' + PUZZLE_MARKER + ', never combine it with a watch marker. When the overlay policy suppresses a watch remark, do not try to smuggle it back into the puzzle line. '
          + 'Numbers, symbols, dates, colours and directions that appear on screen are clues, not scenery; strong story facts about death, identity, rules and places also enter the text clue notebook automatically. '
          + 'Record what you find with game_clues (every observation needs an evId from game_evidence), use action=book to read the current clue notebook, and define what the clues belong to with game_puzzle. '
          + 'Track rooms and items with game_world; classify a room as story, bonus menu, easter egg, credits or debug with game_classify (a revision must carry a reason and is recorded). '
          + (puzzleDigestCache !== '' ? '\n[谜题]\n' + puzzleDigestCache + '\n' : '')
          + 'Keep three layers apart: observation (what the screen or the audio plainly shows), inference (a guess built on observations) and hypothesis (unverified). '
          + 'Never say a guess as if it were a setting. '
          + 'When the player asks for help, start one hint level below the answer and only reveal more when they ask again: '
          + 'default level is L' + puzzleHintDefault() + ' — L1 point at an object, L2 relate two clues, L3 give the reasoning method, L4 give a masked partial answer, L5 give the full answer. '
          + 'Never compute a password in your head when the pieces can be written down as clues first; if you are not sure, say which evidence you would need. '
          + 'Puzzle replies are at most ' + puzzleMaxChars() + ' characters, one to three sentences; when there is nothing worth saying, answer with just 「无」. '
          + 'Do not crack jokes during a jump scare, and never narrate the picture.'
        : ''
      return 'The player is working through a story-driven puzzle game and has given you its screen. '
        + 'The 盯屏(background watch) switch belongs to the player: never start or stop it on your own initiative, '
        + 'only when the player explicitly asks you to; while it is off, do not capture the screen, transcribe audio, or wake them. '
        + 'Call game_look when they ask what you see, when they seem stuck, or when game_watch reports an unpulled change; '
        + 'read the returned path with read_image before answering anything about the picture. '
        + 'game_events is the timeline (picture changes, on-screen text, speech, all timestamped): use lastSec for "what just happened", '
        + 'outline:true for a text-only map of a long session (no image tokens), '
        + 'and game_look with frames:N for a grid of the last few moments when one still picture is not enough. '
        + 'A frames:N sheet comes with one line per cell (cell number, clock, seconds since the first cell, how much changed, what kind of change) and the list gives the whole span, so a burst and a pause are distinguishable; '
        + 'to read one moment closely call game_look with cell:"03" instead of re-reading the whole sheet. '
        + (markedRepliesOnly()
          ? 'A watch reply worth showing on the desktop pet starts with ' + PET_MARKER + '. '
          : 'All watch replies are shown on the desktop pet. Write the reply without a fish marker. ')
        + 'A wake reply with nothing to say is just 「无」. '
        + 'Stay a hint-giver, not a walkthrough: open with what the scene shows and what it implies, ask before escalating, '
        + 'and give the concrete solution only when they ask for it directly. Never claim to have moved the mouse or pressed a key — you cannot control the game.'
        + puzzleSection
        + address
    },
  })

  ctx.tools.register({
    name: 'game_look',
    description:
      'Capture the current game frame to a PNG and return its path. Call read_image on that path to see the frame; '
      + 'a frame older than a few seconds is usually stale, so look again rather than answering from an old picture.',
    parameters: LOOK_PARAMETERS,
    output: {
      schema: LOOK_OUTPUT,
      render: (_args, value) => {
        // The zoom keeps the sheet's timeline: "cell 03, +2.5s into a 9-second
        // sheet" is what lets a follow-up sentence place the moment in time.
        const cellWhen = value.cell && typeof value.offsetSec === 'number' && value.offsetSec > 0
          ? '，相对第一格 ' + formatOffsetSeconds(value.offsetSec)
            + (Number(value.sheetSpanSec) > 0 ? '（整段 ' + formatSpanSeconds(value.sheetSpanSec) + '）' : '')
          : ''
        const header = value.cell
          ? `拼图 cell ${value.cell} 放大 → ${value.path}（${Math.round(value.bytes / 1024)} KiB${cellWhen}）`
          : `Captured "${value.window}" → ${value.path} (${value.width}x${value.height}, ${Math.round(value.bytes / 1024)} KiB)`
        const lines = [`${header}. Call read_image on that path to see it.`]
        if (value.cell) {
          lines.push('这是已保存那一格的放大：台词看得清，但别据此复述剧情，只用来确认细节。')
          if (value.readable === false) lines.push('⚠ 放大后仍然偏小（' + value.height + 'px 高），画面大可以先估，文字别硬猜。')
        }
        if (value.text) lines.push(`屏幕文字：${value.text}`)
        if (value.sheetFrames) {
          const width = value.cellWidth || (value.cols ? Math.round(1500 / value.cols) : 500)
          lines.push(`这是一张 ${value.sheetFrames} 帧拼图，按时间从旧到新排（${value.cols || 3} 列，每格约 ${width}px 宽）。`)
          if (typeof value.spanSec === 'number' && value.spanSec > 0) {
            lines.push(`整段跨度 ${formatSpanSeconds(value.spanSec)}；清单里的 +Xs 是从第一格起算的时间，用来看连续变化还是中间停过。`)
          }
          if (value.readable === false) {
            lines.push(`⚠ 每格台词只剩约 ${value.glyphPx ?? '?'}px 高，多半读不清：要文字就用 game_look cell:"NN" 放大那一格，不要照着糊图猜。`)
          } else if (typeof value.glyphPx === 'number' && value.glyphPx > 0) {
            lines.push(`台词在格子里约 ${value.glyphPx}px 高，能看清。`)
          }
          for (const line of value.manifest || []) lines.push('  ' + line)
          lines.push('要看某一格：game_look cell:"03"（默认放大台词区；full:true 看整帧）。')
        }
        const recent = value.recent || {}
        if (Array.isArray(recent.ocr) && recent.ocr.length > 0) {
          lines.push(`最近 ${recent.seconds} 秒的屏幕文字：`)
          for (const item of recent.ocr.slice(-8)) lines.push(`  [${item.clock}] ${item.band === FLASH_OCR_ENGINE ? '（DeepSeek Flash，未核对）' : item.band === 'xiaomi-ocr' ? '（小米 OCR，未核对）' : ''}${item.text}`)
        }
        if (Array.isArray(recent.speech) && recent.speech.length > 0) {
          lines.push(`最近 ${recent.seconds} 秒的语音：`)
          for (const item of recent.speech.slice(-8)) lines.push(`  [${item.clock}] ${channelLabel(item.channel)}：${item.text}`)
        }
        const motionBits = []
        if (recent.cuts) motionBits.push(`换镜 ${recent.cuts} 次`)
        if (recent.motionCount) motionBits.push(`画面变化 ${recent.motionCount} 次`)
        if (recent.overlayCount) motionBits.push(`文字变化 ${recent.overlayCount} 次`)
        if (motionBits.length > 0) lines.push(`期间${motionBits.join('、')}。`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      rememberAgent(exec)

      // Re-sending one cell of an existing sheet is not a capture: the PNG is
      // already on disk, so this also works while 盯屏 is off.
      if (typeof args.cell === 'string' && args.cell.trim() !== '') {
        const generation = watcher.generation
        const zoom = await zoomCell(args.cell, args.full === true)
        if (generation === watcher.generation) lastLookAt = Date.now()
        return {
          path: zoom.path,
          window: '拼图 cell ' + zoom.cell,
          width: zoom.width,
          height: zoom.height,
          bytes: zoom.bytes,
          cell: zoom.cell,
          readable: zoom.readable,
          offsetSec: zoom.offsetSec,
          sheetSpanSec: zoom.sheetSpanSec,
          recent: recentSummary(10),
        }
      }

      if (!watcher.running) throw new Error('盯屏未开启：请先在左侧栏打开「盯屏」开关，陪玩功能才会启动。')

      // A contact sheet answers "what just happened" with one picture and one
      // read_image call, instead of five.
      if (typeof args.frames === 'number' && args.frames >= 2) {
        const generation = watcher.generation
        const sheet = await buildSheet(args.frames)
        if (generation !== watcher.generation) throw new Error('盯屏已切换，请重试。')
        lastLookAt = Date.now()
        return {
          path: sheet.path,
          window: '最近 ' + sheet.count + ' 帧拼图',
          width: 0,
          height: 0,
          bytes: sheet.bytes,
          sheetFrames: sheet.count,
          cols: sheet.cols,
          cellWidth: sheet.cellWidth,
          cellHeight: sheet.cellHeight,
          sheetWidth: sheet.sheetWidth,
          bandPx: sheet.bandPx,
          glyphPx: sheet.glyphPx,
          readable: sheet.readable,
          manifest: sheet.manifest,
          manifestHeader: sheet.manifestHeader,
          spanSec: sheet.spanSec,
          recent: recentSummary(args.lastSec === undefined ? 15 : args.lastSec),
        }
      }

      const configuredWidth = Math.round(numberOption(readOption(config, 'maxWidth', 1280), 480, 4096, 1280))
      // 640 is plenty for faces and scenes and costs about half the image tokens;
      // hd keeps the configured width for small text. The overlay raises it only
      // for an explicit clue read (`forClue`) — the watch default stays 640.
      const uploadWidth = pickLookWidth({
        hd: args.hd === true,
        forClue: args.forClue === true,
        maxWidth: args.maxWidth,
        configuredWidth,
      })
      const target = resolveTarget(config, {
        mode: args.mode,
        windowTitle: args.windowTitle,
        processName: args.processName,
        region: args.region,
        maxWidth: uploadWidth,
      })
      const dir = framesDir()

      // A one-off override is independent: never repoint the background agent
      // or feed its pixels to the watched target's timeline/remembered clues.
      const settings = watcher.settings
      const sameTarget = !target.region && target.mode === settings?.mode
        && target.windowTitle === settings.windowTitle && target.processName === settings.processName
      const local = !watcher.runningAgent || !sameTarget
      const token = captureToken()
      const generation = watcher.generation
      let temporary = null
      try {
        const agent = local ? (temporary = new CaptureAgent()) : await getAgent()
        let started = null
        if (local) started = await agent.start({ ...agentOptions(target, 2, 12), once: true })
        if (!watcher.running || generation !== watcher.generation) throw new Error('盯屏已切换，请重试。')
        const saved = await saveFromAgent(agent, target.maxWidth, started?.sampleId,
          local ? { dimension: { width: started?.w, height: started?.h } } : null)
        if (!watcher.running || generation !== watcher.generation || (!local && !captureAccepted(saved.capture, token))) {
          throw new Error('目标已切换或不可见，请重试。')
        }
        let text = ''
        const lookOcrEngine = ocrEngine()
        if (lookOcrEngine !== 'off') {
          try {
            const ocr = await ocrFrameText(agent, saved.capture.sampleId, { local, token })
            const matching = ocr.capture?.sampleId === saved.capture.sampleId
            if (matching && (!ocr.current || ocr.current()) && !hasClueHostChrome(ocr.lines)) {
              if (!local && captureAccepted(ocr.capture, token)) {
                const forRecord = ocrEngine() === 'windows' ? windowsDialogueLines(ocr.lines) : ocr.lines
                // The OCR input and delivered PNG share a sample, even when the
                // OCR band and configured view crop cover different regions.
                text = forRecord.filter((line) => !isHostUi(line.text) && !isNoiseLine(line.text)).map((line) => line.text).slice(0, 24).join(' / ').slice(0, 600)
              } else if (local) {
                text = ocr.lines.filter((line) => !isHostUi(line.text) && !isNoiseLine(line.text)).map((line) => line.text).slice(0, 24).join(' / ').slice(0, 600)
              }
            }
          } catch (error) {
            watcher.error = error instanceof Error ? error.message : String(error)
          }
        }
        if (!watcher.running || generation !== watcher.generation || (!local && !captureAccepted(saved.capture, token))) {
          throw new Error('目标已切换或不可见，请重试。')
        }
        const clueReceipt = args.forClue === true && !local && canUseObservedMemory()
          ? await clueLookReceipt(saved.path, isGeneratedOcr(lookOcrEngine) ? '' : text) : {}
        if (clueReceipt.textNote) text = text ? text + '\n' + clueReceipt.textNote : clueReceipt.textNote
        if (sameTarget && generation === watcher.generation) lastLookAt = Date.now()
        return {
          path: saved.path,
          window: saved.capture.title || (target.region ? '(region)' : '(full desktop)'),
          width: saved.width,
          height: saved.height,
          bytes: saved.bytes,
          text,
          recent: sameTarget ? recentSummary(10) : {},
          ...clueReceipt,
        }
      } catch (error) {
        watcher.error = error instanceof Error ? error.message : String(error)
      } finally {
        if (temporary) await temporary.dispose()
      }
      if (!watcher.running || generation !== watcher.generation) throw new Error('盯屏已切换，请重试。')

      if (target.mode === 'window' && !target.region && !local) throw new Error('目标窗口采集失败：没读到可用像素，请确认窗口还在同一块显示器上。')
      const payload = await captureFrame({
        mode: 'capture',
        target: target.mode,
        windowTitle: target.windowTitle,
        processName: target.processName,
        region: target.region,
        maxWidth: target.maxWidth,
        outDir: dir,
      })
      if (payload.captureStatus === 'blocked') throw new Error('目标窗口采集失败（' + payload.captureReason + '）。')
      if (!watcher.running || generation !== watcher.generation) throw new Error('盯屏已切换，请重试。')
      await pruneFrames(dir, keepFrames(), { pin: (path) => watcher.pinnedFrames.has(path) })
      if (sameTarget && generation === watcher.generation) lastLookAt = Date.now()
      return {
        path: payload.path,
        window: payload.window,
        width: payload.output.width,
        height: payload.output.height,
        bytes: payload.bytes,
        recent: recentSummary(10),
      }
    },
  })

  /** Watch state snapshot shared by the tool, the sidebar switch, and HTTP. */
  /** Overlay state for status output; empty while the extension is off. */
  function overlayState() {
    if (!puzzleMode()) return {}
    return {
      overlay: {
        wakePolicy: puzzleWakePolicy(),
        banterPolicy: puzzleBanterPolicy(),
        ocrPriority: puzzleOcrPriority(),
        shareQuota: puzzleShareQuota(),
        promptBudget: puzzlePromptBudget(),
        scareReaction: puzzleScareReaction(),
        ocrOwner: watcher.ocrOwner,
        suppressed: watcher.puzzle.suppressed,
        pendingNotice: watcher.puzzle.pendingNotice !== null,
        lastPlayerAskAgeSeconds: watcher.puzzle.lastPlayerAskAt === 0 ? null : Math.round((Date.now() - watcher.puzzle.lastPlayerAskAt) / 1000),
      },
    }
  }

  let probeGaps = []
  function noteProbe(at) {
    if (watcher.lastTickAt > 0 && at > watcher.lastTickAt) {
      probeGaps.push(at - watcher.lastTickAt)
      if (probeGaps.length > 128) probeGaps.shift()
    }
    watcher.lastTickAt = at
  }
  function probeCadence() {
    const comparison = cadenceComparison({ intervalMs: watcher.settings?.intervalMs, agentFps: watcher.settings?.fps })
    const ordered = [...probeGaps].sort((a, b) => a - b)
    const medianMs = ordered.length ? ordered[Math.floor(ordered.length / 2)] : null
    return { medianMs, samples: ordered.length, ...(medianMs === null ? {} : { hz: Math.round(100000 / medianMs) / 100 }), comparison }
  }
  function watchState() {
    const target = watcher.settings === null ? resolveTarget(config) : watcher.settings
    const lastChangeAge = ageMs(watcher.lastChangeAt)
    return {
      running: watcher.running,
      mode: target.mode,
      windowTitle: target.windowTitle || '',
      actualWindowTitle: captureScope.snapshot().title || '',
      capture: captureScope.snapshot(),
      memoryIdentity: memoryIdentity(),
      processName: target.processName || '',
      samples: watcher.samples,
      changes: watcher.changes,
      /** Scene cuts since the switch was turned on, plus what the last change was. */
      cuts: watcher.cuts,
      lastKind: watcher.lastKind,
      engine: watcher.engine,
      audioRunning: watcher.audioRunning,
      // The routing line says which source each channel actually got, including
      // the `alias(desktop)` fallback when no virtual cable exists (A2).
      ...(watcher.audioRouting === null ? {} : { audioRouting: watcher.audioRouting }),
      notifies: watcher.notifyCount,
      inbound: inboxDepth(),
      pet: {
        backend: petBackendKind(),
        said: watcher.petSaid,
        ...(watcher.petError ? { error: watcher.petError } : {}),
        ...(petBackendKind() === 'off' ? {} : { delivery: petDeliverySummary() }),
        ...(petBackendKind() === 'standalone' ? { health: petHealthSummary() } : {}),
      },
      banter: {
        mode: banterMode(),
        count: watcher.banterCount,
        trigger: banterTrigger(),
        customPrompt: useCustomBanterPrompt() && banterPrompt() !== '',
      },
      ...(lastChangeAge === null ? {} : { lastChangeAgeSeconds: Math.round(lastChangeAge / 1000) }),
      // 两条影子支路的运行状态：off 的两条分支不上报，免得每次状态都长出一段空壳。
      ...(actionMode() === 'off' && musicMode() === 'off' ? {} : { branches: branchRuntime ? { ...branchRuntime.snapshot(), settings: branchRuntime.settings() } : { running: false, action: { state: 'off' }, music: { state: 'off' } } }),
      ...overlayState(),
      ...(watcher.error ? { error: watcher.error } : {}),
    }
  }

  /**
   * One pass over the live pipeline: sampler → saved frames → OCR → audio → ASR.
   *
   * None of this is visible from the browser, so the verdicts are computed here
   * and the configuration page only prints them. Every step is wrapped: a broken
   * link must show up as that row's failure, not as an exception for the page.
   */
  let ocrAttempts = 0
  let watchStartAt = 0
  let visionBaseline = { ...VISION_STATS_EMPTY }
  const channelStates = () => ({
    frames: resultState({ attempted: watcher.samples > 0, hasResult: watcher.frames.length > 0,
      reason: samplingStatus()?.limited ? 'frame-limit' : watcher.samples === 0 ? 'no-probe' : watcher.frames.length ? '' : 'no-saved-frame' }),
    ocr: resultState({ attempted: ocrAttempts > 0, hasResult: watcher.textEvents.length > 0,
      reason: watcher.ocrError || (ocrEngine() === 'off' ? 'disabled' : ocrAttempts === 0 ? 'no-ocr-attempt' : watcher.textEvents.length ? '' : 'no-accepted-text') }),
    audio: resultState({ attempted: watcher.audioRunning || Boolean(watcher.audioError), hasResult: watcher.audioEvents.length > 0,
      reason: watcher.audioError || (!audioConfigured() ? 'disabled' : watcher.audioRunning ? '' : 'not-running') }),
    speech: resultState({ attempted: watcher.asrNextId > 0 || watcher.dshSpeechRecent.length > 0,
      hasResult: (watcher.queue?.read({ limit: 200 }).events ?? []).some((event) => event.kind === 'speech'),
      reason: asrEngine() === '' ? 'disabled' : !observedAudioTrusted() ? 'untrusted-source' : watcher.asrNextId === 0 ? 'no-result-receipt' : '' }),
    vision: resultState({ attempted: watcher.visionStats.calls > visionBaseline.calls, hasResult: watcher.visionStats.ok > visionBaseline.ok,
      reason: watcher.visionStats.lastError || (watcher.visionStats.skipped ? 'skipped' : '') }),
  })
  async function collectSelfCheck() {
    const now = Date.now()
    const checks = []
    const push = (id, title, status, detail) => checks.push({ id, title, status, detail })
    const ago = (at) => (typeof at === 'number' && at > 0 ? Math.max(0, Math.round((now - at) / 1000)) + ' 秒前' : '—')

    // 1. Sampler: the switch everything else rides on.
    if (!watcher.running) {
      push('watch', '盯屏', 'fail', '左侧栏「盯屏」没开，采样、OCR、音频都不会启动。')
    } else {
      const interval = Math.round(numberOption(readOption(config, 'intervalMs', 1500), 500, 60000, 1500))
      const tickAge = watcher.lastTickAt > 0 ? now - watcher.lastTickAt : null
      const stalled = tickAge !== null && tickAge > Math.max(8000, interval * 4)
      push('watch', '盯屏', stalled ? 'warn' : 'ok',
        `${watcher.samples} 次采样 · ${watcher.changes} 次变化 · 最近一次 ${ago(watcher.lastTickAt)}`)
    }

    if (watcher.running) {
      const actual = captureScope.snapshot()
      push('target', '采集目标', actual.status === 'ok' ? 'ok' : 'warn',
        actual.status === 'ok' ? (actual.title || '显式全屏') + ' · ' + actual.source
          : '采集失败：' + (actual.reason || '来源未确认') + '。下一次采样会自动重试。')
      const identity = memoryIdentity()
      push('memory-source', '记忆分区', identity.space ? 'ok' : 'warn', identity.space || '未绑定：屏幕模式需手填空间，窗口模式需确认来源。')
    }

    // 2. Frames: sampling can run without ever saving one (a still screen).
    if (!watcher.running) {
      push('frames', '画面帧', 'off', '盯屏关闭，没有截图。')
    } else if (!captureValid()) {
      push('frames', '画面帧', 'warn', '采集来源未确认，没有可用画面。')
    } else if (watcher.lastPath === '') {
      push('frames', '画面帧', 'warn', '还在采样，但一帧都还没保存：画面一直没动，或变化阈值太高。')
    } else {
      let age = null
      try {
        const info = await stat(watcher.lastPath)
        age = now - info.mtimeMs
      } catch { /* file rotated away; the path is still evidence it once worked */ }
      push('frames', '画面帧', age === null || age > 120000 ? 'warn' : 'ok',
        age === null ? '曾保存一帧，但文件目前不可读（可能已轮转）' : `最近一帧 ${Math.round(age / 1000)} 秒前保存`)
    }

    // 3. OCR: engine configured, and did text actually come out?
    const engine = ocrEngine()
    const engineLabel = engine === 'rapidocr' ? `RapidOCR · ${ocrQuality() === 'high' ? '高精度' : '标准'} · CPU`
      : engine === 'xiaomi-ocr' ? `Xiaomi-OCR-0 · 本地 Ollama :${xiaomiOcrPort()}`
        : engine === FLASH_OCR_ENGINE ? 'DeepSeek Flash · 云端字幕识别' : engine
    const pending = watcher.running && (configuredOcrEngine() !== engine
      || (engine === 'rapidocr' && ocrQuality() !== configuredOcrQuality())
      || (engine === 'xiaomi-ocr' && xiaomiOcrPort() !== configuredXiaomiOcrPort()))
    const qualityPending = pending ? '（已保存新设置，重新开启盯屏后生效）' : ''
    let ocrCheck = ''
    if (engine === 'xiaomi-ocr') {
      try { await createXiaomiOcr({ port: xiaomiOcrPort() }).probe() }
      catch (error) { ocrCheck = `${error instanceof Error ? error.message : String(error)}；请启动 Ollama 并安装 Xiaomi-OCR-0。` }
    } else if (engine === FLASH_OCR_ENGINE) {
      if (!await hasDeepSeekCloudKey(ctx)) ocrCheck = `${DEEPSEEK_KEY_HELP} 自检不会上传素材。`
      else if (captureValid() && !flashSubtitleCrop(bandOptions(), captureScope.snapshot())) ocrCheck = '字幕裁剪无效或过大；不会上传整帧，请调整字幕区域。'
    }
    if (engine === 'off') {
      push('ocr', '画面文字（OCR）', 'off', `没有启用：屏幕上的字不会进时间线。${qualityPending}`)
    } else if (ocrCheck) {
      push('ocr', '画面文字（OCR）', 'fail', `${engineLabel}：${ocrCheck}${qualityPending}`)
    } else if (!watcher.running) {
      push('ocr', '画面文字（OCR）', 'off', `引擎 ${engineLabel}，盯屏关闭时不做识别。`)
    } else {
      const last = watcher.textEvents.length > 0 ? watcher.textEvents[watcher.textEvents.length - 1] : null
      const textAge = last && typeof last.at === 'number' ? now - last.at : null
      const issue = watcher.ocrError || (engine === 'rapidocr' ? ocrService.lastError : '')
      if (issue) {
        push('ocr', '画面文字（OCR）', 'fail', `引擎 ${engineLabel} 报错：${issue}${qualityPending}`)
      } else if (textAge === null) {
        const awaiting = engine === FLASH_OCR_ENGINE && flashOcr.busy ? '云端字幕识别中'
          : (engine === 'rapidocr' && !ocrService.run?.isReady) || (engine === 'xiaomi-ocr' && xiaomiOcrRequest)
            ? '等待首次识别或正在加载模型' : '还没读到过文字（画面里可能确实没有字）'
        push('ocr', '画面文字（OCR）', 'warn', `引擎 ${engineLabel} · ${awaiting}${qualityPending}。`)
      } else {
        push('ocr', '画面文字（OCR）', textAge > 180000 ? 'warn' : 'ok',
          `引擎 ${engineLabel}${qualityPending} · 累计 ${watcher.textEvents.length} 条 · 最近一条 ${Math.round(textAge / 1000)} 秒前：`
          + (watcher.lastText ? watcher.lastText.slice(0, 24) : '（空）'))
      }
    }

    // 4. Audio capture: the sidecar is the only witness of the device.
    const source = watcher.audioRouting?.line || '未选择可用音源'
    if (!audioConfigured()) {
      push('audio', '系统声音', 'off', '音频输入关闭：听不到游戏的音乐和配音。')
    } else if (!watcher.running) {
      push('audio', '系统声音', 'off', '盯屏关闭时音频通道不起。')
    } else {
      let health = null
      let healthError = ''
      try {
        await ensureAudioService()
        const response = await fetch(`${audioUrl()}/health`, { signal: AbortSignal.timeout(4000) })
        health = await response.json()
      } catch (error) {
        healthError = error instanceof Error ? error.message : String(error)
      }
      if (health === null) {
        push('audio', '系统声音', 'fail', `音频服务没起来：${healthError}`)
      } else if (!health.running) {
        push('audio', '系统声音', 'fail', `选了音源 ${source}，但服务没有在采集。${health.error ? '（' + health.error + '）' : ''}`)
      } else {
        const device = watcher.audioRouting?.line || '未知设备'
        push('audio', '系统声音', 'ok', `采集中 · ${device}`)
      }
    }

    // 5. ASR: running, loaded, and did a single line come out?
    const asr = asrEngine()
    const qwenIssue = asr === ASR_ENGINE_QWEN ? await qwenInstallIssue(asrConfig().model) : ''
    if (asr === '') {
      push('asr', '语音转写（ASR）', 'off', '没有启用转写：只有响度和声音事件，没有台词。')
    } else if (qwenIssue) {
      push('asr', '语音转写（ASR）', 'fail', qwenIssue)
    } else if (isCloudAsrEngine(asr)) {
      const qwen = asr === ASR_ENGINE_QWEN_CLOUD
      const configured = qwen ? await hasQwenCloudKey(ctx, asrQwenCloudApiKey()) : await hasDeepSeekCloudKey(ctx)
      const keyHelp = qwen
        ? '千问云 ASR 需要千问AI平台 API Key：请在 platform.qianwenai.com 控制台获取后保存到 DSH 凭据库，或设置 DASHSCOPE_API_KEY 环境变量。'
        : DEEPSEEK_KEY_HELP
      const label = qwen ? `千问云 ASR（${asrQwenCloudModel()}）` : 'DeepSeek 云端 ASR'
      const received = watcher.dshSpeechRecent.length > 0
      push('asr', '语音转写（ASR）', !configured ? 'fail' : !watcher.running ? 'off'
        : watcher.audioError ? 'fail' : received ? 'ok' : 'warn',
      !configured ? keyHelp : !watcher.running ? `${label} 已选，盯屏关闭时不上传。`
        : watcher.audioError || (received ? `${label} 已收到转写。`
          : cloudAsrStarted ? '等待语音分段及云端转写；仅确认本机配置，尚未验证云端响应。'
            : '云端转写未启动：请选择音源，并重新开关盯屏。'))
    } else if (!watcher.running) {
      push('asr', '语音转写（ASR）', 'off', `引擎 ${asr}，盯屏关闭时不做转写。`)
    } else if (asr === ASR_ENGINE_DSH && speechToTextService() === null) {
      push('asr', '语音转写（ASR）', 'fail',
        'dsh-speech 需要官方「语音输入」bundle：在插件页启用它，并等 SenseVoice 模型下载完成。')
    } else {
      let status = null
      let statusError = ''
      try {
        await ensureAudioService()
        const response = await fetch(`${audioUrl()}/asr/status`, { signal: AbortSignal.timeout(5000) })
        status = await response.json()
      } catch (error) {
        statusError = error instanceof Error ? error.message : String(error)
      }
      if (status === null) {
        push('asr', '语音转写（ASR）', 'fail', `转写服务没起来：${statusError}`)
      } else if (status.error) {
        push('asr', '语音转写（ASR）', 'fail', `报错：${status.error}`)
      } else if (!status.running) {
        push('asr', '语音转写（ASR）', 'fail', watcher.audioError || `引擎 ${asr} 没有在运行。`)
      } else if (status.loading) {
        push('asr', '语音转写（ASR）', 'warn', `模型加载中（${status.engine} · ${status.device}），加载完才有结果。`)
      } else if (!(status.transcribed > 0)) {
        push('asr', '语音转写（ASR）', 'warn',
          `${status.engine} 就绪（${status.device} · ${status.vad}），但还没转出过一句：可能一直没人说话。`)
      } else if (status.deferred) {
        // dsh-speech: the sidecar only cuts and parks WAVs; the Host transcribes.
        push('asr', '语音转写（ASR）', 'ok',
          `${status.engine} · ${status.device} · 已切 ${status.transcribed} 段交由 DSH SenseVoice`
          + (speechToTextService() !== null ? ' · 服务在线' : ' · 服务未启用'))
      } else {
        push('asr', '语音转写（ASR）', 'ok',
          `${status.engine} · ${status.device} · ${status.vad} · 已转 ${status.transcribed} 句`
          + (status.lastMs ? ` · 最近一句 ${status.lastMs}ms` : ''))
      }
    }

    // 5b. 语义记忆：配置开着但服务没起来，必须看起来像故障，而不是像关着。
    const semantic = semanticState()
    if (!semantic.enabled) {
      push('semantic', '语义记忆', 'off', '关着：不做相似句去重与回忆。')
    } else if (semantic.ready) {
      push('semantic', '语义记忆', 'ok', '就绪 · 127.0.0.1:' + semanticServicePort()
        + ' · 去重 ' + (semanticDedup() ? '开' : '关')
        + ' · 回忆 ' + (semanticRecall() ? '开' : '关')
        + (semantic.shadow ? ' · 影子运行（只记录）' : ''))
    } else if (semantic.reason === 'no-model') {
      push('semantic', '语义记忆', 'warn', '服务起来了但没有模型：设 semanticModelPath，或换一份带模型的安装。')
    } else if (semantic.retryInMs > 0) {
      // A failed start is no longer final, so it must not read as "this match
      // will not de-dupe" — say that a retry is already scheduled.
      push('semantic', '语义记忆', 'warn', '服务还没就绪（第 ' + semantic.attempts + ' 次尝试），'
        + Math.ceil(semantic.retryInMs / 1000) + ' 秒后自动重试'
        + (semantic.error ? '：' + semantic.error : '') + '。')
    } else if (semantic.attempts === 0 && semantic.reason === '') {
      // Nothing has tried yet — the sidecar starts with the next 盯屏. Reporting
      // that as a failure made an idle session look broken.
      push('semantic', '语义记忆', 'warn', '还没启动：开盯屏时会预热侧车，第一次去重前也会再试一次。')
    } else {
      push('semantic', '语义记忆', 'fail', '配置已开，服务没就绪（' + fallbackLine(semantic.reason || 'unavailable') + '）'
        + (semantic.error ? '：' + semantic.error : '') + '。这一局不会去重、不会回忆。')
    }

    // 6. Small VLM: the switch, the local daemon and the model behind it.
    const vision = visionConfig()
    if (!vision.enabled) {
      push('vision', '小 VLM 描述', 'off', '没有启用：画面没有文字时不会补描述。')
    } else {
      const probe = await probeOllamaModel({ model: vision.model, port: vision.port, signal: AbortSignal.timeout(3000) })
      const recent = watcher.lastCaptionAt > 0
        ? ` · 最近一次描述 ${ago(watcher.lastCaptionAt)}`
        : ''
      const failed = watcher.lastCaptionReason ? ` · 最近一次失败：${fallbackLine(watcher.lastCaptionReason)}` : ''
      // 调用与成功的分母分开报：129 次调用 0 条描述是上一轮的真实事故，
      // 只写「最近一次描述 无」会让人误判成「从没调用过」。
      const counted = watcher.visionStats.calls > 0 || watcher.visionStats.skipped > 0
        ? ` · 调用 ${watcher.visionStats.calls} / 成功 ${watcher.visionStats.ok} / 超时 ${watcher.visionStats.timeout} / 跳过 ${watcher.visionStats.skipped}`
        : ''
      if (probe.ok) {
        push('vision', '小 VLM 描述', recent === '' ? 'warn' : 'ok',
          `${vision.model} 可用 · 127.0.0.1:${vision.port} · 每 10 分钟 ≤${vision.maxPer10Min} 次 · 超时 ${vision.timeoutMs}ms`
          + (recent === '' ? ' · 还没生成过描述（需要一次没有文字的唤醒）' : recent) + counted + failed)
      } else if (probe.reason === 'offline') {
        push('vision', '小 VLM 描述', 'fail',
          `Ollama 没在 127.0.0.1:${vision.port} 上运行：先启动 Ollama，再确认模型 ${vision.model || '(未填)'} 已下载。`)
      } else if (probe.reason === 'no-model' || probe.reason === 'missing-model') {
        push('vision', '小 VLM 描述', 'fail',
          `Ollama 里没有 ${vision.model || '(未填模型)'}：先执行 ollama pull ${vision.model || '<模型>'}。`)
      } else if (probe.reason === 'not-vision') {
        push('vision', '小 VLM 描述', 'fail', `${vision.model} 不支持看图：换一个视觉模型。`)
      } else if (probe.reason === 'nonlocal-model') {
        push('vision', '小 VLM 描述', 'fail', `${vision.model} 是远程/云端模型，插件只允许本机模型。`)
      } else if (probe.reason === 'timeout') {
        push('vision', '小 VLM 描述', 'warn', `Ollama 在 127.0.0.1:${vision.port} 响应太慢，可能在加载模型。`)
      } else {
        push('vision', '小 VLM 描述', 'warn', `无法确认模型状态（${probe.reason}）。`)
      }
    }

    const bad = checks.filter((check) => check.status === 'fail').length
    const warn = checks.filter((check) => check.status === 'warn').length
    const summary = bad > 0
      ? `${bad} 项不通${warn > 0 ? `，${warn} 项要注意` : ''}`
      : warn > 0 ? `都通了，${warn} 项要注意` : '整条链路正常'
    const states = channelStates()
    for (const check of checks) {
      const state = states[check.id === 'asr' ? 'speech' : check.id]
      if (state) {
        check.result = state
        check.detail = state.label + ' · ' + check.detail
      }
    }
    return { at: new Date().toISOString(), running: watcher.running, summary, checks }
  }
  /**
   * The master switch: 盯屏开启 starts sampling (native engine, PowerShell
   * fallback) and, when an audio source is configured, the audio channel with
   * it. Every other capability (OCR text events, ASR, change notices) rides on
   * this sampler, so switching it off effectively parks the companion.
   */
  async function startWatching(overrides = {}) {
    resetSilentReview()
    resetSubtitleOcr()
    stopWatcher()
    stopNativeWatch()
    cancelWatchSegment('watch-restarted')
    const target = resolveTarget(config, {
      mode: overrides.mode,
      windowTitle: overrides.windowTitle,
      processName: overrides.processName,
    })
    watcher.settings = {
      mode: target.mode,
      backend: target.backend,
      windowTitle: target.windowTitle,
      processName: target.processName,
      region: target.region,
      intervalMs: Math.round(numberOption(readOption(config, 'intervalMs', 1500), 500, 60000, 1500)),
      fps: fpsOption(),
      changeThreshold: typeof overrides.threshold === 'number' && Number.isFinite(overrides.threshold)
        ? Math.min(1, Math.max(0.001, overrides.threshold))
        : numberOption(readOption(config, 'changeThreshold', 0.03), 0.001, 1, 0.03),
      // Snapshot for diagnostics only: the two gates read minGapMs() live, so an
      // edit in the settings page applies without restarting 盯屏.
      minGapMs: minGapMs(),
      maxWidth: target.maxWidth,
      asrEngine: asrEngine(),
      ocrQuality: configuredOcrQuality(),
      ocrEngine: configuredOcrEngine(),
      ocrXiaomiPort: configuredXiaomiOcrPort(),
    }
    watcher.ocrError = ''
    agentState.title = ''
    videoPartitionFrozen = ''
    watcher.samples = 0
    watcher.changes = 0
    watcher.lastChangeAt = 0
    watcher.lastFrameAt = 0
    watcher.lastCells = null
    watcher.cells2 = null
    watcher.lastPath = ''
    watcher.lastCaptionAt = 0
    watcher.lastCaptionReason = ''
    watcher.lastKind = ''
    watcher.cuts = 0
    watcher.lastEventAt = 0
    watcher.lastMotion = null
    watcher.lastSheet = null
    watcher.frames = []
    watcher.pinnedFrames = new Map()
    watcher.error = ''
    watcher.lastTickAt = 0
    probeGaps = []
    const sampling = samplingConfig()
    onlineSampler = sampling.onlineSampling ? createOnlineSampler({ units: sampling.sampleChangeUnits,
      maxGapMs: sampling.sampleMaxGapMs, frameLimit: sampling.sampleFrameLimit }) : null
    samplingLimitLogged = false
    noiseFloor.reset()
    watcher.textEvents = []
    watcher.lastText = ''
    watcher.notifyAt = 0
    watcher.dataNoticeAt = 0
    watcher.notifySkipped = 0
    watcher.wakeImages = 0
    watcher.lastImageWakeAt = 0
    watcher.lastWakeAt = 0
    // 主动唤醒的挂起计时器：停表时一并取消，否则停表六秒后还会冒出一句。
    for (const timer of watcher.heldWakes.values()) clearTimeout(timer)
    watcher.heldWakes.clear()
    watcher.salientHoldUntil = 0
    watcher.salientSaidFrame = ''
    watcher.lastAmbientFrame = ''
    watcher.lastDensity = null
    salientGate.reset()
    watcher.endingSeenAt = 0
    watcher.lastEndingWakeAt = 0
    watcher.lastEndingMarker = ''
    watcher.wrapUpPending = false
    watcher.wrapUpSent = false
    watcher.lastWakeScreen = ''
    watcher.lastWakeScreenAt = 0
    resetTextWakeState()
    watcher.recentScreenLines = []
    watcher.petSaid = 0
    watcher.petLastText = ''
    watcher.lastIdleAnimAt = 0
    watcher.petError = ''
    watcher.linesSinceBanter = 0
    watcher.lastBanterAt = 0
    watcher.banterCount = 0
    watcher.recentBanter.length = 0
    watcher.scene = { kind: 'dialogue', state: 'narrative', until: 0, reason: '' }
    watcher.segmentSeq = 0
    watcher.petSpeakBackoffUntil = 0
    watcher.lastPetSpeakAt = 0
    resetPetDelivery()
    watcher.peakMotion = 0
    resetVaultForSession()
    // A new session starts with no candidate nouns: the previous game's cast must
    // not leak into this one's list.
    nounTracker.reset()
    // Same for puzzle state: a fresh switch-on means a fresh game (or a fresh
    // attempt), and stale clues are worse than no clues.
    watcher.puzzle = {
      clues: [],
      clueSeq: 0,
      lastClueAt: 0,
      lastNoticeAt: 0,
      scareUntil: 0,
      scareReason: '',
      lastScareReactionAt: 0,
      scareReactionPending: false,
      scareReactionSeq: 0,
      lastConfirmedScareAt: 0,
      lastConfirmedScareReason: '',
      lastNarrativeClueAt: 0,
      tension: 0,
      lastScanAt: 0,
      scanBusy: false,
      lastScanError: '',
      suppressed: 0,
      pendingNotice: null,
      lastNoticeSentAt: 0,
      lastPlayerAskAt: 0,
      lastPlayerAskId: '',
      lastPuzzleChangeAt: 0,
      lastPuzzleChangeSource: null,
      seenClues: new Map(),
    }
    // Evidence belongs to the session, not the plugin: a new switch-on starts a
    // fresh ring (ids keep counting so an old id can never resolve to a new frame).
    evidence = createEvidenceStore({ capacity: puzzleEvidenceKeep() })
    clueEvidenceScope = randomUUID()
    watcher.notifyCount = 0
    watcher.notifyWindowStart = 0
    watcher.notifyMisses = 0
    watcher.notifyExhausted = false
    watcher.lastAgentCallAt = 0
    lastLookAt = 0
    strictLookState = 'no-data'
    watchRecord = createWatchRecord()
    lastRecordedAt = 0
    watcher.ocrBusy = false
    watcher.ocrOwner = null
    // A fresh session starts a fresh timeline; cursors from the previous run
    // would point at ids that no longer exist. Capacity is re-read here, so a
    // changed eventCapacity takes effect the next time 盯屏 is switched on.
    watcher.queue = createEventQueue({ capacity: eventCapacity() })
    watcher.seenLines = new Map()
    watcher.repeatCounts = new Map()
    watcher.mutedRepeats = new Set()
    watcher.ocrBands = []
    void cleanupOcrBands()
    // A new switch-on is a new frame-OCR session: no baseline picture may be
    // inherited from a different crop, and the presence tracker starts empty.
    resetOcrFrameState('start')
    // A fresh session should not inherit a bubble that was still waiting when the
    // last one was switched off.
    petQueueFor().clear()
    if (petTimer !== null) {
      clearTimeout(petTimer)
      petTimer = null
    }
    watcher.generation += 1
    captureScope.reset(watcher.settings.mode, watcher.settings.backend)
    resetVideoBox()
    captureLogKey = ''
    agentState.title = ''
    videoPartitionFrozen = ''
    agentState.hwnd = 0
    agentState.pid = 0
    factTracker.clear()
    hudAnchor = null
    activeDelivery = null
    companionTurnToken = null
    pendingDeliveries.clear()
    scareGate.reset()
    sceneEvidence.reset()
    puzzleScope.reset()
    segmentTracker.reset()
    visualEvents.reset()
    cast.reset()
    factsReadyAt = 0
    watcher.running = true
    watchStartAt = Date.now()
    resetConsolidateSession()
    ocrAttempts = 0
    visionBaseline = { ...watcher.visionStats }
    // Pay the model load now, not inside the first wake.
    warmVisionModel()
    // The embedding sidecar is not pre-warmed by the vision path: its first
    // start pays the Python + onnxruntime import, and waiting for the first
    // dedup call to discover that is how the feature used to die on boot.
    if (semanticEnabled() && semanticService.disabledReason === '') void ensureSemanticService()
    // The settings this session runs with, written once at the switch: a debrief
    // can then explain behaviour (echo, density, capture) instead of guessing.
    const startedSnapshot = configSnapshot()
    const startedWarning = captureWarning()
    void appendDecision({
      t: Date.now(),
      kind: 'config',
      source: 'watch-start',
      values: { ...startedSnapshot, ...sampling },
      ...(startedWarning === '' ? {} : { warning: startedWarning }),
    })
    // captureRect keeps its measurement reference across a stop/start: the
    // configured numbers did not change, and a pixel rect is rescaled from that
    // reference rather than re-anchored to whatever size the window has now.
    // Only a config edit invalidates it (see the config watcher).
    puzzleLoaded = false
    const generation = watcher.generation
    // WGC is gated on the helper probe, not on hope. A backend set from the tool
    // while the component is missing fails loudly instead of silently falling
    // back to BitBlt, which would let provenance claim a source that did not
    // produce the pixels.
    const wgcGate = watcher.settings.backend === 'wgc' ? probeWgcCapability() : null
    const wgcBlocked = wgcGate !== null && wgcGate.available !== true
    if (wgcBlocked) {
      watcher.error = '指定窗口（WGC）不可用：' + wgcGate.reason
      noteCapture({ captureStatus: 'error', captureReason: 'wgc_unavailable', sourceMode: 'window' })
    }
    try {
      if (target.mode === 'screen' && readOption(config, 'screenProbeAgent', true) !== true) {
        watcher.engine = 'powershell'
        watcher.fps = 0
        armSamplerLoop()
      } else if (!wgcBlocked) await startNativeWatch(watcher.settings)
    } catch (error) {
      watcher.runningAgent = false
      watcher.engine = watcher.settings.mode === 'screen' ? 'powershell' : ''
      watcher.fps = 0
      watcher.error = error instanceof Error ? error.message : String(error)
      if (watcher.settings.mode === 'screen') armSamplerLoop()
      else noteCapture({
        captureStatus: 'error',
        // WGC never falls back to BitBlt: a failed start is reported as the
        // requested backend being unavailable, with the reason in watcher.error.
        captureReason: watcher.settings.backend === 'wgc' ? 'wgc_unavailable' : 'native_unavailable',
        sourceMode: 'window',
      })
    }
    if (!watcher.running || generation !== watcher.generation) return watchState()
    await loadVideoHotwords()
    if (!watcher.running || generation !== watcher.generation) return watchState()
    if (audioConfigured()) {
      try {
        await startAudioCapture()
      } catch (error) {
        watcher.audioError = error instanceof Error ? error.message : String(error)
      }
    }
    // 两条影子支路：两档都 off 时这里什么都不做，连模块都不会被导入。
    if (watcher.running && generation === watcher.generation) {
      try {
        await startShadowBranches()
      } catch (error) {
        watcher.error = '影子支路启动失败：' + (error instanceof Error ? error.message : String(error))
        void appendDecision({ t: Date.now(), kind: 'branch-state', branch: 'both', state: 'failed', error: String(watcher.error).slice(0, 180) })
      }
    }
    // Puzzle mode adds a slow scan channel on top of the change-driven sampler:
    // a number painted on a wall is a clue even when nothing moves. The clue and
    // puzzle tables are loaded first, so the scan can merge into them; the answer
    // vault starts empty because its plaintext only ever lives in this process.
    if (captureValid() && !puzzleLoaded) await queuePuzzleLoad()
    if (watcher.running && generation === watcher.generation) armPuzzleScan(1000)
    // Frame mode 'change' also needs a clock: a static screen must still be read
    // whole once in a while, which no change event would ever request.
    if (watcher.running && generation === watcher.generation) armOcrFrameSweep(1000)
    if (watcher.running && generation === watcher.generation) startStandaloneLease()
    return watchState()
  }

  /** The master switch, off side: stop sampling, audio, and speech. */
  async function stopWatching() {
    // The run is about to stop being current: fold what the recap does not cover
    // while the space and the provider route are still known.
    void flushConsolidation(memorySpace(), 'exit')
    resetSilentReview()
    resetCloudAsr()
    resetSubtitleOcr()
    void appendDecision({ t: Date.now(), kind: 'observation-status', channels: channelStates() })
    void cancelStandaloneStream('watch-stop')
    // The probe timer stops with the lease; the cached verdict must not outlive
    // the session and gate the first line of the next one.
    resetPetAvailability()
    stopPuzzleScan()
    stopOcrFrameSweep()
    stopNoticeQueue()
    stopSolverSidecar()
    await stopShadowBranches('watch-stopped')
    stopNativeWatch()
    stopWatcher()
    const audioStopped = stopAudioCapture()
    captureScope.reset()
    resetVideoBox()
    await stopOcrService()
    await audioStopped.catch(() => {})
    // 关就是真的关：把音频/转写服务进程也一起收掉，后台不留任何采集通道。
    stopAudioService()
    watcher.audioRunning = false
    watcher.audioEvents = []
    watcher.lastAudioTag = ''
    watcher.asrNextId = 0
    watcher.dshSpeechRecent = []
    watcher.ocrBusy = false
    watcher.ocrOwner = null
    stopNoticeQueue()
    await cleanupOcrBands()
    resetOcrFrameState('stop')
    return watchState()
  }

  ctx.tools.register({
    name: 'game_watch',
    description:
      'Inspect the background screen sampler. It can only be switched on or off by the player from the sidebar 盯屏 switch, so this tool never starts or '
      + 'stops it — while the switch is off nothing is sampled at all. While running the sampler compares a coarse colour grid every few seconds '
      + 'and saves a frame only when the scene actually changes, so an idle menu screen costs nothing. '
      + 'Status reports the target, how long ago the scene last moved, and which frame is newest; read that frame with read_image. '
      + 'When the player asks you to watch along (e.g. says 陪我看), call action=bind first to bind this session as the notice destination; '
      + 'with no binding (and the dedicated-dialogue switch off) the first notice creates a fallback 肥鱼实况 session instead.',
    parameters: WATCH_PARAMETERS,
    output: {
      schema: WATCH_OUTPUT,
      render: (_args, value) => {
        const latest = value.latestPath ? `最新一帧：${value.latestPath}` : '还没有保存任何帧'
        const lastChange = describeAge(
          value.lastChangeAgeSeconds === undefined ? null : value.lastChangeAgeSeconds * 1000,
        )
        const lastTick = value.lastTickAgeSeconds === undefined
          ? ''
          : `；最近一次采样 ${describeAge(value.lastTickAgeSeconds * 1000)}`
        const failure = value.error ? `；截图失败：${value.error}` : ''
        const where = value.mode === 'window'
          ? `窗口${value.actualWindowTitle ? '「' + value.actualWindowTitle + '」' : ''}`
          : '全屏'
        const cutNote = value.cuts ? `（其中换镜 ${value.cuts} 次${value.lastKind ? '，最近是' + kindLabel(value.lastKind) : ''}）` : ''
        const engineLabel = value.engine === 'native'
          ? `原生 ${value.fps ?? '?'}fps`
          : value.engine === 'wgc'
            ? `WGC ${value.fps ?? '?'}fps`
            : value.engine === 'powershell' ? 'PowerShell 慢速' : ''
        const textLabel = (value.textEvents ? `、文字事件 ${value.textEvents} 条` : '')
          + (value.notifies ? `、主动提醒 ${value.notifies} 条` : '')
          + (value.wakeImages ? `（附图 ${value.wakeImages} 条）` : '')
        const recentText = value.recentText ? `\n最近识别到的文字：${value.recentText}` : ''
        const inbound = value.inbound || {}
        const queued = Number(inbound.total) || 0
        const imageNote = `\n附图唤醒：${wakeImageSupport() ? (wakeWithImage() ? '可用' : '已关闭') : '此 Host 不支持'}${value.wakeImages ? ` · 已发 ${value.wakeImages} 条` : ''}`
        // Delivery verdicts are what turns "the pet said nothing" into an
        // answer: no line at all (模型回了「无」) versus a line the endpoint
        // refused. Only non-OK classes are listed; OK needs no explanation.
        const delivery = value.pet?.delivery || null
        const deliveryBits = delivery && delivery.counts
          ? Object.entries(delivery.counts)
            .filter(([label, count]) => label !== 'OK' && Number(count) > 0)
            .map(([label, count]) => label + ' ' + count)
          : []
        const deliveryNote = delivery
          ? (deliveryBits.length > 0 ? ' · 投递 ' + deliveryBits.join(' / ') : '')
            + (Number(delivery.backoffMs) > 0
              ? ` · 该端点退避 ${Math.ceil(Number(delivery.backoffMs) / 1000)}s（连续第 ${delivery.attempts} 次失败）`
              : '')
            + (Number(delivery.held) > 0 ? ' · 有 1 句等桌宠回来' : '')
          : ''
        // Availability is cached, so this line never delays the status call; it is
        // what separates "app closed" from "app refused this line". An unknown or
        // stale verdict is not reported as offline — the page has nothing to say
        // until someone actually probed.
        const health = value.pet?.health || null
        const healthNote = health && health.online === false && health.stale !== true
          ? ` · 在线=否（${health.state}，${Math.max(0, Math.round(Number(health.ageMs) / 1000))}s 前）`
          : ''
        const petNote = value.pet && value.pet.backend !== 'off'
          ? `\n宠物：${value.pet.backend}${value.pet.said ? ` · 已说 ${value.pet.said} 句` : ''}${value.values?.petAnimations === false ? ' · 动作关' : ''}${value.pet.error ? ` · 失败：${value.pet.error}` : ''}${healthNote}${deliveryNote}`
          : ''
        const banterNote = value.banter && value.banter.mode !== 'off'
          ? `\n吐槽：开（${value.banter.mode === 'facts' ? '按玩法事实' : '按台词'}${value.banter.count ? ` · 已说 ${value.banter.count} 次` : ''}）· 触发=${value.banter.trigger === 'events' ? '有戏才说' : '攒够就说'} · ${value.banter.customPrompt ? '自定义指令' : '默认指令'}`
          : ''
        const memoryNote = value.values?.memoryEnabled === false
          ? '\n记忆：关'
          : `\n记忆：开 · 空间 ${value.values?.memorySpace || '（自动）'} · 标题分区 ${value.values?.memoryByVideoTitle ? '开' : '关'} · 每 10 分钟最多新增 ${value.values?.memoryWritesPer10Min ?? '?'} 条`
        const crop = value.captureRect || {}
        const cropNote = crop.note
          ? `\n画面裁剪：${crop.note}`
          : (crop.configured ? `\n画面裁剪：${crop.configured}（${crop.status}）` : '')
        const overlay = value.overlay || null
        const overlayNote = overlay
          ? `\n解谜叠加：唤醒 ${overlay.wakePolicy} · 吐槽 ${overlay.banterPolicy} · OCR ${overlay.ocrPriority}`
            + ` · 配额${overlay.shareQuota ? '共用' : '独立'} · 提示词附录 ≤${overlay.promptBudget} 字`
            + ` · 惊吓反应${overlay.scareReaction ? '开' : '关'}`
            + ` · 已抑制 ${overlay.suppressed} 次`
            + (overlay.pendingNotice ? ' · 有通知待发' : '')
            + (overlay.ocrOwner ? ` · OCR 锁在 ${overlay.ocrOwner}` : '')
          : ''
        const backlog = queued > 0
          ? `\n排队：本轮 ${inbound.nextTurn ?? 0} 条、下一步 ${inbound.nextStep ?? 0} 条（其中插件提醒 ${inbound.plugin ?? 0} 条）${value.skipped ? `；已跳过 ${value.skipped} 次唤醒` : ''}`
          : (value.skipped ? `\n已跳过 ${value.skipped} 次唤醒（会话在忙）` : '')
        const identity = value.memoryIdentity || {}
        const identityNote = identity.basis ? '\n实际记忆：' + (identity.space || '未绑定') + ' · ' + identity.basis : ''
        const capture = value.capture || {}
        const targetNote = capture.status && capture.status !== 'idle'
          ? `\n实际采集：${capture.title || capture.proc || capture.mode || '未确认'} · ${capture.status === 'ok' ? '已确认' : '失败'}${capture.reason ? '（' + capture.reason + '）' : ''}` : ''
        const sampling = value.sampling
        const coverageNote = !sampling ? '' : sampling.limited ? '\n存帧已达本局上限，后续只记事件。' :
          `\n积分存帧：${sampling.saved} 张 · 补帧目标 ${sampling.maxGapMs}ms · 最大实测间隔 ${sampling.largestGapMs}ms` +
          (sampling.sinceLastMs > sampling.maxGapMs ? ` · 距末帧 ${sampling.sinceLastMs}ms，存在采集缺口` : '')
        const segmentNote = (value.pendingSegment ? `\n逐段交付：等待本段结论（${value.pendingSegment}），请在观看会话使用 game_watch_note。` : '')
          + (value.watchRecordError ? `\n逐段交付：${value.watchRecordError}；检查记忆目录与磁盘空间后重试。` : '')
        const channelNote = value.channels ? '\n观测：' + Object.entries({ frames: '画面', ocr: '字幕', audio: '音频', speech: '转写', vision: '视觉描述' })
          .map(([key, label]) => `${label} ${value.channels[key]?.reason === 'no-result-receipt' ? '无转写回执' : value.channels[key]?.label ?? '未确认'}`).join(' · ') : ''
        const cadence = value.probeCadence
        const estimated = value.engine === 'powershell' ? cadence?.comparison?.screen : value.engine ? cadence?.comparison?.agent : null
        const cadenceNote = !cadence ? '' : cadence.medianMs == null
          ? `\n采样周期：实测不足${estimated ? `（估算 ${estimated.periodMs}ms）` : ''}`
          : `\n采样周期：实测中位 ${cadence.medianMs}ms · ${cadence.hz}Hz（${cadence.samples} 个间隔）`
        const warningNote = value.warning ? `\n注意：${value.warning}` : ''
        const bindNote = value.bindMessage ? `\n会话绑定：${value.bindMessage}` : ''
        return [{
          type: 'text',
          text: (value.running
            ? `正在盯屏（${where}${engineLabel ? ' · ' + engineLabel : ''}）：采样 ${value.samples} 次、场景变化 ${value.changes} 次${cutNote}${textLabel}，最近一次变化 ${lastChange}${lastTick}。${latest}${failure}`
            : `未在盯屏（${where}，累计采样 ${value.samples} 次、变化 ${value.changes} 次${cutNote}${textLabel}）。${latest}${failure}`)
            + ` · build ${value.build}` + targetNote + cadenceNote + coverageNote + segmentNote + channelNote + (value.lookGate === 'exhausted' ? '\n看图闸门：连续未取图，已暂停新交付；成功取图可恢复。' : value.lookGate === 'hold' ? '\n看图闸门：等待上一轮取图。' : '') + identityNote + backlog + imageNote + petNote + banterNote + memoryNote + cropNote + overlayNote + warningNote + bindNote + recentText,
        }]
      },
    },
    async execute(args, exec) {
      // rememberAgent already binds the calling session; action=bind makes
      // that an explicit, reportable step instead of a side effect.
      rememberAgent(exec)
      // 盯屏只由玩家在左侧栏手动开关：bind 只绑定会话、status 只查状态，都不能启停。
      if (args.action !== 'status' && args.action !== 'bind') {
        throw new Error('盯屏只能由玩家在左侧栏手动开启或关闭，工具无法启停。')
      }
      const bindSessionId = sessionIdOf(exec && exec.agent)
      const bindEligible = !!(exec && exec.agent && typeof exec.agent.followup === 'function'
        && typeof bindSessionId === 'string' && bindSessionId && bindSessionId !== 'session-game-companion-watch')
      const boundNow = args.action === 'bind' && bindEligible && !dedicatedWatchDialogue()
        && watchDialogue.targetId() === bindSessionId
      const bindMessage = args.action !== 'bind' ? undefined
        : dedicatedWatchDialogue()
          ? '已记录当前会话，但专用盯屏对话开着，自动提醒仍发到专用会话「肥鱼实况」'
          : boundNow
            ? `已绑定当前会话 ${bindSessionId}，盯屏自动提醒将发回这里`
            : '未能绑定当前会话，盯屏提醒将沿用兜底新建会话'

      const lastChangeAge = ageMs(watcher.lastChangeAt)
      const newestFrameAge = ageMs(watcher.lastFrameAt)
      const lastTickAge = ageMs(watcher.lastTickAt)
      return jsonSafe({
        running: watcher.running,
        mode: watcher.settings === null ? resolveTarget(config).mode : watcher.settings.mode,
        capture: captureScope.snapshot(),
        memoryIdentity: memoryIdentity(),
        samples: watcher.samples,
        changes: watcher.changes,
        cuts: watcher.cuts,
        lastKind: watcher.lastKind,
        latestPath: watcher.lastPath,
        engine: watcher.engine,
        textEvents: watcher.textEvents.length,
        notifies: watcher.notifyCount,
        skipped: watcher.notifySkipped,
        wakeImages: watcher.wakeImages,
        probeCadence: probeCadence(),
        channels: channelStates(),
        ...(requireSegmentAnalysis() && watchRecord.pending()?.delivered ? { pendingSegment: watchRecord.pending().id } : {}),
        ...(requireSegmentAnalysis() && watchRecordError ? { watchRecordError } : {}),
        ...(onlineSampler ? { sampling: samplingStatus() } : {}),
        ...(requireLook() ? { lookGate: lookPermission(Date.now()).release ? 'ready' : strictLookState === 'exhausted' ? 'exhausted' : 'hold' } : {}),
        captureRect: {
          configured: String(readOption(config, 'captureRect', '')).trim(),
          status: captureRectState.status,
          ...(watcher.running && videoBoxSource() !== 'off' && watcher.settings?.mode === 'window'
            ? { note: activeVideoRect() ? `${videoBoxSource() === 'model' ? '模型裁剪' : '播放器自动裁剪'} ${activeVideoRect().join(',')}` : (videoBoxSource() === 'model' ? '模型裁剪暂未写入，使用手动裁剪或整帧' : '正在查找播放器，使用手动裁剪或整帧') }
            : captureRectState.note ? { note: captureRectState.note } : {}),
        },
        pet: {
          backend: petBackendKind(),
          said: watcher.petSaid,
          ...(watcher.petError ? { error: watcher.petError } : {}),
          ...(petBackendKind() === 'off' ? {} : { delivery: petDeliverySummary() }),
          ...(petBackendKind() === 'standalone' ? { health: petHealthSummary() } : {}),
        },
        banter: { mode: banterMode(), count: watcher.banterCount },
        inbound: inboxDepth(),
        ...(watcher.audioRunning ? { audioTags: watcher.lastAudioTag || '' } : {}),
        ...(watcher.lastText ? { recentText: watcher.lastText } : {}),
        ...(watcher.fps > 0 ? { fps: watcher.fps } : {}),
        ...(lastChangeAge === null ? {} : { lastChangeAgeSeconds: Math.round(lastChangeAge / 1000) }),
        ...(newestFrameAge === null ? {} : { newestFrameAgeSeconds: Math.round(newestFrameAge / 1000) }),
        ...(lastTickAge === null ? {} : { lastTickAgeSeconds: Math.round(lastTickAge / 1000) }),
        build: BUILD,
        ...(args.action === 'bind' ? { bound: boundNow, boundSessionId: boundNow ? bindSessionId : '', bindMessage } : {}),
        ...(captureWarning() === '' ? {} : { warning: captureWarning() }),
        ...overlayState(),
        ...(watcher.error ? { error: watcher.error } : {}),
      })
    },
  })

  ctx.tools.register({
    name: 'game_capture_rect',
    description:
      'Read or write the crop applied to every saved frame (the game/video area inside a browser window). '
      + 'Only useful when videoBoxSource=model: then the crop is yours to judge from a wake frame, because geometry cannot tell a player from a page. '
      + 'Send fractions of the capture (0–1), never pixels. Writes are refused after the write budget, when the new box barely differs from the current one, '
      + 'when the area or aspect is implausible, or when no image wake happened in the last two minutes. '
      + 'A written box is re-checked against the next sampled grid and rolled back when it disagrees.',
    parameters: CAPTURE_RECT_PARAMETERS,
    output: {
      schema: CAPTURE_RECT_OUTPUT,
      render: (_args, value) => {
        const rect = Array.isArray(value.rect) ? value.rect.join(',') : '(整窗)'
        const pixel = Array.isArray(value.pixelRect) ? `（当前窗口 ${value.pixelRect.join(',')} px）` : ''
        return [{ type: 'text', text: `${value.ok ? '已写入' : '未写入'}：${value.message || value.reason} · 裁剪 ${rect}${pixel}` }]
      },
    },
    async execute(args) {
      const action = String(args?.action || 'read')
      if (action === 'read') {
        const now = Date.now()
        videoBoxState.modelWrites = videoBoxState.modelWrites.filter((at) => now - at < 600_000)
        return jsonSafe({
          ok: true, reason: 'read', source: videoBoxSource(),
          ...(videoBoxState.confirmed === null ? {} : { rect: videoBoxState.confirmed }),
          history: videoBoxState.history.length,
          writesLeft: Math.max(0, captureRectModelMaxPer10Min() - videoBoxState.modelWrites.length),
          ...(activeVideoRect() === null ? {} : { pixelRect: activeVideoRect() }),
          message: videoBoxSource() === 'model'
            ? '当前由模型决定裁剪。'
            : videoBoxSource() === 'heuristic' ? '当前由网格自动跟踪播放器；模型写入会被拒绝。' : '裁剪来源是 off；模型写入会被拒绝。',
        })
      }
      const result = action === 'clear' ? clearModelCaptureRect(args) : writeModelCaptureRect(args)
      const message = result.ok
        ? (action === 'clear' ? '已清空裁剪，回到整窗。' : '裁剪已更新，下一帧生效。')
        : explainRectReject(result.reason)
      return jsonSafe({
        ok: result.ok === true,
        reason: result.reason,
        source: videoBoxSource(),
        ...(result.rect === undefined || result.rect === null ? {} : { rect: result.rect }),
        ...(result.previous === undefined || result.previous === null ? {} : { previous: result.previous }),
        history: videoBoxState.history.length,
        writesLeft: Math.max(0, captureRectModelMaxPer10Min() - videoBoxState.modelWrites.length),
        ...(activeVideoRect() === null ? {} : { pixelRect: activeVideoRect() }),
        message,
      })
    },
  })

  /** 拒绝理由的人话版本：模型写失败时要知道该改什么，而不是收到一个代号。 */
  function explainRectReject(reason) {
    const lines = {
      'source-not-model': '裁剪来源不是 model；先用 game_config 把 videoBoxSource 设为 model。',
      'no-recent-wake': '最近两分钟没有带图唤醒，没有可判断的画面，先不写。',
      budget: '十分钟内的写入次数用完了，等一会儿或调大 captureRectModelMaxPer10Min。',
      'bad-rect': 'rect 必须是 4 个 0–1 之间的比例数字，例如 "0.14,0.28,0.73,0.45"。',
      'not-fractions': '看起来像像素。这里只收占整幅画面的比例（0–1）。',
      'bad-size': '宽或高不是正数。',
      'out-of-bounds': '框超出了画面边界。',
      'too-small': '框太小了，几乎只剩一个元素。',
      'too-large': '框太大了，几乎就是整窗——这种情况应该用 clear。',
      'too-tall': '框太窄太高，宽高比不像播放器。',
      'too-wide': '框太扁太宽，宽高比不像播放器。',
      jitter: '和当前框几乎一样，这次写入当成抖动丢弃了。',
      'clear-disabled': '玩家关掉了 captureRectModelAllowClear，不能清空。',
    }
    return lines[reason] || ('写入被拒绝：' + String(reason || 'unknown'))
  }

  ctx.tools.register({
    name: 'game_memory',
    description:
      'Story memory for this game: who is who, what happened, and what is still unresolved. '
      + 'The same digest rides in front of every wake, so use this tool when you need the full records or when you learned '
      + 'something worth keeping. Write one fact at a time: kind=character (name + role), kind=event (one-line summary), '
      + 'kind=thread (an open question), kind=resolve (the question is answered), or kind=summary (a chapter recap: what has '
      + 'happened so far, which then replaces the individual events in the digest). '
      + 'action=candidates lists repeated strings from the subtitles and the audio with their evidence and sample lines: '
      + 'use it to decide whether a recurring word is a person name, a place, or just an ordinary word before recording it. '
      + 'action=spaces lists existing game/video memory folders and marks the current one. '
      + 'action=hotwords reads or writes this game\'s ASR hotword list and its 听错→正确 map (add/remove/aliases); '
      + 'add a name only once on-screen text or a name plate confirmed it, because every term is fed to the transcriber as a prompt. '
      + 'action=consolidate folds what happened into the global game card (no model call): use it when the player asks '
      + 'to save a recap of this run, or before switching to another game. '
      + 'Only record what the game actually showed — no guesses, and nothing the player has not seen yet.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['read', 'remember', 'candidates', 'spaces', 'hotwords', 'consolidate'], description: 'read (default) returns the digest and full records; remember writes one entry; candidates lists proper-noun candidates; spaces lists memory folders; hotwords reads/sets the current video hotwords; consolidate writes the game card to global memory.' },
        kind: { type: 'string', enum: ['character', 'event', 'thread', 'resolve', 'summary'], description: 'Only for action=remember.' },
        name: { type: 'string', description: 'kind=character: the name as the game shows it.' },
        role: { type: 'string', description: 'kind=character: one short role, e.g. 所长 / 实习生 / 委托人.' },
        aliases: { type: 'array', items: { type: 'string' }, description: 'kind=character: other spellings you have seen (ASR mangles names).' },
        summary: { type: 'string', description: 'kind=event: one line, e.g. 艾尔希来电让欧文带新人去事务所.' },
        text: { type: 'string', description: 'kind=summary: the chapter recap, up to 400 characters. Say what has happened so far in the order it happened.' },
        characters: { type: 'array', items: { type: 'string' }, description: 'kind=event: names involved.' },
        question: { type: 'string', description: 'kind=thread/resolve: the open question, e.g. 那个能力到底是什么.' },
        known: { type: 'boolean', description: 'Whether the player has seen this yet. Default true; set false only for things you inferred ahead of the game.' },
        layer: { type: 'string', enum: ['observation', 'inference', 'hypothesis'], description: 'How sure this record is. observation = the game plainly showed it; inference = follows from observations; hypothesis = a guess. Hypotheses never ride in the digest, so an unproven guess cannot be quoted back as a setting.' },
        hotwords: { type: 'string', description: 'action=hotwords: comma-separated names/terms for the current game or video. Omit to read; pass an empty string to clear.' },
        add: { type: 'array', items: { type: 'string' }, description: 'action=hotwords: names to add to this game\'s hotword list (2–12 chars each, capped at 20). Add only names you have actually confirmed — from on-screen text, a name plate or a repeated address — because every entry is fed back to the transcriber as a prompt.' },
        remove: { type: 'array', items: { type: 'string' }, description: 'action=hotwords: names to drop from this game\'s list (a misheard name, or a character that turned out not to exist).' },
        aliases: { type: 'array', items: { type: 'string' }, description: 'action=hotwords: "听错→正确" pairs, e.g. "美丽→梅莉". Stored per game and shown to the model so a homophone is not mistaken for an ordinary word; transcripts are never rewritten.' },
        evidence: { type: 'array', items: { type: 'string' }, description: 'action=hotwords: evIds that back the addition, so the reason a name entered the prompt stays checkable.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          space: { type: 'string' },
          digest: { type: 'string' },
          counts: { type: 'object', additionalProperties: true },
          characters: { type: 'array', items: { type: 'object', additionalProperties: true } },
          threads: { type: 'array', items: { type: 'object', additionalProperties: true } },
          events: { type: 'array', items: { type: 'object', additionalProperties: true } },
          candidates: { type: 'array', items: { type: 'object', additionalProperties: true } },
          spaces: { type: 'array', items: { type: 'object', additionalProperties: true } },
          hotwords: { type: 'string' },
          aliases: { type: 'string' },
          added: { type: 'array', items: { type: 'string' } },
          removed: { type: 'array', items: { type: 'string' } },
          rejected: { type: 'array', items: { type: 'string' } },
          aliasAdded: { type: 'array', items: { type: 'string' } },
          aliasRejected: { type: 'array', items: { type: 'string' } },
          enabled: { type: 'boolean' },
          limit: { type: 'integer' },
          created: { type: 'boolean' },
          suspected: { type: 'string' },
          summary: { type: 'object', additionalProperties: true },
          card: { type: 'object', additionalProperties: true },
          reason: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        if (!value.ok) {
          return [{ type: 'text', text: '没有写入：' + (value.reason || 'unknown') + '。' }]
        }
        if (value.action === 'spaces') {
          const list = Array.isArray(value.spaces) ? value.spaces : []
          if (list.length === 0) return [{ type: 'text', text: '还没有记忆空间。当前空间：' + value.space }]
          return [{
            type: 'text',
            text: '当前空间：' + value.space + '\n' + list.map((entry) => `- ${entry.space}${entry.current ? '（当前）' : ''} · ${entry.path}`).join('\n'),
          }]
        }
        if (value.action === 'hotwords') {
          const parts = ['当前空间热词（' + value.space + '）：' + (value.hotwords || '（空）')]
          if (value.aliases) parts.push('听错→正确：' + value.aliases)
          if (Array.isArray(value.added) && value.added.length > 0) parts.push('已加入：' + value.added.join('、'))
          if (Array.isArray(value.removed) && value.removed.length > 0) parts.push('已移除：' + value.removed.join('、'))
          if (Array.isArray(value.aliasAdded) && value.aliasAdded.length > 0) parts.push('已记别名：' + value.aliasAdded.join('、'))
          if (Array.isArray(value.rejected) && value.rejected.length > 0) parts.push('未加入：' + value.rejected.join('、'))
          if (Array.isArray(value.aliasRejected) && value.aliasRejected.length > 0) parts.push('未记别名：' + value.aliasRejected.join('、'))
          parts.push('上限 ' + (value.limit || MAX_HOTWORDS) + ' 个；改完立刻影响下一次转写。')
          return [{ type: 'text', text: parts.join('\n') }]
        }
        if (value.action === 'candidates') {
          const list = Array.isArray(value.candidates) ? value.candidates : []
          if (list.length === 0) {
            return [{ type: 'text', text: '还没有攒出候选：需要同一个词在多行里重复出现（跨字幕或语音），现在太少或都还是普通词。' }]
          }
          const lines = list.map((candidate) => {
            const why = candidate.evidence === 'name' ? '命名线索'
              : candidate.evidence === 'proper' ? '名字形状'
                : '两边自由搭配'
            const samples = (candidate.samples || []).map((sample) => '「' + sample + '」').join(' / ')
            return `- ${candidate.term} ×${candidate.count}（${why}；${(candidate.sources || []).join('/')}）\n  ${samples}`
          })
          return [{
            type: 'text',
            text: '候选专有名词（按证据从强到弱；请读样本判断语义）\n' + lines.join('\n')
              + '\n\n确认是人名就 game_memory action=remember kind=character；地名/道具可以写进 event 或 summary。普通词不用记。',
          }]
        }
        if (value.action === 'consolidate') {
          if (!value.card) return [{ type: 'text', text: value.reason || '这个空间还没有可整理的内容。' }]
          const quality = value.card.meta?.quality === 'model' ? '含前情' : '仅骨架'
          return [{ type: 'text', text: '已写入全局游戏卡（' + quality + '）：\n' + String(value.card.text || '') }]
        }
        if (value.action === 'remember') {
          if (value.summary) {
            return [{ type: 'text', text: `第 ${value.summary.chapter} 章前情已存。之后的唤醒只带这一段，旧的逐条事件不再进摘要（仍然留在文件里，可用 read 查）。\n\n${value.digest || ''}` }]
          }
          const what = value.created ? '记下了' : '已更新'
          const hint = value.suspected
            ? `\n注意：已经有一个名字很像的角色「${value.suspected}」，如果是同一个人，下次带上 aliases 写一次就会合并。`
            : ''
          return [{ type: 'text', text: what + '（' + value.space + '）。\n' + (value.digest || '（还没有别的记录）') + hint }]
        }
        return [{ type: 'text', text: (value.digest || '（这个存档还没有记忆）') + '\n\n空间：' + value.space + ' · 人物 ' + (value.counts?.characters ?? 0) + ' · 事件 ' + (value.counts?.events ?? 0) + ' · 未解 ' + (value.counts?.threads ?? 0) }]
      },
    },
    async execute(args) {
      if (args?.action !== 'spaces' && companionTurnToken !== null && !captureValid(companionTurnToken)) {
        return { ok: false, reason: '这个陪伴回合的采集目标已失效' }
      }
      if (args?.action !== 'spaces' && !canUseObservedMemory()) return { ok: false, reason: '采集来源或记忆空间未确认' }
      if (args && args.action === 'spaces') {
        return { ok: true, action: 'spaces', space: memorySpace(), spaces: await listMemorySpaces() }
      }
      if (args && args.action === 'hotwords') {
        // 空间热词：模型确认过一个名字，就写进这个游戏的空间，下一句转写立刻用上。
        const writable = Object.prototype.hasOwnProperty.call(args, 'hotwords')
          || Array.isArray(args.add) || Array.isArray(args.remove) || Array.isArray(args.aliases)
        if (writable && !dynamicHotwords()) {
          return {
            ok: false,
            action: 'hotwords',
            reason: '「动态热词」关着：热词表是转写提示词，要由你在设置里打开后，模型才能追加。现在仍然可以读。',
          }
        }
        // 写入落在空间里（hotwords.txt），所以「按视频保存」关着时先打开它，
        // 否则写进去的热词永远不会被 asrHotwords() 读到。只读不碰配置。
        if (writable && !asrHotwordsByVideo()) {
          const editor = ctx.get('configEditor')
          const entry = ctx.fiber === undefined ? undefined : ctx.fiber.entry
          if (editor !== undefined && typeof editor.edit === 'function' && entry !== undefined) {
            await editor.edit(entry, (existing) => ({ ...(existing ?? {}), asrHotwordsByVideo: true }))
          }
        }
        await loadVideoHotwords()
        if (!writable) {
          return {
            ok: true, action: 'hotwords', space: memorySpace(),
            hotwords: activeVideoHotwords,
            aliases: formatAliasText(activeVideoAliases).replace(/\n/g, '、'),
            limit: MAX_HOTWORDS,
          }
        }
        let terms = parseHotwordText(activeVideoHotwords)
        let added = []
        let removed = []
        let rejected = []
        if (Object.prototype.hasOwnProperty.call(args, 'hotwords')) {
          terms = parseHotwordText(args.hotwords)
        }
        if (Array.isArray(args.remove) && args.remove.length > 0) {
          const result = removeHotwords(terms, args.remove)
          terms = result.terms
          removed = result.removed
        }
        if (Array.isArray(args.add) && args.add.length > 0) {
          const result = mergeHotwords(terms, args.add)
          terms = result.terms
          added = result.added
          rejected = result.rejected
        }
        await saveVideoHotwords(formatHotwordText(terms))
        let aliasAdded = []
        let aliasRejected = []
        if (Array.isArray(args.aliases) && args.aliases.length > 0) {
          const result = mergeAliases(activeVideoAliases, args.aliases)
          aliasAdded = result.added
          aliasRejected = result.rejected
          await saveVideoAliases(result.map)
        }
        detach(reloadVideoHotwords(), 'video-hotwords')
        // 审计：谁因为哪条证据进了提示词，复盘时还要能查。
        try {
          const dir = memoryDir()
          await mkdir(dir, { recursive: true })
          await appendFile(join(dir, 'hotword-log.jsonl'), JSON.stringify({
            t: Date.now(),
            terms,
            added,
            removed,
            aliases: [...activeVideoAliases.entries()].map(([from, to]) => `${from}→${to}`),
            evidence: Array.isArray(args.evidence) ? args.evidence.filter((id) => /^ev_\d+$/.test(String(id))) : [],
          }) + '\n', 'utf8')
        } catch {}
        return {
          ok: true, action: 'hotwords', space: memorySpace(),
          hotwords: activeVideoHotwords,
          aliases: formatAliasText(activeVideoAliases).replace(/\n/g, '、'),
          added,
          removed,
          rejected,
          aliasAdded,
          aliasRejected,
          limit: MAX_HOTWORDS,
        }
      }
      if (args && args.action === 'candidates') {
        return {
          ok: true,
          action: 'candidates',
          space: memorySpace(),
          candidates: nounTracker.top({ limit: 12 }).map((candidate) => ({
            term: candidate.term,
            count: candidate.count,
            lines: candidate.lines,
            sources: candidate.sources,
            evidence: candidate.evidence,
            samples: candidate.samples,
            firstAt: candidate.firstAt,
            lastAt: candidate.lastAt,
          })),
        }
      }
      if (args && args.action === 'consolidate') {
        // Deterministic: no model call. The card is the residue that still answers
        // "what happened in that game" after the per-game files are long gone.
        if (!memoryEnabled()) return { ok: false, action: 'consolidate', reason: '记忆关着：先在设置里打开记忆' }
        if (!globalMemoryEnabled()) return { ok: false, action: 'consolidate', reason: '全局记忆关着：先在设置里打开全局记忆' }
        const space = memorySpace()
        const state = await loadMemory()
        const card = buildGameCard({
          scope: space,
          scopeTitle: String(agentState.title || space),
          state,
          source: 'manual',
        })
        if (card === null) {
          return { ok: true, action: 'consolidate', space, card: null, reason: '这个空间还没有可整理的内容（前情、事件、未解都是空的）' }
        }
        await addGlobalFact(globalMemoryRootDir(), {
          scope: card.scope,
          scopeTitle: card.scopeTitle,
          kind: 'summary',
          key: card.key,
          text: card.text,
          meta: card.meta,
          characters: Array.isArray(card.meta.cast) ? card.meta.cast : [],
          layer: 'observation',
        }, globalMemoryPruneOptions())
        if (globalMemoryCompactEnabled()) await compactGlobalMemory()
        return { ok: true, action: 'consolidate', space, card, digest: formatDigest(state) }
      }
      const action = args && args.action === 'remember' ? 'remember' : 'read'
      if (action === 'remember') {
        const space = memorySpace()
        const result = await applyMemoryWrite(args, space, companionTurnToken)
        if (result.ok) detach(mirrorToGlobalMemory(args, space), 'global-memory-mirror')
        if (result.ok && result.created !== false) noteConsolidateMaterial()
        const state = await loadMemory()
        return {
          ok: result.ok,
          action,
          space: memorySpace(),
          created: result.created === true,
          ...(result.suspected ? { suspected: result.suspected } : {}),
          ...(result.summary ? { summary: result.summary } : {}),
          ...(result.ok ? {} : { reason: result.reason || 'write failed' }),
          digest: formatDigest(state),
          counts: { characters: state.characters.length, threads: state.threads.length, events: state.events.length },
        }
      }
      const state = await loadMemory()
      return {
        ok: true,
        action: 'read',
        space: memorySpace(),
        digest: formatDigest(state),
        counts: { characters: state.characters.length, threads: state.threads.length, events: state.events.length },
        characters: state.characters.slice(-20),
        threads: state.threads.slice(-20),
        events: state.events.slice(-10),
      }
    },
  })

  /**
   * Cross-game / cross-session memory.
   *
   * The per-game memory above answers "who is who in this game". This one is the
   * index above it: latest summary per game plus atomic facts, so a question asked
   * in game B about game A can be answered without loading game A's whole space.
   * Off by default; the config page has the switch and the budgets.
   */
  ctx.tools.register({
    name: 'global_memory',
    description:
      'Cross-game, cross-session memory (opt-in). Use it when the player asks about a game/video OTHER than the one being watched, '
      + 'or asks "what did we do before". action=search finds facts by short keywords across all games (scope filters one game); '
      + 'action=remember adds one explicit fact (text + kind + optional scope); action=list returns the newest facts; '
      + 'action=forget removes one by id; action=stats shows how many facts each game has; action=compact compresses the store now (one summary per game, per-game budget, overflow to archive). '
      + 'Each game\'s game_memory writes are mirrored here automatically while the feature is on. '
      + 'Facts are small: one line each. Only record what the game actually showed.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['search', 'remember', 'list', 'forget', 'stats', 'compact'], description: 'search (default) finds facts; remember writes one; list returns newest; forget removes by id; stats shows counts; compact runs one compression pass.' },
        query: { type: 'string', description: 'action=search: short keywords, e.g. "回声庄园 钥匙" or a character name.' },
        scope: { type: 'string', description: 'Restrict to one game/video memory space (the folder name). Omit to search all games. For action=remember, defaults to the current space.' },
        limit: { type: 'number', description: 'action=search/list: how many facts to return (1–20). Defaults to globalMemoryRecallLimit.' },
        kind: { type: 'string', enum: ['character', 'event', 'thread', 'resolve', 'summary'], description: 'action=remember: what kind of fact this is.' },
        text: { type: 'string', description: 'action=remember: one line, e.g. "小舟：庄园的守门人".' },
        characters: { type: 'array', items: { type: 'string' }, description: 'action=remember: names involved (improves search).' },
        layer: { type: 'string', enum: ['observation', 'inference', 'hypothesis'], description: 'action=remember: how sure this is. Hypotheses never ride in the injected digest.' },
        id: { type: 'string', description: 'action=forget: the fact id, e.g. g_ab12cd34ef56.' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          results: { type: 'array', items: { type: 'object', additionalProperties: true } },
          stats: { type: 'object', additionalProperties: true },
          path: { type: 'string' },
          created: { type: 'boolean' },
          removed: { type: 'boolean' },
          compacted: { type: 'object', additionalProperties: true },
          archive: { type: 'object', additionalProperties: true },
          scope: { type: 'string' },
          reason: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        if (!value.ok) return [{ type: 'text', text: '全局记忆：' + (value.reason || '未启用') }]
        if (value.action === 'stats') {
          const stats = value.stats || {}
          const scopes = Array.isArray(stats.scopes) ? stats.scopes : []
          const archive = stats.archive || {}
          const lines = scopes.map((row) => `- ${row.title || row.scope}（${row.count} 条）`)
          return [{ type: 'text', text: `全局记忆：${stats.facts || 0} 条 · ${scopes.length} 个游戏\n${lines.join('\n') || '（还没有记录）'}\n归档：${archive.lines || 0} 条（${archive.files || 0} 个文件）\n文件：${value.path || ''}` }]
        }
        if (value.action === 'compact') {
          const done = value.compacted || {}
          const archive = value.archive || {}
          return [{ type: 'text', text: `压缩完成：保留 ${done.kept || 0} 条，归档 ${done.archived || 0} 条（累计 ${archive.lines || 0} 条）。` + (done.archivePath ? '\n归档文件：' + done.archivePath : '') }]
        }
        if (value.action === 'remember') {
          return [{ type: 'text', text: (value.created ? '已写入全局记忆' : '已更新全局记忆') + '（' + (value.scope || '') + '）。' }]
        }
        if (value.action === 'forget') {
          return [{ type: 'text', text: value.removed ? '已从全局记忆删除。' : '没有找到这个 id。' }]
        }
        const list = Array.isArray(value.results) ? value.results : []
        if (list.length === 0) {
          return [{ type: 'text', text: '全局记忆里没有匹配的记录。' + (value.path ? '\n文件：' + value.path : '') }]
        }
        const lines = list.map((row) => {
          const when = row.updatedAt ? new Date(row.updatedAt).toISOString().slice(0, 10) : ''
          const label = { character: '人物', event: '事件', thread: '未解', resolve: '已解', summary: '前情' }[row.kind] || '记忆'
          return `- [${label}] ${row.scopeTitle || row.scope}：${row.text}（${when}${row.score ? ' · ' + row.score : ''}）`
        })
        return [{ type: 'text', text: '全局记忆命中 ' + list.length + ' 条：\n' + lines.join('\n') }]
      },
    },
    async execute(args) {
      if (!globalMemoryEnabled()) {
        return { ok: false, action: String(args?.action || 'search'), reason: '未启用。请先在设置页打开「启用全局记忆」。' }
      }
      const action = String(args?.action || 'search')
      const root = globalMemoryRootDir()
      const path = globalMemoryStorePath(root)
      try {
        if (action === 'forget') {
          const id = String(args?.id || '').trim()
          if (id === '') return { ok: false, action, reason: 'action=forget 需要 id。' }
          const removed = await forgetGlobalFact(root, id)
          return { ok: true, action, removed, path }
        }
        if (action === 'remember') {
          const text = String(args?.text || '').trim()
          if (text === '') return { ok: false, action, reason: 'action=remember 需要 text。' }
          const scope = String(args?.scope || memorySpace() || 'default').trim().slice(0, 64) || 'default'
          const result = await addGlobalFact(root, {
            scope,
            scopeTitle: scope === memorySpace() ? String(agentState.title || scope) : scope,
            kind: args?.kind || 'event',
            text,
            layer: args?.layer || 'observation',
            characters: Array.isArray(args?.characters) ? args.characters : [],
          }, globalMemoryPruneOptions())
          if (globalMemoryCompactEnabled()) await compactGlobalMemory()
          return { ok: true, action, scope, created: result ? result.created === true : false, path }
        }
        if (action === 'compact') {
          const result = await compactGlobalMemory()
          const archive = await globalArchiveStats(root)
          return { ok: true, action, compacted: result, archive, path }
        }
        const store = await loadGlobalStore(root)
        pruneGlobalStore(store, globalMemoryPruneOptions())
        if (action === 'stats') {
          return { ok: true, action, stats: { ...globalStoreStats(store), archive: await globalArchiveStats(root) }, path }
        }
        const limit = Math.round(numberOption(args?.limit, 1, 20, globalMemoryRecallLimit()))
        if (action === 'list') {
          const results = searchGlobalFacts(store, { query: '', scope: String(args?.scope || '').trim(), limit })
          return { ok: true, action, results, path }
        }
        const results = searchGlobalFacts(store, {
          query: String(args?.query || ''),
          scope: String(args?.scope || '').trim(),
          limit,
        })
        return { ok: true, action: 'search', results, path }
      } catch (error) {
        return { ok: false, action, reason: '全局记忆读写失败：' + (error && error.message ? error.message : String(error)) }
      }
    },
  })

  /**
   * Debrief packer: one session's logs and frames into a review folder.
   *
   * The reviews kept repeating the same manual steps — filter the day's jsonl by
   * a window, pair every reply with its beat, count silences, copy frames — and
   * every hand-rolled pass used a slightly different denominator. Doing it here
   * means the numbers are computed the same way every time, and the review model
   * only has to read.
   *
   * Read-only with respect to capture: it never takes a screenshot, never starts
   * the sampler. It copies frames the sampler already saved.
   */
  ctx.tools.register({
    name: 'game_debrief',
    description:
      'Pack the last N minutes (or an explicit window) of this session into a review folder: decisions, OCR/ASR evidence, '
      + 'speech, a merged timeline, one row per reply with the beat that asked for it, the raw frames, and a filled task '
      + 'sheet (复盘任务书.md) that states what to check — wake timing, picture/story/relationship understanding, naturalness, '
      + 'missed clues, misread lines, plus a story summary and the content type. '
      + 'It also reports average reply latency and turn latency, and groups them by the model that answered. '
      + 'Reads only what the plugin already logged; it never captures the screen. '
      + 'Call it when the player asks for a 复盘/debrief, then read the files it returns.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        minutes: { type: 'number', description: 'How far back to pack, in minutes (5–240, default 30). Ignored when from is given.' },
        from: { type: 'string', description: 'Window start: "YYYY-MM-DD HH:MM", "HH:MM" (today), or epoch milliseconds.' },
        to: { type: 'string', description: 'Window end; same formats. Default now.' },
        game: { type: 'string', description: 'Game or video name for the task sheet. Omit to let the reviewer infer it.' },
        out: { type: 'string', description: 'Output folder. Default: <workspace>/复盘与计划/review-<start>-<end>.' },
        maxFrames: { type: 'number', description: 'How many raw frames to copy (1–500, default 200).' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          path: { type: 'string' },
          taskSheet: { type: 'string' },
          counts: { type: 'object', additionalProperties: true },
          window: { type: 'object', additionalProperties: true },
          latency: { type: 'object', additionalProperties: true },
          reason: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        if (!value.ok) return [{ type: 'text', text: '没打包成：' + (value.reason || 'unknown') + '。' }]
        const counts = value.counts || {}
        const latency = value.latency || {}
        const models = Array.isArray(latency.models) ? latency.models : []
        const modelText = models.length === 0
          ? '无（本条日志早于模型字段）'
          : models.map((row) => row.model + ' ' + (row.avgMs || 0) + ' ms（n=' + (row.turns || 0) + '）').join('、')
        return [{
          type: 'text',
          text: '复盘素材包：' + value.path + '\n'
            + '决策 ' + (counts.decisions || 0) + ' / 证据 ' + (counts.evidence || 0) + ' / 语音 ' + (counts.speech || 0)
            + ' / 回复 ' + (counts.replies || 0) + ' / 帧 ' + (counts.framesCopied || 0)
            + (counts.framesMissing ? '（缺 ' + counts.framesMissing + '）' : '') + '\n'
            + '平均回复时延 ' + (latency.avgReplyMs || 0) + ' ms（中位 ' + (latency.medianReplyMs || 0)
            + ' / P90 ' + (latency.p90ReplyMs || 0) + '，n=' + (latency.replySamples || 0) + '）\n'
            + '平均回合时延 ' + (latency.avgTurnMs || 0) + ' ms（n=' + (latency.turnSamples || 0) + ' 回合，含静默）\n'
            + '模型：' + modelText + '\n'
            + '任务书：' + value.taskSheet,
        }]
      },
    },
    async execute(args) {
      const parseLocal = (text, fallback) => {
        const raw = String(text === undefined || text === null ? '' : text).trim()
        if (raw === '') return fallback
        if (/^\d+$/.test(raw)) return Number(raw)
        const full = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2})(?::(\d{2}))?$/.exec(raw)
        if (full !== null) return new Date(full[1] + 'T' + full[2] + ':' + (full[3] || '00') + '+08:00').getTime()
        const short = /^(\d{2}:\d{2})(?::(\d{2}))?$/.exec(raw)
        if (short === null) return fallback
        const today = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)
        return new Date(today + 'T' + short[1] + ':' + (short[2] || '00') + '+08:00').getTime()
      }
      const clock = (ms) => new Date(Number(ms) + 8 * 3600 * 1000).toISOString().slice(11, 19)
      const to = parseLocal(args && args.to, Date.now())
      const minutes = Math.round(numberOption(args && args.minutes, 5, 240, 30))
      const from = parseLocal(args && args.from, to - minutes * 60000)
      if (!(from > 0) || !(to > from)) return { ok: false, reason: 'invalid-window' }
      const base = String(readOption(config, 'outDir', '')).trim() || dirname(fileURLToPath(import.meta.url))
      const logDir = join(base, 'logs')
      const readRange = async (prefix) => {
        const records = []
        for (let day = from - 86400000; day <= to + 86400000; day += 86400000) {
          const name = new Date(day + 8 * 3600 * 1000).toISOString().slice(0, 10)
          const text = await readFile(join(logDir, prefix + '-' + name + '.jsonl'), 'utf8').catch(() => '')
          if (text !== '') records.push(...parseJsonl(text))
        }
        return records
      }
      const decisions = filterWindow(await readRange('decisions'), { from, to })
      if (decisions.length === 0) return { ok: false, reason: 'no-records-in-window' }
      const evidence = filterWindow(await readRange('evidence'), { from, to })
      const speech = filterWindow(await readRange('speech'), { from, to })
      const stats = summarize({ decisions, evidence, speech, window: { from, to } })
      const dialogue = buildDialogue(decisions)
      const timeline = buildTimeline({ decisions, evidence, speech })
      const workspace = resolve(base, '..')
      const stamp = clock(from).replaceAll(':', '') + '-' + clock(to).replaceAll(':', '')
      const outDir = resolve(String((args && args.out) || '').trim() || join(workspace, '复盘与计划', 'review-' + stamp))
      await mkdir(join(outDir, 'data'), { recursive: true })
      await mkdir(join(outDir, 'frames'), { recursive: true })
      const put = (name, text) => writeFile(join(outDir, 'data', name), text, 'utf8')
      await put('decisions-window.json', JSON.stringify(decisions, null, 1))
      await put('evidence-window.json', JSON.stringify(evidence, null, 1))
      await put('speech-window.json', JSON.stringify(speech, null, 1))
      await put('stats.json', JSON.stringify(stats, null, 2))
      const recordRows = parseJsonl(await readFile(join(memoryDir(), 'watch-record.jsonl'), 'utf8').catch(() => ''))
      const segmentIds = new Set(recordRows.filter(row => row.kind === 'facts' && row.from < to && row.to >= from).map(row => row.id))
      if (segmentIds.size) await put('watch-record.md', watchRecordMarkdown(recordRows.filter(row => segmentIds.has(row.id))))
      const csv = (rows, columns) => [columns.join(','), ...rows.map((row) => columns.map((key) => {
        const value = row[key] === undefined || row[key] === null ? '' : String(row[key])
        return /[",\n]/.test(value) ? '"' + value.replaceAll('"', '""') + '"' : value
      }).join(','))].join('\n') + '\n'
      await put('timeline.csv', csv(timeline, ['time', 'type', 'ref', 'text']))
      await put('dialogue.csv', csv(dialogue, ['time', 'trigger', 'beatId', 'model', 'text', 'chars', 'marker', 'tag', 'shortened', 'delayMs', 'status', 'reason']))
      const wanted = framesToCopy(evidence, { max: Math.round(numberOption(args && args.maxFrames, 1, 500, 200)) })
      let framesCopied = 0
      let framesMissing = 0
      const frameRows = []
      for (const [index, path] of wanted.entries()) {
        const name = String(index + 1).padStart(3, '0') + '_' + basename(path)
        try {
          await copyFile(path, join(outDir, 'frames', name))
          framesCopied += 1
          frameRows.push({ idx: index + 1, file: name, source: path, copied: 'yes' })
        } catch {
          framesMissing += 1
          frameRows.push({ idx: index + 1, file: '', source: path, copied: 'missing' })
        }
      }
      await put('frames.csv', csv(frameRows, ['idx', 'file', 'source', 'copied']))
      const files = [
        '- data/decisions-window.json — 全部决策（唤醒/吐槽/回复/投递/静默），' + decisions.length + ' 条',
        '- data/evidence-window.json — OCR/ASR 证据，' + evidence.length + ' 条',
        '- data/speech-window.json — ASR 语音，' + speech.length + ' 条',
        '- data/timeline.csv — 三类合并时间线，' + timeline.length + ' 行',
        '- data/dialogue.csv — 每条回复与触发它的节拍，' + dialogue.length + ' 行',
        '- data/frames.csv + frames/ — 原始帧，复制 ' + framesCopied + ' 张，缺失 ' + framesMissing + ' 张',
        '- data/stats.json — 本次口径统计',
        ...(segmentIds.size ? ['- data/watch-record.md — 逐段观看事实与模型分析'] : []),
      ].join('\n')
      const statsBlock = renderStats(stats)
      const session = [
        '| 项 | 值 |', '| --- | --- |',
        '| 游戏/视频 | ' + (String((args && args.game) || '').trim() || '（未填，从日志与帧里判断）') + ' |',
        '| 时窗 | ' + stats.window.start + ' – ' + stats.window.end + '（Asia/Shanghai） |',
        '| 素材目录 | ' + outDir + ' |',
      ].join('\n')
      const template = DEBRIEF_TEMPLATE
      const taskSheet = join(outDir, '复盘任务书.md')
      await writeFile(taskSheet, renderPrompt(template, { session, files, stats: statsBlock }), 'utf8')
      await writeFile(join(outDir, 'README.md'), '# 复盘素材包 · ' + stats.window.start + '–' + stats.window.end + '\n\n由 game_debrief 从插件日志生成，只读不采集。\n\n## 目录\n\n' + files + '\n', 'utf8')
      void appendDecision({ t: Date.now(), kind: 'debrief', path: outDir, from, to, decisions: decisions.length, frames: framesCopied })
      return { ok: true, path: outDir, taskSheet, counts: { decisions: decisions.length, evidence: evidence.length, speech: speech.length, replies: dialogue.length, framesCopied, framesMissing }, window: { from, to, start: stats.window.start, end: stats.window.end },
        // The numbers ride back with the pack: a debrief otherwise re-reads
        // stats.json just to quote the average it is supposed to discuss.
        latency: {
          avgReplyMs: stats.avgDelayMs,
          medianReplyMs: stats.medianDelayMs,
          p90ReplyMs: stats.p90DelayMs,
          replySamples: stats.replySamples,
          avgTurnMs: stats.avgTurnMs,
          medianTurnMs: stats.medianTurnMs,
          turnSamples: stats.turnSamples,
          modelUnknown: stats.modelUnknown,
          models: stats.modelLatency,
        } }
    },
  })

  ctx.tools.register({
    name: 'game_watch_note',
    description: 'Inspect the pending automatic-watch segment or submit its evidence-based conclusion. The next automatic delivery waits until the conclusion is persisted.',
    parameters: {
      type: 'object', additionalProperties: false, properties: {
        id: { type: 'string', description: 'The pending segment id.' },
        analysis: { type: 'string', description: 'What the segment evidence supports, including any gaps. Omit to inspect.' },
      },
    },
    async execute(args, exec) {
      const owner = watcher.notifyAgent?.session
      const requester = exec?.agent?.session
      const ownerId = owner?.id ?? owner?.header?.id
      if (ownerId && ownerId !== (requester?.id ?? requester?.header?.id)) throw new Error('仅观看会话可读取或填写本段分析。')
      const segment = watchRecord.pending()
      if (args.analysis === undefined) return jsonSafe({ pending: segment?.delivered ? segment.id : null, facts: segment?.delivered ? segment.facts : null })
      const ok = await watchRecord.conclude(args.id, args.analysis, (entry, text) => writeWatchRecord(entry.directory,
        { kind: 'analysis', id: entry.id, t: entry.facts.to, writtenAt: Date.now(), text }))
        .catch((error) => {
          watchRecordError = '本段结论保存失败：' + String(error?.message ?? error)
          throw new Error(watchRecordError)
        })
      if (!ok) throw new Error('段号不匹配、该段尚未交付，或结论为空；请先查询待分析段。')
      watchRecordError = ''
      return { ok, id: args.id }
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          pending: { oneOf: [{ type: 'string' }, { type: 'null' }] },
          facts: { oneOf: [{ type: 'object', additionalProperties: true }, { type: 'null' }] },
          ok: { type: 'boolean' },
          id: { type: 'string' },
        },
      },
      render: (_args, value) => {
        if (value?.ok === true) return '已记录本段结论（' + String(value.id || '') + '）。'
        if (typeof value?.pending === 'string' && value.pending !== '') {
          return '待分析段：' + value.pending + '。看完后用 game_watch_note 提交结论，未提交前不会投递下一段。'
        }
        return '当前没有待分析的自动提醒段。'
      },
    },
  })

  ctx.tools.register({
    name: 'game_events',
    description:
      'Read the timeline the sampler has been building: picture changes, recognized on-screen text, speech, and (in horror-puzzle mode) clues, all with timestamps '
      + 'and a shared id. Use lastSec for "what was said just now" (e.g. 10), or sinceId to continue where the last read stopped. '
      + 'outline:true folds the recent past into equal windows (cuts, text volume, speech, a strength bar, the windows worth opening) '
      + 'without reading any picture — use it first when the session is long. '
      + 'It returns immediately by default — do not call it in a loop to "keep watching"; that costs a turn per call.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sinceId: { type: 'number', description: 'The nextId from the previous read; omit for a first read.' },
        lastSec: { type: 'number', description: 'Only events from the last N seconds (overrides sinceId). With outline:true, the width of the map instead.' },
        wait: { type: 'number', description: 'Long-poll up to this many seconds (0–30). Defaults to 0: return at once.' },
        limit: { type: 'number', description: 'Maximum events to return; defaults to 60.' },
        foldAudioDuplicates: { type: 'boolean', description: 'Fold near-identical desktop/game lines in this result only; default false. Player and raw events are preserved.' },
        outline: {
          type: 'boolean',
          description: 'Return a text-only map instead of raw events: one line per equal window with cuts, on-screen text volume, speech count, a strength bar and the windows worth opening. Costs no image tokens — use it first on a long session.',
        },
        windows: { type: 'number', description: 'With outline:true, how many windows (2–24, default 12).' },
      },
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          events: { type: 'array', items: { type: 'object', additionalProperties: true } },
          nextId: { type: 'number' },
          staleSince: { type: 'boolean' },
          quiet: { type: 'boolean' },
          pending: { type: 'number' },
          timedOut: { type: 'boolean' },
          counts: { type: 'object', additionalProperties: true },
          outline: { type: 'array', items: { type: 'string' } },
          spanSeconds: { type: 'number' },
          observation: { type: 'object', additionalProperties: true },
          sampling: { type: 'object', additionalProperties: true },
        },
        required: ['events', 'nextId'],
      },
      render: (_args, value) => {
        if (Array.isArray(value.outline) && value.outline.length > 0) {
          const head = `最近 ${Math.round(value.spanSeconds || 0)} 秒的文本地图（每行一个等长窗口；条越长越热闹；0 图片 token）：`
          return [{
            type: 'text',
            text: [head, ...value.outline.map((line) => '  ' + line),
              '要精读某段：game_events lastSec=<推荐行里的秒数>；要看那段画面：game_look frames:6（拼图从最近的变化帧里取）。'].join('\n'),
          }]
        }
        if (value.events.length === 0) {
          return [{
            type: 'text',
            text: value.staleSince
              ? '这些事件已经被淘汰了（缓冲只留最近 500 条），从头给的是还保留的部分。'
              : `${value.observation?.label ?? '未确认'}：没有新事件；不能据此断定这一窗口安静。${value.sampling?.limited ? '自动存帧已达上限。' : ''}`,
          }]
        }
        const label = { motion: '画面', ocr: '字幕', speech: '声音', sound: '响声', clue: '线索' }
        const lines = value.events.map((event) => {
          const clock = new Date(event.at).toTimeString().slice(0, 8)
          const change = typeof event.change === 'string' && event.change !== '' ? '·' + kindLabel(event.change) : ''
          // Delivery and emotion ride on the speech line itself; a line the
          // acoustic model heard as fearful reads differently from a flat one.
          const delivery = event.kind === 'speech' ? deliveryTag(event) : ''
          // Puzzle mode stamps an error-checkable evidence id on every line it
          // keeps; showing it here is what lets the model cite instead of recount.
          const evidence = typeof event.evId === 'string' && event.evId !== '' ? ` 〔${event.evId}〕` : ''
          const origin = event.channel ? `·${channelLabel(event.channel)}` : ''
          return `[${clock}] ${(label[event.kind] || event.kind) + change + origin}：${event.text || ''}${delivery}${evidence}`
        })
        return [{ type: 'text', text: lines.join('\n') + `\n（nextId = ${value.nextId}）` }]
      },
    },
    async execute(args, exec) {
      rememberAgent(exec)
      // Reading the timeline is not capture: it stays available after the switch
      // is turned off, so "what did we see earlier" can still be answered.
      if (watcher.queue === null) throw new Error('事件队列还没有建立，稍后再试。')
      const limit = Math.max(1, Math.min(200, Math.round(Number(args.limit) || 60)))
      const sinceId = Number.isFinite(args.sinceId) ? args.sinceId : null
      const waitSec = Number.isFinite(args.wait) ? Math.max(0, Math.min(30, args.wait)) : 0

      // The text map: equal windows over the recent past, ranked. No picture is
      // read, so this is the cheap first look on a long session.
      if (args.outline === true) {
        const seconds = Number.isFinite(args.lastSec) ? Math.max(10, Math.min(3600, args.lastSec)) : 600
        const read = watcher.queue.read({ lastSec: seconds, limit: 500 })
        const outline = buildOutline(read.events, {
          windows: Number.isFinite(args.windows) ? args.windows : 12,
          to: Date.now(),
        })
        return {
          events: [],
          nextId: read.nextId,
          staleSince: Boolean(read.staleSince),
          quiet: Boolean(outline.empty),
          pending: 0,
          timedOut: false,
          counts: {},
          outline: outline.lines,
          spanSeconds: Math.round((outline.span.to - outline.span.from) / 1000),
          observation: resultState({ attempted: watcher.lastTickAt >= Math.max(watchStartAt, Date.now() - seconds * 1000) && watchStartAt > 0, hasResult: read.events.length > 0 }),
          ...(onlineSampler ? { sampling: samplingStatus() } : {}),
        }
      }

      const read = waitSec > 0
        ? await watcher.queue.wait({ sinceId, waitMs: waitSec * 1000, limit })
        : watcher.queue.read({
          sinceId,
          lastSec: Number.isFinite(args.lastSec) ? args.lastSec : 0,
          limit,
        })
      let events = read.events
      if (args.foldAudioDuplicates === true) {
        const voices = events.filter((event) => event.kind === 'speech')
          .map((event) => ({ ...event, weight: event.channel === 'game' ? 1 : 0 }))
        const hidden = new Set(dedupeChannels(voices, { clockSkewMs: 150 }).dropped.map(({ line }) => line.id))
        events = events.filter((event) => !hidden.has(event.id))
      }
      const counts = {}
      for (const event of events) counts[event.kind] = (counts[event.kind] || 0) + 1
      return {
        events,
        nextId: read.nextId,
        staleSince: Boolean(read.staleSince),
        quiet: Boolean(read.quiet),
        pending: Number(read.pending) || 0,
        timedOut: Boolean(read.timedOut),
        observation: resultState({ attempted: watchStartAt > 0 && watcher.lastTickAt >= Math.max(watchStartAt, Date.now() - (args.lastSec || 60) * 1000), hasResult: read.events.length > 0 }),
        ...(onlineSampler ? { sampling: samplingStatus() } : {}),
        counts,
      }
    },
  })

  ctx.tools.register({
    name: 'game_audio',
    description:
      'Inspect or control the game-audio channel. It captures the system output (WASAPI loopback, i.e. the game sound) or a microphone and turns '
      + 'loudness, bass share, tempo and silence into coarse atmosphere tags; speech-to-text lives in the separate game_speech channel. '
      + 'Status reports the configured source, whether capture runs, and the most recent feature events with timestamps; '
      + 'use those to judge whether the game is tense, calm, quiet or building up.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'start', 'stop'],
          description: 'start begins capturing with the configured source; stop ends it; status reports without changing it.',
        },
        device: {
          type: 'string',
          description: 'On start: override the configured input. Use loopback for the default system output, default for the default microphone, or a device index from the audio-devices list.',
        },
      },
      required: ['action'],
    },
    output: {
      schema: AUDIO_OUTPUT,
      render: (_args, value) => {
        const lines = [
          `音频：${value.running ? '采集中' : '未采集'}（来源：${value.source || '未配置'}${value.device ? '，设备：' + value.device : ''}）`,
        ]
        if (value.routing && typeof value.routing.line === 'string' && value.routing.line !== '') {
          lines.push('通道路由：' + value.routing.line)
          for (const route of value.routing.routes || []) {
            if (route.error) lines.push(`  ${channelLabel(route.channel)}：${route.error}`)
          }
        }
        if (value.sound) {
          lines.push('声音事件：' + (value.sound.ready ? '就绪' : '不可用')
            + (Array.isArray(value.sound.labels) && value.sound.labels.length ? ' · 最近听到 ' + value.sound.labels.join('/') : '')
            + (value.sound.error ? ' · ' + value.sound.error : ''))
        }
        for (const event of value.events || []) {
          const when = new Date(event.t).toLocaleTimeString('zh-CN', { hour12: false })
          const tags = Array.isArray(event.tags) ? event.tags.join('/') : ''
          if (event.kind === 'sound') {
            lines.push(`  ${when} 响声：${tags}`)
            continue
          }
          lines.push(`  ${when} 响度 ${event.db}dB · 低频 ${event.bass} · ${event.bpm ? event.bpm + 'BPM · ' : ''}${tags}`)
        }
        if (value.error) lines.push(`错误：${value.error}`)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      rememberAgent(exec)
      const action = args.action
      if (action === 'start' && !watcher.running) throw new Error('盯屏未开启：请先在左侧栏打开「盯屏」开关。')
      let error = ''
      if (action === 'start') {
        try {
          await startAudioCapture(typeof args.device === 'string' && args.device !== '' ? args.device : undefined)
        } catch (failure) {
          error = failure instanceof Error ? failure.message : String(failure)
          watcher.audioError = error
        }
      } else if (action === 'stop') {
        await stopAudioCapture()
      }
      return {
        running: watcher.running && watcher.audioRunning,
        source: watcher.audioRouting?.line || audioSource(),
        ...(watcher.audioDevice ? { device: watcher.audioDevice } : {}),
        ...(watcher.audioRouting === null ? {} : { routing: watcher.audioRouting }),
        ...(watcher.soundReady || watcher.soundError
          ? { sound: { engine: 'ced', ready: watcher.soundReady, ...(watcher.soundError ? { error: watcher.soundError } : {}) } }
          : {}),
        events: watcher.audioEvents.slice(-6),
        ...(watcher.audioError || error ? { error: watcher.audioError || error } : {}),
      }
    },
  })

  ctx.tools.register({
    name: 'game_speech',
    description:
      'Inspect or control the speech-to-text channel. It cuts the captured audio (game sound or microphone) into utterances with a silence detector '
      + 'and transcribes each one with the configured backend: local faster-whisper or Qwen3-ASR-0.6B, any OpenAI-compatible /audio/transcriptions '
      + 'endpoint, or the Host\'s own DSH SenseVoice service (dsh-speech, local CPU, shared with DSH voice input). '
      + 'Status lists the most recent transcript lines with timestamps and per-utterance latency.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: {
          type: 'string',
          enum: ['status', 'start', 'stop'],
          description: 'start begins capture plus transcription with the configured inputs; stop ends them; status reports without changing anything.',
        },
      },
      required: ['action'],
    },
    output: {
      schema: SPEECH_OUTPUT,
      render: (_args, value) => {
        const lines = [
          '语音转写：' + (value.running ? (value.loading ? '模型加载中' : '运行中') : '未运行')
            + '（引擎：' + (value.engine || '未配置') + '）'
            + (value.vad ? ' · 静音判定：' + (value.vad === 'silero' ? 'Silero VAD' : '能量阈值') : ''),
        ]
        if (value.vadNote) lines.push('  ⚠ ' + value.vadNote)
        for (const [channel, lane] of Object.entries(value.asrChannels || {})) {
          if (lane.enabled) lines.push(`  ${channelLabel(channel)}：待处理 ${lane.queued || 0} · 队列丢弃 ${lane.dropped || 0} · 缓冲淘汰 ${lane.outputEvicted || 0}`)
        }
        const tags = value.tags || {}
        if (tags.engine && tags.engine !== 'off') {
          lines.push('情绪打标：' + (tags.ready ? '就绪' : '不可用')
            + (tags.lastMs ? ' · 最近 ' + tags.lastMs + 'ms' : '')
            + (tags.ready && tags.tagged ? ' · 已标 ' + tags.tagged + ' 句' : '')
            + (tags.error ? ' · ' + tags.error : ''))
        }
        if (value.artifacts) {
          lines.push('已丢掉 ' + value.artifacts + ' 条编造的转写' + (value.lastArtifact ? '（最后一条：' + String(value.lastArtifact).slice(0, 30) + '）' : ''))
        }
        const sound = value.sound || {}
        if (sound.engine && sound.engine !== 'off') {
          lines.push('声音事件：' + (sound.ready ? '就绪' : '不可用')
            + (sound.lastMs ? ' · 最近 ' + sound.lastMs + 'ms' : '')
            + (Array.isArray(sound.labels) && sound.labels.length ? ' · 听到 ' + sound.labels.join('/') : '')
            + (sound.error ? ' · ' + sound.error : ''))
        }
        for (const event of value.events || []) {
          const when = new Date(event.t).toLocaleTimeString('zh-CN', { hour12: false })
          const label = event.source === 'ocr' ? '字幕' : event.source === 'subtitle' ? '画面文字' : (channelLabel(event.channel) || '语音')
          const timing = event.durSec ? ' [' + event.durSec + 's / ' + event.ms + 'ms]' : ''
          const delivery = deliveryTag(event)
          const swapped = event.asrText && event.asrText !== event.text ? '（语音作「' + String(event.asrText).slice(0, 40) + '」）' : ''
          lines.push('  ' + when + timing + ' ' + label + '：' + event.text + delivery + swapped)
        }
        if (value.error) lines.push('错误：' + value.error)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      rememberAgent(exec)
      const action = args.action
      if (action === 'start') {
        if (!watcher.running) throw new Error('盯屏未开启：请先在左侧栏打开「盯屏」开关，语音转写才会启动。')
        try { await startAudioCapture() } catch (error) { watcher.audioError = error instanceof Error ? error.message : String(error) }
      } else if (action === 'stop') {
        await stopAudioCapture()
      }
      // 盯屏关闭：不拉起音频/转写服务，也不读采集状态。
      if (!watcher.running) {
        return { running: false, loading: false, engine: asrEngine(), events: [] }
      }
      let status = { running: false, loading: false, engine: asrEngine(), error: '' }
      let events = []
      try {
        await ensureAudioService()
        status = await fetch(audioUrl() + '/asr/status', { signal: AbortSignal.timeout(4000) }).then((r) => r.json())
        const payload = await fetch(audioUrl() + '/asr/events?since=0', { signal: AbortSignal.timeout(4000) }).then((r) => r.json())
        // dsh-speech lines are transcribed here, not by the sidecar: its event
        // ring stays empty, so read the Host ring this plugin maintains.
        const asrEvents = (hostAsrEngine(audioActiveEngine)
          ? watcher.dshSpeechRecent.slice()
          : (Array.isArray(payload.events) ? payload.events : []))
          .filter((event) => audioEventRoute(event))
          .sort((a, b) => a.t - b.t).slice(-6)
        // Subtitles seen by the change sampler in the same window, used to
        // correct transcripts (OCR reads the exact characters).
        const subtitles = watcher.textEvents.filter((event) => !isGeneratedOcr(event.band)).map((event) => ({ at: event.at, text: event.text }))
        const fused = [...fuseSpeechWithSubtitles(asrEvents.filter((event) => event.channel === 'game'), subtitles),
          ...asrEvents.filter((event) => event.channel !== 'game')].sort((a, b) => a.t - b.t)
        const usedSubtitles = new Set(fused.filter((event) => event.source === 'ocr').map((event) => normalizeForCompare(event.text)))
        const unmatched = subtitles
          .filter((subtitle) => !usedSubtitles.has(normalizeForCompare(subtitle.text)))
          .filter((subtitle) => asrEvents.length === 0 || subtitle.at >= (Number(asrEvents[0].t) || 0) - 8000)
          .map((subtitle) => ({
            id: 0,
            t: subtitle.at,
            durSec: 0,
            ms: 0,
            text: subtitle.text,
            source: 'subtitle',
          }))
        events = [...fused, ...unmatched].sort((left, right) => (left.t || 0) - (right.t || 0)).slice(-8)
      } catch (error) {
        status.error = error instanceof Error ? error.message : String(error)
      }
      return {
        running: Boolean(status.running),
        loading: Boolean(status.loading),
        engine: status.engine || asrEngine(),
        ...(status.vad ? { vad: String(status.vad) } : {}),
        ...(status.vadNote ? { vadNote: String(status.vadNote) } : {}),
        ...(status.tags ? { tags: status.tags } : {}),
        ...(status.channels ? { asrChannels: status.channels } : {}),
        ...(Number(status.artifacts) ? { artifacts: Number(status.artifacts) } : {}),
        ...(status.lastArtifact ? { lastArtifact: String(status.lastArtifact) } : {}),
        ...(watcher.soundReady || watcher.soundError
          ? { sound: { engine: 'ced', ready: watcher.soundReady, ...(watcher.soundError ? { error: watcher.soundError } : {}) } }
          : {}),
        events,
        ...(status.error || watcher.audioError ? { error: String(status.error || watcher.audioError) } : {}),
      }
    },
  })

  ctx.tools.register({
    name: 'game_clues',
    description:
      'Structured clues for the puzzle in progress: numbers, dates, Roman numerals, symbols, colours, directions and written rules. '
      + 'Every clue must cite the evidence it came from (evId from game_evidence, or cl: an already-recorded clue). '
      + 'A clue with no evidence can only be stored as a hypothesis (layer=hypothesis), and hypotheses are never shown in the prompt. '
      + 'action=add records one clue, list shows the table, book shows the current clue notebook with timestamps and evidence, link attaches a clue to a puzzle, drop removes a wrong reading. '
      + 'Only available in horror-puzzle mode.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'add', 'book', 'link', 'drop'], description: 'list the clue table, add one clue, show the clue notebook, link a clue to a puzzle, or drop a clue.' },
        kind: { type: 'string', enum: CLUE_KINDS, description: 'What kind of clue this is.' },
        value: { type: 'string', description: 'The clue itself, e.g. "2413", "MMXX", "△□", "红色", "顺时针".' },
        location: { type: 'string', description: 'Where it was seen, e.g. 书房 / 走廊. Optional but useful in the digest.' },
        evidence: { type: 'array', items: { type: 'string' }, description: 'Required for an observation: evIds from game_evidence (ev_000412).' },
        layer: { type: 'string', enum: ['observation', 'inference', 'hypothesis'], description: 'observation = has evidence; inference = follows from observations; hypothesis = a guess (no evidence).' },
        clueId: { type: 'string', description: 'action=link/drop: the clue id, e.g. c_003.' },
        puzzleId: { type: 'string', description: 'action=link: the puzzle id, e.g. p_001.' },
        limit: { type: 'integer', description: 'action=list: how many clues to show (1–100, default 40).' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          reason: { type: 'string' },
          created: { type: 'boolean' },
          updated: { type: 'boolean' },
          clue: { type: 'object', additionalProperties: true },
          clues: { type: 'array', items: { type: 'object', additionalProperties: true } },
          puzzles: { type: 'array', items: { type: 'object', additionalProperties: true } },
          digest: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        if (!value.ok) {
          const reason = String(value.reason || 'unknown').replace(/[。.!！?？]+$/, '')
          return [{ type: 'text', text: '没有写入：' + reason + '。' }]
        }
        if (value.action === 'add') {
          const clue = value.clue || {}
          const note = value.created ? '已记下' : '已更新'
          const layer = clue.layer === 'hypothesis' ? '（假设，不进摘要）' : clue.layer === 'inference' ? '（推断）' : '（观察）'
          return [{ type: 'text', text: `${note}线索 ${clue.clueId || ''} ${clue.kind || ''}：${clue.value || ''}${layer}\n${value.digest || ''}` }]
        }
        if (value.action === 'link') {
          return [{ type: 'text', text: '已把线索连到谜题。\n' + (value.digest || '') }]
        }
        if (value.action === 'drop') {
          return [{ type: 'text', text: '已删除这条线索。\n' + (value.digest || '') }]
        }
        if (value.action === 'book') {
          const clues = Array.isArray(value.clues) ? value.clues : []
          if (clues.length === 0) return [{ type: 'text', text: '本局线索簿还是空的。看到关键事实后用 game_evidence 取证，再用 action=add 记一条。' }]
          const lines = clues.map((clue) => {
            const when = clue.lastSeen ? new Date(clue.lastSeen).toLocaleTimeString('zh-CN', { hour12: false }) : '--:--:--'
            return `- [${when}] ${clue.reviewStatus === 'invalidated' ? '［已撤下，不作线索］' : ''}${clue.value}${clue.location ? '（' + clue.location + '）' : ''} · 证据 ${(clue.evidence || []).join(',') || '无'}`
          })
          return [{ type: 'text', text: '本局线索簿：\n' + lines.join('\n') }]
        }
        const clues = Array.isArray(value.clues) ? value.clues : []
        if (clues.length === 0) return [{ type: 'text', text: '还没有线索。看到数字/符号先用 game_evidence 取证，再用 action=add 记一条。' }]
        const lines = clues.map((clue) => {
          const layer = clue.layer === 'hypothesis' ? '假设' : clue.layer === 'inference' ? '推断' : '观察'
          const links = (clue.linkedPuzzles || []).join(',')
          return `- ${clue.clueId} ${clue.kind}：${clue.reviewStatus === 'invalidated' ? '［已撤下，不作线索］' : ''}${clue.value}${clue.location ? '（' + clue.location + '）' : ''} · ${layer}${links ? ' · 谜题 ' + links : ''} · 证据 ${(clue.evidence || []).join(',') || '无'}`
        })
        return [{ type: 'text', text: lines.join('\n') + '\n\n' + (value.digest || '') }]
      },
    },
    async execute(args) {
      if (!puzzleMode()) {
        return { ok: false, action: args.action || 'list', reason: '线索表只在恐怖解谜模式下可用：先用 game_config 把 gameMode 切到 horror-puzzle' }
      }
      await ensurePuzzleLoaded()
      const action = ['add', 'book', 'link', 'drop'].includes(args.action) ? args.action : 'list'
      if (action === 'list' || action === 'book') {
        const limit = Math.max(1, Math.min(100, Math.round(Number(args.limit) || 40)))
        return {
          ok: true,
          action,
          clues: puzzleState.clues.slice(-limit),
          puzzles: puzzleState.puzzles,
          digest: puzzleDigestCache,
        }
      }
      if (action === 'link') {
        const linked = linkClueToPuzzle(puzzleState.puzzles, puzzleState.clues, String(args.puzzleId || ''), String(args.clueId || ''))
        if (!linked.ok) return { ok: false, action, reason: linked.reason }
        puzzleState.puzzles = linked.puzzles
        puzzleState.clues = linked.clues
        // Linking the first clue is confirmed progress: the puzzle moves from
        // "seen" to "being worked", while solved/abandoned stay untouched.
        const linkedPuzzle = puzzleState.puzzles.find((row) => row.puzzleId === String(args.puzzleId || ''))
        if (linkedPuzzle && linkedPuzzle.status === 'unsolved') {
          puzzleState.puzzles = puzzleState.puzzles.map((row) => row.puzzleId === linkedPuzzle.puzzleId
            ? { ...row, status: 'candidate' }
            : row)
          void appendDecision({ t: Date.now(), kind: 'puzzle-progress', puzzleId: linkedPuzzle.puzzleId, status: 'candidate', reason: 'clue-linked' })
        }
        await savePuzzleState('clue-linked')
        return { ok: true, action, digest: puzzleDigestCache }
      }
      if (action === 'drop') {
        const id = String(args.clueId || '').trim()
        const before = puzzleState.clues.length
        puzzleState.clues = puzzleState.clues.filter((clue) => clue.clueId !== id)
        puzzleState.puzzles = puzzleState.puzzles.map((puzzle) => ({
          ...puzzle,
          clues: (puzzle.clues || []).filter((clueId) => clueId !== id),
        }))
        if (puzzleState.clues.length === before) {
          return { ok: false, action, reason: '没有这条线索：' + (id || '(空)') }
        }
        await savePuzzleState('clue-dropped')
        return { ok: true, action, digest: puzzleDigestCache }
      }
      // add
      const budget = spendPuzzleWrite()
      if (!budget.ok) return { ok: false, action: 'add', reason: budget.reason }
      const evidenceIds = Array.isArray(args.evidence) ? args.evidence.map((id) => String(id)) : []
      const missing = evidenceIds.filter((id) => evidence.get(id) === null)
      if (evidenceIds.some((id) => clueSourceNoise(evidence.get(id) || {}))) {
        return { ok: false, action: 'add', reason: '依据包含已确认的网页或界面文字，请改用游戏内证据。' }
      }
      const layer = typeof args.layer === 'string' ? args.layer : (evidenceIds.length > 0 ? 'observation' : 'hypothesis')
      if (evidenceIds.length === 0 && layer !== 'hypothesis') {
        return {
          ok: false,
          action: 'add',
          reason: '没有证据的判断只能写 hypothesis：先用 game_evidence 找到 evId，或把 layer 改成 hypothesis。',
        }
      }
      if (missing.length > 0) {
        return {
          ok: false,
          action: 'add',
          reason: '这些 evId 不在证据环里：' + missing.join('、') + '（会话太久被清理，或 id 写错了）。用 game_evidence list 重新查。',
        }
      }
      for (const evidenceId of evidenceIds) pinEvidenceFrame(evidenceId)
      const result = upsertClue(puzzleState.clues, {
        kind: args.kind,
        value: args.value,
        location: args.location,
        evidence: evidenceIds,
        evidenceScope: watcher.running && evidenceIds.every((id) => evidence.get(id)?.contextId === clueEvidenceScope) ? clueEvidenceScope : undefined,
        layer,
      })
      if (result.clue === null) return { ok: false, action: 'add', reason: '这条线索没有值：value 不能为空。' }
      puzzleState.clues = result.clues
      await savePuzzleState('clue-added')
      return {
        ok: true,
        action: 'add',
        created: result.created,
        updated: result.updated,
        clue: result.clue,
        digest: puzzleDigestCache,
        ...(result.coerced ? { reason: '没有证据，已强制按 hypothesis 存（不进摘要）。' } : {}),
      }
    },
  })

  ctx.tools.register({
    name: 'game_puzzle',
    description:
      'The puzzle list for the game in progress. action=define creates or updates one puzzle (location + description + clueIds); '
      + 'action=read shows a puzzle with its clues; action=list shows all open puzzles and the digest. '
      + 'action=solve runs the deterministic solver on a constraints object (spec §8.1) and returns only status/count — never the answer; '
      + 'the candidate is sealed into the answer vault. action=verify checks a guess the player typed. '
      + 'action=advance_hint raises the hint level only when the player themselves asked within the last two minutes (the plugin verifies the message id); playerRequest must quote their words, never invent them. L0–L2 reveal nothing, '
      + 'L3 a method, L4 a masked answer, L5 the full answer. action=solve_done marks a puzzle solved by the player. '
      + 'Only available in horror-puzzle mode.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'read', 'define', 'solve', 'verify', 'advance_hint', 'solve_done'], description: 'list puzzles, read one, define one, solve constraints, verify a candidate, advance the hint level, or mark solved.' },
        puzzleId: { type: 'string', description: 'Puzzle id, e.g. p_001 (required for every action except list).' },
        description: { type: 'string', description: 'action=define: what the puzzle is, e.g. "四位数密码锁".' },
        location: { type: 'string', description: 'action=define: where it is, e.g. 书房.' },
        target: { type: 'string', description: 'action=define: what the player must enter/do to pass it, e.g. "四位数密码" or "按顺序踩格".' },
        clues: { type: 'array', items: { type: 'string' }, description: 'action=define: clue ids that belong to this puzzle.' },
        hintLevel: { type: 'integer', description: 'action=define: starting hint level 0–5 (defaults to puzzleHintDefault).' },
        constraints: { type: 'object', additionalProperties: true, description: 'action=solve: the §8.1 DSL object ({kind, domain, constraints}); see the puzzle-mode appendix for the supported kinds.' },
        candidate: { type: 'string', description: 'action=verify: the answer the player typed (digits or text).' },
        playerRequest: { type: 'string', description: 'action=advance_hint: the player\'s own words asking for a hint. Required — the model cannot raise a level by itself.' },
        levels: { type: 'integer', description: 'action=advance_hint: how many levels to raise (default 1).' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          reason: { type: 'string' },
          created: { type: 'boolean' },
          puzzle: { type: 'object', additionalProperties: true },
          puzzles: { type: 'array', items: { type: 'object', additionalProperties: true } },
          clues: { type: 'array', items: { type: 'object', additionalProperties: true } },
          digest: { type: 'string' },
          puzzleId: { type: 'string' },
          status: { type: 'string' },
          hintLevel: { type: 'integer' },
          solver: { type: 'object', additionalProperties: true },
          hint: { type: 'object', additionalProperties: true },
          match: { type: 'boolean' },
          playerRequest: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        const reason = String(value.reason || 'unknown').replace(/[。.!！?？]+$/, '')
        if (!value.ok) return [{ type: 'text', text: '没有执行：' + reason + '。' }]
        if (value.action === 'define') {
          const puzzle = value.puzzle || {}
          const linkNote = (puzzle.clues || []).length > 0 ? `已挂上 ${(puzzle.clues || []).length} 条线索。` : '还没有挂线索，用 game_clues action=link 把线索连进来。'
          return [{
            type: 'text',
            text: `${value.created ? '已登记' : '已更新'} ${puzzle.puzzleId || ''} ${puzzle.location ? puzzle.location + '·' : ''}${puzzle.description || ''}`
              + `（提示 L${puzzle.hintLevel ?? 0}）。${linkNote}` + (value.digest ? '\n' + value.digest : ''),
          }]
        }
        if (value.action === 'solve') {
          const solver = value.solver || {}
          const label = solverStatusLabel(String(solver.status || ''))
          const extra = solver.status === 'unique'
            ? '候选已封存（不会出现在对话里）。玩家要提示时按等级揭示。'
            : solver.status === 'multiple'
              ? '线索不足：先补线索，不要放宽约束去凑答案。'
              : solver.status === 'none'
                ? '约束自相矛盾：线索可能读错，先用 game_evidence 回看那一帧。'
                : (solver.reason || '')
          return [{
            type: 'text',
            text: `求解 ${value.puzzleId}：${label}（${solver.count ?? 0}）${solver.elapsedMs ? ' · ' + solver.elapsedMs + 'ms' : ''}\n${extra}`,
          }]
        }
        if (value.action === 'verify') {
          return [{ type: 'text', text: value.match ? `匹配：${value.puzzleId} 的答案对上了，已标记为已解。` : `不匹配：${value.puzzleId} 的候选与约束不符。` }]
        }
        if (value.action === 'advance_hint') {
          const hint = value.hint || null
          const text = hint && hint.text ? '\n提示文本（由插件生成，不要自行改写答案）：' + hint.text : '\n这一级只给方向，不揭示答案。'
          return [{ type: 'text', text: `提示等级已到 L${value.hintLevel ?? '?'}（玩家要求：${(value.playerRequest || '').slice(0, 60)}）。${text}` }]
        }
        if (value.action === 'solve_done') {
          return [{ type: 'text', text: `已把 ${value.puzzleId} 标记为已解。` }]
        }
        if (value.action === 'read') {
          const puzzle = value.puzzle || {}
          const clues = Array.isArray(value.clues) ? value.clues : []
          const lines = clues.map((clue) => `- ${clue.clueId} ${clue.kind}：${clue.value}${clue.location ? '（' + clue.location + '）' : ''}`)
          return [{
            type: 'text',
            text: `${puzzle.puzzleId} ${puzzle.location ? puzzle.location + '·' : ''}${puzzle.description}（提示 L${puzzle.hintLevel ?? 0}，${puzzle.status || 'unsolved'}）`
              + (lines.length > 0 ? '\n线索：\n' + lines.join('\n') : '\n还没有线索连到这个谜题。'),
          }]
        }
        const puzzles = Array.isArray(value.puzzles) ? value.puzzles : []
        if (puzzles.length === 0) return [{ type: 'text', text: '还没有登记谜题。看到锁/机关先用 action=define 建一个，再把线索 link 进去。' }]
        const lines = puzzles.map((puzzle) => `- ${puzzle.puzzleId} ${puzzle.location ? puzzle.location + '·' : ''}${puzzle.description} · ${puzzle.status || 'unsolved'} · L${puzzle.hintLevel ?? 0} · 线索 ${(puzzle.clues || []).length}`)
        return [{ type: 'text', text: lines.join('\n') + (value.digest ? '\n\n' + value.digest : '') }]
      },
    },
    async execute(args) {
      if (!puzzleMode()) {
        return { ok: false, action: args.action || 'list', reason: '谜题表只在恐怖解谜模式下可用：先用 game_config 把 gameMode 切到 horror-puzzle' }
      }
      await ensurePuzzleLoaded()
      const ALLOWED = ['list', 'read', 'define', 'solve', 'verify', 'advance_hint', 'solve_done']
      const action = ALLOWED.includes(args.action) ? args.action : 'list'
      if (action === 'list') {
        return { ok: true, action, puzzles: puzzleState.puzzles, digest: puzzleDigestCache, scope: puzzleScope.snapshot() }
      }
      const puzzle = puzzleState.puzzles.find((row) => row.puzzleId === String(args.puzzleId || ''))
      if (!puzzle && action !== 'define') {
        return { ok: false, action, reason: '没有这个谜题：' + (args.puzzleId || '(空)') + '；先用 action=define 建一个。' }
      }
      if (action === 'read') {
        const byId = new Map(puzzleState.clues.filter((clue) => clue.reviewStatus !== 'invalidated').map((clue) => [clue.clueId, clue]))
        const linkedClues = (puzzle.clues || []).map((id) => byId.get(id)).filter(Boolean)
        const evidenceIds = [...new Set(linkedClues.flatMap((clue) => (Array.isArray(clue.evidence) ? clue.evidence : [])))].slice(-40)
        const hint = puzzleScope.hintLevel({
          puzzleId: puzzle.puzzleId,
          segmentSeq: watcher.segmentSeq,
          room: puzzle.location || '',
          at: Date.now(),
        })
        return {
          ok: true,
          action,
          puzzle: {
            puzzleId: puzzle.puzzleId,
            roomId: puzzle.location || '',
            segmentId: watcher.segmentSeq,
            target: puzzle.target || '',
            description: puzzle.description,
            status: puzzle.status || 'unsolved',
            evidenceIds,
            linkedClues: (puzzle.clues || []).length,
            registeredHintLevel: Number(puzzle.hintLevel) || 0,
            authorizedHintLevel: hint.level,
            hintAuthorized: hint.authorized,
            authorization: puzzleScope.snapshot().authorization,
          },
          clues: linkedClues,
          digest: puzzleDigestCache,
          scope: puzzleScope.snapshot(),
        }
      }

      const replacePuzzle = (next) => {
        puzzleState.puzzles = puzzleState.puzzles.map((row) => (row.puzzleId === next.puzzleId ? next : row))
      }

      if (action === 'define') {
        const budget = spendPuzzleWrite()
        if (!budget.ok) return { ok: false, action, reason: budget.reason }
        const result = upsertPuzzle(puzzleState.puzzles, {
          description: args.description,
          location: args.location,
          target: args.target,
          clues: args.clues,
          hintLevel: Number.isFinite(Number(args.hintLevel)) ? Number(args.hintLevel) : puzzleHintDefault(),
        })
        if (result.puzzle === null) return { ok: false, action, reason: 'description 不能为空：一句话说清这是什么机关。' }
        puzzleState.puzzles = result.puzzles
        puzzleScope.open({
          puzzleId: result.puzzle.puzzleId,
          room: result.puzzle.location || '',
          segmentSeq: watcher.segmentSeq,
          at: Date.now(),
        })
        await savePuzzleState('puzzle-defined')
        return { ok: true, action, created: result.created, puzzle: result.puzzle, digest: puzzleDigestCache, scope: puzzleScope.snapshot() }
      }

      if (action === 'solve') {
        const budget = spendPuzzleWrite()
        if (!budget.ok) return { ok: false, action, reason: budget.reason }
        if (!args.constraints || typeof args.constraints !== 'object') {
          return { ok: false, action, reason: 'solve 需要 constraints 对象（§8.1 DSL：kind/domain/constraints）。' }
        }
        const result = await runSolver(args.constraints)
        const publicSolver = {
          status: result.status,
          count: Number(result.count) || 0,
          reason: String(result.reason || ''),
          elapsedMs: Number(result.elapsedMs) || 0,
        }
        let sealed = null
        if (result.status === 'unique' && Array.isArray(result.candidates) && result.candidates.length === 1) {
          sealed = vault.seal(puzzle.puzzleId, result.candidates[0], Date.now())
          rememberVaultMeta(puzzle.puzzleId, sealed)
        }
        const next = {
          ...puzzle,
          constraints: args.constraints,
          solverResult: publicSolver,
          vault: sealed || puzzle.vault || null,
          status: result.status === 'unique' ? 'candidate' : puzzle.status,
        }
        replacePuzzle(next)
        await savePuzzleState('puzzle-solved-constraints')
        if (result.status === 'unique') notifyPuzzleSolvable(next)
        return {
          ok: true,
          action,
          puzzleId: next.puzzleId,
          status: next.status,
          hintLevel: next.hintLevel,
          solver: publicSolver,
          reason: result.status === 'none'
            ? '无解：线索可能读错，请回看证据帧'
            : result.status === 'multiple' ? '线索不足，存在多个候选' : '',
        }
      }

      if (action === 'verify') {
        const candidate = String(args.candidate === undefined || args.candidate === null ? '' : args.candidate).trim()
        if (candidate === '') return { ok: false, action, reason: 'verify 需要 candidate：玩家试的答案。' }
        const normalize = (value) => String(value).replace(/\s+/g, '').toUpperCase()
        let match = false
        let why = ''
        const plain = vault.plaintext(puzzle.puzzleId)
        if (plain !== null) {
          match = normalize(plain) === normalize(candidate)
          if (!match) why = '与已封存的解不一致'
        } else if (puzzle.constraints && typeof puzzle.constraints === 'object') {
          const verdict = verifyPuzzleSpec(puzzle.constraints, candidate)
          match = verdict.match === true
          why = verdict.reason || ''
        } else {
          return { ok: false, action, reason: '这个谜题还没有可验证的约束：先 solve 一次。' }
        }
        if (match) {
          replacePuzzle(markSolved(puzzle, Date.now()))
          await savePuzzleState('puzzle-verified')
          void appendDecision({ t: Date.now(), kind: 'puzzle-solved', puzzleId: puzzle.puzzleId })
        }
        return { ok: true, action, puzzleId: puzzle.puzzleId, match, status: match ? 'solved' : puzzle.status, reason: why }
      }

      if (action === 'advance_hint') {
        const request = String(args.playerRequest || '').trim()
        if (request === '') {
          return { ok: false, action, reason: '需要玩家明确要求才能提高提示等级：把玩家原话传进 playerRequest。' }
        }
        // The words must come from a real player turn this plugin observed: a
        // model-written request, or a request carried over from another room, is
        // not an authorization. The id was recorded on the flat/nested player
        // event and pairs with the same puzzle/segment scope.
        const askAge = watcher.puzzle.lastPlayerAskAt > 0 ? Date.now() - watcher.puzzle.lastPlayerAskAt : Infinity
        if (!watcher.puzzle.lastPlayerAskId || askAge > HINT_AUTH_TTL_MS) {
          return {
            ok: false,
            action,
            reason: '提示升级需要玩家本人最近 2 分钟内的消息；现在没有可核验的玩家消息 id，不能由模型自行升级。',
            lastPlayerAskAgeSeconds: Number.isFinite(askAge) ? Math.round(askAge / 1000) : null,
          }
        }
        const step = Number.isFinite(Number(args.levels))
          ? Math.max(1, Math.min(5, Math.round(Number(args.levels))))
          : 1
        const targetLevel = Math.min(5, (Number(puzzle.hintLevel) || 0) + step)
        puzzleScope.open({
          puzzleId: puzzle.puzzleId,
          room: puzzle.location || '',
          segmentSeq: watcher.segmentSeq,
          at: Date.now(),
        })
        const authorization = puzzleScope.authorize({
          puzzleId: puzzle.puzzleId,
          level: targetLevel,
          segmentSeq: watcher.segmentSeq,
          room: puzzle.location || '',
          at: Date.now(),
        })
        if (!authorization.ok) {
          return { ok: false, action, reason: '提示授权失效：' + authorization.reason, targetLevel }
        }
        const budget = spendPuzzleWrite()
        if (!budget.ok) return { ok: false, action, reason: budget.reason }
        const advanced = advanceHint(puzzle, {
          playerRequest: request,
          levels: step,
        }, Date.now())
        if (!advanced.ok) return { ok: false, action, reason: advanced.reason }
        const level = advanced.puzzle.hintLevel
        const peek = vault.peek(puzzle.puzzleId, level)
        if (level >= 4 && peek.missing) {
          return {
            ok: false,
            action,
            reason: '答案明文不在内存（插件重启会丢失明文，或这个谜题还没 solve）：先 action=solve 重新封存，再提高提示等级。',
            hintLevel: puzzle.hintLevel,
          }
        }
        if (peek.reveals !== null && peek.reveals !== undefined) {
          vault.recordReveal(puzzle.puzzleId, { level, playerRequest: request, at: Date.now() })
          const meta = puzzleVaultMeta[puzzle.puzzleId]
          if (meta) {
            meta.revealed = [...(Array.isArray(meta.revealed) ? meta.revealed : []), { level, at: Date.now(), playerRequest: request.slice(0, 160) }]
          }
        }
        replacePuzzle(advanced.puzzle)
        await savePuzzleState('puzzle-hint')
        void appendDecision({
          t: Date.now(),
          kind: 'hint',
          puzzleId: puzzle.puzzleId,
          from: puzzle.hintLevel,
          hintLevel: level,
          playerRequest: request.slice(0, 120),
          playerMessageId: authorization.playerMessageId,
          segmentSeq: watcher.segmentSeq,
        })
        return {
          ok: true,
          action,
          puzzleId: puzzle.puzzleId,
          hintLevel: level,
          playerRequest: request,
          status: advanced.puzzle.status,
          hint: peek.reveals === null || peek.reveals === undefined
            ? { level }
            : { level: peek.level, kind: peek.reveals, text: peek.text },
        }
      }

      // solve_done: the player says the puzzle is finished; no answer needed.
      replacePuzzle(markSolved(puzzle, Date.now()))
      await savePuzzleState('puzzle-solved-done')
      void appendDecision({ t: Date.now(), kind: 'puzzle-solved', puzzleId: puzzle.puzzleId, reason: 'solve_done' })
      return { ok: true, action: 'solve_done', puzzleId: puzzle.puzzleId, status: 'solved', hintLevel: puzzle.hintLevel }
    },
  })

  ctx.tools.register({
    name: 'game_world',
    description:
      'Rooms, exits and items for the game in progress. action=map lists the room graph; action=here reports (or re-infers from an observation with evidence) '
      + 'which room the player is in; action=add_room registers a room with evidence; action=link_rooms connects two rooms; action=acquire records an item the player picked up; '
      + 'action=use marks an item as used. The model observes, the plugin keeps the graph consistent. Only available in horror-puzzle mode.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['map', 'here', 'add_room', 'link_rooms', 'acquire', 'use'], description: 'read the map / current room, or write one observation.' },
        roomId: { type: 'string', description: 'Room id or name (add_room uses name; others may use either).' },
        name: { type: 'string', description: 'action=add_room: room name as the game shows it, e.g. 书房.' },
        otherRoomId: { type: 'string', description: 'action=link_rooms: the other room id or name.' },
        itemId: { type: 'string', description: 'action=acquire/use: item id or name.' },
        itemName: { type: 'string', description: 'action=acquire: item name as the game shows it.' },
        evidence: { type: 'array', items: { type: 'string' }, description: 'evIds supporting this observation (recommended for observations).' },
        text: { type: 'string', description: 'action=here: the dialogue/OCR text to infer the room from.' },
        changeKind: { type: 'string', description: 'action=here: the sampler change kind (cut/partial/…), if known.' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          reason: { type: 'string' },
          created: { type: 'boolean' },
          rooms: { type: 'array', items: { type: 'object', additionalProperties: true } },
          items: { type: 'array', items: { type: 'object', additionalProperties: true } },
          item: { type: 'object', additionalProperties: true },
          room: { type: 'object', additionalProperties: true },
          here: { type: 'string' },
          confidence: { type: 'number' },
          digest: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        if (!value.ok) {
          const reason = String(value.reason || 'unknown').replace(/[。.!！?？]+$/, '')
          return [{ type: 'text', text: '没有执行：' + reason + '。' }]
        }
        if (value.action === 'here') {
          return [{ type: 'text', text: (value.here ? '当前房间：' + value.here : '还判断不出在哪个房间') + '（置信度 ' + (value.confidence ?? 0) + '）\n' + (value.digest || '') }]
        }
        if (value.action === 'map') {
          const rooms = Array.isArray(value.rooms) ? value.rooms : []
          if (rooms.length === 0) return [{ type: 'text', text: '还没有房间。看到新房间用 action=add_room 记一个（带 evidence）。' }]
          const lines = rooms.map((room) => `- ${room.name}${value.here && (value.here === room.roomId || value.here === room.name) ? '（当前）' : ''}${(room.links || []).length ? ' → ' + (room.links || []).length + ' 个出口' : ''}`)
          return [{ type: 'text', text: lines.join('\n') + (value.digest ? '\n' + value.digest : '') }]
        }
        if (value.action === 'acquire' || value.action === 'use') {
          return [{ type: 'text', text: (value.action === 'acquire' ? (value.created ? '已记下道具：' : '已更新道具：') : '已标记使用：') + ((value.item && value.item.name) || '') + (value.digest ? '\n' + value.digest : '') }]
        }
        return [{ type: 'text', text: (value.created ? '已登记房间：' : '已更新房间：') + ((value.room && value.room.name) || value.here || '') + (value.digest ? '\n' + value.digest : '') }]
      },
    },
    async execute(args) {
      if (!puzzleMode()) return { ok: false, action: args.action || 'map', reason: '世界模型只在恐怖解谜模式下可用：先用 game_config 把 gameMode 切到 horror-puzzle' }
      await ensurePuzzleLoaded()
      const action = ['map', 'here', 'add_room', 'link_rooms', 'acquire', 'use'].includes(args.action) ? args.action : 'map'
      const byId = (key) => worldState.rooms.find((room) => room.roomId === key || room.name === key)
      if (action === 'map') {
        return { ok: true, action, rooms: worldState.rooms, items: worldState.items, here: worldState.here, digest: worldDigestLine() }
      }
      if (action === 'here') {
        const inferred = inferHere(worldState, {
          changeKind: String(args.changeKind || ''),
          text: String(args.text || ''),
          evidence: Array.isArray(args.evidence) ? args.evidence : [],
        })
        if (inferred.roomId && inferred.roomId !== worldState.here) {
          worldState.here = inferred.roomId
          await saveWorldState('here-inferred')
          void appendDecision({ t: Date.now(), kind: 'world-here', roomId: inferred.roomId, confidence: inferred.confidence })
        } else if (inferred.confidence < 0.5 && inferred.reason) {
          void appendDecision({ t: Date.now(), kind: 'world-here-unsure', reason: inferred.reason })
        }
        return {
          ok: true,
          action,
          here: worldState.here,
          confidence: inferred.confidence,
          reason: inferred.reason,
          rooms: worldState.rooms,
          digest: worldDigestLine(),
        }
      }
      const budget = spendPuzzleWrite()
      if (!budget.ok) return { ok: false, action, reason: budget.reason }
      if (action === 'add_room') {
        const result = upsertRoom(worldState.rooms, { name: args.name || args.roomId, evidence: args.evidence }, Date.now())
        if (!result.room) return { ok: false, action, reason: '房间需要 name。' }
        worldState.rooms = result.rooms
        if (worldState.here === '') worldState.here = result.room.roomId
        await saveWorldState('room-added')
        return { ok: true, action, created: result.created, room: result.room, here: worldState.here, rooms: worldState.rooms, digest: worldDigestLine() }
      }
      if (action === 'link_rooms') {
        const linked = linkRooms(worldState.rooms, String(args.roomId || ''), String(args.otherRoomId || ''))
        if (!linked.ok) return { ok: false, action, reason: linked.reason }
        worldState.rooms = linked.rooms
        await saveWorldState('rooms-linked')
        return { ok: true, action, rooms: worldState.rooms, digest: worldDigestLine() }
      }
      if (action === 'acquire') {
        const result = acquireItem(worldState.items, { name: args.itemName || args.itemId, evidence: args.evidence }, Date.now())
        if (!result.item) return { ok: false, action, reason: '道具需要 itemName。' }
        worldState.items = result.items
        await saveWorldState('item-acquired')
        return { ok: true, action, created: result.created, item: result.item, digest: worldDigestLine() }
      }
      // use
      const used = useItem(worldState.items, String(args.itemId || args.itemName || ''), Date.now())
      if (!used.ok) return { ok: false, action, reason: used.reason }
      worldState.items = used.items
      await saveWorldState('item-used')
      const item = worldState.items.find((row) => row.itemId === (args.itemId || '') || row.name === (args.itemName || '')) || null
      return { ok: true, action, item, digest: worldDigestLine() }
    },
  })

  ctx.tools.register({
    name: 'game_classify',
    description:
      'Content classification for a room: main_story, bonus, bonus_menu, easter_egg, credits or debug. '
      + 'action=read lists the records; action=set classifies one room (explicit contentType, or observed features such as menu/credits/debug/fourthWall/bonus) with evidence. '
      + 'A revision is allowed but never silent: changing a type writes history. Only available in horror-puzzle mode.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['read', 'set'], description: 'read records or classify one room.' },
        roomId: { type: 'string', description: 'Room id or name.' },
        name: { type: 'string', description: 'Human-readable room name for the record.' },
        contentType: { type: 'string', enum: ['main_story', 'bonus', 'bonus_menu', 'easter_egg', 'credits', 'debug'], description: 'Explicit classification.' },
        features: { type: 'object', additionalProperties: true, description: 'Alternative to contentType: observed features (debug/credits/menu/bonus/fourthWall booleans).' },
        confidence: { type: 'number', description: 'Confidence 0–1; omitted derives from the evidence.' },
        evidence: { type: 'array', items: { type: 'string' }, description: 'evIds supporting the classification.' },
        reason: { type: 'string', description: 'Why this classification, one short line.' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          reason: { type: 'string' },
          record: { type: 'object', additionalProperties: true },
          records: { type: 'array', items: { type: 'object', additionalProperties: true } },
          changed: { type: 'boolean' },
          from: { type: 'string' },
          digest: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        if (!value.ok) {
          const reason = String(value.reason || 'unknown').replace(/[。.!！?？]+$/, '')
          return [{ type: 'text', text: '没有执行：' + reason + '。' }]
        }
        if (value.action === 'read') {
          const records = Array.isArray(value.records) ? value.records : []
          if (records.length === 0) return [{ type: 'text', text: '还没有内容分类记录。' }]
          const lines = records.map((record) => `- ${record.name || record.roomId}：${contentTypeLabel(record.contentType)}（${record.confidence}）${record.history && record.history.length ? ' · 改判过 ' + record.history.length + ' 次' : ''}`)
          return [{ type: 'text', text: lines.join('\n') }]
        }
        const record = value.record || {}
        const changedNote = value.changed ? `（由「${contentTypeLabel(value.from)}」改判，已写入 history）` : ''
        return [{ type: 'text', text: `已记录：${record.name || record.roomId} = ${contentTypeLabel(record.contentType)}（置信度 ${record.confidence}）${changedNote}` }]
      },
    },
    async execute(args) {
      if (!puzzleMode()) return { ok: false, action: args.action || 'read', reason: '内容分类只在恐怖解谜模式下可用：先用 game_config 把 gameMode 切到 horror-puzzle' }
      await ensurePuzzleLoaded()
      if (args.action !== 'set') {
        return { ok: true, action: 'read', records: contentTypes, digest: contentDigestLine() }
      }
      const budget = spendPuzzleWrite()
      if (!budget.ok) return { ok: false, action: 'set', reason: budget.reason }
      const roomKey = String(args.roomId || '').trim()
      if (roomKey === '') return { ok: false, action: 'set', reason: '需要 roomId（或房间名）。' }
      const previous = contentTypes.find((record) => record.roomId === roomKey || record.name === roomKey) || null
      const room = worldState.rooms.find((row) => row.roomId === roomKey || row.name === roomKey) || null
      const roomId = previous ? previous.roomId : (room ? room.roomId : roomKey)
      const name = String(args.name || (previous && previous.name) || (room && room.name) || roomKey).slice(0, 40)
      let classification
      if (args.features && typeof args.features === 'object') {
        classification = classifyContent({
          ...args.features,
          name,
          evidence: Array.isArray(args.evidence) ? args.evidence : args.features.evidence,
        })
      } else {
        const type = String(args.contentType || '')
        if (!['main_story', 'bonus', 'bonus_menu', 'easter_egg', 'credits', 'debug'].includes(type)) {
          return { ok: false, action: 'set', reason: 'contentType 不合法：需要 main_story/bonus/bonus_menu/easter_egg/credits/debug，或传 features。' }
        }
        classification = {
          contentType: type,
          confidence: Number.isFinite(Number(args.confidence)) ? Number(args.confidence) : 0.8,
          evidence: Array.isArray(args.evidence) ? args.evidence : [],
          reason: String(args.reason || ''),
        }
      }
      const revised = reviseContentType(previous, {
        roomId,
        name,
        contentType: classification.contentType,
        confidence: classification.confidence,
        evidence: classification.evidence,
        reason: String(args.reason || classification.reason || ''),
      }, Date.now())
      if (revised.record === null) return { ok: false, action: 'set', reason: '分类记录不合法（需要 roomId）。' }
      contentTypes = contentTypes.filter((record) => record.roomId !== roomId)
      contentTypes.push(revised.record)
      if (contentTypes.length > 40) contentTypes = contentTypes.slice(-40)
      await saveWorldState('content-classified')
      if (revised.changed) {
        void appendDecision({ t: Date.now(), kind: 'content-revised', roomId, from: revised.from, to: revised.record.contentType })
      }
      return { ok: true, action: 'set', record: revised.record, changed: revised.changed, from: revised.from || '', digest: contentDigestLine() }
    },
  })

  ctx.tools.register({
    name: 'game_evidence',
    description:
      'Evidence behind what was seen: every clue and subtitle observation in horror-puzzle mode gets an id (ev_000412), a timestamp, '
      + 'the saved frame, the region and the OCR score. Use action=get before a claim is made in a hint, or when the player asks '
      + '"where did you see that" — then read the returned frame with read_image. '
      + 'action=list walks the recent ring (filter by kind or window); action=search finds text by substring. '
      + 'Available in watch mode too, but it only records in horror-puzzle mode.',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        action: { type: 'string', enum: ['list', 'get', 'search'], description: 'list recent evidence, get one id, or search text.' },
        evId: { type: 'string', description: 'action=get: the evidence id, e.g. ev_000412.' },
        query: { type: 'string', description: 'action=search: substring to look for.' },
        sinceId: { type: 'string', description: 'action=list: only entries after this id.' },
        lastSec: { type: 'number', description: 'action=list: only the last N seconds (default 600).' },
        kind: { type: 'string', enum: ['clue', 'line', 'sound', 'frame'], description: 'action=list: filter by kind.' },
        limit: { type: 'integer', description: 'Maximum entries to return (1–200, default 40).' },
      },
      required: ['action'],
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: false,
        properties: {
          ok: { type: 'boolean' },
          action: { type: 'string' },
          count: { type: 'integer' },
          items: { type: 'array', items: { type: 'object', additionalProperties: true } },
          found: { type: 'boolean' },
          reason: { type: 'string' },
        },
        required: ['ok'],
      },
      render: (_args, value) => {
        if (!value.ok) return [{ type: 'text', text: '没有取到证据：' + (value.reason || 'unknown') + '。' }]
        if (value.action === 'get') {
          const item = value.items && value.items[0]
          if (!item) return [{ type: 'text', text: '这个 id 已经不在内存环里了（会话太久或被清理）。可以 game_evidence list 看还保留着哪些。' }]
          const clock = new Date(item.t).toTimeString().slice(0, 8)
          const frame = item.frame ? `帧：${item.frame}${item.frameExists === false ? '（文件已被清理，只能靠文字）' : '（可 read_image 看）'}` : '帧：无（音频来源）'
          return [{
            type: 'text',
            text: `[${clock}] ${item.evId} · ${item.source} · ${item.kind}${item.region ? ' · ' + item.region : ''}\n`
              + `文字：${item.text || '（空）'}${item.score ? `（OCR ${item.score}）` : ''}\n${frame}`,
          }]
        }
        const items = Array.isArray(value.items) ? value.items : []
        if (items.length === 0) {
          return [{
            type: 'text',
            text: value.action === 'search'
              ? '没有找到包含这段文字的证据。换个更短的关键词，或先 list 看最近入库了什么。'
              : '最近没有证据记录。解谜模式下读到的线索和字幕会自动入库。',
          }]
        }
        const lines = items.map((item) => {
          const clock = new Date(item.t).toTimeString().slice(0, 8)
          return `[${clock}] ${item.evId} ${item.kind}/${item.source}${item.region ? '@' + item.region : ''}：${item.text || '（空）'}`
        })
        const withFrames = items.filter((item) => item.frame).length
        return [{
          type: 'text',
          text: lines.join('\n') + `\n（共 ${value.count ?? items.length} 条，其中 ${withFrames} 条有帧；取单条用 action=get evId=…）`,
        }]
      },
    },
    async execute(args) {
      if (!puzzleMode()) {
        return {
          ok: false,
          action: 'list',
          reason: '陪看模式不记录证据；切到恐怖解谜模式（gameMode=horror-puzzle）后才会给线索和字幕分配 evId',
        }
      }
      const action = args && ['get', 'search'].includes(args.action) ? args.action : 'list'
      const limit = Math.max(1, Math.min(200, Math.round(Number(args && args.limit) || (action === 'list' ? 40 : 10))))
      const attach = async (entry) => {
        if (!entry.frame) return { ...entry, frameExists: false }
        try {
          await access(entry.frame)
          return { ...entry, frameExists: true }
        } catch {
          return { ...entry, frameExists: false }
        }
      }
      if (action === 'get') {
        const entry = evidence.get(String((args && args.evId) || ''))
        return {
          ok: true,
          action,
          found: entry !== null,
          items: entry === null ? [] : [await attach(entry)],
          count: entry === null ? 0 : 1,
        }
      }
      if (action === 'search') {
        const found = evidence.search(String(args.query || ''), { limit })
        const items = []
        for (const entry of found) items.push(await attach(entry))
        return { ok: true, action, items, count: items.length }
      }
      const lastSec = Number.isFinite(args.lastSec) ? Number(args.lastSec) : 600
      const listed = evidence.list({
        sinceId: String(args.sinceId || ''),
        lastSec,
        kind: String(args.kind || ''),
        limit,
      })
      const items = []
      for (const entry of listed) items.push(await attach(entry))
      return { ok: true, action, items, count: items.length }
    },
  })

  ctx.tools.register({
    name: 'game_config',
    description:
      'Inspect or change this plugin\'s own configuration. Use action `status` to check that the Host serves the plugin\'s settings namespace '
      + '(the configuration page needs it) and to read the current capture mode and targets. Use action `set` to persist new values. '
      + 'Online sampling parameters take effect the next time the player starts watching.',
    parameters: CONFIG_PARAMETERS,
    output: {
      schema: CONFIG_OUTPUT,
      render: (_args, value) => {
        const puzzle = value.values?.gameMode === 'horror-puzzle'
        const modeLine = puzzle
          ? `模式：恐怖解谜·叠加层（陪看照常；唤醒 ${value.values?.puzzleWakePolicy ?? 'coexist'} · 吐槽 ${value.values?.puzzleBanterPolicy ?? 'defer'} · OCR 优先 ${value.values?.puzzleOcrPriority ?? 'subtitle'}）· 游戏 ID ${value.values?.puzzleGameId || '(空)'} / 周目 ${value.values?.puzzlePlaythrough || '(空)'}`
          : `模式：陪看（默认）`
        const puzzleLine = puzzle
          ? `解谜：巡检 ${value.values?.puzzleScanSec ?? '?'} 秒 · 线索区域 ${value.values?.puzzleClueRegion ?? 'full'} · 暗图增强 ${value.values?.puzzleOcrEnhance ? '开' : '关'} · 回复上限 ${value.values?.puzzleMaxChars ?? '?'} 字 · 提示默认 L${value.values?.puzzleHintDefault ?? '?'} · 线索提醒间隔 ${value.values?.puzzleNoticeGapSec ?? '?'} 秒 · 惊吓静音 ${value.values?.puzzleScareMuteSec ?? '?'} 秒 · 惊吓反应 ${value.values?.puzzleScareReaction ? '开' : '关'} · 提示词附录 ≤${value.values?.puzzlePromptBudget ?? '?'} 字 · 配额${value.values?.puzzleShareQuota !== false ? '共用' : '独立'} · 剧透过滤${value.values?.puzzleSpoilerGuard !== false ? '开' : '关'}`
          : ''
        const lines = [
          `schema=${value.schemaLoaded ? 'loaded' : 'missing'} from ${value.schemaSource}; host namespace=${value.namespace ? 'served' : 'NOT served'}`,
          modeLine,
          `播放器跟踪 ${value.values?.autoVideoBox ? '开，每 ' + value.values.videoBoxIntervalSec + ' 秒检测' : '关'}`,
          ...(puzzleLine ? [puzzleLine] : []),
          `values: mode=${value.values?.captureMode ?? '?'}, window=${value.values?.windowCaptureBackend ?? 'bitblt'}, title=${JSON.stringify(value.values?.windowTitle ?? '')}, process=${JSON.stringify(value.values?.processName ?? '')}, interval=${value.values?.intervalMs ?? '?'}ms, threshold=${value.values?.changeThreshold ?? '?'}, minGap=${value.values?.minGapMs ?? '?'}ms, notify=${value.values?.autoNotify ? (value.values?.notifyUnlimited ? '实时·不限条数' : '限 ' + (value.values?.notifyMaxPer10Min ?? '?') + ' 条/10 分钟') : 'off'}${value.values?.autoNotify ? ` (间隔 ${value.values?.notifyMinGapMs ?? '?'}ms)` : ''}`,
          value.values?.retentionPreset && value.values.retentionPreset !== RETENTION_CUSTOM
            ? `保留：${retentionMinutes(value.values.retentionPreset)} 分钟档（磁盘 ${value.values?.keepFrames ?? '?'} 帧 · 内存 ${value.values?.frameHistory ?? '?'} 帧 · 事件 ${value.values?.eventCapacity ?? '?'} 条 · 文字 ${value.values?.keepTextEvents ?? '?'} 条）· OCR 每次 ${value.values?.ocrBatchSize ?? '?'} 帧（缓冲 ${value.values?.keepOcrBands ?? '?'}）· 静音 ${value.values?.muteAfter ?? '?'} 次`
            : `保留：自定义 · 磁盘 ${value.values?.keepFrames ?? '?'} 帧 · 内存 ${value.values?.frameHistory ?? '?'} 帧 · 事件 ${value.values?.eventCapacity ?? '?'} 条 · 文字 ${value.values?.keepTextEvents ?? '?'} 条 · OCR 每次 ${value.values?.ocrBatchSize ?? '?'} 帧（缓冲 ${value.values?.keepOcrBands ?? '?'}）· 静音 ${value.values?.muteAfter ?? '?'} 次`,
          `唤醒：${value.values?.autoNotify ? '开' : '关'} · ${WAKE_PROMPT_PRESETS[value.values?.wakePromptPreset]?.label || (value.values?.useCustomWakePrompt ? '自定义' : '搭子')}提示词${value.values?.wakePromptPreset === 'custom' && value.values?.wakePrompt ? '（' + String(value.values.wakePrompt).slice(0, 24) + '…）' : ''} · 实际 ${String(value.values?.wakePromptEffective ?? '').length} 字 · 间隔 ${Math.round(notifyMinGapMs() / 1000)} 秒${value.values?.shadowMode ? ' · 全局影子运行（不发）' : ''} · 文本唤醒 ${value.values?.textWakeEnabled === false ? '关' : '开'}（阈值 ${value.values?.textWakeMinScore ?? 45}、间隔 ${value.values?.textWakeGapSec ?? 60} 秒、${value.values?.textWakeMaxPer10Min ?? 6} 条/10 分钟）${value.values?.changeDrift === false ? '' : ' · 长基线 ' + (value.values?.changeDriftSec ?? 4) + ' 秒'}${value.values?.wakeMergeWhileBusy === false ? '' : ' · 忙时合并'}`,
          `静默整理：${value.values?.silentReviewEnabled ? '开（不发言，只记线索和回复复盘）' : '关'}`,
          `记忆整理：${value.values?.memoryConsolidate ? '开 · 后台单次调用写前情，失败退避 · 已尝试 ' + consolidateState.attempts + ' 次' + (consolidateState.disabled ? ' · 本局已停用' : '') : '关'}`,
          `人味：${value.values?.toneEnabled ? '开（' + (value.values?.toneStrength === 'normal' ? '中' : '轻') + '，只给 🐟 气泡加语气字；禁区 引号/数字 ' + (value.values?.toneGuardSpans === false ? '关' : '开') + '、沉重词 ' + (value.values?.toneGuardSerious === false ? '关' : '开') + '）' : '关'}`,
          `语音进唤醒 ${value.values?.wakeSpeechSec ?? '?'} 秒 / ${value.values?.wakeSpeechLines ?? '?'} 句 · 播报上限 ${value.values?.wakeMaxChars ?? '?'} 字 · OCR band ${value.values?.ocrBandRect ? value.values.ocrBandRect : (value.values?.ocrBandTop ?? '?') + '~' + (value.values?.ocrBandBottom ?? '?')} · 遮罩 ${JSON.stringify(value.values?.maskWindows ?? '')} · 锁窗 ${value.values?.lockWindow ? '开' : '关'} · 热词 ${(value.values?.asrHotwords || '(空)').slice(0, 40)}${value.values?.asrHotwordsByVideo ? '（按视频）' : ''} · 动态热词 ${value.values?.dynamicHotwords ? '开' : '关'} · 置信度 ≥${value.values?.asrMinConfidence ?? 0.55}`,
          (() => {
            const frameMode = value.values?.ocrFrameMode ?? 'band'
            const frameLabel = OCR_FRAME_MODE_LABELS[frameMode] || OCR_FRAME_MODE_LABELS.band
            const stats = value.values?.ocrFrameStats || {}
            if (frameMode === 'band') return '文字读取：字幕条带（默认）'
            const engine = String(value.values?.ocrEngine ?? '')
            const cloudFull = frameMode === 'full' && engine === FLASH_OCR_ENGINE
            const xiaomiFull = frameMode === 'full' && engine === 'xiaomi-ocr'
            const cloudConsent = value.values?.ocrFrameCloudConsent === true
            const last = Number(stats.lastAt) > 0
              ? `${ago(Number(stats.lastAt))}前 ${stats.lastReason === 'change' ? (Number(stats.lastRegions) || 0) + ' 区' : '整帧'} / ${Number(stats.lastLines) || 0} 行`
              : '还没跑过'
            const base = `文字读取：${frameLabel}${frameMode === 'change' ? ' · 补扫 ' + (value.values?.ocrFrameSweepSec ?? DEFAULT_FRAME_SWEEP_SEC) + ' 秒' : ''} · 文字+位置去重 ${value.values?.ocrFrameDedupe === false ? '关' : '开'} · 最近 ${last} · 累计 ${Number(stats.passes) || 0} 次（整帧 ${Number(stats.fullPasses) || 0} / 局部 ${Number(stats.changePasses) || 0}）· 新记 ${Number(stats.kept) || 0} 行`
            if (cloudFull) {
              return base + (cloudConsent
                ? ` · 云端 DeepSeek 整帧（≤${value.values?.ocrFrameCloudMaxPer10Min ?? 6} 次/10 分钟）`
                : ' · 整帧上云未同意（实际退回字幕条带）')
            }
            if (xiaomiFull) return base + ' · 本地小米 OCR 整帧（慢，仅上下文，不写证据）'
            if (frameMode === 'change' && engine === 'xiaomi-ocr') return base + ' · 变化区域需要本地 RapidOCR（实际退回字幕条带）'
            if (engine !== 'rapidocr') return base + ' · 当前引擎不支持该模式（实际退回字幕条带）'
            return base
          })(),
          `听觉：情绪打标 ${value.values?.asrTags === false ? '关' : '开'} · 声音事件 ${value.values?.asrSounds === false ? '关' : '开'} · 静音判定 ${value.values?.asrVad ?? 'auto'} · 编造过滤 ${value.values?.asrArtifactFilter === false ? '关' : '开'} · 剧情依据 ${storyChannelLabels().length === 0 ? '(没有通道开)' : storyChannelLabels().join('/')}`,
          (() => {
            const engine = String(value.values?.asrEngine || '')
            if (engine === ASR_ENGINE_QWEN_CLOUD) {
              const hotwords = String(value.values?.asrHotwords || '').split(/[,，;；、\s]+/).filter((word) => word !== '').length
              const source = String(value.values?.asrQwenCloudKeySource || '')
              const keyState = value.values?.asrQwenCloudKeySet !== true ? '未配置'
                : source === 'credential' ? '已存 DSH 凭据库'
                  : source === 'environment' ? '来自环境变量'
                    : source === 'config' ? '旧版配置内明文（建议重新保存到凭据库）' : '已配置'
              return `语音转写：千问云 ASR（${value.values?.asrQwenCloudModel || QWEN_ASR_DEFAULT_MODEL}）· ${value.values?.asrQwenCloudBaseUrl || QWEN_ASR_DEFAULT_BASE_URL} · API Key ${keyState} · 热词 ${hotwords} 个（即时热词）`
            }
            if (engine === ASR_ENGINE_DEEPSEEK) return '语音转写：DeepSeek 官方云端 ASR'
            return `语音转写：${engine || '关'}`
          })(),
          `唤醒权重：疑问 ${value.values?.textWakeQuestionScore ?? TEXT_WAKE_DEFAULTS.questionScore} / 惊恐 ${value.values?.textWakeSurpriseScore ?? TEXT_WAKE_DEFAULTS.surpriseScore} / 自问自答 ${value.values?.textWakeSelfAskScore ?? TEXT_WAKE_DEFAULTS.selfAskScore} 分 · 插队 ${value.values?.textWakeUrgentBypass === false ? '关' : '开（门槛 ' + (value.values?.textWakeUrgentMinScore ?? TEXT_WAKE_DEFAULTS.urgentMinScore) + ' 分、间隔 ≥' + (value.values?.textWakeUrgentMinGapSec ?? TEXT_WAKE_DEFAULTS.urgentMinGapSec) + ' 秒）'}`,
          `回声过滤：${value.values?.echoSplitSentences === false ? '整句比对' : '先分句（片段 ≥' + (value.values?.echoMinClauseLength ?? ECHO_CLAUSE_DEFAULTS.minClauseLength) + ' 字、相似度 ≥' + (value.values?.echoMinClauseSimilarity ?? ECHO_CLAUSE_DEFAULTS.minClauseSimilarity) + '）'}`,
          `惊吓通道：闪屏 ${value.values?.flashWakeEnabled === false ? '关' : '开（间隔 ≥' + (value.values?.flashWakeGapSec ?? 60) + ' 秒、每 10 分钟 ≤' + (value.values?.flashWakeMaxPer10Min ?? 4) + ' 次' + (watcher.flashWake.count > 0 ? '、已用 ' + watcher.flashWake.count : '') + '）'} · 确认惊吓 ${value.values?.scareWakeEnabled === false ? '固定台词' : '模型说（兜底 ' + (value.values?.scareWakeFallbackSec ?? 4) + ' 秒）'}`,
          `小 VLM：${value.values?.visionVlm ? '开 · ' + (value.values?.visionVlmModel || '(未填模型)') + ' · 127.0.0.1:' + (value.values?.visionVlmPort ?? 11434) + ' · 每 10 分钟 ≤' + (value.values?.visionVlmMaxPer10Min ?? 6) + ' 次 · 超时 ' + (value.values?.visionVlmTimeoutMs ?? 12000) + 'ms · 调用 ' + (value.values?.visionCalls ?? 0) + ' / 成功 ' + (value.values?.visionStatsOk ?? 0) + ' / 超时 ' + (value.values?.visionStatsTimeout ?? 0) + ' / 跳过 ' + (value.values?.visionStatsSkipped ?? 0) + (value.values?.visionLastError ? ' · 最近错误 ' + value.values.visionLastError : '') : '关'}`,
          `主动唤醒：${value.values?.visionSalient ? '开 · 只报主体被破坏 · 每 10 分钟 ≤' + (value.values?.visionSalientMaxPer10Min ?? 12) + ' 次 · 间隔 ≥' + (value.values?.visionSalientGapSec ?? 8) + ' 秒 · 事后压 ' + (value.values?.visionSalientHoldSec ?? 6) + ' 秒 · 已叫 ' + salientGate.snapshot(Date.now()).wakes + ' 次、压掉普通唤醒 ' + watcher.salientSuppressed + ' 次' : '关'}`,
          `巡场：${value.values?.visionAmbient ? '开 · 每 ' + (value.values?.visionAmbientSec ?? 30) + ' 秒 · 带图唤醒后静默 ' + (value.values?.visionAmbientAfterWakeSec ?? 6) + ' 秒 · 每 10 分钟 ≤' + (value.values?.visionAmbientMaxPer10Min ?? 20) + ' 次' : '关'} · 最近一次描述 ${watcher.lastCaptionAt > 0 ? ago(watcher.lastCaptionAt) : '无'}`,
          '语义记忆：' + (value.values?.semanticEnabled ? (value.values?.semanticReady ? '就绪' : '没就绪（' + (value.values?.semanticReason || '?') + '）') + (value.values?.semanticShadow ? ' · 影子' : '') : '关'),
          `血腥/闪光快通道：${value.values?.goreFastChannel ? '开（低于常规阈值也存帧，不唤醒）' : '关'}`,
          `裁剪来源：${videoBoxSource() === 'model' ? '模型写入 · 每 10 分钟 ≤' + captureRectModelMaxPer10Min() + ' 次 · IoU <' + captureRectModelMinIoU() + ' 才写 · 写完 heuristic 停 ' + captureRectModelHoldSec() + ' 秒 · 已写 ' + videoBoxState.modelWrites.length + ' 次' + (videoBoxState.lastReject ? ' · 上次被退回：' + videoBoxState.lastReject : '') : videoBoxSource() === 'heuristic' ? '自动跟踪播放器' : '关（用 captureRect 手动值或整帧）'}`,
        ]
        if (value.values?.frameDisk) {
          const disk = value.values.frameDisk
          lines.push(`磁盘水位：${disk.state === 'unknown' ? '可用空间未知' : `可用 ${formatBytes(disk.freeBytes)}`} · 帧池预计 ${formatBytes(disk.estimatedRingBytes)}（按 ${disk.plannedFrameSeconds}s/帧估算）${disk.state === 'low' ? ` · 低水位：扣除整池后不足 ${formatBytes(disk.reserveBytes)}，建议缩小帧池或迁移目录` : ''}`)
        }
        const configValues = value.values ?? {}
        lines.push(`采样：全屏常驻代理 ${configValues.screenProbeAgent ? '开' : '关'} · 积分 ${configValues.onlineSampling ? '开' : '关'}（下次盯屏：积分 ${configValues.sampleChangeUnits}，补帧 ${configValues.sampleMaxGapMs}ms，上限 ${configValues.sampleFrameLimit || '不限'}）`)
        lines.push(`交付：拼图 ${configValues.sheetColumnsPolicy} · 双图唤醒 ${configValues.wakeSheet ? '开' : '关'} · 看图闸门 ${configValues.requireLook ? '开' : '关'} · 逐段结论 ${configValues.requireSegmentAnalysis ? '开' : '关'}`)
        if (configValues.petBackend && configValues.petBackend !== 'off') lines.push(`桌宠 · 自动播报：${configValues.petOnlyMarked ? '只播有料' : '无话不谈'} · 加动作标签：${configValues.petAnimations ? '开' : '关'}`)
        if (configValues.petBackend === 'fish-withu') lines.push(`鱼你一起 · 裁切/排队：${configValues.petDelegateToPet ? '交给桌宠（本地不裁不排队）' : '本地处理'}`)
        if (value.applied === true) lines.unshift('配置已保存。积分参数在下次开启盯屏时生效。')
        if (value.message) lines.push(value.message)
        return [{ type: 'text', text: lines.join('\n') }]
      },
    },
    async execute(args, exec) {
      rememberAgent(exec)
      /** Current plain values of the fields this tool knows. */
      const current = () => ({
        ...branchConfigValues(),
        captureMode: readOption(config, 'captureMode', 'screen') === 'window' ? 'window' : 'screen',
        windowCaptureBackend: normalizeWindowCaptureBackend(readOption(config, 'windowCaptureBackend', DEFAULT_WINDOW_CAPTURE_BACKEND)),
        windowTitle: String(readOption(config, 'windowTitle', '')),
        processName: String(readOption(config, 'processName', '')),
        intervalMs: Math.round(numberOption(readOption(config, 'intervalMs', 1500), 500, 60000, 1500)),
        changeThreshold: numberOption(readOption(config, 'changeThreshold', 0.03), 0.001, 1, 0.03),
        minGapMs: minGapMs(),
        sheetColumnsPolicy: readOption(config, 'sheetColumnsPolicy', 'legibility') === 'count' ? 'count' : 'legibility',
        wakeSheet: readOption(config, 'wakeSheet', false) === true,
        screenProbeAgent: readOption(config, 'screenProbeAgent', true) === true,
        requireLook: readOption(config, 'requireLook', false) === true,
        ...samplingConfig(),
        requireSegmentAnalysis: requireSegmentAnalysis(),
        keepFrames: keepFrames(),
        frameHistory: frameHistory(),
        eventCapacity: eventCapacity(),
        keepTextEvents: keepTextEvents(),
        retentionPreset: retentionPreset(),
        keepOcrBands: keepOcrBands(),
        ocrBatchSize: ocrBatchSize(),
        muteAfter: muteAfter(),
        autoNotify: autoNotify(),
        changeDrift: changeDrift(),
        changeDriftSec: changeDriftSec(),
        textWakeEnabled: textWakeEnabled(),
        silentReviewEnabled: silentReviewEnabled(),
        textWakeMinScore: textWakeMinScore(),
        textWakeGapSec: textWakeGapSec(),
        textWakeMaxPer10Min: textWakeMaxPer10Min(),
        textWakeKinds: String(readOption(config, 'textWakeKinds', TEXT_WAKE_DEFAULTS.kinds) || ''),
        textWakeStaticSec: textWakeStaticSec(),
        textWakeDedupeSec: textWakeDedupeSec(),
        textWakeShadow: textWakeShadow(),
        wakeMergeWhileBusy: wakeMergeWhileBusy(),
        wakePromptPreset: wakePromptPreset(),
        useCustomWakePrompt: useCustomWakePrompt(),
        wakePrompt: customWakePrompt(),
        wakePromptEffective: wakePromptEffective(),
        petBackend: petBackendKind(),
        petEndpoint: petEndpoint(),
        petName: petName(),
        standalonePort: standalonePort(),
        standaloneToken: standaloneToken(),
        petDurationMs: petDurationMs(),
        petMaxChars: petMaxChars(),
        petOnlyMarked: markedRepliesOnly(),
        fishWithURequireTag: fishWithURequireTag(),
        petDelegateToPet: petDelegatesNative(),
        toneEnabled: toneEnabled(),
        toneStrength: toneStrength(),
        toneGuardSpans: toneGuardSpans(),
        toneGuardSerious: toneGuardSerious(),
        petSpeak: petSpeak(),
        petAnimations: petAnimations(),
        decisionLog: decisionLog(),
        petWithFrame: petWithFrame(),
        banterMode: banterMode(),
        visionVlm: readOption(config, 'visionVlm', false) === true,
        visionVlmModel: String(readOption(config, 'visionVlmModel', '')),
        visionVlmPort: visionConfig().port,
        visionVlmMaxPer10Min: visionConfig().maxPer10Min,
        visionVlmTimeoutMs: visionConfig().timeoutMs,
        visionCalls: watcher.visionStats.calls,
        visionStatsOk: watcher.visionStats.ok,
        visionStatsTimeout: watcher.visionStats.timeout,
        visionStatsSkipped: watcher.visionStats.skipped,
        visionLastError: watcher.visionStats.lastError,
        semanticEnabled: semanticState().enabled,
        semanticReady: semanticState().ready,
        semanticReason: semanticState().reason,
        semanticError: semanticState().error,
        hudRect: hudRect(), banterShadow: banterShadow(), shadowMode: shadowMode(), dedicatedWatchDialogue: dedicatedWatchDialogue(), trustAudioSource: observedAudioTrusted(),
        banterEverySec: banterEverySec(),
        banterWindowSec: banterWindowSec(),
        banterTrigger: banterTrigger(),
        banterMinScore: banterMinScore(),
        useCustomBanterPrompt: useCustomBanterPrompt(),
        banterPrompt: banterPrompt(),
        memoryEnabled: memoryEnabled(),
        memorySpace: memorySpace(),
        memoryByVideoTitle: memoryByVideoTitle(),
        memoryWritesPer10Min: memoryWritesPer10Min(),
        memoryConsolidate: memoryConsolidate(),
        notifyMinGapMs: notifyMinGapMs(),
        notifyUnlimited: notifyUnlimited(),
        notifyMaxPer10Min: notifyMaxPer10Min(),
        asrHotwords: asrHotwords(),
        asrEngine: asrEngine(),
        asrQwenCloudBaseUrl: asrQwenCloudBaseUrl(),
        // Never expose the key itself in status/tool output: only whether it exists.
        asrQwenCloudKeySet: asrQwenCloudApiKey() !== '',
        asrQwenCloudModel: asrQwenCloudModel(),
        asrHotwordsByVideo: asrHotwordsByVideo(),
        dynamicHotwords: dynamicHotwords(),
        asrMinConfidence: asrMinConfidence(),
        asrTags: readOption(config, 'asrTags', true) !== false,
        asrArtifactFilter: readOption(config, 'asrArtifactFilter', true) !== false,
        asrVad: String(readOption(config, 'asrVad', 'auto')).trim() || 'auto',
        asrSounds: readOption(config, 'asrSounds', true) !== false,
        asrTagModel: String(readOption(config, 'asrTagModel', '')).trim(),
        asrSoundModel: String(readOption(config, 'asrSoundModel', '')).trim(),
        ocrBandTop: numberOption(readOption(config, 'ocrBandTop', 0.55), 0, 1, 0.55),
        ocrBandBottom: numberOption(readOption(config, 'ocrBandBottom', 0.9), 0, 1, 0.9),
        ocrBandRect: String(readOption(config, 'ocrBandRect', '')).trim(),
        ocrFrameMode: ocrFrameMode(),
        ocrFrameSweepSec: ocrFrameSweepSec(),
        ocrFrameDedupe: ocrFrameDedupe(),
        ocrEngine: configuredOcrEngine(),
        ocrFrameCloudConsent: ocrFrameCloudConsent(),
        ocrFrameCloudMaxPer10Min: ocrFrameCloudMaxPer10Min(),
        ocrFrameStats: sceneFrameSummary(watcher.sceneFrame),
        captureRect: String(readOption(config, 'captureRect', '')).trim(),
        autoVideoBox: autoVideoBox(), videoBoxIntervalSec: videoBoxIntervalMs() / 1000,
        maskWindows: maskWindows().join(','),
        lockWindow: lockWindow(),
        wakeSpeechSec: wakeSpeechSec(),
        wakeSpeechLines: wakeSpeechLines(),
        wakeMaxChars: wakeMaxChars(),
        memoryAutoCharacter: autoCharacter(),
        gameMode: gameMode(),
        puzzleGameId: puzzleGameId(),
        puzzlePlaythrough: puzzlePlaythrough(),
        puzzleScanSec: puzzleScanSec(),
        puzzleClueRegion: puzzleClueRegion(),
        puzzleOcrEnhance: puzzleOcrEnhance(),
        puzzleMaxChars: puzzleMaxChars(),
        puzzleWritesPer10Min: puzzleWritesPer10Min(),
        puzzleSolverPort: puzzleSolverPort(),
        puzzleEvidenceKeep: puzzleEvidenceKeep(),
        puzzleScareMuteSec: puzzleScareMuteSec(),
        puzzleScareReaction: puzzleScareReaction(),
        puzzleTensionQuiet: puzzleTensionQuiet(),
        puzzleSpoilerLog: puzzleSpoilerLog(),
        puzzleNoticeGapSec: puzzleNoticeGapSec(),
        puzzleHintDefault: puzzleHintDefault(),
        puzzleWakePolicy: puzzleWakePolicy(),
        puzzleBanterPolicy: puzzleBanterPolicy(),
        puzzlePromptBudget: puzzlePromptBudget(),
        puzzleOcrPriority: puzzleOcrPriority(),
        puzzleSpoilerGuard: puzzleSpoilerGuard(),
        puzzleShareQuota: puzzleShareQuota(),
        puzzleTotalWritesPer10Min: puzzleTotalWritesPer10Min(),
      })

      // The settings service is optional: without it the page cannot render, but
      // the tools and this fallback still work.
      let namespaces = []
      let served = false
      const settings = ctx.get('settings')
      if (settings && typeof settings.describe === 'function') {
        try {
          const rows = settings.describe()
          namespaces = rows.map(row => String(row.ns))
          served = namespaces.includes('game-companion')
        } catch (error) {
          namespaces = [`describe failed: ${error instanceof Error ? error.message : String(error)}`]
        }
      }
      const schemaLoaded = Config !== undefined

      if (args.action === 'status') {
        // The key now lives in the DSH credential store, so presence/source is
        // an async fact; values carry only booleans and a layer id, never the key.
        const credential = await qwenCredentialState(ctx)
        const values = { ...current(), frameDisk: await frameDiskStatus() }
        const legacyKey = asrQwenCloudApiKey()
        values.asrQwenCloudKeySet = values.asrQwenCloudKeySet === true || credential.configured
        values.asrQwenCloudKeyStored = credential.stored === true
        values.asrQwenCloudKeyWritable = credential.writable === true
        values.asrQwenCloudKeySource = !values.asrQwenCloudKeySet ? ''
          : credential.stored ? 'credential'
            : credential.source === 'env' || credential.source.endsWith('-env') ? 'environment'
              : legacyKey !== '' ? 'config' : credential.source || 'unknown'
        values.asrQwenCloudKeyRef = QWEN_ASR_CREDENTIAL_REF
        return {
          namespace: served,
          schemaLoaded,
          schemaSource,
          values,
          namespaces: namespaces.slice(0, 60),
          message: served
            ? '配置页可用。'
            : 'Host 没有暴露配置命名空间，配置页会显示“不可用”；可用 action=set 直接写入作为兜底。',
        }
      }

      const patch = {}
      if (args.captureMode === 'screen' || args.captureMode === 'window') patch.captureMode = args.captureMode
      // A typo must not silently fall back to BitBlt: the caller asked to change
      // how frames are taken, and a wrong value would look saved but do nothing.
      if (args.windowCaptureBackend !== undefined && !isWindowCaptureBackend(args.windowCaptureBackend)) {
        throw new Error('windowCaptureBackend 不合法：需要 bitblt 或 wgc（收到 ' + JSON.stringify(args.windowCaptureBackend) + '）')
      }
      if (isWindowCaptureBackend(args.windowCaptureBackend)) {
        patch.windowCaptureBackend = normalizeWindowCaptureBackend(args.windowCaptureBackend)
      }
      if (typeof args.windowTitle === 'string') patch.windowTitle = args.windowTitle
      if (typeof args.processName === 'string') patch.processName = args.processName
      if (typeof args.intervalMs === 'number') patch.intervalMs = Math.round(numberOption(args.intervalMs, 500, 60000, 1500))
      if (typeof args.changeThreshold === 'number') patch.changeThreshold = numberOption(args.changeThreshold, 0.001, 1, 0.03)
      if (typeof args.minGapMs === 'number') patch.minGapMs = Math.round(numberOption(args.minGapMs, 0, 600000, 3000))
      // P0 skeleton switches: values are validated, but no call site reads them yet.
      if (args.sheetColumnsPolicy !== undefined) {
        const policy = String(args.sheetColumnsPolicy)
        if (policy !== 'count' && policy !== 'legibility') {
          throw new Error('sheetColumnsPolicy 不合法：需要 count 或 legibility（收到 ' + JSON.stringify(args.sheetColumnsPolicy) + '）')
        }
        patch.sheetColumnsPolicy = policy
      }
      if (typeof args.wakeSheet === 'boolean') patch.wakeSheet = args.wakeSheet
      if (typeof args.screenProbeAgent === 'boolean') patch.screenProbeAgent = args.screenProbeAgent
      if (typeof args.requireLook === 'boolean') patch.requireLook = args.requireLook
      if (typeof args.requireSegmentAnalysis === 'boolean') patch.requireSegmentAnalysis = args.requireSegmentAnalysis
      if (typeof args.onlineSampling === 'boolean') patch.onlineSampling = args.onlineSampling
      if (typeof args.sampleChangeUnits === 'number') patch.sampleChangeUnits = numberOption(args.sampleChangeUnits, 0.01, 30, 0.3)
      if (typeof args.sampleMaxGapMs === 'number') patch.sampleMaxGapMs = Math.round(numberOption(args.sampleMaxGapMs, 500, 60000, 6000))
      if (typeof args.sampleFrameLimit === 'number') patch.sampleFrameLimit = Math.round(numberOption(args.sampleFrameLimit, 0, 1000000, 0))
      if (typeof args.changeDrift === 'boolean') patch.changeDrift = args.changeDrift
      if (typeof args.changeDriftSec === 'number') patch.changeDriftSec = Math.round(numberOption(args.changeDriftSec, 3, 5, 4))
      if (typeof args.keepFrames === 'number') patch.keepFrames = Math.round(numberOption(args.keepFrames, 1, 4500, 60))
      if (typeof args.frameHistory === 'number') patch.frameHistory = Math.round(numberOption(args.frameHistory, 2, 4500, 60))
      if (typeof args.eventCapacity === 'number') patch.eventCapacity = Math.round(numberOption(args.eventCapacity, 50, 9000, 500))
      if (typeof args.keepTextEvents === 'number') patch.keepTextEvents = Math.round(numberOption(args.keepTextEvents, 20, 3000, 200))
      if (typeof args.retentionPreset === 'string') {
        const preset = args.retentionPreset.trim()
        if (preset !== RETENTION_CUSTOM && !isRetentionPreset(preset)) {
          throw new Error('retentionPreset 不合法：需要 15m / 30m / 60m / custom')
        }
        patch.retentionPreset = preset
      }
      if (typeof args.keepOcrBands === 'number') patch.keepOcrBands = Math.round(numberOption(args.keepOcrBands, 2, 12, 6))
      if (typeof args.ocrBatchSize === 'number') patch.ocrBatchSize = Math.round(numberOption(args.ocrBatchSize, 1, 6, 3))
      if (typeof args.muteAfter === 'number') patch.muteAfter = Math.round(numberOption(args.muteAfter, 2, 20, 3))
      if (typeof args.autoNotify === 'boolean') patch.autoNotify = args.autoNotify
      if (typeof args.textWakeEnabled === 'boolean') patch.textWakeEnabled = args.textWakeEnabled
      if (typeof args.silentReviewEnabled === 'boolean') patch.silentReviewEnabled = args.silentReviewEnabled
      if (typeof args.textWakeMinScore === 'number') patch.textWakeMinScore = Math.round(numberOption(args.textWakeMinScore, 20, 100, TEXT_WAKE_DEFAULTS.minScore))
      if (typeof args.textWakeGapSec === 'number') patch.textWakeGapSec = Math.round(numberOption(args.textWakeGapSec, 15, 600, TEXT_WAKE_DEFAULTS.gapSec))
      if (typeof args.textWakeMaxPer10Min === 'number') patch.textWakeMaxPer10Min = Math.round(numberOption(args.textWakeMaxPer10Min, 0, 30, TEXT_WAKE_DEFAULTS.maxPer10Min))
      if (typeof args.textWakeKinds === 'string') {
        const kinds = args.textWakeKinds.split(',').map((kind) => kind.trim().toLowerCase()).filter((kind) => ['ocr', 'clue', 'asr'].includes(kind))
        patch.textWakeKinds = [...new Set(kinds)].join(',') || TEXT_WAKE_DEFAULTS.kinds
      }
      if (typeof args.textWakeStaticSec === 'number') patch.textWakeStaticSec = Math.round(numberOption(args.textWakeStaticSec, 0, 120, TEXT_WAKE_DEFAULTS.staticSec))
      if (typeof args.textWakeDedupeSec === 'number') patch.textWakeDedupeSec = Math.round(numberOption(args.textWakeDedupeSec, 30, 600, TEXT_WAKE_DEFAULTS.dedupeSec))
      if (typeof args.textWakeShadow === 'boolean') patch.textWakeShadow = args.textWakeShadow
      if (typeof args.wakeMergeWhileBusy === 'boolean') patch.wakeMergeWhileBusy = args.wakeMergeWhileBusy
      if (['buddy', 'narrator', 'custom'].includes(args.wakePromptPreset)) {
        patch.wakePromptPreset = args.wakePromptPreset
        patch.useCustomWakePrompt = args.wakePromptPreset === 'custom'
      } else if (typeof args.useCustomWakePrompt === 'boolean') {
        patch.useCustomWakePrompt = args.useCustomWakePrompt
        patch.wakePromptPreset = args.useCustomWakePrompt ? 'custom' : 'buddy'
      }
      if (typeof args.wakePrompt === 'string') patch.wakePrompt = args.wakePrompt.slice(0, 1200)
      if (args.petBackend !== undefined) {
        if (!['off', 'dsh-pet', 'webhook', 'standalone', 'fish-withu'].includes(args.petBackend)) {
          throw new Error('petBackend 不合法：需要 off / dsh-pet / webhook / standalone / fish-withu（收到 ' + JSON.stringify(args.petBackend) + '）')
        }
        patch.petBackend = args.petBackend
      }
      if (typeof args.petEndpoint === 'string') patch.petEndpoint = args.petEndpoint.trim()
      if (typeof args.petName === 'string') patch.petName = args.petName.trim() || 'main'
      if (args.standalonePort !== undefined) {
        const port = Number(args.standalonePort)
        if (!Number.isInteger(port) || port < 1024 || port > 65535) {
          throw new Error('standalonePort 不合法：需要 1024–65535 的整数（收到 ' + JSON.stringify(args.standalonePort) + '）')
        }
        patch.standalonePort = port
      }
      if (args.standaloneToken !== undefined) {
        if (typeof args.standaloneToken !== 'string') {
          throw new Error('standaloneToken 不合法：需要字符串（收到 ' + JSON.stringify(args.standaloneToken) + '）')
        }
        const token = args.standaloneToken.trim()
        if (token.length > 256) throw new Error('standaloneToken 过长：最多 256 个字符')
        patch.standaloneToken = token
      }
      if (typeof args.petDurationMs === 'number') patch.petDurationMs = Math.round(numberOption(args.petDurationMs, 1000, 60000, 8000))
      if (typeof args.petMaxChars === 'number') patch.petMaxChars = Math.round(numberOption(args.petMaxChars, 16, 28, 28))
      if (typeof args.petOnlyMarked === 'boolean') patch.petOnlyMarked = args.petOnlyMarked
      if (typeof args.toneEnabled === 'boolean') patch.toneEnabled = args.toneEnabled
      if (['light', 'normal'].includes(args.toneStrength)) patch.toneStrength = args.toneStrength
      if (typeof args.toneGuardSpans === 'boolean') patch.toneGuardSpans = args.toneGuardSpans
      if (typeof args.toneGuardSerious === 'boolean') patch.toneGuardSerious = args.toneGuardSerious
      if (typeof args.petSpeak === 'boolean') patch.petSpeak = args.petSpeak
      if (typeof args.petAnimations === 'boolean') patch.petAnimations = args.petAnimations
      if (typeof args.fishWithUScript === 'boolean') patch.fishWithUScript = args.fishWithUScript
      if (typeof args.fishWithUTone === 'boolean') patch.fishWithUTone = args.fishWithUTone
      if (typeof args.petOnlyMarked === 'boolean') {
        if (fishWithURequireTag()) patch.fishWithURequireTag = false
      } else if (typeof args.fishWithURequireTag === 'boolean') patch.fishWithURequireTag = args.fishWithURequireTag
      if (typeof args.petDelegateToPet === 'boolean') patch.petDelegateToPet = args.petDelegateToPet
      if (typeof args.decisionLog === 'boolean') patch.decisionLog = args.decisionLog
      if (typeof args.petWithFrame === 'boolean') patch.petWithFrame = args.petWithFrame
      if (typeof args.petChatReplyEnabled === 'boolean') patch.petChatReplyEnabled = args.petChatReplyEnabled
      if (['off', 'lines', 'facts'].includes(args.banterMode)) patch.banterMode = args.banterMode
      if (typeof args.visionVlm === 'boolean') patch.visionVlm = args.visionVlm
      if (typeof args.visionVlmModel === 'string') patch.visionVlmModel = args.visionVlmModel.trim().slice(0, 120)
      if (typeof args.visionVlmPort === 'number') patch.visionVlmPort = Math.round(numberOption(args.visionVlmPort, 1024, 65535, 11434))
      if (typeof args.visionVlmTimeoutMs === 'number') patch.visionVlmTimeoutMs = Math.round(numberOption(args.visionVlmTimeoutMs, 1000, 60000, 12000))
      if (typeof args.visionVlmMaxPer10Min === 'number') patch.visionVlmMaxPer10Min = Math.round(numberOption(args.visionVlmMaxPer10Min, 0, 60, 6))
      if (typeof args.hudRect === 'string') patch.hudRect = args.hudRect.trim()
      if (typeof args.banterShadow === 'boolean') patch.banterShadow = args.banterShadow
      if (typeof args.dedicatedWatchDialogue === 'boolean') patch.dedicatedWatchDialogue = args.dedicatedWatchDialogue
      if (typeof args.shadowMode === 'boolean') patch.shadowMode = args.shadowMode
      if (typeof args.trustAudioSource === 'boolean') patch.trustAudioSource = args.trustAudioSource
      if (typeof args.banterEverySec === 'number') patch.banterEverySec = Math.round(numberOption(args.banterEverySec, 30, 600, 90))
      if (typeof args.banterWindowSec === 'number') patch.banterWindowSec = Math.round(numberOption(args.banterWindowSec, 10, 120, 30))
      if (args.banterTrigger === 'lines' || args.banterTrigger === 'events') patch.banterTrigger = args.banterTrigger
      if (typeof args.banterMinScore === 'number') patch.banterMinScore = Math.round(numberOption(args.banterMinScore, 20, 100, 50))
      if (typeof args.useCustomBanterPrompt === 'boolean') patch.useCustomBanterPrompt = args.useCustomBanterPrompt
      if (typeof args.banterPrompt === 'string') patch.banterPrompt = args.banterPrompt.slice(0, 300)
      if (typeof args.memoryEnabled === 'boolean') patch.memoryEnabled = args.memoryEnabled
      if (typeof args.memorySpace === 'string') patch.memorySpace = args.memorySpace.trim().slice(0, 40)
      if (typeof args.memoryByVideoTitle === 'boolean') patch.memoryByVideoTitle = args.memoryByVideoTitle
      if (typeof args.memoryWritesPer10Min === 'number') patch.memoryWritesPer10Min = Math.round(numberOption(args.memoryWritesPer10Min, 1, 20, 3))
      if (typeof args.memoryConsolidate === 'boolean') patch.memoryConsolidate = args.memoryConsolidate
      if (typeof args.globalMemoryEnabled === 'boolean') patch.globalMemoryEnabled = args.globalMemoryEnabled
      if (typeof args.globalMemoryAutoWrite === 'boolean') patch.globalMemoryAutoWrite = args.globalMemoryAutoWrite
      if (typeof args.globalMemoryInject === 'boolean') patch.globalMemoryInject = args.globalMemoryInject
      if (typeof args.globalMemoryMaxChars === 'number') patch.globalMemoryMaxChars = Math.round(numberOption(args.globalMemoryMaxChars, 120, 1200, 360))
      if (typeof args.globalMemoryMaxFacts === 'number') patch.globalMemoryMaxFacts = Math.round(numberOption(args.globalMemoryMaxFacts, 20, 5000, 800))
      if (typeof args.globalMemoryRecallLimit === 'number') patch.globalMemoryRecallLimit = Math.round(numberOption(args.globalMemoryRecallLimit, 1, 20, 6))
      if (typeof args.globalMemoryRetentionDays === 'number') patch.globalMemoryRetentionDays = Math.round(numberOption(args.globalMemoryRetentionDays, 0, 3650, 0))
      if (typeof args.globalMemoryCompactEnabled === 'boolean') patch.globalMemoryCompactEnabled = args.globalMemoryCompactEnabled
      if (typeof args.globalMemoryMaxFactsPerScope === 'number') patch.globalMemoryMaxFactsPerScope = Math.round(numberOption(args.globalMemoryMaxFactsPerScope, 20, 1000, 120))
      if (typeof args.globalMemoryArchive === 'boolean') patch.globalMemoryArchive = args.globalMemoryArchive
      if (typeof args.globalMemoryArchiveKeepDays === 'number') patch.globalMemoryArchiveKeepDays = Math.round(numberOption(args.globalMemoryArchiveKeepDays, 0, 3650, 180))
      if (typeof args.globalMemoryMirrorMode === 'string') {
        const mode = args.globalMemoryMirrorMode.trim().toLowerCase()
        patch.globalMemoryMirrorMode = mode === 'off' || mode === 'card' ? mode : 'raw'
      }
      if (typeof args.globalMemoryDigestCards === 'number') patch.globalMemoryDigestCards = Math.round(numberOption(args.globalMemoryDigestCards, 0, 4, 2))
      if (typeof args.notifyMinGapMs === 'number') patch.notifyMinGapMs = Math.round(numberOption(args.notifyMinGapMs, 0, 3600000, 45000))
      if (typeof args.notifyUnlimited === 'boolean') patch.notifyUnlimited = args.notifyUnlimited
      if (typeof args.notifyMaxPer10Min === 'number') patch.notifyMaxPer10Min = Math.round(numberOption(args.notifyMaxPer10Min, 0, 1000, 10))
      if (typeof args.asrHotwords === 'string') patch.asrHotwords = args.asrHotwords.trim().slice(0, 400)
      if (typeof args.asrHotwordsByVideo === 'boolean') patch.asrHotwordsByVideo = args.asrHotwordsByVideo
      if (typeof args.dynamicHotwords === 'boolean') patch.dynamicHotwords = args.dynamicHotwords
      if (typeof args.asrMinConfidence === 'number') patch.asrMinConfidence = Math.round(numberOption(args.asrMinConfidence, 0, 1, 0.55) * 100) / 100
      if (typeof args.asrTags === 'boolean') patch.asrTags = args.asrTags
      if (typeof args.asrArtifactFilter === 'boolean') patch.asrArtifactFilter = args.asrArtifactFilter
      if (typeof args.asrVad === 'string') patch.asrVad = ['auto', 'silero', 'energy'].includes(args.asrVad.trim()) ? args.asrVad.trim() : 'auto'
      if (typeof args.asrSounds === 'boolean') patch.asrSounds = args.asrSounds
      if (typeof args.asrTagModel === 'string') patch.asrTagModel = args.asrTagModel.trim()
      if (typeof args.asrSoundModel === 'string') patch.asrSoundModel = args.asrSoundModel.trim()
      // 两条影子支路（2026-12-11）：默认全关，开关本身不动原链路
      if (['off', 'shadow', 'assist'].includes(args.actionMode)) patch.actionMode = args.actionMode
      if (['baseline', 'movinet_a0', 'movinet_a2'].includes(args.actionModel)) patch.actionModel = args.actionModel
      if (Number.isFinite(args.actionFps)) patch.actionFps = Math.round(numberOption(args.actionFps, 1, 10, 5))
      if (Number.isFinite(args.actionWindowMs)) patch.actionWindowMs = Math.round(numberOption(args.actionWindowMs, 2000, 6000, 3000))
      if (Number.isFinite(args.actionStrideMs)) patch.actionStrideMs = Math.round(numberOption(args.actionStrideMs, 500, 2000, 1000))
      if (Number.isFinite(args.actionQueueBlocks)) patch.actionQueueBlocks = Math.round(numberOption(args.actionQueueBlocks, 1, 6, 2))
      if (typeof args.actionRetainDebugFrames === 'boolean') patch.actionRetainDebugFrames = args.actionRetainDebugFrames
      if (Number.isFinite(args.actionWorkerTimeoutMs)) patch.actionWorkerTimeoutMs = Math.round(numberOption(args.actionWorkerTimeoutMs, 1000, 30000, 5000))
      // 动作描述支路（2026-12-11 计划）：默认全关；云端 key 只收环境变量名。
      if (['off', 'shadow', 'on'].includes(args.actionCaption)) patch.actionCaption = args.actionCaption
      if (typeof args.actionCaptionModel === 'string') patch.actionCaptionModel = args.actionCaptionModel.trim().slice(0, 256)
      if (Number.isFinite(args.actionCaptionMaxPer10Min)) patch.actionCaptionMaxPer10Min = Math.round(numberOption(args.actionCaptionMaxPer10Min, 0, 60, 6))
      if (Number.isFinite(args.actionCaptionTimeoutMs)) patch.actionCaptionTimeoutMs = Math.round(numberOption(args.actionCaptionTimeoutMs, 1000, 60000, 12000))
      if (Number.isFinite(args.actionCaptionStripFrames)) patch.actionCaptionStripFrames = Math.round(numberOption(args.actionCaptionStripFrames, 4, 8, 8))
      if (['local', 'cloud'].includes(args.actionCaptionBackend)) patch.actionCaptionBackend = args.actionCaptionBackend
      if (typeof args.actionCaptionCloudUrl === 'string') patch.actionCaptionCloudUrl = args.actionCaptionCloudUrl.trim().slice(0, 512)
      if (typeof args.actionCaptionCloudModel === 'string') patch.actionCaptionCloudModel = args.actionCaptionCloudModel.trim().slice(0, 256)
      if (typeof args.actionCaptionCloudKeyEnv === 'string') patch.actionCaptionCloudKeyEnv = args.actionCaptionCloudKeyEnv.trim().slice(0, 128)
      if (Number.isFinite(args.actionCaptionCloudTimeoutMs)) patch.actionCaptionCloudTimeoutMs = Math.round(numberOption(args.actionCaptionCloudTimeoutMs, 1000, 60000, 15000))
      if (Number.isFinite(args.actionCaptionCloudMaxPer10Min)) patch.actionCaptionCloudMaxPer10Min = Math.round(numberOption(args.actionCaptionCloudMaxPer10Min, 0, 60, 6))
      if (typeof args.actionCaptionCloudConsent === 'boolean') patch.actionCaptionCloudConsent = args.actionCaptionCloudConsent
      if (typeof args.actionCaptionCloudAllowUncropped === 'boolean') patch.actionCaptionCloudAllowUncropped = args.actionCaptionCloudAllowUncropped
      if (typeof args.actionCaptionLogText === 'boolean') patch.actionCaptionLogText = args.actionCaptionLogText
      if (['off', 'shadow', 'assist'].includes(args.musicMode)) patch.musicMode = args.musicMode
      if (['mert_v1_95m', 'baseline_mfcc'].includes(args.musicModel)) patch.musicModel = args.musicModel
      if (Number.isFinite(args.musicWindowMs)) patch.musicWindowMs = Math.round(numberOption(args.musicWindowMs, 3000, 8000, 5000))
      if (Number.isFinite(args.musicStrideMs)) patch.musicStrideMs = Math.round(numberOption(args.musicStrideMs, 1000, 5000, 2500))
      if (Number.isFinite(args.musicServicePort)) patch.musicServicePort = Math.round(numberOption(args.musicServicePort, 1024, 65535, 8770))
      if (Number.isFinite(args.musicMinScore)) patch.musicMinScore = numberOption(args.musicMinScore, 0, 1, 0.55)
      if (typeof args.musicLabels === 'string') patch.musicLabels = args.musicLabels.trim()
      if (typeof args.ocrBandTop === 'number') patch.ocrBandTop = numberOption(args.ocrBandTop, 0, 1, 0.55)
      if (typeof args.ocrBandBottom === 'number') patch.ocrBandBottom = numberOption(args.ocrBandBottom, 0, 1, 0.9)
      if (typeof args.ocrBandRect === 'string') patch.ocrBandRect = args.ocrBandRect.trim()
      if (args.ocrFrameMode !== undefined) {
        // A typo must not silently fall back to the band: the caller asked to
        // change what OCR reads, and a wrong value would look saved but do
        // nothing. (An *absent* field still means the band for legacy rows.)
        if (!isOcrFrameMode(args.ocrFrameMode)) {
          throw new Error('ocrFrameMode 不合法：需要 band / full / change（收到 ' + JSON.stringify(args.ocrFrameMode) + '）')
        }
        patch.ocrFrameMode = normalizeOcrFrameMode(args.ocrFrameMode)
      }
      if (typeof args.ocrFrameSweepSec === 'number') patch.ocrFrameSweepSec = Math.round(numberOption(args.ocrFrameSweepSec, 0, MAX_FRAME_SWEEP_SEC, DEFAULT_FRAME_SWEEP_SEC))
      if (typeof args.ocrFrameDedupe === 'boolean') patch.ocrFrameDedupe = args.ocrFrameDedupe
      // Whole-picture cloud upload is a separate permission from the subtitle
      // path: turning it off is the rollback and never needs a restart.
      if (typeof args.ocrFrameCloudConsent === 'boolean') patch.ocrFrameCloudConsent = args.ocrFrameCloudConsent
      if (typeof args.ocrFrameCloudMaxPer10Min === 'number') patch.ocrFrameCloudMaxPer10Min = Math.round(numberOption(args.ocrFrameCloudMaxPer10Min, 0, 60, 6))
      if (typeof args.captureRect === 'string') patch.captureRect = args.captureRect.trim()
      if (typeof args.autoVideoBox === 'boolean') patch.autoVideoBox = args.autoVideoBox
      if (Number.isFinite(args.videoBoxIntervalSec)) patch.videoBoxIntervalSec = Math.min(120, Math.max(5, args.videoBoxIntervalSec))
      // 小 VLM 主动唤醒 / 巡场 / 血腥快通道
      if (typeof args.visionSalient === 'boolean') patch.visionSalient = args.visionSalient
      if (Number.isFinite(args.visionSalientMaxPer10Min)) patch.visionSalientMaxPer10Min = Math.round(numberOption(args.visionSalientMaxPer10Min, 1, 60, 12))
      if (Number.isFinite(args.visionSalientGapSec)) patch.visionSalientGapSec = Math.round(numberOption(args.visionSalientGapSec, 2, 120, 8))
      if (Number.isFinite(args.visionSalientHoldSec)) patch.visionSalientHoldSec = Math.round(numberOption(args.visionSalientHoldSec, 0, 60, 6))
      if (typeof args.visionAmbient === 'boolean') patch.visionAmbient = args.visionAmbient
      if (Number.isFinite(args.visionAmbientSec)) patch.visionAmbientSec = Math.round(numberOption(args.visionAmbientSec, 10, 300, 30))
      if (Number.isFinite(args.visionAmbientAfterWakeSec)) patch.visionAmbientAfterWakeSec = Math.round(numberOption(args.visionAmbientAfterWakeSec, 0, 120, 6))
      if (Number.isFinite(args.visionAmbientMaxPer10Min)) patch.visionAmbientMaxPer10Min = Math.round(numberOption(args.visionAmbientMaxPer10Min, 1, 120, 20))
      if (typeof args.goreFastChannel === 'boolean') patch.goreFastChannel = args.goreFastChannel
      // captureRect 的写入者与模型写入的约束
      if (typeof args.videoBoxSource === 'string') {
        const source = args.videoBoxSource.trim().toLowerCase()
        patch.videoBoxSource = (source === 'off' || source === 'heuristic' || source === 'model') ? source : ''
      }
      if (Number.isFinite(args.captureRectModelMaxPer10Min)) patch.captureRectModelMaxPer10Min = Math.round(numberOption(args.captureRectModelMaxPer10Min, 1, 10, 3))
      if (Number.isFinite(args.captureRectModelMinIoU)) patch.captureRectModelMinIoU = numberOption(args.captureRectModelMinIoU, 0.5, 0.99, 0.85)
      if (Number.isFinite(args.captureRectModelMinArea)) patch.captureRectModelMinArea = numberOption(args.captureRectModelMinArea, 0.05, 0.5, 0.15)
      if (Number.isFinite(args.captureRectModelMaxArea)) patch.captureRectModelMaxArea = numberOption(args.captureRectModelMaxArea, 0.5, 1, 0.95)
      if (Number.isFinite(args.captureRectModelAspectMin)) patch.captureRectModelAspectMin = numberOption(args.captureRectModelAspectMin, 0.2, 2, 0.5)
      if (Number.isFinite(args.captureRectModelAspectMax)) patch.captureRectModelAspectMax = numberOption(args.captureRectModelAspectMax, 1, 5, 2.6)
      if (Number.isFinite(args.captureRectModelHoldSec)) patch.captureRectModelHoldSec = Math.round(numberOption(args.captureRectModelHoldSec, 0, 600, 300))
      if (typeof args.captureRectModelAllowClear === 'boolean') patch.captureRectModelAllowClear = args.captureRectModelAllowClear
      if (Number.isFinite(args.captureRectModelHistory)) patch.captureRectModelHistory = Math.round(numberOption(args.captureRectModelHistory, 1, 10, 3))
      if (Number.isFinite(args.captureRectModelVerifySec)) patch.captureRectModelVerifySec = Math.round(numberOption(args.captureRectModelVerifySec, 0, 60, 15))
      if (typeof args.maskWindows === 'string') patch.maskWindows = args.maskWindows.trim()
      if (typeof args.lockWindow === 'boolean') patch.lockWindow = args.lockWindow
      if (typeof args.wakeSpeechSec === 'number') patch.wakeSpeechSec = Math.round(numberOption(args.wakeSpeechSec, 5, 120, 15))
      if (typeof args.wakeSpeechLines === 'number') patch.wakeSpeechLines = Math.round(numberOption(args.wakeSpeechLines, 1, 10, 4))
      if (typeof args.wakeMaxChars === 'number') patch.wakeMaxChars = Math.round(numberOption(args.wakeMaxChars, 20, 120, 120))
      if (typeof args.memoryAutoCharacter === 'boolean') patch.memoryAutoCharacter = args.memoryAutoCharacter
      if (args.gameMode === 'watch' || args.gameMode === 'horror-puzzle') patch.gameMode = args.gameMode
      if (typeof args.puzzleGameId === 'string') patch.puzzleGameId = args.puzzleGameId.trim().slice(0, 40)
      if (typeof args.puzzlePlaythrough === 'string') patch.puzzlePlaythrough = args.puzzlePlaythrough.trim().slice(0, 24)
      if (typeof args.puzzleScanSec === 'number') patch.puzzleScanSec = Math.round(numberOption(args.puzzleScanSec, 0, 300, 20))
      if (typeof args.puzzleClueRegion === 'string') patch.puzzleClueRegion = args.puzzleClueRegion.trim().slice(0, 40) || 'full'
      if (typeof args.puzzleOcrEnhance === 'boolean') patch.puzzleOcrEnhance = args.puzzleOcrEnhance
      if (typeof args.puzzleMaxChars === 'number') patch.puzzleMaxChars = Math.round(numberOption(args.puzzleMaxChars, 40, 300, 120))
      if (typeof args.puzzleWritesPer10Min === 'number') patch.puzzleWritesPer10Min = Math.round(numberOption(args.puzzleWritesPer10Min, 1, 60, 12))
      if (typeof args.puzzleSolverPort === 'number') patch.puzzleSolverPort = Math.round(numberOption(args.puzzleSolverPort, 1024, 65535, 8767))
      if (typeof args.puzzleEvidenceKeep === 'number') patch.puzzleEvidenceKeep = Math.round(numberOption(args.puzzleEvidenceKeep, 50, 5000, 500))
      if (typeof args.puzzleScareMuteSec === 'number') patch.puzzleScareMuteSec = Math.round(numberOption(args.puzzleScareMuteSec, 0, 60, 6))
      if (typeof args.puzzleScareReaction === 'boolean') patch.puzzleScareReaction = args.puzzleScareReaction
      if (typeof args.puzzleTensionQuiet === 'boolean') patch.puzzleTensionQuiet = args.puzzleTensionQuiet
      if (typeof args.puzzleSpoilerLog === 'boolean') patch.puzzleSpoilerLog = args.puzzleSpoilerLog
      if (typeof args.puzzleNoticeGapSec === 'number') patch.puzzleNoticeGapSec = Math.round(numberOption(args.puzzleNoticeGapSec, 0, 3600, 120))
      if (typeof args.puzzleHintDefault === 'number') patch.puzzleHintDefault = Math.round(numberOption(args.puzzleHintDefault, 0, 5, 2))
      if (['coexist', 'quiet', 'passive'].includes(args.puzzleWakePolicy)) patch.puzzleWakePolicy = args.puzzleWakePolicy
      if (['keep', 'defer', 'off'].includes(args.puzzleBanterPolicy)) patch.puzzleBanterPolicy = args.puzzleBanterPolicy
      if (typeof args.puzzlePromptBudget === 'number') patch.puzzlePromptBudget = Math.round(numberOption(args.puzzlePromptBudget, 0, 800, 300))
      if (['subtitle', 'clue'].includes(args.puzzleOcrPriority)) patch.puzzleOcrPriority = args.puzzleOcrPriority
      if (typeof args.puzzleSpoilerGuard === 'boolean') patch.puzzleSpoilerGuard = args.puzzleSpoilerGuard
      if (typeof args.puzzleShareQuota === 'boolean') patch.puzzleShareQuota = args.puzzleShareQuota
      if (typeof args.puzzleTotalWritesPer10Min === 'number') patch.puzzleTotalWritesPer10Min = Math.round(numberOption(args.puzzleTotalWritesPer10Min, 1, 200, 20))
      if (typeof args.petInterruptOnAsk === 'boolean') patch.petInterruptOnAsk = args.petInterruptOnAsk
      if (typeof args.petInterruptOnVoice === 'boolean') patch.petInterruptOnVoice = args.petInterruptOnVoice
      // Tiered text-wake weights and the urgent bypass (2026-12-08).
      if (typeof args.textWakeQuestionScore === 'number') patch.textWakeQuestionScore = Math.round(numberOption(args.textWakeQuestionScore, 0, 80, TEXT_WAKE_DEFAULTS.questionScore))
      if (typeof args.textWakeSurpriseScore === 'number') patch.textWakeSurpriseScore = Math.round(numberOption(args.textWakeSurpriseScore, 0, 80, TEXT_WAKE_DEFAULTS.surpriseScore))
      if (typeof args.textWakeSelfAskScore === 'number') patch.textWakeSelfAskScore = Math.round(numberOption(args.textWakeSelfAskScore, 0, 80, TEXT_WAKE_DEFAULTS.selfAskScore))
      if (typeof args.textWakeUrgentBypass === 'boolean') patch.textWakeUrgentBypass = args.textWakeUrgentBypass
      if (typeof args.textWakeUrgentMinGapSec === 'number') patch.textWakeUrgentMinGapSec = Math.round(numberOption(args.textWakeUrgentMinGapSec, 0, 120, TEXT_WAKE_DEFAULTS.urgentMinGapSec))
      if (typeof args.textWakeUrgentMinScore === 'number') patch.textWakeUrgentMinScore = Math.round(numberOption(args.textWakeUrgentMinScore, 0, 100, TEXT_WAKE_DEFAULTS.urgentMinScore))
      // Echo filter: compare clause by clause.
      if (typeof args.echoSplitSentences === 'boolean') patch.echoSplitSentences = args.echoSplitSentences
      if (typeof args.echoMinClauseLength === 'number') patch.echoMinClauseLength = Math.round(numberOption(args.echoMinClauseLength, 3, 20, ECHO_CLAUSE_DEFAULTS.minClauseLength))
      if (typeof args.echoMinClauseSimilarity === 'number') patch.echoMinClauseSimilarity = numberOption(args.echoMinClauseSimilarity, 0.5, 1, ECHO_CLAUSE_DEFAULTS.minClauseSimilarity)
      // Unconfirmed-flash channel and the modelled scare reaction.
      if (typeof args.flashWakeEnabled === 'boolean') patch.flashWakeEnabled = args.flashWakeEnabled
      if (typeof args.flashWakeGapSec === 'number') patch.flashWakeGapSec = Math.round(numberOption(args.flashWakeGapSec, 5, 600, 60))
      if (typeof args.flashWakeMaxPer10Min === 'number') patch.flashWakeMaxPer10Min = Math.round(numberOption(args.flashWakeMaxPer10Min, 0, 60, 4))
      if (typeof args.scareWakeEnabled === 'boolean') patch.scareWakeEnabled = args.scareWakeEnabled
      if (typeof args.scareWakeFallbackSec === 'number') patch.scareWakeFallbackSec = Math.round(numberOption(args.scareWakeFallbackSec, 0, 30, 4))
      // Tone layer (separate feature; settable so the page and the tool agree).
      if (typeof args.toneEnabled === 'boolean') patch.toneEnabled = args.toneEnabled
      if (['light', 'normal'].includes(args.toneStrength)) patch.toneStrength = args.toneStrength
      if (typeof args.toneGuardSpans === 'boolean') patch.toneGuardSpans = args.toneGuardSpans
      if (typeof args.toneGuardSerious === 'boolean') patch.toneGuardSerious = args.toneGuardSerious
      if (Object.keys(patch).length === 0) {
        throw new Error('nothing to set: pass captureMode, windowCaptureBackend, windowTitle, processName, standalonePort, standaloneToken, intervalMs, changeThreshold, minGapMs, keepFrames, frameHistory, eventCapacity, keepTextEvents, keepOcrBands, ocrBatchSize, muteAfter, autoNotify, textWakeEnabled, textWakeMinScore, textWakeGapSec, textWakeMaxPer10Min, textWakeKinds, textWakeStaticSec, textWakeDedupeSec, textWakeShadow, wakeMergeWhileBusy, changeDrift, changeDriftSec, wakePromptPreset, useCustomWakePrompt, wakePrompt, banterMode, banterEverySec, banterWindowSec, banterTrigger, banterMinScore, useCustomBanterPrompt, banterPrompt, memoryEnabled, memorySpace, memoryByVideoTitle, memoryWritesPer10Min, globalMemoryEnabled, globalMemoryAutoWrite, globalMemoryInject, globalMemoryMaxChars, globalMemoryMaxFacts, globalMemoryRecallLimit, globalMemoryRetentionDays, globalMemoryMirrorMode, globalMemoryDigestCards, memoryConsolidate, notifyMinGapMs, notifyUnlimited, notifyMaxPer10Min, shadowMode, asrHotwords, asrHotwordsByVideo, asrMinConfidence, asrTags, asrArtifactFilter, asrVad, asrSounds, asrTagModel, asrSoundModel, ocrBandTop, ocrBandBottom, ocrBandRect, ocrFrameMode, ocrFrameSweepSec, ocrFrameDedupe, ocrFrameCloudConsent, ocrFrameCloudMaxPer10Min, captureRect, autoVideoBox, videoBoxIntervalSec, visionSalient, visionSalientMaxPer10Min, visionSalientGapSec, visionSalientHoldSec, visionAmbient, visionAmbientSec, visionAmbientAfterWakeSec, visionAmbientMaxPer10Min, goreFastChannel, videoBoxSource, captureRectModelMaxPer10Min, captureRectModelMinIoU, captureRectModelMinArea, captureRectModelMaxArea, captureRectModelAspectMin, captureRectModelAspectMax, captureRectModelHoldSec, captureRectModelAllowClear, captureRectModelHistory, captureRectModelVerifySec, maskWindows, lockWindow, wakeSpeechSec, wakeSpeechLines, wakeMaxChars, memoryAutoCharacter, gameMode, puzzleGameId, puzzlePlaythrough, puzzleScanSec, puzzleClueRegion, puzzleOcrEnhance, puzzleMaxChars, puzzleWritesPer10Min, puzzleSolverPort, puzzleEvidenceKeep, puzzleScareMuteSec, puzzleScareReaction, puzzleTensionQuiet, puzzleSpoilerLog, puzzleNoticeGapSec, puzzleHintDefault, puzzleWakePolicy, puzzleBanterPolicy, puzzlePromptBudget, puzzleOcrPriority, puzzleSpoilerGuard, puzzleShareQuota, petInterruptOnAsk, petInterruptOnVoice or puzzleTotalWritesPer10Min')
      }

      const editor = ctx.get('configEditor')
      const entry = ctx.fiber === undefined ? undefined : ctx.fiber.entry
      if (editor === undefined || typeof editor.edit !== 'function' || entry === undefined) {
        throw new Error('this profile cannot persist configuration: no config editor or plugin entry is available')
      }
      const before = current()
      const changed = Object.keys(patch)
      await editor.edit(entry, existing => ({ ...(existing ?? {}), ...patch }))
      // 换了裁剪来源就清掉旧框：heuristic 的框套在 model 模式下没有意义，反之亦然。
      if (changed.includes('videoBoxSource') || changed.includes('autoVideoBox')) resetVideoBox()
      // 巡场是按间隔跑的，配置改了要按新间隔重建，否则要等下一次开表才生效。
      if (watcher.running && changed.some((key) => key.startsWith('action') || key.startsWith('music'))) {
        // 支路改了档位或参数：先按新配置重建，旧帧与旧候选一律作废。
        await stopShadowBranches('settings-changed')
        if (actionMode() !== 'off' || musicMode() !== 'off') {
          try { await startShadowBranches() } catch (error) {
            void appendDecision({ t: Date.now(), kind: 'branch-state', branch: 'both', state: 'failed', error: String(error?.message ?? error).slice(0, 180) })
          }
        }
      }
      if (watcher.running && changed.some((key) => key === 'visionAmbient' || key === 'visionAmbientSec' || key === 'visionAmbientAfterWakeSec' || key === 'visionSalient')) {
        startAmbientLoop()
      }
      // One line per write: which keys moved and what they were. Without this
      // the only evidence of a changed capture mode is the behaviour it causes.
      // A re-apply may already have logged the same drift; skip in that case.
      const afterSnapshot = configSnapshot()
      if (JSON.stringify(afterSnapshot) !== JSON.stringify(lastAppliedSnapshot)) {
        void appendDecision({
          t: Date.now(),
          kind: 'config-change',
          source: 'game_config',
          changed,
          before: Object.fromEntries(changed.map((key) => [key, before[key]])),
          after: { ...patch },
        })
      }
      lastAppliedSnapshot = afterSnapshot
      return {
        namespace: served,
        schemaLoaded,
        schemaSource,
        applied: true,
        values: { ...current(), ...patch },
        namespaces: namespaces.slice(0, 60),
        message: served ? '配置页与工具都会读取新值。' : '已直接写入 profile；配置页仍不可用。',
      }
    },
  })

  const previewRoute = createWindowPreviewRoute({
    generation: () => watcher.running ? watcher.generation : null,
    admit: request => {
      const connection = ctx.get('connection')
      const peer = connection?.admit?.(request)?.peer
      return Boolean(peer && peer === connection.browserPeer)
    },
    capture: (options, signal) => {
      const source = captureScope.snapshot()
      const target = watcher.settings
      const bound = source.status === 'ok' && source.mode === 'window' && target &&
        options.windowTitle === target.windowTitle.trim() && options.processName === target.processName.trim()
        ? { hwnd: source.hwnd, pid: source.pid } : null
      return captureWindowPreview(options, { signal, context: { bound, mask: maskWindows().map(proc => ({ proc })) },
        cropContext: (draft, frame) => {
          const current = captureScope.snapshot()
          const sameSource = current.status === 'ok' && current.mode === 'window' && current.backend === draft.backend &&
            current.hwnd === frame.hwnd && current.pid === frame.pid && current.title === frame.title
          const size = { width: frame.w, height: frame.h }
          return {
            autoRect: sameSource && draft.autoVideoBox ? activeVideoRect(size) : null,
            anchor: sameSource && draft.captureRect === String(readOption(config, 'captureRect', '')).trim() ? captureRectState.anchor : null,
          }
        },
      }).then(result => {
        if (bound && captureScope.token() !== source.revision) {
          throw Object.assign(new Error('盯屏目标已变化，请重新预览。'), { status: 409 })
        }
        return result
      })
    },
  })

  // One-time migration: older builds wrote the Qwen ASR key as plaintext in the
  // plugin config. Move it into the DSH credential store on load, then clear the
  // config copy. No credentials service (or no legacy value) means no-op; the
  // plaintext fallback stays readable until the migration can run.
  ctx.inject(['credentials'], (credentialCtx) => {
    const legacy = asrQwenCloudApiKey()
    if (legacy === '') return
    void (async () => {
      try {
        const info = await credentialCtx.credentials.describe(QWEN_ASR_CREDENTIAL_REF)
        if (info?.source !== 'file') await credentialCtx.credentials.set(QWEN_ASR_CREDENTIAL_REF, legacy)
        const editor = ctx.get('configEditor')
        const entry = ctx.fiber === undefined ? undefined : ctx.fiber.entry
        if (editor !== undefined && typeof editor.edit === 'function' && entry !== undefined) {
          await editor.edit(entry, (existing) => ({ ...(existing ?? {}), asrQwenCloudApiKey: '' }))
        }
      } catch {
        /* keep the readable plaintext fallback when the store cannot take it */
      }
    })()
  })

  // The configuration page's dropdowns need the live window list, and the page
  // is a browser surface with no tool access. One exact route on the bare
  // webServer serves it; exact routes bypass the /api fence, so this handler
  // admits loopback peers only — the Desktop page always is one.
  ctx.inject(['webServer'], (webCtx) => {
    webCtx.effect(() => {
      const unregister = webCtx.webServer.register({ kind: 'exact', path: '/dsh-game-companion/window-preview', handler: previewRoute.handler })
      return () => { previewRoute.cancel(); unregister?.() }
    })
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/targets',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { windows: [], error: 'this endpoint only answers loopback peers' })
          return
        }
        // The third capture choice is gated on the same probe the Host uses at
        // switch-on time, so a disabled option always carries a real reason and
        // can never silently run the other backend.
        let wgc
        try {
          wgc = probeWgcCapability()
        } catch (error) {
          wgc = {
            backend: 'wgc',
            available: false,
            code: 'probe_failed',
            reason: '窗口采集组件探测失败：' + (error instanceof Error ? error.message : String(error)),
          }
        }
        void listWindows({ all: String(request.url ?? '').includes('detail=1') })
          .then((windows) => sendJson(200, { windows, wgc }))
          .catch((error) => sendJson(500, {
            windows: [],
            wgc,
            error: error instanceof Error ? error.message : String(error),
          }))
      },
    }))

    // "Open the memory folder" from the config page. The page is a browser
    // surface, so it cannot touch the filesystem itself; this route creates the
    // space on demand and hands it to Explorer. POST only: a stray prefetch or a
    // pasted URL must not pop a window.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/open-memory',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { ok: false, error: 'only loopback peers may open a folder' })
          return
        }
        const root = String(request.url || '').includes('root=1')
        if (!root && !canUseObservedMemory()) {
          sendJson(409, { ok: false, error: '当前采集或记忆空间未确认，请先确认目标或手填空间。' })
          return
        }
        const dir = root ? memoryRootDir() : memoryDir()
        if (process.platform !== 'win32') {
          sendJson(501, { ok: false, path: dir, error: '只支持 Windows：这里用 Explorer 打开目录' })
          return
        }
        void mkdir(dir, { recursive: true })
          .then(() => {
            // detached + ignore: the explorer process must not hold this host
            // open, and its exit code is meaningless (it often returns 1 anyway).
            const child = spawn('explorer.exe', [dir], { detached: true, stdio: 'ignore' })
            child.on('error', () => {})
            child.unref()
            sendJson(200, { ok: true, path: dir, space: memorySpace() })
          })
          .catch((error) => sendJson(500, {
            ok: false,
            path: dir,
            error: error instanceof Error ? error.message : String(error),
          }))
      },
    }))

    // Sidebar master switch: read and flip the 盯屏 state.
    const readJsonBody = (request) => new Promise((resolve) => {
      let raw = ''
      request.on('data', (chunk) => { raw += chunk })
      request.on('end', () => {
        try { resolve(raw === '' ? {} : JSON.parse(raw)) } catch { resolve({}) }
      })
      request.on('error', () => resolve({}))
    })

    // 千问云 ASR 的 Key 属于凭据库，不属于插件配置。旧版本把 Key 明文写进了
    // asrQwenCloudApiKey；第一次从这里保存/清除时顺手把它清掉，避免两份副本。
    async function clearLegacyQwenPlaintextKey() {
      if (asrQwenCloudApiKey() === '') return false
      const editor = ctx.get('configEditor')
      const entry = ctx.fiber === undefined ? undefined : ctx.fiber.entry
      if (editor === undefined || typeof editor.edit !== 'function' || entry === undefined) return false
      await editor.edit(entry, (existing) => ({ ...(existing ?? {}), asrQwenCloudApiKey: '' }))
      return true
    }

    // Save/clear the Qwen ASR key in the DSH credential store. Only loopback
    // peers may change it, the value is written once and never echoed back.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/qwen-key',
      handler: (request, response) => {
        const sendJson = (status, body) => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        if (!loopback) {
          sendJson(403, { ok: false, error: 'only loopback peers may change the credential' })
          return
        }
        void readJsonBody(request).then(async (body) => {
          const action = String(body.action || '')
          if (action === 'save') {
            const raw = String(body.key === undefined || body.key === null ? '' : body.key).trim().replace(/^Bearer\s+/i, '').trim()
            if (raw.length < 8 || raw.length > 512 || /[\s\u0000-\u001f\u007f]/.test(raw)) {
              sendJson(400, { ok: false, error: 'API Key 格式不对：粘贴千问AI平台控制台生成的 Key 即可。' })
              return
            }
            await storeQwenCloudKey(ctx, raw)
            const plaintextCleared = await clearLegacyQwenPlaintextKey()
            const state = await qwenCredentialState(ctx)
            sendJson(200, { ok: true, action: 'save', configured: state.configured, source: state.source, plaintextCleared })
            return
          }
          if (action === 'clear') {
            await clearQwenCloudKey(ctx)
            const plaintextCleared = await clearLegacyQwenPlaintextKey()
            const state = await qwenCredentialState(ctx)
            sendJson(200, { ok: true, action: 'clear', configured: state.configured, source: state.source, plaintextCleared })
            return
          }
          sendJson(400, { ok: false, error: 'action 需要 save 或 clear。' })
        }).catch((error) => {
          sendJson(500, { ok: false, error: error instanceof Error ? error.message : String(error) })
        })
      },
    }))

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/watch-state',
      handler: (request, response) => {
        const sendJson = (status, body) => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        void sendJson(200, watchState())
      },
    }))

    // The wake instruction the page previews. The config form only carries
    // stored settings, so a derived prompt cannot ride in its snapshot; the page
    // asks here instead of keeping its own copy of the preset bodies, which is
    // how the two drifted apart (page said 15~60字, wake said 16~24字).
    //
    // POST with the draft values: the preview must follow an unsaved preset
    // switch, and a 1200-character custom prompt does not fit in a query string.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/wake-prompt',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { error: 'this endpoint only answers loopback peers' })
          return
        }
        void readJsonBody(request).then((body) => {
          const preset = resolveWakePromptPreset(String(body?.preset ?? ''), body?.useCustom === true)
          sendJson(200, {
            preset,
            effective: effectiveWakePrompt({
              preset,
              custom: String(body?.custom ?? ''),
              useCustom: body?.useCustom === true,
              extra: VISUAL_ENTITY_CHECK,
            }),
            labels: { buddy: WAKE_PROMPT_PRESETS.buddy.label, narrator: WAKE_PROMPT_PRESETS.narrator.label },
          })
        })
      },
    }))

    // Event timeline for the outside world (a phone panel, a script, the
    // configuration page): same semantics as game_events, long poll included.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/events',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { events: [], error: 'this endpoint only answers loopback peers' })
          return
        }
        const url = new URL(String(request.url ?? '/'), 'http://127.0.0.1')
        const number = (name) => {
          const raw = url.searchParams.get(name)
          const value = Number(raw)
          return raw !== null && Number.isFinite(value) ? value : null
        }
        void (async () => {
          try {
            if (watcher.queue === null || !watcher.running) {
              sendJson(200, { events: [], nextId: 0, quiet: true, running: false })
              return
            }
            const waitSec = Math.max(0, Math.min(30, number('wait') ?? 0))
            const sinceId = number('sinceId')
            const lastSec = number('lastSec')
            const state = waitSec > 0
              ? await watcher.queue.wait({ sinceId, waitMs: waitSec * 1000, limit: 100 })
              : watcher.queue.read({ sinceId, lastSec: lastSec ?? 0, limit: 100 })
            sendJson(200, { ...state, running: true })
          } catch (error) {
            sendJson(500, { events: [], error: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/watch-toggle',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { running: false, error: 'this endpoint only answers loopback peers' })
          return
        }
        void (async () => {
          const body = await readJsonBody(request)
          try {
            const state = body && body.enabled === true ? await startWatching() : await stopWatching()
            sendJson(200, state)
          } catch (error) {
            sendJson(500, { running: watcher.running, error: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))

    // Live audio level for the configuration page's meter.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/audio-level',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { running: false, error: 'this endpoint only answers loopback peers' })
          return
        }
        void (async () => {
          try {
            if (!watcher.running || !watcher.audioRunning) {
              sendJson(200, { running: false, channels: [], routing: watcher.audioRouting })
              return
            }
            const generation = audioGeneration
            const upstream = await fetch(`${audioUrl()}/channels`, { signal: AbortSignal.timeout(4000) })
            if (!upstream.ok) throw new Error(`audio sidecar answered HTTP ${upstream.status}`)
            const data = await upstream.json()
            const channels = watcher.running && generation === audioGeneration && Array.isArray(data.channels)
              ? data.channels : []
            sendJson(200, { running: channels.some((route) => route.running), channels, routing: watcher.audioRouting })
          } catch (error) {
            sendJson(500, { running: false, error: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))

    // Newest frame as a plain image URL: the pet window (or any other display)
    // can show it without knowing the frames directory.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/frame.png',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback || watcher.lastPath === '') {
          response.writeHead(404, { 'cache-control': 'no-store' })
          response.end()
          return
        }
        void (async () => {
          try {
            const bytes = await readFile(watcher.lastPath)
            response.writeHead(200, {
              'content-type': 'image/png',
              'content-length': String(bytes.length),
              'cache-control': 'no-store',
            })
            response.end(bytes)
          } catch {
            response.writeHead(404, { 'cache-control': 'no-store' })
            response.end()
          }
        })()
      },
    }))

    // Audio device list for the configuration page's input picker.
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/audio-devices',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { loopback: [], input: [], error: 'this endpoint only answers loopback peers' })
          return
        }
        void (async () => {
          try {
            await ensureAudioService()
            const response2 = await fetch(`${audioUrl()}/devices`, { signal: AbortSignal.timeout(10000) })
            if (!response2.ok) throw new Error(`audio sidecar answered HTTP ${response2.status}`)
            const payload = await response2.json()
            const helper = await windowAudioHelperPath()
            const routing = resolveRouting({ ...audioChannels(), devices: payload, windowMode: resolveTarget(config).mode === 'window',
              windowHelper: Boolean(helper && await windowAudioDotnetPath()) })
            sendJson(200, { ...payload, routing: { ...routing, line: describeRouting(routing) }, activeRouting: watcher.audioRouting })
          } catch (error) {
            sendJson(500, {
              loopback: [],
              input: [],
              error: error instanceof Error ? error.message : String(error),
            })
          }
        })()
      },
    }))

    // 保留档位估算：配置页选 15 / 30 / 60 分钟档时，按实测采样节奏换算成四个环形
    // 缓冲的大小和预计磁盘占用。只读：不启动盯屏、不写配置；单帧均值取磁盘上现有
    // 截图（不足 5 张时用 420 KB 兜底）。
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/retention',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { ok: false, error: 'this endpoint only answers loopback peers' })
          return
        }
        void (async () => {
          try {
            const frameBytes = await averageFrameBytes()
            const plans = {}
            for (const [key, minutes] of Object.entries(RETENTION_PRESETS)) {
              const plan = retentionPlan(minutes, retentionCadence())
              plans[key] = { ...plan, bytes: estimateDiskBytes(plan, frameBytes) }
            }
            const custom = {
              minutes: null,
              keepFrames: rawKeepFrames(),
              frameHistory: rawFrameHistory(),
              keepTextEvents: rawKeepTextEvents(),
              eventCapacity: rawEventCapacity(),
            }
            sendJson(200, {
              ok: true,
              preset: retentionPreset(),
              frameBytes,
              frameDisk: await frameDiskStatus(keepFrames(), frameBytes),
              plans,
              custom: { ...custom, bytes: estimateDiskBytes(custom, frameBytes) },
            })
          } catch (error) {
            sendJson(500, { ok: false, error: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))

    // 环境自检：配置页点一下，把采样 → 帧 → OCR → 音频 → ASR 逐段探一遍。
    // 只读：不启动盯屏，不写配置；盯屏关着时如实回答“关着”。
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/selfcheck',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { checks: [], error: 'this endpoint only answers loopback peers' })
          return
        }
        void (async () => {
          try {
            sendJson(200, await collectSelfCheck())
          } catch (error) {
            sendJson(500, {
              checks: [],
              error: error instanceof Error ? error.message : String(error),
            })
          }
        })()
      },
    }))

    // 独立桌宠（standalone-pet）：配置页的连接状态与「测试气泡」。
    // 页面是浏览器 surface，不能直接访问 127.0.0.1 上的独立应用（CORS/私网
    // 策略都会拦），所以这两个路由在 Host 侧代理。只读状态与用户主动触发的
    // 测试气泡都不依赖盯屏开关。
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/pet-standalone/status',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { state: 'error', ok: false, detail: 'this endpoint only answers loopback peers' })
          return
        }
        void (async () => {
          try {
            // Opening/refreshing the panel is the one place that pays for a full
            // status read (two requests) after re-resolving the saved config, and
            // the answer is fed back so the page and the delivery path agree.
            standaloneSettingsCache.invalidate()
            const backend = createPetBackend({
              kind: 'standalone',
              port: standalonePort(),
              token: standaloneToken(),
              timeoutMs: 1500,
              settingsCache: standaloneSettingsCache,
            })
            const result = await backend.status()
            petHealth.noteResult(result)
            sendJson(200, result)
          } catch (error) {
            sendJson(500, { state: 'error', ok: false, detail: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/pet-standalone/test',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { ok: false, state: 'error', error: 'only loopback peers may send a test bubble' })
          return
        }
        void (async () => {
          try {
            // A test bubble is the player asking "does this config work": resolve
            // it now and let the health cache learn from the answers below.
            standaloneSettingsCache.invalidate()
            let backend = createPetBackend({
              kind: 'standalone',
              port: standalonePort(),
              token: standaloneToken(),
              generation: standaloneStream.generation,
              streamId: standaloneStream.id,
              timeoutMs: 1500,
              settingsCache: standaloneSettingsCache,
            })
            const status = await backend.status()
            petHealth.noteResult(status)
            if (status.state !== 'connected') {
              sendJson(200, { ok: false, state: status.state, error: status.detail || status.state, detail: status.detail || '' })
              return
            }
            const shaped = shapeForPet('独立桌宠连接正常', PET_LINE_CAP)
            if (!shaped.ok) {
              sendJson(200, { ok: false, state: 'connected', error: 'filtered:' + shaped.reason })
              return
            }
            const testLifetime = standaloneLifetime('test')
            const testPayload = {
              text: shaped.text,
              speak: false,
              expiresAt: Date.now() + testLifetime.expiresAtMs,
              meta: { source: 'game-companion', kind: 'test' },
            }
            let sent = await backend.say(testPayload)
            petHealth.noteResult(sent)
            if (!sent.ok && sent.code === 'stale-generation') {
              const nextGeneration = Number(sent.currentGeneration)
              if (Number.isFinite(nextGeneration) && nextGeneration >= 0 && nextGeneration !== standaloneStream.generation) {
                standaloneStream.generation = nextGeneration
                backend = createPetBackend({
                  kind: 'standalone',
                  port: standalonePort(),
                  token: standaloneToken(),
                  generation: standaloneStream.generation,
                  streamId: standaloneStream.id,
                  timeoutMs: 1500,
                  settingsCache: standaloneSettingsCache,
                })
                sent = await backend.say(testPayload)
                petHealth.noteResult(sent)
              }
            }
            if (!sent.ok) {
              sendJson(200, {
                ok: false,
                state: 'connected',
                error: sent.error,
                code: sent.code || '',
                detail: sent.detail || '',
              })
              return
            }
            const delivery = await backend.waitForDelivery(sent, { timeoutMs: 2500, intervalMs: 150, needSpeech: false })
            sendJson(200, {
              ok: true,
              state: 'connected',
              messageId: sent.messageId,
              shown: delivery.ok === true,
              shownAt: delivery.ok === true ? delivery.shownAt : 0,
              delivery: delivery.ok === true ? 'event' : (delivery.reason || 'timeout'),
            })
          } catch (error) {
            sendJson(500, { ok: false, state: 'error', error: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))

    // 鱼你一起（dsh-fish-withu）：同一 Host 进程里的插件服务，没有端口也没有配对
    // 令牌，所以这两条路由只读服务状态、或在用户点击时发一条测试气泡；同样不依赖
    // 盯屏开关。页面是浏览器 surface，直接 import 不到服务，仍由 Host 代理。
    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/pet-fish-withu/status',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'GET' && request.method !== 'HEAD') {
          response.writeHead(405, { allow: 'GET' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { ok: false, state: 'error', loaded: false, error: 'this endpoint only answers loopback peers' })
          return
        }
        void (async () => {
          const pet = petFishWithU()
          if (pet === null) {
            sendJson(200, {
              ok: false,
              state: 'not-loaded',
              loaded: false,
              running: false,
              ready: false,
              error: '未安装或未启用 dsh-fish-withu 插件',
            })
            return
          }
          try {
            const snapshot = await pet.status()
            const state = snapshot && typeof snapshot === 'object' && snapshot.status && typeof snapshot.status === 'object'
              ? snapshot.status
              : {}
            const ready = state.ready === true
            const running = state.running === true
            sendJson(200, {
              ok: ready,
              state: ready ? 'connected' : running ? 'starting' : 'not-running',
              loaded: true,
              running,
              ready,
              // Diagnostics the settings page can ignore: the running model and the
              // pet's own last log lines (geometry/hit, TTS, cues). Without them a
              // "the bubble is in the wrong place" report has no data behind it.
              live2d: state.live2d && typeof state.live2d === 'object' ? state.live2d : null,
              pageReady: state.pageReady === true,
              logs: Array.isArray(state.logs) ? state.logs.slice(-12).map((line) => String(line).slice(0, 200)) : [],
              error: String(state.error || ''),
            })
          } catch (error) {
            sendJson(500, { ok: false, state: 'error', loaded: true, error: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))

    webCtx.effect(() => webCtx.webServer.register({
      kind: 'exact',
      path: '/dsh-game-companion/pet-fish-withu/test',
      handler: (request, response) => {
        const remote = String(request.socket === undefined ? '' : request.socket.remoteAddress ?? '')
        const loopback = remote === '127.0.0.1' || remote === '::1' || remote === '::ffff:127.0.0.1'
        const sendJson = (status, body) => {
          response.writeHead(status, {
            'content-type': 'application/json; charset=utf-8',
            'cache-control': 'no-store',
          })
          response.end(JSON.stringify(body))
        }
        if (request.method !== 'POST') {
          response.writeHead(405, { allow: 'POST' })
          response.end()
          return
        }
        if (!loopback) {
          sendJson(403, { ok: false, state: 'error', error: 'only loopback peers may send a test bubble' })
          return
        }
        void (async () => {
          const pet = petFishWithU()
          if (pet === null) {
            sendJson(200, { ok: false, state: 'not-loaded', error: '未安装或未启用 dsh-fish-withu 插件' })
            return
          }
          const shaped = shapeForPet('鱼你一起连接正常', PET_LINE_CAP)
          if (!shaped.ok) {
            sendJson(200, { ok: false, state: 'connected', error: 'filtered:' + shaped.reason })
            return
          }
          try {
            const shown = await pet.say(shaped.text, { interrupt: true })
            sendJson(200, {
              ok: true,
              state: 'connected',
              shown: shown === null || typeof shown !== 'object' || shown.shown !== false,
              chunks: Number(shown && shown.chunks) || 0,
            })
          } catch (error) {
            sendJson(200, { ok: false, state: 'error', error: error instanceof Error ? error.message : String(error) })
          }
        })()
      },
    }))
  })

  // 盯屏开关是陪玩功能唯一的入口：插件加载时**不**启动任何采集，即使配置里已经
  // 填了音频来源；配置改动也只在盯屏开启时才跟随启停音频通道。关闭状态下改配置
  // 不会拉起音频/转写服务，开启时 startWatching 会按最新配置启动。
  let appliedAudioSettings = audioSettingsKey()
  let appliedMemoryByVideoTitle = memoryByVideoTitle()
  let appliedMemorySpace = String(readOption(config, 'memorySpace', '')).trim()
  let appliedAsrHotwordsByVideo = asrHotwordsByVideo()
  /** What the sampler was started with; a change here needs a fresh start(). */
  const captureSignature = () => {
    const target = resolveTarget(config)
    // Raw-frame crop and cadence are start options, unlike per-save captureRect.
    const rawKey = actionRawFrames() ? JSON.stringify([readOption(config, 'captureRect', ''), readOption(config, 'actionFps', 5)]) : ''
    return [target.mode, target.backend, target.windowTitle, target.processName, String(target.region || ''), target.mode === 'screen' && readOption(config, 'screenProbeAgent', true) === true, maskWindows().join('+'), lockWindow() ? '1' : '0', autoVideoBox() ? videoBoxIntervalMs() : 0, rawKey].join('|')
  }
  let appliedCaptureKey = captureSignature()
  /** The crop string the current anchor belongs to; editing it re-anchors. */
  let appliedCaptureRect = String(readOption(config, 'captureRect', '')).trim()
  let appliedFactsConfig = [hudRect(), banterMode(), banterShadow()].join('|')
  let appliedPetBackend = petBackendKind()
  /** The OCR read range the running watch last used; a live switch re-arms the sweep. */
  let appliedOcrFrameMode = ocrFrameMode()
  /** Engine and cloud consent decide whether a frame pass can run at all. */
  let appliedOcrFrameEngine = configuredOcrEngine()
  let appliedOcrFrameConsent = ocrFrameCloudConsent()
  // Configuration drift is invisible after the fact: round 5 lost window capture
  // and the ASR hotwords between rounds and nothing recorded when or why. The
  // configuration page re-applies the plugin rather than calling a tool, so the
  // comparison has to live here. This runs after the accessors above are bound.
  try {
    const applied = configSnapshot()
    if (lastAppliedSnapshot === null) {
      void appendDecision({ t: Date.now(), kind: 'config', source: 'load', values: applied })
    } else {
      const drift = diffSnapshot(lastAppliedSnapshot, applied)
      if (drift.changed.length > 0) {
        void appendDecision({ t: Date.now(), kind: 'config-change', source: 'apply', ...drift })
      }
    }
    lastAppliedSnapshot = applied
  } catch {
    /* logging is best-effort */
  }

  ctx.on('settings/document-updated', (namespace) => {
    if (namespace !== 'game-companion') return
    const savedOcr = configuredOcrEngine()
    if (watcher.running && watcher.settings?.ocrEngine === FLASH_OCR_ENGINE && savedOcr !== FLASH_OCR_ENGINE) {
      watcher.settings.flashOcrRevoked = true
      flashOcr.reset()
    }
    if (savedOcr === 'off') resetSubtitleOcr()
    else if (ocrEngine() !== FLASH_OCR_ENGINE) flashOcr.interrupt()
    // Read range is read live by the next OCR pass, but the mode decides whether
    // the sweep clock should exist and which baseline picture is still valid, so
    // a switch must take effect here as well as on the next pass.
    const nextOcrFrameMode = ocrFrameMode()
    if (nextOcrFrameMode !== appliedOcrFrameMode) {
      appliedOcrFrameMode = nextOcrFrameMode
      resetOcrFrameState('mode-change')
      if (watcher.running) armOcrFrameSweep(500)
    }
    const nextOcrFrameEngine = configuredOcrEngine()
    const nextOcrFrameConsent = ocrFrameCloudConsent()
    if (nextOcrFrameEngine !== appliedOcrFrameEngine || nextOcrFrameConsent !== appliedOcrFrameConsent) {
      appliedOcrFrameEngine = nextOcrFrameEngine
      appliedOcrFrameConsent = nextOcrFrameConsent
      // The steady sweep exists only for local change mode; the cloud full path
      // has no clock. Re-arming also stops it when the new pair cannot use it.
      if (watcher.running) armOcrFrameSweep(500)
    }
    // A saved token/port must win over the settings cache; otherwise the next
    // lease tick or bubble keeps using the old app config for up to the TTL.
    standaloneSettingsCache.invalidate()
    const nextPetBackend = petBackendKind()
    if (nextPetBackend !== appliedPetBackend) {
      // Switching away from the standalone app must drop its queued lines now,
      // not after the 3s lease expires; switching to it starts a fresh lease.
      if (appliedPetBackend === 'standalone') void cancelStandaloneStream('backend-switch')
      appliedPetBackend = nextPetBackend
      if (watcher.running && nextPetBackend === 'standalone') startStandaloneLease()
    }
    if (!isCloudAsrEngine(asrEngine())) {
      if (watcher.running && isCloudAsrEngine(watcher.settings?.asrEngine)) watcher.settings.cloudAsrRevoked = true
      resetCloudAsr()
    }
    const nextAudioSettings = audioSettingsKey()
    if (nextAudioSettings !== appliedAudioSettings) {
      appliedAudioSettings = nextAudioSettings
      if (watcher.running) {
        if (!audioConfigured()) {
          void stopAudioCapture()
        } else {
          void startAudioCapture().catch((error) => {
            watcher.audioError = error instanceof Error ? error.message : String(error)
          })
        }
      }
    }
    const nextAsrHotwordsByVideo = asrHotwordsByVideo()
    if (nextAsrHotwordsByVideo !== appliedAsrHotwordsByVideo) {
      appliedAsrHotwordsByVideo = nextAsrHotwordsByVideo
      if (watcher.running) detach(reloadVideoHotwords(), 'video-hotwords')
    }
    const nextMemorySpace = String(readOption(config, 'memorySpace', '')).trim()
    if (nextMemorySpace !== appliedMemorySpace) {
      appliedMemorySpace = nextMemorySpace
      if (watcher.running) {
        captureScope.invalidate()
        clearCaptureInputs()
        resetMemoryScopedState(agentState.title, agentState.title, 'config')
      }
    }
    const nextMemoryByVideoTitle = memoryByVideoTitle()
    if (nextMemoryByVideoTitle !== appliedMemoryByVideoTitle) {
      appliedMemoryByVideoTitle = nextMemoryByVideoTitle
      if (watcher.running) {
        captureScope.invalidate()
        clearCaptureInputs()
        resetMemoryScopedState(agentState.title, agentState.title, 'config')
      }
    }
    // The sampled window, its handle lock and the blacked-out overlays are fixed
    // at start(): changing them mid-game must restart the sampler, otherwise the
    // old geometry (and the old mask) keeps being used.
    const nextRect = String(readOption(config, 'captureRect', '')).trim()
    if (nextRect !== appliedCaptureRect) {
      // A new crop was measured; the old anchor no longer describes anything.
      appliedCaptureRect = nextRect
      resetCaptureRectAnchor()
    }
    if (!watcher.running) {
      appliedCaptureKey = captureSignature()
      return
    }
    const nextFacts = [hudRect(), banterMode(), banterShadow()].join('|')
    if (nextFacts !== appliedFactsConfig) {
      appliedFactsConfig = nextFacts
      hudAnchor = null
      captureScope.invalidate()
      clearCaptureInputs()
    }
    const key = captureSignature()
    if (key === appliedCaptureKey) return
    appliedCaptureKey = key
    void (async () => {
      try {
        await stopWatching()
        await startWatching()
      } catch (error) {
        watcher.error = error instanceof Error ? error.message : String(error)
      }
    })()
  })

  /**
   * One sampler pass: probe, compare, and save a frame only when the scene moved
   * enough and the previous saved frame is old enough.
   */
  async function tick() {
    if (!watcher.running || watcher.busy || watcher.settings.mode !== 'screen') return
    watcher.busy = true
    const generation = watcher.generation
    const settings = watcher.settings
    try {
      const probe = await captureFrame({
        mode: 'probe',
        target: settings.mode,
        windowTitle: settings.windowTitle,
        processName: settings.processName,
        outDir: framesDir(),
      })
      // A start() that landed while this probe was in flight owns the counters now.
      if (generation !== watcher.generation) return
      noteCapture({ captureStatus: 'ok', sourceMode: 'screen', sampledAt: Date.now(), w: probe.w, h: probe.h })
      noteProbe(Date.now())
      watcher.samples += 1
      if (watcher.samples === 8) void appendDecision({ t: Date.now(), kind: 'probe-cadence', engine: watcher.engine, ...probeCadence() })
      watcher.error = ''
      const previous = watcher.lastCells
      const previous2 = watcher.cells2
      watcher.cells2 = previous
      watcher.lastCells = probe.cells
      if (!previous && !onlineSampler) return

      const ratio = previous ? changedRatio(previous, probe.cells) : 0
      watcher.lastRatio = ratio
      if (!onlineSampler && ratio < settings.changeThreshold) return
      // Three criteria instead of one: a hot 3x2 block (a small dialogue box, an
      // item appearing) or a changed area both count, but a subtitle rewrite must
      // stay an overlay — measured on 24x14, two rewritten subtitle rows fill a
      // whole block and would otherwise fire on every line.
      const change = classifySample({
        ratio,
        rowCounts: previous ? rowCountsFromCells(previous, probe.cells, GRID_COLS, GRID_ROWS) : null,
        cols: GRID_COLS,
        rows: GRID_ROWS,
        back: previous2 === null ? null : changedRatio(previous2, probe.cells),
        cellsBefore: previous,
        cellsAfter: probe.cells,
      })
      if (change.kind === 'flash') {
        if (watcher.lastMotion !== null && watcher.lastMotion.change !== 'overlay') markFlash()
        if (!onlineSampler) return
      }
      let reason = null
      const floor = onlineSampler && previous ? observeNoise(ratio, settings.changeThreshold) : 0
      const threshold = onlineSampler ? Math.min(settings.changeThreshold, Math.max(0.004, floor)) : settings.changeThreshold
      const meaningful = ratio >= threshold && (!onlineSampler || ratio > floor) && change.kind !== 'flash'
      if (onlineSampler) {
        if (meaningful && Date.now() - watcher.lastEventAt >= minGapMs()) {
          watcher.lastEventAt = Date.now()
          recordMotion(change, null)
          if (change.kind === 'overlay') kickOcr()
        }
        reason = sampleReason(watcher.lastTickAt, change.kind === 'overlay' || change.kind === 'flash' ? 0 : ratio, floor)
        if (reason !== 'change' && reason !== 'fill') return
      } else {
        if (Date.now() - watcher.lastEventAt < minGapMs()) return
        watcher.lastEventAt = Date.now()
        if (change.kind === 'overlay') {
          recordMotion(change, null)
          kickOcr()
          return
        }
      }

      const frame = await captureFrame({
        mode: 'capture',
        target: settings.mode,
        windowTitle: settings.windowTitle,
        processName: settings.processName,
        maxWidth: settings.maxWidth,
        outDir: framesDir(),
      })
      if (generation !== watcher.generation) return
      watcher.changes += 1
      watcher.lastFrameAt = Date.now()
      watcher.lastPath = frame.path
      const record = {
        path: frame.path,
        at: watcher.lastFrameAt,
        ratio: Number(change.ratio.toFixed(3)),
        change: change.kind,
      }
      watcher.frames.push(record)
      noteSavedSample(record, reason)
      if (!onlineSampler) recordMotion(change, record)
      if (watcher.frames.length > frameHistory()) watcher.frames.splice(0, watcher.frames.length - frameHistory())
      kickOcr(watcher.lastFrameAt)
      // The timeline got the event either way; only a cut or a big move is worth
      // interrupting the player for.
      if ((!onlineSampler || (meaningful && reason === 'change' && change.kind !== 'overlay')) && shouldWakeWithCriteria(change)) detach(maybeNotify({ ratio: change.ratio, text: watcher.lastText, kind: change.kind, cuts: watcher.cuts, frame: record.path, sampledAt: record.at }), 'wake')
      await pruneFrames(framesDir(), keepFrames(), { pin: (path) => watcher.pinnedFrames.has(path) })
    } catch (error) {
      if (generation !== watcher.generation) return
      watcher.error = error instanceof Error ? error.message : String(error)
      // A missing or renamed game window keeps the sampler alive: the user may
      // alt-tab back, or fix the target with another start call.
    } finally {
      watcher.busy = false
    }
  }

  /**
   * Arm the one and only sampler loop for the current generation.
   *
   * A self-rescheduling timeout is used instead of `setInterval` so a pass never
   * overlaps the next one, and every handle lands in `loopTimers` for teardown.
   * It must stay inside `apply`: it calls `tick`, which is private to the plugin
   * instance, and an undefined reference thrown from a timer callback aborts the
   * Host process.
   */
  function armSamplerLoop() {
    const generation = watcher.generation
    const interval = watcher.settings.intervalMs
    const handle = setTimeout(() => {
      loopTimers.delete(handle)
      if (!watcher.running || generation !== watcher.generation) return
      // Nothing may escape a timer callback: the Host aborts on an uncaught throw.
      void Promise.resolve()
        .then(() => tick())
        .catch((error) => {
          watcher.error = error instanceof Error ? error.message : String(error)
        })
        .finally(() => {
          if (watcher.running && generation === watcher.generation) armSamplerLoop()
        })
    }, interval)
    // The sampler must never keep the Host process alive on its own.
    if (typeof handle.unref === 'function') handle.unref()
    loopTimers.add(handle)
  }
}

/** Exported for tests and for the plugin detail document. */
export const internals = { GRID_COLS, GRID_ROWS, defaultFrameDir, describeAge, readOption, resolveTarget, resolveMode }