# 三通道音频（阶段 A）

> 默认关闭；`audioChannels` 留空时行为与旧版一致

## 1. 批次与落点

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
