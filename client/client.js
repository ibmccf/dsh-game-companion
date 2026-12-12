/**
 * Configuration page for the game companion plugin.
 *
 * Three registrations, all pointing at the same form:
 *   - `plugins.tab`        a "肥鱼实况" tab on the sidebar Plugins page, beside
 *                          Installed, so the page is one click from the sidebar;
 *   - `settings.section`   a "肥鱼实况" entry in the Settings navigation;
 *   - `plugins.row.config` the row's own configure page inside the bundle page.
 *
 * The first two own their Host form through `ctx.configForms.get(entryId)`; the
 * third renders the form the Plugins page hands down. Both paths end in the same
 * `ConfigFields` component, so the two entry points cannot drift apart.
 *
 * Every field is declared `volatile` by the Host plugin, so a save applies live:
 * the Host plugin is not remounted and the next tool call reads the new value.
 */
window.__ModuleLoader__.load({
  id: 'dsh-game-companion',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const ENTRY_ID = 'game-companion'
    const LOCALE_NS = 'dsh-game-companion'
    const localeCopy = {
      zh: {
        allReminderSettings: '全部提醒设置 →',
        petDeliveryMode: '自动播报模式',
        petDeliveryAll: '无话不谈',
        petDeliveryMarked: '只播有料',
        petDeliveryHint: '「无话不谈」包含自动陪看和聊天回复。「只播有料」只播带鱼标记的自动回复，聊天回复可单独开关。两种模式都不显示或朗读开头的鱼标记，不播「无」。',
        petChatIncluded: '「无话不谈」已包含聊天回复。切换到「只播有料」后可单独设置。',
        petChatHint: '在「只播有料」模式下，陪看会话中你主动提问的回复也可以发给桌宠，不需要鱼标记。',
        petActionTags: '加动作标签',
        petActionTagsToggle: '让模型在句尾加动作标签',
        petActionTagsHint: '例如（乐）或（疑）。动作标签不决定是否播报；鱼你一起如何表演由「脚本」单独控制。',
        petRequiresBackend: '选择一个桌宠后端。',
        banterShadowNotice: '全局影子运行已开启，吐槽只记录、不播报。前往提醒设置 →',
        memoryConsolidateTitle: '记忆整理（实验）',
        silentReviewTitle: '静默整理（实验）',
        silentReviewToggle: '启用静默整理',
        silentReviewHint: '盯屏时遇到新线索、对话停顿或连续回复后，可能向配置的模型发送近期字幕、音频转写和已送达的搭子回复等文字资料，用于做短笔记。不上传截图或音频，不发言；可独立于主动提醒开启，会增加模型用量。保存后生效。',
        asrDeepSeekEngine: 'DeepSeek 云端 ASR',
        asrDeepSeekNote: '保存并重新开启盯屏以启用此引擎。只有逐路允许云端转写的启用通道才能发送语音短片段；撤回授权后不再提交该路的新片段。发送到 DeepSeek 官方 API，使用 DSH 已保存的 API Key，按音频时长计费，自动识别语言，不支持热词。',
        audioRouting: '音频通道',
        audioRoutingHint: '选择画面来源不会自动隔离声音。未配置时不采集；首次保存音频设置会应用下方开关（预选启用桌面回环，游戏和玩家麦克风预选关闭）。',
        audioGame: '游戏音频',
        audioGameHint: '可跟随实际匹配的盯屏窗口，或在 Windows 音量混合器中把游戏单独输出到虚拟线缆（如 CABLE Input），再选录音端（CABLE Output）。启用并确认后才会作为剧情素材；更换音源或关闭通道会清除确认和授权。游戏音源不可用时不会自动改用桌面混音——需要桌面顶上时，打开它自己的「作为剧情依据」开关。',
        audioStory: '作为剧情依据',
        audioStoryHint: '三个通道各自决定：这一路的转写算不算剧情。默认只有游戏通道开。游戏通道不可用（网页版游戏、没装虚拟线缆、窗口回环绑不上）时，可以打开桌面回环——它会连同桌面上的所有声音一起被当成剧情，由你确认这一路确实装着这款游戏。玩家麦克风打开后，你自己的话也会进剧情。每一句进事件时都会标好来源（游戏/桌面/玩家）。',
        audioGameSource: '音源',
        audioGameChoose: '选择游戏音源',
        audioGameSetup: '可选跟随盯屏窗口或专用输入（如 CABLE Output）；不要用麦克风代替。',
        audioWindowSource: '跟随盯屏窗口',
        audioWindowScope: '需要 Windows 窗口音频组件；采集实际匹配窗口所属进程及其子进程的声音，不保证只录到一个浏览器标签页。',
        audioWindowRequiresMode: '可先保存此音源；须切换为窗口采集并匹配到目标窗口才会采音。',
        audioWindowRequiresTarget: '请先设置窗口标题或进程名；实际匹配到窗口后才会采音。',
        audioWindowRestart: '更改采集范围或窗口目标后，请保存并重新开启盯屏。',
        audioWindowConfigureMode: '前往采集范围',
        audioWindowConfigureTarget: '前往窗口目标',
        audioWindowConfirm: '我确认盯屏匹配到的窗口进程及其子进程的声音可作为游戏音频',
        audioWindowConsentScope: '确认和远端授权随盯屏目标生效，切换目标前请重新核对。',
        audioActiveRouting: '当前采集路由：',
        audioDesktop: '桌面音频',
        audioDesktopHint: '系统回环可能录到其他应用和通知，只用于诊断，不能作为目标剧情素材。',
        audioPlayer: '玩家麦克风',
        audioPlayerHint: '默认关闭。麦克风可能录到私人对话、扬声器声音和桌宠朗读，不作为目标剧情素材。',
        audioDevice: '设备',
        audioLoopback: '系统回环（默认输出）',
        audioDefaultInput: '系统默认输入',
        audioUnavailable: '已保存的设备不可用或需要重新选择',
        audioEnable: '启用通道',
        audioConfirm: '我确认此设备只接收目标游戏的声音',
        audioConsent: '允许此通道发送语音到远端 ASR',
        audioConsentHint: '授权后，此通道的语音片段可发给所选远端引擎（DeepSeek 或配置的 HTTP API，包括本机地址）。默认不发送；换音源或关闭通道会清除授权，换服务前请重新核对。',
        audioDisableAll: '关闭所有音频通道',
        audioRefreshing: '正在读取设备…',
        audioRefresh: '刷新设备',
        audioDeviceError: '读取设备失败，可重试；请勿确认未核对的音频设备。',
        audioSavedRouting: '已保存配置的路由：',
        audioLegacy: '检测到旧单路音源。旧回环仅用于诊断，不作为剧情素材，也不会上传；旧麦克风不会自动启用。保存通道修改即以新设置为准。',
        audioNotConfigured: '尚未保存音频通道配置；请先设置并保存，或关闭所有通道。',
        audioInvalidConfig: '已保存的通道配置无法读取；修改通道并保存可替换它。',
        audioAllDisabled: '已保存的设置关闭了所有音频通道。',
        audioPending: '音频配置有未保存的修改；按「保存」后应用。',
        audioMeterHint: '下方电平来自正在进行的采集，不代表游戏音频已隔离或允许上传。',
        audioMeterOff: '未在采集',
        audioMeterWaiting: '等待电平数据…',
        cloudRecognitionCheck: '前往环境自检',
        asrQwenEngine: '本地 Qwen3-ASR-0.6B',
        asrQwenEngineNote: '需要本地 Python 环境和 Qwen3-ASR-0.6B 权重。默认使用 CPU，也可选 CUDA；支持把热词作为上下文，不提供转写置信度。',
        asrQwenDevice: 'Qwen 运行设备',
        asrQwenDeviceHint: '默认 CPU；使用 CUDA 需要兼容的 NVIDIA GPU 和 CUDA 版 PyTorch。',
        asrQwenModelPath: 'Qwen 模型路径',
        asrQwenModelPathHint: '指定本地模型目录，也可以用其他磁盘上的完整路径；默认是插件目录下的 asr/models/Qwen3-ASR-0.6B。',
        asrQwenPython: 'Qwen Python 路径',
        asrQwenPythonHint: '指定 Python 可执行文件，也可以用其他磁盘上的完整路径；默认是插件目录下的 asr/qwen-venv/Scripts/python.exe。',
        asrQwenLanguageHint: '选择 Qwen 要识别的语言或自动检测；这不会翻译台词。',
        asrQwenLanguageCustom: '自定义（当前配置）',
        asrQwenSetup: 'Qwen 安装与检查',
        asrQwenSetupHint: '首次使用前，先安装 Qwen 的 Python 依赖并下载 Qwen3-ASR-0.6B 模型权重。保存后重新开启盯屏，再用环境自检确认转写状态。',
        asrQwenCheck: '前往环境自检',
        asrQwenRequires: '选择本地 Qwen3-ASR-0.6B 引擎。',
        asrQwenHotwordsHint: '用逗号分隔角色名和专有名词。Qwen 会把它们作为转写上下文，也可供自动记人物使用。最多 20 个，每个至少 2 个字。',
        asrQwenRestart: 'Qwen 运行设置',
        ocrQuality: 'OCR 识别精度',
        ocrQualityStandard: '标准 OCR（默认）',
        ocrQualityHigh: '高精度 OCR',
        ocrQualityHint: '高精度 OCR 在 CPU 上运行，使用 Small 检测模型和 Medium 识别模型，比标准模式慢。保存后重新开启盯屏生效。',
        ocrQualityRequires: '开启文字识别（OCR），并选择 RapidOCR 引擎。',
        ocrFlashEngine: 'DeepSeek Flash（云端字幕识别）',
        ocrFlashHint: '开启后会将当前盯屏目标的字幕裁剪图发送到 DeepSeek 官方 API，使用 DSH「模型」设置里的 DeepSeek API Key，按模型用量计费。不会上传整帧，不影响本地的解谜区域和 HUD 识别。保存并重新开启盯屏后开始上传；切离此选项即停止发送新的裁剪图。',
        ocrXiaomiEngine: 'Xiaomi OCR（本机 Ollama）',
        ocrXiaomiPort: 'Xiaomi OCR 的 Ollama 端口',
        ocrXiaomiHint: '只连接本机 Ollama；默认端口 11434，未修改过 Ollama 端口就保持默认。首次使用前，请安装并启动 Ollama，然后在终端手动运行：',
        ocrXiaomiRestart: '切换到或切离 Xiaomi OCR、或更改端口后，请保存并重新开启盯屏。',
        ocrXiaomiPerformance: '用于盯屏字幕和手动查看画面。盯屏时实时识别采样的字幕区域，每次处理一张裁剪图，不是逐帧识别。模型在 CPU 或 GPU 上运行，通常比 RapidOCR 慢，字幕可能延迟或漏掉短暂出现的文字。解谜线索和 HUD 仍用 RapidOCR。',
        ocrXiaomiBatchRequires: '开启 OCR，并选择 RapidOCR 或 Windows OCR；Xiaomi OCR 和 DeepSeek Flash 每次只处理一张裁剪图。',
        ocrXiaomiRequires: '开启文字识别（OCR），并选择 Xiaomi OCR（本机 Ollama）。',
        ocrXiaomiInvalidPort: 'Ollama 端口必须是 1024–65535 之间的整数。',
        ocrEngine: '识别引擎',
      },
      en: {
        allReminderSettings: 'All reminder settings →',
        petDeliveryMode: 'Automatic messages',
        petDeliveryAll: 'All replies',
        petDeliveryMarked: 'Highlights only',
        petDeliveryHint: 'All replies includes automatic comments and direct chat replies. Highlights only filters automatic comments by the fish marker and lets you choose whether to include chat replies. Neither mode shows the leading marker or plays “无”.',
        petChatIncluded: 'All replies already includes chat replies. Select Highlights only to set this separately.',
        petChatHint: 'In Highlights only, also send answers to your questions in the watch conversation, even without a fish marker.',
        petActionTags: 'Add action tags',
        petActionTagsToggle: 'Ask the model to end replies with an action tag',
        petActionTagsHint: 'Tags such as （乐） or （疑） never determine which replies appear. The separate Script setting controls how Fish with U acts them out.',
        petRequiresBackend: 'Select a desktop pet backend.',
        banterShadowNotice: 'Global shadow mode is on. Banter is logged only. Go to Reminders →',
        memoryConsolidateTitle: 'Memory consolidation (experimental)',
        silentReviewTitle: 'Silent review (experimental)',
        silentReviewToggle: 'Enable silent review',
        silentReviewHint: 'While watching, new clues, a pause in dialogue, or several replies may send recent subtitles, audio transcripts, and delivered companion replies as text to the configured model for short notes. It does not upload screenshots or audio or send a reply. It works with proactive alerts off and adds model usage. Changes take effect after saving.',
        asrDeepSeekEngine: 'DeepSeek cloud ASR',
        asrDeepSeekNote: 'Save and restart Watch to enable this engine. Only enabled channels with permission can send short speech clips; revoking permission stops new submissions from that channel. Sends clips to the official DeepSeek API using your saved DSH API key. Billing is by audio duration; language detection is automatic and hotwords are unsupported.',
        audioRouting: 'Audio channels',
        audioRoutingHint: 'Choosing what to watch does not isolate audio automatically. A new setup does not capture audio before the first audio save, which applies the switches below. Desktop loopback is preselected on; game and player microphone are off.',
        audioGame: 'Game audio',
        audioGameHint: 'Follow the matched Watch window, or route only the game to a virtual cable in Windows Volume Mixer (e.g. CABLE Input) and select its recording endpoint (CABLE Output). Enable and confirm it to use the audio as story material. Changing the source or turning the channel off clears confirmation and permission. An unavailable game source never falls back to the desktop mix on its own — turn on that channel\'s "story material" switch instead.',
        audioStory: 'Use as story material',
        audioStoryHint: 'Per channel: does this transcript count as story? Only the game channel is on by default. When the game channel is unavailable (browser game, no virtual cable, window loopback cannot bind), turn on desktop loopback — everything on the desktop is treated as story then, so you are declaring that this mix really carries the game. Turning on the player microphone also puts your own words into the story. Every line is tagged with its source (game/desktop/player).',
        audioGameSource: 'Source',
        audioGameChoose: 'Select a game audio source',
        audioGameSetup: 'Choose the Watch window or a dedicated input (e.g. CABLE Output). Do not use a microphone instead.',
        audioWindowSource: 'Follow Watch window',
        audioWindowScope: 'Requires the Windows window audio helper. Captures audio from the matched window’s process and its child processes; it does not guarantee isolation of a single browser tab.',
        audioWindowRequiresMode: 'You can save this source now; it captures only after you switch to window capture and a target window is matched.',
        audioWindowRequiresTarget: 'Set a window title or process name first. Audio capture needs a matching window.',
        audioWindowRestart: 'After changing the capture range or window target, save and restart Watch.',
        audioWindowConfigureMode: 'Go to Capture range',
        audioWindowConfigureTarget: 'Go to Window target',
        audioWindowConfirm: 'I confirm audio from the matched Watch window’s process and its child processes can be used as game audio',
        audioWindowConsentScope: 'Confirmation and remote permission apply to the matched Watch target. Review both before switching targets.',
        audioActiveRouting: 'Active capture routing:',
        audioDesktop: 'Desktop audio',
        audioDesktopHint: 'System loopback may capture other apps and notifications. It is for diagnostics, not story material.',
        audioPlayer: 'Player microphone',
        audioPlayerHint: 'Off by default. A microphone can pick up private conversations, speakers, and the companion voice; it is not story material.',
        audioDevice: 'Device',
        audioLoopback: 'System loopback (default output)',
        audioDefaultInput: 'System default input',
        audioUnavailable: 'Saved device unavailable or needs to be selected again',
        audioEnable: 'Enable channel',
        audioConfirm: 'I confirm this device receives only audio from the target game',
        audioConsent: 'Allow this channel to send speech to remote ASR',
        audioConsentHint: 'Permission allows this channel to send speech clips to the selected remote engine (DeepSeek or your configured HTTP API, including local addresses). Nothing is sent by default. Changing the source or turning off a channel clears permission; review it before switching providers.',
        audioDisableAll: 'Turn off all audio channels',
        audioRefreshing: 'Loading audio devices…',
        audioRefresh: 'Refresh audio devices',
        audioDeviceError: 'Could not load devices. Retry before confirming an unverified audio device.',
        audioSavedRouting: 'Routing for saved settings:',
        audioLegacy: 'A legacy audio source is configured. Legacy loopback is used only for diagnostics, not story material or uploads; a legacy microphone does not start automatically. Change and save a channel to use the new settings.',
        audioNotConfigured: 'No audio channel settings have been saved. Configure and save a channel, or turn all channels off.',
        audioInvalidConfig: 'The saved channel settings could not be read. Change and save a channel to replace them.',
        audioAllDisabled: 'The saved settings turn off all audio channels.',
        audioPending: 'Audio settings have unsaved changes. Select Save to apply them.',
        audioMeterHint: 'The meters show active capture; a signal does not prove game audio is isolated or authorized for upload.',
        audioMeterOff: 'Not capturing',
        audioMeterWaiting: 'Waiting for signal…',
        cloudRecognitionCheck: 'Go to Environment Check',
        asrQwenEngine: 'Local Qwen3-ASR-0.6B',
        asrQwenEngineNote: 'Requires a local Python environment and Qwen3-ASR-0.6B weights. Defaults to CPU; CUDA is optional. Hotwords are used as context; no confidence score is available.',
        asrQwenDevice: 'Qwen device',
        asrQwenDeviceHint: 'CPU by default. CUDA requires a compatible NVIDIA GPU and a CUDA build of PyTorch.',
        asrQwenModelPath: 'Qwen model path',
        asrQwenModelPathHint: 'Specify a local model directory; an absolute path on another drive works too. The default is asr/models/Qwen3-ASR-0.6B under the plugin directory.',
        asrQwenPython: 'Qwen Python path',
        asrQwenPythonHint: 'Specify a Python executable; an absolute path on another drive works too. The default is asr/qwen-venv/Scripts/python.exe under the plugin directory.',
        asrQwenLanguageHint: 'Choose a language for Qwen to recognize or select auto-detect. This does not translate dialogue.',
        asrQwenLanguageCustom: 'Custom (current setting)',
        asrQwenSetup: 'Qwen setup and checks',
        asrQwenSetupHint: 'Before first use, install the Qwen Python dependencies and download the Qwen3-ASR-0.6B model weights. Save, restart Watch, then run Environment Check to verify transcription.',
        asrQwenCheck: 'Go to Environment Check',
        asrQwenRequires: 'Select the local Qwen3-ASR-0.6B engine.',
        asrQwenHotwordsHint: 'Comma-separated character names and other proper nouns. Qwen uses these as transcription context; automatic character memory also uses them. Up to 20, at least 2 characters each.',
        asrQwenRestart: 'Qwen runtime settings',
        ocrQuality: 'OCR quality',
        ocrQualityStandard: 'Standard OCR (default)',
        ocrQualityHigh: 'High-accuracy OCR',
        ocrQualityHint: 'High-accuracy OCR uses Small detection and Medium recognition models on CPU and is slower than Standard. Save and restart Watch to apply.',
        ocrQualityRequires: 'Enable OCR and select the RapidOCR engine.',
        ocrFlashEngine: 'DeepSeek Flash (cloud subtitle OCR)',
        ocrFlashHint: 'Sends cropped subtitles from the current Watch target to the official DeepSeek API using the Key in DSH Models settings. Model usage is billed. Never sends whole frames or changes local puzzle and HUD recognition. Save and restart Watch to start sending; switching away stops new uploads.',
        ocrXiaomiEngine: 'Xiaomi OCR (local Ollama)',
        ocrXiaomiPort: 'Xiaomi OCR Ollama port',
        ocrXiaomiHint: 'Connects only to local Ollama. Keep the default port (11434) unless you changed Ollama’s port. Before first use, install and start Ollama, then manually run this command in a terminal:',
        ocrXiaomiRestart: 'Save and restart Watch after switching to or from Xiaomi OCR or changing the port.',
        ocrXiaomiPerformance: 'For Watch subtitles and one-shot screen checks. Watch recognizes sampled subtitle regions in real time, one crop at a time, rather than every frame. The model runs on CPU or GPU and is usually slower than RapidOCR, so subtitles can arrive late or brief text may be missed. Puzzle clues and HUD still use RapidOCR.',
        ocrXiaomiBatchRequires: 'Enable OCR and select RapidOCR or Windows OCR. Xiaomi OCR and DeepSeek Flash only process one crop at a time.',
        ocrXiaomiRequires: 'Enable OCR and select Xiaomi OCR (local Ollama).',
        ocrXiaomiInvalidPort: 'The Ollama port must be a whole number from 1024 to 65535.',
        ocrEngine: 'OCR engine',
      },
    }
    const fallbackTranslate = key => localeCopy.zh[key]
    const FIELDS = ['captureMode', 'windowCaptureBackend', 'windowTitle', 'processName', 'intervalMs', 'changeThreshold', 'minGapMs', 'autoCrop', 'captureRect', 'autoVideoBox', 'videoBoxIntervalSec', 'keepFrames', 'frameHistory', 'eventCapacity', 'keepTextEvents', 'retentionPreset', 'keepOcrBands', 'ocrBatchSize', 'ocrFrameMode', 'ocrFrameSweepSec', 'ocrFrameDedupe', 'ocrFrameCloudConsent', 'ocrFrameCloudMaxPer10Min', 'muteAfter', 'showMemorySettings', 'ocrEngine', 'ocrLanguage', 'audioSource', 'asrEngine', 'asrModel', 'asrDevice', 'asrComputeType', 'asrLanguage', 'asrApiUrl', 'asrApiKeyEnv', 'asrQwenCloudBaseUrl', 'asrQwenCloudModel', 'asrHotwords', 'asrHotwordsByVideo', 'dynamicHotwords', 'asrMinConfidence', 'asrVad', 'asrVadThreshold', 'asrTags', 'asrSounds', 'asrArtifactFilter', 'autoNotify', 'textWakeEnabled', 'textWakeMinScore', 'textWakeGapSec', 'textWakeMaxPer10Min', 'textWakeStaticSec', 'textWakeQuestionScore', 'textWakeSurpriseScore', 'textWakeSelfAskScore', 'textWakeUrgentBypass', 'textWakeUrgentMinGapSec', 'textWakeUrgentMinScore', 'echoSplitSentences', 'echoMinClauseLength', 'echoMinClauseSimilarity', 'flashWakeEnabled', 'flashWakeGapSec', 'flashWakeMaxPer10Min', 'scareWakeEnabled', 'scareWakeFallbackSec', 'changeDrift', 'changeDriftSec', 'wakeMergeWhileBusy', 'wakeWithImage', 'wakePromptPreset', 'useCustomWakePrompt', 'wakePrompt', 'wakeSpeechSec', 'wakeSpeechLines', 'petBackend', 'petName', 'standalonePort', 'standaloneToken', 'petDurationMs', 'petMaxChars', 'petOnlyMarked', 'petSpeak', 'petChatReplyEnabled', 'petAnimations', 'decisionLog', 'petWithFrame', 'petEndpoint', 'banterMode', 'hudRect', 'banterShadow', 'shadowMode', 'dedicatedWatchDialogue', 'trustAudioSource', 'banterEverySec', 'banterWindowSec', 'banterTrigger', 'banterMinScore', 'useCustomBanterPrompt', 'banterPrompt', 'memoryEnabled', 'memoryAutoCharacter', 'memorySpace', 'memoryByVideoTitle', 'memoryWritesPer10Min', 'notifyMinGapMs', 'notifyUnlimited', 'notifyMaxPer10Min', 'gameMode', 'puzzleGameId', 'puzzlePlaythrough', 'puzzleScanSec', 'puzzleClueRegion', 'puzzleOcrEnhance', 'puzzleMaxChars', 'puzzleWritesPer10Min', 'puzzleSolverPort', 'puzzleEvidenceKeep', 'puzzleScareMuteSec', 'puzzleScareReaction', 'puzzleTensionQuiet', 'puzzleSpoilerLog', 'puzzleNoticeGapSec', 'puzzleHintDefault', 'puzzleWakePolicy', 'puzzleBanterPolicy', 'puzzlePromptBudget', 'puzzleOcrPriority', 'puzzleSpoilerGuard', 'puzzleShareQuota', 'puzzleTotalWritesPer10Min', 'petSplitSegments', 'banterPace', 'memoryFactsPerCharacter', 'globalMemoryEnabled', 'globalMemoryAutoWrite', 'globalMemoryInject', 'globalMemoryMaxChars', 'globalMemoryMaxFacts', 'globalMemoryRecallLimit', 'globalMemoryRetentionDays', 'globalMemoryCompactEnabled', 'globalMemoryMaxFactsPerScope', 'globalMemoryArchive', 'globalMemoryArchiveKeepDays', 'audioChannels', 'changeLocalCut', 'changeAreaCut', 'visionVlm', 'visionVlmModel', 'visionVlmMaxPer10Min', 'visionVlmPort']

    FIELDS.push('ocrQuality', 'ocrXiaomiPort')
    const OCR_XIAOMI_PORT = 11434
    const OCR_XIAOMI_MIN_PORT = 1024
    const OCR_XIAOMI_MAX_PORT = 65535
    const ocrEngineValue = value => ['windows', 'xiaomi-ocr', 'deepseek-flash', 'off'].includes(value) ? value : 'rapidocr'
    const ocrQualityValue = value => value === 'high' ? 'high' : 'standard'
    // 读取范围：band 是历史默认；未知值（含旧配置）一律按字幕条带处理。
    const ocrFrameModeValue = value => ['full', 'change'].includes(value) ? value : 'band'
    const ocrXiaomiPortValue = value => value == null || value === '' ? OCR_XIAOMI_PORT : Number(value)
    const validOcrXiaomiPort = value => Number.isInteger(value) && value >= OCR_XIAOMI_MIN_PORT && value <= OCR_XIAOMI_MAX_PORT

    /**
     * Only the preset labels live here. The preview text is whatever the Host
     * reports as `wakePromptEffective`, so the page cannot drift from the prompt
     * the next wake actually sends (the old local copy did drift: it still capped
     * replies at a much longer length than the Host allowed).
     */
    FIELDS.push('silentReviewEnabled')
    FIELDS.push('memoryConsolidate')
    FIELDS.push('toneEnabled', 'toneStrength', 'toneGuardSpans', 'toneGuardSerious')
    // The semantic group writes through the same save path as every other row.
    FIELDS.push('semanticEnabled', 'semanticShadow', 'semanticDedup', 'semanticDedupThreshold', 'semanticDedupWindowSec', 'semanticRecall', 'semanticRecallThreshold', 'semanticRecallTopN', 'semanticRecallBudget', 'semanticModelPath', 'semanticTimeoutMs', 'semanticServicePort')
    // 主体被破坏的主动唤醒、定时巡场、血腥快通道
    FIELDS.push('visionSalient', 'visionSalientMaxPer10Min', 'visionSalientGapSec', 'visionSalientHoldSec')
    FIELDS.push('visionAmbient', 'visionAmbientSec', 'visionAmbientAfterWakeSec', 'visionAmbientMaxPer10Min', 'goreFastChannel')
    // 两条影子支路（2026-12-11）：默认 off，开关与数值都走同一保存路径。
    FIELDS.push('actionMode', 'actionModel', 'actionFps', 'actionWindowMs', 'actionStrideMs', 'actionRetainDebugFrames')
    FIELDS.push('musicMode', 'musicModel', 'musicWindowMs', 'musicStrideMs', 'musicMinScore')
    // 动作描述支路（2026-12-11 计划）：默认全关，云端 key 只填环境变量名。
    FIELDS.push('actionCaption', 'actionCaptionModel', 'actionCaptionMaxPer10Min', 'actionCaptionTimeoutMs', 'actionCaptionStripFrames', 'actionCaptionBackend', 'actionCaptionCloudUrl', 'actionCaptionCloudModel', 'actionCaptionCloudKeyEnv', 'actionCaptionCloudTimeoutMs', 'actionCaptionCloudMaxPer10Min', 'actionCaptionCloudConsent', 'actionCaptionCloudAllowUncropped', 'actionCaptionLogText')
    // 裁剪框来源与模型写入的约束
    FIELDS.push('videoBoxSource', 'captureRectModelMaxPer10Min', 'captureRectModelMinIoU', 'captureRectModelMinArea', 'captureRectModelMaxArea')
    FIELDS.push('captureRectModelAspectMin', 'captureRectModelAspectMax', 'captureRectModelHoldSec', 'captureRectModelAllowClear')
    // 鱼你一起：脚本（默认开）、语气词和严格标签（默认关）。
    FIELDS.push('fishWithUScript', 'fishWithUTone')
    FIELDS.push('fishWithURequireTag')
    // 裁切/排队交给桌宠自己做（鱼你一起）。
    FIELDS.push('petDelegateToPet')
    FIELDS.push('captureRectModelHistory', 'captureRectModelVerifySec')
    FIELDS.push('asrQwenDevice', 'asrQwenModelPath', 'asrQwenPython')

    const WAKE_PROMPT_PRESETS = {
      buddy: { label: '搭子' },
      narrator: { label: '解说员' },
    }

    /**
     * ASR 引擎选项与逐档说明。
     *
     * 各档依赖不同（本地 Python、模型权重、远端服务或官方 bundle），
     * 说明集中放在「转写引擎」行，不占版面。
     */
    const ASR_ENGINE_OPTIONS = [
      { value: 'faster-whisper', label: '本地 faster-whisper（有 GPU 时最准）' },
      { value: 'qwen3-asr', labelKey: 'asrQwenEngine', noteKey: 'asrQwenEngineNote' },
      { value: 'http-api', label: '远端 HTTP API（OpenAI 兼容）' },
      { value: 'qwen-cloud', label: '千问云 ASR（千问AI平台，支持热词）' },
      { value: 'deepseek-asr', labelKey: 'asrDeepSeekEngine', noteKey: 'asrDeepSeekNote' },
      { value: 'dsh-speech', label: 'DSH 内置 SenseVoice（本机 CPU，零 Python）' },
    ]
    const isAsrEngine = value => ASR_ENGINE_OPTIONS.some(option => option.value === value)
    const AUDIO_ROUTE_ROWS = [
      { channel: 'game', label: 'audioGame', source: '' },
      { channel: 'desktop', label: 'audioDesktop', source: 'loopback' },
      { channel: 'player', label: 'audioPlayer', source: 'default' },
    ]
    const isAudioDeviceIndex = value => /^\d+$/.test(value)
    const isWindowAudioRoute = (channel, source) => channel === 'game' && source === 'window'
    const audioDeviceNameKey = value => String(value ?? '').trim()

    // Keep the stored text as-is until an audio control is changed. In particular,
    // merely displaying the suggested routes must not migrate a legacy profile.
    function audioRouteDraft(raw) {
      const text = String(raw ?? '').trim()
      let saved = null
      if (text) {
        try {
          const decoded = JSON.parse(text)
          if (Array.isArray(decoded)) saved = decoded
        } catch { /* invalid config; display a warning without editing it */ }
      }
      const rows = AUDIO_ROUTE_ROWS.map(({ channel, source: fallbackSource }) => {
        const row = saved?.findLast(entry => String(entry?.channel ?? '').trim().toLowerCase() === channel)
        const source = typeof row?.source === 'string' && row.source.trim() ? row.source.trim() : fallbackSource
        const deviceName = isAudioDeviceIndex(source) && typeof row?.deviceName === 'string' ? row.deviceName.trim() : ''
        const enabled = row == null ? !text && channel === 'desktop' : row.enabled === true
        return {
          channel, source, enabled,
          ...(deviceName ? { deviceName } : {}),
          ...(channel === 'game' ? { confirmed: enabled && (!!deviceName || isWindowAudioRoute(channel, source)) && row?.confirmed === true } : {}),
          allowCloud: enabled && row?.allowCloud === true,
          // 剧情依据：默认只有游戏通道开；旧配置没有这个键，按通道默认值补。
          story: typeof row?.story === 'boolean' ? row.story : channel === 'game',
          ...(typeof row?.weight === 'number' && Number.isFinite(row.weight) ? { weight: row.weight } : {}),
        }
      })
      return { rows, status: !text ? 'empty' : saved === null ? 'invalid' : 'saved' }
    }

    // Device index alone can be reused after a device disappears. Require a
    // unique current device name for a new selection and for game provenance.
    function audioDeviceOptions(devices) {
      const valid = devices.flatMap(device => {
        const index = String(device?.index ?? '')
        const name = typeof device?.name === 'string' ? device.name.trim() : ''
        return isAudioDeviceIndex(index) && name ? [{ value: index, name }] : []
      })
      return valid.filter(device => valid.filter(other => other.value === device.value).length === 1
        && valid.filter(other => audioDeviceNameKey(other.name) === audioDeviceNameKey(device.name)).length === 1)
    }
    const ASR_QWEN_LANGUAGES = ['auto', 'zh', 'en', 'yue', 'ja', 'ko']
    const ASR_QWEN_MODEL_DIR = 'asr/models/Qwen3-ASR-0.6B'
    const ASR_QWEN_PYTHON_PATH = 'asr/qwen-venv/Scripts/python.exe'
    const asrQwenDevice = value => value === 'cuda' ? 'cuda' : 'cpu'
    const asrQwenPath = value => String(value ?? '').trim()
    const ASR_ENGINE_NOTES = {
      'faster-whisper': {
        need: '要插件自带的 asr/venv 与 large-v3-turbo 权重，GPU 档另需 NVIDIA 驱动/cuDNN。',
        advice: '有 N 卡首选：最准、支持热词；显存紧用 int8_float16。',
      },
      'http-api': {
        need: '要一台 OpenAI 兼容 /v1/audio/transcriptions 服务，Key 只放环境变量。',
        advice: '没 GPU、不想装 Python 时用；走网络，延迟与隐私看服务方。',
      },
      'dsh-speech': {
        need: '要启用 DSH 官方「语音输入」bundle 并下完约 239 MB SenseVoice 模型；零 Python、零 GPU。',
        advice: '零依赖备用：纯 CPU、不翻译（日语填 ja，拿不准 auto）、无热词/无置信度，与语音输入共用串行 worker。',
      },
    }

    const text = {
      primary: 'var(--dsw-alias-label-primary, #1f2328)',
      secondary: 'var(--dsw-alias-label-secondary, #6b7280)',
      danger: 'var(--dsw-alias-state-error-primary, #d92d20)',
      success: 'var(--dsw-alias-state-success-primary, #067647)',
    }
    const surface = {
      border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.12))',
      inputBg: 'var(--dsw-alias-bg-base, #ffffff)',
      buttonBg: 'var(--dsw-alias-card-fill)',
      radius: '8px',
    }

    /** Escape a literal window title so it can be stored as an exact-match regex. */
    function escapeRegExp(value) {
      return String(value).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    }

    /**
     * One option per title / process, preferring the visible window when the same
     * name appears more than once: a hidden helper window must not shadow the
     * real one, otherwise the dropdown would claim the game is in the background.
     */
    function targetOptions(windows, key, mapValue) {
      const best = new Map()
      for (const window of windows) {
        const raw = String(window && window[key] ? window[key] : '')
        if (raw === '') continue
        const visible = !(window && window.visible === false)
        const existing = best.get(raw)
        if (existing === undefined || (!existing.visible && visible)) {
          best.set(raw, { raw, visible, title: String((window && window.title) || '') })
        }
      }
      return [...best.values()].map(entry => ({
        value: mapValue(entry.raw),
        label: (entry.visible ? '' : '（后台）') + entry.raw,
        title: entry.title,
      }))
    }

    /** Dropdown options for the open windows' titles, as exact-match regexes. */
    function titleOptions(windows) {
      return targetOptions(windows, 'title', escapeRegExp)
    }

    /**
     * Dropdown options for process names. A process name is an exe name, not a
     * product name — Edge is `msedge`, not "Microsoft Edge" — so the label also
     * carries a window-title fragment to make the entry recognizable.
     */
    function processOptions(windows) {
      return targetOptions(windows, 'process', (value) => value).map((option) => {
        const title = String(option.title || '').trim()
        if (title === '') return option
        const short = title.length > 24 ? title.slice(0, 24) + '…' : title
        return { ...option, label: option.label + '（' + short + '）' }
      })
    }

    /** A dropdown of live targets plus a free-text override for regex/patterns. */
    function TargetPicker(props) {
      const options = props.options.length === 0
        ? [{ value: '', label: props.emptyLabel || '（没有检测到窗口）' }]
        : [{ value: '', label: '（不限制）' }, ...props.options]
      const known = props.value === '' || props.options.some(option => option.value === props.value)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px', maxWidth: '460px' } },
        h('select', {
          'aria-label': props.label,
          value: known ? props.value : '',
          disabled: props.disabled,
          onChange: (event) => props.onChange(event.target.value),
          style: inputStyle(props.disabled),
        }, options.map(option => h('option', { key: option.value === '' ? '__none' : option.value, value: option.value }, option.label))),
        h('input', {
          type: 'text',
          'aria-label': '手动填写' + props.label,
          value: props.value,
          placeholder: props.placeholder,
          disabled: props.disabled,
          onChange: (event) => props.onChange(event.target.value),
          style: inputStyle(props.disabled),
        }),
      )
    }

    /**
     * A small circled 「?」 that reveals a tooltip on hover or keyboard focus.
     * Kept dependency-free so the row labels stay terse and the explanation
     * lives one hover away instead of taking a line of its own.
     */
    function HintBadge(props) {
      const [open, setOpen] = React.useState(false)
      const hint = props.hint
      if (!hint) return null
      return h('span', {
        style: { position: 'relative', display: 'inline-flex', alignItems: 'center' },
        onMouseEnter: () => setOpen(true),
        onMouseLeave: () => setOpen(false),
      },
        h('span', {
          role: 'img',
          'aria-label': '说明',
          tabIndex: 0,
          onFocus: () => setOpen(true),
          onBlur: () => setOpen(false),
          style: {
            display: 'inline-flex',
            alignItems: 'center',
            justifyContent: 'center',
            width: '15px',
            height: '15px',
            marginLeft: '5px',
            borderRadius: '50%',
            border: '1px solid var(--dsw-alias-border-l3, rgba(0,0,0,0.25))',
            color: text.secondary,
            fontSize: '10px',
            lineHeight: 1,
            fontWeight: 700,
            cursor: 'help',
            userSelect: 'none',
          },
        }, '?'),
        open
          ? h('span', {
            role: 'tooltip',
            style: {
              position: 'absolute',
              top: '20px',
              left: '50%',
              transform: 'translateX(-50%)',
              zIndex: 40,
              width: '260px',
              padding: '7px 9px',
              borderRadius: '6px',
              background: 'var(--dsw-alias-bg-layer-3, #ffffff)',
              border: '1px solid var(--dsw-alias-border-l2, rgba(0,0,0,0.18))',
              color: 'var(--dsw-alias-label-primary, #1f2328)',
              fontSize: '12px',
              lineHeight: '1.6',
              fontWeight: 400,
              textAlign: 'left',
              whiteSpace: 'normal',
              boxShadow: '0 4px 14px rgba(0,0,0,0.22)',
              pointerEvents: 'none',
            },
          }, hint)
          : null,
      )
    }

    /**
     * Poll the Host's loopback-only live routing and sidecar level snapshot.
     * Saved settings and active capture can differ, e.g. before Watch matches
     * a window or if the audio helper fails to start.
     */
    function AudioMeter({ t }) {
      const [state, setState] = React.useState({ status: 'loading', data: null, error: '' })
      React.useEffect(() => {
        let live = true
        const poll = () => {
          fetch('/dsh-game-companion/audio-level', { credentials: 'same-origin' })
            .then((response) => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
            .then((data) => { if (live) setState({ status: 'ready', data, error: '' }) })
            .catch((error) => {
              if (live) setState({ status: 'error', data: null, error: error && error.message ? error.message : String(error) })
            })
        }
        poll()
        const timer = setInterval(poll, 500)
        return () => { live = false; clearInterval(timer) }
      }, [])

      if (state.status === 'error') {
        return h('span', { style: { fontSize: '12px', color: text.danger } }, '电平读取失败：' + state.error)
      }
      if (state.status === 'loading' || !state.data) {
        return h('span', { style: { fontSize: '12px', color: text.secondary } }, '电平读取中…')
      }
      const data = state.data
      const live = new Map((data.channels || []).map((route) => [route.channel, route]))
      const active = new Map((data.routing?.routes || []).map((route) => [route.channel, route]))
      const meters = AUDIO_ROUTE_ROWS.map(({ channel, label }) => {
        const binding = active.get(channel)
        let route = live.get(channel)
        // Desktop may keep polling while the Host is retiring the old window
        // stream. Only show a native sample for the active, verified binding.
        if (isWindowAudioRoute(channel, binding?.source) || isWindowAudioRoute(channel, route?.source)) {
          if (binding?.ready !== true || !binding.bindingId || route?.bindingId !== binding.bindingId) route = undefined
        }
        const level = route?.level
        const status = route?.running ? t('audioMeterWaiting') : (route?.lastError || binding?.error || t('audioMeterOff'))
        if (!route?.running || !level || Date.now() - level.t > 2000) {
          return h('div', { key: channel, className: 'fgc-note' }, `${t(label)}：${status}`)
        }
        const db = typeof level.db === 'number' ? level.db : -99
        const pct = Math.max(0, Math.min(100, ((db + 60) / 60) * 100))
        const color = db > -15 ? '#e5484d' : db > -30 ? '#f5a623' : '#30a46c'
        const tags = Array.isArray(level.tags) ? level.tags.join('/') : ''
        return h('div', { key: channel, style: { display: 'flex', alignItems: 'center', gap: '8px', maxWidth: '460px' } },
         h('span', { title: route.device?.name || '' }, t(label)),
        h('div', {
          style: {
            position: 'relative',
            flex: 1,
            height: '8px',
            borderRadius: '4px',
            background: 'var(--dsw-alias-bg-layer-2, rgba(0,0,0,0.08))',
            overflow: 'hidden',
          },
        }, h('div', {
          style: {
            position: 'absolute',
            left: 0,
            top: 0,
            bottom: 0,
            width: pct + '%',
            background: color,
            transition: 'width 120ms linear',
          },
        })),
        h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap', minWidth: '132px' } },
          db.toFixed(1) + ' dB' + (tags ? ' · ' + tags : '')),
        )
      })
      return h('div', null,
        h('div', { role: 'status', className: 'fgc-note', style: { margin: 0 } },
          data.routing?.line ? `${t('audioActiveRouting')} ${data.routing.line}` : null),
        meters)
    }

    /**
     * The 陪玩 master switch in the left sidebar. It reads and flips the watch
     * state over loopback-only Host routes; while it is off the Host refuses
     * capture, OCR, audio and speech, so nothing runs behind the user's back.
     */
    function WatchSwitch(props) {
      const [state, setState] = React.useState({ running: false, status: 'loading', error: '' })
      const [busy, setBusy] = React.useState(false)
      const wide = props && props.wide !== undefined ? Boolean(props.wide) : true

      React.useEffect(() => {
        let live = true
        const poll = () => {
          fetch('/dsh-game-companion/watch-state', { credentials: 'same-origin' })
            .then((response) => (response.ok ? response.json() : Promise.reject(new Error('HTTP ' + response.status))))
            .then((data) => { if (live) setState({ ...data, status: 'ready', error: '' }) })
            .catch((error) => {
              if (live) setState((prev) => ({ ...prev, status: 'error', error: error && error.message ? error.message : String(error) }))
            })
        }
        poll()
        const timer = setInterval(poll, 2000)
        return () => { live = false; clearInterval(timer) }
      }, [])

      const toggle = () => {
        if (busy) return
        setBusy(true)
        fetch('/dsh-game-companion/watch-toggle', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ enabled: !state.running }),
        })
          .then((response) => response.json())
          .then((data) => setState((prev) => ({ ...prev, ...data, status: 'ready' })))
          .catch((error) => setState((prev) => ({ ...prev, error: error && error.message ? error.message : String(error) })))
          .finally(() => setBusy(false))
      }

      const on = state.running === true
      // The watch has two states only. A target that cannot be read is a retry,
      // not a pause: nothing here waits for the player to resume it.
      const captureFailed = on && state.capture?.status === 'error'
      const targetLabel = state.capture?.title || state.capture?.proc || ''
      const statusNote = state.error
        ? '盯屏状态读取失败：' + state.error
        : on
          ? '盯屏已开启' + (targetLabel ? ' · ' + targetLabel : '') + (captureFailed ? ' · 采集失败，正在重试' : '') + ' · 点击关闭'
          : '盯屏已关闭 · 点击开启陪玩'
      return h('button', {
        type: 'button',
        role: 'switch',
        'aria-checked': on,
        'aria-label': on ? '关闭盯屏' : '开启盯屏',
        disabled: busy,
        title: statusNote,
        onClick: toggle,
        style: {
          width: '100%',
          display: 'flex',
          alignItems: 'center',
          gap: '8px',
          height: '30px',
          padding: '0 10px',
          boxSizing: 'border-box',
          borderRadius: '6px',
          border: 'none',
          background: 'transparent',
          color: text.primary,
          fontSize: '13px',
          cursor: busy ? 'wait' : 'pointer',
          textAlign: 'left',
        },
      },
        h('span', {
          style: { width: '8px', height: '8px', borderRadius: '50%', flex: 'none', background: on ? '#30a46c' : 'var(--dsw-alias-text-3, #9aa0a6)' },
        }),
        h('span', { style: { flex: 1 } }, '盯屏'),
        h('span', {
          style: {
            fontSize: '11px',
            fontWeight: 600,
            color: on ? '#2f9e68' : text.secondary,
            padding: '1px 6px',
            borderRadius: '999px',
            background: on ? 'rgba(48,164,108,0.12)' : 'transparent',
          },
        }, on ? '开' : '关'),
      )
    }

    /** One labelled row of the form; `hint` shows in the circled tooltip. */
    function Row(props) {
      const singleControl = ['input', 'select', 'textarea'].includes(vnodeTag(props.children))
      return h(singleControl ? 'label' : 'div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
        h('span', { style: { display: 'inline-flex', alignItems: 'center', fontSize: '13px', fontWeight: 600, color: text.primary } },
          props.label, !props.inlineHint && h(HintBadge, { hint: props.hint })),
        props.children,
        props.inlineHint ? h('p', { id: props.inlineHint, style: { margin: 0, fontSize: '12px', lineHeight: 1.6, color: 'var(--dsw-alias-label-secondary)' } }, props.hintContent ?? props.hint) : null,
      )
    }

    // React elements and the bundled headless test renderer use different element shapes.
    function vnodeTag(node) {
      if (node === null || typeof node !== 'object') return null
      if (node.type !== undefined) return node.type
      return Array.isArray(node.args) ? node.args[0] : null
    }

    function vnodeProps(node) {
      if (node.type !== undefined) return node.props || {}
      return (Array.isArray(node.args) && node.args[1]) || {}
    }

    function vnodeChildren(node) {
      if (node.type !== undefined) {
        const children = node.props === null || node.props === undefined ? undefined : node.props.children
        return children === undefined ? [] : children
      }
      return Array.isArray(node.args) ? node.args.slice(2) : []
    }

    const fieldList = (...items) => items

    // Layout and search share this directory. A row absent from the live form is
    // still discoverable, with its prerequisite shown when the user searches.
    function group(title, labels, options = {}) {
      const { advanced = '', ...rest } = options
      return { title, labels: labels.split('|'), advanced: advanced ? advanced.split('|') : [], ...rest }
    }

    const pages = {
      '常用设置': [
        group('画面来源', '当前采集来源|文字识别（OCR）'),
        group('提醒频率', '变化时主动提醒|最短提醒间隔（秒）', { more: '提醒' }),
      ],
      '画面与字幕': [
        group('采集与裁剪', '采集范围|窗口目标|自动裁黑边|播放器裁剪', {
          advanced: '采样间隔（毫秒）|存帧最小间隔（毫秒）|变化阈值（%）|局部突变也唤醒|面积变化也唤醒', detail: '采样与变化检测',
        }),
        group('字幕识别', '文字识别（OCR）|识别引擎|读取范围|补扫间隔（秒）|文字去重|允许整帧上云|每 10 分钟整帧上云次数|ocrQuality|OCR 语言|ocrXiaomiPort', {
          advanced: '一次读几帧|对话带缓冲|重复静音阈值', detail: '字幕精度与缓冲', requires: '开启文字识别（OCR）。',
        }),
        group('非文字画面', '小 VLM 描述|小 VLM 主动唤醒|小 VLM 巡场|血腥/闪光快通道'),
      ],
      '动作描述（实验）': [
        group('动作描述开关组', '动作描述总开关|动作候选支路（实验）|动作调试帧|动作描述支路（实验）'),
      ],
      '声音与转写': [
        group('声音来源', 'audioRouting|audioGame|audioDesktop|audioPlayer'),
        group('语音转写', '语音转写（ASR）|转写引擎|asrQwenSetup|API 地址|密钥环境变量|API 地址（千问云）|API Key（千问云）|模型（千问云）|语言', {
          advanced: '运行设备|模型路径|asrQwenDevice|asrQwenModelPath|asrQwenPython|转写置信度|静音判定|响度阈值（dB）|情绪打标|声音事件|编造过滤', detail: '模型与转写精度', requires: '开启语音转写（ASR）。',
        }),
        group('转写热词', '热词|动态热词|按视频保存热词'),
        group('回声过滤', '回声过滤（自己的声音）'),
        group('音乐描述（实验）', '音乐描述支路（实验）'),
      ],
      '提醒': [
        group('提醒频率', '变化时主动提醒|最短提醒间隔（秒）|不限提醒条数（实时模式）|每 10 分钟提醒上限（条）'),
        group('台词与线索', '台词/线索也提醒|文本唤醒的节奏|疑问 / 惊讶 / 自问自答的权重|这类事件可插队'),
        group('回复风格', '唤醒提示词|自定义唤醒指令', {
          advanced: '实际发送的提示词', detail: '提示词预览', requires: '开启「变化时主动提醒」。',
        }),
        group('提醒内容与发送', '唤醒时附带画面|带上多少语音|复用专用盯屏对话|全局影子运行', { requires: '开启「变化时主动提醒」。' }),
      ],
      '桌宠': [
        group('桌宠连接', '显示在哪|宠物名称|后端地址|独立桌宠端口|配对令牌|连接与测试', { requires: '选择一个桌宠后端。' }),
        group('播报内容', 'petDeliveryMode|petActionTags|聊天回复也上桌宠|附带画面', { requires: 'petRequiresBackend' }),
        group('气泡显示', '显示时长（毫秒）|气泡字数上限|长回复拆条|裁切与排队交给桌宠（鱼你一起）', { requires: '选择一个桌宠后端。' }),
        group('朗读与动作', '念出来|脚本|语气词', { requires: '选择一个桌宠后端。' }),
        group('气泡语气', '人味（实验）|掰多少|语气词禁区', { requires: '选择一个桌宠后端。' }),
        group('吐槽', '吐槽模式|HUD 区域|吐槽间隔（秒）|事实吐槽间隔（秒）|节奏|什么时候开口', {
          advanced: '影子验证|开腔门槛|取词窗口（秒）|自定义吐槽指令|吐槽指令', detail: '吐槽触发与指令', requires: '选择一个桌宠后端。',
        }),
      ],
      '记忆与回看': [
        group('剧情记忆', '记住剧情|记忆空间|按视频标题分区|自动记人物|记忆文件夹', {
          advanced: '人物事实条数|写入上限', detail: '剧情记忆写入', requires: '开启「记住剧情」。',
        }),
        group('后台整理', 'silentReviewEnabled|memoryConsolidate'),
        group('全局记忆', '启用全局记忆|自动写入全局记忆|唤醒时注入全局摘要|跨游戏召回条数', {
          advanced: '全局摘要字数上限|全局记忆保留条数|全局记忆清理天数|自动压缩全局记忆|单个游戏保留条数|压缩时保留归档|归档保留天数', detail: '容量与归档', requires: '开启「启用全局记忆」。',
        }),
        group('语义记忆（实验）', '总开关|影子模式|语义去重|语义召回|侧车', { requires: '启用语义去重与召回。' }),
        group('回看记录', '保留时长（往回查多久）|本档保留|预估磁盘占用', {
          advanced: '磁盘保留帧数|拼图取帧上限|事件队列容量|文字事件条数', detail: '自定义回看容量', requires: '将保留时长切换为「自定义」。',
        }),
      ],
      '恐怖解谜': [
        group('解谜陪看', '恐怖解谜扩展|游戏 ID|周目 / 存档', { requires: '开启恐怖解谜扩展。' }),
        group('提示与防剧透', '默认提示等级|新线索提醒间隔（秒）|回复字数上限|剧透过滤|剧透拦截日志', { requires: '开启恐怖解谜扩展。' }),
        group('惊吓反应', '惊吓静音（秒）|惊吓反应|未确认闪屏唤醒|惊吓反应改由模型说|紧张时降频', { requires: '开启恐怖解谜扩展。' }),
        group('线索扫描', '静态巡检间隔（秒）|线索识别区域|暗图增强|OCR 优先级', { requires: '开启恐怖解谜扩展。' }),
        group('陪看与解谜联动', '陪看唤醒|吐槽|两路共用配额', {
          advanced: '提示词附录上限（字）|解谜写入总上限（条/10 分钟）', detail: '提示词与写入限制', requires: '开启恐怖解谜扩展。',
        }),
      ],
      '环境自检': [group('采集链路', '检查当前环境'), group('日志', '决策日志')],
    }

    // Keep the Chinese directory names as stable navigation keys across locales.
    const headings = {
      '常用设置': 'Quick settings', '画面与字幕': 'Video and subtitles', '动作描述（实验）': 'Action captions (experimental)',
      '声音与转写': 'Audio and transcription', '提醒': 'Reminders', '桌宠': 'Desktop pet', '记忆与回看': 'Memory and replay',
      '恐怖解谜': 'Horror puzzles', '环境自检': 'Diagnostics', '画面来源': 'Capture source', '提醒频率': 'Reminder frequency',
      '采集与裁剪': 'Capture and cropping', '采样与变化检测': 'Sampling and change detection', '字幕识别': 'Subtitle recognition',
      '字幕精度与缓冲': 'Subtitle accuracy and buffering', '非文字画面': 'Visual events', '动作描述开关组': 'Action caption controls',
      '声音来源': 'Audio sources', '语音转写': 'Speech recognition', '模型与转写精度': 'Model and accuracy', '转写热词': 'Hotwords',
      '回声过滤': 'Echo filtering', '音乐描述（实验）': 'Music descriptions (experimental)', '台词与线索': 'Dialogue and clues',
      '回复风格': 'Reply style', '提示词预览': 'Prompt preview', '提醒内容与发送': 'Reminder content and delivery',
      '桌宠连接': 'Pet connection', '播报内容': 'Message selection', '气泡显示': 'Speech bubbles', '朗读与动作': 'Voice and gestures',
      '气泡语气': 'Bubble tone', '吐槽': 'Banter', '吐槽触发与指令': 'Banter triggers and instructions', '剧情记忆': 'Story memory',
      '剧情记忆写入': 'Story memory limits', '后台整理': 'Background review', '全局记忆': 'Global memory', '容量与归档': 'Storage and archiving',
      '语义记忆（实验）': 'Semantic memory (experimental)', '回看记录': 'Replay history', '自定义回看容量': 'Custom replay limits',
      '解谜陪看': 'Puzzle companion', '提示与防剧透': 'Hints and spoilers', '惊吓反应': 'Scare reactions', '线索扫描': 'Clue scanning',
      '陪看与解谜联动': 'Watch and puzzle interaction', '提示词与写入限制': 'Prompt and write limits', '采集链路': 'Capture pipeline', '日志': 'Logs',
    }
    for (const [key, translation] of Object.entries(headings)) {
      localeCopy.zh[key] = key
      localeCopy.en[key] = translation
    }
    const searchHints = {}
    function requires(labels, message) {
      for (const label of labels.split('|')) searchHints[label] = message
    }
    requires('窗口目标|播放器裁剪', '将采集范围切换到窗口区域或指定窗口。')
    requires('识别引擎', '开启文字识别（OCR）。')
    requires('转写引擎', '开启语音转写（ASR）。')
    requires('ocrQuality', 'ocrQualityRequires')
    requires('ocrXiaomiPort', 'ocrXiaomiRequires')
    requires('一次读几帧|对话带缓冲', 'ocrXiaomiBatchRequires')
    requires('补扫间隔（秒）', '将「读取范围」切换为「变化区域」，并开启文字识别（OCR）。')
    requires('文字去重', '将「读取范围」切换为「游戏画面全域」或「变化区域」。')
    requires('允许整帧上云|每 10 分钟整帧上云次数', '将「读取范围」切到「游戏画面全域」，并选择 DeepSeek Flash 引擎。')
    requires('OCR 语言', '选择 Windows OCR 引擎。')
    requires('运行设备|模型路径', '选择本地 faster-whisper 引擎。')
    requires('asrQwenSetup|asrQwenDevice|asrQwenModelPath|asrQwenPython', 'asrQwenRequires')
    requires('热词|按视频保存热词|动态热词|编造过滤', '开启语音转写，并选择 faster-whisper、Qwen3-ASR-0.6B 或远端 HTTP API 引擎。')
    requires('转写置信度', '开启语音转写，并选择 faster-whisper 或远端 HTTP API 引擎。')
    requires('小 VLM 主动唤醒|小 VLM 巡场|血腥/闪光快通道', '开启「启用小 VLM」，并填好 Ollama 视觉模型。')
    requires('API 地址|密钥环境变量', '选择远端 HTTP API 引擎。')
    requires('响度阈值（dB）', '开启语音转写，并将静音判定设为响度阈值。')
    requires('最短提醒间隔（秒）|不限提醒条数（实时模式）|台词/线索也提醒', '开启「变化时主动提醒」。')
    requires('文本唤醒的节奏|疑问 / 惊讶 / 自问自答的权重|这类事件可插队', '开启主动提醒和「台词/线索也提醒」。')
    requires('每 10 分钟提醒上限（条）', '开启主动提醒，并关闭「不限提醒条数」。')
    requires('自定义唤醒指令', '开启主动提醒并选择「自定义」唤醒提示词。')
    requires('吐槽间隔（秒）|节奏|什么时候开口|取词窗口（秒）|自定义吐槽指令', '选择桌宠后端，并将吐槽模式设为「按台词」。')
    requires('HUD 区域|影子验证|事实吐槽间隔（秒）', '选择桌宠后端，并将吐槽模式设为「按玩法事实」。')
    requires('开腔门槛', '选择按台词吐槽，并将「什么时候开口」设为「有戏才说」。')
    requires('吐槽指令', '选择按台词吐槽，并开启「自定义吐槽指令」。')
    requires('独立桌宠端口|配对令牌', '将桌宠显示位置设为「独立桌宠」。')
    requires('连接与测试', '将桌宠显示位置设为「独立桌宠」或「鱼你一起」。')
    requires('脚本|语气词', '将桌宠显示位置设为「鱼你一起」。')
    requires('裁切与排队交给桌宠（鱼你一起）', '将桌宠显示位置设为「鱼你一起」。')
    requires('后端地址', '选择 dsh-pet 或 Webhook 桌宠后端。')
    requires('掰多少', '先打开「人味（实验）」。')
    requires('本档保留', '选择 15、30 或 60 分钟的保留档位。')
    requires('预估磁盘占用', '将保留时长切换为「自定义」。')

    const directory = Object.entries(pages).filter(([page]) => page !== '常用设置')
      .flatMap(([page, groups]) => groups.flatMap(section => [
        ...section.labels.map(label => ({ page, section, label })),
        ...section.advanced.map(label => ({ page, section, label, detail: section.detail })),
      ]))

    // Collect the constructed rows without mounting controls or running effects from other categories.
    function collectRows(node, rows) {
      if (Array.isArray(node)) {
        node.forEach(child => collectRows(child, rows))
      } else if (vnodeTag(node) === Row) {
        const props = vnodeProps(node)
        rows.set(props.fieldId ?? props.label, node)
      } else if (vnodeTag(node)) {
        collectRows(vnodeChildren(node), rows)
      }
    }

    const settingsCss = `
      .fgc-settings { container-type: inline-size; width: 100%; max-width: 1080px; min-width: 0; color: var(--dsw-alias-label-primary); }
      .fgc-settings * { box-sizing: border-box; }
      .fgc-window-preview,.fgc-preview-figure { display: grid; gap: 8px; min-width: 0; }
      .fgc-preview-figure { margin: 0; max-width: 640px; }
      .fgc-preview-picture { position: relative; max-width: 100%; line-height: 0; }
      .fgc-preview-picture img { position: absolute; inset: 0; display: block; width: 100%; height: 100%; }
      .fgc-preview-crop { position: absolute; pointer-events: none; border: 2px solid var(--dsw-alias-link); box-shadow: inset 0 0 0 1px var(--dsw-alias-bg-base); }
      .fgc-preview-figure figcaption { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; font-size: 12px; overflow-wrap: anywhere; color: var(--dsw-alias-label-secondary); }
      .fgc-preview-figure strong { color: var(--dsw-alias-label-primary); }
      .fgc-region,.fgc-region-editor { display: grid; min-width: 0; gap: 8px; }
      .fgc-region-bar { display: flex; align-items: center; flex-wrap: wrap; gap: 6px 10px; }
      .fgc-region-summary { color: var(--dsw-alias-label-primary); font-size: 13px; overflow-wrap: anywhere; }
      dialog.fgc-region-editor { width: min(650px,calc(100vw - 24px)); min-width: 0; max-height: calc(100dvh - 32px); overflow: auto; overscroll-behavior: contain; margin: auto; padding: 16px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 10px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font-family: inherit; }
      dialog.fgc-region-editor:not([open]) { display: none; }
      dialog.fgc-region-editor::backdrop { background: var(--dsw-alias-bg-mask-1); }
      .fgc-region-title { font-size: 16px; margin: 0; padding: 0 0 4px; }
      .fgc-region-precise > summary { cursor: pointer; font-size: 13px; padding: 5px 0; }
      .fgc-region-precise > label { margin: 4px 0 8px; font-size: 12px; }
      .fgc-region-field input[type="file"]::file-selector-button { padding: 4px 8px; margin-inline-end: 8px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 5px; background: var(--dsw-alias-card-fill); color: var(--dsw-alias-label-primary); cursor: pointer; }
      .fgc-region-board { width: 100%; max-width: 640px; border-radius: 5px; background-color: var(--dsw-alias-bg-module-platform); box-shadow: 0 0 0 1px var(--dsw-alias-border-l2); }
      .fgc-region-board:not(:has(img)) { background-image: linear-gradient(to right,var(--dsw-alias-border-l2) 1px,transparent 1px),linear-gradient(to bottom,var(--dsw-alias-border-l2) 1px,transparent 1px); background-size: 25% 25%; }
      .fgc-region-label { color: var(--dsw-alias-label-primary); font-size: 13px; }
      .fgc-region-fields { display: grid; grid-template-columns: repeat(auto-fit,minmax(min(92px,100%),1fr)); gap: 8px; }
      .fgc-region-field { display: flex; flex-direction: column; gap: 3px; font-size: 12px; color: var(--dsw-alias-label-secondary); }
      .fgc-region-field input { width: 100%; padding: 5px 7px; border: 1px solid var(--dsw-alias-border-l3); border-radius: 5px; background: var(--dsw-alias-bg-base); color: var(--dsw-alias-label-primary); font: inherit; }
      .fgc-region-note,.fgc-region-error { margin: 0; font-size: 12px; line-height: 1.5; color: var(--dsw-alias-label-secondary); }
      .fgc-region-error { color: var(--dsw-alias-state-error-primary); }
      .fgc-region-button,.fgc-region-apply { justify-self: start; padding: 5px 10px; border: 1px solid var(--dsw-alias-border-l2); border-radius: 6px; background: var(--dsw-alias-card-fill); font: inherit; font-size: 12px; color: var(--dsw-alias-label-primary); cursor: pointer; }
      .fgc-region-apply,.fgc-region-button[aria-pressed="true"] { font-weight: 600; border-color: var(--dsw-alias-button-ghost-active-border); background: var(--dsw-alias-button-ghost-active-fill); }
      .fgc-region button:disabled { cursor: default; opacity: .5; }
      .fgc-layout { display: grid; grid-template-columns: 144px minmax(0,1fr); align-items: start; gap: 22px; }
      .fgc-rail { position: sticky; top: 8px; padding: 4px 10px 4px 0; border-inline-end: 1px solid var(--dsw-alias-border-l2); }
      .fgc-rail button,.fgc-link,.fgc-result { font: inherit; background: transparent; color: inherit; border: 0; cursor: pointer; text-align: start; }
      .fgc-rail button { width: 100%; padding: 9px 12px; border-radius: 7px; font-size: 13px; }
      .fgc-rail button[aria-current="page"] { color: var(--dsw-alias-label-primary); background: var(--dsw-alias-button-ghost-active-fill); font-weight: 700; }
      .fgc-rail button:not([aria-current="page"]):hover,.fgc-result:hover { background: var(--dsw-alias-interactive-bg-hover); }
      .fgc-main { min-width: 0; }
      .fgc-head { display: flex; flex-wrap: wrap; gap: 8px 14px; justify-content: space-between; align-items: center; margin: 0 0 14px; }
      .fgc-head h3 { font-size: 19px; line-height: 1.4; margin: 0; }
      .fgc-head input { width: min(100%,245px); border: 1px solid var(--dsw-alias-border-l2); border-radius: 7px; background: var(--dsw-alias-bg-base); color: inherit; font: inherit; font-size: 13px; padding: 7px 10px; }
      .fgc-group { min-width: 0; margin: 0 0 20px; }
      .fgc-group > h4 { margin: 0; padding: 6px 0 10px; border-bottom: 1px solid var(--dsw-alias-border-l2); font-size: 16px; line-height: 1.4; font-weight: 650; }
      .fgc-group > details > summary { cursor: pointer; padding: 10px 0; font-size: 13px; font-weight: 600; color: var(--dsw-alias-label-secondary); }
      .fgc-item { padding: 12px 0; scroll-margin-block: 28px 90px; }
      .fgc-item input,.fgc-item select,.fgc-item textarea { min-width: 0; }
      .fgc-item:focus,.fgc-settings :focus-visible { outline: 2px solid var(--dsw-alias-brand-primary); outline-offset: 2px; }
      .fgc-link { display: block; margin: 0 0 9px auto; font-size: 12px; color: var(--dsw-alias-brand-primary); padding: 4px 0; }
      .fgc-results { display: grid; gap: 2px; }
      .fgc-result { padding: 9px 10px; border-bottom: 1px solid var(--dsw-alias-border-l2); }
      .fgc-result strong,.fgc-result small { display: block; }
      .fgc-result small,.fgc-note { color: var(--dsw-alias-label-secondary); font-size: 12px; }
      .fgc-note { margin: 0 0 12px; line-height: 1.6; }
      .fgc-savebar { position: sticky; bottom: 0; z-index: 2; background: var(--dsw-alias-bg-base); display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 0; margin-top: 6px; border-top: 1px solid var(--dsw-alias-border-l2); }
      @container (max-width: 690px) {
        .fgc-layout { grid-template-columns: minmax(0,1fr); gap: 12px; }
        .fgc-rail { position: static; display: flex; flex-wrap: wrap; gap: 4px; border: 0; border-bottom: 1px solid var(--dsw-alias-border-l2); padding: 0 0 8px; }
        .fgc-rail button { width: auto; padding: 6px 8px; }
        .fgc-group { margin-bottom: 14px; }
      }
    `

    function SettingsLayout({ fields, footer, location, navigate, t }) {
      const { page, query, target } = location
      const input = React.useRef(null)
      const destination = React.useRef(null)
      const rows = new Map()
      collectRows(fields, rows)
      const needle = query.trim().toLowerCase()
      const targetAvailable = rows.has(target)
      const selected = target && directory.find(entry => entry.page === page && entry.label === target)
      const condition = entry => {
        if (entry.label === '聊天回复也上桌宠' && rows.has('petDeliveryMode')) return t('petChatIncluded')
        const hint = searchHints[entry.label] || entry.section.requires
        return ['asrQwenRequires', 'ocrQualityRequires', 'ocrXiaomiRequires', 'ocrXiaomiBatchRequires', 'petRequiresBackend'].includes(hint) ? t(hint) : hint
      }
      const displayLabel = label => {
        if (label === 'silentReviewEnabled') return t('silentReviewTitle')
        if (label === 'memoryConsolidate') return t('memoryConsolidateTitle')
        if (label === '识别引擎') return t('ocrEngine')
        if (label === 'petDeliveryMode' || label === 'petActionTags') return t(label)
        if (label === 'ocrQuality' || label === 'ocrXiaomiPort' || label.startsWith('asrQwen') || label.startsWith('audio')) return t(label)
        return label
      }
      const pathFor = entry => [entry.page, entry.section.title, entry.detail].filter(Boolean).map(key => t(key))
      const open = (nextPage, nextTarget = '') => navigate({ page: nextPage, target: nextTarget, query: '' })

      React.useEffect(() => {
        const element = destination.current
        if (!element || !target || needle) return
        const details = element.closest('details')
        if (details) details.open = true
        element.focus({ preventScroll: true })
        element.scrollIntoView({ block: 'nearest' })
      }, [location, targetAvailable])

      const results = needle && directory.filter(entry => {
        const hint = rows.has(entry.label) ? vnodeProps(rows.get(entry.label)).hint : ''
        const optionLabels = entry.label === 'ocrQuality' ? [t('ocrQualityStandard'), t('ocrQualityHigh')]
          : entry.label === '识别引擎' ? [t('ocrXiaomiEngine'), 'xiaomi-ocr', t('ocrFlashEngine'), 'deepseek-flash']
            : entry.label === '转写引擎' ? [t('asrDeepSeekEngine'), 'deepseek-asr']
              : entry.label === 'audioRouting' ? [t('audioConsent'), t('audioDisableAll'), 'audioChannels', '音源', '云端']
                : entry.label === 'audioGame' ? [t('audioWindowSource'), t('audioGameSource'), 'window audio'] : []
        if (entry.label === 'petDeliveryMode') optionLabels.push(t('petDeliveryAll'), t('petDeliveryMarked'), '只发有料的', '严格动作标签', '只播报值得说的', '自动播报只收 🐟 开头的句子')
        if (entry.label === 'petActionTags') optionLabels.push(t('petActionTagsToggle'), '让桌宠配合动作')
        return [displayLabel(entry.label), ...pathFor(entry), hint, ...optionLabels].some(value => value && value.toLowerCase().includes(needle))
      })

      const renderItem = label => h('div', {
        key: label, className: 'fgc-item', tabIndex: -1, ref: label === target ? destination : undefined,
      }, rows.get(label))
      const renderGroup = section => {
        const visible = section.labels.filter(label => rows.has(label))
        const advanced = section.advanced.filter(label => rows.has(label))
        if (!visible.length && !advanced.length) return null
        return h('section', { key: page + section.title, className: 'fgc-group' },
          h('h4', null, t(section.title)),
          visible.map(renderItem),
          advanced.length ? h('details', null, h('summary', null, t(section.detail)), advanced.map(renderItem)) : null,
          section.more ? h('button', { type: 'button', className: 'fgc-link', onClick: () => open(section.more) }, t('allReminderSettings')) : null)
      }

      return h('div', { className: 'fgc-settings', onKeyDown: event => {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'k') {
          event.preventDefault()
          input.current?.focus()
        }
      } },
        h('style', null, settingsCss),
        h('div', { className: 'fgc-layout' },
          h('nav', { className: 'fgc-rail', 'aria-label': '肥鱼实况设置分类' },
            Object.keys(pages).map(name => h('button', {
              key: name, type: 'button', onClick: () => open(name), 'aria-current': !needle && page === name ? 'page' : undefined,
            }, t(name)))),
          h('div', { className: 'fgc-main' },
            h('div', { className: 'fgc-head' },
              h('h3', null, needle ? '搜索结果' : t(page)),
              h('input', { type: 'search', ref: input, value: query, 'aria-label': '搜索设置', placeholder: '搜索设置，例如「热词」',
                onChange: event => navigate({ page, target: '', query: event.target.value }),
                onKeyDown: event => { if (event.key === 'Escape') open(page) },
              })),
            selected && !targetAvailable ? h('p', { ref: destination, tabIndex: -1, className: 'fgc-note' }, displayLabel(selected.label) + ' · ' + condition(selected)) : null,
            needle ? h('div', { className: 'fgc-results' },
              h('p', { role: 'status', className: 'fgc-note' }, results.length ? `找到 ${results.length} 项设置` : '没有匹配的设置，试试「窗口」「热词」或「提醒」。'),
              results.map(entry => h('button', {
                type: 'button', key: entry.label, className: 'fgc-result', onClick: () => open(entry.page, entry.label),
              }, h('strong', null, displayLabel(entry.label)), h('small', null, pathFor(entry).join(' / ') + (rows.has(entry.label) ? '' : ' · ' + condition(entry))))))
              : pages[page].map(renderGroup))),
        footer)
    }

    /**
     * One-click environment check: sampling, frames, OCR, audio, ASR.
     *
     * The Host does the probing (a browser cannot read a device list or a
     * sidecar's state); this only triggers it and prints the verdicts.
     */
    function SelfCheck() {
      const IDLE = { phase: 'idle', checks: [], summary: '', error: '' }
      const [stored, setState] = React.useState(IDLE)
      // The headless test harness hands out hook slots per tree depth, so this
      // slot can hold another component's state; fall back to the idle shape.
      const state = stored !== null && typeof stored === 'object' && Array.isArray(stored.checks) ? stored : IDLE
      const colors = { ok: text.success, warn: '#b54708', fail: text.danger, off: text.secondary }
      const icons = { ok: '✓', warn: '!', fail: '✕', off: '–' }
      const run = () => {
        setState({ phase: 'running', checks: [], summary: '', error: '' })
        fetch('/dsh-game-companion/selfcheck', { credentials: 'same-origin' })
          .then(async (response) => {
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data.error || ('HTTP ' + response.status))
            return data
          })
          .then((data) => setState({
            phase: 'done',
            checks: Array.isArray(data.checks) ? data.checks : [],
            summary: String(data.summary || ''),
            error: '',
          }))
          .catch((error) => setState({
            phase: 'error',
            checks: [],
            summary: '',
            error: error && error.message ? error.message : String(error),
          }))
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px', maxWidth: '520px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px' } },
          h('button', {
            type: 'button',
            onClick: run,
            disabled: state.phase === 'running',
            style: {
              padding: '6px 14px',
              fontSize: '12px',
              fontWeight: 600,
              color: text.primary,
              background: surface.buttonBg,
              border: surface.border,
              borderRadius: surface.radius,
              cursor: state.phase === 'running' ? 'wait' : 'pointer',
            },
          }, state.phase === 'running' ? '检测中…' : '开始检测'),
          state.summary !== ''
            ? h('span', { style: { fontSize: '12px', color: text.secondary } }, state.summary)
            : null),
        state.error !== ''
          ? h('span', { style: { fontSize: '12px', color: text.danger } }, '检测失败：' + state.error)
          : null,
        state.checks.length > 0
          ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
            state.checks.map((check) => h('div', {
              key: check.id,
              style: { display: 'flex', alignItems: 'baseline', gap: '8px', fontSize: '12px', lineHeight: '1.6' },
            },
              h('span', { style: { width: '14px', color: colors[check.status] || text.secondary, fontWeight: 700 } },
                icons[check.status] || '·'),
              h('span', { style: { width: '88px', flex: 'none', color: text.primary } }, check.title),
              h('span', { style: { color: text.secondary } }, check.detail))))
          : null)
    }

    /**
     * standalone-pet connection state and user-triggered test bubble.
     *
     * The page is a browser surface, so it cannot call the pet app's loopback
     * server itself (CORS/private-network rules); the Host proxies both routes.
     * Neither action depends on 盯屏 being on.
     */
    function StandalonePanel() {
      const [tick, setTick] = React.useState(0)
      const [storedStatus, setStatus] = React.useState({ phase: 'loading', data: null, error: '' })
      const [storedTest, setTest] = React.useState({ phase: 'idle', message: '' })
      // The headless test harness gives hook slots per tree depth, so a sibling
      // component's state can land here; only accept a shape this panel wrote.
      const status = storedStatus !== null && typeof storedStatus === 'object'
        && typeof storedStatus.phase === 'string' && 'data' in storedStatus
        ? storedStatus
        : { phase: 'loading', data: null, error: '' }
      const test = storedTest !== null && typeof storedTest === 'object'
        && typeof storedTest.phase === 'string' && 'message' in storedTest
        ? storedTest
        : { phase: 'idle', message: '' }
      React.useEffect(() => {
        let live = true
        setStatus({ phase: 'loading', data: null, error: '' })
        fetch('/dsh-game-companion/pet-standalone/status', { credentials: 'same-origin' })
          .then(async (response) => {
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data.detail || data.error || ('HTTP ' + response.status))
            return data
          })
          .then((data) => { if (live) setStatus({ phase: 'ready', data, error: '' }) })
          .catch((error) => {
            if (live) setStatus({ phase: 'error', data: null, error: error && error.message ? error.message : String(error) })
          })
        return () => { live = false }
        // Re-probe on demand (刷新状态), not on every draft keystroke: the route
        // reads the persisted configuration, and this panel explains that.
      }, [tick])
      const labels = {
        connected: '已连接',
        starting: '启动中',
        'not-running': '未启动',
        'token-error': '令牌错误',
        'protocol-mismatch': '协议不兼容',
        error: '连接失败',
      }
      const data = status.data || {}
      const stateLabel = status.phase === 'loading' ? '检测中…' : (labels[data.state] || data.state || '连接失败')
      const stateColor = data.state === 'connected'
        ? text.success
        : data.state === 'not-running' ? text.secondary : text.danger
      const detail = status.phase === 'error' ? status.error : String(data.detail || data.error || '')
      const buttonStyle = {
        padding: '5px 12px',
        fontSize: '12px',
        color: text.primary,
        background: surface.buttonBg,
        border: surface.border,
        borderRadius: surface.radius,
        cursor: 'pointer',
      }
      const sendTest = () => {
        setTest({ phase: 'sending', message: '' })
        fetch('/dsh-game-companion/pet-standalone/test', { method: 'POST', credentials: 'same-origin' })
          .then(async (response) => {
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status))
            return body
          })
          .then((body) => {
            if (!body.ok) {
              setTest({
                phase: 'error',
                message: (labels[body.state] || body.state || '发送失败') + (body.error ? '：' + body.error : ''),
              })
              return
            }
            setTest({
              phase: 'ok',
              message: body.shown === true ? '已显示' : '已发送，未确认显示（' + (body.delivery || '未知') + '）',
            })
          })
          .catch((error) => setTest({
            phase: 'error',
            message: error && error.message ? error.message : String(error),
          }))
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px 0 2px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: '12px', fontWeight: 600, color: stateColor } }, '连接状态：' + stateLabel),
          data.port ? h('span', { style: { fontSize: '12px', color: text.secondary } }, '127.0.0.1:' + data.port) : null,
          data.tokenSource
            ? h('span', { style: { fontSize: '12px', color: text.secondary } },
              data.tokenSource === 'config'
                ? '令牌：配置页'
                : data.tokenSource === 'app-config' ? '令牌：应用配置' : '令牌：缺失')
            : null),
        detail !== '' ? h('div', { style: { fontSize: '12px', color: text.danger } }, detail) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            onClick: () => setTick((value) => value + 1),
            style: buttonStyle,
          }, status.phase === 'loading' ? '检测中…' : '刷新状态'),
          h('button', {
            type: 'button',
            onClick: sendTest,
            disabled: test.phase === 'sending',
            style: buttonStyle,
          }, test.phase === 'sending' ? '发送中…' : '测试气泡'),
          test.message !== ''
            ? h('span', { style: { fontSize: '12px', color: test.phase === 'error' ? text.danger : text.success } }, test.message)
            : null))
    }

    /**
     * dsh-fish-withu connection state and user-triggered test bubble.
     *
     * The "鱼你一起" pet is a DSH plugin in this same Host process, so there is
     * no port or pairing token to configure: the Host reads its `fishWithU`
     * service and this panel only shows whether that plugin is loaded and
     * whether its window is ready. Neither action depends on 盯屏 being on.
     */
    function FishWithUPanel() {
      const [tick, setTick] = React.useState(0)
      const [storedStatus, setStatus] = React.useState({ phase: 'loading', data: null, error: '' })
      const [storedTest, setTest] = React.useState({ phase: 'idle', message: '' })
      // Same hook-slot guard as StandalonePanel: only accept a shape this panel wrote.
      const status = storedStatus !== null && typeof storedStatus === 'object'
        && typeof storedStatus.phase === 'string' && 'data' in storedStatus
        ? storedStatus
        : { phase: 'loading', data: null, error: '' }
      const test = storedTest !== null && typeof storedTest === 'object'
        && typeof storedTest.phase === 'string' && 'message' in storedTest
        ? storedTest
        : { phase: 'idle', message: '' }
      React.useEffect(() => {
        let live = true
        setStatus({ phase: 'loading', data: null, error: '' })
        fetch('/dsh-game-companion/pet-fish-withu/status', { credentials: 'same-origin' })
          .then(async (response) => {
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data.error || ('HTTP ' + response.status))
            return data
          })
          .then((data) => { if (live) setStatus({ phase: 'ready', data, error: '' }) })
          .catch((error) => {
            if (live) setStatus({ phase: 'error', data: null, error: error && error.message ? error.message : String(error) })
          })
        return () => { live = false }
      }, [tick])
      const labels = {
        connected: '已连接',
        starting: '启动中',
        'not-running': '未启动',
        'not-loaded': '未加载',
        error: '连接失败',
      }
      const data = status.data || {}
      const stateLabel = status.phase === 'loading' ? '检测中…' : (labels[data.state] || data.state || '连接失败')
      const stateColor = data.state === 'connected'
        ? text.success
        : data.state === 'not-running' || data.state === 'not-loaded' ? text.secondary : text.danger
      const detail = status.phase === 'error' ? status.error : String(data.error || '')
      const buttonStyle = {
        padding: '5px 12px',
        fontSize: '12px',
        color: text.primary,
        background: surface.buttonBg,
        border: surface.border,
        borderRadius: surface.radius,
        cursor: 'pointer',
      }
      const sendTest = () => {
        setTest({ phase: 'sending', message: '' })
        fetch('/dsh-game-companion/pet-fish-withu/test', { method: 'POST', credentials: 'same-origin' })
          .then(async (response) => {
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error || ('HTTP ' + response.status))
            return body
          })
          .then((body) => {
            if (!body.ok) {
              setTest({
                phase: 'error',
                message: (labels[body.state] || body.state || '发送失败') + (body.error ? '：' + body.error : ''),
              })
              return
            }
            setTest({
              phase: 'ok',
              message: body.shown === true ? '已显示' : '已发送，气泡未确认显示',
            })
          })
          .catch((error) => setTest({
            phase: 'error',
            message: error && error.message ? error.message : String(error),
          }))
      }
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', padding: '8px 0 2px' } },
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' } },
          h('span', { style: { fontSize: '12px', fontWeight: 600, color: stateColor } }, '连接状态：' + stateLabel),
          data.loaded === true
            ? h('span', { style: { fontSize: '12px', color: text.secondary } },
              data.running === true ? '窗口已启动' : '窗口未启动，发气泡时会拉起')
            : null),
        detail !== '' ? h('div', { style: { fontSize: '12px', color: text.danger } }, detail) : null,
        h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
          h('button', {
            type: 'button',
            onClick: () => setTick((value) => value + 1),
            style: buttonStyle,
          }, status.phase === 'loading' ? '检测中…' : '刷新状态'),
          h('button', {
            type: 'button',
            onClick: sendTest,
            disabled: test.phase === 'sending',
            style: buttonStyle,
          }, test.phase === 'sending' ? '发送中…' : '测试气泡'),
          test.message !== ''
            ? h('span', { style: { fontSize: '12px', color: test.phase === 'error' ? text.danger : text.success } }, test.message)
            : null))
    }

    const regionPresets = [
      ['顶部状态栏', '0,0,1,0.2'], ['底部字幕', '0,0.65,1,0.35'],
      ['左上角', '0,0,0.35,0.35'], ['右上角', '0.65,0,0.35,0.35'],
    ]
    const regionAxes = ['左边距', '上边距', '宽度', '高度']
    const regionPrecision = 1000000 // Matches normalizeRegions in lib/scene-parse.js.

    function readRegionDraft(raw, kind) {
      const value = raw.trim()
      const parts = value.split(',').map(part => part.trim())
      // An adaptive pixel spec must use the integer spelling, even when all
      // four numbers would round to integers. Preserve their spelling on open.
      const pixels = kind === 'pixels' || (kind === 'adaptive' && parts.every(part => /^\d+$/.test(part))
        && parts.some(part => Number(part) > 1))
      const named = kind === 'pixels' && ['full', 'band'].includes(value)
      return {
        unit: pixels ? 'pixels' : 'fraction',
        choice: named ? value : value ? 'rect' : (kind === 'pixels' ? 'full' : ''),
        fields: parts.length === 4 ? parts : ['0', '0', '', ''],
      }
    }

    function checkRegion(draft, kind, image) {
      if (draft.choice !== 'rect') return { value: draft.choice }
      const parts = draft.fields
      const numbers = parts.map(Number)
      if (parts.some(part => part.trim() === '') || !numbers.every(Number.isFinite)) {
        return { error: '请填写左边距、上边距、宽度和高度。' }
      }
      const [x, y, w, hgt] = numbers
      if (w <= 0 || hgt <= 0) return { error: '宽度和高度都必须大于 0。' }
      if (draft.unit === 'pixels') {
        if (!parts.every(part => /^\d+$/.test(part))) return { error: '像素坐标须为非负整数。' }
        if (x + w > 2147483647 || y + hgt > 2147483647) return { error: '像素坐标超过采集器的整数范围。' }
        if (kind === 'adaptive' && (w <= 8 || hgt <= 8)) return { error: '像素裁剪的宽度和高度均须大于 8 像素。' }
        if (image && (x + w > image.width || y + hgt > image.height)) return { error: '选区超出参考截图，请调整边距或宽高。' }
        const value = numbers.join(',')
        if (kind === 'pixels' && value.length > 40) return { error: '线索区域的四个像素值合计最多 40 个字符（含逗号）。' }
        return { value, numbers }
      }
      const epsilon = 1e-9
      const min = kind === 'fraction' ? -epsilon : 0
      if (x < min || y < min || x + w > 1 + epsilon || y + hgt > 1 + epsilon) {
        return { error: '比例超出画面，左边距加宽度、上边距加高度都不能超过 1。' }
      }
      if (kind === 'adaptive') {
        if (numbers.some(part => part > 1) || !parts.every(part => /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(part))) {
          return { error: '请用 0 到 1 之间的十进制小数填写比例。' }
        }
        if (image) {
          const width = Math.min(Math.round(w * image.width), image.width - Math.round(x * image.width))
          const height = Math.min(Math.round(hgt * image.height), image.height - Math.round(y * image.height))
          if (width < 8 || height < 8) return { error: '按这张截图换算，裁剪区域的宽度和高度均须至少 8 像素。' }
        }
        return { value: parts.join(','), numbers }
      }
      const left = Math.round(Math.max(0, x) * regionPrecision)
      const top = Math.round(Math.max(0, y) * regionPrecision)
      const width = Math.min(Math.round(w * regionPrecision), regionPrecision - left)
      const height = Math.min(Math.round(hgt * regionPrecision), regionPrecision - top)
      if (width <= 0 || height <= 0) return { error: '选区太小，保留六位小数后宽高仍须大于 0。' }
      const rounded = [left, top, width, height].map(part => part / regionPrecision)
      return { value: rounded.join(','), numbers: rounded }
    }

    function describeRegion(draft, checked, raw) {
      if (checked.error) return '现有区域需修正 · ' + raw
      if (draft.choice === 'full') return '整帧'
      if (draft.choice === 'band') return '字幕带'
      if (draft.choice === '') return '未设置'
      const pixels = draft.unit === 'pixels'
      const [x, y, w, hgt] = checked.numbers.map(part => pixels ? part + ' px' : Number((part * 100).toPrecision(6)) + '%')
      const preset = !pixels && regionPresets.find(([, value]) => checked.numbers.join(',') === value)
      const position = '左 ' + x + '、上 ' + y + ' · 宽 ' + w + ' × 高 ' + hgt
      return preset ? preset[0] + ' · ' + position : position
    }

    // The board has no border, padding or letterboxing. Measure the displayed
    // content and only convert to original pixels when a screenshot supplies them.
    function regionPoint(event) {
      const { left, top, width, height } = event.currentTarget.getBoundingClientRect()
      if (!(width > 0 && height > 0) || ![event.clientX, event.clientY].every(Number.isFinite)) return null
      return {
        x: Math.min(1, Math.max(0, (event.clientX - left) / width)),
        y: Math.min(1, Math.max(0, (event.clientY - top) / height)), width, height,
      }
    }

    function draggedRegion(start, end, width, height) {
      const left = Math.round(Math.min(start.x, end.x) * width)
      const top = Math.round(Math.min(start.y, end.y) * height)
      return [left, top, Math.round(Math.max(start.x, end.x) * width) - left, Math.round(Math.max(start.y, end.y) * height) - top]
    }

    function RegionPicker({ label, value, onChange, disabled, kind = 'adaptive', referenceHint, showLabel = false }) {
      const raw = String(value ?? '')
      const current = readRegionDraft(raw, kind)
      const checked = checkRegion(current, kind, null)
      const [openedValue, setOpenedValue] = React.useState(null)
      const open = openedValue !== null
      const [notice, setNotice] = React.useState(null)
      const opener = React.useRef(null)
      React.useEffect(() => {
        if (!open && notice) opener.current?.focus({ preventScroll: true })
      }, [open, notice])
      const close = (next, message) => {
        setOpenedValue(null)
        setNotice({ value: next, message })
      }
      return h('div', { className: 'fgc-region', role: 'group', 'aria-label': label },
        h('div', { className: 'fgc-region-bar' },
          showLabel && h('strong', { className: 'fgc-region-label' }, label),
          h('span', { className: 'fgc-region-summary' }, describeRegion(current, checked, raw)),
          !open && h('button', { ref: opener, type: 'button', className: 'fgc-region-button', disabled, 'aria-haspopup': 'dialog',
            onClick: () => {
              if (disabled) return
              setNotice(null)
              setOpenedValue(raw)
            },
          }, '编辑区域')),
        !open && notice?.value === raw && h('span', { role: 'status', className: 'fgc-region-note' }, notice.message),
        open && h(RegionEditor, {
          key: JSON.stringify([label, kind, raw]), label, raw, kind, referenceHint, disabled, refreshed: openedValue !== raw,
          onCancel: () => close(raw, '已取消本次编辑。'),
          onApply: next => {
            if (disabled) return
            if (next !== raw) onChange(next)
            close(next, next === raw ? '区域与当前设置一致。' : '区域已应用到设置草稿。')
          },
        }))
    }

    function RegionEditor({ label, raw, kind, referenceHint, disabled, refreshed, initialReference = null, onApply, onCancel }) {
      const [draft, setDraft] = React.useState(() => readRegionDraft(raw, kind))
      const [edited, setEdited] = React.useState(false)
      // A Host preview can be downscaled for transport. Its crop coordinates
      // always refer to the original window dimensions carried with the frame.
      const [reference, setReference] = React.useState(initialReference)
      const [preview, setPreview] = React.useState(null)
      const [feedback, setFeedback] = React.useState(refreshed ? '设置已在外部更改，当前显示最新区域。' : '')
      const editor = React.useRef(null)
      const gesture = React.useRef(null)
      const activeUrl = React.useRef(null)
      const image = reference?.width > 0 ? reference : null
      const loading = Boolean(reference && !image)
      const canDraw = !disabled && !loading && (kind !== 'pixels' || Boolean(image))
      const checked = checkRegion(draft, kind, image)
      const pixels = draft.unit === 'pixels'
      const unit = pixels ? '像素' : '比例'
      const ratio = image ? image.width / image.height : 16 / 9

      function releaseImage() {
        if (activeUrl.current) URL.revokeObjectURL(activeUrl.current)
        activeUrl.current = null
      }
      React.useEffect(() => {
        const dialog = editor.current
        if (dialog && !dialog.open) dialog.showModal()
        return () => {
          if (dialog?.open) dialog.close()
          releaseImage()
        }
      }, [])
      React.useEffect(() => {
        if (disabled) { gesture.current = null; setPreview(null) }
      }, [disabled])

      function update(next) {
        if (disabled) return
        gesture.current = null
        setPreview(null)
        setDraft(next)
        setEdited(true)
        setFeedback('')
      }
      function switchUnit(unit) {
        if (disabled || draft.unit === unit) return
        if (!image || !checked.numbers) {
          update({ choice: 'rect', unit, fields: ['', '', '', ''] })
          setFeedback(image ? '请按所选单位重新填写四个数值。' : '没有原图尺寸可用于换算，请按所选单位重新填写四个数值。')
          return
        }
        const [x, y, w, hgt] = checked.numbers
        // Round both edges in the target unit, then take their difference so
        // a right/bottom edge on the image boundary stays on that boundary.
        const toFraction = unit === 'fraction'
        const start = toFraction ? { x: x / image.width, y: y / image.height } : { x, y }
        const end = toFraction ? { x: (x + w) / image.width, y: (y + hgt) / image.height } : { x: x + w, y: y + hgt }
        const rect = toFraction ? draggedRegion(start, end, regionPrecision, regionPrecision).map(n => n / regionPrecision)
          : draggedRegion(start, end, image.width, image.height)
        update({ choice: 'rect', unit, fields: rect.map(String) })
        setFeedback('已按参考截图的原始尺寸换算。')
      }
      function selectImage(file) {
        if (disabled || !file) return
        if (!/^image\/(png|jpeg|webp|bmp|gif)$/i.test(file.type)
          && !(file.type === '' && /\.(png|jpe?g|webp|bmp|gif)$/i.test(file.name))) {
          setFeedback('请选择 PNG、JPEG、WebP、BMP 或 GIF 格式的截图。')
          return
        }
        let url
        try { url = URL.createObjectURL(file) } catch { setFeedback('无法读取这张本地截图，请重新选择。'); return }
        gesture.current = null
        setPreview(null)
        releaseImage()
        activeUrl.current = url
        setReference({ url, name: file.name || '粘贴的截图', width: 0, height: 0 })
        setFeedback('')
      }
      function paste(event) {
        if (disabled) return
        const file = Array.from(event.clipboardData?.items || [])
          .find(item => item.kind === 'file' && item.type.startsWith('image/'))?.getAsFile()
        if (file) { event.preventDefault(); selectImage(file) }
      }
      function removeImage() {
        gesture.current = null
        setPreview(null)
        releaseImage()
        setReference(null)
      }
      function startDrag(event) {
        if (!canDraw || gesture.current || event.isPrimary === false || (event.button !== undefined && event.button !== 0)) return
        const start = regionPoint(event)
        if (!start) return
        event.preventDefault()
        event.currentTarget.setPointerCapture?.(event.pointerId)
        gesture.current = { pointerId: event.pointerId, start }
        setFeedback('')
      }
      function moveDrag(event, finish = false) {
        const drag = gesture.current
        if (!canDraw || !drag || drag.pointerId !== event.pointerId) return
        const end = regionPoint(event)
        if (finish) { gesture.current = null; setPreview(null) }
        if (!end) return
        const fraction = draggedRegion(drag.start, end, regionPrecision, regionPrecision).map(n => n / regionPrecision)
        if (!finish) { setPreview(fraction); return }
        if (fraction[2] * end.width < 4 || fraction[3] * end.height < 4) {
          setFeedback('拖动的范围太小，请拉开选框，或用下方数值微调。')
          return
        }
        const usePixels = kind === 'pixels'
        const rect = usePixels ? draggedRegion(drag.start, end, image.width, image.height) : fraction
        const next = { choice: 'rect', unit: usePixels ? 'pixels' : 'fraction', fields: rect.map(String) }
        const invalid = checkRegion(next, kind, image).error
        if (invalid) { setFeedback(invalid); return }
        update(next)
      }
      function cancelDrag(event) {
        if (!gesture.current || gesture.current.pointerId !== event.pointerId) return
        gesture.current = null
        setPreview(null)
        setFeedback('拖动已取消，原选区已保留。')
      }

      let box = preview
      if (!box && checked.numbers) {
        if (!pixels) box = checked.numbers
        else if (image) box = checked.numbers.map((part, i) => part / (i % 2 ? image.height : image.width))
      }
      if (!box && draft.choice === 'full') box = [0, 0, 1, 1]
      const presets = kind === 'pixels' ? [['整帧', 'full'], ['字幕带', 'band']] : [...regionPresets, ['清除', '']]
      return h('dialog', { className: 'fgc-region-editor', ref: editor, 'aria-label': label, onPaste: paste,
        onCancel: event => { event.preventDefault(); onCancel() },
      },
        h('h3', { className: 'fgc-region-title' }, label),
        h('div', { className: 'fgc-region-bar' }, presets.map(([name, value]) => h('button', {
          key: name, type: 'button', className: 'fgc-region-button', disabled, 'aria-pressed': checked.value === value,
          onClick: () => update(readRegionDraft(value, kind)),
        }, name))),
        h('label', { className: 'fgc-region-field' }, '参考截图',
          h('input', { type: 'file', accept: 'image/png,image/jpeg,image/webp,image/bmp,image/gif', disabled, 'aria-label': '选择本地截图',
            onChange: event => { selectImage(event.target.files?.[0]); event.target.value = '' },
          })),
        h('span', { className: 'fgc-region-note' }, [referenceHint, '可选择或粘贴本地原尺寸截图，仅在本机预览。'].filter(Boolean).join(' ')),
        reference && h('div', { className: 'fgc-region-bar' },
          h('span', { className: 'fgc-region-note', role: 'status' }, image ? image.name + ' · ' + image.width + ' × ' + image.height + ' px' : '正在读取截图…'),
          h('button', { type: 'button', disabled, className: 'fgc-region-button', onClick: () => { if (!disabled) { removeImage(); setFeedback('') } } }, '移除截图')),
        h('div', { className: 'fgc-region-board', role: 'group', 'aria-label': '区域画板', 'aria-disabled': !canDraw,
          style: { position: 'relative', overflow: 'hidden', boxSizing: 'content-box', border: 0, padding: 0,
            width: 'min(100%, ' + Math.min(640, ratio * 320) + 'px)', aspectRatio: String(ratio),
            touchAction: canDraw ? 'none' : 'auto', userSelect: 'none', cursor: canDraw ? 'crosshair' : 'default' },
          onPointerDown: startDrag, onPointerMove: event => moveDrag(event), onPointerUp: event => moveDrag(event, true),
          onPointerCancel: cancelDrag, onLostPointerCapture: cancelDrag,
        },
          reference ? h('img', { key: reference.url, src: reference.url, alt: reference === initialReference ? '窗口预览参考图' : '本地参考截图', draggable: false,
            style: { position: 'absolute', inset: 0, width: '100%', height: '100%', pointerEvents: 'none', visibility: image ? 'visible' : 'hidden' },
            onLoad: event => {
              if (activeUrl.current !== reference.url) return
              const { naturalWidth: width, naturalHeight: height } = event.currentTarget
              if (width > 0 && height > 0) setReference({ ...reference, width, height })
              else { removeImage(); setFeedback('截图没有可用的原始尺寸，请选择其他图片。') }
            },
            onError: () => { if (reference === initialReference || activeUrl.current === reference.url) { removeImage(); setFeedback('截图解码失败，请选择其他图片。') } },
          }) : h('span', { className: 'fgc-region-note', style: { position: 'absolute', inset: 0, display: 'grid', placeItems: 'center', pointerEvents: 'none' } }, '画面示意图'),
          box && h('div', { 'aria-hidden': true, style: { position: 'absolute', pointerEvents: 'none', boxSizing: 'border-box',
            left: box[0] * 100 + '%', top: box[1] * 100 + '%', width: box[2] * 100 + '%', height: box[3] * 100 + '%',
            border: '2px solid var(--dsw-alias-link, currentColor)', background: 'color-mix(in srgb, var(--dsw-alias-link, currentColor) 16%, transparent)',
            boxShadow: 'inset 0 0 0 1px var(--dsw-alias-bg-base), 0 0 0 1px var(--dsw-alias-bg-base)' },
          })),
        h('span', { className: 'fgc-region-note' }, kind === 'pixels'
          ? (image ? '在截图上拖框，坐标按原图像素计算。' : '自定义区域可在原尺寸截图上拖框，也可展开「精确调整」填写像素。')
          : '从左上角按画面比例拖框，也可展开「精确调整」输入坐标。'),
        h('details', { className: 'fgc-region-precise' },
          h('summary', null, '精确调整（' + unit + '）'),
          kind === 'adaptive' && h('label', { className: 'fgc-region-bar' }, '坐标单位',
            h('select', { 'aria-label': '坐标单位', disabled: disabled || loading, value: draft.unit, onChange: event => switchUnit(event.target.value) },
              h('option', { value: 'fraction' }, '画面比例（0–1）'), h('option', { value: 'pixels' }, '原图像素（px）')),
            !image && h('span', { className: 'fgc-region-note' }, '无参考图时，切换单位会清空四格。')),
          h('div', { className: 'fgc-region-fields' }, regionAxes.map((name, i) => h('label', { key: name, className: 'fgc-region-field' },
            name + '（' + unit + '）', h('input', { type: 'number', 'aria-label': name + '（' + unit + '）', disabled,
              min: pixels && i >= 2 ? (kind === 'adaptive' ? 9 : 1) : 0, max: pixels ? undefined : 1, step: pixels ? 1 : 0.000001,
              value: draft.fields[i], onChange: event => {
                const fields = draft.fields.slice()
                fields[i] = event.target.value
                update({ choice: 'rect', unit: draft.unit, fields })
              },
            }))))),
        checked.error && h('span', { role: 'alert', className: 'fgc-region-error' }, checked.error),
        feedback && h('span', { role: 'status', className: 'fgc-region-note' }, feedback),
        h('div', { className: 'fgc-region-bar' },
          h('button', { type: 'button', className: 'fgc-region-button', onClick: onCancel }, '取消'),
          h('button', { type: 'button', className: 'fgc-region-button fgc-region-apply', disabled: disabled || Boolean(checked.error) || loading,
            onClick: () => { if (!disabled && !checked.error && !loading) onApply(edited ? checked.value : raw) },
          }, '应用区域')))
    }

    function previewEditorRect(frame, configured) {
      if (!frame.crop || frame.cropSource !== 'auto') return configured
      const [x, y, w, hgt] = frame.crop
      const start = { x: x / frame.width, y: y / frame.height }
      const end = { x: (x + w) / frame.width, y: (y + hgt) / frame.height }
      return draggedRegion(start, end, regionPrecision, regionPrecision).map(n => n / regionPrecision).join(',')
    }

    // This component is keyed by the draft source. Changing the selection tears
    // down its request, picture and editor together, including on an A → B → A switch.
    function WindowPreview({ target, unsaved, disabled, refreshControls, onCrop }) {
      const [state, setState] = React.useState({ phase: 'idle' })
      const [editorReference, setEditorReference] = React.useState(null)
      const pending = React.useRef(null)
      const editButton = React.useRef(null)
      const frame = state.frame
      React.useEffect(() => () => pending.current?.abort(), [])

      // Only a displayed preview needs to notice the player turning watch off.
      // This status request never samples an image.
      React.useEffect(() => {
        if (!frame) return
        const controller = new AbortController()
        let timer
        const check = async () => {
          try {
            const result = await fetch('/dsh-game-companion/watch-state', { credentials: 'same-origin', cache: 'no-store', signal: controller.signal })
            if (!result.ok) throw new Error('无法确认盯屏状态，请重新预览。')
            const status = await result.json()
            if (status.running !== true) throw new Error('盯屏已关闭，请先在侧栏开启盯屏。')
            if (!controller.signal.aborted) timer = setTimeout(check, 2000)
          } catch (error) {
            if (controller.signal.aborted) return
            setEditorReference(null)
            setState({ phase: 'error', message: error.message || '无法确认盯屏状态。' })
          }
        }
        void check()
        return () => { controller.abort(); clearTimeout(timer) }
      }, [frame])

      const preview = async () => {
        if (pending.current) return
        const request = new AbortController()
        pending.current = request
        setEditorReference(null)
        setState({ phase: 'loading' })
        try {
          const response = await fetch('/dsh-game-companion/window-preview', {
            method: 'POST', credentials: 'same-origin', cache: 'no-store', signal: request.signal,
            headers: { 'Content-Type': 'application/json', 'X-FGC-Preview': '1' }, body: JSON.stringify(target),
          })
          const data = await response.json().catch(() => ({}))
          if (!response.ok) throw new Error(data.error || (response.status === 404 ? '当前 DSH 宿主尚未加载预览接口，请重新启动 DSH。' : `取帧失败（HTTP ${response.status}）。`))
          if (typeof data.image !== 'string' || !data.image.startsWith('data:image/png;base64,') || !(data.width > 0 && data.height > 0)
            || data.backend !== target.windowCaptureBackend || !Number.isFinite(data.sampledAt)) throw new Error('预览帧的信息不完整，请重试。')
          if (!request.signal.aborted) setState({ phase: 'ready', frame: data })
        } catch (error) {
          if (!request.signal.aborted) setState({ phase: 'error', message: error.message || '取帧失败，请重试。' })
        } finally {
          if (pending.current === request) pending.current = null
        }
      }

      const closeEditor = () => {
        setEditorReference(null)
        editButton.current?.focus({ preventScroll: true })
      }
      const crop = frame?.crop
      const backendName = frame?.backend === 'wgc' ? '指定窗口（WGC）' : '窗口区域（BitBlt）'
      const missingTarget = !target.windowTitle.trim() && !target.processName.trim()
      return h('div', { className: 'fgc-window-preview' },
        h('div', { className: 'fgc-region-bar' }, ...refreshControls,
          h('button', { type: 'button', className: 'fgc-region-button', onClick: preview, disabled: missingTarget || state.phase === 'loading',
            title: missingTarget ? '先选择窗口标题或进程名' : undefined,
          }, state.phase === 'loading' ? '正在取帧…' : '预览当前帧')),
        state.phase === 'error' && h('p', { role: 'alert', className: 'fgc-region-error' }, state.message),
        frame && h('figure', { className: 'fgc-preview-figure' },
          h('div', { className: 'fgc-preview-picture', style: {
            width: Math.min(640, frame.width, 320 * frame.width / frame.height) + 'px', aspectRatio: `${frame.width} / ${frame.height}`,
          } },
            h('img', { src: frame.image, alt: '当前窗口预览', onError: () => setState({ phase: 'error', message: '预览图片读取失败，请重新取帧。' }) }),
            crop && h('span', { className: 'fgc-preview-crop', 'aria-hidden': true, style: {
              left: `${100 * crop[0] / frame.width}%`, top: `${100 * crop[1] / frame.height}%`,
              width: `${100 * crop[2] / frame.width}%`, height: `${100 * crop[3] / frame.height}%`,
            } })),
          h('figcaption', null,
            h('strong', null, frame.title || frame.processName),
            frame.title && frame.processName && h('span', null, frame.processName),
            h('span', null, `${backendName} · ${frame.width} × ${frame.height} px · ${new Date(frame.sampledAt).toLocaleTimeString()} 采样`),
            h('span', null, unsaved ? '未保存的选择' : '当前已保存的选择'),
            crop && h('span', null, frame.cropSource === 'auto' ? '框线为自动定位区域' : '框线为手动裁剪区域')),
          h('button', { type: 'button', className: 'fgc-region-button', ref: editButton, disabled, 'aria-haspopup': 'dialog',
            onClick: () => setEditorReference({ url: frame.image, name: frame.title || frame.processName, width: frame.width, height: frame.height }),
          }, '用此帧框选区域')),
        editorReference && frame && h(RegionEditor, { label: '手动裁剪区域', kind: 'adaptive',
          raw: previewEditorRect(frame, target.captureRect),
          initialReference: editorReference, disabled, referenceHint: target.autoVideoBox
            ? '在此帧上设置手动备用区域。自动跟踪定位到播放器时，优先使用自动框。'
            : '在完整窗口上框住要保留的画面。',
          onCancel: closeEditor, onApply: value => { closeEditor(); if (value !== target.captureRect) onCrop(value) },
        }))
    }

    /** A labelled on/off switch that drives one string field ('off'/'' = disabled). */
    function Toggle(props) {
      return h('label', {
        style: {
          display: 'flex', alignItems: 'center', gap: '8px',
          fontSize: '13px', color: text.primary,
          cursor: props.disabled ? 'default' : 'pointer',
        },
      },
        h('input', {
          type: 'checkbox',
          checked: props.checked === true,
          disabled: props.disabled,
          'aria-describedby': props.describedBy,
          'aria-label': props.accessibleLabel,
          onChange: (event) => props.onChange(event.target.checked),
        }),
        props.label,
      )
    }

    /** One source picker with independent capture, provenance, and upload settings. */
    function AudioRouteControls({ row, devices, disabled, t, onChange, windowMode, hasWindowTarget, openWindowSettings }) {
      const isGame = row.channel === 'game'
      const isDesktop = row.channel === 'desktop'
      const labelKey = AUDIO_ROUTE_ROWS.find(item => item.channel === row.channel).label
      const label = t(labelKey)
      const windowSelected = isWindowAudioRoute(row.channel, row.source)
      const windowScopeId = React.useId ? React.useId() : 'fgc-window-audio-scope'
      const windowPrerequisiteId = React.useId ? React.useId() : 'fgc-window-audio-prerequisite'
      const windowConsentScopeId = React.useId ? React.useId() : 'fgc-window-audio-consent-scope'
      const windowPrerequisite = !windowMode ? 'audioWindowRequiresMode' : !hasWindowTarget ? 'audioWindowRequiresTarget' : ''
      const options = devices.status === 'ready' ? audioDeviceOptions(isDesktop ? devices.loopback : devices.input) : []
      const namedDevice = row.deviceName && options.find(option => audioDeviceNameKey(option.name) === audioDeviceNameKey(row.deviceName))
      const ordinarySource = isDesktop ? 'loopback' : isGame ? '' : 'default'
      const defaultSelected = row.source === ordinarySource && !isGame
      const hasSource = !!namedDevice || defaultSelected || windowSelected
      const gameNotSelected = isGame && row.source === ''
      const unavailable = !hasSource && !gameNotSelected
      const selected = windowSelected ? 'window' : namedDevice ? namedDevice.value : unavailable ? '__unavailable' : ordinarySource
      let missingLabel = t('audioUnavailable')
      if (devices.status === 'loading') missingLabel = t('audioRefreshing')
      if (devices.status === 'error') missingLabel = t('audioDeviceError')
      const selectedLabel = row.deviceName || row.source
      return h('div', { role: 'group', 'aria-label': label,
        style: { display: 'grid', gap: '8px', minWidth: 0 } },
        h(Toggle, { label: t('audioEnable'), accessibleLabel: `${label} · ${t('audioEnable')}`, checked: row.enabled,
          disabled: disabled || (isGame && !hasSource && !row.enabled),
          onChange: enabled => onChange(row.channel, enabled ? { enabled } : { enabled, confirmed: false, allowCloud: false }) }),
        // 剧情依据：这一路转写能不能进剧情（唤醒、吐槽、线索、记忆）。
        // 游戏通道默认开，桌面与麦克风默认关——由玩家承担「这一路确实装着游戏」的判断。
        h(Toggle, { label: t('audioStory'), accessibleLabel: `${label} · ${t('audioStory')}`, checked: row.story === true,
          disabled,
          onChange: story => onChange(row.channel, { story }) }),
        h('select', {
          'aria-label': `${label} · ${t(isGame ? 'audioGameSource' : 'audioDevice')}`, value: selected, disabled,
          'aria-describedby': windowSelected ? [windowScopeId, ...(windowPrerequisite ? [windowPrerequisiteId] : [])].join(' ') : undefined,
          onChange: event => {
            const source = event.target.value
            const device = options.find(option => option.value === source)
            if (!device && !isWindowAudioRoute(row.channel, source) && source !== ordinarySource) return
            onChange(row.channel, { source, deviceName: device?.name, ...(isGame && source === '' ? { enabled: false } : {}),
              confirmed: false, allowCloud: false })
          },
          style: inputStyle(disabled),
        },
        h('option', { value: ordinarySource }, t(isDesktop ? 'audioLoopback' : isGame ? 'audioGameChoose' : 'audioDefaultInput')),
        isGame && h('option', { value: 'window' }, t('audioWindowSource')),
        unavailable && h('option', { value: '__unavailable', disabled: true }, `${missingLabel} · ${selectedLabel}`),
        options.map(option => h('option', { key: option.value, value: option.value }, option.name))),
        windowSelected && h('span', { id: windowScopeId, className: 'fgc-note', style: { margin: 0 } },
          t('audioWindowScope'), !windowPrerequisite && ` ${t('audioWindowRestart')}`),
        windowSelected && windowPrerequisite && h('div', { className: 'fgc-note', style: { margin: 0 } },
          h('span', { id: windowPrerequisiteId }, t(windowPrerequisite)), ' ',
          h('button', { type: 'button', className: 'fgc-link', onClick: () => openWindowSettings(windowMode) },
            t(windowMode ? 'audioWindowConfigureTarget' : 'audioWindowConfigureMode'))),
        gameNotSelected && h('span', { className: 'fgc-note', style: { margin: 0 } }, t('audioGameSetup')),
        isGame && h(Toggle, { label: t(windowSelected ? 'audioWindowConfirm' : 'audioConfirm'), checked: row.confirmed === true,
          describedBy: windowSelected ? `${windowScopeId} ${windowConsentScopeId}` : undefined,
          disabled: disabled || (!row.confirmed && (!row.enabled || !hasSource)),
          onChange: confirmed => onChange(row.channel, confirmed ? { confirmed } : { confirmed, allowCloud: false }) }),
        h(Toggle, { label: t('audioConsent'), accessibleLabel: `${label} · ${t('audioConsent')}`, checked: row.allowCloud,
          describedBy: windowSelected ? windowConsentScopeId : undefined,
          disabled: disabled || (!row.allowCloud && (!row.enabled || !hasSource || (isGame && !row.confirmed))),
          onChange: allowCloud => onChange(row.channel, { allowCloud }) }),
        windowSelected && h('span', { id: windowConsentScopeId, className: 'fgc-note', style: { margin: 0 } }, t('audioWindowConsentScope')),
      )
    }

    /** The shared input look. */
    function inputStyle(disabled) {
      return {
        boxSizing: 'border-box',
        width: '100%',
        maxWidth: '460px',
        padding: '7px 10px',
        fontSize: '13px',
        color: text.primary,
        background: surface.inputBg,
        border: surface.border,
        borderRadius: surface.radius,
        opacity: disabled ? 0.5 : 1,
      }
    }

    /**
     * One labelled number input, for rows that hold several numbers at once.
     * The label sits above the box so a bare digit cannot be mistaken for the
     * neighbouring field's unit (the old inline separators read as one long
     * sentence: "45 分；间隔 30 秒；每 10 分钟最多 15 条").
     */
    function NumberField({ label, min, max, step, value, disabled, onChange }) {
      return h('label', {
        style: {
          display: 'flex', flexDirection: 'column', gap: '4px',
          flex: '1 1 120px', minWidth: '110px',
        },
      },
        h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, label),
        h('input', {
          type: 'number',
          min,
          max,
          step,
          value: String(value),
          disabled,
          onChange: (event) => onChange(Number(event.target.value)),
          style: inputStyle(disabled),
        }))
    }

    /**
     * The three capture-range choices. The third is not a third captureMode: it
     * is captureMode=window plus windowCaptureBackend=wgc, and it stays disabled
     * until the Host probe reports that the helper and the OS support it.
     */
    function ModeSwitch(props) {
      const options = [
        { value: 'screen', label: '全屏' },
        { value: 'window', label: '窗口区域' },
        { value: 'wgc', label: '指定窗口（WGC）', disabled: props.wgcAvailable !== true },
      ]
      return h('div', { role: 'radiogroup', 'aria-label': '采集范围', style: { display: 'inline-flex', gap: '6px', flexWrap: 'wrap' } },
        renderModeButtons(options, props))
    }

    /** The stored pair as one radio value. */
    function captureChoice(values) {
      if (values.captureMode !== 'window') return 'screen'
      return values.windowCaptureBackend === 'wgc' ? 'wgc' : 'window'
    }

    /** The two fields one capture choice means; a save submits them together. */
    function captureChoiceFields(choice) {
      if (choice === 'screen') return { captureMode: 'screen' }
      if (choice === 'wgc') return { captureMode: 'window', windowCaptureBackend: 'wgc' }
      return { captureMode: 'window', windowCaptureBackend: 'bitblt' }
    }

    /** Wake instruction preset: buddy / narrator / custom. */
    function WakePromptPresetSwitch(props) {
      const options = [
        { value: 'buddy', label: '搭子' },
        { value: 'narrator', label: '解说员' },
        { value: 'custom', label: '自定义' },
      ]
      return h('div', { role: 'radiogroup', 'aria-label': '唤醒提示词', style: { display: 'inline-flex', gap: '6px', flexWrap: 'wrap' } },
        renderModeButtons(options, props))
    }

    /** Render one radio per option; split out only to keep the JSX-free tree readable. */
    function renderModeButtons(options, props) {
      return options.map((option) => {
        const active = props.value === option.value
        const unavailable = option.disabled === true
        const disabled = props.disabled || unavailable
        return h('button', {
          key: option.value,
          type: 'button',
          role: 'radio',
          'aria-checked': active,
          'aria-disabled': unavailable ? 'true' : undefined,
          disabled,
          onClick: () => props.onChange(option.value),
          style: {
            padding: '7px 16px',
            fontSize: '13px',
            cursor: disabled ? 'not-allowed' : 'pointer',
            color: text.primary,
            fontWeight: active ? 600 : 400,
            background: active ? 'var(--dsw-alias-button-ghost-active-fill)' : 'transparent',
            border: active ? '1px solid var(--dsw-alias-button-ghost-active-border)' : surface.border,
            borderRadius: surface.radius,
            opacity: disabled ? 0.5 : 1,
          },
        }, option.label)
      })
    }

    /** Retention tiers, in button order. 'custom' exposes the four raw numbers. */
    const RETENTION_OPTIONS = [
      { value: '15m', label: '15 分钟' },
      { value: '30m', label: '30 分钟' },
      { value: '60m', label: '60 分钟' },
      { value: 'custom', label: '自定义' },
    ]

    /** Coerce a stored value into one of the four tier keys. */
    function retentionPresetValue(value) {
      return RETENTION_OPTIONS.some((option) => option.value === value) ? value : 'custom'
    }

    /** The measured average frame size the Host supplied, or 0 when unknown. */
    function frameBytesForEstimate(data) {
      const bytes = data === null || data === undefined ? NaN : Number(data.frameBytes)
      return Number.isFinite(bytes) && bytes > 0 ? bytes : 0
    }

    /** One pill per ring, filled from the Host's plan for the selected tier. */
    function retentionPlanRow(data, preset) {
      const plan = data !== null && data !== undefined && data.plans && preset !== 'custom' ? data.plans[preset] : null
      if (!plan) {
        return h('div', { style: { fontSize: '12px', color: text.secondary } }, '正在向 Host 取档位参数…')
      }
      return h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
        h(Chip, { text: `磁盘 ${plan.keepFrames} 帧` }),
        h(Chip, { text: `内存 ${plan.frameHistory} 帧` }),
        h(Chip, { text: `事件 ${plan.eventCapacity} 条` }),
        h(Chip, { text: `文字 ${plan.keepTextEvents} 条` }))
    }

    /**
     * "预估磁盘占用 ≈ 370 MB（900 帧 × 414 KB）".
     *
     * Only PNG frames are on disk; the text and event rings live in memory. In
     * custom mode the typed frame count is used, so the number follows the input.
     */
    function estimateRetentionDisk(values, data, frameBytes) {
      const preset = retentionPresetValue(values === undefined || values === null ? undefined : values.retentionPreset)
      const plan = data !== null && data !== undefined && data.plans && preset !== 'custom' ? data.plans[preset] : null
      const frames = preset === 'custom' || plan === null
        ? Math.max(0, Math.round(Number(values && values.keepFrames) || 0))
        : plan.keepFrames
      if (frames <= 0 || frameBytes <= 0) return '正在估算磁盘占用…'
      return `预估磁盘占用 ≈ ${formatBytes(frames * frameBytes)}（${frames} 帧 × ${formatBytes(frameBytes)}）`
    }

    /** 414 KB / 1.4 MB / 1.8 GB — one decimal below 100, whole numbers in between. */
    function formatBytes(bytes) {
      const value = Math.max(0, Number(bytes) || 0)
      if (value < 1024) return `${Math.round(value)} B`
      const kb = value / 1024
      if (kb < 1024) return `${Math.round(kb)} KB`
      const mb = kb / 1024
      if (mb >= 1024) return `${(mb / 1024).toFixed(1)} GB`
      return mb >= 100 ? `${Math.round(mb)} MB` : `${mb.toFixed(1)} MB`
    }

    /** A read-only pill for a computed value. */
    function Chip(props) {
      return h('span', {
        style: {
          padding: '3px 9px',
          fontSize: '12px',
          color: text.primary,
          background: surface.buttonBg,
          border: surface.border,
          borderRadius: '999px',
        },
      }, props.text)
    }

    /**
     * The form itself, shared by every entry point.
     *
     * @param props - `snapshot` (Host config snapshot) and `mutate` (Host write queue).
     */
    function ConfigFields(props) {
      const t = props.t ?? fallbackTranslate
      const silentReviewHintId = React.useId ? React.useId() : 'fgc-silent-review-hint'
      const ocrQualityHintId = React.useId ? React.useId() : 'fgc-ocr-quality-hint'
      const ocrXiaomiHintId = React.useId ? React.useId() : 'fgc-ocr-xiaomi-hint'
      const ocrFlashHintId = React.useId ? React.useId() : 'fgc-ocr-flash-hint'
      const asrDeepSeekHintId = React.useId ? React.useId() : 'fgc-asr-deepseek-hint'
      const asrQwenCloudHintId = React.useId ? React.useId() : 'fgc-asr-qwen-cloud-hint'
      const goToEnvironmentCheck = () => setLocation({ page: '环境自检', query: '', target: '检查当前环境' })
      const snapshot = props.snapshot
      const revision = snapshot ? snapshot.revision : undefined
      const values = snapshot && snapshot.status === 'ready' && snapshot.value ? snapshot.value : undefined

      // Edits are kept as a sparse overlay on the accepted values. That removes
      // any need to sync a draft through an effect: a Host revision change simply
      // rebuilds the base, and a successful save clears the overlay.
      const [edits, setEdits] = React.useState({})
      const [location, setLocation] = React.useState({ page: '常用设置', query: '', target: '' })
      const [state, setState] = React.useState({ phase: 'idle', message: '' })
      // 千问云 Key 不经过插件配置：输入值只 POST 给 Host，由 Host 写进 DSH
      // 凭据库。这里仅保留页面上的临时输入与最近一次写入结果。
      const [qwenKeyInput, setQwenKeyInput] = React.useState('')
      const [qwenKeyState, setQwenKeyState] = React.useState(null)
      const [qwenKeyBusy, setQwenKeyBusy] = React.useState(false)
      // `wgc` is the Host's capability probe for the third capture choice: the
      // page must never offer it on a guess. Absent/unavailable keeps today's
      // two working options and shows the probe's reason.
      const [targets, setTargets] = React.useState({ status: 'loading', windows: [], error: '', wgc: null })
      const [refreshTick, setRefreshTick] = React.useState(0)
      const [audioDevices, setAudioDevices] = React.useState({ status: 'loading', loopback: [], input: [], error: '', routing: null })
      const [audioTick, setAudioTick] = React.useState(0)
      const [memoryOpen, setMemoryOpen] = React.useState({ status: 'idle', path: '', error: '' })
      const [retention, setRetention] = React.useState({ status: 'loading', data: null, error: '' })
      const [wakePreview, setWakePreview] = React.useState({ status: 'loading', text: '', error: '' })
      // The persisted empty engine means off; keep the last choice in this form
      // so toggling back on (even after saving off) restores it.
      const lastAsrEngine = React.useRef('faster-whisper')
      const lastOcrEngine = React.useRef('rapidocr')
      const base = React.useMemo(
        () => (values === undefined ? null : buildDraft(values).values),
        [values, revision],
      )

      // Audio inputs: the Host proxies the sidecar's device enumeration.
      React.useEffect(() => {
        let live = true
        setAudioDevices((previous) => ({ ...previous, status: 'loading' }))
        fetch('/dsh-game-companion/audio-devices', { credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => {
            if (!live) return
            setAudioDevices({
              status: 'ready',
              loopback: Array.isArray(data.loopback) ? data.loopback : [],
              input: Array.isArray(data.input) ? data.input : [],
              error: typeof data.error === 'string' ? data.error : '',
              // This is a Host plan derived from saved settings, not a live meter.
              routing: data && data.routing ? data.routing : null,
            })
          })
          .catch((error) => {
            if (!live) return
            setAudioDevices({
              status: 'error', loopback: [], input: [],
              error: error && error.message ? error.message : String(error),
            })
          })
        return () => { live = false }
      }, [audioTick])

      // The Host serves the live window list over a loopback-only exact route;
      // the dropdowns are useless without it, so a failure is surfaced inline.
      React.useEffect(() => {
        let live = true
        setTargets((previous) => ({ ...previous, status: 'loading' }))
        fetch('/dsh-game-companion/targets', { credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => {
            if (!live) return
            setTargets({
              status: 'ready',
              windows: Array.isArray(data.windows) ? data.windows : [],
              error: typeof data.error === 'string' ? data.error : '',
              wgc: data && typeof data.wgc === 'object' && data.wgc !== null ? data.wgc : null,
            })
          })
          .catch((error) => {
            if (!live) return
            // Keep the last probe result: a failed refresh must not pretend the
            // backend disappeared, only that the window list is stale.
            setTargets((previous) => ({
              status: 'error',
              windows: [],
              error: error && error.message ? error.message : String(error),
              wgc: previous.wgc,
            }))
          })
        return () => { live = false }
      }, [refreshTick])

      // Retention tiers: the Host owns the cadence → ring-size maths, so the page
      // asks instead of duplicating constants (and it supplies the measured
      // average frame size used for the disk estimate).
      React.useEffect(() => {
        let live = true
        setRetention((previous) => ({ ...previous, status: 'loading' }))
        fetch('/dsh-game-companion/retention', { credentials: 'same-origin' })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => {
            if (!live) return
            setRetention({ status: 'ready', data, error: typeof data.error === 'string' ? data.error : '' })
          })
          .catch((error) => {
            if (!live) return
            setRetention({
              status: 'error',
              data: null,
              error: error && error.message ? error.message : String(error),
            })
          })
        return () => { live = false }
        // One fetch is enough: the response already carries all three tiers and
        // the custom basis, so switching buttons never waits on the network.
      }, [])

      // The wake instruction preview. It is derived by the Host (preset body +
      // entity check), so it cannot ride in the settings snapshot; the page asks
      // the Host for the draft it is about to save instead of keeping a copy that
      // drifts. A 1200-char custom prompt rules out a query string.
      const previewValues = { ...(values || {}), ...(edits || {}) }
      const previewPresetRaw = previewValues.wakePromptPreset
      const previewPreset = ['buddy', 'narrator', 'custom'].includes(previewPresetRaw)
        ? previewPresetRaw
        : (previewValues.useCustomWakePrompt === true ? 'custom' : 'buddy')
      const previewCustom = String(previewValues.wakePrompt || '')
      React.useEffect(() => {
        let live = true
        setWakePreview((previous) => ({ ...previous, status: 'loading' }))
        fetch('/dsh-game-companion/wake-prompt', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ preset: previewPreset, custom: previewCustom }),
        })
          .then((response) => (response.ok ? response.json() : Promise.reject(new Error(`HTTP ${response.status}`))))
          .then((data) => {
            if (!live) return
            setWakePreview({ status: 'ready', text: String(data.effective || ''), error: '' })
          })
          .catch((error) => {
            if (!live) return
            setWakePreview({
              status: 'error',
              text: '',
              error: error && error.message ? error.message : String(error),
            })
          })
        return () => { live = false }
      }, [previewPreset, previewCustom])

      if (!snapshot) return h('p', { style: { fontSize: '13px', color: text.secondary } }, '没有可用的配置表单。')
      if (snapshot.status === 'unavailable') {
        return h('p', { style: { fontSize: '13px', color: text.secondary } },
          '当前 Host 没有暴露这个插件的配置命名空间，请确认插件已启用（插件 → 肥鱼实况 → 开关）。')
      }
      if (values === undefined || base === null) {
        return h('p', { style: { fontSize: '13px', color: text.secondary } }, '正在读取配置…')
      }

      const current = { ...base, ...edits }
      const titles = titleOptions(targets.windows)
      const processes = processOptions(targets.windows)
      const writable = snapshot.writable !== false
      const disabled = !writable || state.phase === 'saving'
      const windowMode = current.captureMode === 'window'
      const capture = captureChoice(current)
      const previewTarget = {
        windowTitle: String(current.windowTitle || ''), processName: String(current.processName || ''),
        windowCaptureBackend: current.windowCaptureBackend === 'wgc' ? 'wgc' : 'bitblt',
        captureRect: String(current.captureRect || ''), autoVideoBox: current.autoVideoBox === true,
      }
      const previewUnsaved = base.captureMode !== current.captureMode || Object.keys(previewTarget).some(key => !sameField(key, current[key], base[key]))
      const wgc = targets.wgc && typeof targets.wgc === 'object' ? targets.wgc : null
      const wgcAvailable = wgc !== null && wgc.available === true
      const wgcReason = wgc === null
        ? '尚未读取到窗口采集组件状态，暂时不可选。'
        : (String(wgc.reason || '') || '窗口采集组件不可用')
      const dirty = isDirty(current, base)
      const draft = { values: current }
      const ocrEngine = draft.values.ocrEngine
      const xiaomiOcr = ocrEngine === 'xiaomi-ocr'
      const flashOcr = ocrEngine === 'deepseek-flash'
      const ocrFrameMode = ocrFrameModeValue(draft.values.ocrFrameMode)
      const ocrFrameCloudConsent = draft.values.ocrFrameCloudConsent === true
      // 变化区域只支持本地 RapidOCR（需要按区域裁图并保留坐标）；游戏画面全域
      // 还支持本地小米 OCR（本机模型、慢、仅上下文）和云端 deepseek-flash（需同意）。
      const xiaomiFull = xiaomiOcr && ocrFrameMode === 'full'
      const ocrFrameSupported = ocrEngine === 'rapidocr' || xiaomiFull
        || (flashOcr && ocrFrameMode === 'full' && ocrFrameCloudConsent)
      const ocrFrameFallback = ocrFrameMode !== 'band' && !ocrFrameSupported
      const ocrFrameFallbackText = ocrFrameMode === 'change' && ocrEngine !== 'rapidocr'
        ? '变化区域需要本地 RapidOCR（要按变化区域裁图并保留坐标）；当前引擎会退回字幕条带。'
        : ocrFrameMode !== 'band' && !flashOcr && !xiaomiFull && ocrEngine !== 'rapidocr'
          ? '该模式需要本地 RapidOCR；当前引擎会退回字幕条带。'
          : ocrFrameMode !== 'band' && flashOcr && !ocrFrameCloudConsent
            ? '游戏画面全域走云端时，需要先勾选下方的「允许整帧上云」；未勾选时退回字幕条带。'
            : ''
      const invalidOcrXiaomiPort = !validOcrXiaomiPort(ocrXiaomiPortValue(draft.values.ocrXiaomiPort))
      const asrEngine = draft.values.asrEngine
      const asrEnabled = isAsrEngine(asrEngine)
      const audioConfig = audioRouteDraft(draft.values.audioChannels)
      const audioPending = !sameField('audioChannels', draft.values.audioChannels, base.audioChannels)
      const savedAudio = audioRouteDraft(base.audioChannels)
      const legacyAudio = savedAudio.status === 'empty' && !!String(base.audioSource ?? '').trim()
      const anySavedAudio = legacyAudio || (savedAudio.status === 'saved' && savedAudio.rows.some(row => row.enabled))
      const qwenAsr = asrEngine === 'qwen3-asr'
      const qwenCloudAsr = asrEngine === 'qwen-cloud'
      const rawAsrLanguage = String(draft.values.asrLanguage ?? '')
      const qwenLanguage = rawAsrLanguage.trim() ? rawAsrLanguage : 'auto'
      const hasCustomQwenLanguage = !ASR_QWEN_LANGUAGES.includes(qwenLanguage)
      const confidenceAsr = asrEngine === 'faster-whisper' || asrEngine === 'http-api'
      const hotwordAsr = confidenceAsr || qwenAsr || qwenCloudAsr
      const asrEngineLabel = option => option.labelKey ? t(option.labelKey) : option.label
      const petKind = ['off', 'dsh-pet', 'webhook', 'standalone', 'fish-withu'].includes(draft.values.petBackend)
        ? draft.values.petBackend
        : 'off'
      // HUD facts still use the local budget and queue even with delegation on.
      const isFishWithU = petKind === 'fish-withu'
      const showLocalBubbles = !isFishWithU || draft.values.petDelegateToPet !== true || draft.values.banterMode === 'facts'
      // Reflect the old Fish with U filter without migrating an untouched draft.
      const markedOnly = draft.values.petOnlyMarked !== false || (petKind === 'fish-withu' && draft.values.fishWithURequireTag === true)
      const wakePreset = ['buddy', 'narrator', 'custom'].includes(draft.values.wakePromptPreset)
        ? draft.values.wakePromptPreset
        : (draft.values.useCustomWakePrompt === true ? 'custom' : 'buddy')

      const stage = (patch) => {
        setState({ phase: 'idle', message: '' })
        setEdits(existing => ({ ...existing, ...patch }))
      }
      const update = (key, value) => stage({ [key]: value })
      const updateAudioRoute = (channel, patch) => update('audioChannels', JSON.stringify(audioConfig.rows.map(row => {
        if (row.channel !== channel) return row
        const updated = { ...row, ...patch }
        if (channel !== 'game') delete updated.confirmed
        return updated
      })))
      const disableAudioRoutes = () => update('audioChannels', JSON.stringify(audioConfig.rows.map(row => ({
        ...row, enabled: false, allowCloud: false, ...(row.channel === 'game' ? { confirmed: false } : {}),
      }))))
      // One radio click can move both captureMode and windowCaptureBackend; the
      // pair is staged together so the Host receives it as one save.
      const selectCapture = (choice) => stage(captureChoiceFields(choice))
      const selectPetDelivery = (petOnlyMarked) => stage({
        petOnlyMarked,
        ...(draft.values.fishWithURequireTag === true ? { fishWithURequireTag: false } : {}),
      })

      // The page is a browser surface: it cannot open a folder itself. The Host
      // creates the space on demand and reveals it in Explorer, then reports the
      // resolved path so the player can see which space they are looking at.
      const openMemoryFolder = (root = false) => {
        setMemoryOpen({ status: 'busy', path: '', error: '' })
        fetch('/dsh-game-companion/open-memory' + (root ? '?root=1' : ''), { method: 'POST', credentials: 'same-origin' })
          .then(async (response) => {
            const data = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(data.error || ('HTTP ' + response.status))
            return data
          })
          .then((data) => setMemoryOpen({ status: 'done', path: String(data.path || ''), error: '' }))
          .catch((error) => setMemoryOpen({
            status: 'error',
            path: '',
            error: error && error.message ? error.message : String(error),
          }))
      }

      // 千问云 Key：值只交给 Host 写进 DSH 凭据库，不进入插件配置草稿，也不参
      // 与普通「保存」。页面只显示来源（凭据库 / 环境变量 / 旧版明文）。
      const qwenKeySnapshot = {
        configured: values?.asrQwenCloudKeySet === true,
        stored: values?.asrQwenCloudKeyStored === true,
        source: String(values?.asrQwenCloudKeySource || ''),
      }
      const qwenKeyStatus = qwenKeyState === null ? qwenKeySnapshot : qwenKeyState
      const qwenKeyRef = String(values?.asrQwenCloudKeyRef || 'DASHSCOPE_API_KEY')
      const postQwenKey = async (body) => {
        const response = await fetch('/dsh-game-companion/qwen-key', {
          method: 'POST',
          credentials: 'same-origin',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(body),
        })
        const data = await response.json().catch(() => ({}))
        if (!response.ok || data.ok !== true) throw new Error(data.error || ('HTTP ' + response.status))
        return data
      }
      const saveQwenCloudKey = async () => {
        const key = String(qwenKeyInput || '').trim()
        if (key === '') {
          setState({ phase: 'error', message: '先粘贴千问云 API Key 再保存。' })
          return
        }
        setQwenKeyBusy(true)
        try {
          const data = await postQwenKey({ action: 'save', key })
          setQwenKeyInput('')
          setQwenKeyState({ configured: data.configured === true, stored: data.source === 'file', source: String(data.source || '') })
          setState({ phase: 'saved', message: '已保存到 DSH 凭据库。' + (data.plaintextCleared ? '已清除旧版插件配置里的明文 Key。' : '') })
        } catch (error) {
          setState({ phase: 'error', message: '保存失败：' + (error && error.message ? error.message : String(error)) })
        } finally {
          setQwenKeyBusy(false)
        }
      }
      const clearQwenCloudKey = async () => {
        setQwenKeyBusy(true)
        try {
          const data = await postQwenKey({ action: 'clear' })
          setQwenKeyState({ configured: data.configured === true, stored: false, source: String(data.source || '') })
          setState({ phase: 'saved', message: data.configured ? '已清除已保存的 Key；环境变量仍在生效。' : '已清除已保存的千问云 API Key。' })
        } catch (error) {
          setState({ phase: 'error', message: '清除失败：' + (error && error.message ? error.message : String(error)) })
        } finally {
          setQwenKeyBusy(false)
        }
      }

      const save = async () => {
        if (xiaomiOcr && invalidOcrXiaomiPort) {
          setLocation({ page: '画面与字幕', query: '', target: 'ocrXiaomiPort' })
          setState({ phase: 'error', message: t('ocrXiaomiInvalidPort') })
          return
        }
        const ops = diffOps(draft.values, base)
        if (ops.length === 0) {
          setState({ phase: 'idle', message: '没有需要保存的修改。' })
          return
        }
        if (windowMode
          && String(draft.values.processName || '').trim() === ''
          && String(draft.values.windowTitle || '').trim() === '') {
          setLocation({ page: '画面与字幕', query: '', target: '窗口目标' })
          setState({ phase: 'error', message: '窗口模式至少需要填「窗口标题」或「进程名」其中之一。' })
          return
        }
        setState({ phase: 'saving', message: '正在保存…' })
        try {
          const accepted = await props.mutate(ops)
          if (accepted) {
            setEdits({})
            if (ops.some(op => ['audioChannels', 'captureMode', 'processName', 'windowTitle'].includes(op.path[0]))) setAudioTick(tick => tick + 1)
            const delayed = []
            if (ocrEngine !== 'off' && (flashOcr || (base.ocrEngine !== 'deepseek-flash' && (xiaomiOcr || base.ocrEngine === 'xiaomi-ocr')))
              && ops.some(op => op.path[0] === 'ocrEngine')) delayed.push(t('ocrEngine'))
            if (xiaomiOcr && ops.some(op => op.path[0] === 'ocrXiaomiPort')) delayed.push(t('ocrXiaomiPort'))
            if (ocrEngine === 'rapidocr' && ops.some(op => op.path[0] === 'ocrQuality')) delayed.push(t('ocrQuality'))
            if (ops.some(op => op.path[0] === 'asrEngine')) delayed.push('转写引擎')
            if (ops.some(op => ['asrQwenDevice', 'asrQwenModelPath', 'asrQwenPython'].includes(op.path[0]))) delayed.push(t('asrQwenRestart'))
            if (ops.some(op => ['eventCapacity', 'retentionPreset'].includes(op.path[0]))) delayed.push('事件队列容量')
            const stoppedCloud = ((base.asrEngine === 'deepseek-asr' || base.asrEngine === 'qwen-cloud')
                && asrEngine !== base.asrEngine)
              || (base.ocrEngine === 'deepseek-flash' && ocrEngine !== 'deepseek-flash')
            const message = delayed.length ? `已保存，${delayed.join('、')}在下次开启盯屏时生效。` : '已保存。'
            setState({ phase: 'saved', message: message + (stoppedCloud ? '已停止为切离的云端引擎上传新素材。' : '') })
          } else {
            setState({ phase: 'error', message: 'Host 拒绝了这次修改（配置可能被更高层覆盖，或版本冲突），请重试。' })
          }
        } catch (error) {
          setState({ phase: 'error', message: `保存失败：${error && error.message ? error.message : String(error)}` })
        }
      }

      const revert = () => {
        setEdits({})
        setState({ phase: 'idle', message: '' })
      }

      const statusColor = state.phase === 'error' ? text.danger : state.phase === 'saved' ? text.success : text.secondary

      const sourceTitle = titles.find(option => option.value === previewTarget.windowTitle)?.title || previewTarget.windowTitle
      const sourceName = [sourceTitle, previewTarget.processName].filter(Boolean).join(' · ') || '尚未选择窗口'
      const sourceModeLabel = capture === 'wgc' ? '指定窗口（WGC）' : '窗口区域'
      const sourceSummary = windowMode ? `${sourceModeLabel} · ${sourceName}` : '全屏'
      const sourceChanged = ['captureMode', 'windowCaptureBackend', 'windowTitle', 'processName'].some(key => !sameField(key, current[key], base[key]))
      const fields = [
        h(Row, { label: '当前采集来源' },
          h('div', { className: 'fgc-region-bar' },
            h('span', { style: { fontSize: '13px', overflowWrap: 'anywhere' } }, sourceSummary),
            sourceChanged && h('small', { style: { color: text.secondary } }, '未保存'),
            h('button', { type: 'button', className: 'fgc-region-button',
              onClick: () => setLocation({ page: '画面与字幕', query: '', target: '采集范围' }),
            }, '更改来源'))),
        h(Row, { label: '采集范围', hint: '全屏抓所有显示器拼成的桌面；窗口区域用 GDI BitBlt 抓一个窗口，被挡住就拍不到；指定窗口（WGC）按窗口句柄向系统合成器取帧，被挡住也能看到，依赖 PowerShell 宿主脚本与投影 DLL。' },
          h('div', null,
            h(ModeSwitch, { value: capture, wgcAvailable, disabled, onChange: selectCapture }),
            wgcAvailable
              ? null
              : h('div', { role: 'note', style: { marginTop: '6px', fontSize: '12px', lineHeight: '1.5', color: text.secondary } },
                '指定窗口（WGC）不可选：' + wgcReason))),

        windowMode
          ? h(Row, { label: '窗口目标', hint: '窗口区域和指定窗口（WGC）共用这里：标题和进程**任选其一**就够了；两个都填是「且」关系（更严格，但标题一变就锁不上）。标题支持正则，进程是 exe 名。' },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
              h('span', { className: 'fgc-note', style: { margin: 0 } }, '按窗口标题或进程名选择目标，两项都填时须同时匹配。'),
              h(TargetPicker, {
                label: '窗口标题',
                value: String(draft.values.windowTitle || ''),
                options: titles,
                disabled,
                placeholder: '窗口标题（可选，可填正则）',
                onChange: (value) => update('windowTitle', value),
              }),
              h('details', null,
                h('summary', { style: { fontSize: '13px', cursor: 'pointer' } }, draft.values.processName ? '进程名 · ' + draft.values.processName : '按进程名匹配'),
                h(TargetPicker, {
                  label: '进程名',
                  value: String(draft.values.processName || ''),
                  options: processes,
                  disabled,
                  placeholder: '进程名（可选），例如 game.exe',
                  onChange: (value) => update('processName', value),
                })),
              h(WindowPreview, {
                key: JSON.stringify(previewTarget), target: previewTarget, unsaved: previewUnsaved, disabled,
                onCrop: value => update('captureRect', value),
                refreshControls: [h('button', {
                  key: 'refresh', type: 'button',
                  onClick: () => setRefreshTick((tick) => tick + 1),
                  disabled: targets.status === 'loading',
                  style: {
                    padding: '5px 12px',
                    fontSize: '12px',
                    color: text.primary,
                    background: surface.buttonBg,
                    border: surface.border,
                    borderRadius: surface.radius,
                    cursor: targets.status === 'loading' ? 'wait' : 'pointer',
                  },
                }, targets.status === 'loading' ? '读取中…' : '刷新窗口'),
                h('span', { key: 'count', style: { fontSize: '12px', color: targets.status === 'error' ? text.danger : text.secondary } },
                  targets.status === 'error' ? '读取失败' : `${targets.windows.length} 个窗口`)],
              }),
            ))
          : null,

        windowMode ? h(Row, { label: '播放器裁剪', hint: '可以在完整窗口截图上框选播放器。开启自动跟踪后，连续两次识别到同一播放器就采用它的位置；模型模式则由模型看唤醒图自己判断并写入，两种写入者互斥。' },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
            h('div', { style: { display: 'flex', gap: '6px', flexWrap: 'wrap' } },
              ...[['off', '不裁剪'], ['heuristic', '自动跟踪播放器'], ['model', '模型判断']].map(([value, label]) =>
                h('button', {
                  key: value,
                  type: 'button',
                  disabled,
                  onClick: () => { if (!disabled) { update('videoBoxSource', value); update('autoVideoBox', value === 'heuristic') } },
                  style: {
                    padding: '5px 12px', fontSize: '12px', cursor: disabled ? 'default' : 'pointer',
                    borderRadius: surface.radius, border: surface.border,
                    color: (draft.values.videoBoxSource || (draft.values.autoVideoBox ? 'heuristic' : 'off')) === value ? text.primary : text.secondary,
                    background: (draft.values.videoBoxSource || (draft.values.autoVideoBox ? 'heuristic' : 'off')) === value ? surface.buttonBg : 'transparent',
                  },
                }, label))),
            (draft.values.videoBoxSource || (draft.values.autoVideoBox ? 'heuristic' : 'off')) === 'heuristic' ? h('input', {
              type: 'number', min: 5, max: 120, step: 1, disabled,
              'aria-label': '播放器检测间隔（秒）',
              value: String(draft.values.videoBoxIntervalSec ?? 10),
              onChange: (event) => update('videoBoxIntervalSec', Number(event.target.value)),
              style: inputStyle(disabled),
            }) : null,
            (draft.values.videoBoxSource || (draft.values.autoVideoBox ? 'heuristic' : 'off')) === 'model'
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                h('p', { className: 'fgc-region-note' }, '模型在带图唤醒时用 game_capture_rect 写入 0–1 比例；写入受预算、面积、宽高比和抖动约束，写完会被下一张采样帧复核，不一致自动回滚。'),
                h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                  h('input', {
                    type: 'number', min: 1, max: 10, step: 1, 'aria-label': '每 10 分钟最多写入几次', disabled,
                    value: String(draft.values.captureRectModelMaxPer10Min ?? 3),
                    onChange: (event) => update('captureRectModelMaxPer10Min', Number(event.target.value)),
                    style: inputStyle(disabled),
                  }),
                  h('input', {
                    type: 'number', min: 0.5, max: 0.99, step: 0.01, 'aria-label': '抖动阈值 IoU', disabled,
                    value: String(draft.values.captureRectModelMinIoU ?? 0.85),
                    onChange: (event) => update('captureRectModelMinIoU', Number(event.target.value)),
                    style: inputStyle(disabled),
                  }),
                  h('input', {
                    type: 'number', min: 0, max: 600, step: 10, 'aria-label': '写完后 heuristic 暂停秒数', disabled,
                    value: String(draft.values.captureRectModelHoldSec ?? 300),
                    onChange: (event) => update('captureRectModelHoldSec', Number(event.target.value)),
                    style: inputStyle(disabled),
                  }),
                  h('input', {
                    type: 'number', min: 0, max: 60, step: 5, 'aria-label': '写入后复核等待秒数', disabled,
                    value: String(draft.values.captureRectModelVerifySec ?? 15),
                    onChange: (event) => update('captureRectModelVerifySec', Number(event.target.value)),
                    style: inputStyle(disabled),
                  })),
                h(Toggle, {
                  label: '允许模型清空裁剪',
                  checked: draft.values.captureRectModelAllowClear !== false,
                  disabled,
                  onChange: (on) => update('captureRectModelAllowClear', on),
                }))
              : null,
            h(RegionPicker, {
              label: '手动裁剪区域', showLabel: true, value: draft.values.captureRect || '', disabled,
              referenceHint: '请使用完整窗口内容的截图，包含播放器周围的区域。框住要保留的画面。',
              onChange: value => update('captureRect', value),
            }))) : null,

        h(Row, { label: '采样间隔（毫秒）', hint: '多久采样一次，最小 500。实际间隔还要叠加每次截图约 0.1 秒的耗时。' },
          h('input', {
            type: 'number',
            min: 500,
            max: 60000,
            step: 100,
            value: String(draft.values.intervalMs ?? ''),
            disabled,
            onChange: (event) => update('intervalMs', Number(event.target.value)),
            style: inputStyle(disabled),
          })),

        h(Row, { label: '存帧最小间隔（毫秒）', hint: '两次存帧/变化事件之间至少隔多久，默认 3000。它把存帧率限在约每分钟 20 张：实测存帧间隔中位 3.3 秒就是它。想更密就调低（0 = 不限），代价是存图更多、CPU 更高；它只限制“处理”的频率，不影响抓帧速度。' },
          h('input', {
            type: 'number',
            min: 0,
            max: 600000,
            step: 100,
            value: String(draft.values.minGapMs ?? 3000),
            disabled,
            onChange: (event) => update('minGapMs', Number(event.target.value)),
            style: inputStyle(disabled),
          })),

        h(Row, { label: '变化阈值（%）', hint: '画面变化的格子比例超过该值才保存一帧；调低更灵敏但存图更多，默认 3%。' },
          h('input', {
            type: 'number',
            min: 0.1,
            max: 100,
            step: 0.1,
            value: String(toPercent(draft.values.changeThreshold)),
            disabled,
            onChange: (event) => update('changeThreshold', fromPercent(Number(event.target.value))),
            style: inputStyle(disabled),
          })),

        h(Row, { label: '局部突变也唤醒', hint: '除了整体比例，某个 3×2 小块突然变了也算一次事件（小对话框、道具出现）。整行字幕改写不算。' },
          h(Toggle, { label: '局部块判据', checked: draft.values.changeLocalCut !== false, disabled, onChange: (on) => update('changeLocalCut', on) })),

        h(Row, { label: '面积变化也唤醒', hint: '分散但覆盖面够大的变化（约 4% 格子）也算事件；动画多的游戏会更吵，介意就关。' },
          h(Toggle, { label: '面积判据', checked: draft.values.changeAreaCut !== false, disabled, onChange: (on) => update('changeAreaCut', on) })),

        h(Row, { label: '小 VLM 描述', hint: '设计用途是在画面有变化、OCR 没读到文字时，用本地视觉模型生成一句画面描述。' },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '460px' } },
            h('p', { className: 'fgc-region-note' }, '通过本机 Ollama 为缺少文字的画面补一句描述，需要 Ollama 正在运行且已下载所选模型。'),
            h(Toggle, { label: '启用小 VLM', checked: draft.values.visionVlm === true, disabled, onChange: (on) => update('visionVlm', on) }),
            draft.values.visionVlm === true
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                h('label', { className: 'fgc-region-field' }, 'Ollama 视觉模型',
                  h('input', {
                    type: 'text', placeholder: 'qwen3.5:0.8b', list: 'fgc-vision-models',
                    value: String(draft.values.visionVlmModel || ''), disabled,
                    onChange: (event) => update('visionVlmModel', event.target.value),
                    style: inputStyle(disabled),
                  }),
                  h('datalist', { id: 'fgc-vision-models' },
                    h('option', { value: 'qwen3.5:0.8b' }),
                    h('option', { value: 'qwen3-vl:2b-instruct' }))),
                h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
                  h('label', { className: 'fgc-region-field', style: { flex: '1 1 150px' } }, '每 10 分钟最多描述几次',
                    h('input', {
                      type: 'number', min: 1, max: 60, step: 1, disabled,
                      value: String(draft.values.visionVlmMaxPer10Min ?? 6),
                      onChange: (event) => update('visionVlmMaxPer10Min', Number(event.target.value)),
                      style: inputStyle(disabled),
                    })),
                  h('label', { className: 'fgc-region-field', style: { flex: '1 1 150px' } }, 'Ollama 端口',
                    h('input', {
                      type: 'number', min: 1024, max: 65535, step: 1, disabled,
                      value: String(draft.values.visionVlmPort === 8768 ? 11434 : draft.values.visionVlmPort ?? 11434),
                      onChange: (event) => update('visionVlmPort', Number(event.target.value)),
                      style: inputStyle(disabled),
                    }))))
              : h('p', { className: 'fgc-region-note' }, '开启「启用小 VLM」后，这里才需要填模型、端口和调用上限；主动唤醒与巡场两项也会随之出现。'))),

        // 小 VLM 关着时这一行整行不渲染：控件留着只会让人以为它在工作。
        draft.values.visionVlm === true ? h(Row, { label: '小 VLM 主动唤醒', hint: '只在一个时刻叫醒模型：画面主体被破坏（断头、爆裂、撕裂）。唤醒会带上那一下的帧，之后几秒里压掉普通画面唤醒，同一件事只说一遍。' },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '460px' } },
            h(Toggle, {
              label: '主体被破坏时主动唤醒',
              checked: draft.values.visionSalient === true,
              disabled,
              onChange: (on) => update('visionSalient', on),
            }),
            h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
              h('label', { className: 'fgc-region-field', style: { flex: '1 1 130px' } }, '每 10 分钟最多叫几次',
                h('input', {
                  type: 'number', min: 1, max: 60, step: 1, disabled,
                  value: String(draft.values.visionSalientMaxPer10Min ?? 12),
                  onChange: (event) => update('visionSalientMaxPer10Min', Number(event.target.value)),
                  style: inputStyle(disabled),
                })),
              h('label', { className: 'fgc-region-field', style: { flex: '1 1 130px' } }, '两次之间至少间隔（秒）',
                h('input', {
                  type: 'number', min: 2, max: 120, step: 1, disabled,
                  value: String(draft.values.visionSalientGapSec ?? 8),
                  onChange: (event) => update('visionSalientGapSec', Number(event.target.value)),
                  style: inputStyle(disabled),
                })),
              h('label', { className: 'fgc-region-field', style: { flex: '1 1 130px' } }, '叫过之后压住普通唤醒（秒）',
                h('input', {
                  type: 'number', min: 0, max: 60, step: 1, disabled,
                  value: String(draft.values.visionSalientHoldSec ?? 6),
                  onChange: (event) => update('visionSalientHoldSec', Number(event.target.value)),
                  style: inputStyle(disabled),
                }))))) : null,
        draft.values.visionVlm === true ? h(Row, { label: '小 VLM 巡场', hint: '按间隔看一眼最新画面，读到的描述只作补充，绝不自己叫醒模型：不进线索、不进记忆。带图唤醒后先静默几秒，免得重看同一帧。' },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '460px' } },
            h(Toggle, {
              label: '定时分析最新采样画面',
              checked: draft.values.visionAmbient === true,
              disabled,
              onChange: (on) => update('visionAmbient', on),
            }),
            h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
              h('label', { className: 'fgc-region-field', style: { flex: '1 1 130px' } }, '每隔多久看一次（秒）',
                h('input', {
                  type: 'number', min: 10, max: 300, step: 5, disabled,
                  value: String(draft.values.visionAmbientSec ?? 30),
                  onChange: (event) => update('visionAmbientSec', Number(event.target.value)),
                  style: inputStyle(disabled),
                })),
              h('label', { className: 'fgc-region-field', style: { flex: '1 1 130px' } }, '刚唤醒过后安静（秒）',
                h('input', {
                  type: 'number', min: 0, max: 120, step: 1, disabled,
                  value: String(draft.values.visionAmbientAfterWakeSec ?? 6),
                  onChange: (event) => update('visionAmbientAfterWakeSec', Number(event.target.value)),
                  style: inputStyle(disabled),
                })),
              h('label', { className: 'fgc-region-field', style: { flex: '1 1 130px' } }, '每 10 分钟最多看几次',
                h('input', {
                  type: 'number', min: 1, max: 120, step: 1, disabled,
                  value: String(draft.values.visionAmbientMaxPer10Min ?? 20),
                  onChange: (event) => update('visionAmbientMaxPer10Min', Number(event.target.value)),
                  style: inputStyle(disabled),
                }))))) : null,
        h(Row, { label: '血腥/闪光快通道', hint: '常规阈值是「整屏 3% 才存帧」，断头这种局部镜头经常够不上。开启后一块地方突然变深红、或整块白光闪过就先存帧——只留证据，不叫醒。' },
          h(Toggle, {
            label: '低门槛保留血腥/闪光帧',
            checked: draft.values.goreFastChannel === true,
            disabled,
            onChange: (on) => update('goreFastChannel', on),
          })),
        // 两条影子支路（2026-12-11 计划）：默认关。影子档只写决策日志，
        // 既不唤醒也不占提醒配额；辅助档只允许附加到已经要发的那一条。
        h(Row, { label: '动作描述总开关', hint: '一键打开：候选切到辅助、描述切到影子（只记录不注入唤醒）；关闭则两条都关。细档位之后可单独改。' },
          h(Toggle, {
            label: '开启动作描述（候选辅助 + 描述影子）',
            checked: draft.values.actionMode !== 'off' || draft.values.actionCaption !== 'off',
            disabled,
            onChange: (on) => { if (on) { update('actionMode', 'assist'); update('actionCaption', 'shadow') } else { update('actionMode', 'off'); update('actionCaption', 'off'); update('actionRetainDebugFrames', false) } },
          })),
        (draft.values.actionMode !== 'off' || draft.values.actionCaption !== 'off') ? h(Row, { label: '动作候选支路（实验）', hint: '在「画面变了」之外再补一条「像不像一个动作」：连续低清帧 + 同位置前后帧对照。关闭时不起进程、不申请任何帧。' },
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 150px' } }, '档位',
              h('select', {
                value: ['shadow', 'assist'].includes(draft.values.actionMode) ? draft.values.actionMode : 'off',
                disabled,
                onChange: (event) => update('actionMode', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'off', label: '关闭' },
                { value: 'shadow', label: '影子（只记日志）' },
                { value: 'assist', label: '辅助（附加到已有提醒）' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 150px' } }, '模型',
              h('select', {
                value: ['movinet_a0', 'movinet_a2'].includes(draft.values.actionModel) ? draft.values.actionModel : 'baseline',
                disabled,
                onChange: (event) => update('actionModel', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'baseline', label: '无模型基线（局部差分）' },
                { value: 'movinet_a0', label: 'MoViNet-A0（流式）' },
                { value: 'movinet_a2', label: 'MoViNet-A2（流式）' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 110px' } }, '每秒帧数',
              h('input', {
                type: 'number', min: 1, max: 10, step: 1, disabled,
                value: String(draft.values.actionFps ?? 5),
                onChange: (event) => update('actionFps', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '窗长（毫秒）',
              h('input', {
                type: 'number', min: 2000, max: 6000, step: 500, disabled,
                value: String(draft.values.actionWindowMs ?? 3000),
                onChange: (event) => update('actionWindowMs', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '步长（毫秒）',
              h('input', {
                type: 'number', min: 500, max: 2000, step: 100, disabled,
                value: String(draft.values.actionStrideMs ?? 1000),
                onChange: (event) => update('actionStrideMs', Number(event.target.value)),
                style: inputStyle(disabled),
              })))) : null,
        (draft.values.actionMode !== 'off' || draft.values.actionCaption !== 'off') ? h(Row, { label: '动作调试帧', hint: '仅 WGC + 动作支路开启时生效。保留最近 30 秒（最多 152 张）低清 JPEG；停止盯屏后留存 10 分钟，再由下次盯屏自动清理。可能包含窗口内容，请只在本机短时调试使用。' },
          h(Toggle, {
            label: '保留最近 30 秒低清帧用于核验',
            checked: draft.values.actionRetainDebugFrames === true,
            disabled,
            onChange: (on) => update('actionRetainDebugFrames', on),
          })) : null,
        (draft.values.actionMode !== 'off' || draft.values.actionCaption !== 'off') ? h(Row, { label: '动作描述支路（实验）', hint: '把动作候选里「人物在做什么」写成一句话：本地档画面不出本机。只产出观察、不决定要不要说——影子档只进事件时间线，开启档把最近两条注入唤醒，由大模型自己决定说不说。云端档会把拼好的条带发往第三方，图像会离开本机，必须显式同意，且只发条带、绝不发原始帧或整屏。' },
          draft.values.actionMode === 'assist' ? null : h('div', { style: { fontSize: '12px', color: '#8a8f98' } }, '先把上面候选支路切到「辅助」，再设置描述。'),
          draft.values.actionMode === 'assist' ? h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 140px' } }, '档位',
              h('select', {
                value: ['shadow', 'on'].includes(draft.values.actionCaption) ? draft.values.actionCaption : 'off',
                disabled,
                onChange: (event) => update('actionCaption', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'off', label: '关闭' },
                { value: 'shadow', label: '影子（只记事件，不注入）' },
                { value: 'on', label: '开启（注入唤醒）' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 150px' } }, '描述后端',
              h('select', {
                value: draft.values.actionCaptionBackend === 'cloud' ? 'cloud' : 'local',
                disabled,
                onChange: (event) => update('actionCaptionBackend', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'local', label: '本地 Ollama（画面不出本机）' },
                { value: 'cloud', label: '云端 API（条带会离开本机）' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 170px' } }, '本地模型',
              h('input', {
                type: 'text', disabled,
                value: String(draft.values.actionCaptionModel ?? 'qwen3-vl:2b-instruct'),
                onChange: (event) => update('actionCaptionModel', event.target.value),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 110px' } }, '条带格数（4–8）',
              h('input', {
                type: 'number', min: 4, max: 8, step: 1, disabled,
                value: String(draft.values.actionCaptionStripFrames ?? 8),
                onChange: (event) => update('actionCaptionStripFrames', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '每 10 分钟次数',
              h('input', {
                type: 'number', min: 0, max: 60, step: 1, disabled,
                value: String(draft.values.actionCaptionMaxPer10Min ?? 6),
                onChange: (event) => update('actionCaptionMaxPer10Min', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '超时（毫秒）',
              h('input', {
                type: 'number', min: 1000, max: 60000, step: 1000, disabled,
                value: String(draft.values.actionCaptionTimeoutMs ?? 12000),
                onChange: (event) => update('actionCaptionTimeoutMs', Number(event.target.value)),
                style: inputStyle(disabled),
              }))) : null,
          draft.values.actionMode === 'assist' && draft.values.actionCaptionBackend === 'cloud' ? h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap', marginTop: '8px' } },
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 200px' } }, '云端基址（https）',
              h('input', {
                type: 'text', disabled, placeholder: 'https://api.example.com/v1',
                value: String(draft.values.actionCaptionCloudUrl ?? ''),
                onChange: (event) => update('actionCaptionCloudUrl', event.target.value),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 150px' } }, '云端模型',
              h('input', {
                type: 'text', disabled,
                value: String(draft.values.actionCaptionCloudModel ?? ''),
                onChange: (event) => update('actionCaptionCloudModel', event.target.value),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 170px' } }, 'Key 环境变量名（不存 key）',
              h('input', {
                type: 'text', disabled, placeholder: 'QWEN_API_KEY',
                value: String(draft.values.actionCaptionCloudKeyEnv ?? ''),
                onChange: (event) => update('actionCaptionCloudKeyEnv', event.target.value),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '云端超时（毫秒）',
              h('input', {
                type: 'number', min: 1000, max: 60000, step: 1000, disabled,
                value: String(draft.values.actionCaptionCloudTimeoutMs ?? 15000),
                onChange: (event) => update('actionCaptionCloudTimeoutMs', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '云端每 10 分钟次数',
              h('input', {
                type: 'number', min: 0, max: 60, step: 1, disabled,
                value: String(draft.values.actionCaptionCloudMaxPer10Min ?? 6),
                onChange: (event) => update('actionCaptionCloudMaxPer10Min', Number(event.target.value)),
                style: inputStyle(disabled),
              }))) : null,
          draft.values.actionMode === 'assist' ? h('div', { style: { display: 'flex', gap: '16px', flexWrap: 'wrap', marginTop: '8px' } },
            draft.values.actionCaptionBackend === 'cloud' ? h(Toggle, {
              label: '同意发送（图像会离开本机）',
              checked: draft.values.actionCaptionCloudConsent === true,
              disabled,
              onChange: (on) => update('actionCaptionCloudConsent', on),
            }) : null,
            draft.values.actionCaptionBackend === 'cloud' ? h(Toggle, {
              label: '允许无裁剪发送（整屏模式且未设置裁剪时）',
              checked: draft.values.actionCaptionCloudAllowUncropped === true,
              disabled,
              onChange: (on) => update('actionCaptionCloudAllowUncropped', on),
            }) : null,
            h(Toggle, {
              label: '把描述文本写进日志（仅本机调试）',
              checked: draft.values.actionCaptionLogText === true,
              disabled,
              onChange: (on) => update('actionCaptionLogText', on),
            })) : null) : null,
        h(Row, { label: '音乐描述支路（实验）', hint: '用游戏音频的 48 kHz 旁路判断「有没有可辨的配乐、大致是什么类型」。没完成校准的标签只报听不清，不硬猜曲风；影子档只记分数与时延。' },
          h('div', { style: { display: 'flex', gap: '8px', flexWrap: 'wrap' } },
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 150px' } }, '档位',
              h('select', {
                value: ['shadow', 'assist'].includes(draft.values.musicMode) ? draft.values.musicMode : 'off',
                disabled,
                onChange: (event) => update('musicMode', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'off', label: '关闭' },
                { value: 'shadow', label: '影子（只记日志）' },
                { value: 'assist', label: '辅助（附加到已有提醒）' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 160px' } }, '模型',
              h('select', {
                value: draft.values.musicModel === 'baseline_mfcc' ? 'baseline_mfcc' : 'mert_v1_95m',
                disabled,
                onChange: (event) => update('musicModel', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'mert_v1_95m', label: 'MERT-v1-95M' },
                { value: 'baseline_mfcc', label: 'MFCC 基线（对照）' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '窗长（毫秒）',
              h('input', {
                type: 'number', min: 3000, max: 8000, step: 500, disabled,
                value: String(draft.values.musicWindowMs ?? 5000),
                onChange: (event) => update('musicWindowMs', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '步长（毫秒）',
              h('input', {
                type: 'number', min: 1000, max: 5000, step: 250, disabled,
                value: String(draft.values.musicStrideMs ?? 2500),
                onChange: (event) => update('musicStrideMs', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
            h('label', { className: 'fgc-region-field', style: { flex: '1 1 120px' } }, '报出的最低分',
              h('input', {
                type: 'number', min: 0, max: 1, step: 0.05, disabled,
                value: String(draft.values.musicMinScore ?? 0.55),
                onChange: (event) => update('musicMinScore', Number(event.target.value)),
                style: inputStyle(disabled),
              })))),
        h(Row, { label: '自动裁黑边', hint: '游戏是 4:3、窗口更长时会上下留黑边；开启后保存的截图会裁掉纯黑边条，省一半 image token。' },
          h('label', {
            style: {
              display: 'flex', alignItems: 'center', gap: '8px',
              fontSize: '13px', color: text.primary, cursor: disabled ? 'default' : 'pointer',
            },
          },
            h('input', {
              type: 'checkbox',
              checked: draft.values.autoCrop !== false,
              disabled,
              onChange: (event) => update('autoCrop', event.target.checked),
            }),
            '裁掉纯黑边条',
          )),

        h(Row, { label: '恐怖解谜扩展', hint: '陪看始终可用。开启后额外记录线索、维护谜题表，并按策略让部分陪看提醒让位；关闭后恢复纯陪看。' },
          h(Toggle, {
            label: '开启恐怖解谜扩展',
            checked: (draft.values.gameMode || 'watch') === 'horror-puzzle',
            disabled,
            onChange: (on) => update('gameMode', on ? 'horror-puzzle' : 'watch'),
          })),

        (draft.values.gameMode || 'watch') === 'horror-puzzle'
          ? fieldList(
            h(Row, { label: '游戏 ID', hint: '记忆与线索按它分开存；同一部片二周目换一个新 ID 就不会串档。留空则跟自动推导的记忆空间走。' },
              h('input', {
                type: 'text',
                value: String(draft.values.puzzleGameId || ''),
                placeholder: '例如 sign-of-the-night',
                disabled,
                onChange: (event) => update('puzzleGameId', event.target.value),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '周目 / 存档', hint: '二周目、换存档时改这里：线索和谜题会另起一套，旧周目的答案不会提前泄露。' },
              h('input', {
                type: 'text',
                value: String(draft.values.puzzlePlaythrough || ''),
                placeholder: '例如 run2',
                disabled,
                onChange: (event) => update('puzzlePlaythrough', event.target.value),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '静态巡检间隔（秒）', hint: '画面不动也每隔几秒读一次线索区（墙上的字、纸条、道具栏）。0 = 关闭。默认 20 秒。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 300,
                step: 5,
                value: String(draft.values.puzzleScanSec ?? 20),
                disabled,
                onChange: (event) => update('puzzleScanSec', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '线索识别区域', hint: '线索扫描可以读整帧、沿用字幕带，或只读选定的一块画面。' },
              h(RegionPicker, {
                label: '线索识别区域', kind: 'pixels', value: draft.values.puzzleClueRegion || 'full', disabled,
                referenceHint: '自定义线索位置按原始采集像素保存。请使用与采集目标尺寸相同、未经裁剪或缩放的截图。',
                onChange: value => update('puzzleClueRegion', value),
              })),

            h(Row, { label: '暗图增强', hint: '恐怖游戏画面偏暗，开启后对线索区做 gamma + 局部对比度增强，代价是单次 OCR 稍慢。' },
              h(Toggle, {
                label: '提亮再识别',
                checked: draft.values.puzzleOcrEnhance !== false,
                disabled,
                onChange: (on) => update('puzzleOcrEnhance', on),
              })),

            h(Row, { label: '回复字数上限', hint: '聊天里的解谜回复上限；桌宠仍按陪看硬上限 28 / 解谜 32 字显示。默认 120 字。' },
              h('input', {
                type: 'number',
                min: 40,
                max: 300,
                step: 10,
                value: String(draft.values.puzzleMaxChars ?? 120),
                disabled,
                onChange: (event) => update('puzzleMaxChars', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '新线索提醒间隔（秒）', hint: '解谜模式默认不主动说话，只在出现新线索时轻轻提醒一次；这里是最小间隔，0 = 每条线索都提醒。默认 120 秒。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 3600,
                step: 30,
                value: String(draft.values.puzzleNoticeGapSec ?? 120),
                disabled,
                onChange: (event) => update('puzzleNoticeGapSec', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '默认提示等级', hint: '0 不给提示；1 提醒注意哪个东西；2 指出两条线索的关系；3 给推理方法；4 给部分答案（掩码）；5 完整答案。默认 2，升级只能由你提出。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 5,
                step: 1,
                value: String(draft.values.puzzleHintDefault ?? 2),
                disabled,
                onChange: (event) => update('puzzleHintDefault', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '惊吓静音（秒）', hint: '白闪或尖叫之后先别说话，等这一下过去；0 = 关闭。默认 6 秒。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 60,
                step: 1,
                value: String(draft.values.puzzleScareMuteSec ?? 6),
                disabled,
                onChange: (event) => update('puzzleScareMuteSec', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '惊吓反应', hint: '开启后，白闪或尖叫等惊吓发生时会短暂等待一下，再说一句害怕短句并触发（吓）动作；普通陪看仍保持惊吓静音。默认关闭。' },
              h(Toggle, {
                label: '惊吓时短句 + 动作',
                checked: draft.values.puzzleScareReaction === true,
                disabled,
                onChange: (on) => update('puzzleScareReaction', on),
              })),

            h(Row, { label: '紧张时降频', hint: '声音/情绪判断为紧张时，把线索提醒间隔加倍，别在氛围最紧的时候插话。' },
              h(Toggle, {
                label: '紧张段落少打扰',
                checked: draft.values.puzzleTensionQuiet !== false,
                disabled,
                onChange: (on) => update('puzzleTensionQuiet', on),
              })),

            h(Row, { label: '剧透拦截日志', hint: '记录每一次被拦下的越级答案与提示推进，便于复盘。' },
              h(Toggle, {
                label: '写 spoiler 日志',
                checked: draft.values.puzzleSpoilerLog !== false,
                disabled,
                onChange: (on) => update('puzzleSpoilerLog', on),
              })),

            h(Row, { label: '陪看唤醒', hint: 'coexist：陪看照常提醒，解谜只在有新线索时轻提醒。quiet：陪看只在换镜/局部变化时提醒，且间隔翻倍。passive：只有你提问才回答（老行为）。每次压住都会写日志。' },
              h('select', {
                value: draft.values.puzzleWakePolicy || 'coexist',
                disabled,
                onChange: (event) => update('puzzleWakePolicy', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'coexist', label: 'coexist：两路并存' },
                { value: 'quiet', label: 'quiet：陪看降频' },
                { value: 'passive', label: 'passive：只在提问时答' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

            h(Row, { label: '吐槽', hint: 'keep：照常吐槽。defer：解谜有变动或你刚提问时让位（默认）。off：完全不吐槽。' },
              h('select', {
                value: draft.values.puzzleBanterPolicy || 'defer',
                disabled,
                onChange: (event) => update('puzzleBanterPolicy', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'keep', label: 'keep：照常' },
                { value: 'defer', label: 'defer：让位解谜' },
                { value: 'off', label: 'off：关闭' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

            h(Row, { label: 'OCR 优先级', hint: 'subtitle：字幕优先，巡检撞上就跳过这一轮（默认，不拖慢陪看）。clue：巡检持锁时字幕让位一轮（会损失一条字幕，仅认线索时选）。' },
              h('select', {
                value: draft.values.puzzleOcrPriority || 'subtitle',
                disabled,
                onChange: (event) => update('puzzleOcrPriority', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'subtitle', label: 'subtitle：字幕优先' },
                { value: 'clue', label: 'clue：线索优先' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

            h(Row, { label: '提示词附录上限（字）', hint: '[谜题] 段追加在唤醒提示词末尾（陪看原文不动）；这里控制它的预算，0 = 不追加。默认 300。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 800,
                step: 50,
                value: String(draft.values.puzzlePromptBudget ?? 300),
                disabled,
                onChange: (event) => update('puzzlePromptBudget', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '两路共用配额', hint: '开：陪看唤醒与解谜提醒共用最小间隔和每 10 分钟条数，避免同一分钟说两次。关：解谜只受自己的提醒间隔约束。' },
              h(Toggle, {
                label: '共用提醒配额',
                checked: draft.values.puzzleShareQuota !== false,
                disabled,
                onChange: (on) => update('puzzleShareQuota', on),
              })),

            h(Row, { label: '剧透过滤', hint: '答案保险箱落地后，对出口台词（含陪看句）做 leak 过滤。现在先留开关。' },
              h(Toggle, {
                label: '出口过滤',
                checked: draft.values.puzzleSpoilerGuard !== false,
                disabled,
                onChange: (on) => update('puzzleSpoilerGuard', on),
              })),

            h(Row, { label: '解谜写入总上限（条/10 分钟）', hint: '线索与谜题写入合计的硬上限，防止模型来回写。默认 20。' },
              h('input', {
                type: 'number',
                min: 1,
                max: 200,
                step: 1,
                value: String(draft.values.puzzleTotalWritesPer10Min ?? 20),
                disabled,
                onChange: (event) => update('puzzleTotalWritesPer10Min', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
          )
          : null,

        h(Row, { label: '文字识别（OCR）', hint: '打开后才会读屏幕上的字（字幕、对话、告示）。RapidOCR 准确率高；Windows OCR 零安装、更快，但只有系统已装的语言包。' },
          h(Toggle, {
            label: '读取画面文字',
            checked: ocrEngine !== 'off',
            disabled,
            onChange: (on) => {
              if (!on && ocrEngine !== 'off') lastOcrEngine.current = ocrEngine
              update('ocrEngine', on ? lastOcrEngine.current : 'off')
            },
          })),

        ocrEngine !== 'off'
          ? fieldList(
            h(Row, { fieldId: '识别引擎', label: t('ocrEngine'),
              hint: flashOcr ? t('ocrFlashHint') : 'RapidOCR 走插件自带的 Python 服务，首次使用要几秒加载；Windows OCR 调系统接口，零安装。',
              inlineHint: flashOcr ? ocrFlashHintId : undefined,
              hintContent: flashOcr ? [t('ocrFlashHint'), ' ', h('button', { key: 'check', type: 'button', className: 'fgc-link', onClick: goToEnvironmentCheck }, t('cloudRecognitionCheck'))] : undefined,
            },
              h('select', {
                value: ocrEngine,
                'aria-describedby': flashOcr ? ocrFlashHintId : undefined,
                disabled,
                onChange: (event) => update('ocrEngine', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'rapidocr', label: 'RapidOCR（准确率高）' },
                { value: 'windows', label: 'Windows OCR（零安装）' },
                { value: 'xiaomi-ocr', label: t('ocrXiaomiEngine') },
                { value: 'deepseek-flash', label: t('ocrFlashEngine') },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

            h(Row, { label: '读取范围', hint: '字幕条带只读底部对话带（默认）；游戏画面全域读整块游戏画面，能看到画面中间的提示和物品说明，OCR 开销最高；变化区域先整帧、之后只识别变化的小块并定期整帧补扫，日常推荐。变化区域需要本地 RapidOCR；游戏画面全域可用本地 RapidOCR，也可在选中 DeepSeek Flash 并同意整帧上云后走云端。不满足条件会退回字幕条带。' },
              h('select', {
                'aria-label': '读取范围',
                value: ocrFrameMode,
                disabled,
                onChange: (event) => update('ocrFrameMode', event.target.value),
                style: inputStyle(disabled),
              },
              h('option', { value: 'band' }, '字幕条带（默认）'),
              h('option', { value: 'full' }, '游戏画面全域'),
              h('option', { value: 'change' }, '变化区域（省算力）')),
              ocrFrameFallback
                ? h('p', { style: { margin: 0, fontSize: '12px', lineHeight: 1.6, color: '#b54708' } },
                  ocrFrameFallbackText)
                : null,
              xiaomiOcr && ocrFrameMode === 'full'
                ? h('p', { style: { margin: 0, fontSize: '12px', lineHeight: 1.6, color: text.secondary } },
                  '本地小米 OCR 整帧：画面不出本机，不需要上云同意；但每次整帧识别较慢（可能数秒到数十秒），只适合静态核对。结果是生成式上下文，不写证据、不进线索本。')
                : null),

            ocrFrameMode === 'change'
              ? h(Row, { label: '补扫间隔（秒）', hint: '变化区域模式下每隔多久整帧补扫一次，防止只读变化小块漏掉静态提示。0 = 只在画面变化时读；默认 20，范围 0–300。' },
                h('input', {
                  type: 'number',
                  min: 0,
                  max: 300,
                  step: 5,
                  value: String(draft.values.ocrFrameSweepSec ?? 20),
                  disabled,
                  onChange: (event) => update('ocrFrameSweepSec', Number(event.target.value)),
                  style: inputStyle(disabled),
                }))
              : null,

            ocrFrameMode !== 'band'
              ? h(Row, { label: '文字去重', hint: '按文字和位置去重：持续显示的字只报一次；同一句消失后重新出现会再记录。云端整帧没有坐标，按整句判断。默认开启。' },
                h(Toggle, {
                  label: '按文字和位置去重',
                  checked: draft.values.ocrFrameDedupe !== false,
                  disabled,
                  onChange: (on) => update('ocrFrameDedupe', on),
                }))
              : null,

            flashOcr && ocrFrameMode === 'full'
              ? h(Row, { label: '允许整帧上云', hint: '把经播放器/播放器裁剪后的整帧游戏画面发给 DeepSeek 官方视觉接口；字幕条带路径仍只发字幕裁图，不受这个开关影响。按图片 token 计费；全屏或浏览器来源没有裁剪时不会上传。默认关，关着时该模式退回字幕条带。' },
                h(Toggle, {
                  label: '允许整帧上云（DeepSeek Flash）',
                  checked: ocrFrameCloudConsent,
                  disabled,
                  onChange: (on) => update('ocrFrameCloudConsent', on),
                }))
              : null,

            flashOcr && ocrFrameMode === 'full' && ocrFrameCloudConsent
              ? h(Row, { label: '每 10 分钟整帧上云次数', hint: '防止画面频繁变化时连续上传；0 = 不限。默认 6。' },
                h('input', {
                  type: 'number',
                  min: 0,
                  max: 60,
                  step: 1,
                  value: String(draft.values.ocrFrameCloudMaxPer10Min ?? 6),
                  disabled,
                  onChange: (event) => update('ocrFrameCloudMaxPer10Min', Number(event.target.value)),
                  style: inputStyle(disabled),
                }))
              : null,

            xiaomiOcr ? h(Row, {
              fieldId: 'ocrXiaomiPort', label: t('ocrXiaomiPort'), hint: t('ocrXiaomiHint'), inlineHint: ocrXiaomiHintId,
              hintContent: [t('ocrXiaomiHint'), h('br', { key: 'setup' }),
                h('code', { key: 'pull', style: { overflowWrap: 'anywhere', userSelect: 'text' } }, 'ollama pull longwayxu/xiaomi-ocr-0:bf16'),
                h('br', { key: 'performance' }), t('ocrXiaomiPerformance'),
                h('br', { key: 'restart' }), t('ocrXiaomiRestart'),
                invalidOcrXiaomiPort && h('span', { key: 'invalid', style: { display: 'block', color: text.danger } }, t('ocrXiaomiInvalidPort'))],
            }, h('input', {
              type: 'number', min: OCR_XIAOMI_MIN_PORT, max: OCR_XIAOMI_MAX_PORT, step: 1,
              value: String(draft.values.ocrXiaomiPort), placeholder: String(OCR_XIAOMI_PORT), disabled,
              'aria-label': t('ocrXiaomiPort'), 'aria-describedby': ocrXiaomiHintId,
              'aria-invalid': invalidOcrXiaomiPort || undefined,
              onChange: (event) => update('ocrXiaomiPort', event.target.value),
              style: inputStyle(disabled),
            })) : null,

            ocrEngine === 'windows'
              ? h(Row, { label: 'OCR 语言', hint: '仅对 Windows OCR 生效；留空跟随系统，繁体中文需要先在 Windows 安装对应语言包。' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.ocrLanguage || ''),
                  placeholder: '留空跟随系统，例如 zh-Hans-CN',
                  disabled,
                  onChange: (event) => update('ocrLanguage', event.target.value),
                  style: inputStyle(disabled),
                }))
              : null,

            draft.values.ocrEngine === 'rapidocr'
              ? h(Row, { fieldId: 'ocrQuality', label: t('ocrQuality'), hint: t('ocrQualityHint'), inlineHint: ocrQualityHintId },
                h('select', {
                  'aria-label': t('ocrQuality'),
                  'aria-describedby': ocrQualityHintId,
                  value: ocrQualityValue(draft.values.ocrQuality),
                  disabled,
                  onChange: (event) => update('ocrQuality', event.target.value),
                  style: inputStyle(disabled),
                },
                h('option', { value: 'standard' }, t('ocrQualityStandard')),
                h('option', { value: 'high' }, t('ocrQualityHigh'))))
              : null,

            ocrFrameMode === 'band' && !xiaomiOcr && !flashOcr && h(Row, { label: '一次读几帧', hint: '把几个时刻竖拼成一张一起识别：越多覆盖越全，但单次更慢。默认 3，范围 1–6。' },
              h('input', {
                type: 'number',
                min: 1,
                max: 6,
                step: 1,
                value: String(draft.values.ocrBatchSize ?? 3),
                disabled,
                onChange: (event) => update('ocrBatchSize', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            ocrFrameMode === 'band' && !xiaomiOcr && !flashOcr && h(Row, { label: '对话带缓冲', hint: '攒着等拼图的底部对话带张数，防止 OCR 落后时无限堆积。默认 6，范围 2–12。' },
              h('input', {
                type: 'number',
                min: 2,
                max: 12,
                step: 1,
                value: String(draft.values.keepOcrBands ?? 6),
                disabled,
                onChange: (event) => update('keepOcrBands', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '重复静音阈值', hint: '同一行文字重复出现几次后不再上报（水印、界面标签走这条）。默认 3，范围 2–20。' },
              h('input', {
                type: 'number',
                min: 2,
                max: 20,
                step: 1,
                value: String(draft.values.muteAfter ?? 3),
                disabled,
                onChange: (event) => update('muteAfter', Number(event.target.value)),
                style: inputStyle(disabled),
              })))
          : null,

        h(Row, {
          label: '变化时主动提醒',
          hint: '盯屏检测到画面变化时，主动在对话里发一条消息把我唤醒，让我看一眼并给你一句提示。注意：每条提醒都会触发一轮回答，会消耗 token。条数上限可在下面关掉，关掉即实时模式。',
        },
          h('label', {
            style: {
              display: 'flex', alignItems: 'center', gap: '8px',
              fontSize: '13px', color: text.primary, cursor: disabled ? 'default' : 'pointer',
            },
          },
            h('input', {
              type: 'checkbox',
              checked: draft.values.autoNotify === true,
              disabled,
              onChange: (event) => update('autoNotify', event.target.checked),
            }),
            '画面变化时唤醒我',
          )),

        draft.values.autoNotify === true
          ? h(Row, {
            label: '台词/线索也提醒',
            hint: '画面几乎没有变化、但台词或线索讲到要紧处时也唤醒我：从已经读到的字幕、线索和语音里打分，够分才叫一次，不额外截图。关掉就退回只看画面变化。',
          },
            h('label', {
              style: {
                display: 'flex', alignItems: 'center', gap: '8px',
                fontSize: '13px', color: text.primary, cursor: disabled ? 'default' : 'pointer',
              },
            },
              h('input', {
                type: 'checkbox',
                checked: draft.values.textWakeEnabled !== false,
                disabled,
                onChange: (event) => update('textWakeEnabled', event.target.checked),
              }),
              '画面不动、台词有信息也叫醒我',
            )) : null,
        h(Row, {
          fieldId: 'silentReviewEnabled',
          label: t('silentReviewTitle'),
          hint: t('silentReviewHint'),
          inlineHint: silentReviewHintId,
        },
          h(Toggle, {
            label: t('silentReviewToggle'),
            describedBy: silentReviewHintId,
            checked: draft.values.silentReviewEnabled === true,
            disabled,
            onChange: (on) => update('silentReviewEnabled', on),
          })),

        h(Row, {
          fieldId: 'memoryConsolidate',
          label: t('memoryConsolidateTitle'),
          hint: '在有结尾卡、攒够约 6 条新剧情、或离开这个游戏时，后台调用一次模型，把新内容并进一段前情，并更新全局游戏卡。不发言、不抢当前回合；连续失败会自动退避并在本局停用。默认关，打开后可能增加少量模型用量。',
        },
          h(Toggle, {
            label: '自动整理本局前情',
            checked: draft.values.memoryConsolidate === true,
            disabled,
            onChange: (on) => update('memoryConsolidate', on),
          })),

        draft.values.autoNotify === true && draft.values.textWakeEnabled !== false
          ? h(Row, {
            label: '文本唤醒的节奏',
            hint: '分数 20–100：线索数字、告别、死亡这类词得分高，普通寒暄不到线，默认 45。间隔是两次文本唤醒之间至少隔多久（15–600 秒，默认 30）；条数填 0 表示不限；静默指画面唤醒之后先让位多少秒。',
          },
            h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap', maxWidth: '620px' } },
              NumberField({
                label: '最低分（20–100）',
                min: 20,
                max: 100,
                step: 5,
                value: draft.values.textWakeMinScore ?? 45,
                disabled,
                onChange: (value) => update('textWakeMinScore', value),
              }),
              NumberField({
                label: '间隔（秒）',
                min: 15,
                max: 600,
                step: 5,
                value: draft.values.textWakeGapSec ?? 30,
                disabled,
                onChange: (value) => update('textWakeGapSec', value),
              }),
              NumberField({
                label: '每 10 分钟（条）',
                min: 0,
                max: 30,
                step: 1,
                value: draft.values.textWakeMaxPer10Min ?? 6,
                disabled,
                onChange: (value) => update('textWakeMaxPer10Min', value),
              }),
              NumberField({
                label: '画面唤醒后静默（秒）',
                min: 0,
                max: 120,
                step: 5,
                value: draft.values.textWakeStaticSec ?? 20,
                disabled,
                onChange: (value) => update('textWakeStaticSec', value),
              })))
          : null,

        draft.values.autoNotify === true && draft.values.textWakeEnabled !== false
          ? h(Row, {
            label: '疑问 / 惊讶 / 自问自答的权重',
            hint: '主播反问、被吓到、或者自己问自己答的时候，是最该接话的三刻。旧版三项都只算 10 分，对着 45 分门槛永远唤不醒。建议 25 / 20 / 30；设 0 就退回旧行为。',
          },
            h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap', maxWidth: '620px' } },
              NumberField({
                label: '疑问（分）',
                min: 0,
                max: 80,
                step: 5,
                value: draft.values.textWakeQuestionScore ?? 25,
                disabled,
                onChange: (value) => update('textWakeQuestionScore', value),
              }),
              NumberField({
                label: '惊恐（分）',
                min: 0,
                max: 80,
                step: 5,
                value: draft.values.textWakeSurpriseScore ?? 20,
                disabled,
                onChange: (value) => update('textWakeSurpriseScore', value),
              }),
              NumberField({
                label: '自问自答（分）',
                min: 0,
                max: 80,
                step: 5,
                value: draft.values.textWakeSelfAskScore ?? 30,
                disabled,
                onChange: (value) => update('textWakeSelfAskScore', value),
              })))
          : null,

        draft.values.autoNotify === true && draft.values.textWakeEnabled !== false
          ? h(Row, {
            label: '这类事件可插队',
            hint: '被反问、被吓到是瞬时事件，等满 30 秒再答就不是迟答而是答错。开启后它们跳过画面唤醒后的静默期与共用间隔，只受自己的最小间隔约束；每 10 分钟条数上限仍然有效。',
          },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '620px' } },
              h(Toggle, {
                label: '允许插队',
                checked: draft.values.textWakeUrgentBypass !== false,
                disabled,
                onChange: (on) => update('textWakeUrgentBypass', on),
              }),
              h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' } },
                NumberField({
                  label: '最小间隔（秒）',
                  min: 0,
                  max: 120,
                  step: 2,
                  value: draft.values.textWakeUrgentMinGapSec ?? 8,
                  disabled,
                  onChange: (value) => update('textWakeUrgentMinGapSec', value),
                }),
                NumberField({
                  label: '这类事件的门槛（分）',
                  min: 0,
                  max: 100,
                  step: 5,
                  value: draft.values.textWakeUrgentMinScore ?? 25,
                  disabled,
                  onChange: (value) => update('textWakeUrgentMinScore', value),
                }))))
          : null,

        h(Row, {
          label: '回声过滤（自己的声音）',
          hint: '桌宠会朗读，系统回环把这句话又录回来。开启分句比对后，一段被 ASR 拼成长句的转写也能认出里面属于自己的一句。最短片段与相似度是核心参考：太松会误吞游戏台词，太紧会漏。',
        },
          h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px', maxWidth: '640px' } },
            h(Toggle, {
              label: '先分句再比对',
              checked: draft.values.echoSplitSentences !== false,
              disabled,
              onChange: (on) => update('echoSplitSentences', on),
            }),
            h('div', { style: { display: 'flex', alignItems: 'flex-start', gap: '10px', flexWrap: 'wrap' } },
              NumberField({
                label: '最短片段（字）',
                min: 3,
                max: 20,
                step: 1,
                value: draft.values.echoMinClauseLength ?? 6,
                disabled,
                onChange: (value) => update('echoMinClauseLength', value),
              }),
              NumberField({
                label: '相似度（0.5–1）',
                min: 0.5,
                max: 1,
                step: 0.05,
                value: draft.values.echoMinClauseSimilarity ?? 0.85,
                disabled,
                onChange: (value) => update('echoMinClauseSimilarity', value),
              })))),

        draft.values.gameMode === 'horror-puzzle'
          ? h(Row, {
            label: '未确认闪屏唤醒',
            hint: '白闪 / 红屏 / 跳脸在惊吓门槛里算"证据不足"，现在既不静音也不说话。开启后改走单独通道：带上那一刻的帧唤醒一次、只看一眼、说一句短的，不写静音窗口，配额独立。',
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', maxWidth: '620px' } },
              h(Toggle, {
                label: '闪屏时看一眼',
                checked: draft.values.flashWakeEnabled !== false,
                disabled,
                onChange: (on) => update('flashWakeEnabled', on),
              }),
              h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, '间隔 ≥'),
              h('input', {
                type: 'number',
                min: 5,
                max: 600,
                step: 5,
                value: String(draft.values.flashWakeGapSec ?? 60),
                disabled,
                onChange: (event) => update('flashWakeGapSec', Number(event.target.value)),
                style: inputStyle(disabled),
              }),
              h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, '秒；每 10 分钟'),
              h('input', {
                type: 'number',
                min: 0,
                max: 60,
                step: 1,
                value: String(draft.values.flashWakeMaxPer10Min ?? 4),
                disabled,
                onChange: (event) => update('flashWakeMaxPer10Min', Number(event.target.value)),
                style: inputStyle(disabled),
              }),
              h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, '次')))
          : null,

        draft.values.gameMode === 'horror-puzzle'
          ? h(Row, {
            label: '惊吓反应改由模型说',
            hint: '已确认的尖叫 / 鬼叫原本从三条固定台词里挑一句；开启后改成带触发原因的唤醒，让回复贴合当下。兜底秒数是模型没回话时退回固定台词的时间，0 = 不兜底。',
          },
            h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap', maxWidth: '600px' } },
              h(Toggle, {
                label: '用模型回复',
                checked: draft.values.scareWakeEnabled !== false,
                disabled,
                onChange: (on) => update('scareWakeEnabled', on),
              }),
              h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, '兜底'),
              h('input', {
                type: 'number',
                min: 0,
                max: 30,
                step: 1,
                value: String(draft.values.scareWakeFallbackSec ?? 4),
                disabled,
                onChange: (event) => update('scareWakeFallbackSec', Number(event.target.value)),
                style: inputStyle(disabled),
              }),
              h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, '秒后仍无回复就退回固定台词')))
          : null,

        draft.values.autoNotify === true
          ? h(Row, {
            label: '唤醒时附带画面',
            hint: '把当前帧直接放进唤醒消息，我睁眼就能看，省掉一次 game_look 往返（约 1–2 秒）；关掉则退回“先看图再看”。',
          },
            h('label', {
              style: {
                display: 'flex', alignItems: 'center', gap: '8px',
                fontSize: '13px', color: text.primary, cursor: disabled ? 'default' : 'pointer',
              },
            },
              h('input', {
                type: 'checkbox',
                checked: draft.values.wakeWithImage !== false,
                disabled,
                onChange: (event) => update('wakeWithImage', event.target.checked),
              }),
              '唤醒消息里直接带图',
            ))
          : null,

        h(Row, { label: '带上多少语音', hint: '唤醒和吐槽时，把最近多少秒、多少句转写出来的台词一起附上。语音通道没开时这两项不起作用。' },
          h('div', { style: { display: 'flex', alignItems: 'center', gap: '10px', maxWidth: '460px' } },
            h('input', {
              type: 'number',
              min: 5,
              max: 120,
              step: 5,
              value: String(draft.values.wakeSpeechSec ?? 15),
              disabled,
              onChange: (event) => update('wakeSpeechSec', Number(event.target.value)),
              style: inputStyle(disabled),
            }),
            h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, '秒内，最多'),
            h('input', {
              type: 'number',
              min: 1,
              max: 10,
              step: 1,
              value: String(draft.values.wakeSpeechLines ?? 4),
              disabled,
              onChange: (event) => update('wakeSpeechLines', Number(event.target.value)),
              style: inputStyle(disabled),
            }),
            h('span', { style: { fontSize: '12px', color: text.secondary, whiteSpace: 'nowrap' } }, '句'))),

        draft.values.autoNotify === true
          ? [
            h(Row, {
              label: '唤醒提示词',
              hint: '搭子偏真实反应和陪玩，解说员会补充机制、设定和剧情细节；自定义可编辑。内置提示词只读，不能修改。',
            },
              h(WakePromptPresetSwitch, {
                value: wakePreset,
                disabled,
                onChange: (value) => stage({ wakePromptPreset: value, useCustomWakePrompt: value === 'custom' }),
              })),

            wakePreset === 'custom'
              ? h(Row, {
                label: '自定义唤醒指令',
                hint: '最多 1200 字；留空会回落到搭子预设。这是你自己写的那一段，下面预览里最终发出去的是完整指令。',
              },
                h('textarea', {
                  value: String(draft.values.wakePrompt || ''),
                  placeholder: '留空则使用搭子预设；也可以粘贴你自己的指令。',
                  rows: 12,
                  maxLength: 1200,
                  disabled,
                  onChange: (event) => update('wakePrompt', event.target.value),
                  style: {
                    ...inputStyle(disabled),
                    resize: 'vertical',
                    fontFamily: 'inherit',
                    lineHeight: 1.5,
                  },
                }))
              : null,

            h(Row, {
              label: '实际发送的提示词',
              hint: '这就是下一次唤醒真正带上的指令，由 Host 按当前草稿现算。场景语气句、示例、🐟/🧩 标记规则、记忆和你自己的补充会在这里之后自动追加。',
            },
              h('textarea', {
                // Filled by /wake-prompt from the Host — never from a local copy of
                // the presets, which is exactly how this page once drifted.
                value: wakePreview.text,
                placeholder: wakePreview.status === 'error'
                  ? '（读取失败：' + wakePreview.error + '）'
                  : wakePreview.status === 'ready' ? '' : '正在向 Host 读取…',
                readOnly: true,
                rows: 12,
                style: {
                  ...inputStyle(true),
                  resize: 'vertical',
                  fontFamily: 'inherit',
                  lineHeight: 1.5,
                  background: 'var(--dsw-alias-background-secondary, #f7f8fa)',
                },
              })),
          ]
          : null,

        draft.values.autoNotify === true
          ? h(Row, {
            label: '最短提醒间隔（秒）',
            hint: '两次主动提醒之间的最小间隔，默认 45 秒。留空或填 0 表示不设间隔（每次变化都可能提醒），调大更省 token。',
          },
            h('input', {
              type: 'number',
              min: 0,
              max: 3600,
              step: 1,
              // 0 renders as an empty box on purpose: clearing the field means
              // "no minimum", not "put 45 back".
              value: (() => {
                const gap = Number(draft.values.notifyMinGapMs)
                if (!Number.isFinite(gap) || gap <= 0) return ''
                return String(Math.round(gap / 1000))
              })(),
              disabled,
              onChange: (event) => update('notifyMinGapMs', Math.max(0, Math.round(Number(event.target.value) || 0)) * 1000),
              style: inputStyle(disabled),
            }))
          : null,

        draft.values.autoNotify === true
          ? h(Row, {
            label: '不限提醒条数（实时模式）',
            hint: '关闭后每 10 分钟最多提醒「上限」条，超出就静默到下一窗口；开启则不设上限，画面一变就唤醒，适合想实时互动的场景。',
          },
            h('label', {
              style: {
                display: 'flex', alignItems: 'center', gap: '8px',
                fontSize: '13px', color: text.primary, cursor: disabled ? 'default' : 'pointer',
              },
            },
              h('input', {
                type: 'checkbox',
                checked: draft.values.notifyUnlimited === true,
                disabled,
                onChange: (event) => update('notifyUnlimited', event.target.checked),
              }),
              '不限条数',
            ))
          : null,

        draft.values.autoNotify === true && draft.values.notifyUnlimited !== true
          ? h(Row, {
            label: '每 10 分钟提醒上限（条）',
            hint: '0 也表示不限。默认 10 条，与关闭上限前一致。',
          },
            h('input', {
              type: 'number',
              min: 0,
              max: 1000,
              step: 1,
              value: String(Math.round(Number(draft.values.notifyMaxPer10Min) || 0)),
              disabled,
              onChange: (event) => update('notifyMaxPer10Min', Math.round(Number(event.target.value))),
              style: inputStyle(disabled),
            }))
          : null,

        h(Row, { fieldId: 'audioRouting', label: t('audioRouting'), hint: [t('audioRoutingHint'), t('audioConsentHint'), t('audioMeterHint')].join(' ') },
          h('div', { style: { display: 'grid', gap: '8px', minWidth: 0 } },
            h('div', { style: { display: 'flex', flexWrap: 'wrap', gap: '8px' } },
              h('button', { type: 'button', className: 'fgc-region-button', onClick: () => setAudioTick(tick => tick + 1),
                disabled: audioDevices.status === 'loading' }, t(audioDevices.status === 'loading' ? 'audioRefreshing' : 'audioRefresh')),
              h('button', { type: 'button', className: 'fgc-region-button', onClick: disableAudioRoutes, disabled }, t('audioDisableAll'))),
            audioDevices.status === 'error' || audioDevices.error
              ? h('span', { role: 'status', className: 'fgc-note', style: { margin: 0 } }, t('audioDeviceError')) : null,
            h('span', { role: 'status', className: 'fgc-note', style: { margin: 0 } },
              audioPending ? t('audioPending')
                : legacyAudio ? t('audioLegacy')
                  : savedAudio.status === 'invalid' ? t('audioInvalidConfig')
                    : savedAudio.status === 'empty' ? t('audioNotConfigured')
                      : !anySavedAudio ? t('audioAllDisabled') : null),
            h('span', { role: 'status', className: 'fgc-note', style: { margin: 0 } },
              audioDevices.status === 'ready' && audioDevices.routing?.line
                ? `${t('audioSavedRouting')} ${audioDevices.routing.line}` : null),
            anySavedAudio && h(AudioMeter, { t }))),
        audioConfig.rows.map((row, index) => {
          const key = AUDIO_ROUTE_ROWS[index].label
          return h(Row, { key, fieldId: key, label: t(key), hint: t(`${key}Hint`) },
            h(AudioRouteControls, {
              row, devices: audioDevices, disabled, t, onChange: updateAudioRoute, windowMode,
              hasWindowTarget: !!(previewTarget.windowTitle.trim() || previewTarget.processName.trim()),
              openWindowSettings: chooseTarget => setLocation({ page: '画面与字幕', query: '', target: chooseTarget ? '窗口目标' : '采集范围' }),
            }))
        }),

        h(Row, { label: '语音转写（ASR）', hint: '把音频里的人声切成句子再转成文字。开启后可选择本地、远端或 DSH 内置转写引擎。' },
          h(Toggle, {
            label: '把语音转成文字',
            checked: asrEnabled,
            disabled,
            onChange: (on) => {
              if (!on && asrEnabled) lastAsrEngine.current = asrEngine
              update('asrEngine', on ? lastAsrEngine.current : '')
            },
          })),

        asrEnabled
          ? fieldList(
            h(Row, {
              label: '转写引擎',
              inlineHint: asrEngine === 'deepseek-asr' ? asrDeepSeekHintId : asrEngine === 'qwen-cloud' ? asrQwenCloudHintId : undefined,
              hintContent: asrEngine === 'deepseek-asr'
                ? [t('asrDeepSeekNote'), ' ', h('button', { key: 'check', type: 'button', className: 'fgc-link', onClick: goToEnvironmentCheck }, t('cloudRecognitionCheck'))]
                : asrEngine === 'qwen-cloud'
                  ? ['千问云 ASR：把已授权通道的短语音上传到千问AI平台（platform.qianwenai.com）；热词作为即时热词（vocabulary）随请求发送，命中同名专名。换引擎后要重新开关一次「盯屏」。', ' ', h('button', { key: 'check', type: 'button', className: 'fgc-link', onClick: goToEnvironmentCheck }, t('cloudRecognitionCheck'))]
                  : undefined,
              hint: asrEngine === 'deepseek-asr' ? t('asrDeepSeekNote') : asrEngine === 'qwen-cloud'
                ? '千问云 ASR：已授权通道的短语音上传到千问AI平台；热词作为即时热词发送。换引擎后要重新开关一次「盯屏」。'
                : '换引擎后要重新开关一次「盯屏」。'
                  + ASR_ENGINE_OPTIONS.filter(option => option.value !== 'deepseek-asr' && option.value !== 'qwen-cloud').map((option) => {
                    const notes = ASR_ENGINE_NOTES[option.value]
                    const detail = option.noteKey ? t(option.noteKey) : (notes ? notes.need + notes.advice : '')
                    return asrEngineLabel(option) + '：' + detail
                  }).join('　'),
            },
              h('select', {
                value: asrEngine,
                'aria-describedby': asrEngine === 'deepseek-asr' ? asrDeepSeekHintId : asrEngine === 'qwen-cloud' ? asrQwenCloudHintId : undefined,
                disabled,
                onChange: (event) => update('asrEngine', event.target.value),
                style: inputStyle(disabled),
              }, ASR_ENGINE_OPTIONS.map((option) => h('option', { key: option.value, value: option.value }, asrEngineLabel(option))))),

            qwenAsr
              ? h(Row, { fieldId: 'asrQwenSetup', label: t('asrQwenSetup') },
                h('div', null,
                  h('p', { className: 'fgc-note' }, t('asrQwenSetupHint')),
                  h('button', {
                    type: 'button',
                    className: 'fgc-link',
                    onClick: () => setLocation({ page: '环境自检', query: '', target: '检查当前环境' }),
                  }, t('asrQwenCheck'))))
              : null,

            asrEngine === 'faster-whisper'
              ? h(Row, { label: '运行设备', hint: 'GPU 更快；显存不够或没装 CUDA 就用 CPU。int8 最省显存，float16 更准。' },
                h('div', { style: { display: 'flex', gap: '8px' } },
                  h('select', {
                    value: draft.values.asrDevice || 'cuda',
                    disabled,
                    onChange: (event) => update('asrDevice', event.target.value),
                    style: inputStyle(disabled),
                  }, [
                    { value: 'cuda', label: 'GPU' },
                    { value: 'cpu', label: 'CPU' },
                  ].map((option) => h('option', { key: option.value, value: option.value }, option.label))),
                  h('select', {
                    value: draft.values.asrComputeType || 'int8_float16',
                    disabled,
                    onChange: (event) => update('asrComputeType', event.target.value),
                    style: inputStyle(disabled),
                  }, [
                    { value: 'int8_float16', label: 'int8_float16' },
                    { value: 'int8', label: 'int8' },
                    { value: 'float16', label: 'float16' },
                  ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))))
              : null,

            asrEngine === 'faster-whisper'
              ? h(Row, { label: '模型路径', hint: '留空用插件内置的 large-v3-turbo。' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.asrModel || ''),
                  placeholder: '留空用内置 turbo',
                  disabled,
                  onChange: (event) => update('asrModel', event.target.value),
                  style: inputStyle(disabled),
                }))
              : null,

            qwenAsr
              ? h(Row, { fieldId: 'asrQwenDevice', label: t('asrQwenDevice'), hint: t('asrQwenDeviceHint') },
                h('select', {
                  value: draft.values.asrQwenDevice,
                  disabled,
                  onChange: (event) => update('asrQwenDevice', event.target.value),
                  style: inputStyle(disabled),
                }, h('option', { value: 'cpu' }, 'CPU'), h('option', { value: 'cuda' }, 'CUDA GPU')))
              : null,

            qwenAsr
              ? [['asrQwenModelPath', ASR_QWEN_MODEL_DIR], ['asrQwenPython', ASR_QWEN_PYTHON_PATH]].map(([key, placeholder]) =>
                h(Row, { key, fieldId: key, label: t(key), hint: t(key + 'Hint') },
                  h('input', {
                    type: 'text',
                    value: draft.values[key],
                    placeholder,
                    disabled,
                    onChange: (event) => update(key, event.target.value),
                    style: inputStyle(disabled),
                  })))
              : null,

            asrEngine === 'http-api'
              ? h(Row, { label: 'API 地址', hint: 'OpenAI 兼容的 /audio/transcriptions 服务地址。' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.asrApiUrl || ''),
                  placeholder: '例如 https://api.example.com/v1',
                  disabled,
                  onChange: (event) => update('asrApiUrl', event.target.value),
                  style: inputStyle(disabled),
                }))
              : null,

            asrEngine === 'http-api'
              ? h(Row, { label: '密钥环境变量', hint: '这个环境变量里放 API Key，不要把密钥写进配置。' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.asrApiKeyEnv || ''),
                  placeholder: '例如 OPENAI_API_KEY',
                  disabled,
                  onChange: (event) => update('asrApiKeyEnv', event.target.value),
                  style: inputStyle(disabled),
                }))
              : null,

            qwenCloudAsr
              ? h(Row, { label: 'API 地址（千问云）', hint: '千问AI平台（platform.qianwenai.com）的 MaaS 接口地址，必须 https；默认 https://maas.qianwenaiapi.com/api/v1。平台控制台给出不同的 base_url 时按平台的填。只有你在「声音与转写」里勾选了某通道的远端 ASR 授权，该通道的短语音才会上传。' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.asrQwenCloudBaseUrl || ''),
                  placeholder: 'https://maas.qianwenaiapi.com/api/v1',
                  disabled,
                  onChange: (event) => update('asrQwenCloudBaseUrl', event.target.value),
                  style: inputStyle(disabled),
                }))
              : null,

            qwenCloudAsr
              ? h(Row, { label: 'API Key（千问云）', hint: '千问AI平台 API Key（platform.qianwenai.com → 控制台 → API Key）保存在 DSH 凭据库里（引用名 ' + qwenKeyRef + '），不写插件配置、不写日志、不传给 Python 侧车。留空表示尚未配置；环境变量 DASHSCOPE_API_KEY / .env 仍作为兜底。旧版本写在插件配置里的明文 Key 会在插件启动迁移或下一次保存/清除时被清掉。' },
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } },
                  h('div', { style: { display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' } },
                    h('input', {
                      type: 'password',
                      autoComplete: 'off',
                      value: String(qwenKeyInput || ''),
                      placeholder: qwenKeyStatus.stored
                        ? '已保存在 DSH 凭据库；粘贴新 Key 可替换'
                        : '粘贴平台 API Key（保存后写入 DSH 凭据库）',
                      disabled: disabled || qwenKeyBusy,
                      onChange: (event) => setQwenKeyInput(event.target.value),
                      style: inputStyle(disabled || qwenKeyBusy),
                    }),
                    h('button', {
                      type: 'button',
                      className: 'fgc-link',
                      disabled: disabled || qwenKeyBusy,
                      onClick: saveQwenCloudKey,
                    }, '保存到 DSH 凭据库'),
                    qwenKeyStatus.stored
                      ? h('button', {
                        type: 'button',
                        className: 'fgc-link',
                        disabled: disabled || qwenKeyBusy,
                        onClick: clearQwenCloudKey,
                      }, '清除已保存 Key')
                      : null),
                  h('p', { className: 'fgc-note' }, qwenKeyBusy
                    ? '正在写入 DSH 凭据库…'
                    : qwenKeyStatus.stored
                      ? '当前来源：DSH 凭据库（' + qwenKeyRef + '）'
                      : qwenKeyStatus.source === 'environment'
                        ? '当前来源：环境变量 / .env（尚未写入凭据库）'
                        : qwenKeyStatus.configured
                          ? '当前来源：旧版插件配置中的明文 Key（建议重新保存到凭据库）'
                          : '当前未配置 Key')))
              : null,

            qwenCloudAsr
              ? h(Row, { label: '模型（千问云）', hint: '默认 qwen-audio-3.1-asr-flash；同系列 qwen-audio-3.0-asr-flash 也支持即时热词。filetrans/streaming/message、Fun-ASR、Paraformer 用异步任务或不同协议，本引擎未接入。改动下一次识别即生效。' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.asrQwenCloudModel || ''),
                  placeholder: 'qwen-audio-3.1-asr-flash',
                  disabled,
                  onChange: (event) => update('asrQwenCloudModel', event.target.value),
                  style: inputStyle(disabled),
                }))
              : null,

            asrEngine !== 'deepseek-asr' && !qwenCloudAsr ? h(Row, {
              label: '语言',
              hint: qwenAsr ? t('asrQwenLanguageHint') : asrEngine === 'dsh-speech'
                ? 'dsh-speech 只认 auto / zh / en / yue / ja / ko，其他值会退回 auto；它不做翻译，日语台词请填 ja。'
                : 'zh / ja / en，留空自动检测。',
            }, qwenAsr
              ? h('select', {
                value: qwenLanguage,
                disabled,
                onChange: (event) => update('asrLanguage', event.target.value),
                style: inputStyle(disabled),
              }, [...ASR_QWEN_LANGUAGES.map(code => h('option', { key: code, value: code }, code)),
                ...(hasCustomQwenLanguage ? [h('option', { key: qwenLanguage, value: qwenLanguage }, `${t('asrQwenLanguageCustom')}: ${qwenLanguage}`)] : [])])
              : h('input', {
                type: 'text',
                value: String(draft.values.asrLanguage || ''),
                placeholder: asrEngine === 'dsh-speech' ? 'auto / zh / ja / en / yue / ko' : 'zh / ja / en，留空自动',
                disabled,
                onChange: (event) => update('asrLanguage', event.target.value),
                style: inputStyle(disabled),
              })) : null)
          : null,

        asrEnabled
          ? fieldList(
            hotwordAsr
              ? h(Row, { label: '热词', hint: qwenCloudAsr
                ? '热词会作为千问云 ASR 的即时热词（vocabulary，权重 4）随每次识别请求发送，专名同音字最容易在这类场景里被纠正；也是自动记人物的线索。最多 20 个，每个至少 2 个字。'
                : qwenAsr ? t('asrQwenHotwordsHint') : '角色名和专有名词，逗号分隔。填了会被当成转写的初始提示，人名最不容易听错；也是自动记人物的线索。最多 20 个，每个至少 2 个字。（dsh-speech 不支持热词）' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.asrHotwords || ''),
                  placeholder: '例如：松崎小百合，唐天香',
                  disabled,
                  onChange: (event) => update('asrHotwords', event.target.value),
                  style: inputStyle(disabled),
                }))
              : null,

            hotwordAsr
              ? h(Row, { label: '按视频保存热词', hint: '开启后，热词保存在当前视频/游戏的记忆空间里，可用 game_memory action=hotwords 查看或修改；适合不同实况人名不同的场景。' },
                h(Toggle, {
                  label: '当前视频独立热词',
                  checked: draft.values.asrHotwordsByVideo === true,
                  disabled,
                  onChange: (on) => update('asrHotwordsByVideo', on),
                }))
              : null,

            hotwordAsr
              ? h(Row, { label: '动态热词', hint: '开启后，模型每确认一个名字（屏幕上有名牌、原文或反复的称呼）就能把它追加到本局的热词表，并记下「听错→正确」的写法；下一句转写立即用新提示词。关着时热词表只能读、不能由模型写。' },
                h(Toggle, {
                  label: '允许模型自动追加本局热词',
                  checked: draft.values.dynamicHotwords === true,
                  disabled,
                  onChange: (on) => update('dynamicHotwords', on),
                }))
              : null,

            confidenceAsr
              ? h(Row, { label: '转写置信度', hint: '低于此值的转写只作为上下文，标记为低置信度，不进入事实、线索或自动人物记忆。范围 0–1，默认 0.55。（dsh-speech 和 Qwen 不提供置信度）' },
                h('input', {
                  type: 'number',
                  min: 0,
                  max: 1,
                  step: 0.05,
                  value: String(draft.values.asrMinConfidence ?? 0.55),
                  disabled,
                  onChange: (event) => update('asrMinConfidence', Number(event.target.value)),
                  style: inputStyle(disabled),
                }))
              : null,

            h(Row, { label: '静音判定', hint: 'auto 在装了 Silero 时用它（按人声切句，抗音乐和噪声）；energy 是旧的响度阈值。' },
              h('select', {
                value: ['silero', 'energy'].includes(draft.values.asrVad) ? draft.values.asrVad : 'auto',
                disabled,
                onChange: (event) => update('asrVad', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'auto', label: 'auto（有 Silero 就用）' },
                { value: 'silero', label: 'Silero VAD' },
                { value: 'energy', label: '响度阈值' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

            draft.values.asrVad === 'energy'
              ? h(Row, { label: '响度阈值（dB）', hint: '只对响度阈值生效：低于这个分贝的声音当成静音。默认 -42，调高更安静但容易漏台词。' },
                h('input', {
                  type: 'number',
                  min: -80,
                  max: 0,
                  step: 1,
                  value: String(Number.isFinite(draft.values.asrVadThreshold) ? draft.values.asrVadThreshold : -42),
                  disabled,
                  onChange: (event) => update('asrVadThreshold', Number(event.target.value)),
                  style: inputStyle(disabled),
                }))
              : null,

            h(Row, { label: '情绪打标', hint: '给每句台词标上情绪（开心/害怕/生气…）。需要 SenseVoice 权重；没有权重只是没有情绪，不影响转写。' },
              h(Toggle, {
                label: '标出这句话的情绪',
                checked: draft.values.asrTags !== false,
                disabled,
                onChange: (on) => update('asrTags', on),
              })),

            h(Row, { label: '声音事件', hint: '识别敲门、脚步、警报这类声音并单独记一条，剧情游戏里它们常常比台词更早给线索。' },
              h(Toggle, {
                label: '识别具体的音效',
                checked: draft.values.asrSounds !== false,
                disabled,
                onChange: (on) => update('asrSounds', on),
              })),

            asrEngine !== 'dsh-speech' && asrEngine !== 'deepseek-asr' && !qwenCloudAsr
              ? h(Row, { label: '编造过滤', hint: '转写引擎遇到音乐和噪声时可能凭空生成文字（水印、循环音节等）。打开后会过滤可疑转写；DSH 内置 SenseVoice 与云端引擎不经过此处过滤。' },
                h(Toggle, {
                  label: '丢掉像是编出来的转写',
                  checked: draft.values.asrArtifactFilter !== false,
                  disabled,
                  onChange: (on) => update('asrArtifactFilter', on),
                }))
              : null)

          : null,

        h(Row, { label: '记住剧情', hint: '一个游戏一个空间：谁是谁、发生了什么、还有什么没解开。每条唤醒前都会带上这段摘要，所以它不用每次从一张截图重新认人。记住的内容会写成本地文件。' },
          h(Toggle, {
            label: '为这个游戏保留剧情记忆',
            checked: draft.values.memoryEnabled !== false,
            disabled,
            onChange: (on) => update('memoryEnabled', on),
          })),

        draft.values.memoryEnabled !== false
          ? [
            h(Row, { label: '按视频标题分区', hint: '仅在指定窗口采集时生效。看视频时开启后，用真实窗口标题作为记忆空间；标题变化会自动切换。游戏标题频繁变化时不要开，默认关闭。手填记忆空间优先于此开关。' },
              h(Toggle, {
                label: '看视频时按标题隔离记忆',
                checked: draft.values.memoryByVideoTitle === true,
                disabled,
                onChange: (on) => update('memoryByVideoTitle', on),
              })),

            h(Row, { label: '自动记人物', hint: '只认「ASR 热词」里声明的名字：出现两次才记一条。默认关。不说话人标记格式——每个游戏都不一样，写死在代码里只会认错。' },
              h(Toggle, {
                label: '看到新名字就记一条',
                checked: draft.values.memoryAutoCharacter === true,
                disabled,
                onChange: (on) => update('memoryAutoCharacter', on),
              })),

            h(Row, { label: '记忆空间', hint: '手填时优先使用这个文件夹；留空时默认按进程名分区，开启「按视频标题分区」后则按真实窗口标题分区。' },
              h('input', {
                type: 'text',
                value: String(draft.values.memorySpace || ''),
                placeholder: '留空自动（游戏取进程名，视频可取标题）',
                disabled,
                onChange: (event) => update('memorySpace', event.target.value),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '人物事实条数', hint: '唤醒摘要里每个人物后面带几条记忆事实（0–2）；0 = 只留名字与身份。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 2,
                step: 1,
                value: String(draft.values.memoryFactsPerCharacter ?? 2),
                disabled,
                onChange: (event) => update('memoryFactsPerCharacter', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '写入上限', hint: '每 10 分钟最多新增几条记忆，默认 3。改动已有条目、关闭已解开的伏笔不受这个限制。' },
              h('input', {
                type: 'number',
                min: 1,
                max: 20,
                step: 1,
                value: String(draft.values.memoryWritesPer10Min ?? 3),
                disabled,
                onChange: (event) => update('memoryWritesPer10Min', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '记忆文件夹', hint: '打开当前视频/游戏的空间，或打开记忆库根目录查看所有空间。文件夹不存在时会先建。' },
              h('div', {
                style: { display: 'flex', alignItems: 'center', gap: '10px', flexWrap: 'wrap' },
              },
              h('button', {
                type: 'button',
                onClick: () => openMemoryFolder(false),
                disabled: memoryOpen.status === 'busy',
                style: {
                  padding: '5px 12px',
                  fontSize: '12px',
                  color: text.primary,
                  background: surface.buttonBg,
                  border: surface.border,
                  borderRadius: surface.radius,
                  cursor: memoryOpen.status === 'busy' ? 'wait' : 'pointer',
                },
              }, memoryOpen.status === 'busy' ? '打开中…' : '打开当前空间'),
              h('button', {
                type: 'button',
                onClick: () => openMemoryFolder(true),
                disabled: memoryOpen.status === 'busy',
                style: {
                  padding: '5px 12px',
                  fontSize: '12px',
                  color: text.primary,
                  background: surface.buttonBg,
                  border: surface.border,
                  borderRadius: surface.radius,
                  cursor: memoryOpen.status === 'busy' ? 'wait' : 'pointer',
                },
              }, '打开记忆库'),
              memoryOpen.status === 'done'
                ? h('span', {
                  style: { fontSize: '11.5px', color: text.secondary, wordBreak: 'break-all' },
                }, memoryOpen.path)
                : null,
              memoryOpen.status === 'error'
                ? h('span', { style: { fontSize: '11.5px', color: text.danger } }, memoryOpen.error)
                : null)),
          ]
          : null,

        h(Row, { label: '启用全局记忆', hint: '跨游戏、跨会话的全局记忆：每个游戏的摘要与事实同步进 memory/_global/ 的全局库，问起另一个游戏时先查全局索引。默认关；打开后所有内容都写成本地 JSON，可手动备份或删除。' },
          h(Toggle, {
            label: '启用全局记忆',
            checked: draft.values.globalMemoryEnabled === true,
            disabled,
            onChange: (on) => update('globalMemoryEnabled', on),
          })),

        draft.values.globalMemoryEnabled === true
          ? [
            h(Row, { label: '自动写入全局记忆', hint: '默认只同步整理后的前情：一局一张卡，卡里带游戏名、进度、人物和未解，避免逐条事件把全局库塞满。想保留逐条记录可把 globalMemoryMirrorMode 设为 raw；关掉后只能靠 global_memory 手动记。' },
              h(Toggle, {
                label: '自动同步本游戏的记忆',
                checked: draft.values.globalMemoryAutoWrite !== false,
                disabled,
                onChange: (on) => update('globalMemoryAutoWrite', on),
              })),

            h(Row, { label: '唤醒时注入全局摘要', hint: '每条唤醒前带一小段全局记忆（每个游戏一条摘要 + 最近几条事实）。关掉后只有主动调用 global_memory 才会用到全局记忆。' },
              h(Toggle, {
                label: '在唤醒里带全局记忆',
                checked: draft.values.globalMemoryInject !== false,
                disabled,
                onChange: (on) => update('globalMemoryInject', on),
              })),

            h(Row, { label: '全局摘要字数上限', hint: '注入的全局记忆最多多少字（120–1200）。太大挤占台词上下文，360 一般够用。' },
              h('input', {
                type: 'number',
                min: 120,
                max: 1200,
                step: 20,
                value: String(draft.values.globalMemoryMaxChars ?? 360),
                disabled,
                onChange: (event) => update('globalMemoryMaxChars', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '全局记忆保留条数', hint: '全局库最多保留多少条事实（20–5000）。超出时先丢最旧的事件；摘要、前情与未解优先保留。' },
              h('input', {
                type: 'number',
                min: 20,
                max: 5000,
                step: 20,
                value: String(draft.values.globalMemoryMaxFacts ?? 800),
                disabled,
                onChange: (event) => update('globalMemoryMaxFacts', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '跨游戏召回条数', hint: 'global_memory 搜索默认返回几条（1–20）。' },
              h('input', {
                type: 'number',
                min: 1,
                max: 20,
                step: 1,
                value: String(draft.values.globalMemoryRecallLimit ?? 6),
                disabled,
                onChange: (event) => update('globalMemoryRecallLimit', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '全局记忆清理天数', hint: '事件类事实超过这么多天自动清理；0 = 永久保留。摘要与未解伏笔不受影响。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 3650,
                step: 30,
                value: String(draft.values.globalMemoryRetentionDays ?? 0),
                disabled,
                onChange: (event) => update('globalMemoryRetentionDays', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '自动压缩全局记忆', hint: '全局库变大时自动压缩：每个游戏只留最新一段前情、人物与未解伏笔照旧，最旧的事件移进归档而不是直接丢掉。默认开。' },
              h(Toggle, {
                label: '自动压缩，不让它无限堆',
                checked: draft.values.globalMemoryCompactEnabled !== false,
                disabled,
                onChange: (on) => update('globalMemoryCompactEnabled', on),
              })),

            h(Row, { label: '单个游戏保留条数', hint: '一个游戏在全局热库里最多留多少条（20–1000）。超出的先归档最旧的事件；摘要、人物、未解伏笔优先保留。' },
              h('input', {
                type: 'number',
                min: 20,
                max: 1000,
                step: 10,
                value: String(draft.values.globalMemoryMaxFactsPerScope ?? 120),
                disabled,
                onChange: (event) => update('globalMemoryMaxFactsPerScope', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '压缩时保留归档', hint: '被压缩掉的事实写进 memory/_global/archive/ 的按月 JSONL，不销毁；需要时可手动找回。默认开。' },
              h(Toggle, {
                label: '把压掉的记忆存档',
                checked: draft.values.globalMemoryArchive !== false,
                disabled,
                onChange: (on) => update('globalMemoryArchive', on),
              })),

            h(Row, { label: '归档保留天数', hint: '归档文件超过这么多天自动删除；0 = 永久保留。默认 180 天。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 3650,
                step: 30,
                value: String(draft.values.globalMemoryArchiveKeepDays ?? 180),
                disabled,
                onChange: (event) => update('globalMemoryArchiveKeepDays', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
          ]
          : null,

        h(Row, { label: '决策日志', hint: '把每次唤醒、吐槽、回复和气泡排队写进 logs/decisions-日期.jsonl。复盘时不用再从会话反推「记忆有没有写」「气泡被没被覆盖」。默认开。' },
          h(Toggle, {
            label: '记录决策日志',
            checked: draft.values.decisionLog !== false,
            disabled,
            onChange: (on) => update('decisionLog', on),
          })),

        h(Row, { label: '总开关', hint: '打开后才会启动 embed 侧车。缺模型或侧车失败时自动禁用，不影响其它功能。' },
          h(Toggle, {
            label: '启用语义去重与召回',
            checked: draft.values.semanticEnabled === true,
            disabled,
            onChange: (on) => update('semanticEnabled', on),
          })),

        draft.values.semanticEnabled === true
          ? [
            h(Row, { label: '影子模式', hint: '只算分、只写日志，不改变任何输出。先用日志确认阈值再关闭。' },
              h(Toggle, {
                label: '只记录，不拦截',
                checked: draft.values.semanticShadow !== false,
                disabled,
                onChange: (on) => update('semanticShadow', on),
              })),

            h(Row, { label: '语义去重', hint: '自动桌宠句与最近说过的话算余弦，超过阈值就不发。聊天正文与 🧩 解谜句不受影响。阈值越大越严格，0.92 约等于「几乎同一句」。' },
              h('input', {
                type: 'number', min: 0.6, max: 0.99, step: 0.01,
                value: String(draft.values.semanticDedupThreshold ?? 0.92),
                disabled,
                onChange: (event) => update('semanticDedupThreshold', Number(event.target.value)),
                style: inputStyle(disabled),
              }),
              h('input', {
                type: 'number', min: 0, max: 3600, step: 30,
                title: '只和这个窗口内说过的话比较（秒）',
                value: String(draft.values.semanticDedupWindowSec ?? 600),
                disabled,
                onChange: (event) => update('semanticDedupWindowSec', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '语义召回', hint: '唤醒时按当前画面与台词检索旧记忆，只挑最相关的几条放进提示。预算用完即止，不硬切半句。' },
              h('input', {
                type: 'number', min: 0.3, max: 0.95, step: 0.01,
                title: '最低相关度',
                value: String(draft.values.semanticRecallThreshold ?? 0.6),
                disabled,
                onChange: (event) => update('semanticRecallThreshold', Number(event.target.value)),
                style: inputStyle(disabled),
              }),
              h('input', {
                type: 'number', min: 1, max: 5, step: 1,
                title: '每次最多几条',
                value: String(draft.values.semanticRecallTopN ?? 3),
                disabled,
                onChange: (event) => update('semanticRecallTopN', Number(event.target.value)),
                style: inputStyle(disabled),
              }),
              h('input', {
                type: 'number', min: 0, max: 400, step: 20,
                title: '字符预算',
                value: String(draft.values.semanticRecallBudget ?? 180),
                disabled,
                onChange: (event) => update('semanticRecallBudget', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '侧车', hint: '模型目录留空时自动找 embed/models/bge-small-zh-v1.5-int8。仓库不带权重，用 tools/get-embed-model.ps1 下载。' },
              h('input', {
                type: 'text',
                value: String(draft.values.semanticModelPath || ''),
                placeholder: '留空自动',
                disabled,
                onChange: (event) => update('semanticModelPath', event.target.value),
                style: inputStyle(disabled),
              }),
              h('input', {
                type: 'number', min: 1024, max: 65535, step: 1,
                title: '端口',
                value: String(draft.values.semanticServicePort ?? 8769),
                disabled,
                onChange: (event) => update('semanticServicePort', Number(event.target.value)),
                style: inputStyle(disabled),
              }),
              h('input', {
                type: 'number', min: 50, max: 2000, step: 50,
                title: '单次超时（毫秒）',
                value: String(draft.values.semanticTimeoutMs ?? 300),
                disabled,
                onChange: (event) => update('semanticTimeoutMs', Number(event.target.value)),
                style: inputStyle(disabled),
              })),
          ]
          : null,

        h(Row, { label: '保留时长（往回查多久）', hint: '这不是记性，是回看窗口：卡关后回头找线索、玩家说「刚才那个」，以及线索簿里的证据帧，都靠它还在不在。档位按实测节奏换算（约 4 秒一张截图、6 秒一句台词、2 秒一条事件），选中即生效；切到自定义才显示四个环形缓冲的具体数值。' },
          h('div', { role: 'radiogroup', 'aria-label': '保留时长', style: { display: 'inline-flex', gap: '6px', flexWrap: 'wrap' } },
            renderModeButtons(RETENTION_OPTIONS, {
              value: retentionPresetValue(draft.values.retentionPreset),
              disabled,
              onChange: (value) => update('retentionPreset', value),
            }))),

        retentionPresetValue(draft.values.retentionPreset) === 'custom'
          ? [
          h(Row, { label: '磁盘保留帧数', hint: '磁盘上最多留几张截图，超出按时间淘汰最旧的（被线索钉住的证据帧不淘汰）。默认 60，范围 1–4500；4500 帧约 5 小时，磁盘约 1.9 GB。' },
            h('input', {
              type: 'number',
              min: 1,
              max: 4500,
              step: 1,
              value: String(draft.values.keepFrames ?? 60),
              disabled,
              onChange: (event) => update('keepFrames', Number(event.target.value)),
              style: inputStyle(disabled),
            })),

          h(Row, { label: '拼图取帧上限', hint: '内存里记住多少张帧；game_look 的 frames:N 从这里取。默认 60，范围 2–4500。' },
            h('input', {
              type: 'number',
              min: 2,
              max: 4500,
              step: 1,
              value: String(draft.values.frameHistory ?? 60),
              disabled,
              onChange: (event) => update('frameHistory', Number(event.target.value)),
              style: inputStyle(disabled),
            })),

          h(Row, { label: '事件队列容量', hint: '时间线里最多留多少条事件（画面变化 + 屏幕文字 + 语音）。改完在下次打开盯屏时生效。默认 500，范围 50–9000；9000 条约 5 小时。' },
            h('input', {
              type: 'number',
              min: 50,
              max: 9000,
              step: 50,
              value: String(draft.values.eventCapacity ?? 500),
              disabled,
              onChange: (event) => update('eventCapacity', Number(event.target.value)),
              style: inputStyle(disabled),
            })),

          h(Row, { label: '文字事件条数', hint: '屏幕文字历史保留多少条，game_look / game_events 会用到。默认 200，范围 20–3000；3000 条约 5 小时台词。' },
            h('input', {
              type: 'number',
              min: 20,
              max: 3000,
              step: 10,
              value: String(draft.values.keepTextEvents ?? 200),
              disabled,
              onChange: (event) => update('keepTextEvents', Number(event.target.value)),
              style: inputStyle(disabled),
            })),

          h(Row, { label: '预估磁盘占用', hint: '只算磁盘上的截图（被线索钉住的证据帧额外常驻）；文字和事件在内存里，不占磁盘。按磁盘现有截图的平均大小估。' },
            h('div', { style: { fontSize: '12px', color: text.secondary } }, estimateRetentionDisk(draft.values, retention.data, frameBytesForEstimate(retention.data)))),
          ]
          : h(Row, { label: '本档保留', hint: '由档位换算出的四个环形缓冲上限，超出按时间淘汰最旧的；事件条数在下次打开盯屏、队列重建时生效。' },
            h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
              retentionPlanRow(retention.data, retentionPresetValue(draft.values.retentionPreset)),
              h('div', { style: { fontSize: '12px', color: text.secondary } },
                estimateRetentionDisk(draft.values, retention.data, frameBytesForEstimate(retention.data))),
            )),

        h(Row, { label: '复用专用盯屏对话', hint: '开启时，主动提醒始终发到同一个陪看对话，找不到时在首次发送前创建。关闭时优先使用已绑定对话。' },
          h(Toggle, {
            label: '复用专用盯屏对话',
            checked: draft.values.dedicatedWatchDialogue === true,
            disabled,
            onChange: (on) => update('dedicatedWatchDialogue', on),
          })),

        h(Row, { label: '全局影子运行', hint: '开启后，唤醒与吐槽都会照常组装并写入 wake-shadow / banter-shadow 决策日志，但不发送给模型、不播报；用于第一批调参后的无副作用对照。' },
          h(Toggle, {
            label: '只记录，不发送',
            checked: draft.values.shadowMode === true,
            disabled,
            onChange: (on) => update('shadowMode', on),
          })),

        h(Row, { label: '显示在哪', hint: '把陪看的一句话交给外部窗口显示：dsh-pet 是现成的桌面宠物；鱼你一起（dsh-fish-withu）是同一进程里的新桌宠；独立桌宠是 standalone-pet 应用；Webhook 留给自建 Live2D，按 JSON 收。' },
          h('select', {
            value: petKind,
            disabled,
            onChange: (event) => update('petBackend', event.target.value),
            style: inputStyle(disabled),
          }, [
            { value: 'off', label: '关闭' },
            { value: 'dsh-pet', label: 'dsh-pet 桌宠' },
            { value: 'fish-withu', label: '鱼你一起（dsh-fish-withu）' },
            { value: 'webhook', label: 'Webhook（自建）' },
            { value: 'standalone', label: '独立桌宠（standalone-pet）' },
          ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

        petKind !== 'off'
          ? fieldList(
            h(Row, { label: '宠物名称', hint: 'dsh-pet 里的宠物 id，默认 main；webhook / 独立桌宠 / 鱼你一起忽略此项。' },
              h('input', {
                type: 'text',
                value: String(draft.values.petName || 'main'),
                placeholder: 'main',
                disabled,
                onChange: (event) => update('petName', event.target.value),
                style: inputStyle(disabled),
              })),

            h(Row, { label: '裁切与排队交给桌宠（鱼你一起）', hint: '仅对「鱼你一起」有效。开启后由桌宠按自己的每段字数拆条并排队，关闭后恢复本地气泡设置。HUD 读数仍使用本地设置。' },
              h(Toggle, {
                label: '把拆条和排队都交给桌宠',
                checked: draft.values.petDelegateToPet === true,
                disabled,
                onChange: (on) => update('petDelegateToPet', on),
              })),

            showLocalBubbles && h(Row, { label: '显示时长（毫秒）', hint: isFishWithU ? '本地队列发送气泡的最短间隔，至少 3000 毫秒；实际显示时长由鱼你一起决定。' : '这句话在宠物头顶停留多久，默认 8000。' },
              h('input', {
                type: 'number',
                min: 1000,
                max: 60000,
                step: 500,
                value: String(draft.values.petDurationMs ?? 8000),
                disabled,
                onChange: (event) => update('petDurationMs', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            showLocalBubbles && h(Row, { label: '气泡字数上限', hint: '一句话最多显示多少可见字符（16–28），超出按句子断点裁掉；陪看硬上限 28，解谜硬上限 32。' },
              h('input', {
                type: 'number',
                min: 16,
                max: 28,
                step: 1,
                value: String(draft.values.petMaxChars ?? 28),
                disabled,
                onChange: (event) => update('petMaxChars', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            showLocalBubbles && h(Row, { label: '长回复拆条', hint: '只有一句话超过气泡上限时才按句拆成最多几条完整气泡；没到上限就一句话说完，逗号、引号都不算拆分点。0 = 退回旧行为（按句子断点裁掉）。' },
              h('input', {
                type: 'number',
                min: 0,
                max: 3,
                step: 1,
                value: String(draft.values.petSplitSegments ?? 3),
                disabled,
                onChange: (event) => update('petSplitSegments', Number(event.target.value)),
                style: inputStyle(disabled),
              })),

            h(Row, { fieldId: 'petDeliveryMode', label: t('petDeliveryMode'), hint: t('petDeliveryHint') },
              h('div', { role: 'radiogroup', 'aria-label': t('petDeliveryMode'), style: { display: 'inline-flex', gap: '6px', flexWrap: 'wrap' } },
                renderModeButtons([
                  { value: false, label: t('petDeliveryAll') },
                  { value: true, label: t('petDeliveryMarked') },
                ], { value: markedOnly, disabled, onChange: selectPetDelivery }))),

            h(Row, { fieldId: 'petActionTags', label: t('petActionTags'), hint: t('petActionTagsHint') },
              h(Toggle, {
                label: t('petActionTagsToggle'),
                checked: draft.values.petAnimations !== false,
                disabled,
                onChange: (on) => update('petAnimations', on),
              })),

            h(Row, { label: '念出来', hint: '让桌宠用自己的语音通道把这句话读出来（dsh-pet / 独立桌宠支持，会占用一点音色合成时间）；鱼你一起按它自己的「声音」设置念，这里的开关不影响它。' },
              h(Toggle, {
                label: '用宠物的声音读出来',
                checked: draft.values.petSpeak !== false,
                disabled,
                onChange: (on) => update('petSpeak', on),
              })),

            markedOnly ? h(Row, { label: '聊天回复也上桌宠', hint: t('petChatHint') },
              h(Toggle, {
                label: '把聊天回复也放到桌宠',
                checked: draft.values.petChatReplyEnabled !== false,
                disabled,
                onChange: (on) => update('petChatReplyEnabled', on),
              })) : null,

            h(Row, { label: '人味（实验）', hint: '给 🐟 气泡的正文加一个没用的语气字（啊 / 啦 / 嘛 / 的），像真人说话那样松一点。只加字，不改内容、不碰数字与引号；谜题句、事实句和恐怖/告别场景一律不动；加上去会超字数就整句放弃。同一个节拍永远得到同一句。默认关。' },
              h(Toggle, {
                label: '给气泡加一点人味',
                checked: draft.values.toneEnabled === true,
                disabled,
                onChange: (on) => update('toneEnabled', on),
              })),

            draft.values.toneEnabled === true
              ? h(Row, { label: '掰多少', hint: '轻：大约六句里挂一次尾巴；中：三句里一次，短句更容易被犹豫断一下。两种都只加一两个字。' },
                h('select', {
                  value: draft.values.toneStrength === 'normal' ? 'normal' : 'light',
                  disabled,
                  onChange: (event) => update('toneStrength', event.target.value),
                  style: inputStyle(disabled),
                }, [
                  { value: 'light', label: '轻（默认）' },
                  { value: 'normal', label: '中' },
                ].map((option) => h('option', { key: option.value, value: option.value }, option.label))))
              : null,

            draft.values.toneEnabled === true
              ? h(Row, { label: '语气词禁区', hint: '两道「整句不动」的保护，默认都开。第一道：句子里出现中文引号「」『』、冒号或数字就整句不加语气字——这种形状多半是线索、标签或「角色：台词」；剧情向游戏几乎句句带引号时可以关掉它（代码块和链接始终不动）。第二道：句子里出现 死/杀/血/哭/告别/对不起 这类词就整句不动，免得在悼词后面笑出来。' },
                h('div', { style: { display: 'flex', flexDirection: 'column', gap: '6px' } },
                  h(Toggle, {
                    label: '带引号、冒号、数字的句子不动',
                    checked: draft.values.toneGuardSpans !== false,
                    disabled,
                    onChange: (on) => update('toneGuardSpans', on),
                  }),
                  h(Toggle, {
                    label: '死亡、告别类的句子不动',
                    checked: draft.values.toneGuardSerious !== false,
                    disabled,
                    onChange: (on) => update('toneGuardSerious', on),
                  })))
              : null,

            h(Row, { label: '吐槽模式', hint: '按台词：有对白才吐槽；按玩法事实：只对 HUD 中确认的事件开口，替代普通画面唤醒；关闭只停独立吐槽。' },
              h('select', {
                'aria-label': '吐槽模式',
                value: ['lines', 'facts'].includes(draft.values.banterMode) ? draft.values.banterMode : 'off',
                disabled,
                onChange: (event) => update('banterMode', event.target.value),
                style: inputStyle(disabled),
              }, [
                { value: 'off', label: '关闭' },
                { value: 'lines', label: '按台词吐槽' },
                { value: 'facts', label: '按玩法事实（试验）' },
              ].map((option) => h('option', { key: option.value, value: option.value }, option.label))),
              draft.values.shadowMode === true ? h('button', {
                type: 'button', className: 'fgc-link',
                onClick: () => setLocation({ page: '提醒', query: '', target: '全局影子运行' }),
              }, t('banterShadowNotice')) : null),

            draft.values.banterMode === 'facts' ? fieldList(
              h(Row, { label: 'HUD 区域', hint: '框住波次、目标或结算文字。玩法事实识别需要窗口采集、文字识别和主动提醒。' },
                h(RegionPicker, {
                  label: 'HUD 区域', value: draft.values.hudRect || '', disabled,
                  referenceHint: '请使用完整游戏窗口内容的截图，框住显示波次、目标或结算文字的位置。',
                  onChange: value => update('hudRect', value),
                })),
              h(Row, { label: '影子验证', hint: '只在决策日志的 fact-candidate / banter-shadow 记录识别结果与拟发送内容，不唤醒模型、不播报。' },
                h(Toggle, { label: '影子验证', checked: draft.values.banterShadow === true, disabled, onChange: (on) => update('banterShadow', on) })),
              h(Row, { label: '事实吐槽间隔（秒）' }, h('input', { type: 'number', min: 30, max: 600, step: 10,
                value: String(draft.values.banterEverySec ?? 90), disabled,
                onChange: (event) => update('banterEverySec', Number(event.target.value)), style: inputStyle(disabled) }))) : null,

            draft.values.banterMode === 'lines'
              ? fieldList(
                h(Row, { label: '吐槽间隔（秒）', hint: '两次吐槽之间至少隔多久，默认 90 秒；太小会刷屏也很费 token。' },
                  h('input', {
                    type: 'number',
                    min: 30,
                    max: 600,
                    step: 10,
                    value: String(draft.values.banterEverySec ?? 90),
                    disabled,
                    onChange: (event) => update('banterEverySec', Number(event.target.value)),
                    style: inputStyle(disabled),
                  })),

                h(Row, { label: '节奏', hint: '自适应：按场景、你是否刚在操作、上一句多长来决定下一次开口；固定：完全按上面的间隔。' },
                  h('select', {
                    value: draft.values.banterPace === 'fixed' ? 'fixed' : 'adaptive',
                    disabled,
                    onChange: (event) => update('banterPace', event.target.value),
                    style: inputStyle(disabled),
                  }, [
                    { value: 'adaptive', label: '自适应（推荐）' },
                    { value: 'fixed', label: '固定间隔' },
                  ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

                h(Row, { label: '什么时候开口', hint: '攒够就说：每两句像样的台词就能开口，热闹但难免有几句子废话。有戏才说：还要画面变化够大或音效够炸，安静、更准，但剧情平的时候可能几分钟不出声。浏览器界面文字不算台词。' },
                  h('select', {
                    value: draft.values.banterTrigger === 'events' ? 'events' : 'lines',
                    disabled,
                    onChange: (event) => update('banterTrigger', event.target.value),
                    style: inputStyle(disabled),
                  }, [
                    { value: 'lines', label: '攒够就说（热闹）' },
                    { value: 'events', label: '有戏才说（安静）' },
                  ].map((option) => h('option', { key: option.value, value: option.value }, option.label)))),

                (draft.values.banterTrigger === 'events')
                  ? h(Row, { label: '开腔门槛', hint: '0–100 的“值得说”评分：三句台词约 50 分，一次大画面变化 +25，一声突发音效 +25。门槛越高越沉默。默认 50。' },
                    h('input', {
                      type: 'number',
                      min: 20,
                      max: 100,
                      step: 5,
                      'aria-label': '开腔门槛',
                      value: String(draft.values.banterMinScore ?? 50),
                      disabled,
                      onChange: (event) => update('banterMinScore', Number(event.target.value)),
                      style: inputStyle(disabled),
                    }))
                  : null,

                h(Row, { label: '取词窗口（秒）', hint: '吐槽时回看最近多少秒的台词做素材，默认 30 秒。' },
                  h('input', {
                    type: 'number',
                    min: 10,
                    max: 120,
                    step: 5,
                    value: String(draft.values.banterWindowSec ?? 30),
                    disabled,
                    onChange: (event) => update('banterWindowSec', Number(event.target.value)),
                    style: inputStyle(disabled),
                  })),

                h(Row, { label: '自定义吐槽指令', hint: '替掉内置的那句：内置要求「优先吐反差、40 字以内、别复述、别剧透」。台词素材和「不要重复刚说过的梗」由插件自动附上；🐟 标记规则也一直自动追加，不用自己写。' },
                  h(Toggle, {
                    label: '使用自定义指令',
                    checked: draft.values.useCustomBanterPrompt === true,
                    disabled,
                    onChange: (on) => update('useCustomBanterPrompt', on),
                  })),

                draft.values.useCustomBanterPrompt === true
                  ? h(Row, { label: '吐槽指令', hint: '只写「怎么吐槽」，最多 300 字；留空继续用默认。' },
                    h('textarea', {
                      value: String(draft.values.banterPrompt || ''),
                      placeholder: '例如：用两三句更损一点的口吻吐槽，允许调侃我操作，不要引用原文，二十到六十字。',
                      rows: 3,
                      disabled,
                      onChange: (event) => update('banterPrompt', event.target.value),
                      style: {
                        ...inputStyle(disabled),
                        resize: 'vertical',
                        fontFamily: 'inherit',
                        lineHeight: 1.5,
                      },
                    }))
                  : null)
              : null,

            h(Row, { label: '附带画面', hint: '默认关：你本来就看着那一帧，气泡再贴一张只是重复。想让它带图时再打开。' },
              h(Toggle, {
                label: '气泡里带上当前画面',
                checked: draft.values.petWithFrame === true,
                disabled,
                onChange: (on) => update('petWithFrame', on),
              })),

            petKind === 'standalone'
              ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                h(Row, { label: '独立桌宠端口', hint: '独立桌宠只监听 127.0.0.1；默认就是它自己的 17890，如果应用配置里改过 port，这里也改成同一个值。' },
                  h('input', {
                    type: 'number',
                    min: 1024,
                    max: 65535,
                    step: 1,
                    value: String(draft.values.standalonePort ?? 17890),
                    disabled,
                    onChange: (event) => update('standalonePort', Number(event.target.value)),
                    style: inputStyle(disabled),
                  })),
                h(Row, { label: '配对令牌', hint: '独立桌宠的 48 位十六进制配对令牌。留空时自动读取 %LOCALAPPDATA%\\dsh-standalone-pet\\config.json 里的 token；应用用了别的 profile 或读取失败时在这里填写。' },
                  h('input', {
                    type: 'password',
                    value: String(draft.values.standaloneToken || ''),
                    placeholder: '留空自动读取应用配置',
                    disabled,
                    onChange: (event) => update('standaloneToken', event.target.value),
                    style: inputStyle(disabled),
                  })),
                h(Row, { label: '连接与测试' }, h(StandalonePanel, null)))
              : petKind === 'fish-withu'
                ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: '10px' } },
                  h(Row, { label: '脚本', hint: '把句尾的（吓）（困）（吃）（乐）（尬）（疑）翻译成她的情绪参数和身体指令：〔＞＜〕〔闭眼〕〔微笑〕〔得意〕〔冷汗〕〔圈圈眼〕；谜题提示会带头〔眼镜 竖食指〕。关掉就只发文字。' },
                    h(Toggle, {
                      label: '让鱼你一起按脚本演',
                      checked: draft.values.fishWithUScript !== false,
                      disabled,
                      onChange: (on) => update('fishWithUScript', on),
                    })),
                  h(Row, { label: '语气词', hint: '在句子前面加（轻笑）（喘气）（叹气）（清嗓子）这类语气词。只对 MiniMax speech-2.8 系列生效，而且真的会出声；收尾/告别场景建议关。需要先打开上面的脚本开关。' },
                    h(Toggle, {
                      label: '给她的声音加语气词',
                      checked: draft.values.fishWithUTone === true,
                      disabled: disabled || draft.values.fishWithUScript === false,
                      onChange: (on) => update('fishWithUTone', on),
                    })),
                  h(Row, { label: '连接与测试', hint: '鱼你一起和本插件跑在同一个 DSH 进程里，不用填端口或令牌；这里只看它有没有加载、窗口有没有就绪，也可以发一条测试气泡。没加载时先去「插件」里启用 dsh-fish-withu。' },
                    h(FishWithUPanel, null)))
                : h(Row, { label: '后端地址', hint: '留空自动用本机 http://127.0.0.1:<当前端口>（dsh-pet 就挂在这里）；webhook 后端必须填。' },
                h('input', {
                  type: 'text',
                  value: String(draft.values.petEndpoint || ''),
                  placeholder: '留空自动；webhook 填例如 http://127.0.0.1:9000/say',
                  disabled,
                  onChange: (event) => update('petEndpoint', event.target.value),
                  style: inputStyle(disabled),
                })))
          : null,

        h(Row, {
          label: '检查当前环境',
          hint: '一次性检查：盯屏在不在采样、有没有存下帧、OCR 读没读到字、系统声音在不在采、ASR 有没有转出句子。只读，不改配置，也不替你开盯屏。',
        },
          h(SelfCheck, null)),

      ]

      const footer = h('footer', { className: 'fgc-savebar' },
          h('span', { role: 'status', style: { flex: '1 1 160px', fontSize: '13px', color: statusColor } },
            !writable ? '当前配置只读' : state.message || (dirty ? '有未保存的修改' : '所有修改已保存')),
          h('button', {
            type: 'button',
            onClick: save,
            disabled: disabled || !dirty,
            style: {
              padding: '7px 18px',
              fontSize: '13px',
              fontWeight: 600,
              color: text.primary,
              background: 'var(--dsw-alias-button-ghost-active-fill)',
              border: '1px solid var(--dsw-alias-button-ghost-active-border)',
              borderRadius: surface.radius,
              cursor: disabled || !dirty ? 'not-allowed' : 'pointer',
              opacity: disabled || !dirty ? 0.5 : 1,
            },
          }, state.phase === 'saving' ? '保存中…' : '保存'),
          h('button', {
            type: 'button',
            onClick: revert,
            disabled: disabled || !dirty,
            style: {
              padding: '7px 14px',
              fontSize: '13px',
              color: text.primary,
              background: surface.buttonBg,
              border: surface.border,
              borderRadius: surface.radius,
              cursor: disabled || !dirty ? 'not-allowed' : 'pointer',
              opacity: disabled || !dirty ? 0.5 : 1,
            },
          }, '撤销修改'),
      )

      return h(SettingsLayout, { fields, footer, location, navigate: setLocation, t })
    }

    /** Subscribe to a Host form without requiring a particular React version. */
    function useFormSnapshot(form) {
      // The subscribe/getSnapshot pair must stay referentially stable across
      // renders, so build it once per form instead of binding inline.
      const api = React.useMemo
        ? React.useMemo(() => ({
          subscribe: (listener) => form.subscribe(listener),
          getSnapshot: () => form.getSnapshot(),
        }), [form])
        : {
          subscribe: (listener) => form.subscribe(listener),
          getSnapshot: () => form.getSnapshot(),
        }
      const useSync = React.useSyncExternalStore
      const [fallback, setFallback] = React.useState(() => api.getSnapshot())
      React.useEffect(() => {
        if (typeof useSync === 'function') return undefined
        return api.subscribe(() => setFallback(api.getSnapshot()))
      }, [api])
      if (typeof useSync === 'function') return useSync(api.subscribe, api.getSnapshot)
      return fallback
    }

    /** A page that owns its Host form (Plugins tab and Settings section). */
    function OwnedFormPage(props) {
      const form = props.form
      const snapshot = useFormSnapshot(form)
      return h('div', { style: { padding: '16px 20px' } },
        h('h2', { style: { margin: '0 0 6px', fontSize: '16px', fontWeight: 700, color: text.primary } }, '肥鱼实况'),
        h(ConfigFields, {
          snapshot,
          t: props.t,
          mutate: (ops) => form.mutate(ops),
        }),
      )
    }

    /** The row page inside the bundle page, which hands its form down. */
    function RowConfigPage(props) {
      const form = props && props.form
      if (!form) {
        return h('p', { style: { fontSize: '13px', color: text.secondary } }, '这个入口没有提供配置表单。')
      }
      return h(ConfigFields, { snapshot: form.state, mutate: (ops) => form.mutate(ops), t: props.t })
    }

    /** Build the editable draft from accepted Host values. */
    function buildDraft(values) {
      const next = {}
      for (const key of FIELDS) next[key] = values[key]
      if (next.captureMode !== 'window') next.captureMode = 'screen'
      // Legacy rows never wrote the backend: BitBlt is what they have always run.
      if (next.windowCaptureBackend !== 'wgc') next.windowCaptureBackend = 'bitblt'
      if (next.autoCrop === undefined) next.autoCrop = true
      next.ocrEngine = ocrEngineValue(next.ocrEngine)
      next.ocrQuality = ocrQualityValue(next.ocrQuality)
      next.ocrXiaomiPort = ocrXiaomiPortValue(next.ocrXiaomiPort)
      if (!validOcrXiaomiPort(next.ocrXiaomiPort)) next.ocrXiaomiPort = OCR_XIAOMI_PORT
      if (next.ocrLanguage === undefined) next.ocrLanguage = ''
      if (next.audioSource === undefined) next.audioSource = ''
      if (!isAsrEngine(next.asrEngine)) next.asrEngine = ''
      next.asrQwenDevice = asrQwenDevice(next.asrQwenDevice)
      next.asrQwenModelPath = asrQwenPath(next.asrQwenModelPath)
      next.asrQwenPython = asrQwenPath(next.asrQwenPython)
      if (next.asrModel === undefined) next.asrModel = ''
      if (next.asrDevice !== 'cpu') next.asrDevice = 'cuda'
      if (next.asrComputeType === undefined) next.asrComputeType = 'int8_float16'
      if (next.asrLanguage === undefined) next.asrLanguage = 'zh'
      if (next.asrApiUrl === undefined) next.asrApiUrl = ''
      if (next.asrQwenCloudBaseUrl === undefined) next.asrQwenCloudBaseUrl = 'https://maas.qianwenaiapi.com/api/v1'
      if (next.asrQwenCloudModel === undefined) next.asrQwenCloudModel = 'qwen-audio-3.1-asr-flash'
      if (next.asrHotwords === undefined) next.asrHotwords = ''
      if (next.asrHotwordsByVideo === undefined) next.asrHotwordsByVideo = false
      if (next.dynamicHotwords === undefined) next.dynamicHotwords = false
      if (!Number.isFinite(next.asrMinConfidence)) next.asrMinConfidence = 0.55
      if (!['silero', 'energy'].includes(next.asrVad)) next.asrVad = 'auto'
      if (!Number.isFinite(next.asrVadThreshold)) next.asrVadThreshold = -42
      if (next.asrTags === undefined) next.asrTags = true
      if (next.asrSounds === undefined) next.asrSounds = true
      if (next.asrArtifactFilter === undefined) next.asrArtifactFilter = true
      if (!Number.isFinite(next.wakeSpeechSec)) next.wakeSpeechSec = 15
      if (!Number.isFinite(next.wakeSpeechLines)) next.wakeSpeechLines = 4
      if (next.autoNotify === undefined) next.autoNotify = false
      if (next.textWakeEnabled === undefined) next.textWakeEnabled = true
      next.silentReviewEnabled = next.silentReviewEnabled === true
      if (!Number.isFinite(next.textWakeMinScore)) next.textWakeMinScore = 45
      if (!Number.isFinite(next.textWakeGapSec)) next.textWakeGapSec = 30
      if (!Number.isFinite(next.textWakeMaxPer10Min)) next.textWakeMaxPer10Min = 6
      if (!Number.isFinite(next.textWakeStaticSec)) next.textWakeStaticSec = 20
      if (!Number.isFinite(next.textWakeQuestionScore)) next.textWakeQuestionScore = 25
      if (!Number.isFinite(next.textWakeSurpriseScore)) next.textWakeSurpriseScore = 20
      if (!Number.isFinite(next.textWakeSelfAskScore)) next.textWakeSelfAskScore = 30
      if (next.textWakeUrgentBypass === undefined) next.textWakeUrgentBypass = true
      if (!Number.isFinite(next.textWakeUrgentMinGapSec)) next.textWakeUrgentMinGapSec = 8
      if (!Number.isFinite(next.textWakeUrgentMinScore)) next.textWakeUrgentMinScore = 25
      if (next.echoSplitSentences === undefined) next.echoSplitSentences = true
      if (!Number.isFinite(next.echoMinClauseLength)) next.echoMinClauseLength = 6
      if (!Number.isFinite(next.echoMinClauseSimilarity)) next.echoMinClauseSimilarity = 0.85
      if (next.flashWakeEnabled === undefined) next.flashWakeEnabled = true
      if (!Number.isFinite(next.flashWakeGapSec)) next.flashWakeGapSec = 60
      if (!Number.isFinite(next.flashWakeMaxPer10Min)) next.flashWakeMaxPer10Min = 4
      if (next.scareWakeEnabled === undefined) next.scareWakeEnabled = true
      if (!Number.isFinite(next.scareWakeFallbackSec)) next.scareWakeFallbackSec = 4
      if (next.changeDrift === undefined) next.changeDrift = true
      if (!Number.isFinite(next.changeDriftSec)) next.changeDriftSec = 4
      if (next.wakeMergeWhileBusy === undefined) next.wakeMergeWhileBusy = true
      if (next.notifyMinGapMs === undefined) next.notifyMinGapMs = 45000
      if (next.notifyUnlimited === undefined) next.notifyUnlimited = false
      if (!Number.isFinite(next.notifyMaxPer10Min)) next.notifyMaxPer10Min = 10
      if (!Number.isFinite(next.keepFrames)) next.keepFrames = 60
      if (!Number.isFinite(next.petSplitSegments)) next.petSplitSegments = 3
      if (next.banterPace !== 'fixed' && next.banterPace !== 'adaptive') next.banterPace = 'adaptive'
      if (!Number.isFinite(next.memoryFactsPerCharacter)) next.memoryFactsPerCharacter = 2
      if (next.audioChannels === undefined) next.audioChannels = ''
      if (next.changeLocalCut === undefined) next.changeLocalCut = true
      if (next.changeAreaCut === undefined) next.changeAreaCut = true
      if (next.visionVlm === undefined) next.visionVlm = false
      if (next.visionVlmModel === undefined) next.visionVlmModel = ''
      if (!Number.isFinite(next.visionVlmMaxPer10Min)) next.visionVlmMaxPer10Min = 6
      // 主动唤醒 / 巡场 / 快通道：默认关，数值与 Host schema 一致。
      if (next.visionSalient === undefined) next.visionSalient = false
      if (!Number.isFinite(next.visionSalientMaxPer10Min)) next.visionSalientMaxPer10Min = 12
      if (!Number.isFinite(next.visionSalientGapSec)) next.visionSalientGapSec = 8
      if (!Number.isFinite(next.visionSalientHoldSec)) next.visionSalientHoldSec = 6
      if (next.visionAmbient === undefined) next.visionAmbient = false
      if (!Number.isFinite(next.visionAmbientSec)) next.visionAmbientSec = 30
      if (!Number.isFinite(next.visionAmbientAfterWakeSec)) next.visionAmbientAfterWakeSec = 6
      if (!Number.isFinite(next.visionAmbientMaxPer10Min)) next.visionAmbientMaxPer10Min = 20
      if (next.goreFastChannel === undefined) next.goreFastChannel = false
      // 影子支路：默认全关，数值与 Host schema 一致，未改动的页面存回去等于没开。
      if (next.actionMode === undefined) next.actionMode = 'off'
      if (next.actionModel === undefined) next.actionModel = 'baseline'
      if (!Number.isFinite(next.actionFps)) next.actionFps = 5
      if (!Number.isFinite(next.actionWindowMs)) next.actionWindowMs = 3000
      if (!Number.isFinite(next.actionStrideMs)) next.actionStrideMs = 1000
      if (next.actionRetainDebugFrames === undefined) next.actionRetainDebugFrames = false
      // 动作描述：默认全关，未改动的页面存回去等于没开。
      if (next.actionCaption === undefined) next.actionCaption = 'off'
      if (typeof next.actionCaptionModel !== 'string' || next.actionCaptionModel === '') next.actionCaptionModel = 'qwen3-vl:2b-instruct'
      if (!Number.isFinite(next.actionCaptionMaxPer10Min)) next.actionCaptionMaxPer10Min = 6
      if (!Number.isFinite(next.actionCaptionTimeoutMs)) next.actionCaptionTimeoutMs = 12000
      if (!Number.isFinite(next.actionCaptionStripFrames)) next.actionCaptionStripFrames = 8
      if (next.actionCaptionBackend === undefined) next.actionCaptionBackend = 'local'
      if (typeof next.actionCaptionCloudUrl !== 'string') next.actionCaptionCloudUrl = ''
      if (typeof next.actionCaptionCloudModel !== 'string') next.actionCaptionCloudModel = ''
      if (typeof next.actionCaptionCloudKeyEnv !== 'string') next.actionCaptionCloudKeyEnv = ''
      if (!Number.isFinite(next.actionCaptionCloudTimeoutMs)) next.actionCaptionCloudTimeoutMs = 15000
      if (!Number.isFinite(next.actionCaptionCloudMaxPer10Min)) next.actionCaptionCloudMaxPer10Min = 6
      if (next.actionCaptionCloudConsent === undefined) next.actionCaptionCloudConsent = false
      if (next.actionCaptionCloudAllowUncropped === undefined) next.actionCaptionCloudAllowUncropped = false
      if (next.actionCaptionLogText === undefined) next.actionCaptionLogText = false
      if (next.musicMode === undefined) next.musicMode = 'off'
      if (next.musicModel === undefined) next.musicModel = 'mert_v1_95m'
      if (!Number.isFinite(next.musicWindowMs)) next.musicWindowMs = 5000
      if (!Number.isFinite(next.musicStrideMs)) next.musicStrideMs = 2500
      if (!Number.isFinite(next.musicMinScore)) next.musicMinScore = 0.55
      // 裁剪来源与模型写入：默认跟随旧开关，数值与 Host schema 一致。
      if (next.videoBoxSource === undefined) next.videoBoxSource = ''
      if (!Number.isFinite(next.captureRectModelMaxPer10Min)) next.captureRectModelMaxPer10Min = 3
      if (!Number.isFinite(next.captureRectModelMinIoU)) next.captureRectModelMinIoU = 0.85
      if (!Number.isFinite(next.captureRectModelMinArea)) next.captureRectModelMinArea = 0.15
      if (!Number.isFinite(next.captureRectModelMaxArea)) next.captureRectModelMaxArea = 0.95
      if (!Number.isFinite(next.captureRectModelAspectMin)) next.captureRectModelAspectMin = 0.5
      if (!Number.isFinite(next.captureRectModelAspectMax)) next.captureRectModelAspectMax = 2.6
      if (!Number.isFinite(next.captureRectModelHoldSec)) next.captureRectModelHoldSec = 300
      if (next.captureRectModelAllowClear === undefined) next.captureRectModelAllowClear = true
      if (!Number.isFinite(next.captureRectModelHistory)) next.captureRectModelHistory = 3
      if (!Number.isFinite(next.captureRectModelVerifySec)) next.captureRectModelVerifySec = 15
      // Semantic memory (experiment): same defaults as the Host schema, so an
      // untouched page saves exactly what the Host would have used.
      if (next.semanticEnabled === undefined) next.semanticEnabled = false
      if (next.semanticShadow === undefined) next.semanticShadow = true
      if (next.semanticDedup === undefined) next.semanticDedup = true
      if (!Number.isFinite(next.semanticDedupThreshold)) next.semanticDedupThreshold = 0.92
      if (!Number.isFinite(next.semanticDedupWindowSec)) next.semanticDedupWindowSec = 600
      if (next.semanticRecall === undefined) next.semanticRecall = true
      if (!Number.isFinite(next.semanticRecallThreshold)) next.semanticRecallThreshold = 0.6
      if (!Number.isFinite(next.semanticRecallTopN)) next.semanticRecallTopN = 3
      if (!Number.isFinite(next.semanticRecallBudget)) next.semanticRecallBudget = 180
      if (next.semanticModelPath === undefined) next.semanticModelPath = ''
      if (!Number.isFinite(next.semanticTimeoutMs)) next.semanticTimeoutMs = 300
      if (!Number.isFinite(next.semanticServicePort)) next.semanticServicePort = 8769
      if (!Number.isFinite(next.visionVlmPort)) next.visionVlmPort = 11434
      if (!Number.isFinite(next.frameHistory)) next.frameHistory = 60
      if (!Number.isFinite(next.eventCapacity)) next.eventCapacity = 500
      if (!Number.isFinite(next.keepTextEvents)) next.keepTextEvents = 200
      if (!['15m', '30m', '60m'].includes(next.retentionPreset)) next.retentionPreset = 'custom'
      if (!Number.isFinite(next.keepOcrBands)) next.keepOcrBands = 6
      if (!Number.isFinite(next.ocrBatchSize)) next.ocrBatchSize = 3
      // 读取范围：旧配置没有这三个键，默认仍是字幕条带 + 20 秒补扫 + 开启去重。
      next.ocrFrameMode = ocrFrameModeValue(next.ocrFrameMode)
      if (!Number.isFinite(next.ocrFrameSweepSec)) next.ocrFrameSweepSec = 20
      if (next.ocrFrameDedupe === undefined) next.ocrFrameDedupe = true
      // 整帧上云默认关；旧的页面没有这两个键，存回去也等于没开。
      if (next.ocrFrameCloudConsent === undefined) next.ocrFrameCloudConsent = false
      if (!Number.isFinite(next.ocrFrameCloudMaxPer10Min)) next.ocrFrameCloudMaxPer10Min = 6
      if (!Number.isFinite(next.muteAfter)) next.muteAfter = 3
      if (next.showMemorySettings === undefined) next.showMemorySettings = false
      if (next.wakeWithImage === undefined) next.wakeWithImage = true
      if (next.useCustomWakePrompt === undefined) next.useCustomWakePrompt = false
      if (!['buddy', 'narrator', 'custom'].includes(next.wakePromptPreset)) {
        next.wakePromptPreset = next.useCustomWakePrompt === true ? 'custom' : 'buddy'
      }
      next.useCustomWakePrompt = next.wakePromptPreset === 'custom'
      if (next.wakePrompt === undefined) next.wakePrompt = ''
      // Derived, read-only: carried through the draft so the preview shows what
      // the Host will send, but never compared or saved (it is not in FIELDS).
      next.wakePromptEffective = String(values.wakePromptEffective ?? '')
      if (next.petBackend === undefined) next.petBackend = 'off'
      if (next.petName === undefined) next.petName = 'main'
      if (!Number.isFinite(next.standalonePort)) next.standalonePort = 17890
      if (next.standaloneToken === undefined) next.standaloneToken = ''
      if (!Number.isFinite(next.petDurationMs)) next.petDurationMs = 8000
      if (!Number.isFinite(next.petMaxChars)) next.petMaxChars = 28
      if (next.petOnlyMarked === undefined) next.petOnlyMarked = true
      if (next.toneEnabled === undefined) next.toneEnabled = false
      if (!['light', 'normal'].includes(next.toneStrength)) next.toneStrength = 'light'
      if (next.toneGuardSpans === undefined) next.toneGuardSpans = true
      if (next.toneGuardSerious === undefined) next.toneGuardSerious = true
      if (next.petSpeak === undefined) next.petSpeak = true
      if (next.petChatReplyEnabled === undefined) next.petChatReplyEnabled = true
      if (next.petAnimations === undefined) next.petAnimations = true
      if (next.fishWithUScript === undefined) next.fishWithUScript = true
      if (next.fishWithUTone === undefined) next.fishWithUTone = false
      if (next.fishWithURequireTag === undefined) next.fishWithURequireTag = false
      if (next.petDelegateToPet === undefined) next.petDelegateToPet = false
      if (next.decisionLog === undefined) next.decisionLog = true
      if (next.petWithFrame === undefined) next.petWithFrame = false
      if (next.petEndpoint === undefined) next.petEndpoint = ''
      if (next.banterMode === undefined) next.banterMode = 'off'
      if (!Number.isFinite(next.banterEverySec)) next.banterEverySec = 90
      if (!Number.isFinite(next.banterWindowSec)) next.banterWindowSec = 30
      if (next.banterTrigger === undefined) next.banterTrigger = 'lines'
      if (!Number.isFinite(next.banterMinScore)) next.banterMinScore = 50
      if (next.useCustomBanterPrompt === undefined) next.useCustomBanterPrompt = false
      if (next.banterPrompt === undefined) next.banterPrompt = ''
      if (next.memoryEnabled === undefined) next.memoryEnabled = true
      if (next.memoryAutoCharacter === undefined) next.memoryAutoCharacter = false
      if (next.memorySpace === undefined) next.memorySpace = ''
      if (next.memoryByVideoTitle === undefined) next.memoryByVideoTitle = false
      if (!Number.isFinite(next.memoryWritesPer10Min)) next.memoryWritesPer10Min = 3
      if (next.globalMemoryEnabled === undefined) next.globalMemoryEnabled = false
      if (next.globalMemoryAutoWrite === undefined) next.globalMemoryAutoWrite = true
      if (next.globalMemoryInject === undefined) next.globalMemoryInject = true
      if (!Number.isFinite(next.globalMemoryMaxChars)) next.globalMemoryMaxChars = 360
      if (!Number.isFinite(next.globalMemoryMaxFacts)) next.globalMemoryMaxFacts = 800
      if (!Number.isFinite(next.globalMemoryRecallLimit)) next.globalMemoryRecallLimit = 6
      if (!Number.isFinite(next.globalMemoryRetentionDays)) next.globalMemoryRetentionDays = 0
      if (next.globalMemoryCompactEnabled === undefined) next.globalMemoryCompactEnabled = true
      if (!Number.isFinite(next.globalMemoryMaxFactsPerScope)) next.globalMemoryMaxFactsPerScope = 120
      if (next.globalMemoryArchive === undefined) next.globalMemoryArchive = true
      if (!Number.isFinite(next.globalMemoryArchiveKeepDays)) next.globalMemoryArchiveKeepDays = 180
      if (next.gameMode === undefined) next.gameMode = 'watch'
      if (next.puzzleGameId === undefined) next.puzzleGameId = ''
      if (next.puzzlePlaythrough === undefined) next.puzzlePlaythrough = ''
      if (!Number.isFinite(next.puzzleScanSec)) next.puzzleScanSec = 20
      if (next.puzzleClueRegion === undefined) next.puzzleClueRegion = 'full'
      if (next.puzzleOcrEnhance === undefined) next.puzzleOcrEnhance = true
      if (!Number.isFinite(next.puzzleMaxChars)) next.puzzleMaxChars = 120
      if (!Number.isFinite(next.puzzleWritesPer10Min)) next.puzzleWritesPer10Min = 12
      if (!Number.isFinite(next.puzzleSolverPort)) next.puzzleSolverPort = 8767
      if (!Number.isFinite(next.puzzleEvidenceKeep)) next.puzzleEvidenceKeep = 500
      if (!Number.isFinite(next.puzzleScareMuteSec)) next.puzzleScareMuteSec = 6
      if (next.puzzleScareReaction === undefined) next.puzzleScareReaction = false
      if (next.puzzleTensionQuiet === undefined) next.puzzleTensionQuiet = true
      if (next.puzzleSpoilerLog === undefined) next.puzzleSpoilerLog = true
      if (!Number.isFinite(next.puzzleNoticeGapSec)) next.puzzleNoticeGapSec = 120
      if (!Number.isFinite(next.puzzleHintDefault)) next.puzzleHintDefault = 2
      if (typeof next.puzzleWakePolicy !== 'string') next.puzzleWakePolicy = 'coexist'
      if (typeof next.puzzleBanterPolicy !== 'string') next.puzzleBanterPolicy = 'defer'
      if (!Number.isFinite(next.puzzlePromptBudget)) next.puzzlePromptBudget = 300
      if (typeof next.puzzleOcrPriority !== 'string') next.puzzleOcrPriority = 'subtitle'
      if (typeof next.puzzleSpoilerGuard !== 'boolean') next.puzzleSpoilerGuard = true
      if (typeof next.puzzleShareQuota !== 'boolean') next.puzzleShareQuota = true
      if (!Number.isFinite(next.puzzleTotalWritesPer10Min)) next.puzzleTotalWritesPer10Min = 20
      return { values: next, dirty: false }
    }

    /**
     * One field's comparable form. `windowCaptureBackend` is special: an absent
     * value means the documented BitBlt default, so a legacy row must not look
     * dirty just because the form normalized the field for display.
     */
    function sameField(key, left, right) {
      if (key === 'ocrQuality') return ocrQualityValue(left) === ocrQualityValue(right)
      if (key === 'ocrXiaomiPort') return ocrXiaomiPortValue(left) === ocrXiaomiPortValue(right)
      if (key === 'windowCaptureBackend') return (left === 'wgc') === (right === 'wgc')
      if (key === 'silentReviewEnabled') return (left === true) === (right === true)
      if (key === 'asrQwenDevice') return asrQwenDevice(left) === asrQwenDevice(right)
      if (key === 'asrQwenModelPath' || key === 'asrQwenPython') return asrQwenPath(left) === asrQwenPath(right)
      // A legacy row never wrote the standalone fields; their defaults must not
      // make the page look dirty or write them on an unrelated save.
      if (key === 'standalonePort') {
        const a = Number(left)
        const b = Number(right)
        return (Number.isFinite(a) ? a : 17890) === (Number.isFinite(b) ? b : 17890)
      }
      if (key === 'standaloneToken') return String(left ?? '').trim() === String(right ?? '').trim()
      return normalize(left) === normalize(right)
    }

    /** Compare the draft against accepted values on the fields this page edits. */
    function isDirty(draft, values) {
      return FIELDS.some((key) => {
        if (key === 'ocrXiaomiPort' && draft.ocrEngine !== 'xiaomi-ocr' && !validOcrXiaomiPort(ocrXiaomiPortValue(draft[key]))) return false
        return !sameField(key, draft[key], values[key])
      })
    }

    /** One field's comparable form. */
    function normalize(value) {
      if (value === undefined || value === null) return ''
      return String(value)
    }

    /** The `set` operations that move accepted values to the draft. */
    function diffOps(draft, values) {
      const ops = []
      for (const key of FIELDS) {
        if (sameField(key, draft[key], values[key])) continue
        let value = draft[key]
        if (key === 'petSplitSegments') value = clamp(Number(value), 0, 3, 3)
        if (key === 'banterPace') value = value === 'fixed' ? 'fixed' : 'adaptive'
        if (key === 'memoryFactsPerCharacter') value = clamp(Number(value), 0, 2, 2)
        if (key === 'audioChannels' || key === 'visionVlmModel') value = String(value ?? '')
        if (key === 'changeLocalCut' || key === 'changeAreaCut' || key === 'visionVlm') value = value !== false
        if (key === 'visionVlmMaxPer10Min') value = clamp(Number(value), 1, 60, 6)
        if (key === 'visionVlmPort') value = clamp(Number(value), 1024, 65535, 8768)
        if (key === 'visionSalient' || key === 'visionAmbient' || key === 'goreFastChannel') value = value !== false
        if (key === 'visionSalientMaxPer10Min') value = clamp(Number(value), 1, 60, 12)
        if (key === 'visionSalientGapSec') value = clamp(Number(value), 2, 120, 8)
        if (key === 'visionSalientHoldSec') value = clamp(Number(value), 0, 60, 6)
        if (key === 'visionAmbientSec') value = clamp(Number(value), 10, 300, 30)
        if (key === 'visionAmbientAfterWakeSec') value = clamp(Number(value), 0, 120, 6)
        if (key === 'visionAmbientMaxPer10Min') value = clamp(Number(value), 1, 120, 20)
        if (key === 'videoBoxSource') value = ['off', 'heuristic', 'model'].includes(value) ? value : ''
        if (key === 'captureRectModelMaxPer10Min') value = clamp(Number(value), 1, 10, 3)
        if (key === 'captureRectModelMinIoU') value = clamp(Number(value), 0.5, 0.99, 0.85)
        if (key === 'captureRectModelMinArea') value = clamp(Number(value), 0.05, 0.5, 0.15)
        if (key === 'captureRectModelMaxArea') value = clamp(Number(value), 0.5, 1, 0.95)
        if (key === 'captureRectModelAspectMin') value = clamp(Number(value), 0.2, 2, 0.5)
        if (key === 'captureRectModelAspectMax') value = clamp(Number(value), 1, 5, 2.6)
        if (key === 'captureRectModelHoldSec') value = clamp(Number(value), 0, 600, 300)
        if (key === 'captureRectModelAllowClear') value = value !== false
        if (key === 'captureRectModelHistory') value = clamp(Number(value), 1, 10, 3)
        if (key === 'captureRectModelVerifySec') value = clamp(Number(value), 0, 60, 15)
        if (key === 'semanticDedupThreshold') value = clamp(Number(value), 0.6, 0.99, 0.92)
        if (key === 'semanticDedupWindowSec') value = clamp(Number(value), 0, 3600, 600)
        if (key === 'semanticRecallThreshold') value = clamp(Number(value), 0.3, 0.95, 0.6)
        if (key === 'semanticRecallTopN') value = clamp(Number(value), 1, 5, 3)
        if (key === 'semanticRecallBudget') value = clamp(Number(value), 0, 400, 180)
        if (key === 'semanticTimeoutMs') value = clamp(Number(value), 50, 2000, 300)
        if (key === 'semanticServicePort') value = clamp(Number(value), 1024, 65535, 8769)
        if (key === 'intervalMs') value = clamp(Number(value), 500, 60000, 1500)
        if (key === 'changeThreshold') value = clamp(Number(value), 0.001, 1, 0.03)
        if (key === 'minGapMs') value = clamp(Number(value), 0, 600000, 3000)
        if (key === 'captureMode') value = value === 'window' ? 'window' : 'screen'
        if (key === 'windowCaptureBackend') value = value === 'wgc' ? 'wgc' : 'bitblt'
        if (key === 'windowTitle' || key === 'processName') value = String(value ?? '')
        if (key === 'autoCrop') value = value !== false
        if (key === 'autoVideoBox') value = value === true
        if (key === 'captureRect') value = String(value ?? '').trim()
        if (key === 'videoBoxIntervalSec') value = clamp(Number(value), 5, 120, 10)
        if (key === 'ocrEngine') value = ocrEngineValue(value)
        if (key === 'ocrQuality') value = ocrQualityValue(value)
        if (key === 'ocrXiaomiPort') {
          value = ocrXiaomiPortValue(value)
          if (!validOcrXiaomiPort(value)) continue // Ignore an inactive, invalid port edit.
        }
        if (key === 'ocrLanguage') value = String(value ?? '')
        if (key === 'audioSource') value = String(value ?? '')
        if (key === 'asrEngine') value = isAsrEngine(value) ? value : ''
        if (key === 'asrQwenDevice') value = asrQwenDevice(value)
        if (key === 'asrQwenModelPath' || key === 'asrQwenPython') value = asrQwenPath(value)
        if (key === 'asrModel' || key === 'asrLanguage' || key === 'asrApiUrl') value = String(value ?? '')
        if (key === 'asrQwenCloudBaseUrl' || key === 'asrQwenCloudModel') value = String(value ?? '').trim().slice(0, 256)
        if (key === 'asrDevice') value = value === 'cpu' ? 'cpu' : 'cuda'
        if (key === 'asrComputeType') value = String(value ?? 'int8_float16')
        if (key === 'asrHotwords') value = String(value ?? '').trim().slice(0, 400)
        if (key === 'asrHotwordsByVideo') value = value === true
        if (key === 'dynamicHotwords') value = value === true
        if (key === 'asrMinConfidence') value = clamp(Number(value), 0, 1, 0.55)
        if (key === 'asrVad') value = ['silero', 'energy'].includes(value) ? value : 'auto'
        if (key === 'asrVadThreshold') value = clamp(Number(value), -80, 0, -42)
        if (key === 'asrTags') value = value !== false
        if (key === 'asrSounds') value = value !== false
        if (key === 'asrArtifactFilter') value = value !== false
        if (key === 'wakeSpeechSec') value = clamp(Number(value), 5, 120, 15)
        if (key === 'wakeSpeechLines') value = clamp(Number(value), 1, 10, 4)
        if (key === 'autoNotify' || key === 'silentReviewEnabled') value = value === true
        if (key === 'textWakeEnabled') value = value !== false
        if (key === 'textWakeMinScore') value = clamp(Number(value), 20, 100, 45)
        if (key === 'textWakeGapSec') value = clamp(Number(value), 15, 600, 30)
        if (key === 'textWakeMaxPer10Min') value = clamp(Number(value), 0, 30, 6)
        if (key === 'textWakeQuestionScore') value = clamp(Number(value), 0, 80, 25)
        if (key === 'textWakeSurpriseScore') value = clamp(Number(value), 0, 80, 20)
        if (key === 'textWakeSelfAskScore') value = clamp(Number(value), 0, 80, 30)
        if (key === 'textWakeUrgentBypass') value = value !== false
        if (key === 'textWakeUrgentMinGapSec') value = clamp(Number(value), 0, 120, 8)
        if (key === 'textWakeUrgentMinScore') value = clamp(Number(value), 0, 100, 25)
        if (key === 'echoSplitSentences') value = value !== false
        if (key === 'echoMinClauseLength') value = clamp(Number(value), 3, 20, 6)
        if (key === 'echoMinClauseSimilarity') value = clamp(Number(value), 0.5, 1, 0.85)
        if (key === 'flashWakeEnabled') value = value !== false
        if (key === 'flashWakeGapSec') value = clamp(Number(value), 5, 600, 60)
        if (key === 'flashWakeMaxPer10Min') value = clamp(Number(value), 0, 60, 4)
        if (key === 'scareWakeEnabled') value = value !== false
        if (key === 'scareWakeFallbackSec') value = clamp(Number(value), 0, 30, 4)
        if (key === 'textWakeStaticSec') value = clamp(Number(value), 0, 120, 20)
        if (key === 'changeDrift') value = value !== false
        if (key === 'changeDriftSec') value = clamp(Number(value), 3, 5, 4)
        if (key === 'wakeMergeWhileBusy') value = value !== false
        if (key === 'keepFrames') value = clamp(Number(value), 1, 4500, 60)
        if (key === 'frameHistory') value = clamp(Number(value), 2, 4500, 60)
        if (key === 'eventCapacity') value = clamp(Number(value), 50, 9000, 500)
        if (key === 'keepTextEvents') value = clamp(Number(value), 20, 3000, 200)
        if (key === 'retentionPreset') value = retentionPresetValue(value)
        if (key === 'keepOcrBands') value = clamp(Number(value), 2, 12, 6)
        if (key === 'ocrBatchSize') value = clamp(Number(value), 1, 6, 3)
        if (key === 'ocrFrameMode') value = ocrFrameModeValue(value)
        if (key === 'ocrFrameSweepSec') value = clamp(Number(value), 0, 300, 20)
        if (key === 'ocrFrameDedupe') value = value !== false
        if (key === 'ocrFrameCloudConsent') value = value === true
        if (key === 'ocrFrameCloudMaxPer10Min') value = clamp(Number(value), 0, 60, 6)
        if (key === 'muteAfter') value = clamp(Number(value), 2, 20, 3)
        if (key === 'showMemorySettings') value = value === true
        if (key === 'wakeWithImage') value = value !== false
        if (key === 'wakePromptPreset') value = ['buddy', 'narrator', 'custom'].includes(value) ? value : 'buddy'
        if (key === 'useCustomWakePrompt') value = value === true
        if (key === 'wakePrompt') value = String(value ?? '').slice(0, 1200)
        if (key === 'petBackend') value = ['dsh-pet', 'webhook', 'standalone', 'fish-withu'].includes(value) ? value : 'off'
        if (key === 'standalonePort') value = clamp(Number(value), 1024, 65535, 17890)
        if (key === 'standaloneToken') value = String(value ?? '').trim().slice(0, 256)
        if (key === 'petName') value = String(value ?? '').trim() || 'main'
        if (key === 'petDurationMs') value = clamp(Number(value), 1000, 60000, 8000)
        if (key === 'petMaxChars') value = clamp(Number(value), 16, 28, 28)
        if (key === 'petOnlyMarked') value = value !== false
        if (key === 'toneEnabled') value = value === true
        if (key === 'toneStrength') value = value === 'normal' ? 'normal' : 'light'
        if (key === 'toneGuardSpans') value = value !== false
        if (key === 'toneGuardSerious') value = value !== false
        if (key === 'petSpeak') value = value !== false
        if (key === 'petChatReplyEnabled') value = value !== false
        if (key === 'petAnimations') value = value !== false
        if (key === 'fishWithUScript') value = value !== false
        if (key === 'fishWithUTone') value = value === true
        if (key === 'fishWithURequireTag') value = value === true
        if (key === 'petDelegateToPet') value = value === true
        if (key === 'decisionLog') value = value !== false
        if (key === 'petWithFrame') value = value === true
        if (key === 'petEndpoint') value = String(value ?? '').trim()
        if (key === 'banterMode') value = ['lines', 'facts'].includes(value) ? value : 'off'
        if (key === 'banterShadow' || key === 'shadowMode' || key === 'dedicatedWatchDialogue' || key === 'trustAudioSource') value = value === true
        if (key === 'hudRect') value = String(value ?? '').trim()
        if (key === 'banterEverySec') value = clamp(Number(value), 30, 600, 90)
        if (key === 'banterWindowSec') value = clamp(Number(value), 10, 120, 30)
        if (key === 'banterTrigger') value = value === 'events' ? 'events' : 'lines'
        if (key === 'banterMinScore') value = clamp(Number(value), 20, 100, 50)
        if (key === 'useCustomBanterPrompt') value = value === true
        if (key === 'banterPrompt') value = String(value ?? '').slice(0, 300)
        if (key === 'memoryEnabled') value = value !== false
        if (key === 'memoryAutoCharacter') value = value !== false
        if (key === 'memorySpace') value = String(value ?? '').trim().slice(0, 40)
        if (key === 'memoryByVideoTitle') value = value === true
        if (key === 'memoryWritesPer10Min') value = clamp(Number(value), 1, 20, 3)
        if (key === 'globalMemoryEnabled') value = value === true
        if (key === 'globalMemoryAutoWrite') value = value !== false
        if (key === 'globalMemoryInject') value = value !== false
        if (key === 'globalMemoryMaxChars') value = clamp(Number(value), 120, 1200, 360)
        if (key === 'globalMemoryMaxFacts') value = clamp(Number(value), 20, 5000, 800)
        if (key === 'globalMemoryRecallLimit') value = clamp(Number(value), 1, 20, 6)
        if (key === 'globalMemoryRetentionDays') value = clamp(Number(value), 0, 3650, 0)
        if (key === 'globalMemoryCompactEnabled') value = value !== false
        if (key === 'globalMemoryMaxFactsPerScope') value = clamp(Number(value), 20, 1000, 120)
        if (key === 'globalMemoryArchive') value = value !== false
        if (key === 'globalMemoryArchiveKeepDays') value = clamp(Number(value), 0, 3650, 180)
        if (key === 'notifyMinGapMs') value = Math.max(0, Math.min(3600000, Number(value) || 0))
        if (key === 'notifyUnlimited') value = value === true
        if (key === 'notifyMaxPer10Min') value = Math.max(0, Math.min(1000, Number(value) || 0))
        if (key === 'gameMode') value = value === 'horror-puzzle' ? 'horror-puzzle' : 'watch'
        if (key === 'puzzleGameId') value = String(value ?? '').trim().slice(0, 40)
        if (key === 'puzzlePlaythrough') value = String(value ?? '').trim().slice(0, 24)
        if (key === 'puzzleScanSec') value = clamp(Number(value), 0, 300, 30)
        if (key === 'puzzleClueRegion') value = String(value ?? '').trim().slice(0, 40) || 'full'
        if (key === 'puzzleOcrEnhance') value = value !== false
        if (key === 'puzzleMaxChars') value = clamp(Number(value), 40, 300, 120)
        if (key === 'puzzleWritesPer10Min') value = clamp(Number(value), 1, 60, 12)
        if (key === 'puzzleSolverPort') value = clamp(Number(value), 1024, 65535, 8767)
        if (key === 'puzzleEvidenceKeep') value = clamp(Number(value), 50, 5000, 500)
        if (key === 'puzzleScareMuteSec') value = clamp(Number(value), 0, 60, 6)
        if (key === 'puzzleScareReaction') value = value === true
        if (key === 'puzzleTensionQuiet') value = value !== false
        if (key === 'puzzleSpoilerLog') value = value !== false
        if (key === 'puzzleNoticeGapSec') value = clamp(Number(value), 0, 3600, 120)
        if (key === 'puzzleHintDefault') value = clamp(Number(value), 0, 5, 2)
        if (key === 'puzzleWakePolicy') value = ['coexist', 'quiet', 'passive'].includes(value) ? value : 'coexist'
        if (key === 'puzzleBanterPolicy') value = ['keep', 'defer', 'off'].includes(value) ? value : 'defer'
        if (key === 'puzzlePromptBudget') value = clamp(Number(value), 0, 800, 300)
        if (key === 'puzzleOcrPriority') value = ['subtitle', 'clue'].includes(value) ? value : 'subtitle'
        if (key === 'puzzleSpoilerGuard') value = value !== false
        if (key === 'puzzleShareQuota') value = value !== false
        if (key === 'puzzleTotalWritesPer10Min') value = clamp(Number(value), 1, 200, 20)
        ops.push({ op: 'set', path: [key], value })
      }
      return ops
    }

    function clamp(value, min, max, fallback) {
      if (!Number.isFinite(value)) return fallback
      return Math.min(max, Math.max(min, value))
    }

    function toPercent(raw) {
      const value = typeof raw === 'number' ? raw : Number(raw)
      if (!Number.isFinite(value)) return '3'
      return String(Math.round(value * 1000) / 10)
    }

    function fromPercent(percent) {
      const value = Number(percent)
      if (!Number.isFinite(value)) return 0.03
      return Math.min(1, Math.max(0.001, value / 100))
    }

    return {
      inject: ['slots', 'configForms', 'locale'],
      apply(ctx) {
        if (ctx.locale) ctx.effect(() => ctx.locale.register(LOCALE_NS, localeCopy), 'game-companion: locale')
        // One form for this plugin entry, shared by every surface below.
        const form = ctx.configForms.get(ENTRY_ID)

        ctx.slots.inject('plugins.tab', () => ctx.slots.register({
          name: 'plugins.tab',
          id: 'game-companion',
          order: 70,
          label: () => '肥鱼实况',
          locale: LOCALE_NS,
        }, ({ t } = {}) => h(OwnedFormPage, { form, t })))

        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'game-companion',
          order: 150,
          label: () => '肥鱼实况',
          locale: LOCALE_NS,
        }, ({ t } = {}) => h(OwnedFormPage, { form, t })))

        ctx.slots.inject('plugins.row.config', () => ctx.slots.register({
          name: 'plugins.row.config',
          key: 'dsh-game-companion#game-companion',
          locale: LOCALE_NS,
        }, RowConfigPage))

        // 陪玩主入口：侧边栏底部的「盯屏」开关。Slot wiring is guarded: a
        // composition without this seat must not take the whole plugin down.
        try {
          ctx.slots.inject('sidebar.footer.action', () => ctx.slots.register({
            name: 'sidebar.footer.action',
            id: 'game-companion-watch',
            order: 20,
          }, () => h(WatchSwitch, { wide: true })))
        } catch (error) {
          console.warn('[game-companion] sidebar switch unavailable:', error)
        }

      },
    }
  },
})