# 肥鱼实况 · 细节

盯屏是陪玩功能的唯一入口：只能由玩家在左侧栏手动开关。开着的时候，插件给模型一双眼睛和一条带时间码的
事件流；关着的时候不抓屏、不转写、不唤醒，也不留后台进程。

> 本文在 2026-12-04 重写过一次：整理过程中一次编码转换把旧文档写坏了，内容按当前代码重述，
> 结构与旧版一致，数值以代码为准。

## 采集范围与窗口后端

`captureMode` 仍是两选一（`screen` / `window`）；窗口模式另有取帧后端 `windowCaptureBackend`。
配置页把两者合成三选一：**全屏 / 窗口区域 / 指定窗口（WGC）**。

| 界面选项 | 抓什么 | 配置 |
|---|---|---|
| 全屏 | 整个虚拟桌面（多显示器），不需要窗口名 | `captureMode: screen` |
| 窗口区域 | 一个窗口的桌面像素，按标题正则和/或进程名匹配；被别的窗口挡住就拍不到 | `captureMode: window` + `windowCaptureBackend: bitblt`（缺省） |
| 指定窗口（WGC） | 同一个窗口，但用 Windows Graphics Capture 按 HWND 向合成器取帧，被遮挡也能取到 | `captureMode: window` + `windowCaptureBackend: wgc` |

游戏建议用**无边框窗口**：独占全屏常常只能抓到黑屏，因为 BitBlt 复制的是屏幕像素。

WGC 是**第三种并列选项**，不改变前两种：旧配置（没有 `windowCaptureBackend`）按 `bitblt` 处理，
行为与以前完全一致。它由 `lib/wgc-capture.js`（探测/暂存）与 `lib/wgc-agent.js`（进程/协议）驱动：

- **为什么是 PowerShell**：本机实测，非 `powershell.exe` 宿主进程调用
  `IGraphicsCaptureItemInterop.CreateForWindow` 统一返回 `0x80070005`。所以扫描路径是
  `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File lib/native/wgc/wgc-capture.ps1
  -Hwnd <n> | -Title <t> -Proc <p> -Fps <n> -Dll <暂存 WgcPs.dll>`；`-Hwnd` 与 `-Title/-Proc`
  是二选一。`-Title` 是**正则**（IgnoreCase，单次匹配 250ms 超时；非法正则会以
  `invalid-title-regex` 报错并退出 3），`-Proc` 仍是进程名子串——与配置页的语义一致。
  `ready` 回报脚本实际绑定的 hwnd/pid/title/proc。
- **随插件打包**：`lib/native/wgc/wgc-capture.ps1` 与 `lib/native/wgc/WgcPs.dll` 由
  `_wgc_proto/wgcps/` 原样拷入（`package.json` 的 `lib` 会带上子目录）。工作区路径的程序集加载被拒
  （`0x80131515`），所以 `prepareWgcRuntime()` 先把 DLL 复制到
  `%LOCALAPPDATA%\dsh-game-companion\wgc\WgcPs.dll`（同尺寸幂等跳过、复制后校验大小、临时文件
  原子替换），再把暂存路径作为 `-Dll` 交给脚本；脚本自己还会复制到 `%TEMP%` 再 `Add-Type`。
- **探测**：脚本存在 + DLL 存在（插件目录或已暂存）+ Windows 10 1903（build 18362）以上才算可用，
  原因码区分 `script_missing` / `dll_missing` / `os_too_old` / `unsupported_platform`；组件缺失时
  配置页第三项保持禁用并显示原因，可选项与提交的字段仍只有前两种。
- **协议**：stdout JSONL 的 `ready` / `frame` / `captureStatus` / `status` / `error` 与 `{id, ev}`
  应答；stdin 是 `save` / `status` / `stop` 三条命令。帧、状态和保存应答都带 `backend:'wgc'` 与
  `sourceMode:'window'`；来源门禁（`lib/capture-provenance.js`）要求窗口样本的 backend 与本次盯屏一致，
  screen 模式不受影响。
- **变化检测（与 BitBlt 同语义）**：第二轮宿主在 frame 里补发 `grid`——真实的 24×14 网格，
  336 个 `[r,g,b]`（C# `Stats.Compute` 已把每格内像素平均成整数）。WgcAgent 用与 BitBlt
  `changedRatio()/rowCountsFromCells()` 相同的规则比较上一帧：任一通道差 >12 记该格变化，
  `diff` = 变化格占比，`rows` = 每行变化格数，`back` = 与两帧前的比值；首帧按 BitBlt 语义算
  「全变」（diff 1.0、rows 全 0、back 1.0）。因此 `overlay`（字幕带）/ `cut`（整屏换景）分类恢复；
  测试用「仅第 10 行两格变化→overlay」「336 格全变→cut」钉住。只有 frame 缺 `grid`（旧宿主或
  坏载荷）才退回 hash/mean 近似：同 hash = 无变化，否则用整帧均值差并以 0.05 兜底，`rows` 为 null。
- **尺寸对齐**：第二轮 `SavePng` 先按 ContentSize 裁掉表面右侧/底部的边框 padding，保存尺寸恒等于
  frame 的 `w/h`（实测记事本 604×458），所以 `captureRect`、台词带 `saveBand` 与保存图完全同一
  坐标系；之前的「表面比 content 大」补偿已删除，只留一条回归测试断言整帧保存与 band 裁切都按
  content 尺寸。
- **保存参数映射**：交付的 `SavePng` 只有在 `crop=true` 且带 `rect` 时才裁切，WgcAgent 对带
  `rect` 的调用自动置 `crop:true`（BitBlt 的语义是 rect 隐含裁切）；`autoCrop`（自动裁黑边）在
  交付宿主里没有实现，WGC 下暂时无效，这类帧按原样保存。
- **主链路**：`getAgent()` 按 `windowCaptureBackend` 选择 WgcAgent；`ensure()` 只暂存/检查，`start()`
  才 spawn 并等待 `ready` + 首个 `captureStatus`。停止时释放宿主进程；WGC 启动失败报
  `wgc_unavailable`，绝不回退 BitBlt；改后端会重启盯屏（captureSignature 已包含 backend）。
  宿主的 frame 每帧刷新 title/pid/proc，窗口改标题会像 BitBlt 一样触发来源重绑（视频标题记忆分区可用）。
  `window-minimized-or-hidden` / `no-frames-for-Nms` / `window-closed` 以 `captureStatus:blocked`
  交给现有 `noteCapture`：采样暂停、输入清空，恢复时的 `frames-resumed` 自动续上，不当作致命错误；
  窗口关闭或 stop 后宿主以 0 退出，watch 保持失败态直到玩家重新开关。
- **实测（2026-12-07，本机）**：
  - WgcAgent 直连记事本：`ready` 绑定 hwnd/pid/title/proc；2.5s 14 帧，每帧 `grid` 336 格、`rows` 14 行；
    首帧 diff=1（全变），之后画面不动时 diff=0；`save` 写出 **604×458** PNG（16,958 B，与 frame 尺寸一致），
    band 裁出 **604×160**（1,483 B），`stop` 正常退出。
  - 插件主链路（真实 `index.js` + 盯屏开关）：`engine=wgc`、`capture.status=ok/source=wgc`；
    2.5s 17 次采样、1 次变化（首帧全变）；`game_look` 返回 604×458 PNG（16,958 B）；关闭后 `idle`。
- **Windows OCR**（`ocrEngine: windows`）依赖 native `ocr` 命令，交付的协议里没有，WGC 下暂不可用；
  默认 rapidocr 用 `saveBand` 裁图，走宿主侧服务。

## 四个工具

| 工具 | 作用 |
|---|---|
| `game_look` | 立刻截一帧存 PNG，返回路径给 `read_image`。默认 **640 宽**（省一半图像 token），`hd:true` 用配置宽度；`frames:2–9` 返回最近几帧**带编号的拼图**，并逐格列 `cell NN | 时刻 | +Xs（相对第一格） | 变化 | 类型`，清单头给出**整段跨度**；`cell:"03"` 把那一格按台词区放大重发（`full:true` 整帧），读的是已存帧，不重新截屏。返回值顺带最近 10 秒的文字与语音。 |
| `game_watch` | **只有 `status`**。查看采样状态；启停由左侧栏开关决定，工具没有启停入口。 |
| `game_events` | 读时间线（画面变化 / 屏幕文字 / 语音），带时刻和共享 id；`lastSec` 问「刚才」，`sinceId` 续读，`wait` 长轮询默认 0；`outline:true` 换成 0 视觉 token 的文本地图。 |
| `game_config` | `status` 自检 Host 是否暴露配置命名空间并读当前值；`set` 写配置，作为配置页不可用时的兜底。 |

## 采样与变化检测

- 常驻 PowerShell agent（`lib/capture-agent.ps1`）在进程内做 GDI `BitBlt` + `GetDIBits`，
  入口声明 per-monitor DPI 感知，所以 150% 缩放下坐标和像素是同一把尺子。
- 默认 8fps 采样；每帧压成 **24×14 网格**（每格是区域平均色），只比较网格。
- 变化比例超过 `changeThreshold`（默认 0.03）**且**距上次事件超过 `minGapMs`（默认 3000ms）才处理，
  所以静止的菜单页零成本。
- 光有比例不够：agent 每帧顺带回报**逐行变化数**和「与两帧前的差异」，`lib/change-classify.js` 据此分四类
  （纯函数，`tests/change-classify.test.mjs` 钉住边界）：
  - `overlay`：变化基本落在台词区 → 字幕/提示/UI。**只记事件，不存帧、不唤醒**——文字本来就由 OCR 读；
  - `cut`：整屏替换，或在整屏高度上铺开 → 换镜，累加 `cuts`（`game_watch status` 可见）；
  - `partial`：场景内的运动（走路、开门、物品）。只有变化 ≥10% 才**唤醒**，更小的只进事件流；
  - `flash`：下一帧又回到两帧前的画面 → 白闪/菜单闪一下。撤销上一帧的事件标注和帧记录，
    拼图里不会混进白屏。
  这就是「字幕出现」不再被当成「画面变了」的原因：事件照记，唤醒只留给换镜和真正的场景事件。
- 窗口模式锁定一个窗口后只按句柄核对身份，复制前后各取一次客户区矩形；不检查前台或遮挡，也不因标题变化暂停。窗口被别的窗口盖住时，抓到的是覆盖后的屏幕像素。只有窗口消失、被替换或整块移出所有显示器时这一帧失败，采样循环继续重试。原生守卫不可用时，只有显式全屏盯屏才走慢速回退。

## 画面帧

- 磁盘：`%TEMP%\dsh-game-companion\frames`（可用 `outDir` 改），保留 `keepFrames` 张（默认 **60**），
  每次存帧后按修改时间淘汰最旧的。
- 内存：最近 60 条 `{path, at, ratio, change}`，拼图和提醒从这儿取。
- `game_look frames:6` → 取最近 6 张，交给 OCR 服务的 `/sheet` 拼成 2×3 / 3×2 网格 PNG，
  文件名 `frame-sheet-*.png`，因此会被同一个淘汰逻辑收走，不会堆积。
  - 每格烧上 `NN HH:MM:SS` 角标，和返回的 `cell NN | 时刻 | +Xs | 变化 | 类型` 清单一一对应，
    模型因此可以说「第三格」而不是「画面里有一张图」。
  - **相对时刻与整段跨度**（`lib/sheet-plan.js` 的 `sheetTimeline`）：每格的 `+Xs` 是从第一格起算的秒数，
    清单头写「共 N 格 · 整段跨度 X 秒 · 编号 1→N 为时间顺序」。时钟只说明「几点」，说明不了「隔多远」——
    九格连闪两秒和每五秒一格在纯时钟清单里长得一样。唤醒拼图同样带这段头；`game_look cell:"03"`
    放大时结果里也会写「第几格、相对第一格多少秒、整段跨度多少」。
  - 长边压到 **1500px**（每格约 500px），因为宿主还会把大图再缩一次；那一次缩小正是以前角标糊掉的原因。
    缩小时用 `INTER_AREA`，放大用 `INTER_CUBIC`——中文小字在最近邻缩放下会碎成色块。
  - `game_look cell:"03"` 走 `/zoom`：从**已存帧**裁出台词区（`ocrBandRect` 或上下比例）并放大到 1400px 长边，
    所以隔几秒再问「那一格」仍然拿到那一刻，而不是玩家已经翻页的画面。
  - **清晰度是算出来的，不是猜的**（`lib/legibility.js`）：用 PNG 头里的帧尺寸 + 列数 + 台词区比例，
    算出这一格里的台词大约多少像素高。低于 11px 就认为读不清，工具结果直接写
    「⚠ 每格台词只剩约 9px 高，多半读不清：要文字就用 cell 放大那一格」，清单里每格也多一个 `| zoom` 标记。
    放大回来同样量一次：裁出来的图不够高就直说，避免「放大了但其实还是糊的」。

## 文字（OCR）

- 引擎：`rapidocr`（自己装的 Python venv，127.0.0.1:8765，见 [INSTALL.md](INSTALL.md)）或 `windows`（系统 OCR，零安装），
  也可以 `off`。
- 只读**对话框区域**，尺寸可配：`ocrBandTop`/`ocrBandBottom`（默认 0.55–0.90，正好避开浏览器播放器
  控件条），或直接用 `ocrBandRect: 'x,y,w,h'` 指定像素矩形（优先级更高）。整屏识别会把标题栏、按钮、
  侧边栏一起读进来，第一轮就是这些「字草 / 字莫 / 倍速字幕1」混进了字幕事件。
- 保存帧也可以裁剪：`captureRect: 'x,y,w,h'`（相对捕获窗口），用来把整帧裁到视频区域——
  页面的侧边栏和悬浮的桌宠面板就不会进画面，模型也就不会把自己的气泡当成游戏文字读回来。
  四段都 ≤1 时按比例理解（`0.078,0.329,0.442,0.421`），窗口缩放/换 DPI 屏都不会失效；
  像素值则按首次量到的尺寸锚定，窗口变了自动按比例缩放（不再停用），见下文「captureRect 跟窗口走」。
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
| `motion` | 采样器 | 变化比例 + `change`（`cut` / `partial` / `overlay` / `flash`）+ `cuts` 累计 |
| `ocr` | OCR 管线 | 一行文字 + 命中次数 |
| `speech` | ASR | 一条转写 |

- id 单调递增，容量 500 条，清空不归零（游标因此一直有效）。
- `read({sinceId})` 续读；落后到已被淘汰时返回 `staleSince`，安静时返回 `quiet`，不让人猜。
- `read({lastSec})` 只看最近 N 秒；不传游标时给**最近**的一批，而不是半小时前那批。
- `wait({waitMs})` 长轮询，超时不算错误。
- 外部入口：`GET /dsh-game-companion/events?sinceId=&lastSec=&wait=`（仅回环）。
  读时间线不要求开关是开的，关掉之后仍可回看。

## 文本地图（0 视觉 token）

`game_events outline:true` 不读画面、不花钱，把最近 N 秒（默认 600）折成等长窗口，一行一个：

```text
12:00:10~12:00:25 ▂▁▁▃▅█▁▁ cuts=2 字=18 话=4 换场+对话 ← 推荐（约 105s 前）
12:00:25~12:00:40 ▁▁▁▁▁▁▁▁ cuts=0 字=0 话=0 安静
```

- 八格条是窗口内八个等分格的活跃度：一个字符 = 一段，所以看得出「戏在哪半段」。
- 分数：换镜 ×2.5 > 对话（最多 5）> 字幕字数（最多 1.5）> 场景内运动（最多 1）。
  一次换镜必须压过一墙字幕，否则地图会把模型送到最吵的那段而不是最要紧的那段。
- `← 推荐` 取分数最高的 3 个窗口，并给「约 N 秒前」——`lastSec` 是从现在算的，
  地图只有钟点，这个换算省掉模型自己数时间。
- 空会话（还没采到东西）返回空数组并标 `quiet`，不编造窗口。

代码在 `lib/outline.js`（纯函数，`tests/outline.test.mjs` 钉住窗口划分和推荐顺序）。

## 音频与语音

- 音频通道：WASAPI 环路（系统输出）或麦克风，只产出粗粒度标签——响度、低频占比、BPM、沉默。
  用来判断「紧张 / 平静 / 安静 / 在铺垫」，不做语音识别。
- **静音判定**（`asrVad`）：默认 `auto` → 装了 `silero_vad_v4.onnx` 就用 Silero，否则退回能量阈值。
  差别不是精度而是**对错**：能量阈值把 BGM 和轰鸣当成语音送进 Whisper，Whisper 会凭空写台词
  （本机实测：2 秒白噪声换回一句带英文字幕水印的假字幕）。退回能量阈值时 `game_speech status` 会写明原因。
- 语音转写：按 `asrEngine` 三选一——`faster-whisper` 本地（默认 large-v3-turbo）、任意 OpenAI 兼容
  `/audio/transcriptions`、或 `dsh-speech`（用 DSH 官方「语音输入」bundle 的本地 SenseVoice）。
  按静音切句，模型加载在第一个请求时发生。本机实测 CUDA/int8_float16 约 0.6 倍实时，CPU 约 9 倍慢于实时。
  - `dsh-speech` 的前提是启用官方 `@deepseek-ai/dsh-experimental-voice-input-bundle`（实验功能）并下载
    约 239 MB 模型；它零 Python、零 GPU，但**不翻译**（日语填 `ja`、拿不准填 `auto`）、无热词、无置信度，
    且与 DSH 语音输入共用一个串行 worker。插件通过 Host 的 `ctx.speechToText` 逐句调用：
    音频侧车在 `dsh-speech` 模式下只切句、打标签、把 16 kHz PCM16 WAV 放进 `/asr/segments` 等待 Host 取走。
- **编造过滤**（`asrArtifactFilter`）：转写结果先过一遍三条判据——已知水印句式、同一片段重复循环、
  超过 10 字/秒的不可能语速。命中就丢弃并计数，**不写进时间线、不进记忆**。
- **听觉标签**（`asrTags`，SenseVoice int8 ONNX，CPU 约 0.3 s/句）：
  - `emotion`：happy / sad / angry / fear / surprise / neutral / unknown
  - `event`：speech / laughter / cry / applause / bgm / speech_noise
  - `style`：喊 / 低声 / 轻声 / 发抖 / 平静 —— **相对**上一段语音的中位音量判断，
    不是绝对分贝；会话第一句没有基线，只敢说「低声」，不敢说「喊」
  - 少于 1 秒的片段一律 `unknown`：200ms 的「啊」判断不了害怕还是惊讶
- **声音事件**（`asrSounds`，CED mini AudioSet，CPU 约 0.02 s/1.5 秒窗）：
  敲门、脚步、警报、玻璃碎、心跳、雷声、动物叫……只报「值得进时间线」的类别（一张关键词表），
  同一个声音 8 秒内只报一次。事件在时间线里是独立的 `sound` 类，唤醒提示里出现为「响声：Knock」。
- 字幕融合：同一时间窗里 OCR 和 ASR 描述同一句时，用 OCR 的精确文字，ASR 原文留作对照；
  语气标签跟着合并后的那条走。
- 热词：`asrHotwords`（逗号分隔）作为 `initial_prompt` / `hotwords` 交给 faster-whisper，专有名词
  （松崎小百合 → 宋奇/冲击 这类）会明显好一些；同一份词表也用来做「人物首次出现自动记忆」。
- **按视频热词**：`asrHotwordsByVideo` 开启后，热词保存在当前记忆空间的 `hotwords.txt`，可用
  `game_memory action=hotwords` 查看或修改；切换视频时自动加载对应热词。
- **低置信度转写**：faster-whisper 返回段级平均概率，HTTP 接口有 `confidence` 时也会带入；低于
  `asrMinConfidence`（默认 0.55）的句子标记为「低置信度」，只进上下文，不进事实、线索或自动人物记忆。
- 落盘：每条转写追加到 `<插件或 outDir>/logs/speech-YYYY-MM-DD.jsonl`
  （`t / text / id / durSec / emotion / style / soundTags`），复盘工具因此可以离线回放和标注。

## 盯屏开关（唯一入口）

左侧栏「盯屏 开 / 关」，点一下切换，每 2 秒刷新状态。

- **开**：按当前配置启动窗口或全屏采样、变化存帧与 OCR。锁定的窗口不需要在前台，也不怕被覆盖，标题变化同样不会让它停；只有窗口不可读时这一帧失败并自动重试。侧栏只有「开 / 关」两个状态。在「声音与转写」设置游戏、桌面或玩家音频。游戏通道必须选择隔离输入并确认才能作为目标素材；桌面/玩家不作为剧情来源，远端转写需逐路授权。见[三通道音频](AUDIO-CHANNELS.md)。
- **关**：停止采样、音频、转写，收掉两个 sidecar 进程，清掉临时对话带文件，并停止主动提醒。
- 关闭状态下 `game_look`、`game_audio start`、`game_speech start` 一律拒绝执行；`game_watch` 没有启停动作。
- 开关状态不持久化：插件重载后回到关闭，避免意外持续采集。
- 插件加载时**不会**因为配置里填了音频源就自动开始采集；配置改动也只在开着的时候跟随。

## 主动提醒

默认关闭（`autoNotify=false`），打开后：

- 最小间隔 `notifyMinGapMs`（默认 45 秒，**0 或留空 = 不设间隔**），每 10 分钟最多 `notifyMaxPer10Min` 条
  （`notifyUnlimited` 关掉条数上限，实时模式用）。
- 消息**只发一句指令**：变化摘要 + 最近的语音台词 + 一句对话提示，不复述事件——事件已经在时间线里。
- **语音进唤醒**：`wakeSpeechSec`（默认 15 秒）/ `wakeSpeechLines`（默认 4 句）把最近的转写拼进唤醒，
  并与同窗 OCR 字幕做融合校正（OCR 有精确名字时就采用 OCR 的文字）。视觉小说的大量信息在配音里，
  只给 OCR 时模型会对着一句台词回「无」。
- **一句话契约**：内置提示词按搭子/解说员预设自限长度，并允许角色名、“你”或“他/她”自然指代；`wakeMaxChars`（默认 120）
  只在发宠物前做最后硬裁，`「无」`必须整条（带说明的会被归一成「无」）。
- **窗口锁定**：`lockWindow` 默认开——第一次匹配成功就锁住 HWND，之后只按句柄/进程核对目标，标题变了也不重新匹配
  （避免 msedge 多窗口时抓到 DSH 自己的窗口）。`maskWindows` 可把指定窗口涂黑（默认关）。
- **`captureRect` 跟窗口走**：窗口移动本身不用管——采样每帧重读客户区矩形。只有裁剪的坐标系需要跟着变：
  - **比例值**（`0.078,0.329,0.442,0.421`，四段都 ≤1 且 x+w、y+h ≤1）：每帧按当前捕获尺寸换算，
    缩放、换 DPI 屏都不会失效，也不需要锚点。
  - **像素值**（`100,250,566,320`）：记住首次使用时的捕获尺寸（物理像素）作为锚点，之后每帧比对；
    尺寸变了（容差 4px）就按新旧比例缩放同一个矩形，并在 `decisions-*.jsonl` 里记一条 `capture-rect`
    的 `rescaled`（每次尺寸变化只记一条）。锚点始终保留为「量的那一刻」，配置里的数字不用改，
    多次调用不会累积误差。
  - 只有缩放后小于 8×8 像素、或矩形本来就超出窗口时才**停用裁剪、改用整帧**，并在 `game_watch status`
    里打一行说明。编辑裁剪配置会重新锚定。
- **自动跟踪播放器**：窗口模式可开启 `autoVideoBox`。采样器按 `videoBoxIntervalSec`（默认 10 秒）检查低分辨率颜色网格，
  连续两次识别到同一候选区域后应用新裁剪。同一目标检测未命中时沿用最后确认的裁剪，切换目标后重新识别。
  `game_watch status` 显示当前裁剪，决策日志记录 `video-box` 的 `locked` 和 `relocated`。
  检测依赖播放器与页面背景的对比度。显式指定的字幕或线索矩形优先。
- **忙时合并**：发之前先读目标会话的 `agent.inbox`（`nextTurn` / `nextStep`）。队列里有本插件的旧提醒时，把它们
  的开头并进新消息（`（刚才还提到：…）`）再删掉旧条目；队列总长 ≥4 条时不再丢弃，而是把唤醒合进一条 pending
  （`wakeMergeWhileBusy`，默认开），等队列排空后补发（日志 `wake-merge` / `wake-merge-sent`，超过 3 分钟才记
  为 `wake-drop`）。`game_watch status` 会显示当前排队数。
- **文本/台词唤醒**（`textWakeEnabled`，默认开）：画面不变、但字幕/线索/语音里出现了值得说的内容时，从**已经读到**
  的文本算 0–100 分（结构化线索、序列行、叙事线索、剧情词、疑问句、长句），≥ `textWakeMinScore`（45）才唤醒一次。
  独立节奏 `textWakeGapSec`（30 秒）与 `textWakeMaxPer10Min`（6 条），画面唤醒后静默 `textWakeStaticSec`（20 秒），
  同一句按 `textWakeDedupeSec` 去重；`textWakeKinds` 可选 ocr / clue / asr。它只读文本、不额外截图，因此对
  「采集没落帧」的时段同样有效；`puzzleWakePolicy` 的 passive/quiet 同样作用于这条通道（`text-wake` 在公告梯级里
  等同 wake）。
- **静默整理**（`silentReviewEnabled`，默认关，实验）：与上面的唤醒是两条路。它在「新线索出现、一段对话停下 4 秒、
  换镜后 3 秒且前一段有至少 2 条台词、已送达 3 次搭子回复」时发起一次**独立的后台模型调用**，不走会话回合、
  不推桌宠、不播 TTS。输入只有最近 45 秒的文字（OCR / 线索扫描 / ASR）、最多 2 条本地小 VLM 描述和上一份笔记；
  输出严格为一行 JSON：最多 3 条线索（区分「事实/待确认」）+ 2 条回复复盘，引用给定的证据 ID。笔记只在本场有效，
  下一次画面唤醒或文本唤醒把它以 `【场内短笔记】` 放在最前面，并注明「以这次的画面和台词为准」。
  限流固定在代码里（30 秒冷却、每 10 分钟 6 次、5 秒超时、320 输出 token、单飞）；会话忙、玩家刚提问/说话、
  前台唤醒在发时会让路或取消。模型路由取陪看会话当前的 provider/model，取不到再用 Host 默认模型，都没有就跳过。
  每次尝试写一条 `silent-review` 决策日志（原因、条数、耗时、token、跳过/失败原因），不复制原文；因为不改会话历史，
  这轮调用**不**会出现在聊天气泡里。
- **慢变化**（`changeDrift`，默认开）：与 3–5 秒（`changeDriftSec`，默认 4）前的网格基线比较，补发「渐变」事件，
  黑场渐亮/渐暗、缓慢推镜不再被逐帧阈值吃掉（窗口采集后端支持；全屏 tick 路径没有网格基线）。
- 上一轮唤醒后模型没调用过任何工具 → 这一轮**扣住数据**，只发「先看图」；连续 5 次无回应就停止唤醒。
- DSH 自己的界面重绘和小于 2% 的细微变化不会触发提醒。

## 配置字段

```yaml
- id: game-companion
  config:
    captureMode: screen        # screen | window
    windowCaptureBackend: bitblt  # 窗口模式取帧后端：bitblt（GDI，缺省）| wgc（内置 PowerShell 宿主脚本 + WgcPs.dll）
    windowTitle: ''
    processName: ''
    interpreterHint: ''        # 让模型用某种称呼叫玩家
    maxWidth: 1280             # 保存/高清帧的最长边
    keepFrames: 60             # 磁盘保留帧数（1–4500；4500 帧≈5 小时）
    frameHistory: 60           # 内存帧记录数，拼图从这里取（2–4500）
    eventCapacity: 500         # 事件队列容量（50–9000），下次开盯屏生效
    keepTextEvents: 200        # 文字事件条数（20–3000）
    retentionPreset: custom    # 保留档位：15m | 30m | 60m | custom（档位优先于上面四个数值；用途是「往回查多久」，不是记性）
    keepOcrBands: 6            # 对话带缓冲张数（2–12）
    ocrBatchSize: 3            # 一次 OCR 拼几帧（1–6）
    muteAfter: 3               # 重复几次后静音（2–20）
    showMemorySettings: false  # 配置页「缓存与保留」那一组的展开开关
    intervalMs: 1500           # 回退采样间隔
    fps: 8                     # 原生采样帧率（1–20）
    autoCrop: true             # 自动裁掉黑边/桌面留白
    ocrEngine: rapidocr        # rapidocr | windows | off
    ocrServicePort: 8765
    audioSource: ''            # '' | loopback | default | input:<n>
    audioServicePort: 8766
    asrEngine: ''              # '' | faster-whisper | http-api | dsh-speech
    asrModel: ''
    asrDevice: cuda
    asrComputeType: int8_float16
    asrLanguage: zh
    asrApiUrl: ''
    asrApiKeyEnv: ''
    asrVadThreshold: -42
    asrHotwords: ''            # 逗号分隔的专有名词（ASR 提示 + 人物自动记忆）
    asrHotwordsByVideo: false  # 热词保存在当前视频/游戏空间
    asrMinConfidence: 0.55     # 低于此值的转写只作上下文
    ocrBandTop: 0.55           # OCR 对话带：上边界（捕获高度的比例）
    ocrBandBottom: 0.90        # OCR 对话带：下边界
    ocrBandRect: ''            # 'x,y,w,h' 像素矩形，优先于上面两个分数
    captureRect: ''            # 'x,y,w,h' 保存帧裁剪（视频区域）；比例写法如 0.078,0.329,0.442,0.421
    maskWindows: ''            # 逗号分隔的进程/标题，帧内涂黑；默认关（桌宠面板大部分透明，整窗涂黑会吃掉画面）
    lockWindow: true           # 锁定窗口句柄，不再逐帧重新匹配
    wakeSpeechSec: 15          # 唤醒里带多少秒的语音
    wakeSpeechLines: 4         # 唤醒里带最近几句语音
    wakeMaxChars: 120          # 一条播报的最后硬上限；内置提示词仍会要求更短
    memoryAutoCharacter: false # 名字首次出现自动建人物档（默认关；只认 asrHotwords 里声明的名字，出现两次才记）
    autoNotify: false
    wakeWithImage: true        # 唤醒消息里直接附带当前帧
    petBackend: off            # off | dsh-pet | webhook | standalone | fish-withu
    standalonePort: 17890      # 独立桌宠端口（127.0.0.1）
    standaloneToken: ''        # 配对令牌；空 = 读 %LOCALAPPDATA%\\dsh-standalone-pet\\config.json
    petEndpoint: ''            # 留空自动用本机端口
    petName: main              # dsh-pet 的宠物 id
    petDurationMs: 8000        # 宠物气泡停留时长
    petWithFrame: true         # 气泡里带当前画面
    wakePromptPreset: ''       # buddy | narrator | custom；空值兼容旧 useCustomWakePrompt
    useCustomWakePrompt: false # 旧配置开关；新配置优先用 wakePromptPreset
    wakePrompt: ''             # 自定义提示词（≤1200 字），留空回落到搭子预设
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
| **声音与转写** | 游戏、桌面、玩家三个音频通道，逐路设置设备与远端转写授权；电平表、**语音转写（ASR）开关及引擎** |
| **缓存与保留** | 保留时长档位（15 / 30 / 60 分钟 / 自定义）+ 预估磁盘占用；选「自定义」才展开磁盘保留帧数、拼图取帧上限、事件队列容量、文字事件条数 |

OCR / ASR 是开关 + 卡片的结构：开关关掉时只留一行，卡片里的引擎、语言、批大小等参数一起收起；
OCR 那三个调参项（一次读几帧、对话带缓冲、重复静音阈值）已经移进 OCR 卡片，不再挤在缓存与保留里。

## 宠物广播（build 20）

陪看的一句话可以交给 DSH 外的窗口显示。后端是一个可替换的接口（`lib/pet-backend.js`），
目前五种，配置项 `petBackend` 选：

| 后端 | 做什么 |
|---|---|
| `off` | 不发送（默认） |
| `dsh-pet` | `POST http://127.0.0.1:<当前端口>/dsh-pet-7340/broadcast?pet=<名字>&surface=any`，气泡里带文字、可选图片、停留时长 |
| `webhook` | `POST <petEndpoint>`，JSON `{ text, imageUrl?, durationMs?, source, kind }`，留给自建 Live2D 或任何能收 JSON 的窗口 |
| `standalone` | 独立桌面宠物 `standalone-pet`：`POST /v1/messages`，并消费 `/v1/status`、`/v1/events` 做连接状态与回声时序 |
| `fish-withu` | 鱼你一起 `dsh-fish-withu`：同一 Host 进程里的 Cordis 服务 `fishWithU`，直接 `say(text, { interrupt })`，无端口、无令牌、无 HTTP |

### 独立桌宠（`standalone`）

应用默认 `127.0.0.1:17890`，只接受 Bearer 配对令牌（48 位十六进制）。配置项：

| 字段 | 默认 | 说明 |
|---|---|---|
| `standalonePort` | 17890 | 应用端口；应用配置改过 port 时同步修改 |
| `standaloneToken` | `''` | 配对令牌。留空时由插件读取 `%LOCALAPPDATA%\dsh-standalone-pet\config.json` 的 `token`；读不到就报「未配对（token-missing）」并**不发送**，不会盲发 |

协议要点（以应用 `HttpServer.cs` 为准）：

- `GET /v1/status` 免鉴权，返回嵌套结构（`protocol` / `app` / `instance` / `server` / `state` /
  `playback` / `capabilities`）。连接状态按 `protocol.name==='dsh-pet-protocol'`、
  `protocol.minVersion<=1`、`instance.readyAt>0`、`server.running` 判断；`/v1/events` 的 401
  单独标成「令牌错误」，协议不匹配标成「协议不兼容」，连接被拒标成「未启动」，应用可达但
  `readyAt` 为 0 时标成「启动中」。
- `POST /v1/messages` 必填 `messageId/streamId/generation/text`，可选
  `kind/priority/speak/emotion/startBy/expiresAt`。`kind` 只接受
  `comment|hint|system|test|alert|narrative`（传别的值 400）：自动陪看→`comment`、解谜→`hint`、
  系统/连接类→`system`、测试气泡→`test`、警示→`alert`、剧情/记忆→`narrative`；未知内部值
  一律降级为 `comment`，不会把非法 kind 发出去。`priority` 50（自动）/ 80（提示）由应用侧排队，
  插件只在段边界发送，不打断正在播放的段。
- 错误码：401 未授权、409（`duplicate-conflict` / `stale-generation` / `stale-seq` / queue-full）、
  410 过期、413 超长。发送默认 **1.5s 超时**，超时/失败不会阻塞气泡链路，也不影响陪看；
  结果按五类记进 `logs/decisions-*.jsonl` 的 `pet-delivery`（见下节「投递结果与端点退避」）。
- 生命周期集中在一处（`STANDALONE_LIFETIMES`）：普通陪看 `startBy 8s / expiresAt 20s`、
  解谜提示 `15s / 45s`、唤醒回复 `12s / 30s`；测试气泡只带 15s 过期。
- **流代次与租约**：插件每 1s 用 `POST /v1/streams/dsh-game-companion/state` 续约（`leaseMs=3000`，
  `seq` 严格递增）；停盯屏、切后端、换采集来源时 **升代并显式 cancel**（不依赖租约超时），
  新消息使用新代次；若应用回 409 `stale-generation`，插件采纳应用返回的当前代次重试一次。
- **回声**：POST 成功只代表入队。插件用 `/v1/events` 等 `bubbleShown`（最长 3s）作为 self-echo 的
  登记时刻；`speechStarted` 只决定这条登记的 `spoken` 标记（ASR 回声需要），不重复登记同一条消息。
  事件拉取失败/超时/未显示时降级为「发送时刻登记」并记 `pet-echo` 决策日志（`mode=fallback`），
  不把降级时间伪装成显示时间；请求了语音但没收到 `speechStarted` 时不登记 spoken，避免静音/跳过
  的 TTS 让 ASR 过滤器误吞真实台词。
- 设置页：五选一「关闭 / dsh-pet 桌宠 / 鱼你一起（dsh-fish-withu）/ Webhook（自建）/ 独立桌宠（standalone-pet）」；选中独立
  桌宠后显示端口、配对令牌、连接状态与「测试气泡」按钮。状态与测试气泡经 Host 的两个回环路由
  `/dsh-game-companion/pet-standalone/status|test` 代理（浏览器不能直连应用），**不要求盯屏开启**。
- 插件**不调用** `/v1/control`；静音/跳过只走应用托盘。
- **本机联调（2026-12-07）**：启动 `standalone-pet/dist/Pet.exe`（默认配置，令牌从应用 config.json 读取）后，
  后端直发一条消息：`/v1/status` 返回 `connected`（`readyAt` 有值、`protocol=dsh-pet-protocol`），
  `POST /v1/messages` 返回 `playing`，`/v1/events` 收到该 messageId 的 `bubbleShown`，回声按
  `bubbleShown` 时刻登记一次；该次启动 `speechAvailable=false`、事件为 `speechSkipped`，所以登记为
  非 spoken（没有假装收到 `speechStarted`）。错误路径：错误令牌返回 401 且不发送，离线端口 2ms
  内返回 `ECONNREFUSED`，都不阻塞调用方。

### 鱼你一起（`fish-withu`）

`dsh-fish-withu`（「鱼你一起」）也是 DSH 插件，和本插件跑在**同一个 Host 进程**里，所以这一档
不走 HTTP：它 `apply()` 时用 `ctx.provide('fishWithU', …)` 注册服务，本插件每次发送时
`ctx.get('fishWithU')` 现取（没装/没启用就是 `null`），再调用 `say(text, { interrupt })`。

| 情况 | 结果 |
|---|---|
| 服务存在、页面已连接 | `{ ok: true, chunks }`，气泡按它自己的 `bubbleMaxChars` 拆分排队 |
| 服务存在、窗口没开 | `say()` 会先拉起窗口（和 `/desktop-pet <文字>` 一样），最多等 12s；页面没连上则抛「桌宠页面未连接」，记 `not-connected` 软失败 |
| 插件没装/没启用 | `{ ok: false, code: 'not-loaded', softFail: true }`，记 `fish-withu 未加载`，不会伪装成网络故障 |
| 气泡被拒 | `{ ok: false, code: 'not-shown' }` |

- **不用配端口和令牌**：`petEndpoint`、`petName`、`standalonePort`、`standaloneToken` 这一档全部忽略；
  退避表按固定键 `fish-withu@local` 记（`lib/delivery-outcome.js`），不参与独立桌宠的 1s 租约和 2s 健康探测。
- **语音**：`petSpeak` 不影响它——声音由鱼你一起自己的「声音」设置决定；但她接受**逐行情绪参数**，
  所以脚本层会按标签传 `emotion`（见下节）。
- 设置页选中这一档后显示「脚本 / 语气词 / 连接与测试」：脚本与语气词是她的专用开关，连接与测试
  （已连接 / 启动中 / 未启动 / 未加载 + 测试气泡）经 `/dsh-game-companion/pet-fish-withu/status|test`
  代理，同样**不要求盯屏开启**。
- **本机联调（2026-12-09）**：在 desktop profile 里启用 `dsh-fish-withu` 后，
  `GET /dsh-game-companion/pet-fish-withu/status` 返回 `{"ok":true,"state":"connected","loaded":true,"running":true,"ready":true}`；
  `POST …/test` 返回 `{"ok":true,"shown":true,"chunks":1}`，宠物窗口当场出现「鱼你一起连接正常」。

#### 脚本层（`fishWithUScript` / `fishWithUTone`）

鱼你一起的公开语言是「`emotion` 参数 + 正文里的 `〔身体指令〕` / `(语气词)` / `<#停顿#>`」；
六个尾标签在她那边什么都不是，所以在 `deliverPetLine` 里加了一层翻译（`lib/fish-withu-script.js`，纯函数）：

| 标签 | `emotion` | 指令 | 语气词（开关打开时） |
|---|---|---|---|
| 吓 | `surprised` | `〔＞＜〕` | `(喘气)` |
| 困 | `calm` | `〔闭眼〕` | `(叹气)` |
| 吃 | `happy` | `〔微笑〕` | — |
| 乐 | `happy` | `〔得意〕` | `(轻笑)` |
| 尬 | **不发** | `〔冷汗〕` | `(清嗓子)` |
| 疑 | **不发** | `〔圈圈眼〕` | — |
| 🧩 谜题 | — | `〔眼镜 竖食指〕` | — |
| 事实句 | — | — | — |

四条实现规则：

1. **只发她认识的七个情绪词**。`puzzled` / `curious` 不在她的枚举里，硬发会让音色不支持时整条语音失败，
   所以这两档只演不说话。
2. **指令算字数**：她的 `bubbleMaxChars`（默认 26，从 `status().config.bubbleMaxChars` 现取）把
   `〔…〕` 也数进去。陪看句在 shaping 前就把指令长度扣掉（`fishWithuLineLimit`），所以一条仍是
   一条气泡；谜题句故意不扣——宁可让她把提示拆成两条气泡，也不切掉线索。
3. **只给第一条气泡加指令**。`petSaySequence` 给后续分段打 `scriptFirst: false`，避免一句回复里
   重复演同一个动作；惊吓短句也走这里（`anim` 条件已放宽到 fish-withu）。
4. **`<#停顿#>` 不做**：`cleanPetText` 会删掉 `#` 和 `>`，停顿只能绕过清洗在最后一刻拼；一条气泡
   只有 26 字，且多段之间本来就有发送间隔。

每次翻译写一条 `kind: fish-withu-script` 决策日志（`cue` / `tone` / `emotion` / `dropped` / `chars`），
`dropped` 取 `''`（全用上）、`budget`（指令放不下）、`fact`、`segment`、`disabled`、`empty`。
开关关掉时整条路径退化为「纯文字 + 不发情绪」；测试气泡不带标签，所以始终只说话。

**触发方式（方案 B）**：不是播报机械摘要，而是**回显模型自己那句回复**。机制是监听宿主的
`session/event`：一次唤醒打开 90 秒窗口，窗口内该会话的第一段 `assistant/message` 文本会被发给宠物；
普通聊天回复不在窗口内，不会被镜像。

三道闸门决定“说不说、说什么”：

| 开关 | 默认 | 作用 |
|---|---|---|
| `petOnlyMarked` | 开 | 「只播有料」只播带鱼标记的自动陪看回复；「无话不谈」也播无标记的回复。开头的鱼标记不会显示或朗读，「无」仍保持安静。 |
| `petMaxChars` | 120 | 气泡最长多少字，超出按句子断点裁；Markdown（代码块/加粗/链接）先洗掉 |
| `petSpeak` | 开 | 让桌宠用自己的语音通道把这句话读出来（dsh-pet / 独立桌宠传 `speak: true`；鱼你一起按它自己的声音设置念） |

`petWithFrame` 默认**关**：玩家本来就看着那一帧，气泡再贴图只是重复；需要时再开。

配套细节：

- `petWithFrame`（默认开）会把最新一帧作为图片一起发过去，图片由本插件新增的
  `GET /dsh-game-companion/frame.png` 提供（仅回环）。
- `petName` 默认 `main`，`petDurationMs` 默认 8000ms。
- 发送失败**静默**：不影响陪看，但不再是黑箱——`game_watch status` 的宠物块会显示五类计数与端点退避剩余时间。

要接自建的 Live2D 窗口，两种做法：把 `petBackend` 设为 `webhook` 并填地址；或者在
`createPetBackend` 里加一个分支实现同一个 `say({ text, imageUrl, durationMs, meta })` 契约。

### 投递结果与端点退避（build 57）

`dsh-pet` 的 `/broadcast` 成功和失败都回 HTTP 200，靠 body 的 `ok` 区分；只看 `response.ok` 会把
「限流/拒绝」当成「已送达」。所以每次投递都由 `lib/delivery-outcome.js` 归成五类：

| 结果 | 什么时候 | 计退避 | 日志 status |
|---|---|---|---|
| `OK` | `ok:true`（含 standalone 的 `accepted`） | 清零 | `accepted` |
| `SKIP` | 没发/发不了：`off`、空文本、`token-missing`、`no endpoint`、退避期内主动跳过 | 否 | `skipped` / `backoff-skip` |
| `SOFT-FAIL` | HTTP 2xx 但 body `ok:false` / `accepted:false`（软拒绝） | 是 | `soft-fail` |
| `THROTTLE` | HTTP 429 或 5xx（限流/过载） | 是 | `throttled` |
| `FAIL` | 401/409/410/413、超时、`ECONNREFUSED` 等硬失败 | 是 | `failed` |

- **端点级退避**：失败按 `30s × 2^(n-1)`、上限 **5 分钟**（`lib/delivery-outcome.js` 的
  `DELIVERY_BACKOFF_BASE_MS` / `DELIVERY_BACKOFF_MAX_MS`），只压住**这个端点**——关掉的独立桌宠
  不会连带静音玩家同时配置的 webhook。成功一次即清零。
- **日志字段**：`kind=pet-delivery` 的条目在原有 `status/chars/segmentSeq` 之外带
  `outcome / code / endpoint / httpStatus`；失败再加 `attempt / backoffMs / retryAt`。
  `endpoint` 是脱敏后的键（webhook 地址去掉 userinfo/query/hash，避免令牌进日志）。
- **状态面**：`game_watch status` 的 `pet.delivery` 给 `{ endpoint, counts: {OK,SKIP,SOFT-FAIL,THROTTLE,FAIL}, backoffMs?, attempts? }`；
  配置页（`watchState`）同源。复盘时先数 `SOFT-FAIL`/`THROTTLE`，再看 `backoff-skip`，
  就能把「桌宠没说话」拆成「模型没生成」和「投递失败」两种。
- 退避只挡下一次发送，不在本轮阻塞重试：气泡本身 20–45 秒就过期，等一轮退避再发已经是旧台词。

### 在线状态与离线暂存（build 58）

探活从"谁需要谁探"收成一份缓存：`lib/pet-health.js` 的状态机持有唯一答案，采样 tick 只读、从不等待。

- **轻探活**：只发一次 `GET /v1/status`（免鉴权、**1s 超时**、不读 app 配置、不探 `/v1/events` 鉴权）。
  定时器 **2 秒**一次，`unref`、入 `loopTimers`，只挂在 standalone + 盯屏开启期间。判定沿用 app 自己的词汇：
  `connected / starting / not-running / token-error / protocol-mismatch / error`。
- **缓存规则是不对称的**：只有 `connected` 值得按 TTL（2 秒）复用；离线/未知每次探活都重探——
  恢复检测不能被 TTL 挡住。`staleMs`（10 秒）之后 `peek().stale=true`，投递路径不再据此拦截。
- **单飞**：租约、投递、配置页同时要答案时只发一个请求；`force`（配置页刷新）也只合并进在途探活。
- **免费观测**：每秒的租约续约、每句投递、状态页的结果都通过 `noteResult()` 折进同一份缓存，不额外发请求。
  任一 HTTP 应答（含 409/413/429）都证明"进程在"，只有网络类错误（`ECONNREFUSED`/`timeout`…）判离线。
- **离线期间**：投递不再打端点，改为**单槽暂存最新一句**（`createOfflineHold`，新覆盖旧、只有 1 条），
  决策日志记 `pet-delivery offline-hold`（`outcome=SKIP`，不计退避周期），更早的被覆盖（日志带 `overwritten:1`）。
- **恢复钩子**：状态翻回 `connected` 时（`kind=pet-health` 一条，带 `from/to/detail/afterMs`）依次做三件事——
  清掉该端点的投递退避（否则 app 重启 3 秒后还要再静默最多 30 秒）、立即续约一次租约、
  把暂存的那句发出去；已过期的记 `offline-expired` 丢弃。
- **设置解析复用**：`createStandaloneSettingsCache` 把 app `config.json` 的解析缓存 5 秒并单飞；
  租约、投递、配置页、测试气泡共用一份（`standaloneToken` 留空时原本是每秒 + 每句各读一遍文件）。
  配置保存事件与打开设置页会 `invalidate()`，所以改完令牌立刻生效。
- **停止即清空**：关盯屏会停掉探活定时器并 `reset()` 缓存，上一局的"离线"不许挡住下一局第一句。
- **状态面**：`game_watch status` / `watchState` 的 `pet.health` 给
  `{ state, online, ageMs, stale, detail? }`（读缓存，零网络）；`pet.delivery.held=1` 表示有 1 句在等桌宠回来。
- **采样路径不变**：`tick()` 里没有任何宠物/探活调用（`tests/pet-health-wiring.test.mjs` 用静态断言钉住），
  所以关掉桌宠不会掉帧；2 秒探活与租约都挂在独立定时器上。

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
- **自听过滤**：宠物气泡画在截图范围内，还会被 TTS 念出来，模型刚说的话一两秒后就会经 OCR 或
  ASR 回来。这些行在进入素材前被丢弃（`lib/echo.js`）。判重不是只看包含：ASR 会把同音字换掉
  （交→教、接→揭、熬→傲），实测 35 条回声里包含判断只能拦下 11 条；现在再叠加「长度比 ≥ 0.6、
  短句在长句里按序覆盖 ≥ 0.7、编辑距离相似 ≥ 0.5」三条，同一批数据拦下 32 条，117 条语音里
  0 误杀。单字行不参与。

模型带 🐟 的回复照旧经 `session/event` 回显给宠物，所以气泡 + TTS 都沿用同一条链路。吐槽**不受**
`petOnlyMarked` 的“有料”门槛限制（它本来就带标记），但仍受宠物后端开关约束。

**人味（`toneEnabled`，默认关）**：在标记被切掉之后、拆条/限长之前，给 `🐟` 正文挂一个语气字。只加字，
不删字、不改标点、不动数字和引号；`🧩` 谜题句、`petOnlyMarked` 之外的普通句、事实句、惊吓静音期、
`credits/menu` 场景，以及 `classifyScene` 判成情绪/反转的句子都跳过；加上去超过 `petMaxChars` 就整句
原样保留（绝不为了挂尾巴去截断）。seed 由 beatId 决定，所以同一拍重试得到同一句；`light` 约 1/6，
`normal` 约 1/3，并且犹豫只出现在多句气泡的第二句——气泡必须从第一个字开口。算法来自
[dsh-fish-tone](https://github.com/MX3a48c5/dsh-fish-tone)（MIT），裁掉了它的废话、语病层和微标记，
只留尾巴与犹豫（`lib/tone.js`）。决策日志里每次实际改写记一条 `kind: "tone"`（加了几个字、哪一档）。

句子里有两道「整句不动」的保护，都可以单独关：`toneGuardSpans`（默认 `true`）拦下含中文引号
`「」『』`、冒号或数字的句子——剧情向游戏几乎句句带引号，这时可以关掉它，只保留代码/链接的硬禁区；
`toneGuardSerious`（默认 `true`）拦下含 `死/杀/血/哭/告别/对不起` 等词的句子，关掉前先想清楚是否
接受紧张场景里的语气字。两个开关在设置页「桌宠 → 气泡语气 → 语气词禁区」里，状态行也会
显示「禁区 引号/数字 开、沉重词 开」。

### 气泡排队
dsh-pet 每收到一句就**替换**气泡，所以两次回复挨得近时，第二句会把第一句从屏幕中间抹掉。
插件侧改成一次只放一句（`lib/pet-queue.js`）：

- 当前没气泡：立刻发，并在 `petDurationMs`（默认 8 秒，保底 3 秒）内占住；
- 正在显示：新的那句先攒着，等占住的时间到了再发；
- 攒着期间又来一句：直接替换排队的那句——八秒前的玩笑已经过时，攒两句只会让气泡更落后。

一个副作用要知道：桌宠说话会比模型回复晚几秒，最多晚一个 `petDurationMs`。这是有意的——
宁可慢一点，也不要让句子被吃掉。

### 加动作标签（`petAnimations`）

两种播报模式都可独立开关。没有动作标签不影响播报；关闭时即便回复带了已知的尾标签，也会先剥掉标签，不执行对应动作。

dsh-pet 有一个独立于气泡的动作接口：`POST /dsh-pet-7340/anim?pet=main&surface=…`，body 是
`{"name":"被吓一跳"}`，名字必须是宠物包里配过的动作，否则返回 `unknown-animation`。

插件把它接成两条路：

1. **标记**：模型可以在自动陪看句的尾巴上加一个括号标记，插件剥掉它、转成动画调用。
   白名单固定六个（`lib/pet-tag.js`），名字都对着本机宠物包实测过：

   | 标记 | 动作 |
   |---|---|
   | （吓） | 被吓一跳 |
   | （困） | 哈欠连天 |
   | （吃） | 吃白饭 |
   | （乐） | 悠闲哼歌 |
   | （尬） | 女仆屈膝礼仪 |
   | （疑） | 原地踱步张望 |

   不认识的括号原样保留——中文台词本来就用括号，全吃掉会误伤正文。

2. **无话可说也有肢体语言**：模型回「无」时，按 34% 的概率、且距上次至少 60 秒，
   播一次「工作状态-思考冒泡」或「东张西望」。这是唯一不跟台词绑定的动作。

频率上要克制：桌宠自己的调度器本来就在播发呆、张望、点击回应，每句台词都配动作比不配还吵。
`petAnimations` 关掉后两种都不发。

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

一个游戏或视频一个空间，模型边玩边写，每次唤醒和吐槽前都把摘要带在消息最前面。

| 配置 | 默认 | 说明 |
|---|---|---|
| `memoryEnabled` | `true` | 关掉就完全不读写记忆 |
| `memorySpace` | `''` | 空间名（文件夹）。留空从 `processName` / `windowTitle` 推导；开启标题分区时优先用真实窗口标题 |
| `memoryByVideoTitle` | `false` | 仅在指定窗口采集时，用真实窗口标题作为记忆分区；标题变化自动切换，适合看视频 |
| `memoryWritesPer10Min` | 3 | 每 10 分钟最多**新增**几条；更新已有条目和关闭伏笔不受限 |

落盘位置：`outDir` 有值时在 `<outDir>/<space>/`，否则在插件目录的 `memory/<space>/`。
三个文件：`characters.json`、`threads.json`、`events.json`（章节前情另有 `summary.json`）。

配置页「剧情记忆」分组里可以**打开当前空间**或**打开记忆库根目录**：目录不存在时先建，再交给资源管理器打开，
返回的绝对路径直接显示在按钮旁边。`game_memory action=spaces` 会列出所有记忆空间并标记当前空间。
配置页是浏览器页面，碰不到文件系统，所以这一步走后端的 `POST /dsh-game-companion/open-memory`——只收 POST，
只答回环地址，非 Windows 返回 501。

三类记录，对应三种需求：

- **character** —— 谁是谁（名字、身份、别名）。这是「不要三次介绍同一个人」的保证。
- **event** —— 发生了什么（一行，带涉及的人）。关键反转会自动标为 `importance=key`，在摘要里优先于后来的日常事件。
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

前情有**最短间隔 3 分钟**（`lib/memory.js` 的 `SUMMARY_MIN_GAP_MS`）：它不占新增条目的预算，
因为它是替换而不是追加；但正因如此，不设下限的话模型可能每分钟重写一次，越写越模糊。
第一次（前情还空着）永远不被拦；没有时间戳的旧文件也不拦，避免因为猜时间把人挡在外面。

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

## 决策日志

`decisionLog`（默认开）把插件的判断写进 `logs/decisions-YYYY-MM-DD.jsonl`，一行一个事件：

```json
{"t":1796406605259,"kind":"wake","reason":"画面变化 6.9%；屏幕文字：…","screen":"…","image":true,"digest":0,"promptChars":640}
{"t":1796406621000,"kind":"reply","chars":34,"tag":"吓","anim":"被吓一跳","waiting":false}
{"t":1796406700000,"kind":"banter","trigger":"lines","lines":3,"avoided":5,"digest":0,"promptChars":900}
```

为什么要有它：只靠会话记录复盘，只能**推断**「记忆写没写」「气泡有没有被覆盖」「动作有没有播」。
这些都是插件的判断，就该由插件自己留证。写失败会静默，绝不影响聊天。

## 输入过滤

三步，按从源头到输出：

1. **OCR 入口**：`isNoiseLine`（时间码、纯数字、分辨率角标、`38轮145步` 这类宿主计数）+ `isChromeLine`
   （播放器/设置页词汇，见 `lib/banter-trigger.js` 的 `CHROME`）+ `HOST_UI_RE`（DSH 自己的界面）。
   命中的行**根本不进事件队列**。
2. **自听回声**：`lib/echo.js` 丢弃与桌宠最近说过的话重合的行（包含判断 + 长度/覆盖率/编辑距离），避免模型吐槽自己。
3. **唤醒文本**：即使画面确实变了，`屏幕文字` 也只拼实际剩下的剧情行；全是噪声就留空，只报「画面变化 x%」。

这一版之前，`38 轮 145 步·251 tok/s`、`文件5`、`自动` 这类行会原样进提示词——模型于是去点评自己的状态栏。

### 繁简不是两套白名单

游戏字幕是繁体，白名单是简体，所以「關閉彈幕」曾经绕过了一个已经认识「关闭弹幕」的过滤器。

做法是**匹配前把候选串转成简体**（`lib/hanzi.js`），而不是维护第二份名单——否则以后每加一个词都要写两遍，早晚走散。
三条纪律：

- **只用于匹配**：转换结果从不回写正文，字幕原样保留。
- **映射是局部的**：只覆盖 chrome 词汇和常见对话字，不是 OpenCC。全局的 覆→复 会把「覆盖」弄坏，所以
  `回覆→回复` 这类按整词处理；`設定→设置` 同理（不是「设定」）。
- **要真转换就引依赖**，别把这张表养大。

配套还加了几个"带数字的形状"：`文件5`、`38轮145步`、`12步`。这些精确匹配放不进集合，但阈值卡得很紧
（`^文件\s*\d+$`、`^\d+\s*轮\s*\d+\s*步`），像「我等了你三年」「这是第 3 次了」这样的剧情句照旧留下。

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
- **build 13**：配置页分成**画面 / 音频 / 缓存与保留（原记忆参数）**三组；该组由 `showMemorySettings` 开关控制，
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


- **build 20**：新增「宠物」后端（`petBackend` = off / dsh-pet / webhook）。方案 B：唤醒后 90 秒窗口内，
  该会话第一段 assistant 文本回显到宠物气泡（带最新一帧），而不是播报变化百分比。webhook 后端给自建
  Live2D 留了同一个 `say()` 契约。
- **build 22**：宠物只播报「有料」的回复——唤醒消息里自动加「值得说就以 🐟 开头」的规则，插件只把带标记的
  回复发进气泡（`petOnlyMarked`）；文本默认限 80 字并洗掉 Markdown；新增 `petSpeak`（默认开）让 dsh-pet
  用它的 TTS 念出来；`petWithFrame` 默认改为关。
- **build 23**：新增「吐槽模式」（`banterMode = lines`）。按台词节拍触发——每攒 2 句新台词、间隔够、队列不忙才吐槽一次，
  素材是最近 30 秒的台词；模型带 🐟 的回复走原有回显链路进宠物（气泡 + TTS）。配置页「宠物」组里有开关、间隔、取词窗口。
- **build 24**（第二轮复盘后）：唤醒输入/输出一起修。
  - **语音进提示词**：`wakeSpeechSec` / `wakeSpeechLines`，与 OCR 字幕融合校正；这是第二轮 65%「无」的主因。
  - **一句话契约**：默认提示词改成 15–45 字、禁复述/禁元描述 + few-shot；`wakeMaxChars` 在宠物前硬裁；
    带说明的「无」归一成「无」。
  - **OCR band 可配**（`ocrBandTop/Bottom/Rect`，默认 0.55–0.90），`captureRect` 把保存帧裁到视频区
    （带失效保护：窗口尺寸一变就自动停用并在 `game_watch status` 提示）；
    `maskWindows` 可涂黑桌面宠物窗口（默认关，避免整窗遮罩吃掉画面）。
  - **窗口句柄锁定**（`lockWindow`），排除标题含 deepseek/dsh 的窗口，修 msedge 多窗口漂移。
  - **记忆自动化**：`memoryAutoCharacter`（默认关）——只认 `asrHotwords` 里声明的名字，出现两次才建档；
    素材/制作/界面词一律不建档。**不解析说话人标记**：`〈名字〉` 只是某一款游戏的写法，
    `【名字】`、独立名字框、对话框内嵌各家不同，写死在代码里会认错别的游戏。
  - **ASR 热词**（`asrHotwords`）与**语音事件落盘**（`logs/speech-*.jsonl`）；`tools/debrief.mjs`
    一条命令出一整套复盘（时间线 HTML / data.json / images / 采样帧 / 联系表）。
- **build 25**（视频采样报告的 A/B 两项）：
  - **变化分类**（`lib/change-classify.js`）：agent 每帧多报「逐行变化数」和「与两帧前的差异」，
    插件据此分 `overlay` / `cut` / `partial` / `flash`。字幕和 UI 刷新（`overlay`）不再存帧、不再唤醒；
    白闪（`flash`）会撤销上一帧的事件与帧记录；换镜计数 `cuts` 进 `game_watch status`。
    agent 是旧版、没有 `rows` 字段时自动退回「只看比例」的旧规则。
  - **拼图可寻址**：`frames:N` 的每格烧上 `NN HH:MM:SS` 角标，返回值多一段
    `cell NN | 时刻 | Ns前 | Δ百分比 | 类型` 清单；新增 `game_look cell:"03"`（`full:true` 看整帧）
    走 OCR 服务的 `/zoom`，从已存帧裁台词区放大——不再需要为了看清一格重看整张图。
    拼图长边压到 1500px、缩小改 `INTER_AREA`，避免宿主二次缩放把角标和中文字一起糟蹋掉。
- **build 26**（视频采样报告的 C/D/E 三项）：
  - **文本地图**（`lib/outline.js`）：`game_events outline:true` 把最近 N 秒折成等长窗口，
    一行一个 `时刻~时刻 + 八格活跃度条 + cuts/字/话 + 标签`，并给「← 推荐（约 N 秒前）」。
    0 图片 token，长会话先用它决定看哪段，再 `lastSec` 或 `frames:N` 精读。
  - **清晰度自检**（`lib/legibility.js`）：读 PNG 头拿帧尺寸，算出这一格里的台词约多少像素；
    低于 11px 就在工具结果里明说「多半读不清，用 cell 放大」，清扫清单里每格加 `| zoom`；
    放大图同样量一次，避免「放大了还是糊」。
  - **基准**（`bench/`）：6 段人工会话回放插件真实的判断函数，出四个数——漏报率、误报率、
    OCR 污染率、自听残留率，超过 `bench/baseline.json` 就退出非 0；`--verbose` 列出每条错判。
    过滤器也为此抽到 `lib/text-filters.js`，让基准测的就是线上那一份。见 [bench/README.md](../bench/README.md)。
- **build 27**（听觉层）：
  - **Silero VAD**（2 MB ONNX）替掉能量阈值做静音判定：音乐和轰鸣不再被当成语音送进 Whisper。
    模型缺失时自动退回能量阈值并在 `game_speech status` 写原因。
  - **编造过滤**：已知水印句式 / 循环重复 / 不可能语速三条判据，命中就丢弃并计数。
    本机实测 2 秒白噪声会被 Whisper 写成一句带英文字幕水印的假台词，这条链路现在被掐断。
  - **情绪与声学事件**（SenseVoice int8 ONNX）：每句带 `emotion` / `event` / `style`，
    语音事件、时间线、唤醒提示词里都显示为「（害怕·喊）」；`style` 用相对音量判断，短句一律 unknown。
  - **声音事件**（CED mini AudioSet）：敲门、脚步、警报等作为独立 `sound` 事件进时间线，
    唤醒提示里显示「响声：Knock」，8 秒内去重。
  - 三个模型都可选、都缺省降级；`game_speech` / `game_audio` status 分别报告打标器与声音事件的就绪状态。
- **build 28**（第 5 轮复盘的三项修复）：
  - **回声判重升级**（`lib/echo.js`）：包含判断 → 包含 + 长度门 + 覆盖率 + 编辑距离。
    实测一批 35 条 ASR 回声，旧规则拦 11 条、新规则拦 32 条，117 条语音 0 误杀；
    「一句短评被巨长的游戏台词包含」这类假阳性由长度门挡住（`tests/echo.test.mjs` 用真实漏检对做夹具）。
  - **吐槽并发**：`maybeBanter` 加在途标志，并在 `await` 前先占 `lastBanterAt`。此前同一秒的多个
    OCR 批次都能过闸门，一轮里出现过 10 条、16 条提醒挤在同一秒；发送失败改为 20 秒后重试，
    并落一条 `banter-attempt` 日志。
  - **复盘可追溯**：决策日志新增 `beatId`（输入与回答成对）、`reply.text`（≤80 字）、
    盯屏开启时的 `config` 配置快照，以及配置变更的 `config-change` before/after（设置页保存也会记）。
    复盘脚本不再需要手工抄回复。
  - **人物自动建档默认关**，开启后需通过「说话人名字」或「热词出现两次」的门槛，素材/制作/界面词不建档。
  - **采集自检**：`game_watch status` 在 `captureMode=screen` 或未设 `captureRect` 时直接提示
    「会拍到自己 / 桌宠气泡会被拍进去」。
- **build 29**（说话人判定修正）：
  - build 28 把「`〈名字〉` 形式的说话人」当成自动建档的强信号，但这只是**某一款游戏**的写法。
    插件不应内置任何一种说话人标记：现在自动建档**只认 `asrHotwords` 里声明的名字**（出现两次才记），
    解析代码里不再有 `〈〉` 正则。别的游戏用什么格式，由玩家写进热词表决定。
- **build 30**（专有名词候选：重复 + 上下文，交给模型判断语义）：
  - **候选器**（`lib/proper-noun.js`）：从 OCR 与 ASR 的每一行里枚举 2~6 字片段，统计重复次数、
    跨行数、来源（字幕/语音）、左右邻字自由度（真名字两边杂，固定词组两边不变）、命名线索
    （「我是X」「X说」「X小姐」）与括注次数。只把**跨行重复且至少有一条证据**的词交出来，
    单次出现、常用词（知道/自己/时候…）、制作名单、界面词全部排除。
  - **证据不分标记**：`〈名字〉`、`【名字】`、无标记的「我是林静」三种写法都能进候选，
    但没有任何一种被写成规则；括注只在同一短词反复出现时才作为证据。
  - **语义由模型判断**：同一个词第一次攒够证据时，唤醒里提一次名字（不重复提）；
    模型用 `game_memory action=candidates` 拿到「出现次数 + 证据类型 + 来源 + 两句原文样本」，
    读上下文后再决定记不记，普通词不记。插件不下"这是人名"的结论。
  - **会话隔离**：开盯屏时候选池清空，上一部片的名字不会漏到下一部。
  - 测试覆盖三种说话人写法、常用词排除、单次出现、双来源加权、peek/mark 语义与重置。
- **build 31**（恐怖解谜模式 M0：模式骨架 + 线索通道 + 惊吓抑制）：
  - **模式开关**（`gameMode`）：`watch`（默认，行为不变）与 `horror-puzzle`。
    判定集中在 `lib/mode.js`：`resolveMode()` 兜底未知值，`forcedOption()` 提供**只读**覆盖
    （解谜模式下 `autoNotify=false`、`banterMode=off`、`petOnlyMarked=true`，配置本身不被改写）。
    插件内所有分支都走 `puzzleMode()`，`tests/mode-isolation.test.mjs` 直接断源码，防止散落分支。
    > build 34 已改：`forcedOption()` 删除，改由 `lib/overlay.js` 的策略旋钮做可配置抑制；
    > 本段保留为历史记录。
  - **线索通道**：解谜模式下，纯数字/符号行（`2413`、`1 2 3 4`、`MMXX`、`△□○`）在噪音过滤**之前**
    被 `isClueLine()` 分流到 `recordClueLine()`。线索**不进**字幕流、候选词池、人物记忆，
    只进 `clue` 事件与 `lib/clue-extract.js` 的结构化结果（数字/日期/罗马/中文数字/符号/颜色/方向）。
    watch 模式下这些行仍按原规则丢弃，污染率不变。
  - **被动交互**：解谜模式不主动吐槽、不主动汇报画面变化；唯一例外是**新线索轻提醒**
    （默认 ≥120 秒一次，`puzzleNoticeGapSec`，紧张时加倍，惊吓窗口内静默）。
  - **惊吓抑制**（`lib/scare.js`）：白闪（`flash` 分类）与尖叫/碎裂类声音事件触发静默窗口
    （`puzzleScareMuteSec`，默认 6 秒），期间不唤醒、不吐槽、不发线索提醒。
  - **解谜提示词**：系统提示追加解谜段（三层认知、默认提示等级 `puzzleHintDefault=2`、
    🧩 标记、`puzzleMaxChars` 上限），宠物回显改用 🧩。
  - **可读性**：解谜模式下 `game_look` 默认按配置全宽出图，避免 640 宽把 `2413` 读成 `241B`。
  - **配置页**：新增「恐怖解谜模式」分组与参数卡片（游戏 ID / 周目 / 巡检间隔 / 线索区域 /
    暗图增强 / 回复上限 / 提醒间隔 / 默认提示等级 / 惊吓静音 / 降频 / 剧透日志），默认收起。
  - 测试：`mode`、`clue-extract`、`scare`、`text-filters.clue`、`mode-isolation` 共 5 个新文件；
    合计 190 条用例全绿，bench 五项不劣化。
- **build 32**（恐怖解谜 M1：证据层）：
  - **证据存储**（`lib/evidence.js`）：线索与字幕观测各拿一个 `evId`（`ev_000412` 形式），
    带时刻、帧路径、区域、OCR 分数与种类。内存是定长环（`puzzleEvidenceKeep`），id 单调递增、
    淘汰后不复用；每条同时落 `logs/evidence-YYYY-MM-DD.jsonl`，复盘可离线回放。
  - **取证工具** `game_evidence`：`list` / `get` / `search`；`get` 返回帧路径并标注文件是否还在，
    模型可以先取证再下结论。陪看模式下该工具明确拒绝（该模式不记录证据）。
  - **静态巡检**（`lib/scan.js` + `puzzleScanTick`）：画面不动也按 `puzzleScanSec`（默认 20 秒）读线索区；
    `0` 关闭；与台词 OCR 共用 `watcher.ocrBusy` 锁，忙则跳过本轮而不是排队；帧命名 `frame-clue-…`，
    由现有 `pruneFrames` 统一清理。
  - **线索区可配**：`puzzleClueRegion` 支持 `full`（整帧）/ `band`（字幕带）/ `x,y,w,h` 像素矩形。
  - **暗图增强**：OCR 侧车新增 `enhance {gamma, clahe}` 与 `POST /ocr-region`（区域裁剪 + 增强 + 返回区域坐标）；
    Node 侧仅在 `puzzleOcrEnhance` 打开时使用，普通字幕路径完全不变。
  - **事件带 id**：解谜模式下 `queue.add('ocr'|'speech'|'clue')` 的 payload 与 `[谜题]` 提醒都带 `evId`，
    `game_events` 行尾以 `〔ev_…〕` 显示，便于引用。
  - 测试：`evidence`（7 条）、`scan`（4 条）；合计 201 条用例全绿。
- **build 33**（恐怖解谜 M2：线索与谜题状态 + 三层认知，MVP 收尾）：
  - **状态机**（`lib/puzzle-state.js`，纯函数）：线索按 `kind + value` 精确去重（数字不模糊合并）、
    带证据才配 `observation`（没证据自动降为 `hypothesis`，且永不进摘要）；谜题按「地点 + 描述」合并；
    线索与谜题双向 link；已解谜题不会被重新打开。
  - **提示闸门**：`advanceHint` 必须带玩家原话（`playerRequest`），否则拒绝——权限模型是「玩家问了」，
    并把原话写进 `hintHistory`；L5 封顶。
  - **落盘**：`memory/<space>/puzzle/clues.json`、`puzzles.json`；解谜模式的记忆空间优先取
    `puzzleGameId`（+ `_周目`），切周目不串档。模型驱动的写入走独立预算 `puzzleWritesPer10Min`；
    屏幕观测到的线索去重后不受该预算限制。
  - **三层认知**（`lib/memory.js`）：人物/事件/伏笔加 `layer`；`formatDigest` 过滤 `hypothesis`，
    `inference` 在摘要里标「（推断）」；重复写入时证据只能升级不能降级。
  - **工具**：`game_clues`（list/add/link/drop，add 校验 evId 必须存在于证据环）、
    `game_puzzle`（list/read/define）。解谜模式下 `[谜题]` 摘要同时进系统提示与线索提醒。
  - 测试：`puzzle-state`（15 条）+ `memory` 新增 4 条；合计 219 条用例全绿。
- **build 34**（叠加层改造：恐怖解谜从独立模式改为「陪看 + 解谜扩展层」，v0.9.0）：
  - **语义**：`gameMode=horror-puzzle` 不再表示"换成另一种产品"，只表示"打开解谜扩展层"。
    `lib/mode.js` 删掉 `FORCED` / `forcedOption()` / `allowsProactive()`；`autoNotify`、`banterMode`、
    `petOnlyMarked` 恢复直接读配置，扩展层不再覆盖它们。
  - **策略旋钮**（`lib/overlay.js`，纯函数）：`puzzleWakePolicy`（coexist/quiet/passive，默认 coexist）、
    `puzzleBanterPolicy`（keep/defer/off，默认 defer）、`puzzleOcrPriority`（subtitle/clue，默认 subtitle）、
    `puzzlePromptBudget`（默认 300）、`puzzleSpoilerGuard`、`puzzleShareQuota`、
    `puzzleTotalWritesPer10Min`（默认 20）；`puzzleScanSec` 默认 20→30。
  - **通知仲裁**：两路候选进 250ms 微批（`requestNotice`），按 `player > puzzle-notice > wake > banter`
    只发一条；`flushNotices()` 把落选者写成 `appendDecision kind:'puzzle-suppress'`；
    `puzzleShareQuota` 打开时解谜提醒与陪看唤醒共用 `notifyAt` / 每 10 分钟条数。
  - **线索旁路**：`recordOcrLines` 里线索分支去掉 `continue`——先复制到线索通道，再照旧走
    `isNoiseLine/isChromeLine/isHostUi`（`2413` 仍是字幕噪音，字幕输入与陪看一致）；
    `recordClueLine` 不再写 `watcher.lastText`，新增 3 秒 `seenClues` 去重（不碰字幕的 `seenLines`/`muteAfter`）。
  - **按需高清**：`game_look` 默认宽度回 640，只有 `forClue:true`（或显式 hd）才全宽；
    `forClue` 同时给该帧分配 `evId`、按 `lib/legibility.js` 报字高并在偏小时提示放大。
  - **存储隔离**：`memorySpace()` 恢复纯陪看推导；线索/谜题改存
    `memory/<space>/puzzle/<游戏ID|default>/<周目|default>/`，旧的平铺 `memory/<space>/puzzle/*.json`
    在首次读取时回退读取、下次写入落到新目录（不删除旧文件）。
  - **双标记**：`lib/pet-tag.js` 新增 `splitMarker()`，🐟=陪看句、🧩=解谜句，各用各的字数上限；
    扩展关闭时只接受 🐟（与 build 33 一致）。`appendDecision kind:'reply'` 记录 `marker`。
  - **提示词**：`composePrompt()` 保证陪看基底原文不动，解谜附录（`[谜题]` + 仲裁段）只追加、受
    `puzzlePromptBudget` 裁剪；系统提示增加冲突仲裁段。
  - **惊吓共享**：白闪/尖叫窗口同时压陪看唤醒、线索提醒、吐槽与宠物气泡，每次抑制都落日志。
  - **状态**：`game_watch status` / `game_config status` 显示策略值、OCR 锁持有者、抑制次数与待发通知。
  - 测试：重写 `mode`/`mode-isolation`，新增 `overlay`、`marker`、`overlay-safety`；
    合计 244 条用例全绿；bench 新增 `dual-notice`、`prompt-growth` 场景与
    `overlayRegressionRate`、`wakeOverrunRate`（均 0）。
- **build 35**（M3 求解器 + M4 剧透闸门，v0.10.0）：
  - **确定性求解器**（`lib/solver/index.mjs`，纯函数）：`permutation` / `combination` / `arithmetic` /
    `sequence` / `base` / `classicalCipher`（凯撒/仿射/摩斯/栅栏）/ `sliding`（分层 BFS，状态上限
    200k）；DSL 校验先于求解，不合法回 `invalid` 而不猜；`none` 的文案固定为「线索可能读错，请回看
    证据帧」，`multiple` 只回候选数量、不列候选。
  - **Z3 可选侧车**（`solver/service.py` + `lib/solver/z3-client.js`）：只绑 127.0.0.1，懒启动
    （首次 `kind='smt'` 或 Node 解不了时），`/health` 报告 `z3:false` 时全链路降级为
    `unavailable`，主链路不受影响；`requirements-solver.txt` 与 `docs/INSTALL.md` §5。
  - **答案保险箱**（`lib/spoiler-gate.js`）：`seal/peek/mask/leaks/revealLog`；明文只在进程内存，
    `answer-vault.json` 只存 `sha256 + masked + length + revealed`；重启后明文丢失，L4/L5 需重新 solve。
    提示阶梯：L0–L2 不回值、L3 方法、L4 掩码、L5 全解。
  - **`game_puzzle` 扩展**：`solve`（只回 status/count/reason/elapsedMs，唯一解封存 vault 并通知
    「可解」）、`verify`（猜答案，命中即标记已解）、`advance_hint`（必须带 `playerRequest`，记录
    `hintHistory` 与 `appendDecision kind:'hint'`）、`solve_done`；`define/read/list` 不变。
  - **出口拦截**（F-04）：宠物气泡出现答案 → 换兜底句并写 `spoiler-block`；chat 文本插件无法改写，
    只能检测并记日志（记在 `docs/DETAIL.md` 已知限制）；`puzzleSpoilerGuard` 关闭时整段不启用。
  - **bench**：新增 `spoiler-gate` 场景与 `spoilerLeakRate`、`hintOverrunRate`（均 0）；
    合计 9 个场景、9 项指标。
  - 测试：新增 `solver`（11 条）、`spoiler-gate`（10 条）、`z3-client`（3 条）；合计 268 条用例全绿。
- **build 36**（M5 世界模型 + M6 基准收口，v0.11.0）：
  - **世界模型**（`lib/world-model.js`）：`upsertRoom` / `linkRooms` / `acquireItem` / `useItem` /
    `inferHere` / `formatWorldDigest`；`inferHere` 只在台词里出现已知房间名时移动 `here`，换镜但没认出
    房间名时保持原状并给低置信度；落盘 `rooms.json` / `items.json`，与线索表同目录。
  - **内容分类**（`lib/content-type.js`）：`classifyContent(features)` → 类型 + 置信度 + 证据；
    `revise()` 改判必写 `history`（时间、旧类型、理由、证据）；落盘 `content-types.json`。
  - **工具**：`game_world`（map/here/add_room/link_rooms/acquire/use）与 `game_classify`（read/set）；
    解谜附录新增 `[世界]` / `[内容]` 两段（受同一 `puzzlePromptBudget`）。
  - **bench**（M6）：新增 5 个场景（`clue-numbers` / `static-clue` / `scare-flash` / `solver-bench` /
    `layer-digest`）与 7 项指标（`clueMissRate`、`clueFalseRate`、`solveAccuracy`、`layerConfusionRate`、
    `scareMissRate`、`scareFalseRate`，加上已有的剧透/越级）；共 14 段、17 项指标全绿。
  - **复盘**（M6-3）：`tools/debrief.mjs --logs <插件 logs>` 增加解谜维度（提示推进、剧透拦截、抑制原因、
    内容改判、证据行/帧数），写进 `index.html` 与 `data.json`。
  - 测试：新增 `world-model`（9 条）、`content-type`（7 条）；合计 284 条用例全绿。
- **build 37**（复盘工具：单轮窗口 + 每条内容类型/梗概，v0.11.1）：
  - `tools/debrief.mjs` 新增 `--since HH:MM` / `--until HH:MM`：只复盘一轮，不再把同一天更早的测试或别的局混进统计。
  - 每个 item 新增 `type`（开场 / 对话 / 对话·转场 / 片尾·名单 / 结局 / 惊吓·紧张 / 画面文字 / 待机 / 线索·解谜）
    与 `gist`（从当轮记录的屏幕文字/语音提炼的一句「看了什么」）；`index.html` 卡片多一行，`data.json` 多两个字段。
  - 解谜维度（提示推进/剧透拦截/抑制原因）也按同一时间窗过滤，避免把测试数据算进这一局。
  - `parseWake` 补上「最近语音 / 最近 30 秒的台词」与「响声」的解析，之前只认「语音：」字段，导致大量唤醒的语音为空。

- **build 38**（采样帧回调打死 Host 的修复，v0.11.2）：
  - **根因**：`onAgentFrame` 的 `flash` 分支里 `noteScareNow(now, 'flash')` 出现在 `const now = Date.now()`
    之前，属于暂时性死区（TDZ）。第一次判出白闪就抛 `ReferenceError: Cannot access 'now' before initialization`，
    而这个异常从 `void onAgentFrame(...)` 逃逸成未处理的 Promise rejection，Host 视为致命错误直接退出
    （2026-12-05 19:00 本地实测：`fatal load failure`，整个桌面端退出）。该行从 build 31 起就存在，
    只是白闪很少被判出来，之前一直没触发。
  - **修复**：`const now` 提到 flash 分支之前；帧回调改为 `onAgentFrame(frame).catch(...)`，
    失败只记 `watcher.error` 与 `frame-error` 日志，采样继续。
  - **兜底**：新增 `detach(task, label)`，把全部后台 fire-and-forget 调用（唤醒、吐槽、通知批处理、
    宠物说话、宠物队列、音频轮询）都挂上 catch，异常落 `background-error` 日志；**任何后台异常都不再能打死 Host**。
  - **回归测试** `tests/frame-safety.test.mjs`：断言 flash 分支的声明顺序、帧回调带 catch、
    风险调用不再出现裸 `void`；合计 287 条用例全绿。
- **build 39**（惊吓反应开关，v0.11.3）：
  - 新增 `puzzleScareReaction`（默认 `false`）：白闪或惊吓声音后约 300ms，允许一条 8–20 字害怕短句和 `（吓）` 动作。
  - 普通陪看、吐槽、线索提醒仍受 `puzzleScareMuteSec` 抑制；惊吓反应有 12 秒冷却，玩家提问或宠物正忙时跳过。
  - 宠物后端关闭时不输出；动作不可用时只留短句。所有发送与抑制写入 `kind: scare-reaction` 决策日志。
- **build 40**（视频标题记忆分区，v0.11.4）：
  - 新增 `memoryByVideoTitle`（默认 `false`）：仅在指定窗口采集时，用真实窗口标题生成稳定记忆分区。
  - 捕获 agent 在启动和状态查询中返回真实标题；开启后每 3 秒检查一次，标题变化自动切换记忆、人物候选和谜题状态。
  - 手填 `memorySpace` 仍优先；全屏采集、标题为空或标题规范化后不变时不会误切换。
- **build 41**（保留时长档位，v0.11.5）：
  - 新增 `retentionPreset`（默认 `custom`，兼容旧配置）：`15m` / `30m` / `60m` 由 `lib/retention.js`
    按实测节奏换算 `keepFrames` / `frameHistory` / `keepTextEvents` / `eventCapacity`，四个数值仍原样保留，
    切回 `custom` 立刻恢复手填值。
  - 配置页「缓存与保留」改成按键组档位；只有「自定义」展开四个数值，档位下显示换算结果与预估磁盘占用。
  - 新增只读路由 `GET /dsh-game-companion/retention`：返回三档参数、自定义基线和磁盘现有截图的单帧均值
    （缓存 60 秒，样本不足 5 张时按 420 KB 估）。
  - 新增 `tests/retention.test.mjs`（5 条）；`client/client.test.mjs` 同步到档位门控与新的分组标题。
- **build 44**（唤醒提示词预设，v0.12.1）：
  - 配置页新增**搭子 / 解说员 / 自定义**三选一；搭子和解说员显示只读预览，自定义显示可编辑框。
  - 运行时按 `wakePromptPreset` 选择内置指令；旧配置没有该字段时仍按 `useCustomWakePrompt` 迁移。
  - 自定义提示词上限从 300 字提高到 1200 字，空值回落到搭子；`wakeMaxChars` 默认 45 → 120，避免内置提示词的长句被提前截断。
  - 新增 `lib/wake-prompts.js` 与 `tests/wake-prompts.test.mjs`；配置页测试覆盖三种选择、只读预览和自定义编辑。
- **build 43**（保留上限扩展）：
  - 自定义保留上限拉长到约 5 小时，`keepFrames` / `frameHistory` 1–4500、`keepTextEvents` 20–3000、`eventCapacity` 50–9000。
  - `pruneFrames` 超出 2% 才清扫一次，避免几千帧时每几秒全量 stat。
- **build 42**（Round 6 报告改进，v0.12.0）：
  - **复盘数据**：debrief 在解析前剥离模型指令，`speech/audio/gist` 不再混入提示词；纯画面段标记为「画面/CG」或「转场/CG」。
  - **记忆库**：`game_memory action=spaces` 列出所有空间；配置页可打开当前空间或记忆库根目录；关键反转事件优先进入摘要。
  - **文本线索**：强叙事事实（死亡、身份、规则、地点关系）自动进入 `kind=text` 线索簿；`game_clues action=book` 查看带时间与证据的本局线索。
  - **场景风格**：惊吓、反转、日常、片尾/职员表使用不同策略；职员表/菜单自动静默，反转段不吐槽，日常段限制（尬）标签。
  - **惊吓覆盖**：新增喊叫、恐慌、害怕 + 心跳等语音惊吓触发；与白闪、碎裂声音共同进入静音和可选惊吓反应。
  - **ASR 质量**：支持按视频保存热词（`asrHotwordsByVideo` + `game_memory action=hotwords`）；faster-whisper 输出置信度，低于 `asrMinConfidence` 的转写只作上下文。
  - **证据保留**：被线索或取证调用引用的帧会钉住，不被普通滚动淘汰；最多保留 200 张钉住帧。
- **build 45**（2026-12-06 复审落地：惊吓止损、输出契约、来源/回执、谜题授权、影子运行）：
  - **惊吓**：`flash` 只生成候选（`scare-candidate`），不再直接写静音或播短句。只有 `trustAudioSource=true` 且同刻有帧时才确认；菜单/片尾/外部窗口直接拒绝，同信号去重。`（吓）` 标签必须落在同一分段、45 秒内的已确认事件里，否则只留文字。视觉语义确认仍未实现，首版是误报止损。
  - **桌宠输出**：新增 `lib/pet-contract.js`。陪看硬上限 28 个可见字符、解谜 32、事实 28；按字素计数；拒绝 `user[`、`【解谜扩展`、`回复规则` 等提示词/角色头；多句取首句。队列条目带 `beatId / sourceRevision / segmentSeq / sourceAt / expiresAt / priority / animation / speak`，普通 10 秒、解谜 18 秒过期，换段或来源失效即丢弃。动画在气泡确认送达后请求；TTS 两次至少隔 8 秒，429 退避 60 秒，气泡保留。
  - **消息与回执**：新增 `lib/session-event.js`，同时解析嵌套 `data.message` 与扁平 `data`；只有 `source.kind === 'user'` 算真人提问，上下文快照不再触发 `player-ask`。新增 `lib/delivery-ledger.js`，唤醒回执按消息 id 一次性认领。真人插话会清空待发气泡、通知批和队列中的伴看消息（`player-interrupt`）。
  - **场景**：新增 `lib/scene-evidence.js` 与 `lib/scene-state.js`。片尾/菜单需至少两条独立证据且至少一条强证据；单条「字幕志愿者」不再压制内容。场景状态归一为 `narrative / gameplay / menu / external-ui / transition / ending-narrative / credits / unknown`；捕获来源不可用时进入 `external-ui`，ED03 结语归 `ending-narrative` 而非职员表。
  - **来源**：`lib/clue-eligibility.js` 增加余额、重置时间、全谷价/小时增长、采集设备、好友列表等整行拒收；回声环在 OCR/ASR 进入场景、专名、记忆和线索之前生效。
  - **谜题**：新增 `lib/puzzle-scope.js`。提示升级需玩家本人最近 2 分钟消息 id，且绑定当前谜题/房间/分段；换段/换谜题/过期即失效，默认 L2，L3–L5 才需授权。`game_puzzle read` 返回 `roomId / segmentId / target / evidenceIds / status / authorizedHintLevel`；线索首次 link 把状态从 `unsolved` 推进到 `candidate`；摘要把当前机关与已授权等级放最前。
  - **人物与分段**：新增 `lib/speaker.js`（自报才算说话者、立绘只证明在场、别名需显式 link）与 `lib/segment.js`（GAME OVER/返回标题/开始游戏/TURE END 等分段事件）。失败或重试会关闭谜题作用域并 bump 分段，但不会清掉已证人物事实。
  - **影子**：新增 `shadowMode`（默认关，配置页「全局影子运行」）。开启后唤醒、吐槽、事实吐槽、惊吓短句都只写 `wake-shadow / banter-shadow / scare-shadow`，自动外发为 0；`lib/visual-events.js` 另记录少量无对白视觉候选 `visual-shadow`。
  - **采集没有暂停状态**：窗口模式锁定窗口后不再要求它在前台、不被遮挡，也不因标题变化暂停；启动时按标题/进程查找目标窗口（跳过 DSH 自己的窗口），之后按客户区矩形抓取屏幕像素。只有窗口消失、被替换或整块移出所有显示器这些“没有像素可抓”的情况才报一次采集失败，下一拍自动重试。代价是：切到聊天软件时，聊天窗口会进入画面和 OCR；需要干净素材时仍应把目标窗口放在最前。
  - **测试**：`tests/scare-gate`、`pet-contract`、`pet-queue`、`session-event`、`scene-evidence`、`delivery-ledger`、`puzzle-scope`、`segment`、`speaker`、`shadow-mode` 等。
- **build 46**（2026-12-08 小 VLM 接通本机 Ollama）：
  - **传输**：`lib/vision-client.js` 新增 `requestOllamaCaption` / `warmOllamaModel`。只连 `127.0.0.1:<port>`，先 `/api/show` 校验 `vision` 能力与是否为远程别名（`remote_model` / `remote_host`），再 `/api/chat` 传一帧 base64；`keep_alive 30m`、`num_ctx 2048`、`num_predict 96`、`temperature 0.2`；帧上限 4 MB、回复上限 256 KB，拒绝重定向。
  - **缓存**：新增 `lib/vision-caption.js`。描述按「帧路径 + 采样时间」缓存 30 秒；每次只允许一个推理在跑；唤醒最多等 2.5 秒，模型慢时唤醒照常发出，结果留给下一次唤醒。
  - **提示词**：文本为空、仅画面变化的唤醒会在 `screenBlock` 之后插入一行 `[画面] …`；OCR 已经读到字时不调用（`has-text`）。预算沿用 `visionVlmMaxPer10Min`。
  - **预热**：开盯屏时先带一张 1×1 图片预热，权重与视觉编码器同时就绪（实测冷加载约 60 秒、预热后 0.3–0.5 秒）。`visionVlmPort` 默认 11434，旧值 8768 自动映射。
  - **设置**：配置页保留「小 VLM 描述」，模型名支持 `qwen3-vl:2b-instruct` 与 `qwen3.5:0.8b` 候选；`game_config` 同步 `visionVlm*` 字段。烘焙测试：`tests/vision-client`、`tests/vision-caption`。
- **build 57**（2026-12-09 借鉴 dsh-pet-see-live 的调研落地）：
  - **拼图时间轴**：`lib/sheet-plan.js` 新增 `sheetTimeline / formatOffsetSeconds / formatSpanSeconds / sheetManifestHeader`；`game_look frames:N` 每格清单加 `+Xs`（相对第一格）与整段跨度头；`cell:"03"` 放大结果带 `offsetSec / sheetSpanSec`；唤醒拼图文本用同一段头。九格不再被读成「一个瞬间」。
  - **投递五分类**：新增 `lib/delivery-outcome.js`（`classifyDelivery` 把结果分成 OK / SKIP / SOFT-FAIL / THROTTLE / FAIL），`pet-backend` 的失败对象补 `httpStatus / softFail / code`；`deliverPetLine` 把 `outcome / code / endpoint / httpStatus`（失败再加 `attempt / backoffMs / retryAt`）写进 `pet-delivery` 决策日志。
  - **端点级退避**：`createEndpointBackoff` 按端点记 30s×2^(n-1)、上限 5 分钟，成功清零；退避期内的投递记 `backoff-skip`，不占本轮发送。`game_watch status` 的 `pet.delivery` 给五类计数与剩余退避。
  - **测试**：`tests/sheet-plan`、`tests/sheet-manifest-wiring`、`tests/delivery-outcome`、`tests/pet-delivery-wiring`、`tests/pet-backend`。
  - **文档**：README 新增「数据去哪了」（本机落盘位置、三条会离开本机的路径、怎么删干净）。
- **build 58**（2026-12-09 P1：探活从采样链路剥离）：
  - **在线状态缓存**：新增 `lib/pet-health.js`（`createPetHealth` + `createOfflineHold` 两个纯状态机）。唯一一份 `connected / starting / not-running / token-error / protocol-mismatch / error` 状态，2 秒轻探活（一次 `GET /v1/status`、1s 超时）、TTL 只对 connected 生效、单飞、`noteResult` 免费吸收租约/投递/状态页的结果。
  - **轻探活与设置缓存**：`pet-backend.js` 新增 `probe()` 与 `createStandaloneSettingsCache`（5s TTL、单飞、可失效）；租约、投递、配置页、测试气泡共用一个 standalone backend 与一份设置解析，`standaloneToken` 留空时不再每秒读 `config.json`。
  - **采样不受影响**：`tick()` 保持零宠物调用（静态测试钉住）；探活与租约都在各自 `unref` 定时器上。
  - **掉线语义**：已知离线时跳过 1 Hz 租约写、投递改为单槽暂存最新一句（`offline-hold`，不计投递退避）；恢复时清端点退避、立即续约、只补发最新一句（过期记 `offline-expired`）。`pet-health` 翻转日志带 `from/to/detail/afterMs`。
  - **状态面**：`game_watch status` / `watchState` 的 `pet.health` 与 `pet.delivery.held`；配置页打开/刷新仍是唯一付费做完整 `status()` 的入口，结果写回缓存。
  - **测试**：`tests/pet-health`（23）、`tests/pet-health-wiring`（11）、`tests/pet-backend`（19）、`tests/pet-standalone`（29）、`tests/pet-standalone-route`（4，含"一次状态探活后 game_watch 读同一份缓存"）。

- **build 59**（2026-12-09 鱼你一起桌宠接入）：
  - **新后端 `petBackend=fish-withu`**：`lib/pet-backend.js` 新增第五档，走同进程 Cordis 服务而不是 HTTP——每次发送 `ctx.get('fishWithU')` 现取（插件重载即生效），调用 `say(text, { interrupt })`；没装/没启用记 `not-loaded` 软失败，页面没连上记 `not-connected`，都不伪装成网络故障。
  - **对端接口**：`dsh-fish-withu` 在 `apply()` 里 `ctx.provide('fishWithU', { say, clear, status, start, show, hide, openSettings })`，是它的唯一对外入口；循环回环服务器的一次性 token 不外借。
  - **设置页**：`显示在哪` 增加「鱼你一起（dsh-fish-withu）」，选中后显示「连接与测试」（`/dsh-game-companion/pet-fish-withu/status|test`），状态区分已连接 / 启动中 / 未启动 / 未加载，测试气泡经同一后端发出；不需要端口、令牌或盯屏开关。
  - **退避键**：`deliveryEndpointKey` 为它固定 `fish-withu@local`，不参与独立桌宠的 1s 租约与 2s 探活。
  - **测试**：`tests/pet-fish-withu`（6，路由 + 服务注入）、`tests/pet-fish-withu-client-wiring`（4，选项/归一化/面板）、`tests/pet-backend` 新增 6 条、`tests/delivery-outcome` 新增 1 条。

- **build 60**（2026-12-10 鱼你一起脚本层）：
  - **情绪与身体**：新增 `lib/fish-withu-script.js`（纯函数）。六标签按决策表翻译：`吓→surprised+〔＞＜〕`、`困→calm+〔闭眼〕`、`吃→happy+〔微笑〕`、`乐→happy+〔得意〕`、`尬→〔冷汗〕`、`疑→〔圈圈眼〕`；谜题提示带 `〔眼镜 竖食指〕`。`puzzled`/`curious` 不在她的七个情绪词里，只演不发。服务层补上 `emotion` 透传（SCRIPT.md 承诺过，之前被 wrapper 丢了）。
  - **两个专用开关**：`fishWithUScript`（默认开，标签→情绪+指令）、`fishWithUTone`（默认关，`(轻笑)`/`(喘气)`/`(叹气)`/`(清嗓子)`，仅 MiniMax speech-2.8 系列且会真的出声）。设置页在鱼你一起这一档显示，语气词随脚本开关禁用。
  - **字数**：她的 `bubbleMaxChars`（默认 26）把 `〔…〕` 也算进去，所以 `petSay` 在 shaping 前按指令长度减预算（`fishWithuLineLimit`）；谜题句不扣，宁可让提示拆成两条气泡。只给第一条气泡加指令（`scriptFirst`），后续分段不加。
  - **日志**：每次翻译写 `kind: fish-withu-script`（`cue`/`tone`/`emotion`/`dropped`/`chars`），`dropped` 区分 `budget`/`fact`/`segment`/`disabled`/`empty`。
  - **测试**：`tests/fish-withu-script`（13）、`tests/pet-fish-withu-script-wiring`（9）、`tests/pet-fish-withu-client-wiring` 增至 6、`tests/pet-backend` 增至 26（含 emotion 透传）。
