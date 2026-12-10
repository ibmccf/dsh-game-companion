# 三通道音频

## 当前配置（P0–P3）

在 **肥鱼实况 → 声音与转写 → 音频通道** 选择音源、启用需要的通道，再点 **保存**。盯屏关闭时不会启动音频采集。「关闭所有音频通道」先修改表单，保存后应用；如果只需立即停止采集，可直接关闭侧栏的盯屏。

| 通道 | 设备与启用方式 | 可用范围 |
|---|---|---|
| 游戏 `game` | 选「跟随盯屏窗口」并启用、确认；或把游戏独立输出到虚拟线缆，在此选择对应的具体录音设备、启用并确认。窗口音源须匹配到实际盯屏窗口；具体设备缺失或同名时须重新选择。不支持系统回环或系统默认输入，也不会自动匹配虚拟设备或退回桌面混音。 | 只有经确认并实际采集到的游戏音频可以作为剧情素材；仍要通过回声、置信度等证据筛选。 |
| 桌面 `desktop` | 默认候选设备为系统回环，也可选具体输出。首次保存通道设置前，未配置的新安装不采音。 | 电平、标签和转写用于诊断，不进入剧情事实、线索或惊吓判断。 |
| 玩家 `player` | 默认关闭；手动启用后可用系统默认输入或具体麦克风。 | 用于玩家交互，不作为剧情来源。没有回声消除；可录到对话、游戏外放和桌宠朗读。 |

**远端的话音片段默认不发送。** 使用 DeepSeek 云端 ASR 或 `http-api`（包括本机 HTTP 地址），还要逐路勾选「允许此通道发送语音到远端 ASR」。该授权适用于当前所选的远端引擎/地址，更换服务前需重新核对。更换音源或关闭该路会清除授权；游戏路线还会清除已确认状态。切换 ASR 引擎后重新开启盯屏，撤回授权并保存后不再提交该路的新片段。云端 ASR 的音频授权不同于 DSH 会话发送文字/图片或字幕 OCR 的设置。

**旧配置。** 未配置 `audioChannels` 时，旧 `audioSource` 的桌面回环/能解析为现有输出设备的选择只作为未验证的桌面诊断，不作剧情、也不授权上传；旧麦克风不自动启动。旧 `trustAudioSource` 不能把任何音源升级为可信游戏音频。编辑并保存任一音频通道，或关闭全部并保存，即改用显式多路配置；保存其他表单项目不会触发迁移。

**配置字段。** `audioChannels` 仍是序列化 JSON 字符串，而不是 profile 中的原生数组。每项有 `channel`、`source`、`enabled`，可含 `deviceName`、`confirmed`、`allowCloud` 和原有的去重权重 `weight`。`source: "window"` 仅适用于 `game`，须 `enabled: true` 及 `confirmed: true`，不填写 `deviceName` 或 PID。数字设备索引用字符串；具体设备还需保存 `deviceName`，在正确的输入/输出分类内唯一匹配。游戏通道关闭时可不填音源；全部关闭也可用显式 `[]`。窗口音源示例（未授权远端）：

```json
[
  {"channel":"game","source":"window","enabled":true,"confirmed":true,"allowCloud":false},
  {"channel":"desktop","source":"loopback","enabled":true,"allowCloud":false},
  {"channel":"player","source":"default","enabled":false,"allowCloud":false}
]
```

具体设备的游戏条目则形如 `{"channel":"game","source":"7","deviceName":"Game Cable","enabled":true,"confirmed":true,"allowCloud":false}`；索引和名称以本机设备列表为准。

配置页的「已保存配置的路由」是计划，不是运行状态；「当前采集路由」及每路电平来自 Host 的实际采集，等待目标、缺组件或启动失败时会显示对应状态。不能单凭电平证明隔离。`game_speech status` 显示转写与各路队列丢弃计数；`game_events` 默认保留所有带来源的事件，按采集时间展示。可选 `foldAudioDuplicates: true` 只在本次读取折叠桌面/游戏的相似转写，不修改记录，也不合并玩家语音。

### Windows / 跟随盯屏窗口（P3）

1. 在 **画面与字幕 → 采集范围** 选「窗口区域」或「指定窗口（WGC）」，配置 **窗口目标**。全屏模式可以保存窗口音源，但不会采到游戏声音。仅填写标题或进程名还不够：盯屏必须实际匹配到目标窗口并由 Host 验证。
2. 在 **声音与转写 → 游戏音频** 选择「跟随盯屏窗口」，启用并确认；想使用远端 ASR 时再授权该路。确认和远端授权适用于盯屏匹配到的目标，切换目标前请重新核对。保存后打开盯屏；若修改了采集范围或窗口目标，保存并重新开启盯屏。
3. Windows 的 WASAPI 进程回环捕获的是**目标窗口所属进程及其子进程**，不是窗口内某个矩形或指定标签页；共享进程树的其他窗口、标签页也可能混入，同一浏览器不保证单标签页隔离。如果不能确认进程树中的声音适合作为目标游戏音频，请关闭游戏通道，或手动配置独立设备。没有自动回退。

**手动安装本地助手。** 需要 Windows 支持 WASAPI 进程回环及可在 Host 环境运行的 `dotnet`（.NET 8 运行时；自行构建时用 .NET 8 SDK）。可从插件源码目录执行：

```powershell
npm run build:window-audio
# 没有 npm 时，可直接执行等效命令：
# dotnet publish .\tools\window-audio-probe -c Release --no-self-contained -p:UseAppHost=false -o .\audio\window-audio-helper
# 或只在源码树构建（Release）
dotnet build -c Release .\tools\window-audio-probe
```

第一个命令将助手构建到插件运行目录 `audio/window-audio-helper/`；第二个命令在源码树产生 `tools/window-audio-probe/bin/Release/net8.0/WindowAudioProbe.dll`。Host 优先查找插件的固定路径 `audio/window-audio-helper/WindowAudioProbe.dll`，本地源码运行还可使用上述 `tools/` 输出。若助手位于其他目录，**在启动 Host 前**设置它继承的 `DSH_GAME_COMPANION_WINDOW_AUDIO_HELPER` 为 DLL 的绝对路径，例如：

```powershell
$env:DSH_GAME_COMPANION_WINDOW_AUDIO_HELPER = 'C:\tools\window-audio\WindowAudioProbe.dll'
# 从当前环境启动 DSH Host；已运行的 Host 需重启才能读取此环境变量。
```

环境变量覆盖固定查找路径；指定路径无效不会改用其他副本。移动助手时保留同目录构建产物（含 `.runtimeconfig.json` 和 `.deps.json`）。插件不自动构建、安装或下载助手；不依赖 OBS 或虚拟声卡。

**验证窗口路由。** 可参照[探针复测步骤](<../tools/window-audio-probe/README.md#三组复测>)，在已配置的窗口路线中观察游戏与桌面电平，并另验目标关闭或组件缺失时游戏路停止、桌面路不接管，以及关闭盯屏后采集停止。

### Windows / 虚拟线缆接线验证

1. 只给目标游戏选虚拟线缆播放端（VB-CABLE 为 `CABLE Input`）；桌宠及其他应用保持走实体扬声器或耳机。不要把虚拟线缆设为系统默认输出。
2. 设置里把 `game` 指向虚拟线缆录音端（`CABLE Output`）。把同一录音端监听到实际耳机或扬声器，再把 `desktop` 指向该实体设备的回环；否则桌面混音和玩家听到的声音可能都少了游戏。
3. 戴耳机分别用游戏、桌宠、物理麦克风播放/说三句不同的话。时间线应显示：游戏句 → 游戏和桌面；桌宠句 → 仅桌面；玩家句 → 仅玩家。随后停掉游戏专用设备，确认桌面仍工作且不接管游戏路。关闭盯屏，确认电平和新事件停止。

没有麦克风 AEC；使用虚拟线缆时，真实声卡串路、监听和延时仍需按此清单验收。

## 阶段 A 历史记录（以下行为非当前配置说明）

### 1. 批次与落点

| 批次 | 做了什么 | 落点 |
|---|---|---|
| A0 | 侧车从单 `STATE` 改为通道注册表：每通道独立 stream / segmenter / 事件队列 / 锁；新增 `/channels`、`/channels/start`、`/channels/stop`；事件 id 全局单调，`/events` 合并后按 id 排序 | `audio/service.py` |
| A1 | ASR 结果带 `channel`；单 worker 改为通道优先队列（game > player > desktop，同级 FIFO）；**每通道独立分段器**（首次使用时创建，未启用不耗资源）；game 与 player 进 ASR，desktop 只出电平/标签（省 CPU）。**2026-12-08 补**：标签原先在 `handleSpeechEvent` 与 `recentSummary` 两处被丢掉，跨通道去重因此从未生效；现在两跳都保留 |
| A2 | 路由探测：认出 `CABLE / VoiceMeeter / Virtual` 设备就把 game 指过去；没有虚拟声卡时 game 降级为与 desktop 同源，状态写 `alias(desktop)`，不报错；**Host 侧**在 `audioSource` 为空且启用 ≥2 通道时改用 `/channels/start`，单路仍走旧 `/start`。**2026-12-08 补**：启动前先 `GET /devices` 解析路由，虚拟设备按**索引**启动（侧车只认索引），降级写 `kind:'audio-channels', mode:'degraded'`，状态行与配置页都显示当前路由 |
| A4 | 跨通道去重加时钟偏差容忍（默认 0，调用方传 150ms；显式窗口不被暗中加宽） | `lib/audio-channels.js`、`index.js` |
| A3（部分） | 玩家提问即作废队列（`segmentSeq` 自增）并**取消独立桌宠的当前世代**（`updateStream({cancelled:true})`，generation/seq 前移），记 `playback-interrupt`；**pre-roll** 按 `asrPrerollMs`（默认 0＝关）在每段语音前补 ≤200ms 音频。**2026-12-08 补**：watch 模式同样生效（原先把调用挡在 `if (!puzzleMode()) return` 之后）；新增 `petInterruptOnVoice`（默认关）让麦克风出声也能打断 | `index.js` `notePlayerAsk`/`interruptPetPlayback`、`audio/asr_runtime.py` `_take_preroll` |

## 2. 接口

```
GET  /channels                 -> {"channels":[{"channel","running","source","startedAt","lastError","events","frames"}]}
POST /channels/start           -> {"channels":[{"channel":"game","source":"loopback"}]}
POST /channels/stop            -> {"channels":["desktop"]}   # 空数组=全部
GET  /events?since=N           -> 三通道事件按 id 合并
GET  /health                   -> 旧字段 + "channels"
```

旧的 `POST /start`（单流）仍然可用，并在状态里以 `game` 通道出现。

## 3. 已验证（2026-12-07）

| 项 | 结果 |
|---|---|
| 侧车通道冒烟 | `ocr\\venv\\Scripts\\python.exe audio/test_channels.py` 8 项全 PASS：/health 含 channels、空表、未知通道被拒、缺设备失败但不崩、进程存活、/events 游标、旧 /start 仍报错、失败通道不留 running |
| ASR 优先队列 | `ChannelQueue` 入队 desktop/player/game，出队顺序 `game, player, desktop`；未知标签归一为 game |
| Host 侧 | 通道标签透传、时钟偏差 150ms、提问打断均有断言（`tests/audio-wiring.test.mjs`、`tests/audio-channels.test.mjs`，共 21 例） |
| 分段器隔离 | 假分段器自测：`game`/`player` 各自实例、同名复用、出队顺序 `game→player→desktop` |
| 合成声源 | `source: "synthetic"`（440Hz 正弦，无需设备）跑通完整采集：两条通道并行、事件带 `channel`、id 全局递增、停一条另一条继续；**旧单流 `/start` 路径同样跑通**（事件带 game 通道、`/stop` 复位）；共 16 项冒烟全 PASS |

## 3.1 取消请求为什么会被接受（静态核对）

桌宠 `Core.cs` 的流状态校验：`input.Seq <= LastSeq` 才拒（`stale-seq`），`input.Generation < CurrentGeneration` 才拒；随后 `LastSeq = Seq`、`CurrentGeneration = Generation`，若 `cancelled` 则把 `CancelledUpTo` 抬到该世代并丢弃该世代未播任务。插件侧每次取消都把 generation 与 seq 各前移 1，因此既不会撞 stale-seq，也不会被判定为旧世代；后续新消息使用前移后的 generation，仍等于 `CurrentGeneration`，不会被误丢。

> **端到端已跑通（2026-12-07 深夜，真实 Pet.exe + HTTP）**：
> - `POST /v1/messages` generation 1 → `accepted:true, playing`
> - `POST /v1/streams/dsh-game-companion/state` generation 2 / seq 1 / cancelled → 200，`cancelledUpTo:2`、**`droppedMessages:1`**（排队那条真的被丢掉）
> - 复用 seq 1 → **409 `stale-seq`**；取消后再用 generation 2 发消息 → **409 `stale-generation`**（规则是「必须大于 cancelledUpTo」）
> - 改用 generation 3 发送 → 200 接受
>
> 打断本身有开关 `petInterruptOnAsk`（默认 true）：关掉即回到「让这一句说完」的旧行为。
>
> 因此插件每次取消用 `G+1`、后续消息用 `G+2`；早先写的「端口不可达」是我自己的启动参数问题（缺 `--port`），与本机环境无关。

## 3.2 合成声源为什么重要

没有声卡时，A0 的采集线程以前只被「启动失败」路径覆盖过。加 `synthetic` 后第一次真正跑了采集循环，并当场抓到一个真 bug：重构把全局 `STATE[` 换成参数 `state[` 之后，循环里的分类结果也赋值给 `state`，把状态字典覆盖成字符串——真采集会在 10 帧后崩掉，而此前的无设备冒烟完全看不出来。现在分类变量改名 `sound_state`，并由 13 项检查守住。

## 4. 未验证 / 已知边界

1. **没有真实声卡联调**：本机没有虚拟声卡，`game` 通道目前只能走 loopback；A2 的「探测到 CABLE 就指过去」有单测与启动期真实探测，但没有一台装着虚拟声卡的机器验证过采集本身。
2. **desktop 不喂 ASR，player 按需**：每通道已有独立分段器，`game` 与 `player` 进转写队列；`desktop` 只出电平与标签，因为系统通知/音乐每多一条就要多跑一次 CPU 转写。麦克风默认关，打开才产生这份开销。
3. **打断只作废队列并取消世代，不保证喇叭立刻静音**：独立桌宠收到 `cancelled` 后会丢弃未播消息，但正在合成的 SAPI 语音是否立即停止，取决于应用侧实现，本机未实测。
4. **多路只改启动方式**：`audioSource` 为空且启用 ≥2 通道时 Host 走 `/channels/start`；声卡与三路真实采集仍无设备可验，且该模式下 sidecar 的 sound tagger 不随通道启动（记录为未实测）。
5. **没有 AEC**：麦克风外放仍会收进游戏与 TTS，默认关；所以 `petInterruptOnVoice` 默认也关——没有回声消除时，自己的 TTS 会把麦克风喂回来，一开就自打断。

## 5. 2026-12-08 补完的三处

| 问题 | 表现 | 修法 |
|---|---|---|
| 通道标签丢在两跳 | `handleSpeechEvent` 只把文本/情绪写进队列，`recentSummary` 也不转发 `channel`，于是每一行都像 `game`，`dedupeSpeechByChannel` 永远只看到一种来源 | 两处都保留标签；`tests/audio-wiring.test.mjs` 两句断言守着 |
| 路由只活在单测里 | `resolveRouting` / `describeRouting` 从未被 `index.js`、`client.js` 调用，配置三路时不会探测，也不会显示降级 | 启动前探测 `/devices`，按索引启动虚拟设备，降级写决策日志并在 `game_audio status` 和配置页显示 |
| 打断只在解谜模式 | 调用被 `if (!puzzleMode()) return` 挡住，默认配置下提问不打断 | 提前到模式判断之前；另加 `petInterruptOnVoice`（默认关）接麦克风出声，2.5 秒去抖 |

**新增单测**：`tests/audio-routing.test.mjs`（4 例：虚拟设备带索引、无设备降级、纯名称兼容、禁用通道不启动）。
