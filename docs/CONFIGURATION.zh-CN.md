# 肥鱼实况配置说明

> 面向 `dsh-game-companion` **0.17.0**。适用环境为 DSH `0.2.2-rc.5`。配置页入口：插件 → 肥鱼实况，或设置 → 肥鱼实况；插件详情页也复用相同表单。配置通过 Host 保存，大多即时生效；ASR 引擎、事件队列容量等少数项目要重新开关盯屏。
>
> **默认值口径**：以 `index.js` Host Config schema 和运行时读取/范围校验为准。`cordis.patch.yml` 是 profile 示例，可以覆盖 schema；客户端为旧 profile 补的草稿值也可能不同。本文特别标出差异。界面控件允许的范围不总等于旧 profile 的运行时夹值范围。

## 配置页结构与推荐起步顺序

| 页面 | 配置范围 |
|---|---|
| 常用设置 | 显示当前采集来源，“更改来源”跳到画面页。OCR 和主动提醒快捷项与其他页面共用配置值。 |
| 画面与字幕 | 采集目标、裁剪、采样变化、OCR、小 VLM |
| 动作描述（实验） | 动作候选、调试帧与动作描述 |
| 声音与转写 | 音源、ASR、热词、回声过滤和音乐描述 |
| 提醒 | 提醒频率、台词与线索、回复风格、提醒内容与发送 |
| 桌宠 | 桌宠连接、播报内容、气泡显示、朗读与动作、气泡语气和吐槽 |
| 记忆与回看 | 剧情记忆、后台整理、全局与语义记忆、回看容量 |
| 恐怖解谜 | 线索证据、谜题提示和陪看叠加策略 |
| 环境自检 | 只读诊断、决策日志 |

建议先选采集范围和窗口/播放器裁剪，再确认 OCR 和声音链路，最后启用主动提醒或桌宠。自动提醒会触发目标会话的一轮模型回复并消耗 token。

## 1. 画面来源、窗口目标与裁剪

### 1.1 采集目标

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `captureMode` | 采集范围 | `screen`；`screen` / `window` | `screen` 抓整个虚拟桌面；`window` 仅抓指定窗口。独立游戏窗口或浏览器视频可选 window。 |
| `windowCaptureBackend` | 窗口采集后端 | `bitblt`；`bitblt` / `wgc` | BitBlt 取桌面像素，被遮挡时内容也被遮挡；WGC 从系统合成器按窗口句柄取帧，可见被覆盖窗口，但需宿主脚本和 DLL。只在 window 模式用，页面会先探测组件。 |
| `windowTitle` | 窗口标题 | 空；正则表达式 | 标题匹配条件。可从窗口列表选；标题易变时填写稳定正则片段。 |
| `processName` | 进程名 | 空；exe 名 | 如 `game.exe`。title/process 至少填一项；两项都填时必须同时满足，先用稳定的单项较省事。 |
| `lockWindow` | 锁定已匹配窗口（隐藏键） | `true` | 记住 HWND，失效后才重找，避免同一进程多个窗口间跳动。建议开启。 |
| `maskWindows` | 遮罩窗口进程（隐藏键） | 空；逗号/分号/空格分隔进程名 | 把指定窗口盖住区域涂黑。仅适合不透明小覆盖窗；不要遮罩透明桌宠，优先通过 `captureRect` 裁剪。 |
| `interpreterHint` | 玩家称呼（schema 隐藏键） | 空 | 把玩家称呼写入陪看系统提示词。想让肥鱼用固定昵称时填昵称，日常留空。 |
| `maxWidth` | 最大图片边（工具/schema 隐藏键） | `1280`；`480–4096` px | 限制输出图最长边；低值省图像 token、细字更难读。读小字可调用 `game_look hd`。 |

单屏桌面画面固定可用 screen；视频/游戏独立窗口用 window。画面黑、被挡或跳到其他窗口时先检查模式、匹配条件和 WGC 能力，不要先调高采样率。

### 1.2 裁剪

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `autoCrop` | 自动裁黑边 | `true` | 自动裁上下黑边，适合信箱式画面。WGC 当前走显式矩形裁剪，自动裁黑边在该路径不起作用。 |
| `captureRect` | 手动播放器裁剪 | 空；`x,y,w,h` 像素或 0–1 比例 | 使用预览框住播放器。比例坐标按每帧尺寸换算，像素坐标在窗口尺寸改变时按原尺寸缩放；布局改变后用预览复核。 |
| `videoBoxSource` | 播放器裁剪来源 | 空；`off`/`heuristic`/`model` | 空值兼容旧 `autoVideoBox`；off 不追踪，heuristic 追踪网格中的播放器，model 由模型依据唤醒帧提出归一化矩形。固定画面手动框选最省资源。 |
| `autoVideoBox` | 自动跟踪播放器（旧键） | `false` | 仅当 `videoBoxSource` 空时映射到 heuristic。新配置应使用来源选择器。 |
| `videoBoxIntervalSec` | 播放器检测间隔 | `10` 秒；`5–120` | 仅 heuristic 有效。布局变化快可缩短，静态布局保持 10 秒即可。 |
| `captureRectModelMaxPer10Min` | 模型裁剪写入上限 | `3`；`1–10` | 限制模型每 10 分钟可改框次数，避免来回跳。 |
| `captureRectModelMinIoU` | 抖动门槛 IoU（矩形交并比） | `0.85`；`0.5–0.99` | 新旧矩形重合度高于此阈值视为抖动而拒绝写入。调低会拒绝更多小幅改动，调高可允许更细的微调。 |
| `captureRectModelMinArea` / `captureRectModelMaxArea` | 面积限制 | `0.15` / `0.95`；下界 `0.05–0.5`，上界 `0.5–1` | 限制裁剪框占整个窗口的比例，防止过小误框或几乎整页误框。 |
| `captureRectModelAspectMin` / `captureRectModelAspectMax` | 宽高比限制 | `0.5` / `2.6`；`0.2–2` / `1–5` | 排除异常瘦长区域；横屏播放器一般保持默认，竖屏内容需调整。 |
| `captureRectModelHoldSec` | 写入后 heuristic 暂停 | `300` 秒；`0–600` | 模型写完后暂停 heuristic，避免两个写入器互相拉扯。 |
| `captureRectModelAllowClear` | 允许模型清除裁剪 | `true` | 允许模型判定播放器消失时还原全窗；需要始终裁剪可关。 |
| `captureRectModelHistory` | 裁剪回滚历史 | `3`；`1–10` | 保留历史框供失败回滚。 |
| `captureRectModelVerifySec` | 写入后复核延迟 | `15` 秒；`0–60` | 延迟到后续网格复核，不一致就回滚；0 在下一个可用的采样网格复核。 |

### 1.3 采样与变化检测

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `intervalMs` | 采样间隔 | `1500` ms；`500–60000` | 画面轮询间隔，实际还加截图耗时。一般 1.5–3 秒；提高频率会增加检查开销。 |
| `fps` | 后端最大帧率（隐藏键） | `8`；`1–20` | 抓图后端的 FPS 上限，与轮询间隔共同起作用，不是游戏 FPS。保持默认即可。 |
| `changeThreshold` | 变化阈值（%） | `0.03`，即 3%；Host `0.001–1` | 24×14 颜色网格变化比例门槛。降低会增加存帧/事件，建议先 3%，误报多再升至 4–6%。 |
| `minGapMs` | 最短存帧间隔 | `3000` ms；`0–600000` | 两次「存帧/变化事件」的最小间隔，**配置页可直接调、实时生效**（不必重开盯屏）。它把存帧率限在约 20 张/分钟：实测存帧间隔中位 3.3 秒就是它造成的。想更密调到 `800–1500`（`0` = 不限制），代价是存图更多、CPU 更高；只影响「处理」的频率，不影响抓帧速度。 |
| `changeLocalCut` | 局部突变也唤醒（高级键） | `true` | 小对话框/道具出现也作画面变化；字幕整行改写不会单独唤醒。动画多可关。 |
| `changeAreaCut` | 面积变化也唤醒（高级键） | `true` | 分散但覆盖面足够的变化也作事件；全屏特效太多时关闭。 |
| `changeDrift` / `changeDriftSec` | 慢变化长基线 / 回看秒数（隐藏键） | 开 / `4` 秒；`3–5` | 窗口后端额外比较几秒前的网格以捕捉渐亮、慢推镜；其他不提供长基线的采集后端无效。 |

变化检测决定是否存帧；是否发主动提醒还要通过 `autoNotify`、频率和场景门。

### 1.4 OCR 与字幕区域

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `ocrEngine` | 文字识别 / 识别引擎 | `rapidocr`；`rapidocr`/`windows`/`off` | RapidOCR 用插件 Python 侧车，Windows OCR 用系统接口、零 Python 但依赖已安装语言包，off 停止文字读取。关闭后字幕 OCR 不再供文本唤醒使用；解谜静态扫描走独立 RapidOCR 区域接口。当前 WGC 的连续字幕识别用 RapidOCR，Windows OCR 不走 WGC 代理。 |
| `ocrLanguage` | OCR 语言 | 空（系统默认） | Windows OCR 语言，如 `zh-Hans-CN`；仅 Windows 引擎有效。 |
| `ocrServicePort` | OCR 侧车端口（隐藏键） | `8765` | RapidOCR 本机端口；端口冲突时修改，并保证 Host 与服务端一致。 |
| `ocrBandTop` / `ocrBandBottom` | 字幕带边界（隐藏键） | `0.55` / `0.9`，相对高度 | OCR 默认只读下部字幕区域，减少浏览器 chrome 噪声；可按视频窗口实际字幕位置调整。 |
| `ocrBandRect` | 字幕带矩形（隐藏键） | 空；像素 `x,y,w,h` | 非空时覆盖上下比例边界，适合固定字幕框。窗口尺寸变化后需重框。 |
| `ocrBatchSize` | 一次读几帧 | `3`；`1–6` | 竖拼最近若干字幕带一起识别；数量大可弥补 OCR 积压但更慢，建议 2–3。 |
| `keepOcrBands` | 对话带缓冲 | `6`；`2–12` | 暂存等待 OCR 的字幕带，防止积压无限增长；漏短句可增大，延迟高可减小。 |
| `ocrFrameMode` | 读取范围 | `band`；`band`/`full`/`change` | 文字读取范围。`band`＝字幕条带（默认，只读底部对话带，最省）；`full`＝游戏画面全域（读整块游戏画面，能看到画面中间的提示、物品说明，OCR 开销最高，适合先验证效果）；`change`＝变化区域（先整帧，之后只识别变化的小块并定期整帧补扫，日常推荐）。`change` 只用本地 RapidOCR；`full` 可用本地 RapidOCR、本地小米 OCR（本机模型、慢、只作上下文），也可在选 DeepSeek Flash 并同意整帧上云后走云端。浏览器窗口没有播放器裁剪（或手动 `captureRect`）时会退回字幕条带，避免把地址栏当台词。 |
| `ocrFrameSweepSec` | 补扫间隔（秒） | `20`；`0–300` | 仅 `change` 有效：静止画面每隔多久整帧补扫一次，0＝只在画面变化时读。首帧、换镜与裁剪框变化时另会整帧读。 |
| `ocrFrameDedupe` | 文字去重 | `true` | 全域/变化区域下按“文字＋位置”去重：同一句持续显示只报一次，同一句消失后重新出现会再记录；关掉则按历史 4 秒规则重复上报。云端整帧没有坐标，按整句判断。 |
| `ocrFrameCloudConsent` | 允许整帧上云 | `false` | 仅 `full` + `deepseek-flash` 时生效：把经捕获裁剪后的整帧游戏画面发给 DeepSeek 官方视觉接口；字幕条带路径仍只发字幕裁图，不受该开关影响。全屏/浏览器来源没有裁剪时不会上传。默认关，关着时全域模式退回字幕条带。按图片 token 计费。 |
| `ocrFrameCloudMaxPer10Min` | 每 10 分钟整帧上云次数 | `6`；`0–60` | 云端整帧的独立配额，0＝不限。超限只记一次跳过事件，不会静默继续上传。 |
| `muteAfter` | 重复静音阈值 | `3`；`2–20` | 重复的低信息行达到次数后静音；水印多可设 2，短对白误静音则调高。 |

非文字画面选项 `visionVlm*`、VLM 主动唤醒和巡场见第 5 节模型参考及第 6 节提醒策略；`goreFastChannel` 只额外保存血红/硬闪帧，不单独叫醒模型。初次设置建议全部关闭。

### 1.5 场景事实辅助（schema 隐藏键）

| 键 | 默认 / 格式 | 用途与建议 |
|---|---|---|
| `sceneRegions` | 空字符串；JSON 对象，如 `{"hud":"0.1,0.8,0.8,0.15","inventory":"0.7,0.1,0.25,0.7","map":"0.7,0.1,0.25,0.7"}`，坐标为 0–1 比例 | 近一分钟内成功执行区域 OCR 时，从最新区域结果汇总 HUD、背包或地图文字，附到普通唤醒的 `[场景]` 段。当前区域 OCR 只保留行的纵向位置，选区时注意不同栏目是否处在同一高度。 |
| `sceneIconMap` | 空字符串；JSON 映射，如 `{"@key":"钥匙"}` | 把 UI 图标标记（如 `@key`）换成可读名称，供事实描述使用。只有游戏 HUD 有稳定图标约定时才配置；字符串不是合法 JSON 时会当空映射。 |

两项由 profile 的插件配置层管理。区域比例以送入区域 OCR 的图像为准。玩法事实吐槽使用独立的 `hudRect`。

## 2. 声音、ASR 与多通道

### 2.1 音源与可信度

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `audioSource` | 旧版字段，配置页不再编辑 | 空；旧回环或设备 | 没有 `audioChannels` 时，旧回环或匹配到输出设备的选择仅作诊断，不是游戏音频，不允许远端 ASR；旧麦克风不自动开启。 |
| `audioServicePort` | 音频侧车端口（隐藏键） | `8766` | 本机采集服务端口，仅在冲突时修改。端口范围为 `1024–65535`。 |
| `trustAudioSource` | 旧版字段，配置页不再编辑 | `false` | 不能代替隔离设备和游戏通道的确认权限。 |
| `audioChannels` | 音频通道 / 游戏音频 / 桌面音频 / 玩家麦克风 | 序列化 JSON 字符串；空表示未配置；`[]` 显式全关 | 每项有 `channel`、`source`、`enabled`，可含 `deviceName`、`confirmed`、`allowCloud`、`weight`。游戏必须选具体输入并确认；桌面默认候选是系统回环；玩家麦克风默认关闭；默认不允许远端 ASR。[示例及迁移说明](AUDIO-CHANNELS.md#当前配置p0p2) |
| `asrPrerollMs` | 切句前预录（隐藏键） | `0` ms；Host `0–1000`，侧车预卷最多 200 ms | 保留句首前的音频。此版 Host 仅把该键传给 `dsh-speech` 路径，截掉首辅音时可试 100–200 ms。 |

音频源不会因选择窗口而自动隔离。游戏通道需将目标游戏的音频单独路由到对应输入，确认后才可采集并作为剧情素材；桌面音频留作诊断，麦克风用于玩家交互。保存通道路由修改后，开启的盯屏会按新配置重新配置采集；盯屏关闭时不采集。配置页上的已保存路由不是电平或实际录音状态。

### 2.2 转写设置

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `asrEngine` | 语音转写 / 转写引擎 | schema `''`（关闭）；`faster-whisper`/`qwen3-asr`/`http-api`/`qwen-cloud`/`deepseek-asr`/`dsh-speech` | 引擎能力和资源参见模型章节。切换引擎后须重新开关盯屏；远端引擎还需对每个通道单独授权。`qwen-cloud` 会把授权通道的短语音发往千问AI平台（platform.qianwenai.com）的 Qwen-ASR，热词以即时热词（`parameters.vocabulary`）随请求发送。 |
| `asrModel` | 模型路径 | 空 | Whisper 留空时使用插件约定的本机 large-v3-turbo 权重目录，可填其他 CTranslate2 路径或上游支持的型号。HTTP 档隐藏此控件，读取同一键作为请求的 `model`，留空发送 `whisper-1`。切换引擎前核对旧值。 |
| `asrDevice` / `asrComputeType` | 运行设备 / 计算类型 | `cuda` / `int8_float16`；UI 计算类型 `int8_float16`、`int8`、`float16` | NVIDIA 先选 CUDA + `int8_float16`，追求 FP16 可在显存充足时选 `float16`。CPU 需同时改为 `int8`。 |
| `asrLanguage` | 语言 | `zh` | Whisper/HTTP 可指定语言或留空自动；DSH SenseVoice 接受 `auto/zh/en/yue/ja/ko`，不翻译，日语台词填 `ja`。 |
| `asrApiUrl` | API 地址 | 空 | 填 API 基址，例如 `https://api.example.com/v1`。客户端会追加 `/audio/transcriptions`。 |
| `asrApiKeyEnv` | 密钥环境变量 | 空 | 填密钥所在环境变量的名称（如 `OPENAI_API_KEY`），不要将密钥明文放入配置。 |
| `asrQwenCloudBaseUrl` | API 地址（千问云） | `https://maas.qianwenaiapi.com/api/v1`；仅 https | 千问AI平台的 MaaS 基址，客户端追加 `/services/aigc/multimodal-generation/generation`。平台控制台给出别的 base_url 时按平台的填写。旧版本保存的默认值 `https://dashscope.aliyuncs.com/api/v1` 会自动按新默认处理。 |
| `asrQwenCloudApiKey` | （旧版）千问云 Key 明文 | 空 | 已废弃，只作为旧配置的读取兜底：新 Key 保存在 DSH 凭据库（引用名 `DASHSCOPE_API_KEY`），设置页不再写这个键；旧明文会在插件启动迁移或下一次保存/清除时被清空。 |
| `asrQwenCloudModel` | 模型（千问云） | `qwen-audio-3.1-asr-flash` | 非实时识别模型；可换控制台可用的同系列模型。改动后重新开关盯屏。 |
| `asrHotwords` | 热词 | 空 | 逗号分隔角色名/专有名词，本地 Whisper 会把热词送入转写。HTTP 档虽显示输入框，其请求只传模型、语言和音频；千问云档会把热词作为即时热词随请求发送（权重 4）。热词仍可用于自动人物记忆。最多 20 项、每项至少 2 字。 |
| `asrHotwordsByVideo` | 按视频保存热词 | `false` | 按游戏/视频空间隔离人物词表，适合不同实况人名差异大时使用。 |
| `asrMinConfidence` | 转写置信度 | `0.55`；`0–1` | 低于阈值仅作上下文，不进事实/线索/自动人物记忆；较高会漏掉混音中的真对白。SenseVoice 档无置信度。 |
| `asrVad` | 静音判定 | `auto`；`auto`/`silero`/`energy` | auto 有 Silero 权重则用 VAD；否则退回响度门。Silero 通常更适合过滤音乐与噪声。 |
| `asrVadThreshold` | 响度阈值（dB） | `-42`；`-80–0` | 能量门使用此值，包括自动回退到能量门时。越接近 0 越严格，噪声少但容易漏轻声台词。 |
| `asrTags` | 情绪打标 | `true` | SenseVoice 辅助模型提供情绪/语气/语言标签；缺权重只缺标签、不影响转写。 |
| `asrSounds` | 声音事件 | `true` | CED 识别敲门、脚步、警报等离散事件；性能见第 5 节。 |
| `asrArtifactFilter` | 编造过滤 | `true` | 丢弃 Whisper 在音乐/水印上编出的文本；DSH SenseVoice 路径不经此过滤。 |
| `asrTagModel` / `asrSoundModel` | 辅助模型路径（隐藏键） | 空（自动找内置目录） | 分别覆盖 SenseVoice 标签模型与 CED 事件模型目录。一般留空。 |
| `petInterruptOnAsk` | 玩家提问时打断（隐藏键） | `true` | 让旧的待播桌宠世代失效，避免旧消息盖过当前提问；依桌宠后端能力取消尚未播放内容。 |
| `petInterruptOnVoice` | 玩家语音时打断（隐藏键） | `false` | 识别 player 麦克风语音后打断，2.5 秒去抖。无回声消除，桌宠 TTS 可能触发自打断，因此默认关。 |

## 3. 剧情记忆、回看和语义实验

### 3.1 剧情记忆

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `memoryEnabled` | 记住剧情 | `true` | 按游戏保存人物、事件、未解线程和摘要；每次唤醒带上摘要。临时会话可关。 |
| `memorySpace` | 记忆空间 | 空（自动）；最多 40 字 | 手填值优先并作为安全目录名；留空时按进程名推导。隔离不同游戏时手填稳定名称。 |
| `memoryByVideoTitle` | 按视频标题分区 | `false` | 仅 window 模式；用真实捕获窗口标题分区视频记忆。标题频繁变化时关闭，且手填 memorySpace 优先。 |
| `memoryAutoCharacter` | 自动记人物 | `false` | 只将热词里出现至少两次的名字建档。热词可靠时再开；通常让模型先判断候选上下文更准确。 |
| `memoryFactsPerCharacter` | 人物事实条数（高级） | `2`；`0–2` | 每个角色摘要携带的事实数；0 只留名字身份，减少提示词。 |
| `memoryWritesPer10Min` | 写入上限（高级） | `3`；`1–20` | 每十分钟最多新增几条记忆；更新旧条目不受限。默认足以积累剧情而不易重复写。 |
| `outDir` | 输出目录（隐藏键） | 空（插件默认） | 覆盖截图和日志输出根目录；仅在迁移存储位置时设置，并确认可写/空间充足。 |
| `showMemorySettings` | 旧版缓存区展开状态 | `false` | 兼容旧配置。当前页面由高级分组和 `retentionPreset` 控制容量字段显示，这个键已无渲染入口，留空或保留旧值即可。 |

“打开当前空间”在资源管理器打开当前游戏或视频的记忆目录，“打开记忆库”打开所有空间所在的根目录。窗口切换后可以用按钮旁返回的实际路径核对分区。默认落在插件的 `memory/<space>/` 下，配置 `outDir` 后改为 `<outDir>/<space>/`。[打开目录的实现](../client/client.js#L1617)

### 3.2 回看容量

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `retentionPreset` | 保留时长 | schema `custom`；`15m`/`30m`/`60m`/`custom` | 15/30/60 分钟档从目标时长推导帧/文字/事件容量；custom 用下方手填值。常用推荐 30 分钟。 |
| `keepFrames` | 磁盘保留帧数 | `60`；`1–4500` | 保存 PNG 数量，旧帧按时间淘汰，被证据引用的帧会钉住。4500 帧按约 4 秒/帧约 5 小时，约 1.9GB，实际取决图像复杂度。 |
| `frameHistory` | 拼图取帧上限 | `60`；`2–4500` | 内存帧池上限，`game_look frames:N` 从中读取；更大要更多内存。 |
| `eventCapacity` | 事件队列容量 | `500`；`50–9000` | 内存时间线事件环形队列；修改后下一次打开盯屏时生效。 |
| `keepTextEvents` | 文字事件条数 | `200`；`20–3000` | 字幕/语音历史条数，供 game_events/复盘读取。 |
| `keepOcrBands` | 对话带缓冲 | `6`；`2–12` | OCR 待处理区域缓冲；更多细节见 OCR 部分。 |

回看档位默认按约 4 秒/帧、6 秒/条字幕、2 秒/个事件换算。调低 `minGapMs` 后，分钟档会用新的估算周期提高磁盘与内存帧池计数（最多 4500）；自定义档不会改写。以 `800 ms`、常驻代理为例，15 分钟档约 500 帧，按 420 KiB/帧约 205 MiB。`game_config status` 报帧目录所在卷的可用空间、估算整池大小，以及扣除整池后是否低于 1 GiB；它只告警，不删钉住的证据、不承诺实际回看时长。[档位换算](../lib/retention.js#L49)

以下为默认 `minGapMs=3000` 的参考值：

| 档位 | 磁盘帧 / 内存帧记录 | 时间线事件 | OCR 文字事件 | PNG 参考空间（420 KiB/帧） |
|---|---:|---:|---:|---:|
| 15 分钟 | 225 / 225 | 450 | 150 | 约 92 MiB |
| 30 分钟 | 450 / 450 | 900 | 300 | 约 185 MiB |
| 60 分钟 | 900 / 900 | 1,800 | 600 | 约 369 MiB |

#### 采样、拼图与逐段交付

以下可用 `game_config set` 设置。积分参数在下一次打开盯屏时生效；其余按相应路径读取。

| 键 | 默认 | 行为 |
|---|---|---|
| `sheetColumnsPolicy` | `legibility` | 满足约 16px 目标时优先两列，兼顾行数与长边 1500px；`count` 恢复旧列数规则。 |
| `wakeSheet` | `false` | 在 `wakeWithImage` 开启时，最多四个已有时刻排成两列，另附变化最大的原存帧；拼图不可用时显式记日志并退回单帧。原存帧不是未经过截图宽度设置的桌面原图。 |
| `screenProbeAgent` | `true` | 全屏使用常驻 BitBlt 代理；`false` 使用一次性 PowerShell；启动失败也会回退。运行中修改此设置会重启全屏盯屏、结束上一局待分析段；建议先提交结论再切换。`game_watch status` 区分实际探测周期和估算。 |
| `requireLook` | `false` | 上一条自动数据没附图、且之后没有一次成功的取图时，下一条交付暂停。五次没有取图会显示已暂停；成功 `game_look` 可恢复。取图回执不证明模型调用了 `read_image`。 |
| `onlineSampling` | `false` | 打开后按累计画面变化存帧，静止时补帧；自适应噪声底取最近 128 个变化量的 p10（最多 0.02，且不超过配置阈值），只丢弃死区内变化。 |
| `sampleChangeUnits` / `sampleMaxGapMs` / `sampleFrameLimit` | `0.3` / `6000` / `0` | 积分单位、补帧目标、本局自动采样上限（0 不限）。`minGapMs` 仍有效；当源不可用、抓帧超时或达到上限时无法保证覆盖，状态会显示缺口或截断。 |
| `requireSegmentAnalysis` | `false` | 把每次自动交付写入当前记忆空间的观看记录；模型用 `game_watch_note` 按段号保存结论，成功后才允许下一段。`game_debrief` 导出事实和分析分开的记录。 |

逐段交付暂停时，先看 `game_watch status` 的待分析段号。在原观看会话调用不带参数的 `game_watch_note` 查询，再用该段号提交观察结论；证据不足就写明缺口。若因磁盘错误无法保存，释放空间或修复记忆目录后重试。也可用 `requireSegmentAnalysis=false` 临时解除闸门；重新开启盯屏会结束上一局待补段，不是无损恢复。

### 3.3 语义去重与召回

| 键 | UI 名称 | 默认 / 有效值 | 用途与建议 |
|---|---|---|---|
| `semanticEnabled` | 总开关 | `false` | 开启才启动 BGE embed 侧车；缺模型/侧车失败会 fail-open，不影响主链路。先安装模型并确认 ready。 |
| `semanticShadow` | 影子模式 | `true` | 语义去重只评分和记录，保留气泡。当前召回仍会添加记忆回响，做纯日志对照时另关 `semanticRecall`。 |
| `semanticDedup` | 语义去重（隐藏开关） | `true` | 只过滤自动桌宠句的近似重复；聊天正文和解谜句不受影响。 |
| `semanticDedupThreshold` | 去重阈值 | `0.92`；`0.60–0.99` | cosine 越高越相似。项目暂将 0.92 视为保守值，真实会话效果未充分验收，不应直接调低求更强过滤。 |
| `semanticDedupWindowSec` | 去重窗口 | `600` 秒；`0–3600` | 预期限制比较时长。当前构造比较项时，最近五条吐槽均被盖上当前时间戳，实际主要按最近五条比较，秒数缺少真实时间依据。 |
| `semanticRecall` | 语义召回（隐藏开关） | `true` | 唤醒时按相关度检索旧记忆并加入提示。 |
| `semanticRecallThreshold` | 召回阈值 | `0.6`；`0.30–0.95` | 预期用于设定最低余弦分数。当前 `semanticRecallEcho` 未将此值传给筛选函数，调整它不会改变召回。可用条数和字符预算控制注入量。 |
| `semanticRecallTopN` | 最多召回条数 | `3`；`1–5` | 每次唤醒最多加入几条。建议 2–3。 |
| `semanticRecallBudget` | 字符预算 | `180`；`0–400` | 召回附录最大字符数；0 关闭召回文本。 |
| `semanticModelPath` | 模型目录 | 空（自动找 `embed/models/bge-small-zh-v1.5-int8`） | 权重放在其他目录才填写；仓库不含模型。 |
| `semanticServicePort` | 侧车端口 | `8769`；`1024–65535` | BGE 本机 HTTP 服务端口。 |
| `semanticTimeoutMs` | 单次超时 | `300` ms；`50–2000` | 慢机器可以放宽 500–800ms；连续失败会熔断。 |

BGE 资源和速度参考见第 5 节及 [`SEMANTIC.md`](SEMANTIC.md)：当前记录的 CPU 单句延迟中位数 5ms、p95 7ms。

## 4. 环境自检与保存

- “检查当前环境”是一次只读检查：盯屏是否采样、最新帧、OCR 文字、音频和 ASR；不会替用户开启盯屏。
- `decisionLog` 默认 `true`，写入日期 JSONL，记录提醒/吐槽/桌宠决策和抑制原因，便于查“为什么没有说”。对复盘重要，建议保留；关闭可减少日志但也会失去诊断依据。
- 保存后多数配置即时生效；ASR 引擎变更需重开盯屏，`eventCapacity`/保留档改变在下次创建事件队列时生效。若 Host 拒绝保存，检查 profile 更高层是否覆盖。

## 5. 模型性能与资源参考

包体采用十进制 MB 或二进制 MiB，按来源标注。本机测试来自现有工作区对照和仓库日志。第三方基准均注明硬件或数据口径，RAM 与显存规划值需按设备复核。

### 5.1 快速选型

| 需求 | 默认建议 | 本地包体 | 速度/资源结论 |
|---|---|---:|---|
| 中文/多语种配音，准确率优先 | `faster-whisper` + `large-v3-turbo`，NVIDIA 用 `cuda` + `int8_float16` | 工作区 `model.bin` **1542.94 MiB（实测包体）** | 本机离线对照 CUDA/int8_float16 的 44 段有声片段，单段中位约 **0.55 s**，p95 **0.95 s**。见下表 |
| 无 NVIDIA GPU 的本地转写 | DSH 内置 `SenseVoice`（`asrEngine=dsh-speech`） | 约 **239 MB**（项目文档口径；插件辅助 int8 ONNX **228.15 MiB**） | 纯 CPU；本项目没有端到端 RTF 实测，44 段离线对照中位约 **0.096 s**，p95 **0.179 s**，完整 Host 调用耗时待测 |
| 音乐/音效把关 | Silero VAD | **1.72 MiB 实测文件**（文档约 2 MB） | 仅做语音门控；CPU 估算为毫秒级/短窗，不占 VRAM；缺权重时退回 energy |
| 情绪/语种/声学标签 | SenseVoice int8 | **228.15 MiB 实测文件**（文档约 163 MB 的旧下载口径，按当前文件为准） | 仓库实测约 **0.3 s/句 CPU**；与 ASR 不是同一个主转写引擎 |
| 离散声音事件 | CED mini AudioSet | `model.int8.onnx` **9.97 MiB**（另有 float `37.25 MiB`，实测） | 仓库实测约 **0.02 s/1.5 s 窗 CPU**；8 秒内去重；不占 VRAM |
| 屏幕字幕 | RapidOCR（`ocrEngine=rapidocr`） | 本机 v6 small 检测、识别和轻量方向分类三份 ONNX 合计 **31.75 MB** | 本项目默认 CPU ONNX；仓库没有本机 OCR 延迟/内存实测，不能用 ASR 数字替代 |
| 零安装 OCR | Windows OCR（`ocrEngine=windows`） | 系统组件，使用 Windows 组件和已安装的 OCR 语言能力 | 无 Python；速度由系统 OCR 决定；项目文档称识别率略低，未做统一基准 |
| 画面无字幕时补一句描述 | Ollama `qwen3-vl:2b-instruct` | 官方 Ollama 页面列 **1.9 GB** | 项目实测冷加载约 **60 s**，预热后 **0.3–0.5 s**；项目文档约 **1.8 GB VRAM**（估算/经验值） |
| 更省资源的可选视觉模型 | Ollama `qwen3.5:0.8b` | 官方 Ollama 页面列 **1.2–1.3 GB** | RAM/VRAM 依量化与上下文变化；项目已观察到几何图形误判风险，未给本机速度实测 |
| 语义去重/召回 | `bge-small-zh-v1.5-int8` | **24.0 MB**（项目实测；当前目录 23.32 MiB） | 侧车 CPU 实测：冷启动到 ready **579 ms**，单句中位 **5 ms**、p95 **7 ms**，10 句中位 **21 ms**、p95 **23 ms**，2000×512 top-5 **2.95 ms**；RAM 未测，按 ONNX 进程估算为几十至数百 MiB |
| 对话推理/陪看唤醒 | 当前 DSH 目标会话所选模型（宿主配置） | 由宿主/提供方决定 | 本插件不选择、下载或测量会话模型；延迟、上下文和云费取决于会话 provider/model |

### 5.2 先读清“模型”和“功能”

0.16.0 的客户端把 ASR 分成三档：本地 `faster-whisper`、任意 OpenAI 兼容的 `http-api`、以及 DSH 官方语音输入 Bundle 提供的 `dsh-speech`。客户端文案明确：`faster-whisper` 需要插件 `asr/venv` 与 `large-v3-turbo` 权重；HTTP 档要求 `/v1/audio/transcriptions` 服务；`dsh-speech` 需要启用 `@deepseek-ai/dsh-experimental-voice-input-bundle` 并下载约 239 MB SenseVoice 模型，宿主转写模型使用 CPU，Python 音频侧车仍负责采音和切句。该档没有热词、置信度和翻译。

OCR 是另一条独立链路：RapidOCR 使用插件 Python sidecar；Windows OCR 使用系统接口。常规小 VLM 描述在 OCR 缺少文字时补充 `[画面]` 文字。巡场与主动唤醒各有触发条件和独立预算。Ollama 使用本机回环地址，默认端口 `11434`，拒绝 `*-cloud` 等远程标签。

SenseVoice、CED、Silero 属于听觉辅助模型：缺失时分别只关闭情绪/声学事件或 VAD，主转写仍可工作。BGE 只在 `semanticEnabled=true` 时启动；缺模型或侧车失败会 `model:null`/熔断，主链路继续。

### 5.3 ASR：faster-whisper / SenseVoice / HTTP 云端

#### 5.3.1 faster-whisper large-v3-turbo（本地主档）

**用途与官方来源**：插件加载 CTranslate2 格式的 `mobiuslabsgmbh/faster-whisper-large-v3-turbo`；该转换模型基于 OpenAI `whisper-large-v3-turbo`，由 [faster-whisper（SYSTRAN）](https://github.com/SYSTRAN/faster-whisper)、[CTranslate2](https://github.com/OpenNMT/CTranslate2) 运行；模型卡见 [Hugging Face conversion model](https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo) 与 [OpenAI Whisper large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo)。仓库 [安装说明](INSTALL.md#L62) 要求目录含 `model.bin/config.json/tokenizer.json/preprocessor_config.json/vocabulary.json`。

**包体与显存。** 当前工作区文件合计 **1,621,665,983 bytes = 1546.5 MiB**，其中 `model.bin` **1542.94 MiB**；这是当前文件包体实测，不是下载压缩包大小。模型卡说明权重为 FP16 保存、加载时可由 CTranslate2 的 `compute_type` 改变。`cuda + int8_float16` 的 VRAM 峰值未在本项目测量；规划时按**至少约 2–3 GiB VRAM**估算并给 CUDA/驱动余量，实际随 batch、beam、音频长度和 CTranslate2 版本变化。CPU 运行需要更多 RAM，建议按**约 3–5 GiB 可用 RAM**估算，属于部署估算而非实测。

**速度与质量**。见下方同批录音离线对照。[项目早期 ASR 记录](DETAIL.md#L184) 另有 CPU 跑 turbo 约慢于实时 9 倍的个例，硬件和完整测试条件未记录。

**推荐配置**：有 NVIDIA 卡用 `asrDevice=cuda`、`asrComputeType=int8_float16`；CPU 机器不要把 large-v3-turbo 当实时档，改用 `dsh-speech`、小型同格式模型或 HTTP API。首次请求会加载模型，不阻塞采样但会拉高首句延迟。

**同批录音离线对照。** 对工作区两份结果中相同的 44 段 Silero 有声片段重新汇总。录音预处理、切句等待和 Host 队列均在统计之外，首段单列，表内为推理程序耗时。SenseVoice 测试直接调用本机 DSH 缓存的权重和 sherpa-onnx CPU 识别器，使用 4 线程。中位数为排序后中间两项的平均，p95 取最近秩（对照脚本与原始数据为本机文件，不随仓库发布）。

| 引擎 | 载入 | 首段 | 有声段中位数 | p95 | GPU 显存 |
|---|---:|---:|---:|---:|---|
| Whisper large-v3-turbo · CUDA · `int8_float16` | 9.03 s | 1.78 s | 约 0.55 s | 0.95 s | 本次未记录，可先按约 2–3 GiB 规划 |
| DSH 同款 SenseVoice int8 · CPU | 6.09 s | 0.06 s | 约 0.10 s | 0.18 s | 无 GPU 推理 |

`asrModel` 支持替换 CTranslate2 模型。下表的参数量、相对速度和显存来自 OpenAI Whisper 原始实现，相对速度以 A100 上的英文转写和 `large` 为基准。插件采用 CTranslate2，实际延迟及内存随量化、硬件、音频和解码参数变化。[Whisper 原项目模型对照](https://github.com/openai/whisper#available-models-and-languages)

| 可选型号 | 参数量 | 上游速度 / 显存参考 | 选型建议 |
|---|---:|---|---|
| `tiny` | 39M | 10× / 约 1 GB | CPU 负载优先，可先用来验证链路。混音和人名按实际素材验收。 |
| `base` | 74M | 7× / 约 1 GB | CPU 的轻量档，适合语音干净的对白。 |
| `small` | 244M | 4× / 约 2 GB | CPU 建议优先试 `int8`。faster-whisper 上游用 i7-12700K 8 线程转写 13 分钟音频耗时 1 分 42 秒，RAM 1,477 MB。 |
| `medium` | 769M | 2× / 约 5 GB | 缩小版模型漏词较多且 GPU 有余量时对照试听。 |
| `large-v3` | 1,550M | 1× / 约 10 GB（large 档） | 偏准确率，先比较困难台词与游戏同时运行时的显存。 |
| `large-v3-turbo` | 809M | 8× / 约 6 GB | 本插件主档。混合 INT8 加载的规划量见上表。 |

英文专用的 `.en` 变体适合纯英语源。CUDA 显存的另一组参照来自 faster-whisper 上游的 `large-v2`，RTX 3070 Ti 上单路 beam 5 的 FP16 为 4,525 MB，INT8 为 2,926 MB。该组数据适合看量化的资源差异。[faster-whisper 上游基准](https://github.com/SYSTRAN/faster-whisper#benchmark)

#### 5.3.2 DSH SenseVoice（`dsh-speech`）

**用途与官方来源**：本插件通过 DSH 官方 `ctx.speechToText` 调用语音输入 Bundle 的本地 Provider；上游说明见 [DSH experimental voice-input bundle](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/experimental/voice-input-bundle) 和 [SenseVoice 官方项目](https://github.com/FunAudioLLM/SenseVoice)。插件目录中的 sherpa-onnx 导出说明来自 [sherpa-onnx SenseVoice export](https://k2-fsa.github.io/sherpa/onnx/sense-voice/export.html)；对应五语种预训练导出见 [sherpa-onnx pretrained models](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)。

**包体与运行**：项目文档写“约 239 MB 模型”；当前目录 `model.int8.onnx` 为 **239,233,841 bytes = 228.15 MiB**，因此安装提示与文件统计的单位/附加文件不同，不能混写。宿主识别器使用 CPU，插件音频侧车仍需可用的 Python 环境。上方实测涵盖直接识别，完整 Host 路径的实时率与 RAM 待测。按 ONNX int8 小模型部署，RAM 可先按**约 0.5–1.5 GiB 工作集估算**，需在目标机器复测。

**能力边界**：不翻译；日语填 `ja`，不确定时 `auto`。没有 `faster-whisper` 的热词和置信度；与 DSH 语音输入共用串行 worker，同时录音输入可能排队。适合无 NVIDIA/不想装 Python 的备用或低并发场景。

#### 5.3.3 OpenAI 兼容 HTTP API（云端或自建）

客户端只要求一个 `/v1/audio/transcriptions` 兼容服务，地址和 API key 环境变量由用户配置；提供方和价格由所用服务决定。请求默认模型为 `whisper-1`，可用 profile 的 `asrModel` 覆盖。本机只负责采音和上传，无本机模型显存需求。云端的“性能”应拆成上传、排队、服务端推理、下载四段；本插件未做跨网络基准。隐私边界也不同：音频离开本机前应由用户明确选择该档。

排查卡顿时，记录 HTTP 总延迟 p50/p95、超时和 429 比例。有置信度需求时，也要检查服务是否返回 `confidence`。

### 5.4 VAD、SenseVoice 标签与 CED 声音事件

| 组件 | 版本/文件 | 包体（当前工作区） | 本项目实测 | RAM/VRAM 口径 |
|---|---|---:|---|---|
| Silero VAD | `silero_vad_v4.onnx` | **1.72 MiB 实测**；文档约 2 MB | 作用是语音门控；白噪声/音乐误送 Whisper 的问题已在整改记录验证，缺失时退回 energy | CPU 短窗毫秒级为估算；不占 VRAM |
| SenseVoice int8 tagger | `sherpa-onnx-sense-voice-...-int8-2024-07-17/model.int8.onnx` | **228.15 MiB** | **约 0.3 s/句 CPU 实测**；给 emotion/event/style/语言 | RAM 未测；按常驻 ONNX 进程约 0.5–1.5 GiB 估算；VRAM 0 |
| CED mini | `model.int8.onnx` | **9.97 MiB**（float 版另为 37.25 MiB） | **约 0.02 s/1.5 s 窗 CPU 实测**；关键词事件 8 秒去重 | RAM 未测，按几十至数百 MiB 估算；VRAM 0 |

官方来源分别是 [Silero VAD](https://github.com/snakers4/silero-vad)、[SenseVoice](https://github.com/FunAudioLLM/SenseVoice)/[sherpa-onnx 导出](https://k2-fsa.github.io/sherpa/onnx/sense-voice/export.html)、[CED 原项目](https://github.com/RicherMans/CED) 以及 [sherpa-onnx CED audio-tagging example](https://github.com/k2-fsa/sherpa/blob/master/docs/source/onnx/javascript-api/examples/audio_tagging.rst)。本插件使用的 CED 包含 `class_labels_indices.csv` 和示例 wav；不要把示例音频计入生产模型包体。

置信度不能单独判断桌宠回声；应同时检查音源和回声过滤。过滤通过率与转写模型的字错率是不同指标。

### 5.5 OCR：RapidOCR、Windows OCR 与 Xiaomi-OCR-0

#### 5.5.1 RapidOCR（默认推荐的字幕 OCR）

0.16.0 配置页提供 `rapidocr` 与 `windows` 两档。RapidOCR 由 Python sidecar 运行，依赖固定在 [OCR 依赖清单](requirements-ocr.txt)，包括 `rapidocr==3.10.0`、`onnxruntime==1.19.2`、OpenCV、Pillow 等；模型按 RapidOCR 默认模型配置下载，仓库本身不提交 PP-OCR 权重。官方入口：[RapidOCR](https://github.com/RapidAI/RapidOCR)、[RapidOCR 模型列表](https://github.com/RapidAI/RapidOCRDocs/blob/main/docs/model_list.md)。

本机 RapidOCR 3.10.0 默认用 ONNX Runtime CPU。检测采用 PP-OCRv6 small（9.93 MB），识别采用 PP-OCRv6 small（21.23 MB），方向分类使用轻量中文分类权重（0.59 MB）。PaddleOCR 上游用 200 张通用与文档图测试端到端速度，PP-OCRv6 small 在 Xeon 8350C + ONNX Runtime 上为 **0.61 s/图**。同一文档的独立识别评测中，屏幕类准确率为 **79.7%**。本插件裁剪字幕与拼图批处理后的延迟和 RAM 峰值尚无同口径实测，默认 CPU 推理无需 GPU 显存。[PaddleOCR 官方基准](https://www.paddleocr.ai/latest/version3.x/algorithm/PP-OCRv6/PP-OCRv6.html)。

RapidOCR 的「OCR 精度」可选标准（`ocrQuality: standard`，Small 检测 + Small 识别）或「高精度 OCR」（`ocrQuality: high`，Small 检测 + Medium 识别）。两档均为本地 ONNX Runtime CPU；高精度档只更换识别模型，并不直接改善检测框漏行。按[安装说明](INSTALL.md#高精度-ocr可选)预下载模型，保存后重新开关盯屏生效；可在「环境自检」查看实际档位和加载错误。Windows OCR 不使用此设置。

插件每次最多把最近 3 秒的对话带竖拼后批量送 OCR；默认对话带为捕获高度的 55%–90%，因此 OCR 性能受图像宽度、批量帧数和字体大小影响。Windows OCR 是系统接口，零 Python/零模型下载，速度通常更快但识别率略低；本项目没有统一的两引擎准确率/延迟实测。

#### 5.5.2 Xiaomi-OCR-0（可选实时字幕引擎）

`ocrEngine: xiaomi-ocr` 使用 `ocrXiaomiPort`（默认 11434，范围 1024–65535）连接本机 Ollama，支持的模型固定为 `longwayxu/xiaomi-ocr-0:bf16`。不会将截图交给远程模型，不需要更改小 VLM 的设置。切换到或离开 Xiaomi、修改 Xiaomi 端口后，重新开关盯屏；关闭 OCR 则立即停止接收新字幕。

此模式按画面变化读单张字幕裁剪，不使用 RapidOCR 拼图批量档位。结果仅作字幕上下文，不当成经过核对的事实，也不自动替换语音转写。初次安装和模型下载见[安装说明](INSTALL.md#xiaomi-ocr-0可选实时字幕)。

若把「读取范围」切到「游戏画面全域」，同一本地模型会按整帧读取（`lib/xiaomi-ocr.js` 的 `recognizeFrame`）：画面仍不出本机、不需要上云同意，但整帧在 CPU 上通常数秒到数十秒，输出预算提到 512 token，2 MiB 图上限会自动降宽；结果是生成式上下文，不写证据、不进线索本。变化区域仍只支持本地 RapidOCR。

#### 5.5.3 DeepSeek 云端识别（可选）

两项分别选择，现有默认引擎不变。复用 DSH「设置 → 模型 → DeepSeek」里保存的官方 `DEEPSEEK_API_KEY`，不使用账号登录令牌，也不需要再粘贴一次密钥。保存后重新开关盯屏，在「环境自检」查看状态。

- **语音转写 → 转写引擎 → DeepSeek 云端 ASR**（`asrEngine: deepseek-asr`）：本地音频侧车采音、切句；只将启用且明确允许远端 ASR 的通道里检测到的语音短片段送到[官方 ASR API](https://api-docs.deepseek.com/zh-cn/guides/asr)。`http-api` 同样需要逐路授权。DeepSeek ASR 非流式、语言自动识别，无手动语种、热词或置信度；按上传音频时长计费。回环和麦克风可能包含其他应用或真人对话，授权前请核对音源和接收方。
- **字幕识别 → 识别引擎 → DeepSeek Flash**（`ocrEngine: deepseek-flash`）：盯屏时只发送字幕区域的裁图给 [Flash 视觉接口](https://api-docs.deepseek.com/zh-cn/guides/vision)，不是独立的 OCR API，按模型 token 计费。生成式转写仅用于字幕上下文，不用来修正 ASR 或坐实线索；解谜区域扫描及 HUD 识别仍走本地。
- **整帧上云（可选，默认关）**：当「读取范围」选「游戏画面全域」且引擎为 DeepSeek Flash 时，勾选「允许整帧上云」（`ocrFrameCloudConsent`）后，插件会把经捕获裁剪后的整帧游戏画面（不是整屏、不是未裁剪的浏览器窗口）发给同一个 Flash 视觉接口，按图片 token 计费；`ocrFrameCloudMaxPer10Min`（默认 6，0＝不限）控制频率。字幕条带路径不受影响，仍只发字幕裁图。全屏或浏览器来源没有裁剪时不会上传（`cloud-crop-required`）；撤销同意立即停止上传，读取范围保留但退回字幕条带。

#### 5.5.4 千问云 ASR（可选，支持热词）

`asrEngine: qwen-cloud` 把已授权的短语音片段发给千问AI平台（platform.qianwenai.com）的 Qwen 非实时 ASR（默认 `qwen-audio-3.1-asr-flash`）。和 DeepSeek 云端 ASR 一样：侧车只在本机切句，Host 上传，必须逐通道勾选远端 ASR 授权，撤回后不再上传；换引擎/改地址/改模型后重新开关盯屏。

- **密钥**：设置页「API Key（千问云）」的保存/清除只在 Host 侧调用 `ctx.credentials.set/unset('DASHSCOPE_API_KEY', …)`，值写进 **DSH 凭据库**，不写插件配置；Key 在千问AI平台控制台（platform.qianwenai.com → API Key）获取。页面只显示来源（DSH 凭据库 / 环境变量 / 旧版明文），从不回显值，也不传给 Python 侧车。旧版明文 Key 会在插件启动时自动迁移进凭据库（没有凭据服务时保留明文兜底）。解析顺序：凭据库中的存储值 → 旧版插件配置明文 → 环境变量/`.env`。清除已保存的 Key 后，环境变量兜底会重新生效。保存/清除接口只接受本机回环请求，且响应不包含 Key 本体。
- **可用模型**：千问AI平台的 **Qwen-Audio-ASR** 非实时同步系列：`qwen-audio-3.1-asr-flash`（默认，推荐）、`qwen-audio-3.0-asr-flash`；两者都支持即时热词与上下文增强。`qwen3-asr-flash`（千问3-ASR-Flash）在平台的即时热词支持表里没有，热词可能不生效；`*-filetrans`/`*-streaming`/`*-message`、Fun-ASR、Paraformer 使用异步任务/WebSocket 或不同的热词管理接口，本引擎未接入。
- **地址**：`asrQwenCloudBaseUrl` 必须是 https，默认 `https://maas.qianwenaiapi.com/api/v1`（千问AI平台的 MaaS 网关）；平台控制台给出其他 base_url 时按平台的填。
- **热词**：插件现有热词（以及「听错→正确」里的正确写法）会作为**即时热词**放进请求的 `parameters.vocabulary`，权重 4，最多 50 项、每项 ≤15 字；无效项丢弃但不会让转写失败。这就是这个引擎相对 `http-api` 的主要收益。
- **请求**：`POST {base}/services/aigc/multimodal-generation/generation`，`{model, input.messages[input_audio: data:audio/wav;base64,…], parameters:{format:'wav', sample_rate:16000, vocabulary}}`，带 `X-DashScope-SSE: disable`；只接受侧车产出的 PCM16 单声道 16 kHz WAV，单段 ≤120 秒。
- **结果**：解析千问AI平台 Qwen-Audio-ASR 同步响应（`output.text`），并兼容旧 DashScope 的 `output.choices[].message.content[].text` 与 OpenAI 兼容响应（`choices[].message.content`）；语言由云端自动检测，不带置信度、情绪和声音事件标签（这些仍按本地标签设置）。

### 5.6 Ollama 可选视觉型号

先区分两个视觉入口：仓库 [早期视觉侧车说明](../vision/README.md) 描述的是早期 `VISION_MODEL` Python 小 VLM 骨架；它明确“不下载权重”，即使路径配置正确，当前接口仍返回 `501 not-implemented`，不能把该 README 的模型路径当成 0.16.0 的可用推理后端。0.16.0 build 46 实际接通的是本机 Ollama，配置字段为 `visionVlmModel`/`visionVlmPort`，默认端口 `11434`。

插件 `visionVlmModel` 的设置候选是 `qwen3.5:0.8b` 与 `qwen3-vl:2b-instruct`；代码通过 Ollama `/api/show` 检查 `vision` 能力，拒绝 `remote_model`/`remote_host` 和 `*-cloud`，调用 `/api/chat`，`num_ctx=2048`、`num_predict=96`、`temperature=0.2`、`keep_alive=30m`。帧上限 4 MB，唤醒最多等 2.5 秒；描述按帧缓存 30 秒。以下包体来自 Ollama 官方模型页：

| 型号 | 官方页面包体 | 本项目资源/性能结论 |
|---|---:|---|
| `qwen3-vl:2b-instruct`（官方标签，Q4_K_M） | **1.9 GB** | [插件 README](../README.md#L149) 记录约 **1.8 GB VRAM** 的经验值；冷加载约 60 s，预热后 0.3–0.5 s；准确度优先 |
| `qwen3.5:0.8b` | **1.2–1.3 GB** | 更省资源，但项目记录几何图形误判案例；VRAM 峰值待测。显卡全量加载时可先为模型预留约 **2 GiB**，再按上下文与游戏负载测峰值 |
| 其他同系列（可手填但不在候选） | `qwen3-vl:4b` 约 3.3 GB；`qwen3.5:2b` 约 2.7–3.1 GB（官方页） | 0.16.0 未做这些型号的本机准确率、RAM、VRAM 或延迟基准，不应写成推荐实测 |

官方来源：[Ollama qwen3-vl 模型页](https://ollama.com/library/qwen3-vl)、[Ollama qwen3.5 模型页](https://ollama.com/library/qwen3.5)。Ollama 页面给的是模型包体/标签信息，不是显存峰值；上下文、图像尺寸、GPU offload 和并行请求会改变实际 VRAM。当前视觉通道设计为补充描述，不进入线索/记忆，不能替代 OCR 的文字证据。

### 5.7 BGE 语义嵌入侧车

插件默认目录是 `embed/models/bge-small-zh-v1.5-int8`，文件为 `model.onnx` + `tokenizer.json`；仓库不带权重，需脚本下载。官方模型与方法见 [BAAI/bge-small-zh-v1.5](https://huggingface.co/BAAI/bge-small-zh-v1.5)、[FlagEmbedding embedder model list](https://github.com/FlagOpen/FlagEmbedding/blob/master/examples/inference/embedder/README.md)。模型输出 512 维；官方 C-MTEB 资料列出该型号 512 维及中文检索/STS 等指标，本插件只使用向量余弦，不重新训练。

当前 [语义模型实测](SEMANTIC.md#L83) 的真实标定（INT8、CPU）应作为本项目基准：

- 工作区 `model.onnx` **24,010,842 bytes = 22.90 MiB**，含 tokenizer 后目录 **24.0 MB**（项目文档口径）；
- `/health` ready **579 ms**，单条 16–28 字中位 **5 ms**、p95 **7 ms**；10 条中位 **21 ms**、p95 **23 ms**；2000×512 top-5 **2.95 ms**；
- 同义句余弦 **0.647**，无关句 **0.195**；55 条真实回复最高相似度 **0.767**；召回阈值 0.60 有 5 组小样本支撑；
- RAM 未记录，按 ONNX Runtime + tokenizer 的**几十至数百 MiB 估算**；CPU 推理，VRAM 0；侧车缺模型时 `model:null` 且主链路 fail-open。

`semanticDedupThreshold=0.92` 仍是项目推断的安全影子档，尚无真实 `kind:'semantic'` 会话日志证明它能拦截重复；不要将该阈值写成准确率结论。

### 5.8 云端模型与会话模型：边界和记录方法

#### 5.8.1 云端 ASR

`http-api` 只定义 OpenAI 兼容的 `/v1/audio/transcriptions` 接口，不绑定 OpenAI、DeepSeek 或其他单一服务；provider、模型名、价格、区域和数据保留策略由用户填入的服务决定。性能记录应包含：音频时长、上传字节、端到端 p50/p95、HTTP 状态、服务端返回的 `confidence`、重试/429/超时；云端 RAM/VRAM 与模型包体属于服务商信息，不能填本机值。

DSH 官方实验语音 Bundle 默认是本地 SenseVoice Provider；官方架构说明强调 Provider 必须显式选择，不能因本地失败静默上传云端。若另装云 Provider，需在这里单列 provider ID、官方模型卡、计费和数据边界。

#### 5.8.2 会话模型（陪看/解谜模型）

`dsh-game-companion` 只把“变化摘要 + OCR + ASR + 记忆 + 可选图片”送进当前 DSH 目标会话；它不拥有会话的模型选择器，也不下载会话 LLM。会话模型的型号、上下文窗口、输入/输出单价、服务端延迟、是否支持图片/工具调用，应从当前 DSH 安装与目标会话的 provider 配置读取，不能从本插件的 `visionVlmModel` 推断。

对复盘或部署报告，建议单独记录以下字段（**会话实测/服务商资料**）：`provider`、`model`、模型版本/快照日期、是否云端、上下文上限、首 token 延迟 p50/p95、完整回复延迟 p50/p95、输入/输出 token、图片计费、工具调用成功率和失败重试。没有这些记录时写“未测”，不要用 Ollama 的视觉模型包体或 ASR 的 RTF 代替。

### 5.9 安装体积与并行资源估算

当前工作区模型文件统计（只用于核对，不代表发布包，因为 `.gitignore` 排除了权重和 venv）：

| 组件 | 文件合计 |
|---|---:|
| faster-whisper large-v3-turbo | **1546.5 MiB 实测** |
| SenseVoice int8 导出目录（含测试 wav） | **229.4 MiB 实测**；生产仅模型约 228.15 MiB |
| CED mini 目录（含 float、int8、测试 wav） | **50.7 MiB 实测**；只装 int8 模型约 9.97 MiB |
| Silero VAD | **1.72 MiB 实测** |
| BGE int8 目录 | **23.32 MiB 实测** |
| OCR venv | **388.6 MiB 实测**（依赖环境，不含未来按需模型缓存） |
| ASR venv | **2358.5 MiB 实测**（含 CUDA wheels；CPU-only 会明显更小） |

**并行运行预算（规划估算）**：

- 仅 OCR（RapidOCR CPU）+ BGE：约 **0.2–0.8 GiB RAM**；
- `dsh-speech` + SenseVoice/CED/Silero + OCR：约 **1–3 GiB RAM**；
- `faster-whisper` CUDA int8 + 标签模型：建议 **4–6 GiB 可用 RAM + 2–3 GiB VRAM**；
- Ollama `qwen3-vl:2b` 与 faster-whisper 同机：建议 **8 GiB 以上可用系统 RAM、6 GiB 以上显存**，实际取决于 offload/上下文；这是保守部署估算，不是本项目测量；
- 同时运行多个视觉/ASR模型会发生页换入、首请求抖动和显存抢占，优先错峰或关闭不需要的可选标签/视觉通道。

### 5.10 证据、限制与复测清单

#### 已有实测

- ASR 来源与过滤边界见[音频通道](AUDIO-CHANNELS.md)。
- faster-whisper、SenseVoice 标签、CED、Ollama 热/冷推理：[插件实现与实测记录](DETAIL.md) 的音频与 build 46 小 VLM章节。
- BGE 真实权重标定与延迟：[语义模型实测](SEMANTIC.md#L83)。
- 当前权重文件大小：2026-12-08 对 `asr/models` 与 `embed/models` 的文件统计；发布前下载压缩包应另测。

#### 未测或只能估算

- faster-whisper 的硬件型号、RAM/VRAM 峰值、首请求加载、不同音频时长的 RTF；
- SenseVoice `dsh-speech` 的端到端实时率、RAM 和串行排队延迟；
- RapidOCR 与 Windows OCR 的统一准确率、p50/p95、RAM；
- Ollama 型号的 VRAM 峰值、tokens/s、中文游戏画面准确率；官方页面包体不等于显存；
- 云 ASR 和当前 DSH 会话模型的 provider 端延迟、价格、上下文和资源；
- BGE 的真实会话语义去重效果；当前 `semanticShadow=true` 的阈值结论仍需长局日志。

#### 建议复测方式

固定同一台机器、同一段 16 kHz 音频/同一批游戏帧，分别记录冷启动与热态；每项至少运行 30 次，报告 p50/p95、模型包体、进程 RSS、GPU 显存峰值和是否发生串行排队。ASR 同时报告实时率与转写质量样本；OCR 报字符级准确率/漏检/污染；视觉模型报画面描述正确率和误判类型；会话模型报首 token 与完整回复延迟，并把云端费用单独列出。

### 5.11 官方来源索引

- [OpenAI Whisper large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo)；[SYSTRAN faster-whisper](https://github.com/SYSTRAN/faster-whisper)；[CTranslate2](https://github.com/OpenNMT/CTranslate2)；[CTranslate2 conversion model](https://huggingface.co/mobiuslabsgmbh/faster-whisper-large-v3-turbo)。
- [FunAudioLLM SenseVoice](https://github.com/FunAudioLLM/SenseVoice)；[sherpa-onnx SenseVoice 导出](https://k2-fsa.github.io/sherpa/onnx/sense-voice/export.html)；[预训练模型](https://k2-fsa.github.io/sherpa/onnx/sense-voice/pretrained.html)。
- [Silero VAD](https://github.com/snakers4/silero-vad)；[CED 原项目](https://github.com/RicherMans/CED)；[sherpa-onnx CED 示例](https://github.com/k2-fsa/sherpa/blob/master/docs/source/onnx/javascript-api/examples/audio_tagging.rst)。
- [RapidOCR](https://github.com/RapidAI/RapidOCR)；[PaddleOCR 上游模型比较](https://www.paddleocr.ai/latest/version3.x/algorithm/PP-OCRv6/PP-OCRv6.html)。
- [BAAI/bge-small-zh-v1.5](https://huggingface.co/BAAI/bge-small-zh-v1.5)；[FlagEmbedding Embedder 模型表](https://github.com/FlagOpen/FlagEmbedding/blob/master/examples/inference/embedder/README.md)；[中文 C-MTEB 结果](https://github.com/FlagOpen/FlagEmbedding/blob/master/research/C_MTEB/README.md)。
- [Ollama qwen3-vl:2b-instruct](https://ollama.com/library/qwen3-vl:2b-instruct)；[Ollama qwen3.5:0.8b](https://ollama.com/library/qwen3.5:0.8b)。
- [DSH experimental voice-input bundle](https://github.com/deepseek-ai/deepseek-harness/tree/master/packages/experimental/voice-input-bundle)；[DSH voice-input architecture note](https://github.com/deepseek-ai/deepseek-harness/blob/master/.agents/notes/implemented/architecture/2026-09-16-experimental-voice-input.zh.md)；[DSH Session 说明](https://deepseek-harness.github.io/deepseek-harness/reference/subsystems/session)。

## 6. 提醒、吐槽和桌宠

### 6.1 提醒/唤醒总开关与节奏

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `autoNotify` | 变化时主动提醒 | `false`；布尔值 | 盯屏检测到合格画面变化时主动唤醒模型；必须打开后，下面的文本唤醒、唤醒提示词、附图和提醒频率才会产生主动消息。先以关闭调试采样，确认目标和 OCR 后再开。 |
| `notifyMinGapMs` | 最短提醒间隔（秒） | `45000` ms（45 秒）；运行时 `0–3600000` ms，UI 以秒编辑，清空/填 0 表示不限最小间隔 | 画面唤醒的最小间隔；结局/收尾等优先唤醒可越过普通节奏门。建议 45–90 秒，实时互动才降到 0。恐怖解谜的 `puzzleShareQuota=true` 时，线索通知也会共享这道间隔。 |
| `notifyUnlimited` | 不限提醒条数（实时模式） | `false`；布尔值 | 打开后移除画面唤醒的 10 分钟条数上限；仍受 `notifyMinGapMs`、场景门和重复屏幕过滤影响。高频游戏不建议打开。 |
| `notifyMaxPer10Min` | 每 10 分钟提醒上限（条） | `10`；运行时 `0–1000`，`0` 也表示不限；仅在 `notifyUnlimited=false` 时生效 | 画面唤醒窗口配额；优先/结局消息不按普通条数门拦截。普通陪看建议 6–20，避免 token 突增。 |
| `wakeWithImage` | 唤醒时附带画面 | `true`；布尔值 | 将当前帧随主动唤醒直接发给模型，省一次 `game_look`；Host 不支持图像附件时会退化为文字唤醒。采集目标不稳定或图片成本敏感时关闭。 |
| `wakeSpeechSec` | 带上多少语音（秒） | `15`；运行时 `5–120` | 每次唤醒前附带最近语音转写窗口；只有 ASR 已启用且音源可信时才有剧情意义。窗口太大容易把旧台词带入当前场景。 |
| `wakeSpeechLines` | 带上多少语音（句） | `4`；运行时 `1–10` | 限制随唤醒附带的最近语音句数；与秒数同时取限制，建议 3–5。 |
| `wakeMaxChars` | 唤醒回复字数上限 | `120`；运行时 `20–120` | 限制一次唤醒的聊天回复长度；桌宠另受 `petMaxChars`/硬上限约束。提示词仍要求一句话，建议保持 120。 |
| `wakeMergeWhileBusy` | 忙时合并补发（schema 隐藏键） | `true`；布尔值 | 目标会话排队达到 4 条时，把新唤醒合并成一个待发消息，队列恢复后补发；关闭会回到旧的“忙时跳过”。适合长回合模型，建议开启。 |
| `dedicatedWatchDialogue` | 复用专用盯屏对话 | `false`；布尔值 | 开启后所有自动提醒复用名为“肥鱼实况”的专用对话；关闭则优先使用已绑定对话。多次切换游戏或需要隔离提醒时开启。 |
| `shadowMode` | 全局影子运行 | `false`；布尔值 | 正常组装唤醒与吐槽、写决策日志，但不发送模型/桌宠；用于调参回放。它是全局门，打开后会压住实际发送。 |
| `decisionLog` | 决策日志（高级/隐藏键） | `true`；布尔值 | 将唤醒、吐槽、桌宠和抑制原因写入 `logs/decisions-YYYY-MM-DD.jsonl`；复盘和排查“为什么没说”时应保持开启。 |

### 6.2 文本唤醒与渐变补偿

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `textWakeEnabled` | 台词/线索也提醒 | `true`；布尔值；仅 `autoNotify=true` 时有效 | 画面不动但 OCR/线索扫描/ASR 已读到高信息台词时也可唤醒；关闭即退回只看画面变化。剧情文字驱动的游戏建议开启。 |
| `textWakeMinScore` | 文本唤醒分数线（UI 随“文本唤醒的节奏”显示） | `45`；运行时 `20–100` | 信息量门槛；数字/日期/顺序、死亡/身份/规则、告别等加分，浏览器 UI/菜单/纯数字会硬过滤。提高到 60–75 可减少打扰，降低到 30–40 可减少漏剧情。 |
| `textWakeGapSec` | 文本唤醒间隔（秒） | `30`；运行时 `15–600` | 文本通道自己的最小间隔；与画面通道 45 秒默认值分开。建议 30–60。 |
| `textWakeMaxPer10Min` | 文本唤醒每 10 分钟上限（条） | `6`；运行时 `0–30`，`0` 不限 | 文本通道独立配额，不会被画面唤醒条数吃掉；线索较多时保持 6，追求实时可填 0。 |
| `textWakeKinds` | 文本唤醒来源（schema 隐藏键） | `ocr,clue,asr`；逗号分隔，可用 `ocr`、`clue`、`asr`；空字符串回退全开 | 选择哪些已有文字来源可叫醒：`ocr` 字幕带、`clue` 静态线索扫描、`asr` 语音。只有 OCR 噪声大时可先填 `clue,asr`；来源未启用时自然没有候选。 |
| `textWakeStaticSec` | 画面唤醒后静默（秒） | `20`；运行时 `0–120` | 画面唤醒后给模型留出回应时间，避免同一事件再由文字通道说一次；需要实时文字时可降到 0。 |
| `textWakeDedupeSec` | 文本唤醒去重窗口（schema 隐藏键） | `180`；运行时 `30–600` | 同句或近似 OCR 读法在窗口内只触发一次；字幕重复时建议 180–300，误合并不同句子时降到 60–120。 |
| `textWakeShadow` | 文本唤醒影子验证（schema 隐藏键） | `false`；布尔值 | 仅记录文本通道本来会发送的内容，不发送；比 `shadowMode` 更窄，只影响文本唤醒。 |
| `changeDrift` | 慢变化/长基线（高级键） | `true`；布尔值 | 窗口采集后端比较约数秒前的网格，补捉黑场渐亮、慢推镜；不额外截图。全屏/不提供长基线的后端会自然无效。 |
| `changeDriftSec` | 长基线回看秒数（高级键） | `4`；运行时 `3–5` | 慢变化比较的历史距离；默认 4，动画较快可用 3，慢渐变可用 5。 |
| `changeLocalCut` | 局部突变也唤醒（高级键） | `true`；布尔值 | 小块突变（对话框、道具出现）也算画面事件；字幕重写仍被识别为 overlay，不单独唤醒。动画很多的游戏可关闭。 |
| `changeAreaCut` | 面积变化也唤醒（高级键） | `true`；布尔值 | 分散但覆盖面足够大的变化也算事件；同样不把纯字幕重写算作画面唤醒。 |
| `goreFastChannel` | 血腥/闪光快通道（高级键） | `false`；布尔值 | 低于常规变化阈值时也保存暗红块/硬白闪帧，**只留证据，不唤醒模型**；需要复盘跳切时开启，想省磁盘时关闭。 |

### 6.2.1 静默整理（实验）

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `silentReviewEnabled` | 静默整理（实验） | `false`；布尔值；独立于 `autoNotify` 和 `textWakeEnabled` | 盯屏时在「新线索出现、一段对话停下、换镜后、已送达 3 次搭子回复后」偶尔做一次**不发言**的模型调用：只把最近字幕/语音转写和已送达的回复整理成短笔记（最多 3 条线索、2 条回复复盘），下一次画面/文本唤醒会带上这份笔记。它不产生对话回合、不推桌宠、不上传截图或音频，但会增加模型用量；首版阈值（2/4/3/5 秒等待、30 秒冷却、每 10 分钟 6 次、5 秒超时、320 输出 token）固定在代码里。 |

开启前提：模型路由取当前陪看会话已解析的 provider/model，取不到时用 Host 默认模型；两者都不可用时静默跳过并写 `silent-review` 决策日志，不会退回成一次聊天回合。笔记只在本场有效（换采集目标、换视频记忆、切游戏/周目、关盯屏即清空），不写进 `game_memory`、谜题表或会话历史。想看它到底做了什么：`logs/decisions-YYYY-MM-DD.jsonl` 里的 `kind: "silent-review"` 记录（触发原因、条数、耗时、token 用量、跳过/失败原因），不复制原文。

### 6.3 唤醒提示词

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `wakePromptPreset` | 唤醒提示词 | schema 默认空字符串；运行时空值解析为 `buddy`；有效 `buddy`（搭子）、`narrator`（解说员）、`custom`（自定义） | `buddy` 侧重真实反应和陪玩，`narrator` 补机制/关系/伏笔；普通实况先用搭子，容易漏机制再用解说员。 |
| `useCustomWakePrompt` | 旧版自定义唤醒开关（兼容隐藏键） | `false`；布尔值；新配置应优先 `wakePromptPreset=custom` | 旧 profile 仍读取此键；当 `wakePromptPreset` 为空时，`true` 会解析成 `custom`。配置页切换自定义会同步写入此兼容键。 |
| `wakePrompt` | 自定义唤醒指令 | `''`；最多 1200 字；空值回退搭子预设 | 只写补充要求，不要重复 marker、长度和工具合同；最终提示词还会追加实体判断、场景语气、记忆和解谜附录。 |
| `wakePromptEffective` | 实际发送的提示词（只读预览） | 派生值，不写入 schema；由 Host `/dsh-game-companion/wake-prompt` 实时计算 | 用它核对“页面显示的提示词”和实际唤醒是否一致；不要把它写回 profile。 |

### 6.4 桌宠输出、连接和打断

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `petBackend` | 显示在哪 | `off`；有效 `off`、`dsh-pet`、`webhook`、`standalone`、`fish-withu` | 选择气泡出口；不开后端时仍可在聊天里收到回复，但不会发桌宠。先用 `dsh-pet`，自建 Live2D 用 `webhook`，独立应用用 `standalone`，鱼你一起用 `fish-withu`（同进程的 `dsh-fish-withu` 插件，无端口、无令牌）。 |
| `petEndpoint` | 后端地址 | `''`；URL 字符串 | `dsh-pet`/`webhook` 的地址；空值自动用 Host `http://127.0.0.1:<Host端口>`，`standalone` 与 `fish-withu` 忽略。Webhook 必填完整 POST 地址。 |
| `petName` | 宠物名称 | `main`；字符串 | `dsh-pet` 的 pet id；Webhook/独立桌宠/鱼你一起忽略。 |
| `standalonePort` | 独立桌宠端口 | `17890`；运行时 `1024–65535` | 独立桌宠监听的本机端口；需与 standalone-pet 应用一致。 |
| `standaloneToken` | 配对令牌 | `''`；字符串，最多 256 字（应用通常是 48 位十六进制） | 留空时读取 `%LOCALAPPDATA%\\dsh-standalone-pet\\config.json`（也会兼容 roaming 配置）；填写值优先于应用配置，令牌不会写决策日志。 |
| `petDurationMs` | 显示时长（毫秒） | `8000`；运行时 `1000–60000` | 气泡停留时间；建议 6000–10000，过长会遮挡游戏。独立桌宠还按消息类型有自己的过期时间。 |
| `petMaxChars` | 气泡字数上限 | schema/运行时默认 `28`；有效 `16–28`；解谜消息硬上限 `32` | 普通陪看桌宠一眼可读的字素上限；bundle 示例曾写 `120`，但 Host 运行时会夹回 28，手册以真实生效值为准。 |
| `petSplitSegments` | 长回复拆条（高级/隐藏键） | `3`；运行时 `0–3`；0 恢复旧的单条截断 | 长回复最多拆成完整句的多条气泡；建议 2–3，避免长句只显示半句。 |
| `petOnlyMarked` | 播报模式 | `true`；布尔值 | 「只播有料」只播以 `🐟` 开头的自动陪看回复；「无话不谈」也播无标记的自动回复和陪看会话里的普通聊天回复。两档都去掉开头标记，不播「无」。解谜提示沿用原规则。 |
| `petChatReplyEnabled` | 聊天回复也上桌宠 | `true`；布尔值 | 仅在「只播有料」下显示并生效。开启时，主动提问的回答无需鱼标记。「无话不谈」始终包含普通聊天，切回「只播有料」会恢复之前的选择。 |
| `toneEnabled` | 人味（实验） | `false`；布尔值 | 给 `🐟` 气泡的正文挂一个没用的语气字（`啊 / 啦 / 嘛 / 的`），像真人说话那样松一点。只加字、不改内容，不碰数字/引号/代码/链接；谜题句、事实句、惊吓和告别/反转场景一律不动；加上去会超过 `petMaxChars` 就整句放弃。同一个节拍用同一个 seed，重试得到同一句。它不调用模型、不发言。算法来自 [dsh-fish-tone](https://github.com/MX3a48c5/dsh-fish-tone)（MIT）。 |
| `toneStrength` | 掰多少 | `light`；有效 `light` / `normal` | `light` 大约六句里挂一次尾巴；`normal` 约三句一次，并让多句气泡的第二句更容易带一下犹豫。泡只有 28 字，两档都只加一两个字。 |
| `toneGuardSpans` | 语气词禁区 · 引号/数字 | `true`；布尔值 | 人味的第一道保护：句子里出现中文引号 `「」『』`、冒号或数字就整句不加语气字（这种形状多半是线索、标签或「角色：台词」）。剧情向游戏几乎句句带引号，可以关掉它；代码块、行内代码和链接属于硬禁区，无论开关都不动。关闭后句尾的数字/字母检查仍然生效，不会出现「2413 啊」。 |
| `toneGuardSerious` | 语气词禁区 · 沉重词 | `true`；布尔值 | 人味的第二道保护：句子里出现 `死 / 杀 / 墓 / 血 / 哭 / 告别 / 对不起 / 原谅` 这类词就整句不动，免得在悼词后面笑出来。默认开；确认能接受紧张场景里的语气字再关。 |
| `petSpeak` | 念出来 | `true`；布尔值 | 让 dsh-pet/独立桌宠使用自己的 TTS；Webhook 只在接收方支持 `speak` 时有意义；鱼你一起按它自己的「声音」设置念，此开关不影响它。频繁 429 时可关语音保留气泡。 |
| `petAnimations` | 加动作标签 | `true`；布尔值 | 两种播报模式均可独立开启。允许模型在句尾附上 `（吓）（困）（吃）（乐）（尬）（疑）`，没有动作也能播。关闭时不请求、不执行这些动作，已知尾标签仍从正文中移除。鱼你一起执行动作还需开启「脚本」。 |
| `fishWithUScript` | 脚本 | `true`；布尔值 | 鱼你一起专用：把六个标签翻译成她的情绪参数和 `〔身体指令〕`——`（吓）→surprised+〔＞＜〕`、`（困）→calm+〔闭眼〕`、`（吃）→happy+〔微笑〕`、`（乐）→happy+〔得意〕`、`（尬）→〔冷汗〕`、`（疑）→〔圈圈眼〕`；谜题提示带 `〔眼镜 竖食指〕`。指令算进她的 `bubbleMaxChars`（默认 26），所以陪看句先按指令长度缩短再发；谜题句不缩，宁可让气泡拆成两条也不丢线索。关掉只发文字。 |
| `fishWithUTone` | 语气词 | `false`；布尔值 | 鱼你一起专用：在句首加 `(轻笑)/(喘气)/(叹气)/(清嗓子)`。只对 MiniMax speech-2.8 系列生效，而且真的会出声；收尾/告别场景建议保持关闭。需要 `fishWithUScript` 同时打开。 |
| `fishWithURequireTag` | 旧版兼容项 | `false`；布尔值 | 旧版鱼你一起启用「严格动作标签」时，沿用「只播有料」。重新选择播报模式并保存后，以新选择为准。 |
| `petWithFrame` | 附带画面 | `false`；布尔值 | 将最新帧 URL 放入桌宠消息；玩家已看屏幕时通常关闭，远程/旁屏桌宠才考虑开启。 |
| `petInterruptOnAsk` | 玩家提问时打断（schema 隐藏键） | `true`；布尔值 | 玩家发消息时取消独立桌宠尚未播放的生成，避免旧气泡盖住玩家回合；关闭则让当前句播完。 |
| `petInterruptOnVoice` | 玩家说话时打断（schema 隐藏键） | `false`；布尔值 | 仅 `player` 麦克风通道识别到语音时打断，且 2.5 秒去抖；麦克风默认关闭，未做回声消除时建议保持关闭。 |
| `decisionLog` | 决策日志 | `true`；布尔值 | 也记录桌宠过滤、拆条、动作、连接失败和打断；关闭会让复盘缺少出口证据。 |

配置页的独立桌宠“刷新状态/测试气泡”走 Host 代理，不依赖 盯屏开关：状态会区分已连接、未启动、令牌错误、协议不兼容和连接失败；测试气泡只应在用户点击时发送。相关路由见 [`index.js`](../index.js#L11763-L11841)，桌宠协议与 token 优先级见 [`pet-backend.js`](../lib/pet-backend.js#L153-L194)。

鱼你一起（`petBackend=fish-withu`）没有端口和令牌可填：两个插件在同一个 Host 进程里，Host 直接读 `dsh-fish-withu` 注册的 `fishWithU` 服务（`ctx.get('fishWithU')`，每次发送都重新取，重载即生效），设置页的「刷新状态/测试气泡」走 `/dsh-game-companion/pet-fish-withu/status|test`，状态区分已连接、启动中、未启动、未加载；插件没装或没启用时气泡记 `not-loaded` 软失败，不会伪装成网络故障。见 [`pet-backend.js`](../lib/pet-backend.js) 的 `fish-withu` 分支与 [`pet-fish-withu.test.mjs`](../tests/pet-fish-withu.test.mjs)。

她的脚本层（`fishWithUScript` / `fishWithUTone`）把气泡翻译成「情绪参数 + `〔身体指令〕` + 正文」，翻译表在 [`fish-withu-script.js`](../lib/fish-withu-script.js)。两条硬边界：`emotion` 只发她接受的七个词（`puzzled`/`curious` 不发，改由 `〔冷汗〕`/`〔圈圈眼〕` 演）；`〔…〕` 会算进她的 `bubbleMaxChars`，所以陪看句在 shaping 前就把指令长度扣掉，谜题句不扣（宁可拆两条气泡也不切线索）。每次翻译写一条 `kind: fish-withu-script` 决策日志（`cue`/`tone`/`emotion`/`dropped`），复盘能解释「为什么这一句没动作」。

### 6.5 吐槽模式与触发门

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `banterMode` | 吐槽模式 | `off`；有效 `off`、`lines`、`facts` | `lines` 用最近对白生成独立吐槽；`facts` 只对窗口 HUD 中确认的波次/目标/结算事实开口，并替代普通画面唤醒；必须先选桌宠后端。 |
| `banterEverySec` | 吐槽间隔（秒）/事实吐槽间隔（秒） | `90`；运行时 `30–600` | 两次吐槽的基础最小窗口；自适应节奏会在此基础上抽取并受硬范围约束，固定节奏才严格按它等待。建议 90–150。 |
| `banterPace` | 节奏 | `adaptive`；有效 `adaptive`、`fixed` | 自适应会考虑场景、玩家最近操作和上一句长度；固定只按 `banterEverySec`，适合做可复现实验。 |
| `banterTrigger` | 什么时候开口 | `lines`；有效 `lines`、`events` | `lines` 攒到至少两句真实对白即可尝试；`events` 还要求画面/音频/对白显著性过门槛。想安静陪看选 `events`。 |
| `banterMinScore` | 开腔门槛 | `50`；运行时 `20–100`；只在 `banterTrigger=events` 生效 | 事件节奏的 0–100 显著性分数；默认 50 约等于三句对白，画面大变或突发音效再加分。提高到 65–80 更安静。 |
| `banterWindowSec` | 取词窗口（秒） | `30`；运行时 `10–120` | 吐槽素材回看窗口；建议 30，剧情对白密集可 45–60。 |
| `useCustomBanterPrompt` | 自定义吐槽指令 | `false`；布尔值 | 打开后用 `banterPrompt` 替换内置吐槽要求；插件仍会自动附加时间戳对白、避免重复和 `🐟` 标记规则。 |
| `banterPrompt` | 吐槽指令 | `''`；最多 300 字；空值使用内置指令 | 只写“怎么吐槽”；不要把对白素材复制进配置。建议明确“不复述、不剧透、允许/禁止调侃玩家”。 |
| `hudRect` | HUD 区域 | `''`；窗口客户区像素矩形 `x,y,w,h` | `facts` 模式的 HUD OCR 区域；只在窗口采集、OCR 已开、主动提醒已开时有效。框住波次/目标/结算文字，不要框全屏。 |
| `banterShadow` | 影子验证 | `false`；布尔值 | `facts` 模式只记 `fact-candidate`/`banter-shadow`，不唤醒模型、不播报；用于先确认 HUD 识别不会误报。 |
| `audioChannels` 的游戏通道 | 游戏音频 → 我确认此设备只接收目标游戏的声音 | `confirmed: false` | 仅实际采集的已确认隔离游戏音频可作为剧情对白来源；桌面及玩家音频不进入剧情吐槽。 |
| `dedicatedWatchDialogue` | 复用专用盯屏对话 | `false`；布尔值 | 吐槽通过同一盯屏路由发送；与普通唤醒共用路由选择。 |

吐槽还有硬门：`petBackend=off` 时不会独立吐槽；盯屏/采集目标无效、会话排队达到 4 条、惊吓/结局/菜单/情绪场景、玩家刚提问或恐怖解谜 `puzzleBanterPolicy` 暂停时都会跳过；`banterMode=facts` 还会让 `maybeNotify` 的普通画面唤醒直接返回。实现见 [`index.js`](../index.js#L5163-L5215) 与 [`banter-trigger.js`](../lib/banter-trigger.js#L90-L123)。

### 6.6 提醒、吐槽与桌宠的门/优先关系

| 优先层 | 规则 |
|---|---|
| 1 | 玩家自己的提问/消息优先；会记录最近玩家消息，按配置打断独立桌宠，并使旧的待发段落失效。 |
| 2 | 恐怖解谜线索通知/谜题通知优先于普通画面唤醒，普通画面唤醒优先于吐槽；同一批候选按 `player > puzzle > wake > banter` 选择一个，落选项写 `puzzle-suppress`。 |
| 3 | `shadowMode=true` 是全局发送门：唤醒、吐槽仍组装/记日志，但不发送；`textWakeShadow`、`banterShadow` 只分别影子化自己的通道。 |
| 4 | `autoNotify=false` 会使主动唤醒、文本唤醒和事实吐槽的主动提醒失效；`textWakeEnabled` 只有在 `autoNotify=true` 时才有作用。 |
| 5 | 普通画面唤醒受 `notifyMinGapMs` 和 `notifyMaxPer10Min`（除非 `notifyUnlimited=true`）限制；文本唤醒另有 `textWakeGapSec`/`textWakeMaxPer10Min`，但 `puzzleShareQuota=true` 时还要让位于共享的 `notifyMinGapMs`。 |
| 6 | 场景门会静默菜单、制作名单、外部页面和惊吓期间的普通输出；结局卡/收尾属于优先事件，可越过普通间隔一次。重复的屏幕文字没有新对白/换镜时也不再重复唤醒。 |
| 7 | 桌宠按播报模式接收自动回复：「只播有料」要求鱼标记，「无话不谈」也接收无标记回复。两档都会先去掉开头的标记再播报。 |

> `changeDrift`、`changeLocalCut`、`changeAreaCut` 和 `goreFastChannel` 属于采样/非文字画面分组，但它们决定哪些画面事件进入提醒门；VLM 的 `visionSalient` 例外会自己产生一次高显著唤醒，详见下表。

### 6.7 非文字画面与 Host schema 隐藏键

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `visionVlm` | 启用小 VLM | `false`；布尔值 | OCR 没读到文字时给唤醒附一条 Ollama 本地画面描述；不延迟普通唤醒。需填写本机模型。 |
| `visionVlmModel` | Ollama 视觉模型 | schema `''`；字符串；只接受本机 Ollama 模型名 | 例如 `qwen3-vl:2b-instruct`；云端/hosted 标签会被拒绝。bundle 示例值为该模型名，但 Host schema 默认空。 |
| `visionVlmPort` | Ollama 端口 | schema `8768`，实际默认 `11434`。页面 `1024–65535`，Host 可读取 `1–65535` | 当前推荐 `11434`；填 8768 也会按兼容规则连接 11434。 |
| `visionVlmMaxPer10Min` | 小 VLM 描述上限 | `6`。页面 `1–60`，Host `0–60` | 常规描述每 10 分钟的调用额度。Host 值 0 禁用普通描述额度，巡场和主动唤醒另有控制。 |
| `visionSalient` | 小 VLM 主动唤醒 | `false`；布尔值 | 只有识别到主体被断头/爆裂/撕裂等破坏才主动叫醒，并携带那一帧；普通描述仍不唤醒。需 `visionVlm=true` 且模型可用。 |
| `visionSalientMaxPer10Min` | 主动唤醒上限 | `12`；运行时 `1–60` | VLM 主动唤醒配额；惊吓/恐怖段落建议降到 3–6。 |
| `visionSalientGapSec` | 主动唤醒间隔 | `8`；运行时 `2–120` | 两次 VLM 主动唤醒之间最小间隔。 |
| `visionSalientHoldSec` | 主动唤醒后压住普通唤醒 | `6`；运行时 `0–60` | 主动唤醒后压住同一事件的普通画面唤醒；不要设 0 除非需要极实时事件流。 |
| `visionAmbient` | 小 VLM 巡场 | `false` | 按间隔分析最近的可用帧，普通描述补充到后续唤醒。当前实现与主动唤醒共用分析函数，只有打开巡场也可能在判定主体破坏时进入主动提醒路径。需要杜绝这一路触发时，两项都关闭。[分析入口](../index.js#L5890) |
| `visionAmbientSec` | 巡场间隔 | `30`；运行时 `10–300` | 巡场周期；建议 30–60。 |
| `visionAmbientAfterWakeSec` | 刚唤醒后安静 | `6`；运行时 `0–120` | 带图唤醒后先不重复巡场。 |
| `visionAmbientMaxPer10Min` | 巡场上限 | `20`；运行时 `1–120` | 巡场独立配额；过大只增加 Ollama 负载，不会增加提醒条数。 |
| `videoBoxSource` | 播放器裁剪来源 | schema `''`；有效 `''`、`off`、`heuristic`、`model` | `''` 回落旧 `autoVideoBox`；`heuristic` 找最大播放器；`model` 由模型写 0–1 比例。它决定 VLM/唤醒看到的画面范围，详情由采集章节说明。 |

## 7. 恐怖解谜

> `gameMode=horror-puzzle` 是叠加层，不会替换陪看；陪看采样、OCR、ASR 和记忆仍运行，解谜层只增加证据/线索/谜题状态，并按策略抑制某些唤醒或吐槽。`puzzle*` 字段随这个扩展开关使用。

### 7.1 解谜状态与线索扫描

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `gameMode` | 恐怖解谜扩展 | `watch`；有效 `watch`、`horror-puzzle` | 开启 `horror-puzzle` 才启用线索证据、谜题表、提示等级和剧透门。普通陪看不需要开。 |
| `puzzleGameId` | 游戏 ID | `''`；字符串，最多 40 字（路径会安全化） | 线索/谜题目录的游戏分区；不同游戏必须分开，留空使用 `default`。 |
| `puzzlePlaythrough` | 周目 / 存档 | `''`；字符串，最多 24 字（路径会安全化） | 二周目或换存档时更换，防止旧周目线索/答案串入。 |
| `puzzleScanSec` | 静态巡检间隔（秒） | `30`；运行时 `0–300`，`0` 关闭；扫描实现低于 5 秒仍按 5 秒执行 | 画面不动时扫描墙字、纸条、道具栏。Host schema/`cordis.patch.yml` 默认 30；配置页旧草稿初始化曾显示 20，保存后应以 Host 读取的 30 为准。建议 30–60，静态谜题多可 15（实际最小 5）。 |
| `puzzleClueRegion` | 线索识别区域 | `full`、`band` 或像素矩形 `x,y,w,h`，默认 `full` | `full` 使用当前有效捕获区，设了 `captureRect` 时读裁剪后的画面。`band` 沿用字幕带。自定义矩形按原始采集像素填写，适合固定便签或密码盘。 |
| `puzzleOcrEnhance` | 暗图增强 | `true`；布尔值 | 对线索区做 gamma 1.35 + CLAHE；暗场建议开，明亮画面或 OCR 变慢时可关。 |
| `puzzleOcrPriority` | OCR 优先级 | `subtitle`；有效 `subtitle`、`clue` | 两路 OCR 共用一个锁：`subtitle` 时线索扫描遇到字幕 pass 会跳过；`clue` 时线索扫描持锁，字幕让位一轮并记日志。剧情字幕优先用 subtitle，墙上密码优先才选 clue。 |
| `puzzleEvidenceKeep` | 证据环容量（schema 高级/隐藏键） | `500`；运行时 `50–5000` | 内存中保留带 `ev_…` ID 的证据环；大值便于复盘但占内存。普通使用 500。 |
| `puzzleSolverPort` | Z3 求解器端口（schema 高级/隐藏键） | `8767`；运行时 `1024–65535` | `game_puzzle.solve` 的可选 sidecar 端口；不使用 Z3 时无需启动。 |

### 7.2 提示、通知与写入配额

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `puzzleMaxChars` | 回复字数上限 | `120`；运行时 `40–300` | 恐怖解谜聊天回复硬上限；桌宠解谜气泡另受 32 字硬上限。120 足够说明一条关系/方法。 |
| `puzzleNoticeGapSec` | 新线索提醒间隔（秒） | `120`；运行时 `0–3600`，`0` 每条线索都可提醒 | 新线索/谜题可见通知的独立最小间隔；紧张时若 `puzzleTensionQuiet=true` 再翻倍。建议 120，避免线索刷屏。 |
| `puzzleHintDefault` | 默认提示等级 | `2`；运行时 `0–5`：L0 无提示、L1 指对象、L2 关联两条线索、L3 方法、L4 掩码部分答案、L5 完整答案 | 新谜题起始等级；Host 的 `puzzle-scope` 会把默认值限制在 L0–L2，L3–L5 必须由玩家最近 2 分钟内的真实消息授权。普通建议 L2。 |
| `puzzleWritesPer10Min` | 解谜独立写入上限（schema 高级/隐藏键） | `12`；运行时 `1–60` | 限制模型调用 `game_clues`/`game_puzzle` 的写入；屏幕自动观察到的线索不消耗此预算。模型循环写入时降低到 6–12。 |
| `puzzleTotalWritesPer10Min` | 解谜写入总上限（条/10 分钟） | `20`；运行时 `1–200` | 与独立写入上限叠加的硬上限；交替调用 clue/puzzle 也不能超过它。通常保持 20。 |
| `puzzlePromptBudget` | 提示词附录上限（字） | `300`；运行时 `0–800`，`0` 不追加 | `[谜题]` 附录追加到陪看唤醒提示词末尾；基础 watch contract 永远不裁剪。线索多时可 300–500，token 紧张可 150。 |
| `puzzleShareQuota` | 两路共用配额 | `true`；布尔值 | 开启时，陪看唤醒与解谜通知共享 `notifyMinGapMs` 和画面通知计数；文本通知仍保留自己的文本条数，但也会让位共享间隔。想让线索独立发声可关闭。 |
| `puzzleWakePolicy` | 陪看唤醒 | `coexist`；有效 `coexist`、`quiet`、`passive` | `coexist` 陪看照常；`quiet` 只放行 cut/partial 等真实换镜并将间隔翻倍，文本唤醒分数线再加 15；`passive` 完全压住 watch wake，只有玩家提问回答。 |
| `puzzleBanterPolicy` | 吐槽 | `defer`；有效 `keep`、`defer`、`off` | `keep` 不让位；`defer` 在谜题变化或玩家刚提问的 90 秒窗口内让位；`off` 完全静默吐槽。解谜陪看推荐 defer。 |
| `puzzleSpoilerGuard` | 剧透过滤 | `true`；布尔值 | 答案保险箱有明文后，对 text-wake、线索通知、聊天/桌宠出口做 leak 检查；检测到答案会拦截或替换桌宠气泡。建议保持开启。 |
| `puzzleSpoilerLog` | 剧透拦截日志 | `true`；布尔值 | 记录被拦剧透与提示推进；不改变过滤结果。复盘需知道何时被拦截时保持开启。 |

### 7.3 惊吓与紧张

| 准确键 | 中文 UI 名 | 真实默认值 / 有效取值 | 用途与可操作建议 |
|---|---|---|---|
| `puzzleScareMuteSec` | 惊吓静音（秒） | `6`；运行时 `0–60`，`0` 关闭 | **确认惊吓**后静默普通 wake/banter/桌宠；视觉闪白本身只是 candidate，未被 gate 确认不会静音。建议 6–10。 |
| `puzzleScareReaction` | 惊吓反应 | `false`；布尔值 | 确认惊吓后可安排一句短怕怕句和 `（吓）` 动作；仍须桌宠后端非 off、玩家未刚提问、未被 spoiler/scare gate 拦。想要安静恐怖体验保持关闭。 |
| `puzzleTensionQuiet` | 紧张时降频 | `true`；布尔值 | 音频/情绪估计紧张度达到约 0.7 时，将线索通知间隔翻倍，并与 quiet policy 一起扩大唤醒间隔；不删除证据。 |
| `audioChannels` 的游戏通道 | 游戏音频 → 我确认此设备只接收目标游戏的声音 | `confirmed: false` | 音频惊吓证据必须来自已确认的隔离游戏通道，并通过惊吓 gate 的同刻画面等检查；桌面与玩家音频不能确认剧情惊吓。 |

### 7.4 叠加层门与优先级

| 优先层 | 实际规则 |
|---|---|
| 玩家请求 | 玩家消息优先于一切自动通知；提升提示等级必须引用最近 2 分钟内 Host 观察到的真实玩家消息 ID，模型不能凭空授权。切换房间/段落/谜题或授权过期会回到默认等级。 |
| 线索/谜题通知 | 同一 250 ms 批次按 `player > puzzle > wake > banter` 只发一个；其余项写 `puzzle-suppress`。新线索仍受 `puzzleNoticeGapSec`、惊吓静音、菜单/制作名单场景门约束。 |
| 陪看唤醒 | `puzzleWakePolicy` 只在 overlay 层抑制 watch action，并记录原因，不重写 watch 分支；`coexist` 保持原陪看，`quiet` 只放行 cut/partial 并加分/加间隔，`passive` 全部压住。 |
| 吐槽 | `puzzleBanterPolicy=defer` 在谜题事件或玩家提问后 90 秒让位；`off` 永远不吐槽；`keep` 忽略谜题事件。独立 `banterMode=off` 仍优先关闭吐槽。 |
| OCR 锁 | `puzzleOcrPriority=subtitle` 保字幕，线索扫描跳过本轮；`clue` 允许线索持锁，字幕让位一轮。线索扫描不会抢占正在运行的字幕 pass。 |
| 配额 | `puzzleShareQuota=true` 时解谜通知更新共享 `notifyAt/notifyCount`；关闭只让解谜通知受自己的 `puzzleNoticeGapSec`，但 `puzzleWakePolicy`/惊吓/场景门仍在。写入同时受 `puzzleWritesPer10Min` 与 `puzzleTotalWritesPer10Min` 两道上限。 |
| 剧透 | `puzzleSpoilerGuard` 在答案保险箱非空后覆盖 text-wake、puzzle notice、聊天/桌宠出口；关闭只跳过 leak 过滤，不会让提示等级自动升高。 |

### 7.5 诊断动作与实现核对

- 配置页“检查当前环境”是只读一次性诊断：看盯屏采样、最新帧、OCR 文字、音频采集和 ASR 句子；不会替用户打开盯屏。状态实现见 [`client.js`](../client/client.js#L3269-L3273) 和 `game_watch` 输出见 [`index.js`](../index.js#L9140-L9204)。
- “实际发送的提示词”来自 Host 的 `POST /dsh-game-companion/wake-prompt`，页面不会自行复制内置 prompt；见 [`client.js`](../client/client.js#L2395-L2415) 与 [`index.js`](../index.js#L11426-L11465)。
- 独立桌宠“刷新状态/测试气泡”只在用户点击时经 Host 代理执行，不依赖盯屏；见 [`client.js`](../client/client.js#L707-L812) 与 [`index.js`](../index.js#L11763-L11841)。
- 恐怖解谜静态扫描共享字幕 OCR 锁；`puzzleScanSec=0` 关闭扫描，实际定时器还会把正数周期抬到至少 5 秒；见 [`scan.js`](../lib/scan.js#L15-L28) 和 [`index.js`](../index.js#L7764-L7831)。
- 叠加策略与优先级的纯函数合同在 [`overlay.js`](../lib/overlay.js#L18-L36)、[`overlay.js`](../lib/overlay.js#L118-L200)；提示授权/两分钟玩家请求门在 [`puzzle-scope.js`](../lib/puzzle-scope.js#L16-L27)、[`puzzle-scope.js`](../lib/puzzle-scope.js#L85-L137)。

### 7.6 关键配置差异记录

1. `puzzleScanSec` 的 Host schema、运行时和 `cordis.patch.yml` 默认是 **30 秒**；配置页旧 profile 补值代码曾写 **20**，因此手册以实际 Host 生效值 30 为准。
2. `petMaxChars` 的 Host schema/运行时有效范围是 **16–28，默认 28**；bundle 示例 `cordis.patch.yml` 第 96 行写过 120，但运行时 `numberOption(..., 16, 28, 28)` 会夹回 28；恐怖解谜桌宠另有 32 字硬上限。
3. `visionVlmPort` 的 schema 默认历史值为 **8768**，运行时明确把 8768 兼容归一到 Ollama 默认 **11434**；配置页草稿初始化和 bundle 示例使用 11434，实际连接建议直接写 11434。
4. `wakePromptPreset` schema 默认是空字符串（兼容旧配置），运行时空值解析为 `buddy`；`useCustomWakePrompt` 只是旧版兼容键，新配置应写 preset。

### 7.7 来源索引（相对 `docs/`）

- [`client/client.js`](../client/client.js#L439-L458)：配置页分组、字段门控；[`client/client.js`](../client/client.js#L2226-L2477)：提醒/唤醒；[`client/client.js`](../client/client.js#L3020-L3266)：桌宠/吐槽；[`client/client.js`](../client/client.js#L1950-L2152)：恐怖解谜。
- [`index.js`](../index.js#L249-L540)：Host Config schema 默认值；[`index.js`](../index.js#L810-L950)：Host schema 的有效值/描述；[`index.js`](../index.js#L3455-L3511)：运行时读取与夹值；[`index.js`](../index.js#L6087-L6111)：提示词与提醒频率。
- [`index.js`](../index.js#L5163-L5299)：吐槽触发与投递；[`index.js`](../index.js#L6229-L6361)：文本唤醒门；[`index.js`](../index.js#L6601-L6736)：画面唤醒门；[`index.js`](../index.js#L2235-L2368)：惊吓确认与反应。
- [`cordis.patch.yml`](../cordis.patch.yml#L76-L122) 与 [`cordis.patch.yml`](../cordis.patch.yml#L162-L200)：profile 示例值（只作差异参考，schema/运行时优先）。
- [`lib/text-wake.js`](../lib/text-wake.js#L29-L38)、[`lib/text-wake.js`](../lib/text-wake.js#L115-L170)：文本唤醒默认值与评分过滤；[`lib/banter-trigger.js`](../lib/banter-trigger.js#L90-L123)、[`lib/banter-trigger.js`](../lib/banter-trigger.js#L254-L301)：吐槽显著性/自适应节奏；[`lib/wake-prompts.js`](../lib/wake-prompts.js#L34-L68)：内置提示词解析。
- [`lib/pet-backend.js`](../lib/pet-backend.js#L283-L323)、[`lib/pet-backend.js`](../lib/pet-backend.js#L326-L635)：桌宠后端协议；[`lib/pet-contract.js`](../lib/pet-contract.js#L27-L38)、[`lib/pet-contract.js`](../lib/pet-contract.js#L350-L398)：桌宠硬上限/拆条。
- [`lib/overlay.js`](../lib/overlay.js#L18-L36)、[`lib/overlay.js`](../lib/overlay.js#L118-L200)、[`lib/overlay.js`](../lib/overlay.js#L247-L272)：解谜叠加优先级、门和 OCR 锁；[`lib/scare-gate.js`](../lib/scare-gate.js#L11-L24)、[`lib/scare-gate.js`](../lib/scare-gate.js#L84-L147)：确认惊吓所需证据；[`lib/puzzle-scope.js`](../lib/puzzle-scope.js#L16-L27)：提示授权规则。

## 8. 采集、转写与记忆的源码入口

- 配置页分组、控件和保存逻辑见 [页面分组](../client/client.js#L420)、[保存](../client/client.js#L1636)、[截取与字幕控件](../client/client.js#L1686)、[声音控件](../client/client.js#L2480)和[高级项校验](../client/client.js#L3545)。
- 捕获目标、裁剪和场景坐标见 [目标选择](../index.js#L1268)、[裁剪解析](../lib/capture-rect.js#L33)、[区域 OCR](../index.js#L7678)和[场景解析](../lib/scene-parse.js#L212)。
- 音频转写见 [Host ASR 配置](../index.js#L7174)、[多通道启动](../index.js#L7484)、[HTTP 请求](../audio/asr.py#L218)和[音频通道说明](AUDIO-CHANNELS.md)。
- 语义去重与召回见 [Host 实现](../index.js#L3262)、[召回选择器](../lib/semantic.js#L499)和[语义侧车说明](../embed/README.md)。