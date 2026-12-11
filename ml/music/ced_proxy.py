"""用已装的 CED AudioSet 打标器给指定视频打「代理标签」（不是人工标注）。

为什么只能在 asr venv 跑：sherpa-onnx 装在那里；ml venv 负责 torch/transformers，
两边各自做能做的事，中间用 JSONL 交换。

代理标签的定义（写死在这里，评测报告里必须照抄）：
  musicScore = max(CED 分数) over MUSIC_LABELS
  代理正例   = musicScore >= 0.5
  不确定带   = 0.3 <= musicScore < 0.7
它来自一个通用 AudioSet 分类器，**不是**人工听评：嘈杂的对话、解说、音效都会
污染它；只能用来比较 B/C 两组特征的相对好坏，不能当准确率。

输出（默认 out/music-eval/ced/）：
  <name>.jsonl    每窗一行：video/track/windowIndex/startSec/endSec/music/musicScore/speech/top/ms
  summary.json    每段视频的窗数、正例率、不确定带占比、打标耗时
"""

import argparse
import json
import os
import time

import numpy as np

MUSIC_LABELS = [
    "Music", "Musical instrument", "Background music", "Soundtrack music",
    "Theme music", "Video game music", "Jingle (music)", "Song", "Singing", "Vocal music",
]
PROXY_LABELS = ("Music", "Musical instrument", "Background music", "Soundtrack music", "Video game music")
POSITIVE_THRESHOLD = 0.5
UNCERTAIN = (0.3, 0.7)
RATE = 16000


def pick_track(streams, requested):
    """选音轨：默认 auto = 有第二条就用 ordinal 1（游戏混音，无麦克风）。"""
    if requested is not None:
        ordinal = int(requested)
        if not 0 <= ordinal < len(streams):
            raise RuntimeError("音轨序号 %d 超出范围（共 %d 条）" % (ordinal, len(streams)))
        return ordinal
    return 1 if len(streams) > 1 else 0


def decode_track(path, ordinal, chunk_seconds=10.0):
    """把一条音轨解成 16 kHz 单声道 float32 分块；调用方自己拼。"""
    import av

    container = av.open(path)
    try:
        streams = list(container.streams.audio)
        stream = streams[ordinal]
        resampler = av.AudioResampler(format="s16", layout="mono", rate=RATE)
        for frame in container.decode(stream):
            for item in resampler.resample(frame) or []:
                array = item.to_ndarray()
                if array.ndim == 2:
                    array = array[0]
                yield array.astype(np.float32) / 32768.0
    finally:
        container.close()


class WindowFeeder:
    """流式切窗：只要最近 window 秒，绝不把整条音轨留在内存里。"""

    def __init__(self, window_frames, stride_frames):
        self.window_frames = int(window_frames)
        self.stride_frames = int(stride_frames)
        self.buffer = np.zeros(0, dtype=np.float32)
        self.total = 0
        self.next_end = self.window_frames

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
                raise RuntimeError("窗口已经不在缓冲里：window=%d start=%d size=%d"
                                   % (self.window_frames, start, self.buffer.size))
            windows.append(self.buffer[start:start + self.window_frames].copy())
            self.next_end += self.stride_frames
        # 只保留够下一个窗用的尾部
        keep = max(self.window_frames, self.next_end - self.total) + self.stride_frames
        if self.buffer.size > keep:
            self.buffer = self.buffer[-keep:].copy()
        return windows


def load_tagger(model_dir, labels_path):
    import sherpa_onnx

    model = os.path.join(model_dir, "model.int8.onnx")
    if not os.path.exists(model):
        model = os.path.join(model_dir, "model.onnx")
    if not os.path.exists(model) or not os.path.exists(labels_path):
        raise RuntimeError("CED 模型文件缺失：%s" % model_dir)
    config = sherpa_onnx.AudioTaggingConfig(
        model=sherpa_onnx.AudioTaggingModelConfig(ced=model, num_threads=2, debug=False, provider="cpu"),
        labels=labels_path, top_k=8)
    started = time.time()
    tagger = sherpa_onnx.AudioTagging(config)
    return tagger, int((time.time() - started) * 1000)


def score_window(tagger, samples):
    stream = tagger.create_stream()
    stream.accept_waveform(RATE, samples)
    started = time.time()
    events = tagger.compute(stream, 527)
    elapsed_ms = int((time.time() - started) * 1000)
    scores = {item.name: float(item.prob) for item in (events or [])}
    music = {name: round(scores[name], 4) for name in MUSIC_LABELS if name in scores}
    proxy = max([scores.get(name, 0.0) for name in PROXY_LABELS] + [0.0])
    top = sorted(scores.items(), key=lambda item: item[1], reverse=True)[:6]
    return {
        "music": music,
        "musicScore": round(float(proxy), 4),
        "speech": round(float(scores.get("Speech", 0.0)), 4),
        "top": [{"name": name, "score": round(float(score), 4)} for name, score in top],
        "ms": elapsed_ms,
    }


def run(args):
    root = os.path.dirname(os.path.dirname(os.path.dirname(os.path.abspath(__file__))))
    model_dir = args.model_dir or os.path.join(root, "asr", "models",
                                               "sherpa-onnx-ced-mini-audio-tagging-2024-04-19")
    labels_path = os.path.join(model_dir, "class_labels_indices.csv")
    tagger, load_ms = load_tagger(model_dir, labels_path)
    print("[ced] tagger loaded in %d ms" % load_ms, flush=True)
    window_frames = int(RATE * args.window_ms / 1000.0)
    stride_frames = int(RATE * args.stride_ms / 1000.0)
    os.makedirs(args.out, exist_ok=True)
    summary = {"model": os.path.basename(model_dir), "loadMs": load_ms,
               "windowMs": args.window_ms, "strideMs": args.stride_ms,
               "musicLabels": MUSIC_LABELS, "proxyLabels": list(PROXY_LABELS),
               "positiveThreshold": POSITIVE_THRESHOLD, "uncertainBand": list(UNCERTAIN),
               "rate": RATE, "videos": []}
    for video in args.videos:
        name = os.path.splitext(os.path.basename(video))[0].replace(" ", "_")
        started = time.time()
        import av

        probe = av.open(video)
        streams = list(probe.streams.audio)
        probe.close()
        ordinal = pick_track(streams, args.track)
        feeder = WindowFeeder(window_frames, stride_frames)
        rows = []
        tag_ms = []
        feed_chunks = 0
        for chunk in decode_track(video, ordinal):
            feed_chunks += 1
            for samples in feeder.push(chunk):
                scored = score_window(tagger, samples)
                rows.append({
                    "video": name, "track": ordinal, "windowIndex": len(rows),
                    "startSec": round(len(rows) * args.stride_ms / 1000.0, 3),
                    "endSec": round(len(rows) * args.stride_ms / 1000.0 + args.window_ms / 1000.0, 3),
                    **scored,
                })
                tag_ms.append(scored["ms"])
        positive = sum(1 for row in rows if row["musicScore"] >= POSITIVE_THRESHOLD)
        uncertain = sum(1 for row in rows if UNCERTAIN[0] <= row["musicScore"] < UNCERTAIN[1])
        out_path = os.path.join(args.out, name + ".jsonl")
        with open(out_path, "w", encoding="utf-8", newline="\n") as handle:
            for row in rows:
                handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        row = {
            "video": name, "path": video, "track": ordinal, "windows": len(rows),
            "chunks": feed_chunks,
            "positive": positive, "positiveShare": round(positive / max(1, len(rows)), 4),
            "uncertain": uncertain, "uncertainShare": round(uncertain / max(1, len(rows)), 4),
            "tagMsP50": int(np.median(tag_ms)) if tag_ms else None,
            "tagMsP95": int(np.percentile(tag_ms, 95)) if tag_ms else None,
            "wallSec": round(time.time() - started, 1),
            "out": out_path,
        }
        summary["videos"].append(row)
        print("[ced] %s track=%d windows=%d positive=%d (%.1f%%) p50=%s ms wall=%.0fs"
              % (name, ordinal, len(rows), positive, 100.0 * positive / max(1, len(rows)),
                 row["tagMsP50"], row["wallSec"]), flush=True)
    with open(os.path.join(args.out, "summary.json"), "w", encoding="utf-8", newline="\n") as handle:
        json.dump(summary, handle, ensure_ascii=False, indent=2)
        handle.write("\n")
    print("[ced] done -> %s" % args.out, flush=True)
    return 0


def main(argv=None):
    parser = argparse.ArgumentParser(description="CED AudioSet 代理标签（非人工标注）")
    parser.add_argument("--videos", nargs="+", required=True, help="输入视频路径")
    parser.add_argument("--out", default=os.path.join(os.path.dirname(os.path.dirname(
        os.path.dirname(os.path.abspath(__file__)))), "out", "music-eval", "ced"))
    parser.add_argument("--model-dir", default=None)
    parser.add_argument("--track", type=int, default=None, help="固定音轨 ordinal；默认 auto")
    parser.add_argument("--window-ms", type=int, default=5000)
    parser.add_argument("--stride-ms", type=int, default=2500)
    args = parser.parse_args(argv)
    return run(args)


if __name__ == "__main__":
    raise SystemExit(main())
