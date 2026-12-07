# 语义去重与召回（实验）

> 版本：0.16 阶段一（C 线）｜默认关闭｜关掉时行为与旧版一致

## 1. 它做什么

两件事，都不改提示词文案、不加 rerank、不做持久化向量：

| 能力 | 一句话 | 落点 |
|---|---|---|
| 语义去重 | 自动桌宠句与最近说过的话算余弦，超过阈值就不发（影子模式只记日志） | `index.js` 回复路径 |
| 语义召回 | 唤醒时用当前画面/台词检索旧记忆，只注入最相关的 1–3 条；语料＝最近字幕＋自述＋**记忆摘要行** | `index.js` 唤醒组装、`lib/semantic.js` `collectRecallCorpus` |

聊天正文不拦；`🧩` 解谜句豁免；玩家刚提问 30 秒内不去重。

## 2. 文件

```
embed/service.py        # 侧车：/health /info /embed，端口 8769
embed/requirements.txt  # onnxruntime + tokenizers + numpy
embed/README.md         # 模型放哪、怎么起
lib/semantic.js         # 纯函数：归一化/余弦/索引/去重判定/召回挑选
lib/embed-client.js     # HTTP 客户端：超时、熔断、LRU
tools/get-embed-model.ps1  # 显式下载权重（仓库不带权重）
docs/SEMANTIC.md        # 本文件
```

## 3. 配置（全部 volatile，保存即生效）

| key | 默认 | 说明 |
|---|---|---|
| `semanticEnabled` | false | 总开关；关时侧车不启动 |
| `semanticShadow` | true | 只记录不拦截 |
| `semanticDedup` / `semanticDedupThreshold` / `semanticDedupWindowSec` | true / 0.92 / 600 | 去重子开关、阈值、比较窗口 |
| `semanticRecall` / `semanticRecallThreshold` / `semanticRecallTopN` / `semanticRecallBudget` | true / 0.60 / 3 / 180 | 召回子开关、阈值、条数、字符预算 |
| `semanticModelPath` | '' | 空则自动找 `embed/models/bge-small-zh-v1.5-int8` |
| `semanticTimeoutMs` | 300 | 单次超时，超时熔断 60 秒 |
| `semanticServicePort` | 8769 | 侧车端口（8765 OCR / 8766 音频 / 8768 视觉） |

## 4. 失败与降级（全部 fail-open）

| 情况 | 行为 |
|---|---|
| 没装 onnxruntime/tokenizers 或没有权重 | 侧车照常启动，`/health` 报 `model:null`，功能禁用并记一条日志 |
| 侧车启动超时（30 秒） | 本局不再重试 |
| 单次调用超时/HTTP 错误 | 熔断 60 秒；期间去重与召回都跳过 |
| 连续 3 次失败 | 本局禁用 |
| 维度与索引不符 | 清空索引重建 |
| 空文本/纯符号 | 不请求 |

## 5. 已验证（2026-12-07 阶段一）

| 项 | 结果 |
|---|---|
| 纯函数与客户端单测 | `tests/semantic.test.mjs` 24 例、`tests/embed-client.test.mjs` 7 例、`tests/semantic-wiring.test.mjs` 5 例，共 36 例全绿 |
| 检索性能 | 2000 条 × 512 维 `search(topN=5)` 中位 ≈1.9ms（<5ms 目标） |
| 侧车无模型降级 | `python embed/test_service.py` 四项 PASS：`/health` 返回 `model:null`、`/info` 有字段、`/embed` 返回 503 `no-model`、进程存活 |
| 关闭即回旧行为 | `semanticEnabled=false` 时不启动侧车、不进任何闸门（配置默认 false） |

## 5.0 端到端冒烟（真侧车 + 真模型）

```powershell
python embed/service.py --port 8769
node tools/semantic-smoke.mjs --endpoint http://127.0.0.1:8769
```

八项检查：`/health` 可达、512 维、条数一致、单位范数、缓存同值、0.92 不误判同义句、0.60 判为重复、召回把相关行排在最前且不超预算。全部依赖真实向量，跑的是 `lib/embed-client.js` + `lib/semantic.js` 的组合，而不是 mock。

## 5.1 怎么验证

```powershell
cd dsh-game-companion
node --test tests/semantic.test.mjs tests/embed-client.test.mjs

# 侧车（无权重时的降级路径）
python embed/service.py --port 8769
curl http://127.0.0.1:8769/health      # 期望 {"ok":true,"model":null,"dim":0}

# 有权重时
powershell -ExecutionPolicy Bypass -File tools/get-embed-model.ps1
```

## 5.2 真实模型标定（2026-12-07 晚）

本机通过 hf-mirror 取到 `Xenova/bge-small-zh-v1.5` 的量化 ONNX（24 MB）并把 `tokenizers` 装进 `ocr/venv`，侧车第一次用真实权重跑起来：

| 检查 | 结果 |
|---|---|
| `/health` | `{"ok":true,"model":"bge-small-zh-v1.5-int8","dim":512}` |
| `/embed` | 3 条中文 → 3×512 维，L2 范数 `1.000001` |
| 同义句余弦 | 「华音说她只记得自己名字」×「她连自己叫什么都快忘了」= **0.647** |
| 无关句余弦 | 同上句 ×「兔子蹲在路边」= **0.195** |

**用《妈妈》归档的 55 条真实回复做分布**（每条与它之前所有回复取最大余弦）：

| 区间 | 条数 |
|---|---|
| < 0.80 | 54 |
| 0.80–0.85 | 0 |
| 0.85–0.90 | 0 |
| 0.90–0.95 | 0 |
| ≥ 0.95 | 0 |

最高的一对只有 **0.767**（「晚樱的脸一下沉了…」×「晚樱笑着说出这句好话…」），其次是 0.735、0.734。

**可复用工具**：`tools/semantic-calibrate.mjs` 读归档 CSV 或纯文本，批量嵌入后打印分段直方图、各阈值命中数与最接近的几对，便于换素材重跑：

```powershell
python embed/service.py --port 8769
node tools/semantic-calibrate.mjs --csv <dialogue.csv> --column text

# 影子日志的阈值分布（省略 --log 就读 logs/decisions-*.jsonl 的最新一份）
node tools/semantic-threshold-report.mjs
```

> C4 还差什么（2026-12-08）：工具与标定都齐了，缺的是一局真实会话的 `kind:'semantic'` 候选。直方图出来后按「最低且近失带小」定档，再决定要不要关影子——在那之前 `semanticShadow=true` 保持默认。

**性能实测**（同一台机器，INT8 权重，CPU）：

| 指标 | 计划预算 | 实测 |
|---|---|---|
| 侧车冷启动到 `/health` 有模型 | ≤ 2 s | **579 ms** |
| 单条嵌入（16–28 字） | p95 ≤ 30 ms | 中位 **5 ms**，p95 **7 ms** |
| 一批 10 条 | — | 中位 21 ms，p95 23 ms |
| 索引检索 2000 × 512 top-5 | ≤ 5 ms | **2.95 ms** |
| 模型体积 | ≤ 40 MB | **24.0 MB**（`model_quantized.onnx`） |

**召回阈值实算**（真模型，记忆行 × 查询行）：

| 查询 | 记忆行 | 余弦 | 0.60 是否命中 |
|---|---|---|---|
| 晚樱的脸一下沉了，刚才那点笑全没了。 | 晚樱笑着说出这句好话，反倒让人更不放心了。 | **0.776** | 命中 |
| 同上 | 对讲机和两把钥匙都在背包里… | 0.286 | 不命中 |
| 同上 | 兔子偏蹲在路边… | 0.373 | 不命中 |
| 地上两条方方正正的水沟 | 晚樱笑着说出这句好话… | 0.253 | 不命中 |
| 同上 | 对讲机和两把钥匙都在背包里… | 0.397 | 不命中 |

即：相关条目 1 条进提示，无关条目 0 条被误拉——`semanticRecallThreshold=0.60` 在真实对白上有支撑（样本仅 5 组，仍需长局校验）。

**结论（推断，需影子日志确认）**：

1. 默认 `semanticDedupThreshold=0.92` 在这个模型 + 中文短句上是**永不触发**的「安全档」，不会误杀，也基本拦不到换词重复。
2. 真正「像但不同」的行落在 0.70–0.77；若把阈值降到能拦住它们，会同时拦住内容不同的两条观察——这正是计划里写的误杀风险。
3. 因此**去重默认应保持影子**，等真实会话日志出来再按直方图定档；召回阈值 0.60 有数据支持（同义 0.65 / 无关 0.20）。

## 6. 本批未验证

1. ~~真实权重未跑通~~ **已跑通**（见 §5.2）：模型来自 `hf-mirror.com` 的 `Xenova/bge-small-zh-v1.5`，`tokenizers` 装在 `ocr/venv`；仍缺的是**真实会话的影子日志**，去重阈值只能给建议档位。
2. **真实语义去重没有产生影子日志**：Dedup 判定只覆盖纯函数与合成向量，真实会话需先在能下模型的环境跑一局。
3. **召回质量没有人工评**：`semanticRecall` 的注入效果需要长局样本，本批只保证预算、条数与排除规则；语料已含记忆摘要行，但仍未接线索簿与人物页全文。
4. **配置页状态行**：本批只加了开关与数值，没有做「模型/维度/上次耗时」状态行。
