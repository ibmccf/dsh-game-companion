# 桌宠 V4 素材包（PNG 分层）

> 状态：加载器、占位包、渲染状态机（V4-2）与协议对接（V4-3）均已落地；未实测项见 §5。

## 1. 一个素材包是什么

一个目录 + `manifest.json` + 若干 PNG。分层合成而不是整帧差分：表情、眨眼、口型可以自由组合，素材量也小得多。

```
my-pack/
  manifest.json
  body/neutral.png happy.png sad.png ...
  mouth/closed.png half.png open.png
  eyes/open.png closed.png
```

## 2. manifest 字段

```json
{
  "name": "占位素材包（几何）",
  "author": "dsh-game-companion",
  "license": "self-made",
  "canvas": { "width": 256, "height": 256 },
  "fps": 12,
  "layers": [
    { "id": "body", "z": 0, "art": { "neutral": "body/neutral.png", "happy": "body/happy.png" } },
    { "id": "mouth", "z": 10, "anchor": [0.5, 0.72], "art": { "closed": "mouth/closed.png", "open": "mouth/open.png" } },
    { "id": "eyes", "z": 20, "anchor": [0.5, 0.42], "art": { "open": "eyes/open.png", "closed": "eyes/closed.png" } }
  ],
  "blink": { "layer": "eyes", "closedMs": 90, "everyMs": [2800, 6500] },
  "speak": { "layer": "mouth", "fps": 8, "pattern": ["closed", "half", "open", "half"] },
  "idle": { "breath": { "scale": [1.0, 1.02], "periodMs": 3200 } }
}
```

规则：

1. PNG 带 alpha；单边 ≤ 2048；同一层各状态必须同尺寸（不同尺寸整包拒收）。
2. `body` 层必须有 `neutral`，否则整包拒收（其它层缺 `neutral` 只是不叠加）。
3. 路径不许含 `..`，也不许逃出包目录。
4. 未知字段忽略、不报错；`manifest.json` 损坏 → 拒收并保留内置图。
5. `license` 写 `self-made` / `cc-by` / `personal-only`；`personal-only` 只允许本机使用。

## 3. 怎么检查一个包

```powershell
pet-app\dist\Pet.exe --validate-pack "pet-app\assets\placeholder-pack"
```

输出 JSON：`ok`、`error`、`canvas`、`layers[].states`。退出码 0 表示可用，1 表示被拒（错误写进 `error`，进程不会崩）。

## 3.1 怎么启用

在桌宠配置 `config.json` 里填 `"petPackPath": "<素材包目录>"` 后重启桌宠。加载失败只记一条日志并继续用内置图，不会崩；启动日志会写 `pack loaded name=… license=… layers=…`。

## 4. 已验证（2026-12-07）

| 项 | 结果 |
|---|---|
| 占位包 | `pet-app/assets/placeholder-pack`：body 10 态、mouth 3 态、eyes 2 态，`--validate-pack` 返回 `ok:true` |
| 缺文件 | 返回 `ok:false` + `layer body art missing: body/missing.png`，退出码 1 |
| 目录不存在 | 返回 `ok:false` + `pack directory not found`，退出码 1 |
| 无头渲染 | `Pet.exe --pack-render <pack> <prefix>` 合成三帧：本体取到表情色 (250,180,90)；口型 idle=(60,60,60) / speaking=(90,60,60)；**眨眼帧眼睛变 (120,120,120)**（常态 open=(40,40,40)），证明眨眼状态机在无桌面环境下也能验证 |
| 既有行为 | 桌宠自测 99 项 / 96 通过（3 项为本机 SAPI 语音不可用；素材包关闭时走内置图） |

## 4.1 真机协议验证（2026-12-07）

用真实 Pet.exe + HTTP（带配对令牌）验了 B1 的接受与拒绝：

| 请求 | 结果 |
|---|---|
| `expression:"surprised"", motion:"nod"` | **200 接受**，正常播放 |
| `expression:"nope"` | **400 `invalid-expression`**，`detail: expression: unknown expression (got String)` |
| 不带 `expression`/`motion` 的旧客户端消息 | **200 接受**（字段可选，向后兼容） |

## 4.2 回执链路真机（2026-12-07）

真实进程发一条 `speak:true` 的消息，`/v1/events` 依次给出：

```
bubbleShown  latencyMs=21
speechSkipped reason="speech-unavailable:voice-select-InvalidOperationException"
bubbleHidden reason="segment-end"
completed    durationMs=911
```

两点结论：气泡显示、隐藏与完成都有独立事件，复盘可以区分「投递成功」与「真的显示/播完」；语音失败会带具体原因，而不是静默——本次是在无桌面/无声卡的沙箱里跑，SAPI 选音色失败属环境限制（自测在有桌面的条件下报 `speech available=True`）。

## 5. 未验证

1. **真实屏幕上的 30fps 还没读**：定时器已改 33ms、说话时渲染门限同频，并每 5 秒往 `pet.log` 写一条 `anim fps=…`；无头渲染验的是合成正确性，帧率要跑起来读那一行。
2. **换包要重启**：热加载未做；设置页已能选包（`b624c26`），改路径后重开生效。
3. **眨眼与口型的时间轴只做了确定性版本**：随机眨眼区间固定 2.8–6.5 秒，口型走素材包 `speak.pattern`（默认 8fps），没有按音频电平逐格驱动。
4. **许可字段只是声明**：`personal-only` 的包不会被程序拦下，只靠设置页显示来源。
