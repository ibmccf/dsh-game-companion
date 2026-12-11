#!/usr/bin/env python3
"""Offline replay for the action branch: B0 / B1 / M0 on the same recordings.

One decode pass per video feeds three groups so they see identical frames:

* B0 - what the plugin does today: 750 ms sampling, 64x36 grid diff, a frame is
  "delivered" only when the change ratio passes the configured 0.03 threshold.
* B1 - the same recording plus the low-resolution 5 fps raw frames the new
  capture switch would provide, and the numpy local-change/motion-peak worker.
* M0 - B1 plus MoViNet-A0 stream candidates (torch path here; see
  ml/video/action_worker.py for the TF-Hub attempt and its graceful failure).

There are NO human annotations for these recordings, so recall/precision are
deliberately not computed. What is reported is counts, timing, resource use and
the number of dense (5 fps) change episodes the current 750 ms sampling never
sees.

    <repo>/ml/venv/Scripts/python.exe tools/replay-action.py \
        --videos "recording-a.mp4;recording-b.mov" \
        --out out/vision-replay/report.json

Use --max-seconds to smoke-test a prefix, --groups to skip M0.
"""

from __future__ import annotations

import argparse
import json
import os
import statistics
import sys
import tempfile
import time
from pathlib import Path

import numpy as np
from PIL import Image

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'ml' / 'video'))

import action_worker  # noqa: E402  (path inserted above)

B0_INTERVAL_MS = 750.0
B0_CHANGE_THRESHOLD = 0.03
B0_GRID = (64, 36)
B0_TOLERANCE = 12
RAW_MAX_W = 320
RAW_JPEG_QUALITY = 60
DENSE_EPISODE_MERGE_MS = 1000.0
B0_MATCH_WINDOW_MS = 400.0


def peak_rss_mb():
    try:
        import ctypes

        class Counters(ctypes.Structure):
            _fields_ = [
                ('cb', ctypes.c_ulong),
                ('PageFaultCount', ctypes.c_ulong),
                ('PeakWorkingSetSize', ctypes.c_size_t),
                ('WorkingSetSize', ctypes.c_size_t),
                ('QuotaPeakPagedPoolUsage', ctypes.c_size_t),
                ('QuotaPagedPoolUsage', ctypes.c_size_t),
                ('QuotaPeakNonPagedPoolUsage', ctypes.c_size_t),
                ('QuotaNonPagedPoolUsage', ctypes.c_size_t),
                ('PagefileUsage', ctypes.c_size_t),
                ('PeakPagefileUsage', ctypes.c_size_t),
            ]

        counters = Counters()
        counters.cb = ctypes.sizeof(counters)
        kernel32 = ctypes.WinDLL('kernel32', use_last_error=True)
        psapi = ctypes.WinDLL('psapi', use_last_error=True)
        kernel32.GetCurrentProcess.restype = ctypes.c_void_p
        psapi.GetProcessMemoryInfo.argtypes = [ctypes.c_void_p, ctypes.POINTER(Counters), ctypes.c_ulong]
        psapi.GetProcessMemoryInfo.restype = ctypes.c_int
        if not psapi.GetProcessMemoryInfo(kernel32.GetCurrentProcess(), ctypes.byref(counters), counters.cb):
            return None
        return round(counters.PeakWorkingSetSize / (1024 * 1024), 1)
    except Exception:
        return None


def grid_diff(previous: np.ndarray, current: np.ndarray) -> float:
    """Same rule as Grabber::Diff: per-channel tolerance on the 64x36 grid."""
    delta = np.abs(current.astype(np.int16) - previous.astype(np.int16))
    changed = (delta > B0_TOLERANCE).any(axis=2)
    return float(changed.mean())


def grid_of(image: Image.Image) -> np.ndarray:
    return np.asarray(image.convert('RGB').resize(B0_GRID, Image.BILINEAR), dtype=np.uint8)


def dense_episodes(times, ratios, threshold=B0_CHANGE_THRESHOLD, merge_ms=DENSE_EPISODE_MERGE_MS):
    episodes = []
    start = None
    last_hit = None
    peak = 0.0
    for at, ratio in zip(times, ratios):
        if ratio > threshold:
            peak = max(peak, ratio)
            if start is None:
                start = at
            elif last_hit is not None and at - last_hit > merge_ms:
                episodes.append({'startMs': start, 'endMs': last_hit, 'peak': round(peak, 4)})
                start = at
                peak = ratio
            last_hit = at
    if start is not None and last_hit is not None:
        episodes.append({'startMs': start, 'endMs': last_hit, 'peak': round(peak, 4)})
    return episodes


def summarize_latencies(values):
    if not values:
        return {'count': 0, 'p50': None, 'p95': None, 'mean': None, 'max': None}
    ordered = sorted(values)
    def pick(fraction):
        index = min(len(ordered) - 1, max(0, int(round(fraction * (len(ordered) - 1)))))
        return round(ordered[index], 2)
    return {
        'count': len(ordered),
        'p50': pick(0.50),
        'p95': pick(0.95),
        'mean': round(statistics.fmean(ordered), 2),
        'max': round(ordered[-1], 2),
    }


def b0_sample(sampler, image: Image.Image, at_ms: float):
    """Simulate the current plugin: one 750 ms sample and its grid diff."""
    grid = grid_of(image)
    if sampler['last'] is None:
        sampler['last'] = grid
        sampler['samples'] += 1
        return None
    ratio = grid_diff(sampler['last'], grid)
    sampler['last'] = grid
    sampler['samples'] += 1
    if ratio > B0_CHANGE_THRESHOLD:
        sampler['changePoints'].append({'ms': int(at_ms), 'diff': round(ratio, 4)})
        return ratio
    return None


def replay_video(path: Path, groups, max_seconds=None):
    import av

    container = av.open(str(path))
    stream = container.streams.video[0]
    duration = float(stream.duration * stream.time_base) if stream.duration else (
        float(container.duration) / 1_000_000.0 if container.duration else None
    )
    fps = float(stream.average_rate) if stream.average_rate else 30.0
    step_ms = 200.0  # the raw-frame cadence the capture switch would use at 5 fps

    b0 = {'samples': 0, 'changePoints': [], 'last': None, 'nextAt': 0.0, 'times': [], 'ratios': []}
    dense = {'times': [], 'ratios': [], 'lastGrid': None, 'lastAt': None}

    workers = {}
    if 'b1' in groups:
        workers['b1'] = action_worker.ActionWorker(action_worker.BaselineModel(), 3000, 1000, 5)
    if 'm0' in groups:
        try:
            started = time.perf_counter()
            model = action_worker.build_model('movinet_a0')
            init_ms = (time.perf_counter() - started) * 1000.0
            workers['m0'] = action_worker.ActionWorker(model, 3000, 1000, 5)
            workers['m0'].init_ms = round(init_ms, 1)
            workers['m0'].runtime = model.runtime
            workers['m0'].model_hash = model.model_hash
        except Exception as error:
            workers['m0'] = None
            m0_error = str(error)[:600]

    stats = {
        'b0': {'samples': 0, 'changePoints': 0, 'latencyMs': []},
        'b1': {'frames': 0, 'candidates': [], 'latencyMs': [], 'cpuSeconds': 0.0},
        'm0': {'frames': 0, 'candidates': [], 'latencyMs': [], 'cpuSeconds': 0.0},
    }
    if 'm0' in groups:
        stats['m0']['initMs'] = getattr(workers.get('m0'), 'init_ms', None)
        stats['m0']['runtime'] = getattr(workers.get('m0'), 'runtime', None)
        stats['m0']['modelHash'] = getattr(workers.get('m0'), 'model_hash', None)
        if workers.get('m0') is None:
            stats['m0']['ok'] = False
            stats['m0']['error'] = m0_error
        else:
            stats['m0']['ok'] = True

    started_wall = time.perf_counter()
    decoded = 0
    processed = 0
    next_target_ms = 0.0
    decode_started = time.perf_counter()
    cpu_before = time.process_time()
    try:
        for frame in container.decode(stream):
            decoded += 1
            at_ms = float(frame.time) * 1000.0
            if max_seconds is not None and at_ms > max_seconds * 1000.0:
                break
            if at_ms + 1e-6 < next_target_ms:
                continue
            next_target_ms = at_ms + step_ms
            # Downscale in swscale (C) instead of numpy: this is by far the
            # hottest loop of a 118-minute replay. The capture agent writes the
            # same width/height/aspect as its raw JPEGs.
            target_h = max(1, round(frame.height * RAW_MAX_W / frame.width))
            small = frame.reformat(width=RAW_MAX_W, height=target_h, format='rgb24')
            image = Image.fromarray(small.to_ndarray())
            processed += 1

            # B0: 750 ms sampling, change-only delivery.
            if at_ms >= b0['nextAt']:
                b0['nextAt'] = at_ms + B0_INTERVAL_MS
                tile = time.perf_counter()
                b0_sample(b0, image, at_ms)
                stats['b0']['latencyMs'].append((time.perf_counter() - tile) * 1000.0)

            # Dense reference: a change episode as the 5 fps stream sees it.
            grid = grid_of(image)
            if dense['lastGrid'] is not None:
                dense['ratios'].append(grid_diff(dense['lastGrid'], grid))
                dense['times'].append(at_ms)
            dense['lastGrid'] = grid

            for key, worker in workers.items():
                if worker is None:
                    continue
                cpu0 = time.process_time()
                tile = time.perf_counter()
                candidates = worker.on_frame(image, at_ms)
                elapsed = (time.perf_counter() - tile) * 1000.0
                stats[key]['cpuSeconds'] += time.process_time() - cpu0
                stats[key]['frames'] += 1
                stats[key]['latencyMs'].append(elapsed)
                for candidate in candidates:
                    candidate = dict(candidate)
                    candidate['wallMs'] = int(at_ms)
                    stats[key]['candidates'].append(candidate)
    finally:
        container.close()
    decode_ms = (time.perf_counter() - decode_started) * 1000.0
    total_cpu = time.process_time() - cpu_before
    wall_ms = (time.perf_counter() - started_wall) * 1000.0

    episodes = dense_episodes(dense['times'], dense['ratios'])
    change_times = [point['ms'] for point in b0['changePoints']]
    missed = []
    for episode in episodes:
        low = episode['startMs'] - B0_MATCH_WINDOW_MS
        high = episode['endMs'] + B0_MATCH_WINDOW_MS
        if not any(low <= at <= high for at in change_times):
            missed.append(episode)

    def novel(candidates):
        return [c for c in candidates if not any(
            abs(c['startMs'] - point) <= 1000 or abs(c['endMs'] - point) <= 1000
            for point in change_times
        )]

    report = {
        'video': str(path),
        'durationSec': round(duration, 2) if duration else None,
        'sourceFps': round(fps, 3),
        'sampledFrames': processed,
        'decodedFrames': decoded,
        'decodeWallMs': round(decode_ms, 1),
        'processWallMs': round(wall_ms, 1),
        'processCpuSeconds': round(total_cpu, 2),
        'peakRssMb': peak_rss_mb(),
        'b0': {
            'samples': b0['samples'],
            'changePoints': len(b0['changePoints']),
            'perSampleMs': summarize_latencies(stats['b0']['latencyMs']),
            'changePointTimes': [point['ms'] for point in b0['changePoints']][:500],
        },
        'denseReference': {
            'frames': len(dense['times']),
            'changeEpisodes': len(episodes),
            'episodes': episodes[:500],
            'b0MissedEpisodes': len(missed),
            'b0MissedExamples': missed[:40],
        },
        'b1': {
            'rawFrames': stats['b1']['frames'],
            'dropped': getattr(workers.get('b1'), 'dropped', None),
            'candidates': len(stats['b1']['candidates']),
            'novelVsB0': len(novel(stats['b1']['candidates'])),
            'perFrameMs': summarize_latencies(stats['b1']['latencyMs']),
            'cpuSeconds': round(stats['b1']['cpuSeconds'], 2),
            'candidateList': stats['b1']['candidates'][:500],
        },
        'm0': {
            'rawFrames': stats['m0']['frames'],
            'dropped': getattr(workers.get('m0'), 'dropped', None),
            'candidates': len(stats['m0']['candidates']),
            'novelVsB0': len(novel(stats['m0']['candidates'])),
            'perFrameMs': summarize_latencies(stats['m0']['latencyMs']),
            'cpuSeconds': round(stats['m0']['cpuSeconds'], 2),
            'initMs': stats['m0'].get('initMs'),
            'runtime': stats['m0'].get('runtime'),
            'modelHash': stats['m0'].get('modelHash'),
            'ok': stats['m0'].get('ok'),
            'error': stats['m0'].get('error'),
            'candidateList': stats['m0']['candidates'][:500],
        },
    }
    return report


def jpeg_probe(image: Image.Image, iterations=100):
    """Cost of the capture-side JPEG write and the worker-side decode."""
    import io

    encoded = []
    started = time.perf_counter()
    for _ in range(iterations):
        buffer = io.BytesIO()
        image.save(buffer, format='JPEG', quality=RAW_JPEG_QUALITY)
        encoded.append(buffer)
    encode_ms = (time.perf_counter() - started) * 1000.0 / iterations
    started = time.perf_counter()
    for buffer in encoded:
        buffer.seek(0)
        with Image.open(buffer) as decoded:
            decoded.load()
    decode_ms = (time.perf_counter() - started) * 1000.0 / iterations
    return {
        'iterations': iterations,
        'encodeP50Ms': round(encode_ms, 2),
        'decodeP50Ms': round(decode_ms, 2),
        'bytes': len(encoded[0].getvalue()) if encoded else 0,
    }


def main(argv=None):
    parser = argparse.ArgumentParser(description='Replay B0/B1/M0 on recordings.')
    parser.add_argument('--videos', required=True, help='semicolon-separated video paths')
    parser.add_argument('--groups', default='b0,b1,m0')
    parser.add_argument('--max-seconds', type=float, default=None)
    parser.add_argument('--out', default='')
    parser.add_argument('--jpeg-probe-video', default='')
    args = parser.parse_args(argv)

    groups = {part.strip() for part in args.groups.split(',') if part.strip()}
    videos = [Path(part) for part in args.videos.split(';') if part.strip()]
    reports = []
    for path in videos:
        if not path.is_file():
            reports.append({'video': str(path), 'error': 'file not found'})
            continue
        print('replaying', path, flush=True)
        reports.append(replay_video(path, groups, args.max_seconds))

    jpeg = None
    if args.jpeg_probe_video:
        import av
        container = av.open(args.jpeg_probe_video)
        stream = container.streams.video[0]
        for frame in container.decode(stream):
            image = Image.fromarray(frame.to_ndarray(format='rgb24'))
            width, height = image.size
            image = image.resize((RAW_MAX_W, max(1, round(height * RAW_MAX_W / width))), Image.BILINEAR)
            jpeg = jpeg_probe(image)
            break
        container.close()

    summary = {
        'generatedAt': time.strftime('%Y-%m-%dT%H:%M:%S'),
        'groups': sorted(groups),
        'thresholds': {
            'b0IntervalMs': B0_INTERVAL_MS,
            'b0ChangeThreshold': B0_CHANGE_THRESHOLD,
            'rawMaxWidth': RAW_MAX_W,
            'rawJpegQuality': RAW_JPEG_QUALITY,
        },
        'annotation': 'none: recall/precision cannot be computed, only counts and cost',
        'jpegProbe': jpeg,
        'videos': reports,
    }
    if args.out:
        out = Path(args.out)
        out.parent.mkdir(parents=True, exist_ok=True)
        out.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding='utf-8')
        print('wrote', out, flush=True)
    print(json.dumps(summary, ensure_ascii=False)[:2000], flush=True)
    return 0


if __name__ == '__main__':
    sys.exit(main())
