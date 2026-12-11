# Local MoViNet weights (fallback + label table)

These files are not downloaded by the plugin. They exist so the action branch can
be replayed and so the TF-Hub module can reuse the Kinetics-600 label ordering of
the same checkpoint. Nothing here is loaded unless `actionModel` is
`movinet_a0`/`movinet_a2` and the TF-Hub path is unavailable.

## movinet_a0_hf/ — PyTorch port of official MoViNet-A0 Stream

- Source: https://hf-mirror.com/kfkas/movinet-a0-stream-pytorch (Hugging Face
  mirror of https://huggingface.co/kfkas/movinet-a0-stream-pytorch)
- Upstream weights: Atze00/MoViNet-pytorch commit `c2d1edf48fc6c5259707f9d833f22171b4f63493`,
  ported from the official Google Research MoViNet release.
- License: MIT (see LICENSE in this directory).
- model.safetensors: 15,114,964 bytes,
  sha256 `f343649b752459989a82bd3d3afe2c92c3b83006f2afa7fa5a82d375e9891cbe`
- Whole directory (13 files): 15,273,614 bytes.
- Input: RGB float32 in [0, 1], 172x172, causal stream (one frame per step).
- Classes: 600 (Kinetics-600). config.json's `id2label` only contains
  `LABEL_0`…`LABEL_599`, so candidates carry class IDs, not English names.

## kinetics600-id2label.json — 类别名（2026-12-11 补）

权重里没有英文名：torch 端 `config.json` 的 `id2label` 只有 `LABEL_0`…`LABEL_599`，
TF-Hub 模块连配置都没有。没有名字就看不出模型在说什么——实测把标题立绘判成
`LABEL_111`、把存档菜单判成 `LABEL_141`，翻过来才知道是 `cosplaying` 与 `dodgeball`。

- 来源：https://huggingface.co/datasets/huggingface/label-files（`kinetics600-id2label.json`，Apache-2.0）
- 拉取：`python` 直连 huggingface.co，未走镜像；600 条，15,702 B，sha256 `5e32d978fd02ca2fc1a1610f374459b69ee42eae0ec7cde94a532679f534aff4`。
- 落盘：本目录 `kinetics600-id2label.json`，`action_worker.py` 的 `load_shared_labels()`
  优先读它，其次才退回 `config.json`；缺失不是错误（名字退化为 `class_n`）。
- 注意：这是 **Kinetics-600 的 id→英文名**，不是「游戏事件词典」。候选里出现
  `cosplaying` 不等于画里真的有人在角色扮演。

## TF-Hub module (primary path)

The TF-Hub resolver in `tensorflow_hub 0.16.1` resolves the module and caches it
under `%TEMP%\tfhub_modules\` on this machine:

| model | cache dir | files | bytes | sha256 (whole module dir) |
|---|---|---|---|---|
| a0 | `3b82fabcf5e6528692ed85be6339c3861ba225e4` | 4 | 44,168,390 | `dda9e265e87c7163ac21418ab9b2e0c59f52eda45d8e05f3a99de08ad128aa3a` |
| a2 | `73a34ee5fa8e2c32efaaeab2abb7ca083f4e1239` | 4 | 80,897,616 | `5ce3d0d14f1681f3d94aa4e897868769d223ad72b7029ccd0f66890a00e2c84a` |

Plain HTTP HEAD requests to `https://tfhub.dev/...` return 404 (Google retired the
site and redirects browsers to Kaggle), but the `tensorflow_hub` resolver still
served the modules on 2026-12-11. If that stops working, set
`ACTION_MOVINET_PATH` to a local SavedModel directory or `ACTION_MOVINET_BACKEND=torch`
to use the port above.

`ml/video/action_worker.py` hashes whatever it actually loaded and reports it as
`modelHash` in the init answer.
