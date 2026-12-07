# 桌宠 V4 素材包（PNG 分层）

> 状态：加载器与占位包已落地；渲染状态机（V4-2）与协议对接（V4-3）待做。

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

## 4. 已验证（2026-12-07）

| 项 | 结果 |
|---|---|
| 占位包 | `pet-app/assets/placeholder-pack`：body 10 态、mouth 3 态、eyes 2 态，`--validate-pack` 返回 `ok:true` |
| 缺文件 | 返回 `ok:false` + `layer body art missing: body/missing.png`，退出码 1 |
| 目录不存在 | 返回 `ok:false` + `pack directory not found`，退出码 1 |
| 既有行为 | 桌宠自测 111/111 仍通过 |

## 5. 未验证

1. **还没有真正画出来**：加载器只负责校验与解析，PetWindow 仍用内置 PNG（V4-2 要做合成与状态机）。
2. **协议 expression 未驱动外观**：字段已收（B1），但桌宠只记录不渲染（V4-3）。
3. **换包不重启**：需要 V4-2/V4-3 之后才能在设置页切换并热加载。
