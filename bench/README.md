# bench —— 把「阈值是不是合适」变成数字

这套东西不测采集，也不跑游戏。它把**插件真正在用的判断函数**拿过来，喂进一批带标注的会话，
输出四个比率：

| 指标 | 含义 | 代价 |
|---|---|---|
| 漏报率 `wakeMissRate` | 该唤醒的时刻没唤醒 | 玩家觉得它没在陪 |
| 误报率 `wakeFalseRate` | 不该唤醒的时刻唤醒了 | 每次误报都是一次打扰 |
| OCR 污染率 `ocrPollutionRate` | 控件/面板文字混进「字幕」 | 模型会拿 UI 文案当台词引用 |
| OCR 误杀率 `ocrMissRate` | 真台词被过滤器丢掉 | 剧情出现空洞 |
| 自听残留率 `echoRate` | 自己说的话被读回来当台词 | 它会吐槽自己上一句 |

## 跑

```bash
node bench/run.mjs            # 表格 + 对照 baseline.json
node bench/run.mjs --verbose  # 再列出每条出错的样本（调阈值时看这个）
node bench/run.mjs --json     # 给 CI / 脚本用
```

退出码：通过基线为 0，任一项超线为 1。

## 数据从哪来

`bench/scenarios.mjs` 里有 6 段**人工编写**的会话，覆盖：标题页、对话密集、设置页、
恐怖转场（含一帧白闪）、自听回声、快剪接长镜头。每段是：

- `samples`：每个采样点给 `diff`（变化比例）和 `rows`（逐行变化数，24×14 网格），
  以及 `expectWake`（这一下**应该**唤醒吗）；
- `ocr` / `speech`：读到的行，标 `expect: 'story' | 'chrome' | 'echo'`；
- `known: true` 的条目是**已知取舍**（例如「谁？」只有一个字，长度过滤会丢），
  会被统计并打印，但不计入基线闸门——否则一个已知问题会掩盖一个新问题。

这些是**编写**的样本，不是录屏，所以数字只说明「决策逻辑是否还和当初一致」，
不说明真实游戏里的命中率。

## 加真实录屏

把一段真实会话导成 json 放进 `bench/fixtures/`，`run.mjs` 会自动收进来一起评分。
结构就是上面那四样：

```json
[{
  "name": "真实-第三章开场",
  "note": "2026-12-05 录屏，1280x720，字幕在 0.62~0.72",
  "samples": [{ "t": 1733360000000, "diff": 0.82, "rows": [24,24,0,0,0,0,0,0,0,0,0,0,0,0], "back": 0.4, "expectWake": true }],
  "ocr": [{ "t": 1733360010000, "text": "我懂了，你害羞？", "expect": "story" }],
  "speech": [{ "t": 1733360012000, "text": "我懂了，你害羞", "expect": "story", "said": [] }]
}]
```

`samples` 可以直接从 `game_events` 的 motion 事件还原：`ratio` → `diff`，
`change` → 用来核对分类是否符合人工判断（不一致的地方就是该改的阈值）。
`samples` 里的 `rows` 最难还原（事件里没存行分布），要么在采集端临时加日志，
要么只标 `expectWake` 并把 `rows` 留空——评分仍然有效，只是少了「为什么分错了」。

## 基线

`bench/baseline.json` 是闸门，不是质量目标：

```json
{ "wakeMissRate": 0, "wakeFalseRate": 0, "ocrMissRate": 0, "ocrPollutionRate": 0.23, "echoRate": 0 }
```

`ocrPollutionRate: 0.23` 就是当前真实水平（面板文字「存档 / 读档 / 设置」「自动播放」
不在精确匹配的 chrome 词表里，会漏进来 2/9 行）。改过滤器把它压下去以后，记得**调低**基线，
否则这个数就只是个记录。

## 改阈值时的用法

1. 改 `lib/change-classify.js` 的常量（或 band 配置）；
2. `node bench/run.mjs --verbose`，看漏报/误报分别落在哪个场景；
3. 只有两边都变好（或一边变好、另一边不变）才留下改动——一次调参让误报降到 0、漏报涨到 2 段，
   那是换了个毛病，不是变好了。
