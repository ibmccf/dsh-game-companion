# 动作描述支路 · 实施记录（2026-12-11）

> 计划：ACTION-CAPTION-PLAN-2026-12-11.md §5 代码改动清单、§6 阶段验收（计划文本留档于本机，不入库）
> 调研依据：ACTION-CAPTION-RESEARCH-2026-12-11.md（调研报告留档于本机，不入库）
> 结论一句话：**代码按 P0–P2.5 全部落地并默认关；P3 素材扩样等玩家素材到位后按 §6 门槛复评。**

## 落地清单（对应计划 §5）

| 文件 | 内容 |
---|---|
| `ml/video/action_worker.py` | 新 `cmd:"strip"`（面积挑帧：首尾+1.2s 覆盖补点+面积优先；Pillow 拼图 320px/格、烧 `t=` 时间码、4×2→1280×396）；`frame` 回包新增 `areas:[{seq,ms,area}]`；失败只回 `ok:false` 不影响 frame |
| `lib/action-caption.js`（新增） | 描述编排：帧复制出 ring、调 strip、本地/云端二选一、JSON 解析+一次修复、person=false 过滤、同三元组 120s 去重、双后端独立配额、缓存、epoch abort、并发 1（忙则丢最旧等待者）；状态 `ok/skipped:*/unavailable:*/refused:*`；日志只记状态/长度/时延、绝不记描述文本 |
| `lib/vision-cloud.js`（新增） | OpenAI 兼容客户端：https+固定 `/chat/completions`、key 只读环境变量名/Host 凭据、只发条带（≤2MB）、同意+无裁剪门禁、响应字节上限、401/403→`unavailable:cloud-auth`、429/5xx/超时→`skipped:network` 且不重试不回落本地 |
| `lib/action-branch.js` | 候选透传窗口内帧与 areas；新增 `requestStrip()`（同一管道 reqId 相关）；`decide()` 日志加 `captionStatus/captionLen/captionLatencyMs`（不写文本） |
| `lib/branch-runtime.js` | caption 接线：`actionCaption=shadow/on` 才创建；shadow 进事件环但 `recentActionCaptions()` 返回空（不注入）；on 供唤醒读取最近 8 条；capture 变化 epoch+1 中止在途描述；日志载荷脱敏（不带文本与帧路径）；仅 caption 开启时内部以 shadow 提名 |
| `lib/wake-input.js` | `formatActionBlock()`：最多最新 2 条、只给时间+一句话、无分数无模型名 |
| `index.js` | 13 个新配置键（schema+参数说明+保存钳制）全部默认关；唤醒在 `on` 时拼接动作小节；描述成功写事件表 `kind:"action"`（含 `evidenceRefs`），不进 decisions 日志 |
| `client/client.js` | 设置页「动作描述支路」行：档位/后端/本地模型/格数/配额/超时、云端 URL/模型/Key 环境变量名（明确「不存 key」）、同意开关文案写明「图像会离开本机」 |
| `tests/action-caption.test.mjs`、`tests/vision-cloud.test.mjs`（新增） | 关态零调用、成功拼装、日志无文本、无人/解析失败、120s 去重、配额、超时不重试、忙碌丢弃、epoch 迟到丢弃、云端全门禁与假服务器分类 |
| `NOTICE` | 补 dsh-video-watching（MIT © 2026 ChengYK）机制来源声明（未复制源码）与 Pillow/Qwen3-VL/云端 API 运行时行 |

## 与计划的偏差（有意）

1. 本地传输未用计划的字面 `/api/generate`+`keep_alive` 以外的新实现，而是沿用 vision-client 同口径的 `/api/show` 本地性校验后调 `/api/generate`（`keep_alive:30m`、`num_ctx:4096`、`num_predict:160`、`temperature:0`），保证 hosted 别名绝不收帧字节。
2. `actionCaption` 单独开（`actionMode=off`）时分支内部以 shadow 提名 episode——否则「只描述不判定」的用法永远拿不到候选。此时仍不投递、不叫醒。
3. P4（assist 并入提醒）未做：计划标注为可选且依赖 P2/P3 数据。现有 assist 载荷已脱敏（只带 captionStatus/captionLen）。
4. 追加开关 `actionCaptionLogText`（默认关，玩家要求）：打开后每条 ok 描述的全文以 `captionText` 写进 `action-shadow` 决策日志行，事后可在 `decisions-*.jsonl` 里回看；保持默认关时文本不进任何日志文件。设置页有对应开关（「把描述文本写进日志（仅本机调试）」）。
5. 设置页布局（玩家要求）：动作描述单开大页「动作描述（实验）」›「动作描述开关组」，候选支路与调试帧同页；页首总开关一键开到「候选辅助+描述影子」、关则两条全关；描述控件仅候选=辅助时显示（否则只显示提示行），其中云端字段与云端开关还需后端选云端。
6. 总开关关闭态（玩家要求）：候选、调试帧与描述三个设置行只在 actionMode/actionCaption 任一非 off 时渲染；关闭总开关同时把 actionMode、actionCaption 设为 off，并清除 actionRetainDebugFrames，保证不再申请 rawframe/启动候选与描述链路。接线测试覆盖三行同条件和关闭清理。

## 验收对照（计划 §6）

- **P0 离线**：条带可读（10 段验证集全量拼图目检+尺寸断言）；描述 JSON 合法率与人工正确率见下「P0 实测」。
- **P1 影子在线**：`off` 时零 spawn/零申请帧/零模型调用有单测锁定（runtime+caption 双层）；shadow 零唤醒注入有 runtime 测试锁定；P95≤10s 与忙碌丢弃率需真实盯屏 shadow 跑一段后按 `action-caption` 状态日志统计——代码侧已有 `skipped:busy/timeout` 计数口径，未实测前不谎报。
- **P2 注入唤醒**：仅 `on` 注入、最多 2 条；零越权靠结构保证（caption 不写 watcher.notifyAt、不进 decide 配额），建议开启前后各跑一段 shadow/on 对照唤醒序列复核。
- **P2.5 云端**：假服务器单测全绿（未同意/无 key/无裁剪零发送、401/429 单次不重试、只发条带）；真实厂商端点未选（计划 §11 待确认 5），选定后按同批片段做 C3 对照。
- **P3 素材扩样**：等玩家按 `ACTION-CAPTION-MATERIALS-2026-12-11.csv` 录制 3 画风素材后执行；门槛沿用计划（人物≥80%、动作≥60%、重复≤0.5句/分）。

## P0 实测（现有 10 段动作验证集）

10 段验证集（`复盘与计划/开发计划2026-12-11/最小验证集/动作-10个/ACT-01..10.mp4`，玩家此前对同一批片段的标注为「值得提醒」仅 1/10，见 T37 记录——本轮只评描述质量，不评提醒价值）：

- 条带：10/10 生成成功，全部 1280×396、含烧入时间码；抽取帧 34 段/片段（约 6.6s，5fps）。
- 完成请求的可解析率：9/9（ACT-02 在 120s 超时窗内未返回，未计为解析失败）；含超时口径完成率 9/10=90%。按计划「JSON 合法≥95%」以完成请求计达标，以全批计因 1 段超时未达标——口径分开列，不合并美化。
- 延迟（实测，口径：调 Ollama 到返回）：冷加载首呼 >180s 超时放弃；随后热态 8 段为 32–39s/段；空闲复测 ACT-07/ACT-09 为约 1.8s/段。波动极大，本机 4GB 显存下默认 `actionCaptionTimeoutMs=12000` 会把多数慢段记为 `skipped:timeout`（状态口径正确、不谎报）；P1 影子实测时建议先把该值调到 45000 再统计延迟分布。
- 人工抽查（对照条带图逐段核）：ACT-01 红底黑影人物出现——人物对、动作半对；ACT-03 金发角色站在暗色 L 形房间——人物对、动作半对；ACT-09 蓝发红眼女孩立绘——人物对、动作弱（「appearing」）；ACT-07 暗场字幕片段——人物与动作皆错（模型读了字幕文本，把「生锈的铁网被弄坏了」幻觉成人物动作）。结论：人物字段抽查 3/4 基本对，动作字段多为弱动词（standing/appearing/move），离计划 P3 门槛（动作≥60%）还需素材扩样后调 prompt/挑帧验证；ACT-07 类「无人物只有字幕/UI」片段的负样本过滤是下一步首要项（本轮 prompt 已加「字段必须中文输出」修正，复测 ACT-09 中文生效、ACT-07 幻觉仍在）。
- 本地模型字段此前多为英文导致 Host 拼装文本中英混杂（如 `dark figure with glowing在red e`）；已在 prompt 增加「每个字段用中文」并复测生效。

未执行项（如实）：P1 在线影子时长统计、P2 开启前后唤醒序列对照、P2.5 真实云厂商 C3 对照、P3 素材扩样——分别需要真实盯屏时段、真实唤醒流量、厂商选型（计划 §11-5）与玩家素材（§8），代码侧门禁与开关已就绪，素材/端点到位后按同一口径补测。


复现：`ml\venv\Scripts\python.exe out\action-caption-p0\make_strips.py` 生成条带；`node out\action-caption-p0\describe_strips.mjs` 经本机 Ollama `qwen3-vl:2b-instruct` 描述。条带与逐段结果在本机 `out/action-caption-p0/`（gitignored，不入库）。

## 回滚

`actionCaption=off` 即零副作用：不启动描述、不复制帧、不调用模型；`actionMode` 原有三态行为不变。
