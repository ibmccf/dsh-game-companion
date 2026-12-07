# 下一步开发计划 · 验收对照（2026-12-07）

> 目标原话：交付 C（embed 侧车、semantic 纯函数、影子去重、召回注入、阈值报告）、A（侧车多流、通道标签、路由降级、时钟去重、打断租约）、B（B1 表情协议、V4-1 至 V4-5）三阶段，每批独立提交、离线测试与回滚开关，无法实机验证处逐条标注未实测。

## C · 嵌入与语义

| 目标条款 | 实现 | 证据 |
|---|---|---|
| embed 侧车 | `embed/service.py`（8769，`/health /info /embed`，无模型返回 `model:null`） | `embed/test_service.py` 4/4 PASS；提交 `8b2424b` |
| semantic 纯函数 | `lib/semantic.js`（归一化/余弦/索引/去重/召回，2000×512 ≈1.9ms） | `tests/semantic.test.mjs` 24 例 |
| 影子去重 | `index.js` 回复路径闸门，默认 `semanticShadow=true` 只写 `kind:'semantic'` 日志 | `tests/semantic-wiring.test.mjs` |
| 召回注入 | 唤醒前置 `（记忆回响：…）`，预算/条数/90 秒排除；语料含记忆摘要 | 同上 + `collectRecallCorpus` 3 例 |
| 阈值报告 | `tools/semantic-threshold-report.mjs`（分位数 + 各阈值命中/近失） | 脚本 + `docs/SEMANTIC.md` |

## A · 音频

| 目标条款 | 实现 | 证据 |
|---|---|---|
| 侧车多流 | `audio/service.py` 通道注册表 + `/channels` 系列，事件 id 全局单调 | `audio/test_channels.py` 8/8；提交 `727715a` |
| 通道标签 | ASR 队列按 game>player>desktop；结果带 `channel`；Host 透传 | `tests/audio-channels.test.mjs`、`tests/audio-wiring.test.mjs` |
| 路由降级 | 虚拟声卡探测；缺失时 `alias(desktop)` 并写入状态行 | 同上（`resolveRouting`/`describeRouting`） |
| 时钟去重 | 去重窗口可加 150ms 偏差；显式窗口不被暗中放大 | `tests/audio-channels.test.mjs` |
| 打断租约 | 玩家提问 → 队列作废 + 取消独立桌宠世代（`cancelled:true`） | `index.js` `interruptPetPlayback`；提交 `64fe7cc` |
| Host 三路启动 | 空 `audioSource` 且 ≥2 通道时走 `/channels/start` | 提交 `e56d64a` |

## B · 桌宠

| 目标条款 | 实现 | 证据 |
|---|---|---|
| B1 表情协议 | 协议 `expression`(10)/`motion`(6)；六档标签映射表情名；真机 HTTP 验证 200/400/兼容 | `tests/pet-emotion.test.mjs`、`tests/pet-startup-wiring.test.mjs`；提交 `8d68f4d` |
| V4-1 素材包 | `PetPack.cs` 校验（路径/尺寸/锚点/neutral）+ `--validate-pack` | 合法包 ok:true；坏包 exit 1 |
| V4-2 状态机 | `PetPackRuntime` 分层合成、眨眼、口型、呼吸；70ms 动画定时器 | `--pack-render` 两帧取色正确；提交 `067b784` |
| V4-3 协议对接 | expression → 外观；缺省时由 emotion 推导 | 同上 + Core `ExpressionFor` |
| V4-4 素材管线 | `assets/placeholder-pack`（10 表情/3 口型/2 眼）+ 生成脚本思路 | `--pack-render`、`--validate-pack` |
| V4-5 分发回退 | `docs/pet-pack.md`、README、设置页选择器与许可行 | 提交 `a4534e3`、`b624c26` |

## 统一口径

- **回滚**：`semanticEnabled=false` / `audioChannels=''` / `petPackPath=''`，默认值即旧行为，`tests/plan-rollbacks.test.mjs` 守着这三个默认值。
- **离线测试**：Node **794/794**；音频侧车冒烟 **16/16**（含合成源双通道与旧单流）；嵌入侧车无模型冒烟 **4/4**；语义端到端冒烟 **8/8**（真模型）；桌宠自测 **111/111**。
- **真机验证**：A3 取消世代（真实 Pet.exe：`droppedMessages:1`、stale-seq/stale-generation、G+2 后接受）；B1 协议（真实进程：合法 200 / 非法 400 / 旧客户端兼容）。
- **未验证**：真实声卡人声、真实会话影子日志、桌宠窗口内的素材包绘制（无桌面会话可靠复现）。
- **未实测**：见 `docs/SEMANTIC.md` §6、`docs/AUDIO-CHANNELS.md` §4、`docs/pet-pack.md` §5、`docs/PLAN-2026-12-07-DELIVERY.md` §3–§5。
