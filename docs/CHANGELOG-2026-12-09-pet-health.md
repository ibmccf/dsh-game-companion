# 探活从采样链路剥离 · 2026-12-09

对应调研报告 P1：探活与重负载分离、不阻塞采样。BUILD 57 → **58**。
这一轮把"两档"一起做了：在线状态缓存 + 设置解析复用（第一档），以及离线暂存/租约暂停（第二档）。

## 问题（先纠正一处调研报告的现状判断）

报告写"任何在 tick 里同步等宠物的写法都会直接掉帧"。核对后：`tick()`（屏幕采样 750ms/1.5s 一次）
**本来就不含任何宠物调用**，回复→气泡也是 `detach` 的。所以真正的病不是掉帧，而是这三件事：

| # | 问题 | 证据 |
|---|---|---|
| 1 | 没有单一"在线状态"：1 Hz 租约（写）、配置页（读）、投递失败各探各的，可以互相矛盾 | `renewStandaloneLease` / `pet-standalone/status` / `deliverPetLine` |
| 2 | 掉线 → 投递 FAIL → 端点退避 30s；app 3 秒后回来，第一句仍被 `backoff-skip` 挡住，最多再静默 30 秒 | `deliverPetLine` 的 gate 在发送前，恢复时没人清退避 |
| 3 | 离线期间逐句失败，最新一句也丢了 | 没有暂存；`pet-queue` 只管"一句一句播" |
| 4 | 每秒租约 + 每句投递都 `createPetBackend()`，`standaloneToken` 留空时每次都重新读 app 的 `config.json` | `createPetBackend` 的 settings memo 是实例级，租约每秒新建实例 |

## 改了什么

### 第一档：状态缓存 + 设置复用

- 新增 `lib/pet-health.js`：
  - `createPetHealth({ probe, ttlMs = 2000, staleMs = 10000, onFlip })` → `{ peek, ensure, reset, noteResult, polling }`；
  - **TTL 只对 `connected` 生效**：离线/未知每次 `ensure` 都重探，恢复检测不被 TTL 挡住；
  - **单飞**：租约/投递/配置页并发时只发一个探活请求；`force`（配置页刷新）也只合并进在途探活；
  - **`noteResult` 免费吸收**：租约续约、每句投递、状态页的结果都折进同一份状态，不再额外请求；
    任一 HTTP 应答（含 409/413/429）算"进程在"，只有网络类错误判离线；
  - `reset()` 用 epoch 丢弃在途探活的迟到结果。
- `lib/pet-backend.js`：
  - 新增轻探活 `probe()`：只打一次 `GET /v1/status`（免鉴权、1s 超时、不读配置、不探 `/v1/events`），
    返回 `connected / starting / not-running / token-error / protocol-mismatch / error`，绝不抛异常；
  - 新增 `createStandaloneSettingsCache({ getOptions, ttlMs = 5000 })`：TTL + 单飞 + `invalidate()`，
    选项在解析时现取（端口/令牌改了立刻生效）；`createPetBackend` 支持可选 `settingsCache` 注入，不传时行为不变。
- `index.js`：
  - 一份 `petHealth` + 2 秒探活定时器（`unref`、入 `loopTimers`），只在 standalone + 盯屏开启时挂；
  - 租约、投递、取消、配置页、测试气泡共用 `standaloneBackendFor()`（按 port/token/generation 记忆）
    与同一份设置缓存；配置保存事件与打开设置页会 `invalidate()`；
  - `game_watch status` / `watchState` 的 `pet.health` 与 `pet.delivery.held` 只读缓存，零网络。

### 第二档：离线暂存 + 租约暂停 + 恢复

- `lib/pet-health.js` 的 `createOfflineHold()`：单槽、新覆盖旧、`since` 记录离线起点。
- `deliverPetLine`：已知离线（缓存新鲜且 `!online`）时不再打端点，`offlineHold.hold(entry)`，
  记 `pet-delivery offline-hold`（`outcome=SKIP`、`reason=pet-offline`、覆盖时 `overwritten:1`），**不计投递退避**；
  缓存未知/过期时照常发送——缓存缺失绝不拿一句台词去赌。
- `renewStandaloneLease`：已知离线时跳过 1 Hz 租约写，只剩 2 秒探活；续约结果照常喂给缓存。
- 恢复（`onFlip` → `connected`）：写一条 `kind=pet-health` 的 `from/to/detail/afterMs`，
  然后清掉该端点的投递退避、立即续约一次、`flushOfflineHold()` 只补发最新一句（过期则记 `offline-expired` 丢弃）。
- 关盯屏：停探活定时器 + `resetPetAvailability()`，上一局的离线结论不许挡住下一局第一句。
- `tick()` 依旧零宠物调用；`tests/pet-health-wiring.test.mjs` 用静态断言把这条钉死，防止以后有人往采样里加 `await`。

## 日志与状态面

| 出口 | 新增内容 |
|---|---|
| `logs/decisions-*.jsonl` | `kind=pet-health`：状态翻转（`from/to/detail/afterMs`） |
| 同上 | `pet-delivery` 新增 `offline-hold` / `offline-expired`（都带 `outcome`、`state`） |
| `game_watch status` | `pet.health = { state, online, ageMs, stale, detail? }`；`pet.delivery.held=1` |
| 配置页 | 打开/刷新仍是唯一付费做完整 `status()` 的入口，结果写回同一份缓存 |

## 验证口径

1. 关掉桌宠 30 秒再打开：
   - 这 30 秒决策日志只有 ≤1 条 `pet-health` 翻转（不是每秒一条 `lease-failed`），期间气泡记 `offline-hold`；
   - `samples` / `changes` 与平时同量级（探活在独立定时器上）；
   - 恢复后 ≤2s 出现一条 `accepted`，内容是最新一句；更早的被覆盖/过期，不会补播一串。
2. 请求量：健康时 1 req/s（租约续约本身即是观测，探活被缓存省掉）；离线时 0.5 req/s（2s 探活），无租约写。
3. 配置页：打开即全量刷新一次；改令牌保存后下一次租约/投递立刻用新值（设置缓存被失效）。
4. 掉线时模型回复仍进聊天（只是气泡不弹），与之前一致。

## 测试

| 文件 | 用例 |
|---|---|
| `tests/pet-health.test.mjs` | 23（TTL/单飞/force/重探/stale/flip 时机/reset 丢迟到/noteResult 全分支/离线单槽） |
| `tests/pet-health-wiring.test.mjs` | 11（tick 不含宠物、2s+unref 定时器、离线 hold 早于 gate/send、恢复三件事、状态面与 schema、设置复用、停止清空） |
| `tests/pet-backend.test.mjs` | 19（+9：设置缓存 8 项 + 注入后连续发送只读一次配置） |
| `tests/pet-standalone.test.mjs` | 29（+9：probe 各状态、超时、幂等不探 events） |
| `tests/pet-standalone-route.test.mjs` | 5（+2：一次状态探活后 `game_watch` 读到同一份缓存且 `stale=false`；关掉再在同一端口拉起 app，探活发现恢复并立即续约） |

全量 `node --test` 结果见交付说明。

## 风险与边界

- **缓存误判**：只有"新鲜且离线"才拦截投递；`stale`（10s 无观测）直接放行。最坏情况是恢复瞬间多丢/多等一次探活周期。
- **暂停租约**：app 回来后 generation/seq 可能落后，靠现有 409 `stale-generation` 一次性采纳与恢复时的立即续约兜底；`cancelStandaloneStream` 仍负责显式取消。
- **token-error 也当离线**：投递本来就会 401 失败，暂存最新一句等玩家修好令牌是想要的行为；条目 40 秒过期，不会长期占槽。
- **不做的**：不改协议、不改 `leaseMs`、不新增配置项（2s/10s/5s 暂为模块常量）；不做探活日志心跳（只有状态翻转记一条），需要时再加。
