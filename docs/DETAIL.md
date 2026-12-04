# 肥鱼实况 · 细节

盯屏是陪玩功能的唯一入口：只能由玩家在左侧栏手动开关。开着的时候，插件给模型一双眼睛和一条带时间码的
事件流；关着的时候不抓屏、不转写、不唤醒，也不留后台进程。

> 本文在 2026-12-04 重写过一次：整理过程中一次编码转换把旧文档写坏了，内容按当前代码重述，
> 结构与旧版一致，数值以代码为准。

## 两个采集模式

| 模式 | 抓什么 | 配置 |
|---|---|---|
| `screen` | 整个虚拟桌面（多显示器），不需要窗口名 | `captureMode: screen` |
| `window` | 一个窗口，按标题正则和/或进程名匹配 | `captureMode: window` + `windowTitle` / `processName` |

游戏建议用**无边框窗口**：独占全屏常常只能抓到黑屏，因为 BitBlt 复制的是屏幕像素。

## 四个工具

| 工具 | 作用 |
|---|---|
| `game_look` | 立刻截一帧存 PNG，返回路径给 `read_image`。默认 **640 宽**（省一半图像 token），`hd:true` 用配置宽度；`frames:2–9` 返回最近几帧拼图；返回值顺带最近 10 秒的文字与语音。 |
| `game_watch` | **只有 `status`**。查看采样状态；启停由左侧栏开关决定，工具没有启停入口。 |
| `game_events` | 读时间线（画面变化 / 屏幕文字 / 语音），带时刻和共享 id；`lastSec` 问「刚才」，`sinceId` 续读，`wait` 长轮询默认 0。 |
| `game_config` | `status` 自检 Host 是否暴露配置命名空间并读当前值；`set` 写配置，作为配置页不可用时的兜底。 |

## 采样与变化检测

- 常驻 PowerShell agent（`lib/capture-agent.ps1`）在进程内做 GDI `BitBlt` + `GetDIBits`，
  入口声明 per-monitor DPI 感知，所以 150% 缩放下坐标和像素是同一把尺子。
- 默认 8fps 采样；每帧压成 **24×14 网格**（每格是区域平均色），只比较网格。
- 变化比例超过 `changeThreshold`（默认 0.03）**且**距上次存帧超过 `minGapMs`（默认 3000ms）才落盘，
  所以静止的菜单页零成本。
- agent 起不来时回退到一次性 PowerShell 截图（慢 0.6–1.5 秒，但能跑）。

## 画面帧

- 磁盘：`%TEMP%\dsh-game-companion\frames`（可用 `outDir` 改），保留 `keepFrames` 张（默认 **60**），
  每次存帧后按修改时间淘汰最旧的。
- 内存：最近 60 条 `{path, at, ratio}`，拼图和提醒从这儿取。
- `game_look frames:6` → 取最近 6 张，交给 OCR 服务的 `/sheet` 拼成 2×3 / 3×2 网格 PNG，
  文件名 `frame-sheet-*.png`，因此会被同一个淘汰逻辑收走，不会堆积。

## 文字（OCR）

- 引擎：`rapidocr`（自己装的 Python venv，127.0.0.1:8765，见 [INSTALL.md](INSTALL.md)）或 `windows`（系统 OCR，零安装），
  也可以 `off`。
- 只读**底部 50%** 的对话带：整屏识别会把标题栏、按钮、侧边栏一起读进来，反而更难筛。
- **一次读三个时刻**：每次画面变化存一张对话带 `ocr-band-*.png`，把最近 3 秒内最多 3 张竖拼成一张送
  `/ocr-batch`，一次调用读三个时刻；失败自动回退单张 `/ocr`。
- OCR 是**异步**的（一次只跑一路），不阻塞采样和存帧。
- 去重按「行」而不是整段：
  - 与历史行做 bigram 相似度 ≥0.82 就归并成同一句（治 OCR 的错字变体）；
  - 同一句 4 秒内不重复上报；
  - 同一行累计出现 3 次且汉字少于 2 个 → 整句静音（水印、播放器署名）；
  - 纯格式噪音（时间码 / 1080P / URL / 纯数字）和 **DSH 自己的界面文字**直接丢弃。
- `textEvents` 保留最近 **200** 条，供 `game_look` / `game_events` / 语音融合使用。

实测（本机 1280×800）：单张 OCR 约 **2.7 秒**；三张竖拼约 **5.9 秒**——三个时刻一次调用，
且不再占住采样线程。

## 事件流

`lib/event-queue.js` 把三类事件放进同一条队列：

| kind | 来源 | 内容 |
|---|---|---|
| `motion` | 采样器 | 变化比例 |
| `ocr` | OCR 管线 | 一行文字 + 命中次数 |
| `speech` | ASR | 一条转写 |

- id 单调递增，容量 500 条，清空不归零（游标因此一直有效）。
- `read({sinceId})` 续读；落后到已被淘汰时返回 `staleSince`，安静时返回 `quiet`，不让人猜。
- `read({lastSec})` 只看最近 N 秒；不传游标时给**最近**的一批，而不是半小时前那批。
- `wait({waitMs})` 长轮询，超时不算错误。
- 外部入口：`GET /dsh-game-companion/events?sinceId=&lastSec=&wait=`（仅回环）。
  读时间线不要求开关是开的，关掉之后仍可回看。

## 音频与语音

- 音频通道：WASAPI 环路（系统输出）或麦克风，只产出粗粒度标签——响度、低频占比、BPM、沉默。
  用来判断「紧张 / 平静 / 安静 / 在铺垫」，不做语音识别。
- 语音转写：`faster-whisper` 本地（默认 large-v3-turbo）或任意 OpenAI 兼容 `/audio/transcriptions`。
  按静音切句，模型加载在第一个请求时发生。
- 字幕融合：同一时间窗里 OCR 和 ASR 描述同一句时，用 OCR 的精确文字，ASR 原文留作对照。

## 盯屏开关（唯一入口）

左侧栏「盯屏 开 / 关」，点一下切换，每 2 秒刷新状态。

- **开**：按当前配置启动采样（原生 8–10fps，失败退回 PowerShell）、变化存帧、OCR、以及配置了音频源时的
  音频与转写。
- **关**：停止采样、音频、转写，收掉两个 sidecar 进程，清掉临时对话带文件，并停止主动提醒。
- 关闭状态下 `game_look`、`game_audio start`、`game_speech start` 一律拒绝执行；`game_watch` 没有启停动作。
- 开关状态不持久化：插件重载后回到关闭，避免意外持续采集。
- 插件加载时**不会**因为配置里填了音频源就自动开始采集；配置改动也只在开着的时候跟随。

## 主动提醒

默认关闭（`autoNotify=false`），打开后：

- 最小间隔 `notifyMinGapMs`（默认 45 秒，**0 或留空 = 不设间隔**），每 10 分钟最多 `notifyMaxPer10Min` 条
  （`notifyUnlimited` 关掉条数上限，实时模式用）。
- 消息**只发一句指令**：变化摘要 + 「先调 `game_look` 看画面」，不复述事件——事件已经在时间线里。
- **不排队**：发之前先读目标会话的 `agent.inbox`（`nextTurn` / `nextStep`），队列里已有本插件的提醒就先删掉旧的，
  只保留最新一条；队列总长 ≥4 条时干脆跳过这次唤醒（计入「已跳过」）。所以模型忙的时候最多积一条，
  不会越积越多。`game_watch status` 会显示当前排队数。
- 上一轮唤醒后模型没调用过任何工具 → 这一轮**扣住数据**，只发「先看图」；连续 5 次无回应就停止唤醒。
- DSH 自己的界面重绘和小于 2% 的细微变化不会触发提醒。

## 配置字段

```yaml
- id: game-companion
  config:
    captureMode: screen        # screen | window
    windowTitle: ''
    processName: ''
    interpreterHint: ''        # 让模型用某种称呼叫玩家
    maxWidth: 1280             # 保存/高清帧的最长边
    keepFrames: 60             # 磁盘保留帧数（1–200）
    frameHistory: 60           # 内存帧记录数，拼图从这里取（2–200）
    eventCapacity: 500         # 事件队列容量（50–5000），下次开盯屏生效
    keepTextEvents: 200        # 文字事件条数（20–2000）
    keepOcrBands: 6            # 对话带缓冲张数（2–12）
    ocrBatchSize: 3            # 一次 OCR 拼几帧（1–6）
    muteAfter: 3               # 重复几次后静音（2–20）
    showMemorySettings: false  # 配置页「记忆参数」那一组的展开开关
    intervalMs: 1500           # 回退采样间隔
    fps: 8                     # 原生采样帧率（1–20）
    autoCrop: true             # 自动裁掉黑边/桌面留白
    ocrEngine: rapidocr        # rapidocr | windows | off
    ocrServicePort: 8765
    audioSource: ''            # '' | loopback | default | input:<n>
    audioServicePort: 8766
    asrEngine: ''              # '' | faster-whisper | http-api
    asrModel: ''
    asrDevice: cuda
    asrComputeType: int8_float16
    asrLanguage: zh
    asrApiUrl: ''
    asrApiKeyEnv: ''
    asrVadThreshold: -42
    autoNotify: false
    wakeWithImage: true        # 唤醒消息里直接附带当前帧
    petBackend: off            # off | dsh-pet | webhook
    petEndpoint: ''            # 留空自动用本机端口
    petName: main              # dsh-pet 的宠物 id
    petDurationMs: 8000        # 宠物气泡停留时长
    petWithFrame: true         # 气泡里带当前画面
    useCustomWakePrompt: false # 用自定义唤醒提示词替换默认那句
    wakePrompt: ''             # 自定义提示词（≤300 字），留空回落到默认
    notifyMinGapMs: 45000
    notifyUnlimited: false
    notifyMaxPer10Min: 10
    changeThreshold: 0.03      # 变化格占比
    minGapMs: 3000             # 两次存帧的最小间隔
    outDir: ''
```

所有字段都是 `volatile`，改了立即生效（开关本身除外，见上）。

## 配置页分组

表单分三组（build 13）：

| 组 | 内容 |
|---|---|
| **画面** | 采集范围、窗口目标、采样间隔、变化阈值、自动裁黑边、**文字识别（OCR）开关 + 引擎卡片**、变化时主动提醒及其间隔/上限 |
| **音频** | 音频输入、电平表、**语音转写（ASR）开关 + 引擎卡片** |
| **记忆参数** | 磁盘保留帧数、拼图取帧上限、事件队列容量、文字事件条数；**默认收起**，由「显示记忆参数调整」开关展开，开关本身也存进配置 |

OCR / ASR 是开关 + 卡片的结构：开关关掉时只留一行，卡片里的引擎、语言、批大小等参数一起收起；
OCR 那三个调参项（一次读几帧、对话带缓冲、重复静音阈值）已经移进 OCR 卡片，不再挤在记忆参数里。

## 宠物广播（build 20）

陪看的一句话可以交给 DSH 外的窗口显示。后端是一个可替换的接口（`lib/pet-backend.js`），
目前三种，配置项 `petBackend` 选：

| 后端 | 做什么 |
|---|---|
| `off` | 不发送（默认） |
| `dsh-pet` | `POST http://127.0.0.1:<当前端口>/dsh-pet-7340/broadcast?pet=<名字>&surface=any`，气泡里带文字、可选图片、停留时长 |
| `webhook` | `POST <petEndpoint>`，JSON `{ text, imageUrl?, durationMs?, source, kind }`，留给自建 Live2D 或任何能收 JSON 的窗口 |

**触发方式（方案 B）**：不是播报机械摘要，而是**回显模型自己那句回复**。机制是监听宿主的
`session/event`：一次唤醒打开 90 秒窗口，窗口内该会话的第一段 `assistant/message` 文本会被发给宠物；
普通聊天回复不在窗口内，不会被镜像。

三道闸门决定“说不说、说什么”：

| 开关 | 默认 | 作用 |
|---|---|---|
| `petOnlyMarked` | 开 | 只有模型以 **🐟** 开头的回复才进气泡；「无」和闲聊都不发。唤醒消息末尾会自动附上这条规则 |
| `petMaxChars` | 80 | 气泡最长多少字，超出按句子断点裁；Markdown（代码块/加粗/链接）先洗掉 |
| `petSpeak` | 开 | 让 dsh-pet 用它自己的 TTS 把这句话读出来（传 `speak: true`） |

`petWithFrame` 默认**关**：玩家本来就看着那一帧，气泡再贴图只是重复；需要时再开。

配套细节：

- `petWithFrame`（默认开）会把最新一帧作为图片一起发过去，图片由本插件新增的
  `GET /dsh-game-companion/frame.png` 提供（仅回环）。
- `petName` 默认 `main`，`petDurationMs` 默认 8000ms。
- 发送失败**静默**（只记在 `game_watch status` 的「宠物：… 失败：…」里），不会影响陪看。

要接自建的 Live2D 窗口，两种做法：把 `petBackend` 设为 `webhook` 并填地址；或者在
`createPetBackend` 里加一个分支实现同一个 `say({ text, imageUrl, durationMs, meta })` 契约。

## 吐槽模式（build 23）

“有料判断”是为了**不打扰**，吐槽是为了**参与**，两者冲突，所以吐槽用独立的一套触发：

| 配置 | 默认 | 说明 |
|---|---|---|
| `banterMode` | `off` | `lines` = 按台词吐槽 |
| `banterEverySec` | 90 | 两次吐槽的最小间隔（30–600 秒） |
| `banterWindowSec` | 30 | 用最近多少秒的台词当素材（10–120 秒） |
| `banterTrigger` | `lines` | 节奏：`lines` 攒够就说，`events` 有戏才说 |
| `banterMinScore` | 50 | 仅 `events`：0–100 的开腔门槛（20–100） |
| `useCustomBanterPrompt` | `false` | 用 `banterPrompt` 替掉内置的吐槽指令 |
| `banterPrompt` | `''`（空） | 自定义指令，最多 300 字；只写「怎么吐槽」，留空回落内置 |

节拍怎么算：每识别到一句新台词（OCR 字幕或 ASR 语音）计一拍，攒够 **2 拍** 且距上次吐槽超过
`banterEverySec`、收件箱又没积压时，才触发一次。唤醒消息形如：

```
[肥鱼实况·吐槽] 最近 30 秒的台词（带时间码）：[00:29:21] …… / [00:29:26] ……。你刚说过：……，
不要重复这些梗或句式。前后若出现矛盾、预期落空或吹牛被打脸，优先吐这个反差。
用一句吐槽回应，🐟开头，40 字以内，别复述原文，别剧透。
```

三点设计说明：

- **台词带时间码**：吐槽的笑点基本都来自前后反差（刚说「这波我必杀他」，五秒后「你已阵亡」），
  扁平的一串文字会把先后关系抹掉，模型只能就事论事。时间码直接来自事件队列的 `at`。
- **不复读**：`recentBanter` 保留模型最近 5 句回复（吐槽和唤醒回复都算），拼进下一条消息，
  并要求「不要重复这些梗或句式」。之前只记了次数，所以会出现连续两条都在夸同一个新角色。
- **自听过滤**：宠物气泡画在截图范围内，模型刚说的话一两秒后会被 OCR 原样读回来。这些行在
  进入素材前被丢弃（`lib/echo.js`，按去标点后的包含关系比对，单字行不参与）。实测中曾经出现
  「吐槽自己上一句台词」的故障，就是这条链路。

模型带 🐟 的回复照旧经 `session/event` 回显给宠物，所以气泡 + TTS 都沿用同一条链路。吐槽**不受**
`petOnlyMarked` 的“有料”门槛限制（它本来就带标记），但仍受宠物后端开关约束。

### 两种节奏（`banterTrigger`）

两条路线共用素材、提示词、间隔和收件箱检查，只差「这一拍值不值得开口」：

- **`lines`（攒够就说，默认）**——攒够 2 条**像样的**台词就开口。热闹，接近朋友在旁边看。
  之前这里数的是所有 OCR/ASR 行，所以「发送 / 稿件举报 / 记笔记」也能凑成两拍，
  现在靠 `lib/banter-trigger.js` 的 `isNoiseLine` 先滤掉播放器界面、水印、纯数字和单字行。
- **`events`（有戏才说）**——还要过一道 `banterMinScore`（0–100，默认 50）。评分由三块组成：
  台词量（3 条 = 50 分，上限 50）、画面变化（≥25% = 25 分，上限 25）、音频里出现突发音效 /
  尖叫 / 轰鸣（25 分）。一拍的画面变化分用过即清零，免得一次转场连着触发三拍。

两种模式都仍然受 `banterEverySec` 的最小间隔约束——它管「多久一次」，`banterTrigger` 管「够不够格」。
`events` 模式下，剧情平缓时可能几分钟不开口，这是设计意图不是故障。

### 自定义吐槽指令

`useCustomBanterPrompt` 打开后，`banterPrompt` 会替掉内置那句指令（`lib/banter.js`）：

- 只替换**指令**。台词素材、「你刚说过……」这两段由插件拼，写不写都一样。
- **🐟 标记规则永远自动追加**（`（把这句话以 🐟 开头。）`）。这一条故意不放进可配置部分：
  自定义指令忘了写 🐟 时回复不会进宠物，而且失败是静默的。
- 留空仍然回落默认指令。

内置默认指令是：「前后若出现矛盾、预期落空或吹牛被打脸，优先吐这个反差。用一句吐槽回应，40 字以内，别复述原文，别剧透。」

## 剧情记忆

一个游戏一个空间，模型边玩边写，每次唤醒和吐槽前都把摘要带在消息最前面。

| 配置 | 默认 | 说明 |
|---|---|---|
| `memoryEnabled` | `true` | 关掉就完全不读写记忆 |
| `memorySpace` | `''` | 空间名（文件夹）。留空从 `processName` / `windowTitle` 推导 |
| `memoryWritesPer10Min` | 3 | 每 10 分钟最多**新增**几条；更新已有条目和关闭伏笔不受限 |

落盘位置：`outDir` 有值时在 `<outDir>/<space>/`，否则在插件目录的 `memory/<space>/`。
三个文件：`characters.json`、`threads.json`、`events.json`。

三类记录，对应三种需求：

- **character** —— 谁是谁（名字、身份、别名）。这是「不要三次介绍同一个人」的保证。
- **event** —— 发生了什么（一行，带涉及的人）。
- **thread** —— 还没解开的问题。解谜游戏里这一类最值钱。

外加一个**章节前情**（`summary.json`，`kind=summary` 写入）：剧情告一段落时，模型把「到目前为止发生了什么」
压成一段，之后的摘要只带这一段 + 它之后的新事件。旧事件仍然留在 `events.json` 里可以用 `read` 查，
只是不再每条唤醒都占位置——这就是为什么玩到第四小时，提示词还是第一小时那么大。

摘要格式（每类一行，总预算 380 字；前情单行上限 160 字）：

```
[记忆]
前情：欧文失忆后接到六年前的案子，艾尔希让他带新人卡兹米尔去事务所
人物：欧文(主角/失忆)、艾尔希(所长)、卡兹米尔(实习生)
未解：那个能力是什么｜六年前的案子
最近：电话里提到事务所的新人还没到
```

章节号由插件递增，不让模型自己数——模型数数不可靠，而错号比没号更糟。

### 三条硬规则

1. **只写游戏真的展示过的内容**。模型可以写 `known: false` 存下自己的推断，但这类记录永远不进摘要——
   这是防剧透的实现方式，不是靠提示词里嘱咐一句「别剧透」。
2. **同名合并、近名只提示**。ASR 会把「卡莉拉」听成「卡丽拉」：带 `aliases` 写入会合并成一条；
   不带时工具会回一句「已有名字很像的『卡莉拉』」，由模型决定是不是同一个人，不自动融合——
   把两个真角色合成一个，比多一条记录糟得多。
3. **写入有预算**。默认 10 分钟 3 条新增，超了只允许更新和关闭伏笔。没有这个闸门，
   一局下来记忆会被同义反复淹没。

工具 `game_memory`：`read` 返回摘要 + 完整记录（人物、未解、最近事件），`remember` 写一条。
模型按需调用；摘要本身不需要调用工具，它已经在每条唤醒消息里了。

## 已知限制

1. **只支持 Windows**：抓屏和录音都走 Windows 接口。
2. **遮挡无解**：抓的是屏幕像素，窗口被盖住就抓到遮挡物。
3. **全屏模式会拍到 DSH 自己**：所以 OCR 有界面文字过滤，提醒也会跳过界面重绘。
4. **窗口最小化时抓不到**：BitBlt 只能复制屏幕像素；`game_look` 会先把窗口提到前台。
5. **底部文字带仍有噪声**：水印、清晰度角标、播放器控制条会混进来，靠重复静音挡一部分。
6. **整机混音**：录的是「电脑在放什么」，聊天提示音也会进来；BGM 压过人声时会掉字。
7. **拼图需要先有变化帧**：刚开启就 `frames` 会报「至少两张帧」。

## 版本

- **build 9**：左侧栏盯屏开关。
- **build 10**：开关成为唯一入口——`game_watch` 去掉启停、`game_speech start` 补上开关判断、
  关闭时不再拉起 sidecar、删除「配置了音频源就自动开采集」的路径。
- **build 11**：统一事件流 + `game_events`；OCR 行级去重与三帧批处理；六帧拼图；
  主动提醒改成「只发指令 + 强制看图」；默认 640 宽上传；`keepFrames` 12 → 60。
- **build 12**：保留量全部变成配置项——`keepFrames` / `frameHistory` / `eventCapacity` /
  `keepTextEvents` / `keepOcrBands` / `ocrBatchSize` / `muteAfter`，配置页有对应的数字输入框，
  `game_config set` 也能改；事件队列容量在下次开盯屏时重建生效。
- **build 13**：配置页分成**画面 / 音频 / 记忆参数**三组；记忆参数由 `showMemorySettings` 开关控制，
  默认收起，打开后才显示那七个数值（这个开关本身也存进配置，重启后保持）。
- **build 14**：「变化时主动提醒」下面多了「使用自定义唤醒提示词」开关，打开后可填一段 ≤300 字的指令，
  替换默认的「先调 game_look 看画面、再一句话说重点」；留空或开关关闭时仍用默认。强制看图那套机制不变。
- **build 15**：最短提醒间隔允许 **0 / 留空**（= 不设间隔，每次变化都可能提醒），不再被强制填回 45；
  默认值仍是 45 秒，只在你没动过这个字段时生效。
- **build 16**：修「上一轮没有看图」误报——催看图的提示原本也会推进 `notifyAt`，把「有没有看图」的
  比较基准推到看图之后，于是每轮都判成没看图、连发催看。现在催看只更新限流用的 `notifyAt`，
  比较基准改用「最近一次带数据的提醒」`dataNoticeAt`。
- **build 17**：主动提醒不再堆积。发送前读 `agent.inbox`：已有本插件排队的提醒就先移除旧的，最多保留一条；
  队列总长 ≥4 时跳过并计数。`game_watch status` 新增「排队：本轮 N / 下一步 M（插件提醒 P）」与「已跳过」。
- **build 18**：唤醒消息可以直接**附带当前帧**（`wakeWithImage`，默认开）。走 `ctx.attachments.admitPromptContent`
  把 640 宽的 PNG 存成附件、和文字一起发出去，模型不用再调 `game_look`，省一次工具往返（约 1–2 秒）。
  附件服务不可用、帧读不到或图片被拒时自动退回纯文字。`game_watch status` 会显示附图能力与已发送条数。

参考项目的分析见 [REFERENCE-watch-along.md](REFERENCE-watch-along.md)。
- **build 20**：新增「宠物」后端（`petBackend` = off / dsh-pet / webhook）。方案 B：唤醒后 90 秒窗口内，
  该会话第一段 assistant 文本回显到宠物气泡（带最新一帧），而不是播报变化百分比。webhook 后端给自建
  Live2D 留了同一个 `say()` 契约。
- **build 22**：宠物只播报「有料」的回复——唤醒消息里自动加「值得说就以 🐟 开头」的规则，插件只把带标记的
  回复发进气泡（`petOnlyMarked`）；文本默认限 80 字并洗掉 Markdown；新增 `petSpeak`（默认开）让 dsh-pet
  用它的 TTS 念出来；`petWithFrame` 默认改为关。
- **build 23**：新增「吐槽模式」（`banterMode = lines`）。按台词节拍触发——每攒 2 句新台词、间隔够、队列不忙才吐槽一次，
  素材是最近 30 秒的台词；模型带 🐟 的回复走原有回显链路进宠物（气泡 + TTS）。配置页「宠物」组里有开关、间隔、取词窗口。
