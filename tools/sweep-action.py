
"""Sweep action thresholds on the supplied recordings, in ONE model pass per video.

Why one pass: the model is the expensive part (30 s init + ~25 ms/frame). Each run
records the top-5 per evaluated window, then thresholds and warm-up are applied
offline, so every combination sees exactly the same probabilities.

Usage:
  python tools/sweep-action.py --videos recording-a.mp4 recording-b.mov --model movinet_a0 --seconds 300 --out out/vision-sweep
"""
import argparse, json, os, sys, time
from pathlib import Path

import av
import numpy as np

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'ml' / 'video'))
import action_worker as aw  # noqa: E402

THRESHOLDS = [0.05, 0.08, 0.12, 0.20]
WARMUPS = [0, 3000]
EXIT_RATIO = 0.42  # 0.05 / 0.12, the shipped hysteresis ratio


def decode_frames(path, seconds, fps):
    container = av.open(path)
    stream = container.streams.video[0]
    step = 1.0 / fps
    next_at = 0.0
    out = []
    for frame in container.decode(stream):
        t = float(frame.pts * stream.time_base)
        if t + 1e-9 < next_at:
            continue
        out.append((t * 1000.0, frame.to_image().convert('RGB')))
        next_at += step
        if t >= seconds:
            break
    container.close()
    return out


def episodes(windows, enter, warmup_ms):
    """Hysteresis over recorded top-1 scores, exactly like ActionWorker.evaluate."""
    exit_threshold = enter * EXIT_RATIO
    inside = False
    found = []
    current = None
    for record in windows:
        if record['ms'] < warmup_ms:
            inside = False
            current = None
            continue
        top = record['top5']
        if not top:
            continue
        label, score = top[0]['label'], top[0]['score']
        if inside:
            if score < exit_threshold:
                inside = False
                current['endMs'] = record['ms']
                found.append(current)
                current = None
            continue
        if score < enter:
            continue
        inside = True
        current = {'startMs': record['ms'], 'endMs': record['ms'], 'label': label,
                   'score': score, 'top3': top[:3], 'labelAtExit': None}
    if current is not None:
        found.append(current)
    return found


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('--videos', nargs='+', required=True, help='input video paths')
    parser.add_argument('--model', default='movinet_a0')
    parser.add_argument('--seconds', type=float, default=300.0)
    parser.add_argument('--fps', type=float, default=5.0)
    parser.add_argument('--stride-ms', type=float, default=1000.0)
    parser.add_argument('--out', default='out/vision-sweep')
    args = parser.parse_args()
    out_dir = ROOT / args.out
    out_dir.mkdir(parents=True, exist_ok=True)

    model = aw.build_model(args.model, None)
    print(json.dumps({'init': {'model': model.name, 'runtime': model.runtime,
                               'modelHash': model.model_hash,
                               'labelSource': getattr(model, 'label_source', ''),
                               'enter': model.enter_threshold,
                               'exit': model.exit_threshold}}, ensure_ascii=False))

    report = []
    for path in args.videos:
        started = time.time()
        frames = decode_frames(path, args.seconds, args.fps)
        model.reset()
        windows = []
        next_eval = 0.0
        for ms, image in frames:
            try:
                model.push(image, ms)
            except Exception as error:
                print('push error', ms, error)
                continue
            if ms + 1e-6 < next_eval:
                continue
            next_eval = ms + args.stride_ms
            signals = model.evaluate(None)
            if signals:
                windows.append({'ms': round(ms, 1),
                                'top5': [{'label': label, 'score': score} for label, score in signals]})
        combos = []
        for threshold in THRESHOLDS:
            for warmup in WARMUPS:
                found = episodes(windows, threshold, warmup)
                combos.append({
                    'enter': threshold,
                    'warmupMs': warmup,
                    'count': len(found),
                    'labels': sorted({item['label'] for item in found}),
                    'nominationList': found,
                })
        tops = {}
        for window in windows:
            if window['top5']:
                label = window['top5'][0]['label']
                tops[label] = tops.get(label, 0) + 1
        report.append({
            'video': path,
            'seconds': args.seconds,
            'frames': len(frames),
            'windows': len(windows),
            'wallMs': round((time.time() - started) * 1000.0),
            'model': model.name,
            'modelHash': model.model_hash,
            'labelSource': getattr(model, 'label_source', ''),
            'topLabels': sorted(tops.items(), key=lambda kv: -kv[1])[:8],
            'combos': combos,
        })
        (out_dir / (Path(path).stem.replace(' ', '_') + '.json')).write_text(
            json.dumps(report[-1], ensure_ascii=False, indent=1), encoding='utf-8')
        print(json.dumps({'video': path, 'windows': len(windows),
                          'summary': [{'enter': c['enter'], 'warmup': c['warmupMs'],
                                       'count': c['count']} for c in combos]}, ensure_ascii=False))
    (out_dir / 'sweep.json').write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding='utf-8')
    print('WROTE', str(out_dir / 'sweep.json'))


if __name__ == '__main__':
    main()
