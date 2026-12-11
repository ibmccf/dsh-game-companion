r"""B（MFCC/频谱基线）对 C（MERT-v1-95M 冻结特征）的离线对照。

**这是代理对照，不是准确率。** 标签来自已装的 CED AudioSet 打标器（见
ml/music/ced_proxy.py），没有人工听评：嘈杂对话、解说、音效都会污染它。
它能回答的问题只有一个——「用同一套窗、同一个线性头，MERT 特征是否比廉价特征
更贴合这个代理标签」；它不能回答「模型听得对不对」。

流程：
1. 每段视频按其音轨（mov 取 ordinal 1 游戏混音；Ib 只有一条混音轨）解成 24 kHz 单声道；
2. 5 秒窗 / 2.5 秒步长切窗，按 --sample-every 抽样，逐窗算 B 特征与 C 特征；
3. 特征缓存到 out/music-eval/features/<name>.npz，重跑不重复推理；
4. 用与 CED 代理标签对齐的窗做 leave-one-video-out 线性头对照，报告一致率、
   翻转率、窗口数、耗时。

用法（模型相关一律用 ml/venv）：
    ml\venv\Scripts\python.exe ml\music\eval_b_vs_c.py --videos recording-a.mp4 recording-b.mov --sample-every 4
"""
# 注：上面的路径转义只在文档字符串里出现，运行不依赖它。

import argparse
import json
import os
import sys
import time

import numpy as np

ROOT = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
sys.path.insert(0, os.path.join(ROOT, "audio"))

from music_features import (  # noqa: E402
    MODEL_RATE,
    baseline_features,
    music_presence,
    to_mono,
)

WINDOW_MS = 5000
STRIDE_MS = 2500
POSITIVE_THRESHOLD = 0.5
PRESENT_THRESHOLD = 0.35
UNCERTAIN = (0.3, 0.7)


def video_name(path):
    return os.path.splitext(os.path.basename(path))[0].replace(" ", "_")


def pick_track(path, requested):
    import av

    container = av.open(path)
    try:
        count = len(container.streams.audio)
    finally:
        container.close()
    if requested is not None:
        if not 0 <= int(requested) < count:
            raise RuntimeError("音轨序号 %d 超出范围（共 %d 条）" % (int(requested), count))
        return int(requested)
    return 1 if count > 1 else 0


def decode_24k(path, ordinal):
    """24 kHz 单声道 float32 分块。"""
    import av

    container = av.open(path)
    try:
        stream = list(container.streams.audio)[ordinal]
        resampler = av.AudioResampler(format="s16", layout="mono", rate=MODEL_RATE)
        for frame in container.decode(stream):
            for item in resampler.resample(frame) or []:
                array = item.to_ndarray()
                if array.ndim == 2:
                    array = array[0]
                yield array.astype(np.float32) / 32768.0
    finally:
        container.close()


class WindowFeeder:
    """按音频帧切窗，只保留最近 window 秒（和 ced_proxy 同一套口径）。"""

    def __init__(self, window_frames, stride_frames):
        self.window_frames = int(window_frames)
        self.stride_frames = int(stride_frames)
        self.buffer = np.zeros(0, dtype=np.float32)
        self.total = 0
        self.next_end = self.window_frames
        self.index = 0

    def push(self, chunk):
        if chunk.size == 0:
            return []
        self.buffer = np.concatenate([self.buffer, chunk.astype(np.float32)])
        self.total += int(chunk.size)
        windows = []
        while self.total >= self.next_end:
            end = self.next_end
            buffer_start = self.total - self.buffer.size
            start = (end - self.window_frames) - buffer_start
            if start < 0 or start + self.window_frames > self.buffer.size:
                raise RuntimeError("窗口已经不在缓冲里")
            windows.append((self.index, self.buffer[start:start + self.window_frames].copy()))
            self.index += 1
            self.next_end += self.stride_frames
        keep = max(self.window_frames, self.next_end - self.total) + self.stride_frames
        if self.buffer.size > keep:
            self.buffer = self.buffer[-keep:].copy()
        return windows


def percentile(values, q):
    if values is None or len(values) == 0:
        return None
    return float(np.percentile(values, q))


def extract_features(video, encoder, args):
    name = video_name(video)
    out_dir = os.path.join(args.out, "features")
    os.makedirs(out_dir, exist_ok=True)
    # 缓存名带上抽样率，免得用 sample-every 16 的结果冒充 4 的结果。
    suffix = ".s%d" % max(1, args.sample_every)
    if args.max_windows:
        suffix += ".n%d" % args.max_windows
    cache = os.path.join(out_dir, name + suffix + ".npz")
    if os.path.exists(cache) and not args.force:
        data = np.load(cache, allow_pickle=False)
        print("[eval] %s: 复用缓存 %d 窗" % (name, data["b"].shape[0]), flush=True)
        return {"name": name, "video": video, "track": int(data["track"]),
                "b": data["b"], "c": data["c"], "presence": data["presence"],
                "windowIndex": data["windowIndex"], "bMs": data["bMs"], "cMs": data["cMs"],
                "cache": cache, "cached": True}
    track = pick_track(video, args.track)
    feeder = WindowFeeder(MODEL_RATE * WINDOW_MS // 1000, MODEL_RATE * STRIDE_MS // 1000)
    bs, cs, presences, indices, b_ms, c_ms = [], [], [], [], [], []
    started = time.time()
    for chunk in decode_24k(video, track):
        for index, samples in feeder.push(chunk):
            if index % max(1, args.sample_every) != 0:
                continue
            begin = time.time()
            vector, _names = baseline_features(samples, sr=MODEL_RATE)
            presence, _detail = music_presence(samples, sr=MODEL_RATE)
            bs.append(vector)
            presences.append(presence)
            indices.append(index)
            b_ms.append(int((time.time() - begin) * 1000))
            begin = time.time()
            embedding = encoder.embed(samples, sr=MODEL_RATE) if encoder is not None else None
            cs.append(embedding if embedding is not None else np.zeros(0, dtype=np.float32))
            c_ms.append(int((time.time() - begin) * 1000))
            if args.max_windows and len(bs) >= args.max_windows:
                break
        if args.max_windows and len(bs) >= args.max_windows:
            break
    width = cs[0].size if cs else 0
    b_array = np.stack(bs) if bs else np.zeros((0, 73), dtype=np.float32)
    c_array = (np.stack(cs) if cs and width else np.zeros((0, 0), dtype=np.float32))
    payload = {
        "b": b_array, "c": c_array, "presence": np.asarray(presences, dtype=np.float32),
        "windowIndex": np.asarray(indices, dtype=np.int32),
        "bMs": np.asarray(b_ms, dtype=np.int32), "cMs": np.asarray(c_ms, dtype=np.int32),
        "track": np.asarray([track], dtype=np.int32),
    }
    np.savez_compressed(cache, **payload)
    print("[eval] %s: %d 窗 (track=%d) B p50=%s ms C p50=%s ms wall=%.0fs"
          % (name, len(bs), track, int(np.median(b_ms)) if b_ms else None,
             int(np.median(c_ms)) if c_ms else None, time.time() - started), flush=True)
    return {"name": name, "video": video, "track": track, "b": b_array, "c": c_array,
            "presence": payload["presence"], "windowIndex": payload["windowIndex"],
            "bMs": payload["bMs"], "cMs": payload["cMs"], "cache": cache, "cached": False}


def load_proxy_labels(out_dir, name):
    path = os.path.join(out_dir, "ced", name + ".jsonl")
    if not os.path.exists(path):
        raise RuntimeError("缺少代理标签：%s（先跑 ml/music/ced_proxy.py）" % path)
    labels = {}
    with open(path, "r", encoding="utf-8") as handle:
        for line in handle:
            if not line.strip():
                continue
            row = json.loads(line)
            labels[int(row["windowIndex"])] = row
    return labels


def standardize(train):
    mean = train.mean(axis=0)
    scale = train.std(axis=0)
    scale[scale < 1e-6] = 1.0
    return mean, scale


def fit_ridge(features, targets, lam=1.0):
    mean, scale = standardize(features)
    matrix = (features - mean) / scale
    targets = np.asarray(targets, dtype=np.float64)
    offset = float(targets.mean())
    identity = np.eye(matrix.shape[1])
    weights = np.linalg.solve(matrix.T @ matrix + lam * identity, matrix.T @ (targets - offset))
    return {"mean": mean, "scale": scale, "weights": weights, "offset": offset}


def predict_ridge(model, features):
    matrix = (features - model["mean"]) / model["scale"]
    return matrix @ model["weights"] + model["offset"]


def rankdata(values):
    order = np.argsort(values, kind='mergesort')
    ranks = np.empty(len(values), dtype=np.float64)
    ranks[order] = np.arange(len(values), dtype=np.float64)
    return ranks


def correlation(predicted, proxy):
    if predicted.size < 3 or np.std(predicted) < 1e-9 or np.std(proxy) < 1e-9:
        return {"pearson": None, "spearman": None}
    pearson = float(np.corrcoef(predicted, proxy)[0, 1])
    spearman = float(np.corrcoef(rankdata(predicted), rankdata(proxy))[0, 1])
    return {"pearson": round(pearson, 4), "spearman": round(spearman, 4)}


def scores_to_metrics(predicted, proxy_score, proxy_positive):
    truth = proxy_positive.astype(bool)
    guess = predicted >= 0
    agreement = float(np.mean(guess == truth))
    tp = int(np.sum(guess & truth))
    fp = int(np.sum(guess & ~truth))
    fn = int(np.sum(~guess & truth))
    tn = int(np.sum(~guess & ~truth))
    precision = tp / (tp + fp) if tp + fp else 0.0
    recall = tp / (tp + fn) if tp + fn else 0.0
    negative_recall = tn / (tn + fp) if tn + fp else 0.0
    f1_positive = 2 * precision * recall / (precision + recall) if precision + recall else 0.0
    f1_macro = (f1_positive + negative_recall) / 2.0
    return {
        "agreement": round(agreement, 4),
        "positivePrecision": round(precision, 4),
        "positiveRecall": round(recall, 4),
        "negativeRecall": round(negative_recall, 4),
        "f1Positive": round(f1_positive, 4),
        "f1Macro": round(f1_macro, 4),
        "counts": {"tp": tp, "fp": fp, "fn": fn, "tn": tn},
        "predictedPositive": int(np.sum(guess)),
        "proxyPositive": int(np.sum(truth)),
    }


def flip_rate(predicted, video_ids):
    """相邻窗（同一段视频内）预测翻转的比例：标签越稳，这个数越小。"""
    flips = 0
    pairs = 0
    for video in np.unique(video_ids):
        mask = video_ids == video
        values = predicted[mask]
        if values.size < 2:
            continue
        flips += int(np.sum((values[:-1] >= 0) != (values[1:] >= 0)))
        pairs += int(values.size - 1)
    return round(flips / pairs, 4) if pairs else None


def run(args):
    if not os.path.exists(os.path.join(args.out, "ced", "summary.json")):
        raise RuntimeError("缺少代理标签汇总；先跑: asr\\venv\\Scripts\\python.exe ml\\music\\ced_proxy.py")
    with open(os.path.join(args.out, "ced", "summary.json"), "r", encoding="utf-8") as handle:
        proxy_summary = json.load(handle)
    encoder = None
    model_info = {"name": "baseline_mfcc", "ready": False, "modelHash": None, "error": "未加载 MERT"}
    if not args.no_model:
        from music_mert import MertEncoder

        encoder = MertEncoder()
        ready = encoder.load()
        model_info = {"name": "mert_v1_95m", "ready": bool(ready), "modelHash": encoder.model_hash,
                      "loadMs": encoder.load_ms, "error": encoder.error,
                      "snapshotDir": encoder.snapshot_dir, "hiddenSize": encoder.hidden_size}
        print("[eval] MERT ready=%s hash=%s err=%s" % (ready, encoder.model_hash, encoder.error), flush=True)

    videos = []
    for video in args.videos:
        name = video_name(video)
        if not os.path.exists(video):
            print("[eval] 跳过（不存在）：%s" % video, flush=True)
            continue
        videos.append(extract_features(video, encoder, args))

    names = [item["name"] for item in videos]
    labels = {name: load_proxy_labels(args.out, name) for name in names}
    b_rows, c_rows, proxy_scores, proxy_positive, video_ids, window_index = [], [], [], [], [], []
    b_ms, c_ms = [], []
    for item in videos:
        proxy = labels[item["name"]]
        keep = []
        for position, index in enumerate(item["windowIndex"]):
            row = proxy.get(int(index))
            if row is None:
                continue
            keep.append(position)
        if not keep:
            continue
        keep = np.asarray(keep, dtype=np.int64)
        b_rows.append(item["b"][keep])
        if item["c"].size and item["c"].shape[0] == item["b"].shape[0]:
            c_rows.append(item["c"][keep])
        else:
            c_rows.append(np.zeros((keep.size, 0), dtype=np.float32))
        proxy_scores.append(np.asarray([proxy[int(item["windowIndex"][p])]["musicScore"] for p in keep]))
        proxy_positive.append(np.asarray([proxy[int(item["windowIndex"][p])]["musicScore"] >= POSITIVE_THRESHOLD
                                          for p in keep], dtype=bool))
        video_ids.append(np.asarray([item["name"]] * keep.size))
        window_index.append(item["windowIndex"][keep])
        b_ms.append(item["bMs"][keep])
        c_ms.append(item["cMs"][keep])
    if not b_rows:
        raise RuntimeError("没有任何带代理标签的窗")
    B = np.vstack(b_rows)
    C = np.vstack(c_rows) if any(row.shape[1] for row in c_rows) else np.zeros((B.shape[0], 0), np.float32)
    presence = np.concatenate([item["presence"] for item in videos])
    proxy_score = np.concatenate(proxy_scores)
    proxy_positive = np.concatenate(proxy_positive)
    video_id = np.concatenate(video_ids)
    window_ids = np.concatenate(window_index)
    b_timing = np.concatenate(b_ms)
    c_timing = np.concatenate(c_ms)
    # presence 与上面逐窗对齐：按同样顺序重排
    presence_rows = []
    for item in videos:
        proxy = labels[item["name"]]
        keep = [position for position, index in enumerate(item["windowIndex"]) if int(index) in proxy]
        if keep:
            presence_rows.append(item["presence"][np.asarray(keep, dtype=np.int64)])
    presence = np.concatenate(presence_rows)

    report = {
        "kind": "music-b-vs-c-proxy-comparison",
        "proxy": {
            "source": "CED AudioSet (asr/models/sherpa-onnx-ced-mini-audio-tagging-2024-04-19)",
            "positiveThreshold": POSITIVE_THRESHOLD,
            "uncertainBand": list(UNCERTAIN),
            "isHumanAnnotation": False,
            "note": "代理标签，不是人工听评；不能当准确率，只能做相对对照。",
            "labelList": proxy_summary.get("proxyLabels"),
            "positiveShare": round(float(proxy_positive.mean()), 4),
            "uncertainShare": round(float(np.mean((proxy_score >= UNCERTAIN[0]) & (proxy_score < UNCERTAIN[1]))), 4),
        },
        "windows": {
            "total": int(B.shape[0]),
            "byVideo": {name: int(np.sum(video_id == name)) for name in names},
            "proxyPositive": int(proxy_positive.sum()),
            "uncertain": int(np.sum((proxy_score >= UNCERTAIN[0]) & (proxy_score < UNCERTAIN[1]))),
        },
        "features": {"bDim": int(B.shape[1]), "cDim": int(C.shape[1]) if C.size else 0},
        "model": model_info,
        "timing": {
            "bMs": {"p50": percentile(b_timing, 50), "p95": percentile(b_timing, 95),
                    "mean": round(float(b_timing.mean()), 2) if b_timing.size else None},
            "cMs": {"p50": percentile(c_timing, 50), "p95": percentile(c_timing, 95),
                    "mean": round(float(c_timing.mean()), 2) if c_timing.size else None},
        },
        "runs": {},
    }

    def evaluate_feature(name, X):
        if X.size == 0 or X.shape[1] == 0:
            return {"skipped": "特征维度为 0"}
        folds = {}
        predictions = np.zeros(X.shape[0], dtype=np.float64)
        for held in names:
            mask = video_id == held
            if mask.sum() == 0 or (~mask).sum() == 0:
                continue
            begin = time.time()
            model = fit_ridge(X[~mask], proxy_score[~mask], lam=args.ridge)
            predictions[mask] = predict_ridge(model, X[mask])
            folds[held] = {"trainWindows": int((~mask).sum()), "testWindows": int(mask.sum()),
                           "trainMs": round((time.time() - begin) * 1000, 1)}
        metrics = scores_to_metrics(predictions, proxy_score, proxy_positive)
        metrics["flipRate"] = flip_rate(predictions, video_id)
        metrics["correlation"] = correlation(predictions, proxy_score)
        metrics["folds"] = folds
        return metrics

    b_metrics = evaluate_feature("b", B)
    c_metrics = evaluate_feature("c", C) if C.size else {"skipped": "没有 C 特征（MERT 未就绪）"}

    heuristic_guess = presence >= PRESENT_THRESHOLD
    heuristic_scores = np.where(heuristic_guess, 1.0, -1.0)
    heuristic = scores_to_metrics(heuristic_scores, proxy_score, proxy_positive)
    heuristic["flipRate"] = flip_rate(heuristic_scores, video_id)
    heuristic["correlation"] = correlation(heuristic_scores.astype(np.float64), proxy_score)
    heuristic["note"] = "启发式 music_present，无训练、未校准；只作参考"

    report["runs"] = {"B_baselineMfcc": b_metrics, "C_mertFrozen": c_metrics,
                      "H_probeHeuristic": heuristic}
    if "agreement" in b_metrics and "agreement" in c_metrics:
        report["delta"] = {
            "agreement": round(c_metrics["agreement"] - b_metrics["agreement"], 4),
            "f1Macro": round(c_metrics["f1Macro"] - b_metrics["f1Macro"], 4),
            "positiveF1": round(c_metrics["f1Positive"] - b_metrics["f1Positive"], 4),
            "flipRate": (None if c_metrics["flipRate"] is None or b_metrics["flipRate"] is None
                         else round(c_metrics["flipRate"] - b_metrics["flipRate"], 4)),
            "note": "代理标签上的差值；不是准确率差值。",
        }
    with open(os.path.join(args.out, "report.json"), "w", encoding="utf-8", newline="\n") as handle:
        json.dump(report, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print(json.dumps({"windows": report["windows"], "timing": report["timing"],
                      "B": {k: b_metrics.get(k) for k in ("agreement", "f1Macro", "flipRate")},
                      "C": {k: c_metrics.get(k) for k in ("agreement", "f1Macro", "flipRate")},
                      "H": {k: heuristic.get(k) for k in ("agreement", "f1Macro", "flipRate")},
                      "delta": report.get("delta")}, ensure_ascii=False, indent=2), flush=True)
    print("[eval] report -> %s" % os.path.join(args.out, "report.json"), flush=True)
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="B/C 音乐特征代理对照")
    parser.add_argument("--videos", nargs="+", required=True, help="输入视频路径")
    parser.add_argument("--out", default=os.path.join(ROOT, "out", "music-eval"))
    parser.add_argument("--track", type=int, default=None, help="固定音轨 ordinal；默认 auto")
    parser.add_argument("--sample-every", type=int, default=4, help="每隔 k 个窗取一个（覆盖整段视频）")
    parser.add_argument("--max-windows", type=int, default=0, help="每段视频最多算多少窗（0=不限）")
    parser.add_argument("--ridge", type=float, default=1.0)
    parser.add_argument("--no-model", action="store_true", help="不加载 MERT，只跑 B 与启发式")
    parser.add_argument("--force", action="store_true", help="忽略特征缓存重算")
    args = parser.parse_args(argv)
    return run(args)


if __name__ == "__main__":
    raise SystemExit(main())
