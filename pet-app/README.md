# 肥鱼实况 · 独立 Windows 桌宠（standalone-pet）

一个独立运行的 Windows 桌面宠物：透明置顶、托盘控制、本机 HTTP JSON 协议接收肥鱼实况的已授权文本，负责分段显示、离线中文语音与动作提示。它是 dsh-pet 桌宠、Webhook 之外的**又一个可选输出后端**，不替代现有链路，也不修改 DSH 插件代码。

当前版本 **v1.6.0**（云语音按模式分档：Azure / Qwen / HTTP 各存一份，切换不再互相覆盖），变更见文末「版本」。

![桌宠与气泡](docs/screenshot.png)

![设置窗口](docs/settings.png)

---

## 1. 快速开始

构建（Windows PowerShell 5.1 或 PowerShell 7 均可）：

    powershell -ExecutionPolicy Bypass -File build.ps1

产物：

    dist\Pet.exe        单文件、x64、winexe（无控制台窗口），内置透明形象与图标

运行（绿色版，双击或命令行）：

    run.cmd
    rem 或直接
    dist\Pet.exe
    rem 指定独立端口/数据目录做联调
    run.cmd --profile dev --port 17895 --data-dir "%TEMP%\dsh-pet-dev"

首次运行会自动生成：

    %LOCALAPPDATA%\dsh-standalone-pet\config.json      配置 + 配对令牌（token）
    %LOCALAPPDATA%\dsh-standalone-pet\logs\pet.log     运行日志（不含发言原文）

使用非 default profile 时数据目录为：

    %LOCALAPPDATA%\dsh-standalone-pet\profiles\<profile>\

托盘菜单是唯一交互入口（桌宠默认鼠标穿透）：显示/隐藏、静音、跳过当前播报、移动模式、设置、打开日志目录、复制配对令牌、退出。托盘双击 = 显示/隐藏。

---

## 2. 环境与依赖

- Windows 10/11 x64；本次验证机为 Windows 10 22H2 (19045)，2560x1600 @ 200% 缩放。
- .NET Framework 4.8（系统自带），用系统 csc 编译：C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe（C# 5 语法）。
- 离线语音：System.Speech（SAPI），本机验证音色 Microsoft Huihui Desktop (zh-CN)。未安装中文语音时自动降级为纯文本，气泡照常显示。
- 系统未安装 npm/pnpm，本项目完全不用 Node。

---

## 3. 目录结构

    standalone-pet\
      build.ps1                csc 构建脚本（x64、winexe、内嵌资源）
      run.cmd                  启动入口（绿色版）
      selftest.ps1             无人工干预自检（111 项断言）
      README.md
      assets\
        builtin_pet.png        内置透明占位形象（可替换）
        pet.ico                托盘/程序图标
        app.manifest           Per-Monitor V2 DPI、asInvoker
        make_assets.py         素材再生成脚本（Pillow，可选）
      src\                     C# 5 源码（模块化）
        Program.cs             入口、命令行、单实例、全局异常
        PetHost.cs             宿主：UI 定时器、HTTP/语音/窗口/托盘接线、配置持久化
        Native.cs              Win32、UpdateLayeredWindow、分层表面（32bpp 预乘 alpha）
        PetWindow.cs           透明置顶主窗、气泡布局合成、穿透/移动模式、DPI
        Bubble.cs              气泡渲染（纯文本、圆角、尾巴、语音/静音标记）
        Sprite.cs              内置/本地图片加载、缩放、失败回落
        Tray.cs                托盘图标与菜单
        SettingsForm.cs        设置窗口（形象、气泡、语音、连接）
        Core.cs                协议状态机：队列、代次、租约、播放、事件、取消
        Protocol.cs            v1 字段校验（类型/白名单/长度/截止时间）
        HttpServer.cs          127.0.0.1 HTTP 服务（手写解析，无需 URL ACL）
        Speech.cs              SAPI/静音/云适配器（桩 + HTTP）、STA 语音线程、超时降级
        Config.cs              配置、路径、令牌
        Json.cs                无依赖 JSON 读写
        Log.cs                 文件日志（只记长度与原因）
        Events.cs              有界事件环 + 游标
        TextSegmenter.cs       中文分段、预算截断
        Model.cs / Clock.cs / AppInfo.cs / AssemblyInfo.cs
      docs\
        screenshot.png         桌宠 + 气泡实拍
        settings.png           设置窗口实拍（200% DPI）
        selftest-result.txt    本机最近一次自检完整输出
      dist\Pet.exe             构建产物

---

## 4. 构建

    powershell -ExecutionPolicy Bypass -File build.ps1
    powershell -ExecutionPolicy Bypass -File build.ps1 -Clean

脚本行为：定位 csc（Framework64 / Framework 兜底）；从 GAC 解析 System.Speech.dll；编译 src\*.cs；引用 System/System.Core/System.Drawing/System.Windows.Forms；内嵌 builtin_pet.png（资源名 PetSprite.png）、pet.ico、清单；输出 dist\Pet.exe。本次干净构建：275,968 字节，x64（PE 0x8664），约 0.5 秒。

注意：若 dist\Pet.exe 正在运行，构建会因文件占用失败；先托盘退出再构建。

---

## 5. 配置（config.json）

修改方式：托盘「设置…」；或退出应用后编辑 config.json；端口修改会立即重启监听。端口被占用时托盘会弹气泡提示，设置内可更换端口。

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| port | 17890 | 仅绑定 127.0.0.1 |
| token | 自动生成 | 48 位十六进制，Bearer 鉴权；托盘可复制 |
| requireToken | true | false 时关闭鉴权（不建议） |
| visible / muted | true / false | 显示与静音；随配置持久化 |
| clickThrough | true | 鼠标穿透；移动模式会临时关闭并在拖拽后恢复 |
| alwaysOnTop | true | 始终置顶 |
| excludeFromCapture | false | Win10 2004+ 从屏幕捕获排除（默认关） |
| petSize | 190 | 形象逻辑像素（按 DPI 放大） |
| imagePath | 空 | 空 = 内置形象；支持 PNG/JPG/BMP/GIF，加载失败自动回落 |
| bubbleWidth | 320 | 气泡最大宽度（逻辑像素） |
| segmentChars | 36 | 每段可见字符预算 |
| displayBudgetChars | 120 | 单条消息总显示预算，超出截断并标注「节选」 |
| maxTextChars | 400 | 单条消息最大可见字符（超出 413） |
| minReadMs / readMsPerChar | 900 / 60 | 分段最短停留与阅读时长 |
| maxPendingMessages | 2 | 当前播报之外最多等待条数 |
| defaultLeaseMs | 3000 | 协议默认租约（状态消息可覆盖） |
| maxEventHistory | 1000 | 事件环容量 |
| includeEventText | true | 事件是否带分段文本（供回声匹配；日志始终不含原文） |
| positionX / positionY | -1 | 拖拽后保存的位置；-1 用右下角默认位置 |
| logLevel | info | debug/info/warn/error/silent |
| speech.engine | sapi | sapi / silent（仅文字）/ cloud（适配器） |
| speech.voice | Microsoft Huihui Desktop | 配置名 → zh-CN → 首个可用，三级兜底 |
| speech.rate / volume | 0 / 90 | -10..10 / 0..100 |
| speech.cloudMode | stub | stub（不联网、可模拟超时）/ http / azure / qwen |
| speech.cloudProfiles.{azure,qwen,http} | 每档独立 | **每个云模式一份**：endpoint / key / region / model / voice / timeoutMs / fallbackLocal。切模式只切视图，互不覆盖 |
| speech.cloudProfilesVersion | 2 | 2 = 按模式分档；读到 1（旧的平铺字段）时自动把旧值迁进当时选中的那一档 |
| speech.cloudEndpoint / cloudKey / cloudVoice | 空 | **兼容镜像**：活动档的副本，供引擎与旧版读取器使用；写盘时跟随活动档 |
| speech.cloudModel | 空（按 qwen 默认 qwen-audio-3.1-tts-flash） | 仅 qwen 模式使用；镜像字段同上 |
| speech.cloudRegion | eastasia | 仅 azure 模式使用；镜像字段同上 |
| speech.cloudTimeoutMs / cloudStubDelayMs | 1200 / 2600 | 云超时（azure 下限 3 s、qwen 下限 6 s）；桩延迟（大于超时即触发降级） |

> 云凭据按模式分开存放（v1.6.0）：配好 Qwen 再配 Azure 不会互相清空。设置页切换「云模式」时先把当前可见字段存回原档，再载入目标档；`check-config.ps1` 可离线验证这一行为（约 1 秒，不启动第二个桌宠）。

---

## 6. 本机协议 v1

基址 http://127.0.0.1:<port>，只监听回环地址，非回环来源直接拒绝。除 GET /v1/status 外均需 Bearer 令牌：

    Authorization: Bearer <token>
    X-Pet-Token: <token>            （兼容写法）

### 6.1 端点

| 方法与路径 | 用途 |
| --- | --- |
| GET /v1/status | 协议版本、实例、端口、状态、能力、当前播放、统计；免鉴权 |
| POST /v1/messages | 提交一条消息，快速确认；显示与语音异步执行 |
| POST /v1/streams/{streamId}/state | 更新代次/序号/租约或取消当前代 |
| GET /v1/events?after=&limit= | 按游标取显示/语音/完成/丢弃事件 |
| POST /v1/control | 扩展：显示/隐藏、静音、跳过、移动模式、穿透、置顶、切换语音、打开设置、退出 |
| GET /v1/health | 轻量健康检查（ok/ready/port） |

### 6.2 消息字段

必需：messageId（1..128，[A-Za-z0-9._:-]）、streamId（1..64，同字符集）、generation（非负整数）、text（1..maxTextChars 可见字符，禁止控制字符）。

可选：kind（comment|hint|system|test|alert|narrative，默认 comment）、priority（0..100，默认 50）、speak（bool，默认 true）、emotion（neutral|happy|curious|surprised|sad|excited|puzzled|calm，默认 neutral）、startBy（epoch ms，第一段仍值得开始的截止）、expiresAt（epoch ms，整条硬截止）。

限长：请求体 ≤ 32 KB；同 messageId 同内容幂等返回（duplicate=true），同 ID 异内容 409 duplicate-conflict。

### 6.3 错误码

| HTTP | error | 说明 |
| --- | --- | --- |
| 400 | invalid-json / invalid-body / invalid-<field> | 解析或字段校验失败 |
| 401 | unauthorized | 缺少或错误令牌 |
| 404 | not-found | 未知路由 |
| 405 | method-not-allowed | 方法不允许 |
| 409 | duplicate-conflict / stale-generation / stale-seq | 幂等冲突或代次/序号落后 |
| 410 | expired / start-by-passed | 已过期 |
| 413 | text-too-long / body-too-large | 文本或请求体超限 |
| 429 | queue-full | 等待队列已满 |

### 6.4 代次、租约与取消

- 每个 streamId 维护 currentGeneration、lastSeq、cancelledUpTo、leaseMs。
- 状态更新需 seq 单调递增；落后 seq 返回 409 stale-seq。
- generation 小于当前值返回 409 stale-generation；大于当前值即升代，旧代排队/正在播的消息立即丢弃（事件 dropped reason=generation-changed）。
- 状态带 cancelled=true 时取消该代及更旧消息（reason=stream-cancelled）。
- leaseMs>0 时必须在到期前续约；连续 leaseMs 无续约即取消当前代（dropped reason=lease-expired，并产生 leaseExpired 事件）。续约需新代次。
- 停止盯屏 / 切换后端 / 换源时由调用方主动升代或 cancelled=true。

### 6.5 事件

类型：bubbleShown、bubbleHidden、speechStarted、speechEnded、speechFailed、speechSkipped、completed、dropped、streamState、leaseExpired。

事件字段：id（单调）、ts（UTC ms）、type、messageId、streamId、generation、segmentIndex/segmentCount、chars、text（默认包含）、reason、latencyMs、durationMs。bubbleShown 带首屏 latencyMs；speechStarted 带首音 latencyMs。

游标：GET /v1/events?after=N 返回 id>N 的事件，next=本批最后一个 id，last=最新 id，firstAvailable=环内最早 id；断档时 cursorReset=true（调用方重新同步）。

### 6.6 控制动作（扩展）

show / hide / toggle-visible、mute / unmute / toggle-mute、skip、move-mode、click-through、always-on-top、speech（可带 engine/cloudMode/voice/rate/volume/cloudTimeoutMs/cloudStubDelayMs）、settings、quit。响应带最新 state。该接口用于托盘等价操作、自检与后续插件直接静音/跳过；原方案四个端点保持不变。

### 6.7 调用示例（Windows PowerShell）

    $token = (Get-Content "$env:LOCALAPPDATA\dsh-standalone-pet\config.json" -Raw | ConvertFrom-Json).token
    $body = @{ messageId = "demo-1"; streamId = "demo"; generation = 1; kind = "test"; priority = 60; speak = $true; text = "盯屏已连接，我在这儿呢。" } | ConvertTo-Json -Compress
    Invoke-RestMethod -Uri "http://127.0.0.1:17890/v1/messages" -Method Post -Headers @{ Authorization = "Bearer $token" } -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))
    Invoke-RestMethod -Uri "http://127.0.0.1:17890/v1/events?after=0" -Headers @{ Authorization = "Bearer $token" }

---

## 7. 显示、分段与播放行为

- 分层窗口：UpdateLayeredWindow + 32bpp 预乘 alpha，无纯色抠图；样式 WS_EX_LAYERED | WS_EX_TOOLWINDOW | WS_EX_NOACTIVATE | WS_EX_TOPMOST，默认加 WS_EX_TRANSPARENT 实现鼠标穿透。
- 移动模式：托盘开启后临时去掉穿透、拖拽移动，松手自动恢复穿透并保存位置。
- DPI：Per-Monitor V2 清单；按窗口 DPI 重算形象、气泡、字号；显示器变化重新布局。
- 分段：按段落/句末标点切分，超段按逗号/空格/字素兜底；段内按像素换行；单条消息总预算 120 可见字符，超出截断并在末段加省略号 + 气泡「节选」角标。文本只按纯文本渲染，绝不解析 HTML/Markdown。
- 播放：首段立即显示；后续段在「语音播完 + 最短阅读时间」后推进；静音时按阅读时间推进。
- 语音：SAPI 离线合成在专用 STA 线程 SpeakAsync；音色三级兜底；云端异常/超时（默认 1200 ms，azure 下限 3 s、qwen 下限 6 s）产生 speechFailed，气泡继续按文本时间推进。
- 云语音：Azure 走 SSML `express-as`；Qwen（百炼 `qwen-audio-3.1-tts-flash`）走 `instruction` 情绪句。两者都把 WAV 缓存到 `tts-cache/`，同一句第二次直接出声；情绪词仍由插件给，上层不变。
- 静音：立即停止当前语音，气泡保留；跳过：清空当前与等待并停止语音。
- 队列：当前 1 条 + 等待最多 2 条；高优先级可抢占当前；同级新消息替换等待项；过期/过 startBy 的等待消息直接丢弃并记事件。
- 单实例：命名 Mutex；第二个进程唤醒已有实例后退出。
- 隐私：日志只记录 messageId、长度、原因、耗时；事件文本用于回声匹配，可关闭。

---

## 8. 自检（selftest.ps1）

无人工干预，覆盖 11 组共 **111 项**断言：

    powershell -ExecutionPolicy Bypass -File selftest.ps1
    rem 可选：-Port 17891   -DataDir <目录>   -RunFromOriginal

覆盖：构建产物与启动、协议版本/地址/鉴权、令牌、单实例、短消息首屏/首音、幂等与冲突、真实 SAPI 静音（气泡保留、语音跳过）、解除静音恢复朗读、两句分段与拼接还原、长文截断与预算、事件游标与单调性、云桩语音与超时降级、跳过（含正在播放的语音立即停止）、代次升代/旧代拒收/落后 seq、租约过期与重新握手、显式取消、输入校验（JSON/类型/白名单/长度/过期/超大包/未知路由/未知动作）、显示/穿透/移动模式控制、退出与端口释放、日志不记录原文。

说明：默认把 dist\Pet.exe 复制到 %TEMP%\dsh-standalone-pet-selftest-<port>\ 后启动，避免受限终端（容器/沙箱/部分安全软件策略）对工作区可执行文件的降权；使用同一二进制。用 -RunFromOriginal 可原地运行。

### 本机实测（2026-12-07 07:36，Windows 10 22H2 x64，2560x1600 @ 200%，Huihui）

    结果      : 111 passed / 111 total，RESULT: PASS，exit 0
    构建      : dist\Pet.exe 275,968 bytes（x64，干净构建）
    启动      : 1,611 ms（进程启动 -> /v1/status 200），应用内部 ready 720 ms
    语音      : available=true，voice=Microsoft Huihui Desktop
    首屏      : 390 ms 端到端 / 22 ms 应用内 latencyMs
    首音      : 404 ms（发送 -> speechStarted）；speechEnded 3,574 ms
    分段      : msg-1=1 段、msg-2=2 段、msg-3=3 段（174 字截断到 120 字）
    跳过/静音 : 跳过延迟 3 ms（播放中语音 1 ms 停止）；静音只跳过语音、气泡保留
    云适配器  : 桩首音 110 ms；cloud-timeout 降级为文本通过
    日志      : 不包含发言原文，len= 记录 25 条

完整输出见 docs\selftest-result.txt。

### 受限终端的已知现象（本机环境）

本会话的 DSH 工具运行在受限容器里：工作区内的未签名 exe 启动后被降权，SAPI 报「系统上未安装语音，或没有当前安全设置可用的语音」，且无法写 %LOCALAPPDATA%。把同一份 Pet.exe 复制到 %TEMP% 或正常桌面运行即恢复正常（实测 speechAvailable=true、Huihui 合成成功）。这不是应用逻辑或位数问题；自检默认复制运行即为此设计。真实用户从资源管理器/run.cmd 启动不受影响（已用默认数据目录验证）。

---

## 9. 已知限制

- 云 TTS：Azure 与 Qwen 都会真实联网合成并播放，失败或超时降级为纯文本气泡。Qwen 每句要两次往返（合成 + 下载 WAV），首句通常比 Azure 慢；同一句有缓存后接近 0 延迟。启用前需确认地域、密钥、音色与费用。
- 静态形象 + 轻微浮动/说话声波/情绪角标；无 Live2D、口型、多动作。
- 情绪只影响角标颜色/符号，不修改 SAPI 音色参数。
- 事件环 1000 条，事件默认含分段文本（用于回声）；日志始终不含原文。
- 独占全屏游戏、锁屏/安全桌面下的置顶与可见性由 Windows 决定；不注入游戏进程。
- excludeFromCapture 仅 Win10 2004+ 有效，默认关闭。
- 无开机自启、安装包、自动更新；令牌明文保存在用户配置目录，请勿同步该目录。
- 设置窗口为基础 WinForms 表单，已按当前 DPI 手工缩放；混合 DPI 多屏的极端摆放未做穷举验证（主窗已实现 Per-Monitor V2 与工作区夹取）。
- 气泡位于屏幕最上方时会被工作区夹取，极端位置可能压缩显示。
- 云模式首次切换到可用状态约有几十毫秒初始化时间，自检按可用性轮询。

---

## 10. 插件侧接入 standalone 后端时需要确认的接口点

1. 配对方式：插件直接读取 %LOCALAPPDATA%\dsh-standalone-pet\config.json 的 token，还是由插件设置页写入/托管令牌？是否需要独立的 pairing 接口而不是读文件？
2. 事件文本与回声：回声登记用 bubbleShown.text 还是 speechStarted.text？两种粒度都登记还是只登记实际播报段？事件文本是否允许关闭。
3. 队列策略：maxPendingMessages=2、同优先级替换等待项、优先级 80 的提示抢占自动评论，是否符合实况节奏；是否需要「只在段间抢占」。
4. 租约与代次：插件是否按 1 秒续约、leaseMs=3000？停止盯屏/切后端/换源时由插件升代（generation+1）还是显式 cancelled？两侧重启后的代次起点如何约定。
5. startBy / expiresAt 策略：普通陪看、玩家提示分别给多少毫秒；是否按内容类别配置。
6. 控制接口：插件是否需要直接调用 /v1/control 做静音/跳过，还是只让用户走托盘。
7. 端口与就绪：固定 17890 是否可接受；是否需要自动挑选空闲端口并在设置回显；/v1/status 是否要额外暴露「配对失败/协议不兼容」的显式状态。

---

## 11. 版本

- v1.6.0：**云凭据按模式分档**——`speech.cloudProfiles.{azure,qwen,http}` 各存 endpoint/key/region/model/voice/timeout，旧的平铺配置自动迁入当时选中的那一档；设置页切换云模式先回存再载入。可用 `check-config.ps1` 离线验证。`- v1.5.0：**Qwen 云端语音**（百炼 `qwen-audio-3.1-tts-flash`，北京）：非流式 HTTP 合成后下载 WAV 播放，复用 Azure 的缓存与 winmm 通道；服务返回的流式 WAV 头长度是占位值（约 2 GiB），落地前会按实际字节改写，否则播放器与时长解析都会拒绝；情绪改走 `instruction`（8 档映射），音色默认 **叶知晴 `yezhiqing_v3.1`**；超时下限 6 秒；`--tts-test --mode qwen` 可单独验证 key 与音色，失败会写日志。
- v1.4.1：配置改到不随程序更新的位置并自动迁移；日志菜单改为内置查看器；保存失败会当场提示；云端语音合成后直接播放，缓存写不进去也能出声；云超时下限提到 3 秒。`r`n- v1.4.0：**内置形象换成新的看板娘**；**点击宠物**会压缩回弹并播放合成音效；**右键宠物**弹出与托盘相同的菜单（移动模式下生效）；尺寸改为 **50%–200% 比例**（原尺寸=100%）；移动模式改为默认开启；设置里新增**「云失败时改用本地音色」**开关（默认关）；设置 → 语音 里有**语音测试**：填一句台词，点一下就让宠物显示气泡并按当前引擎念出来（不用先保存）。
- v1.3.0：**Azure 云端语音**——SSML express-as 情绪（8 档情绪各自映射到 cheerful/sad/angry/gentle/serious）、WAV 缓存（同样的句子第二次 0 延迟）、播放走 winmm；Pet.exe --tts-test --style happy 可以单独验证 key 与音色。
- v1.2.0：**常驻移动模式**（托盘勾选后一直有效，无需每次重开）；只有宠物身上的不透明像素可拖，气泡与空白保持点击穿透；**气泡不再挤动宠物**——宠物锚点固定，气泡允许越出屏幕左右边缘，贴近屏幕上沿时自动翻到宠物下方；`Ctrl+Alt+P` 临时把整窗变成纯图片（再按一次恢复）。
- v1.1.0：V4 素材包（`manifest.json` + 分层合成、眨眼、呼吸、口型）、协议 `expression`/`motion`、33ms 动画定时器（30fps 目标，日志里每 5 秒报一次实测帧率）、设置页素材包选择器与许可行。
- v1.0.0：透明置顶静态桌宠、托盘、单实例、气泡分段/截断、SAPI 离线语音、静音/跳过、代次/租约/取消、事件游标、输入校验与鉴权、云 TTS 适配器与超时降级、设置（含本地图片）、自检脚本与文档。

## V4 素材包（实验）

分层 PNG 素材包：`manifest.json` + body/mouth/eyes 三层。自带一份几何占位包
`assets/placeholder-pack`，可直接校验：

```powershell
pet-app\dist\Pet.exe --validate-pack "pet-app\assets\placeholder-pack"
```

规范与字段见 `docs/pet-pack.md`。渲染（分层合成、眨眼、呼吸、口型）已落地：在配置里填 `petPackPath` 后重启即用；不填、或包校验失败时仍显示内置图。
