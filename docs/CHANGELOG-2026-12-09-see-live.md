# 借鉴 dsh-pet-see-live 的三项落地 · 2026-12-09

来源：2026-12-09 一次内部工程调研（对象为开源项目
[dsh-pet-see-live](https://github.com/Camus2001/dsh-pet-see-live)，调研记录不随仓库发布）的落地清单，
两项 P0（拼图时间轴、数据去哪了）与一项 P2（投递结果五分类 + 端点级退避）。
三项都是**自己实现**，没有复制对方代码（引用边界与第三方声明见 [NOTICE](../NOTICE)）。
BUILD 56 → **57**。

## 改了什么

| # | 调研项 | 改法 | 配置项 |
| --- | --- | --- | --- |
| 1 | P0 拼图 manifest 加相对时刻与整段跨度 | `game_look frames:N` 每格清单加 `+Xs`（相对第一格）与整段跨度头；`cell:"03"` 放大结果带相对时刻；唤醒拼图文本用同一段头 | 无新增（`sheetColumnsPolicy` 等不变） |
| 2 | P0 README「数据去哪了」 | README 新增一节：本机落盘位置与保留策略、音频不落盘、三条会离开本机的路径、删干净的方法、不做什么 | 无 |
| 3 | P2 投递结果五分类 + 端点级退避入日志 | OK / SKIP / SOFT-FAIL / THROTTLE / FAIL 五类判定；按端点 30s×2^(n-1)、上限 5 分钟退避；全部写进 `pet-delivery` 决策日志，状态面显示五类计数与剩余退避 | 无新增（阈值是模块常量） |

## 关键实现点

### 1. 拼图时间轴

- 新纯函数在 `lib/sheet-plan.js`：
  - `sheetTimeline(frames)` → `{ count, offsets, spanSec }`，锚点是第一格 `at`，时间回溯夹到 0；
  - `formatOffsetSeconds(sec)` → `+2.5s`（<10 秒保留一位小数，≥10 秒取整）；
  - `formatSpanSeconds(sec)` → `4.2 秒` / `13 秒`（同一条取整规则）；
  - `sheetManifestHeader({ count, spanSec })` → `共 N 格 · 整段跨度 X 秒 · 编号 1→N 为时间顺序（+Xs = 相对第 1 格）`。
- 清单行从 `cell 03 | 09:41:12 | 6.3s前 | Δ8.4% | 换镜` 变成
  `cell 03 | 09:41:12 | +2.5s | 6.3s前 | Δ8.4% | 换镜`。
- 动机：时钟只说明「几点」，说明不了「隔多远」——九格连闪两秒与每五秒一格在纯时钟清单里长得一样。
  `game_look` 的工具描述、系统提示里的 frames 说明、`LOOK_OUTPUT` schema 都同步更新，
  避免模型只看到字段却不知道 `+Xs` 的含义。

### 2. 数据去哪了

- README 新节按「玩家能一句话回答会不会上传」写：**没有遥测、没有云同步、没有自动更新**；
  只有进入模型上下文的那点材料（唤醒附图、屏幕文字、语音转写、记忆摘要）随 DSH 会话发给模型服务。
- 明确三条会离开本机的路径，且都由玩家配置决定：① 模型会话；② `asrEngine=http-api` 的音频片段；
  ③ 独立桌宠的云语音（默认 `stub` 不联网，且只发气泡文字）。
- 与代码对齐：落盘位置来自 `lib/capture.js`（`%TEMP%\dsh-game-companion\frames`）、
  `lib/retention.js`（`keepFrames` / 档位换算）、`index.js`（`logs/` 与 `memory/`）、
  `audio/asr.py`（内存 WAV，不落音频文件）。

### 3. 投递五分类与端点退避

- 新增 `lib/delivery-outcome.js`：

  | 结果 | 判定 | 计退避 |
  | --- | --- | --- |
  | `OK` | `result.ok === true` | 清零 |
  | `SKIP` | `off` / 空文本 / `token-missing` / `no endpoint` / 退避期内主动跳过 | 否 |
  | `SOFT-FAIL` | HTTP 2xx 但 body `ok:false` / `accepted:false`（dsh-pet 的 `/broadcast` 就是这样） | 是 |
  | `THROTTLE` | HTTP 429 或 5xx | 是 |
  | `FAIL` | 401/409/410/413、超时、`ECONNREFUSED` 等硬失败 | 是 |

- `pet-backend.js` 的失败对象补 `httpStatus / softFail / code`，这是「200 也可能失败」那一层的唯一依据；
  URL、超时、生命周期表、协议都没动，既有调用方与测试保持兼容。
- `deliverPetLine`：发送前查端点 gate（退避期内直接记 `backoff-skip` 不发送），
  发送后 `classifyDelivery` → 端点级 `record`，日志带
  `outcome / code / endpoint / httpStatus`（失败再加 `attempt / backoffMs / retryAt`）。
- `endpoint` 是脱敏键：webhook 地址去掉 userinfo/query/hash，令牌不会进日志；
  退避表按端点隔离，关掉的独立桌宠不会连带静音玩家同时配置的 webhook。
- 不做本轮阻塞重试：气泡本身 20–45 秒就过期，等 30 秒退避再发已经是旧台词；
  退避只负责「别再喂一个正在失败的端点」。
- 状态面：`game_watch status` 的 `pet.delivery` 给 `{ endpoint, counts, backoffMs?, attempts? }`；
  工具结果的可读文本只在有非 OK 结果或退避时多一行，不刷屏。

## 验证口径（下一局 / 下一张拼图）

| 指标 | 之前 | 目标 |
| --- | --- | --- |
| 问「这几格是连续变还是中间停过」 | 容易答成同一瞬间 | 回答引用 `+Xs` 与整段跨度 |
| `decisions-*.jsonl` 的 `pet-delivery` | 只有 `failed` + error 字符串 | 每条带五分类 `outcome`（及退避字段） |
| 桌宠关掉再开 | 静默，无法区分原因 | 先出现 `failed/backoff-skip`，恢复后 `accepted`；状态面计数对得上 |
| 玩家问「会不会上传」 | 要翻代码 | README 一节直接回答 |

## 测试

新增/扩展：`tests/sheet-plan.test.mjs`（+12）、`tests/delivery-outcome.test.mjs`（28）、
`tests/pet-backend.test.mjs`（+3）、`tests/sheet-manifest-wiring.test.mjs`（7）、
`tests/pet-delivery-wiring.test.mjs`（7）。

`node --test` 全套：**1054 tests / 1054 pass / 0 fail**（改动前基线 997）。

## 不在本次范围

调研报告里剩下的 P1/P2：探活从采样 tick 剥离、附件超限 JPEG 降级 + SKIP 记为非失败、
`--check` / `--remove` 安装脚本与 profile 备份、版本一致性测试。本轮的投递分类已经为 JPEG
降级的「SKIP 非失败」留好了位置（`SKIP` 不计退避），接上时只需把降级结果标成 `SKIP`。
