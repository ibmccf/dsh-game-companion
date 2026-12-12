# 肥鱼实况 / Fat Fish Live

让 AI 坐在你旁边一起看游戏：它看画面、听语音、记剧情，然后像搭子一样说一句话。

给你的游戏窗口（或整个桌面）装一双**只读**的眼睛和耳朵——不控制键鼠、不注入游戏进程。
采集、识别、记忆全部在本机完成，只有进入唤醒的那点材料会随对话发给模型（详见[数据去哪了](#二数据去哪了只在本机还是会上传)）。

- **你盯着屏幕玩，它盯着画面里在变的部分**：变化、屏幕上的字、配音里的台词。
- **值得说才开口**：提示词自己控制长度，硬上限默认 120 字；没内容就回「无」，不刷屏。
- **有记忆**：谁是谁、发生过什么、还有什么没解开，每段剧情都记得住。
- **能复盘**：一句命令把一局陪看导出成可回看的 HTML 时间线 + 采样帧 + 语音转写。

> 目前仅支持 **Windows**。导航：[详细说明](docs/DETAIL.md) · [安装 OCR/ASR 侧车](docs/INSTALL.md) · [音频通道](docs/AUDIO-CHANNELS.md) · [影子支路（实验）](docs/SHADOW-BRANCHES.zh-CN.md)

---

## 一、玩家怎么用

1. 装好插件（见下文「安装」），侧栏出现 **盯屏** 开关。
2. 打开要看的游戏/视频窗口，打开 **盯屏**。
3. 玩你的。场景一变，它就收到一条唤醒；值得说的会通过桌面宠物说一句，不值得说的就安静。
4. 想让它细看时，直接问「你看到了什么」——它会现场截一张图。

**盯屏是唯一入口，而且只属于你**：插件加载时不会自动采集，任何工具都**不能**替你打开它。
开关关闭时，不截图、不录音、不转写、不唤醒，后台不留进程。

**窗口锁定**：选中游戏或播放器窗口后就锁住它（先按进程/标题找到，之后只认窗口句柄）。切到别的窗口、桌宠或聊天窗口盖住画面、视频标题变化，都不会让它停下或暂停——它始终抓这个窗口客户区的屏幕像素，覆盖物也会一起进画面。只有窗口关闭、被替换或整块移出所有显示器时，这一帧才算采集失败，下一拍自动重试。显式全屏仍可用，但不会自动把记忆归到某个窗口；要写入记忆请手填空间。窗口模式另有一个并列的取帧后端 `windowCaptureBackend: wgc`（界面上的「指定窗口（WGC）」）：按窗口句柄走 Windows Graphics Capture，被其他窗口盖住也能取到画面。它由 `powershell.exe` 宿主运行 `lib/wgc-capture.ps1` 并加载投影 DLL 实现（DLL 会先复制到 `%LOCALAPPDATA%\dsh-game-companion\wgc\` 再加载，绕开工作区程序集加载限制）；宿主脚本或 DLL 缺失时配置页第三项保持禁用并显示原因。

**无对白玩法（试验）**：用 `watch`、窗口采集、RapidOCR 环境和主动唤醒，选「按玩法事实」，填写客户区内的 `hudRect=x,y,w,h`。它只接受不同样本中重复确认的波次、目标完成、结算，不会从静音推断卡关，也不报短倒计时。先开 `banterShadow`，看决策日志的 `fact-candidate` 和 `banter-shadow`，确认识别正确后再关闭影子模式。事实模式替代普通画面唤醒，切回「按台词」或「关闭」即可恢复原来的画面提醒。选择窗口不会自动隔离声音；只有在「声音与转写」里明确选择并确认游戏音源，实际采集到的游戏音频才可作为剧情素材。可跟随盯屏窗口，也可选专用录音设备。

---

## 二、数据去哪了（只在本机，还是会上传？）

**一句话**：插件没有自己的服务器，也不做统计上报。数据可能经 DSH 会话、你明确选用的远端识别服务或桌宠后端离开本机；远端 ASR 还需要对每个音频通道单独授权。

### 1. 本机落盘

| 内容 | 默认位置 | 生命周期 |
|---|---|---|
| 采样帧、拼图、解谜线索巡检帧、OCR 临时帧（PNG） | `%TEMP%\dsh-game-companion\frames` | 按 `keepFrames` 滚动删除（默认 60 张）；也可选 `retentionPreset` 的 15 / 30 / 60 分钟档位，按采样节奏换算成帧数 |
| 决策 / 语音 / 证据日志（JSONL） | `<插件目录>\logs\{decisions,speech,evidence}-YYYY-MM-DD.jsonl` | 按天开新文件，插件不自动删除（`evidence` 只在解谜模式写） |
| 剧情记忆、谜题状态 | `<插件目录>\memory\<空间>\` | 一直保留；单类条目有上限，旧的滚动淘汰 |
| 复盘包 | `tools/debrief.mjs --out` 的输出目录；`game_debrief` 不填 `out` 时默认 `<工作区>\复盘与计划\review-<起>-<止>` | 一直保留 |

- 设了 `outDir` 就以它为根：帧直接写 `<outDir>\`，日志写 `<outDir>\logs\`，记忆写 `<outDir>\<空间>\`。
- 帧不是录像，只存「画面真的变了」的 PNG；被线索/取证引用的证据帧会钉住、不参与滚动淘汰（上限 200 张）；OCR 临时帧在缓冲里只留几批、用完即淘汰、关盯屏时整批清掉；拼图 PNG 与采样帧一样按 `keepFrames` 老化。
- 剧情记忆一个游戏/视频一个空间；解谜状态在其下的 `puzzle\<游戏ID>\<周目>\`：`clues.json`、`puzzles.json`、`rooms.json`、`items.json`、`answer-vault.json`（内容分类另存 `content-types.json`）。保险箱落盘只有 sha256、掩码和揭示记录，没有明文答案。
- 音频不落盘：游戏音频只在内存里切片、转写（`audio/asr.py` 用内存 WAV），插件不保存音频文件。桌宠如果用云语音，合成缓存属于桌宠自己的数据，见下面「会离开本机的三条路径」第 3 条。

### 2. 只在盯屏打开时采集

- 关掉侧栏 **盯屏** 就真的停了：采样、音频、转写进程一起收掉，不截图、不录音、不转写、不唤醒。
- 插件不控制键鼠、不注入游戏进程；只读屏幕像素和已配置的音频输入。未配置的新安装不采集音频，麦克风需显式启用。
- 一次只盯一个目标：整块桌面（`captureMode=screen`，默认）或一个锁定句柄的窗口（`window`；`windowCaptureBackend=wgc` 时被其他窗口盖住也能取到画面）。

### 3. 会离开本机的三条路径

1. **唤醒与对话材料随 DSH 会话发给模型服务**：附图帧、屏幕上的字、语音转写、记忆摘要，以及你在聊天里说的话。`game_look` 返回的 PNG 只是一条本机路径，模型调用 `read_image` 之后，图片才进入对话。
2. **远端识别（可选）**：`deepseek-asr` 将获准通道的短语音片段送到 DeepSeek 官方 API；`qwen-cloud` 送到千问AI平台（platform.qianwenai.com）的 Qwen-ASR（热词作为即时热词随请求发送；API Key 保存在 DSH 凭据库的 `DASHSCOPE_API_KEY`，设置页只显示来源、不回显值，留空则读环境变量/`.env` 兜底）；`http-api` 送到你配置的 OpenAI 兼容端点（本机 HTTP 地址也需要授权）。每路默认不允许发送，须在「声音与转写」单独勾选；撤回并保存后不再提交该路的新片段。`faster-whisper`、`qwen3-asr`、`dsh-speech` 都在本机转写。另有独立的 `deepseek-flash` 字幕识别选项，默认只发送字幕裁图，不受音频权限控制；若在「读取范围 → 游戏画面全域」显式勾选「允许整帧上云」，则会把捕获裁剪后的整帧游戏画面发给同一个官方视觉接口（按图片 token 计费，有每 10 分钟配额，全屏/浏览器来源没有裁剪时不上传）。
3. **桌宠后端**：默认 `petBackend=off`；独立桌宠默认走 `127.0.0.1:17890`，它的云语音（`cloudMode=azure` / `qwen` / `http`，默认 `stub` 不联网）只把气泡文字交给 TTS，不发画面与语音，合成结果缓存在桌宠自己的 `tts-cache`；如果你把 `petBackend=webhook` 或 `dsh-pet` 的 `petEndpoint` 填成远程地址，气泡文字也会 POST 过去（只发文字和本机帧 URL，不发画面本身）；`petBackend=fish-withu` 完全不联网——气泡在同一个 Host 进程里直接交给 `dsh-fish-withu`，只有它自己的 TTS 设置可能出网。

这些路径取决于正在使用的 DSH 会话、你选用的识别引擎及桌宠配置；没有独立的插件遥测上传。

### 4. 本地跑的组件

- OCR：RapidOCR 侧车（`127.0.0.1:8765`）或 Windows 自带 OCR；字幕只读对话带，解谜线索巡检默认读整帧（`puzzleClueRegion` 可改成对话带或指定矩形）。「读取范围」（`ocrFrameMode`）可把文字读取改成整块游戏画面，或只读变化的小块并定期整帧补扫（变化区域用本地 RapidOCR；整块画面可用本地 RapidOCR、本地小米 OCR，或在显式同意后走 DeepSeek 云端，详见配置文档）。
- ASR：本地 `faster-whisper`、本地 Qwen3-ASR-0.6B 或 DSH 内置 SenseVoice；云端另有 `deepseek-asr` 与 `qwen-cloud`（千问云，逐通道授权、热词作为即时热词发送）。切句、情绪、声音事件用本地 sherpa-onnx 模型。
- 小 VLM（`visionVlm`，默认关）：只连本机 Ollama `127.0.0.1:11434`，拒绝 `*-cloud` 之类的远程模型。
- 语义记忆（实验，默认关，`127.0.0.1:8769`）和可选的 Z3 求解器侧车（`127.0.0.1:8767`）也只走本机回环。
- 所有侧车只监听 `127.0.0.1`，不对局域网开放。

### 5. 不做这些

- 无遥测 / 统计上报、无自动更新、无云同步。
- 不捆绑采集驱动与 TTS 引擎：捕获用系统自带的 GDI / Windows Graphics Capture，朗读用桌宠自己的 TTS。
- 不录制视频，只存变化帧 PNG。

### 6. 想删干净

1. 关掉 **盯屏**（采集、音频、转写进程一起停）。
2. 删 `%TEMP%\dsh-game-companion*`：采样帧、拼图、OCR 临时帧，以及异常退出时可能残留的命令临时文件。
3. 删 `<插件目录>\logs\*.jsonl`（这些日志不会自动清理）。
4. 删 `<插件目录>\memory\<空间>`（剧情记忆与谜题状态）。
5. 删复盘输出目录（`game_debrief` 不填 `out` 时默认写到 `<工作区>\复盘与计划\review-<起>-<止>`）。
6. 插件目录因安装方式不同，用配置页的 **打开记忆库** / **打开当前空间** 按钮定位；设过 `outDir` 的话直接看 `outDir`。用过 WGC 取帧的，`%LOCALAPPDATA%\dsh-game-companion\wgc\` 里还有一份 DLL 副本（删掉下次会自动复制）；独立桌宠的数据与 `tts-cache` 在它自己的目录（默认 `%LOCALAPPDATA%\dsh-standalone-pet\`）。

本节与代码同步：保留档位与滚动删除见 [lib/retention.js](lib/retention.js)，帧目录与清理见 [lib/capture.js](lib/capture.js)。

---

## 三、十二个工具

| 工具 | 做什么 |
|---|---|
| `game_look` | 立刻截一张当前画面，返回 PNG 路径让模型 `read_image`；`frames:2–9` 拿最近几帧拼图（每格带编号+时刻+相对第一格的秒数 `+Xs`，清单头给出整段跨度，并列出 `cell` 清单），`cell:"03"` 把那一格按台词区放大重发，`hd` 保留高分辨率 |
| `game_watch` | 看采样器状态：目标窗口、多久没动、最新帧、排队唤醒、画面裁剪是否失效（缩放过会说明） |
| `game_events` | 读时间线：画面变化（带换镜/局部/字幕/白闪分类）、屏幕文字、语音、响声，解谜模式下还有线索，全部带时间戳；支持 `lastSec` 和 `sinceId`；`outline:true` 给 0 图片 token 的分段文本地图 |
| `game_evidence` | 解谜模式取证：线索/字幕观测的 `evId`、时刻、帧路径、区域、OCR 分数；`get` 后可 `read_image` 复核 |
| `game_clues` | 线索表：数字/日期/符号/颜色/方向/文字规则；观察必须带 `evId`，没证据只能记成假设（不进摘要） |
| `game_puzzle` | 谜题表：`define` 建谜题、`read/list` 查看、`solve` 跑确定性求解器（只回状态，答案进保险箱）、`verify` 校验玩家试的答案、`advance_hint` 按玩家原话升提示等级；提示等级不能由模型自己升 |
| `game_world` | 房间图与道具：`add_room`/`link_rooms` 维护拓扑、`here` 按台词里的房间名推断当前房间、`acquire`/`use` 记道具 |
| `game_classify` | 内容分类：主线 / 附加内容 / 特典菜单 / 彩蛋 / 制作名单 / 调试残留；改判必须写理由，插件记 `history` |
| `game_memory` | 读/写剧情记忆：人物、事件、伏笔、前情摘要 |
| `game_audio` | 音频通道状态：响度、低频占比、节奏、沉默——只看气氛，不做识别；装了声音模型时还会报「响声」（敲门/脚步/警报） |
| `game_speech` | 语音转写通道：开关、最近转写、每句延迟；还报告静音判定引擎（Silero/能量）、情绪打标是否就绪、丢掉了多少条编造转写 |
| `game_config` | 读/改插件配置（含 `gameMode` 陪看/恐怖解谜切换），效果等同配置页保存，但不依赖配置页是否可用 |

除了 `game_watch` / `game_events` / `game_memory` 这几个只读或状态类工具，其余采集类工具在盯屏关闭时一律拒绝执行。

---

## 四、实现思路

整条链路是「**采集 → 理解 → 判断值不值得说 → 说一句**」。每一段都为下一段省事：

```
┌──────────────────────── DSH 插件（Node，index.js） ──────────────────────┐
│  采样调度 · 变化检测 · OCR 编排 · 事件队列 · 唤醒器 · 记忆 · 宠物广播    │
│  七个工具 · 侧栏开关 · 配置页（client/client.js）                         │
└──────┬──────────────────────┬───────────────────────┬─────────────────────┘
       │ JSON 命令文件         │ HTTP 127.0.0.1:8765    │ HTTP 127.0.0.1:8766
┌──────▼───────────────┐ ┌────▼──────────────────┐ ┌──▼──────────────────────┐
│ 捕获 agent            │ │ OCR sidecar           │ │ 音频/ASR sidecar         │
│ 常驻 PowerShell + GDI │ │ RapidOCR（可选）       │ │ WASAPI 环路 + faster-whisper│
└──────────────────────┘ └───────────────────────┘ └─────────────────────────┘
```

### 1. 截图：常驻 agent，而不是每帧起一个进程

每帧启动一次 `powershell.exe` 要 0.6–1.5 秒，采不到 8fps。所以插件起一个**常驻 PowerShell 进程**
（`lib/capture-agent.ps1`），内部用 `Add-Type` 编译一段 C#，直接走 **GDI BitBlt** 抓屏：

- Node 侧把命令写成一行 JSON 到临时文件，agent 读取后删除并回一行 JSON —— 不走 stdin/pipe，
  因为受限宿主可能禁止管道，而文件方式在不同权限下都稳定。
- 进程启动时声明 **per-monitor DPI 感知**，之后所有坐标都是物理像素，150% 缩放下不会只抓到左上角。
- 抓到的画面留在内存 DC 里，变化检测和存 PNG 都直接用它，不用重复抓屏。

`autoCrop` 会检测上下是否真有**厚黑边**（letterbox）再裁；只有单侧黑条时不裁——深色游戏场景
（比如有纯黑墙面）不能被误当成黑边。

### 2. 变化检测：只在画面真的动了才存图

- 把画面缩成 **64×36** 的颜色网格，逐格和上一帧比较；超过 `changeThreshold`（默认 3%）才算「变了」。
- 变了才存 PNG，并且两次存帧至少间隔 `minGapMs`（默认 3 秒），避免动画把磁盘塞满。
- 帧按数量上限滚动保留（`keepFrames`，默认 60，可调 200），拼图和时间线都从这里取。

**只抓一个窗口，而且锁住它**：窗口按标题正则和/或进程名匹配，第一次匹配成功后记住窗口句柄
（`lockWindow`），只在句柄失效时才重新匹配——否则 `msedge` 这类多窗口进程会在浏览器和 DSH 自己之间来回跳。
标题里带 `deepseek`、或以 `dsh-pet` 开头的窗口永远不作为采集目标。

### 3. 文字（OCR）：只读对话框，读三帧做一次

- 整屏 OCR 会把标题栏、按钮、侧边栏、播放器控件一起读进来（第一版就吃过「字草 / 字莫 / 倍速字幕1」
  混进字幕的亏）。所以只把**对话带**送给 OCR：默认取捕获高度的 **55%–90%**，可用 `ocrBandTop/Bottom`
  调（浏览器里常把下界收到 0.86 挤掉播放器控件条），或用 `ocrBandRect` 直接给像素矩形。
- 引擎二选一：`rapidocr`（本地 Python 侧车，效果更好，需要安装）或 `windows`（系统自带 OCR，零安装）。
- 按变化存下对话带，把最近 3 秒内最多 **3 张竖拼**成一张送 `/ocr-batch`，一次调用读三个时刻；
  失败自动回退单张。
- **行级去重**：与历史行做 bigram 相似度 ≥0.82 就归并（治 OCR 错字变体）；同一句 4 秒内不重复；
  同一行反复出现且几乎没有汉字 → 判定为水印/控件并静音；纯格式噪音（时间码、1080P、URL、纯数字）
  和 DSH 自己的界面文字直接丢弃。

### 4. 语音：环路采集 + 静音切句 + 热词 + 字幕融合

视觉小说的大量信息在配音里，而画面上可能只有一个对话框甚至没有字，所以语音是独立一路：

- 在 **声音与转写 → 音频通道** 分开配置游戏、桌面与玩家。游戏可选「跟随盯屏窗口」或专用录音设备，须启用并确认；实际采集后才可作为剧情素材。窗口音源需要窗口采集模式、经 Host 验证的真实目标和本地 Windows 音频助手，只隔离进程树，不保证单浏览器标签页隔离。桌面用 WASAPI 回环或指定输出做诊断，玩家麦克风默认关闭；游戏音源不可用时不会回退到桌面混音。详见[音频通道、迁移及授权说明](<docs/AUDIO-CHANNELS.md>)。
- ASR 侧车按**静音**把音频切成一句一句，再交给 `asrEngine` 选中的引擎，模型在第一次请求时加载，不阻塞采样。转写默认关闭，可选：
  - `faster-whisper`（本地）：本地 large-v3-turbo，支持热词与置信度；**前提**是插件自带的 `asr/venv` 与权重，选 GPU 时还要 NVIDIA 驱动 + cuDNN/cuBLAS。
  - `qwen3-asr`：本地 Qwen3-ASR-0.6B，默认 CPU，可用 CUDA，支持语种自动识别和热词提示，不提供置信度；需要[独立 Python 环境与模型权重](docs/INSTALL.md#可选本地-qwen3-asr-06b)。
  - `http-api`：OpenAI 兼容的 `/v1/audio/transcriptions` 服务；密钥只放环境变量，语音片段发送须逐路授权。
  - `deepseek-asr`：DeepSeek 官方语音转写，复用 DSH 模型设置中的 API Key，按上传音频时长计费；须逐路授权。
  - `dsh-speech`：直接用依赖内置的 **DSH 官方 SenseVoice**（需要启用官方「语音输入」bundle，并让它下载约 239 MB 模型）。**前提为零 Python、零 GPU**；纯 CPU、速度稳定，但**不做翻译**（日语台词把 `asrLanguage` 填 `ja`，拿不准填 `auto`）、没有人名热词、没有置信度，并且与 DSH 语音输入共用同一个串行 worker，同时使用会排队。
  换引擎后要重新开关一次「盯屏」才生效；选错档位的原因（缺 venv / 缺服务 / 缺 bundle）会直接显示在环境自检里。
- **热词**：`asrHotwords` 可提供人名、公司名与术语；在 Qwen 中作为转写上下文，不是强制词表
  （「松崎」被听成「宋奇/宋起/冲击」就是没有热词的典型事故）。开启 `asrHotwordsByVideo` 后，热词按当前视频/游戏空间保存。
- **低置信度转写**（仅 `faster-whisper`/`http-api`）：低于 `asrMinConfidence`（默认 0.55）的句子会标记为「低置信度」，只作为上下文，不进入事实、线索或自动人物记忆。
- **字幕融合**：同一时间窗里 OCR 字幕和 ASR 转写描述的是同一句时，采用 OCR 的精确文字（OCR 读的是
  画面上的字，名字不会错），ASR 原文留作对照；对不上就各留各的。
- 每条转写除了进事件队列，还会落盘到 `logs/speech-YYYY-MM-DD.jsonl`，方便离线复盘和标注。

### 5. 唤醒：把「变化 + 文字 + 语音 + 记忆」压成一条短指令

采样器发现场景变化后，组装一条消息发给模型，结构固定：

```
[记忆]                       ← 前情摘要（谁是谁、发生过什么、还有什么没解开）
[肥鱼实况] 画面变化 8.0%；语音 4 句；屏幕文字：…；音频：人声/语音。
最近语音：[02:32:31]是唐小姐吗 / [02:32:34]之前一直是邮件联络。
唤醒提示词：搭子 / 解说员 / 自定义（内置项只读预览）＋ 正反示例
（值得说就以 🐟 开头；没什么值得说的就只回「无」）
```

关键设计：

- **语音进提示词**：只给 OCR 的话，模型会对着没读出字的台词回「无」。默认带最近 **15 秒 / 4 句**。
- **提示词三选一**：`搭子`偏真实反应和陪玩，`解说员`会补充机制、设定和剧情细节，`自定义`使用自己的指令；
  内置提示词在配置页可查看但不能修改，变化摘要、记忆和解谜附录仍自动附加。旧配置的 `useCustomWakePrompt` 仍兼容。
- **一句话契约**：内置提示词自己控制长度（搭子通常 15–60 字，反转/惊吓最多 80；解说员通常 30–90 字，复杂机制最多 120），
  另给正反 few-shot 锚定语气；不再一刀切禁止角色指代。
- **🐟 门控**：只有以 `🐟` 开头的回复才会进桌宠气泡，避免「无」和闲聊刷屏；`wakeMaxChars` 默认 120，只作最后硬裁。
- **防自嗨**：唤醒前先检查模型上一轮有没有真的看过（工具调用或附图唤醒）；连续几次不看图就只发
  「先看图」的提醒，不喂数据——否则等于让模型凭空写观后感。
- **不排队**：发之前读目标会话的收件队列，已有本插件的提醒就替换成最新一条；队列太忙就跳过。
- **自听回声过滤**：桌宠气泡本身也在画面里，还会开口念台词，于是模型刚说的话会经 OCR/ASR
  回来。文本层用 `lib/echo.js` 判重：先看去标点后的包含关系，再做长度、覆盖率和编辑距离的
  三重比对——只做包含时，ASR 的同音字（交→教、接→揭）会让它漏掉 2/3 的回声。
  画面层可用 `captureRect` 把帧裁到视频区，或 `maskWindows` 把覆盖窗涂黑（后者默认关，见「已知限制」）。
- **小 VLM 描述（可选）**：画面变了但 OCR 读不到字时，可以让本机 Ollama 补一句画面描述，
  以 `[画面] …` 的形式拼在唤醒提示词里（`visionVlm`，默认关）。只走本机
  `127.0.0.1:11434`，拒绝 `*-cloud` 之类的远程模型；带 2.5 秒宽限，模型慢时唤醒照常发出，
  描述留给下一次唤醒（缓存 30 秒、按帧失效）。开盯屏时会先预热模型，因为冷加载约一分钟、
  热推理约 0.3–0.5 秒。推荐 `qwen3-vl:2b-instruct`（准确，约 1.8 GB 显存）；
  `qwen3.5:0.8b` 更省，但容易把几何图形说成「日本国旗」这类错误结论。

### 6. 记忆：三类记录 + 一段前情

- 一个游戏一个空间（`memory/<space>/`），四份文件：
  - `characters.json`：人物（名字、身份、别名——ASR 常把名字听错，别名就是给合并用的）
  - `events.json`：发生过什么（一行一条）
  - `threads.json`：还没解开的伏笔
  - `summary.json`：一段前情摘要；写了摘要后，旧的逐条事件就不再挤进摘要区
- 每次唤醒前把摘要拼在消息最前面，所以模型不需要从零认人。
- **视频标题分区**（默认关）：`memoryByVideoTitle` 开启后，仅在指定窗口采集时用真实窗口标题作为记忆空间；
  浏览器切换到另一个视频、标题变化时会自动切换记忆。手填 `memorySpace` 优先，游戏标题频繁变化时不建议开。
- **记忆库**：`game_memory action=spaces` 列出所有空间；配置页可打开当前空间或记忆库根目录。
- **关键反转**：死亡、身份、规则、地点关系等关键事实会优先留在摘要里，不被后来的日常事件挤掉。
- 写入有额度（`memoryWritesPer10Min`，默认 3 条/10 分钟；更新已有条目不受限），防止一场戏写满。
- **专有名词候选**：插件把 OCR 与 ASR 里**反复出现、两侧搭配自由**的短词挑出来（`lib/proper-noun.js`），
  同一个词首次攒够证据时在唤醒里提一次名字，模型用 `game_memory action=candidates` 看原句的上下文，
  自己判断是人名、地名还是普通词，再决定要不要记。**插件不做语义判断，也不认任何一种说话人标记**：
  `〈名字〉`、`【名字】`、独立名字框都能被统计到，但没有任何一种被写死成规则。
- **人物自动建档**（默认关）：启用后只认 `asrHotwords` 里声明的名字，出现两次才记一条人物档。
  一般不需要开——用上面的候选 + 模型判断更准。

### 7. 宠物：把回复变成一句气泡

- 只有带 `🐟` 的回复会送到 `dsh-pet` 桌面宠物、独立桌宠（`standalone-pet`）、鱼你一起（`dsh-fish-withu`）或自建 webhook 后端，默认还会用宠物自己的 TTS 念出来。
- **气泡排队**：上一句没播完时新的一句先等，不会把话说一半掐掉。
- **动作标签**：句尾 `（吓）（困）（吃）（乐）（尬）（疑）` 会触发对应动作；默认不写标签也能播报。鱼你一起可开启「严格动作标签」：只有以 `🐟` 开头的模型自动陪看句会播报；尾标签只决定她配哪个动作，缺标签照样播报（2026-12-10 起不再因为缺标签留在聊天）。严肃或不适合动作的话可以正常留在聊天，不用凑标签或解释。`🧩`、玩家问答镜像和固定惊吓台词不变。
- 回复会洗掉 Markdown、代码块、链接，按句子边界裁到 `petMaxChars`（默认 28）。
- **独立桌宠**：选 `petBackend = standalone` 后走 `standalone-pet` 的 HTTP 协议（默认 `127.0.0.1:17890`，Bearer 配对令牌；令牌留空会读应用自己的 `config.json`）。设置页可看连接状态（已连接/启动中/未启动/令牌错误/协议不兼容），并可发一条测试气泡（不需要开盯屏）。
- **鱼你一起**：选 `petBackend = fish-withu` 后直接把气泡交给同一 DSH 进程里的 `dsh-fish-withu` 插件——不占端口、不用配对令牌，靠它注册的 `fishWithU` 服务调用 `say()`；没装或没启用这个插件时设置页会显示「未加载」。设置页同样可刷新状态、发测试气泡。
- **鱼你一起的脚本层**：`fishWithUScript`（默认开）把句尾六标签翻译成她的语言——`（吓）→ surprised + 〔＞＜〕`、`（困）→ calm + 〔闭眼〕`、`（吃）→ happy + 〔微笑〕`、`（乐）→ happy + 〔得意〕`、`（尬）→ 〔冷汗〕`、`（疑）→ 〔圈圈眼〕`（后两个她没有对应情绪词，只演不说）；谜题提示带 `〔眼镜 竖食指〕`。`fishWithUTone`（默认关）再加 `(轻笑)/(喘气)/(叹气)/(清嗓子)` 这类语气词，只对 MiniMax speech-2.8 系列生效且真的会出声。指令会算进她的 26 字上限，所以陪看句会先按「指令长度」缩短再发，宁可少几个字也不加塞。

### 8. 吐槽模式（可选）

`banterMode = lines` 时，不依赖「画面值不值得说」的判断，而是按台词节拍单独吐槽：
两种节奏——`lines`（攒够 2 句新台词就说，话痨）或 `events`（台词量 + 画面变化 + 音频峰值够高才说，安静）。
和唤醒是两个独立开关，互不抢占。

### 9. 恐怖解谜叠加层（`gameMode = horror-puzzle`）

不是另一种产品，而是**陪看模式 + 解谜扩展层**：陪看通道照常存在，解谜只做旁路、追加和**可配置抑制**，
从不改写陪看的分支、阈值或默认值。关掉扩展（`gameMode = watch`）即回到纯陪看行为。

- **线索只旁路复制**：`2413`、`1 2 3 4` 这类整行会复制进「线索通道」（`lib/clue-extract.js` 结构化成
  数字/日期/罗马/符号/颜色/方向），随后**照旧走原来的过滤链**——字幕校验结果与陪看模式完全一致。
- **证据可回看**：线索和字幕观测都会拿一个 `evId`（如 `ev_000412`），带时刻、帧、区域和 OCR 分数，
  写入 `logs/evidence-YYYY-MM-DD.jsonl`；模型用 `game_evidence` 取证后再下结论，玩家也能按帧核对。
- **线索与谜题有状态**：`game_clues` 记线索（观察必须带 `evId`，没证据只能当假设，假设不进摘要），
  `game_puzzle` 记「地点 + 描述 + 线索」；按 `puzzleGameId`/周目隔离，二周目不串档。
  `[谜题]` 摘要（未解谜题 + 最近线索 + 提示等级）以 `puzzlePromptBudget`（默认 300 字）追加在提示词末尾。
- **文本线索簿**：死亡、身份、规则、地点关系等强叙事事实会自动进入 `kind=text` 线索；`game_clues action=book`
  可查看带时间、地点和证据的本局线索簿。
- **证据帧钉住**：被线索或取证调用引用的帧不会被普通滚动淘汰，最多保留 200 张钉住帧。
- **站桩也有采集**：画面不动时按 `puzzleScanSec`（默认 30 秒）巡检线索区（整帧 / 字幕带 / 指定矩形），
  墙上的字、纸条、道具栏不会因为"没变化"被漏掉；暗图自动 gamma+CLAHE 提亮后再识别。
- **两路通知先仲裁**：陪看唤醒与新线索提醒同一秒内只发一条（玩家提问 > 解谜通知 > 陪看唤醒 > 吐槽），
  被压住的一方写 `puzzle-suppress` 日志；`puzzleShareQuota` 打开时两路共用最小间隔与条数上限。
- **可配置抑制**：`puzzleWakePolicy`（coexist / quiet / passive，默认 coexist）决定陪看唤醒让不让路；
  `puzzleBanterPolicy`（keep / defer / off，默认 defer）决定吐槽是否让位。
- **双标记**：🐟 是陪看句、🧩 是解谜句，各用各的字数上限（`wakeMaxChars` / `puzzleMaxChars`）。
- **惊吓窗口**：白闪、尖叫/碎裂声、喊叫或恐慌语音之后 6 秒（`puzzleScareMuteSec`）两路与气泡都静默，不插话。
- **场景化风格**：惊吓段不吐槽，关键反转认真简短，职员表/菜单自动静默，日常段限制（尬）标签比例。
- **惊吓反应（可选）**：`puzzleScareReaction` 默认关闭；开启后会在惊吓后约 300ms 说一条 8–20 字害怕短句，
  并触发 `（吓）` 宠物动作。普通陪看、吐槽和线索提醒仍遵守惊吓静音；连续惊吓有 12 秒冷却。
- **提示等级**：默认停在 L2（只点线索关系），升级只能由玩家提出（`advance_hint` 必须带玩家原话；
  无原话会被拒并记录）。L3 给方法、L4 给掩码、L5 才给完整答案。
- **答案保险箱**：`game_puzzle solve` 只回 `{status, count, reason, elapsedMs}`，候选/答案进
  `lib/spoiler-gate.js` 的 vault（明文只在内存；磁盘只有 sha256 + 掩码 + 揭示记录）。出口再扫一遍：
  气泡里若出现答案会被换成兜底句并写 `spoiler-block` 日志；chat 文本插件改不了，只能检测并记录
  （见 `docs/DETAIL.md` 已知限制）。
- **确定性求解器**：排列/组合/算术/数列/进制/古典密码（凯撒/仿射/摩斯/栅栏）/滑块 BFS；`none` 的提示
  是「线索可能读错，请回看证据帧」，不是「改个约束再试」。复杂逻辑题可选 Z3 侧车（懒启动，
  未安装自动降级 `unavailable`，见 `docs/INSTALL.md` §5）。
- **世界模型**：`game_world` 记房间/出口/道具；台词里出现已知房间名时自动把 `here` 更新过去，
  没有证据就保持原状并标注低置信度，不瞎猜。`[世界]` 一行随提示词附录出现。
- **内容分类**：`game_classify` 区分主线/附加内容/特典菜单/彩蛋/制作名单/调试残留；改判会写
  `history`（谁在什么时候、凭什么证据改的），不允许静默覆盖。
- **按需高清**：`game_look` 默认仍是 640 宽；只有 `forClue: true` 的取线索调用才全宽出图并带字高门禁，
  避免 640 宽把 `2413` 读成 `241B`，也不抬高陪看的图片 token。
- **会话隔离**：剧情记忆空间推导不变；线索与谜题存 `memory/<space>/puzzle/<游戏ID>/<周目>/`。

策略字段一览：

| 字段 | 默认 | 作用 |
|---|---|---|
| `puzzleWakePolicy` | `coexist` | 陪看唤醒：并存 / 降频（只看换镜且间隔×2）/ 只在提问时答 |
| `puzzleBanterPolicy` | `defer` | 吐槽：照常 / 让位解谜 / 关闭 |
| `puzzlePromptBudget` | `300` | `[谜题]` 附录字数上限（0 = 不追加；陪看基底原文不受影响） |
| `puzzleOcrPriority` | `subtitle` | OCR 锁：字幕优先（巡检跳过）或线索优先（字幕让位一轮） |
| `puzzleShareQuota` | `true` | 两路共用提醒间隔与每 10 分钟条数 |
| `puzzleSpoilerGuard` | `true` | 答案保险箱落地后对出口台词做 leak 过滤 |
| `puzzleTotalWritesPer10Min` | `20` | 线索+谜题写入合计硬上限 |

### 10. 时间线、日志与复盘

- 所有事件（`motion` / `ocr` / `speech` / `sound`，解谜模式下还有 `clue`）进同一个环形队列，`game_events` 按时间戳读，
  判断「刚刚发生了什么」只需一次调用。
- 决策日志 `logs/decisions-YYYY-MM-DD.jsonl` 记录每次唤醒/回复的输入、字数、是否附图、记忆长度，
  以及 `model`（这次唤醒由哪个会话模型回答）和 `delayMs`（收到通知到回复完成，含排队）；
  语音日志 `logs/speech-YYYY-MM-DD.jsonl` 记录逐句转写。
- `game_debrief` / `tools/review-pack.mjs` 会在任务书里给出「平均回复时延（中位 / P90，只算有正文的回复）」
  「平均回合时延（含「无」的静默回合）」和按 `model` 分组的时延；`data/stats.json` 里是同一份 `modelLatency`。
- `tools/debrief.mjs` 把一局会话变成复盘包：

```bash
node tools/debrief.mjs \
  --session ~/.dsh/sessions/<...>/session.v4.jsonl.zstd \
  --frames ~/AppData/Local/Temp/dsh-game-companion/frames \
  --logs ~/Documents/.../dsh-game-companion/logs \
  --out debrief-2026-12-05-round1 --title "《游戏名》"
# → index.html（逐条时间线：提示词/附图/回复 + 解谜维度：提示推进/剧透拦截/抑制原因）
# → data.json（机器可读，含统计与 puzzle 段） · images/（唤醒附图）
# → frames/（采样帧 + contact-sheet.png 联系表）
```

复盘一条时间线时，`--since 18:20 --until 18:50` 只取这一轮；每条记录会带「类型 + 看了什么」
（类型是启发式：开场/对话/转场/片尾/结局/惊吓/画面文字/待机/线索），画面本身仍要看 `images/`。

---

## 五、目录结构

```
index.js                 插件入口：工具注册、采样调度、唤醒器、记忆、宠物广播
client/client.js         配置页 + 侧栏「盯屏」开关（注入到 DSH Web UI）
lib/
  capture-agent.ps1      常驻捕获 agent（PowerShell + C# GDI BitBlt）
  capture.js             捕获脚本、窗口枚举、一次性截图
  agent-client.js        与常驻 agent 的 JSON 命令协议
  event-queue.js         motion/ocr/speech 三合一环形队列
  memory.js              记忆文件读写、摘要格式、去重
  memory-space.js        视频标题规范化与稳定记忆分区
  narrative-clue.js     强叙事事实抽取
  scene-style.js        场景化回复风格与职员表静默
  wake-input.js          唤醒输入格式：语音块、一句话校验、字数裁剪
  capture-rect.js        像素裁剪的失效保护
  echo.js                自听回声检测
  proper-noun.js         专有名词候选（重复次数 + 上下文证据，语义交给模型）
  banter.js              吐槽文案拼装
  banter-trigger.js      台词节拍与噪音判定
  pet-backend.js         宠物后端（dsh-pet / webhook / standalone）：轻探活 probe()、设置 TTL 缓存
  pet-echo.js            独立桌宠的事件回声登记
  pet-queue.js           气泡排队
  pet-tag.js             动作标签白名单
  pet-health.js          桌宠在线状态缓存（单飞探活、状态翻转）与离线单槽
  delivery-outcome.js    投递结果五分类（OK/SKIP/SOFT-FAIL/THROTTLE/FAIL）与端点退避阶梯
ocr/                      OCR 侧车（Python，可选）
asr/                      ASR 模型目录占位（权重不入库，见 .gitignore）
audio/                    音频/ASR 侧车（Python）
docs/                     详细说明、安装、参考分析
tools/                    复盘工具（debrief.mjs + contact_sheet.py）
tests/                    单元测试（node --test）
bench/                    语料回放基准（漏报/误报/污染/自听），见 bench/README.md
```

---

## 六、安装

### 1. 插件本体

作为本地目录插件安装：DSH 里 **插件 → 添加插件**，或写进 profile 的 patch 层：

```yaml
- insert:
    - id: game-companion
      name: 'dsh-game-companion'
      config:
        captureMode: window
        processName: msedge
        windowTitle: ''
```

装好后侧栏出现 **盯屏** 开关，配置页可直接改所有字段（`cordis.patch.yml` 里的字段都是示例默认值）。

### 2. OCR / ASR 侧车（可选，但强烈建议）

不装也能用：文字走 Windows 自带 OCR，语音通道关闭。装了以后识别效果更好。
安装步骤、venv、模型下载见 [docs/INSTALL.md](docs/INSTALL.md)；两个侧车都只监听 `127.0.0.1`，
模型权重和 venv 体积大，已被 `.gitignore` 排除，不会进仓库。

### 3. Windows 窗口音频助手（可选）

仅「跟随盯屏窗口」需要此助手。使用 .NET 8 SDK 在插件源码目录运行 `npm run build:window-audio`，将助手构建到 `audio/window-audio-helper/WindowAudioProbe.dll`。从源码直接运行插件也可用 `dotnet build -c Release .\tools\window-audio-probe` 生成 `tools/window-audio-probe/bin/Release/net8.0/WindowAudioProbe.dll`。使用其他目录时，在启动 Host 前设置 `DSH_GAME_COMPANION_WINDOW_AUDIO_HELPER` 为 DLL 的绝对路径；它优先于固定路径。插件不会自动构建或安装助手。详见[配置步骤和验证范围](<docs/AUDIO-CHANNELS.md#windows--跟随盯屏窗口p3>)。

---

## 七、配置速览

完整字段见 [docs/DETAIL.md](docs/DETAIL.md)。最常调的几项：

| 字段 | 默认 | 说明 |
|---|---|---|
| `captureMode` | `screen` | `screen` 全桌面 / `window` 指定窗口 |
| `windowCaptureBackend` | `bitblt` | 窗口模式的取帧后端：`bitblt`（GDI，原路径）/ `wgc`（Windows Graphics Capture，被遮挡也能取帧；由随插件打包的 `lib/native/wgc/` PowerShell 宿主 + WgcPs.dll 实现，组件缺失时配置页第三项禁用） |
| `processName` / `windowTitle` | `''` | 窗口匹配（进程名支持 `*` 通配） |
| `fps` / `intervalMs` | 8 / 1500 | 原生采样帧率 / 回退采样间隔 |
| `changeThreshold` | 0.03 | 变化格占比，越大越安静 |
| `keepFrames` | 60 | 磁盘保留帧数（1–4500；4500 帧约 5 小时，磁盘约 1.9 GB） |
| `retentionPreset` | `custom` | 保留档位：`15m` / `30m` / `60m` 按实测节奏换算四个环形缓冲，`custom` 才用下面四个具体数值 |
| `frameHistory` | 60 | 内存取帧池（2–4500）；选档位时与 `keepFrames` 同值 |
| `ocrEngine` | `rapidocr` | `rapidocr` / `windows` / `off` |
| `ocrBandTop` / `ocrBandBottom` | 0.55 / 0.90 | OCR 只读这一条横向带 |
| `captureRect` | `''` | 保存帧裁剪（视频区）；像素值按量的尺寸锚定、窗口变了自动缩放，也可直接写比例（`0.078,0.329,0.442,0.421`），永不失效 |
| `autoVideoBox` / `videoBoxIntervalSec` | `false` / 10 | 窗口模式下自动跟踪播放器，每 5–120 秒检测一次。连续两次确认才切换。同一目标检测未命中时沿用最后确认的裁剪 |
| `asrEngine` | `''` | `''`（关）/ `faster-whisper` / `qwen3-asr` / `http-api` / `dsh-speech`（DSH 内置 SenseVoice） |
| `asrLanguage` | `zh` | Qwen、SenseVoice 的界面提供 `auto` / `zh` / `en` / `yue` / `ja` / `ko`；指定语言不等于翻译。 |
| `asrQwenDevice` | `cpu` | Qwen 专用：`cpu` / `cuda` |
| `asrQwenModelPath` / `asrQwenPython` | `''` | Qwen 本地模型目录 / 独立 Python 可执行文件（留空用插件内默认路径） |
| `asrHotwords` | `''` | 逗号分隔的人名/术语，提升 ASR 准确率（`dsh-speech` 不支持） |
| `asrHotwordsByVideo` | `false` | 热词保存在当前视频/游戏记忆空间（`dsh-speech` 不支持） |
| `asrMinConfidence` | `0.55` | 低于此值的转写只作上下文（`dsh-speech` 不提供置信度） |
| `wakeSpeechSec` / `wakeSpeechLines` | 15 / 4 | 唤醒里带多少秒、几句语音 |
| `wakePromptPreset` | `''` | `buddy` / `narrator` / `custom`；空值兼容旧 `useCustomWakePrompt` |
| `wakePrompt` | `''` | 自定义提示词，最多 1200 字；留空回落到搭子 |
| `wakeMaxChars` | 120 | 一条播报的最后硬上限，内置提示词仍会更严格地自限长度 |
| `memoryWritesPer10Min` | 3 | 每 10 分钟最多新增几条记忆 |
| `autoNotify` | `false` | 打开才会主动唤醒 |
| `notifyMinGapMs` | 45000 | 两条提醒的最小间隔（0 = 不限） |
| `textWakeEnabled` | `true` | 画面不变、但字幕/线索/语音有内容时也唤醒（只读已有文本，不额外截图） |
| `textWakeMinScore` | 45 | 文本唤醒的信息量分数线（20–100） |
| `textWakeGapSec` | 30 | 两条文本唤醒的最小间隔（15–600 秒） |
| `textWakeMaxPer10Min` | 6 | 每 10 分钟文本唤醒条数上限（0 = 不限，独立于画面唤醒配额） |
| `textWakeStaticSec` | 20 | 画面唤醒后文本通道先静默多少秒 |
| `changeDrift` / `changeDriftSec` | `true` / 4 | 长基线 diff：与 3–5 秒前的网格比较，捕捉渐亮/渐暗/缓慢推镜 |
| `wakeMergeWhileBusy` | `true` | 目标会话忙时把唤醒合并成一条、队列排空后补发，而不是丢弃 |
| `petBackend` | `off` | `off` / `dsh-pet` / `webhook` / `standalone`（独立桌宠 standalone-pet）/ `fish-withu`（鱼你一起，同进程插件） |
| `fishWithUScript` | `true` | 鱼你一起专用：六标签 → 情绪 + `〔身体指令〕`，谜题提示带 `〔眼镜 竖食指〕`；关掉只发文字 |
| `fishWithUTone` | `false` | 鱼你一起专用：加 `(轻笑)` 等语气词（仅 MiniMax speech-2.8 系列，会真的出声） |
| `fishWithURequireTag` | `false` | 鱼你一起专用：模型自动陪看播报须同时有 `🐟` 和有效尾标签，其他回复可以留在聊天 |
| `standalonePort` | 17890 | 独立桌宠端口（只监听 127.0.0.1） |
| `standaloneToken` | `''` | 独立桌宠配对令牌；留空自动读取 `%LOCALAPPDATA%\dsh-standalone-pet\config.json` |
| `banterMode` | `off` | `off` / `lines`（吐槽模式） |

---

## 八、已知限制

- **仅 Windows**：捕获用 GDI，音频用 WASAPI 环路。
- **全屏独占经常抓不到**：请用**无边框窗口化**。
- **窗口被遮挡时截到的是遮挡物**：走的是屏幕像素，不是进程渲染。
- **游戏最小化时帧会黑**：窗口句柄还在，但没有画面。
- **`maskWindows` 默认关闭**：桌面宠物面板大部分是透明的，整窗涂黑会连带抹掉真实画面；
  想排除它优先用 `captureRect` 裁到视频区。
- **`captureRect` 的两种写法**：像素值（`100,250,566,320`）按量的那一刻的窗口尺寸锚定，尺寸变了会按比例缩放
  （并存一条 `capture-rect` 日志）；比例值（`0.078,0.329,0.442,0.421`）每帧按当前尺寸换算，移动、缩放、换 DPI
  屏都不用重量。只有在缩放后小到不可用时才回退整帧，并在 `game_watch status` 里说明。
- **插件不做输入控制**：不能点鼠标、不能按键，永远只是看。

---

## 九、开发与测试

```bash
node --test                      # 全部单元测试，一次跑完
node bench/run.mjs               # 语料回放：漏报率 / 误报率 / OCR 污染率 / 自听残留率
node bench/run.mjs --verbose     # 同上，并列出每条错判（调阈值时看）
node tools/debrief.mjs --help    # 复盘工具用法
```

- 代码约定：ESM、无构建步骤、无 TypeScript；所有 Host 相关的 import 都可失败降级
  （没有配置页也能用工具）。
- 侧车协议：OCR 走 `POST /ocr`、`POST /ocr-batch`、`POST /sheet`、`POST /zoom`；音频走 `/start`、`/events`、`/asr/*`，
  全部只绑 `127.0.0.1`。
- **改阈值先跑基准**：`changeThreshold`、`shouldWake` 的门限、过滤器词表都直接决定体验，
  `bench/run.mjs` 把四个比率对着 `bench/baseline.json` 卡一遍，超过就退出非 0。

---

## 十、版本

- **build 58**：桌宠探活从采样链路剥离——`lib/pet-health.js` 维护唯一一份在线状态（2 秒一次轻探活、1 秒超时、
  只缓存 connected、并发单飞），采样不受影响；掉线时不再每秒打租约，改为单槽暂存**最新一句**，
  恢复时清掉投递退避并只补发这一句；app 配置解析改成 5 秒 TTL 共享缓存（原来每秒/每句各读一遍文件）。
  `game_watch status` 的宠物块多一组 `health`（state / online / ageMs / stale）与 `held`。
- **build 57**：拼图清单补**相对第一格的时刻**与**整段跨度**（`game_look frames:N` 的清单头写「共 N 格 · 整段跨度 X 秒」，
  每格带从第一格起算的 `+Xs`）；新增[「数据去哪了」](#二数据去哪了只在本机还是会上传)一节；桌宠投递结果分五类
  （OK / SKIP / SOFT-FAIL / THROTTLE / FAIL），失败按端点指数退避（30 秒起、上限 5 分钟），`pet-delivery` 决策日志记
  `outcome` / `attempt` / `retryAt`，被退避挡下的一次也写 `backoff-skip`——复盘时能解释每一次静默。
- **build 44**：唤醒提示词改成**搭子 / 解说员 / 自定义**三选一；内置提示词只读预览，自定义最多 1200 字，
  兼容旧 `useCustomWakePrompt`。播报硬上限默认提高到 120 字，长度仍主要由提示词约束。
- **build 43**：自定义保留上限拉长到约 **5 小时**（`keepFrames` / `frameHistory` 1–4500、`keepTextEvents` 20–3000、
  `eventCapacity` 50–9000；4500 帧约 1.9 GB，磁盘成本不设限）。配置页把用途写进分组与行描述：它是「能往回查多久」
  的回看窗口，不是记性、也不影响采样节奏。`pruneFrames` 改为超出 2% 才清扫一次，避免几千帧时每几秒全量 stat。
- **build 42**：Round 6 报告改进：复盘数据去污染、记忆库管理、文本线索簿、场景化风格、职员表静默、惊吓覆盖、按视频热词、低置信度转写和证据帧钉住。
- **build 41**：配置页「缓存与保留」改成**保留时长档位**（15 / 30 / 60 分钟 / 自定义）：
  档位由 `retentionPreset` 记录，按实测节奏（约 4 秒一帧、6 秒一句）换算 `keepFrames`、`frameHistory`、
  `eventCapacity`、`keepTextEvents`；只有「自定义」才展开这四个数值。选中档位后按磁盘现有截图的均值
  预估磁盘占用（900 帧约 360 MB）。
- **build 40**：新增 `memoryByVideoTitle` 视频标题记忆分区；指定窗口看视频时可按真实标题自动隔离记忆。
- **build 39**：新增 `puzzleScareReaction` 惊吓反应开关；开启后惊吓时短句 + `（吓）` 动作，普通输出仍静默。
- **build 27**：听觉层补齐。Silero VAD 判定人声（音乐不再被 Whisper 编成假台词）、编造转写过滤、
  SenseVoice 的每句情绪与声学事件（「（害怕·喊）」进时间线和唤醒）、CED 的声音事件（敲门/脚步/警报）。
  三个模型都可选，缺了只少能力、不减转写。
- **build 26**：`game_events outline:true` 给出 0 图片 token 的分段文本地图（带八格活跃度条和「推荐」窗口）；
  拼图/放大自己报告清晰度（台词在格子里约多少像素，不够就直接说该放大）；新增 `bench/` 回放基准，
  出漏报率/误报率/OCR 污染率/自听残留率并卡基线。
- **build 25**：画面变化分类（换镜/局部/字幕/白闪）+ 拼图可寻址（角标、`cell` 清单、`cell:"03"` 放大）。
- **build 24**：唤醒输入重做——语音进提示词（15 秒/4 句，OCR 字幕融合校正）、一句话契约
  （15–45 字 + few-shot + 硬裁）、OCR 对话带可配、`captureRect` 带失效保护、窗口句柄锁定、
  ASR 热词、人物首次出现自动建档、语音事件落盘、复盘工具 `tools/debrief.mjs`。
- **build 23**：吐槽模式（两种节奏）。
- **build 20–22**：宠物后端（dsh-pet / webhook）、气泡排队、动作标签、TTS。
- 更早的版本（统一事件流、帧容量、配置分组、主动提醒防堆积等）见 [docs/DETAIL.md](docs/DETAIL.md#版本)。

---

## 十一、License

MIT — 见 [LICENSE](LICENSE)。

- 第三方依赖、可选模型与参考项目的声明见 [NOTICE](NOTICE)。
- **致谢**：2026-12-09 一版的部分工程思路参考了 [dsh-pet-see-live](https://github.com/Camus2001/dsh-pet-see-live)
  （Apache-2.0，其声明版权人为 SAOS-3624）。本项目只借鉴其公开的结构与做法，**未复制其源代码**；
  更完整的说明见 NOTICE。

键盘在你手里，它只负责看和听。
