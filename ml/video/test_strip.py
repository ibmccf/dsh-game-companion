#!/usr/bin/env python3
# -*- coding: utf-8 -*-
r"""Unit tests for the strip command and frame areas in action_worker.

Run either way:
    ml\venv\Scripts\python.exe -m unittest ml.video.test_strip
    ml\venv\Scripts\python.exe ml\video\test_strip.py
"""

import io
import json
import sys
import tempfile
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import numpy as np
from PIL import Image

import action_worker as aw


def metas(times):
    return [{'seq': index + 1, 'ms': ms} for index, ms in enumerate(times)]


class SelectStripFramesTest(unittest.TestCase):
    def picked_seqs(self, frames, areas, target):
        picked = aw.select_strip_frames(frames, areas, target)
        return [frames[i]['seq'] for i in picked]

    def test_keeps_first_and_last(self):
        frames = metas([0, 1000, 2000, 3000])
        picked = self.picked_seqs(frames, [0.0, 0.0, 0.0, 0.0], 2)
        self.assertEqual(picked[0], 1)
        self.assertEqual(picked[-1], 4)

    def test_coverage_splits_large_gaps(self):
        # 1 s spacing, 5 slots: midpoints must be chosen so coverage is even.
        frames = metas([i * 1000 for i in range(9)])
        picked = self.picked_seqs(frames, [0.0] * 9, 5)
        self.assertEqual(picked, [1, 3, 5, 7, 9])

    def test_coverage_reaches_1_2s_when_dense_enough(self):
        # 0.5 s spacing over 8 s with 9 slots: every gap ends at 1.0 s.
        frames = metas([i * 500 for i in range(17)])
        picked = aw.select_strip_frames(frames, [0.0] * 17, 9)
        seqs = [frames[i]['seq'] for i in picked]
        self.assertEqual(seqs, [1, 3, 5, 7, 9, 11, 13, 15, 17])
        times = [frames[i]['ms'] for i in picked]
        gaps = [b - a for a, b in zip(times, times[1:])]
        self.assertTrue(all(gap <= 1200 for gap in gaps))

    def test_area_priority_when_no_gap_needs_covering(self):
        frames = metas([0, 200, 400, 600, 800])
        picked = self.picked_seqs(frames, [0.0, 0.1, 0.9, 0.1, 0.0], 3)
        self.assertEqual(picked, [1, 3, 5])

    def test_area_tie_goes_to_more_central_frame(self):
        frames = metas([0, 200, 400, 600, 800])
        picked = self.picked_seqs(frames, [0.0, 0.5, 0.5, 0.1, 0.0], 3)
        self.assertEqual(picked, [1, 3, 5])

    def test_target_above_count_returns_all_in_time_order(self):
        frames = metas([2000, 0, 1000])
        picked = aw.select_strip_frames(frames, [0.0, 0.0, 0.0], 8)
        self.assertEqual([frames[i]['ms'] for i in picked], [0, 1000, 2000])


class ChangeAreaTest(unittest.TestCase):
    def test_identical_frames_zero_and_full_change_one(self):
        black = np.zeros((36, 64), dtype=np.uint8)
        white = np.full((36, 64), 255, dtype=np.uint8)
        self.assertEqual(aw.BaselineModel.change_area(black, black), 0.0)
        self.assertEqual(aw.BaselineModel.change_area(black, white), 1.0)
        self.assertEqual(aw.BaselineModel().change_area(black, white), 1.0)

    def test_half_frame_changed(self):
        black = np.zeros((36, 64), dtype=np.uint8)
        half = black.copy()
        half[:, :32] = 255
        self.assertAlmostEqual(aw.BaselineModel.change_area(black, half), 0.5)


class StripCommandTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def make_frame(self, name, color, ms, seq, checker=False):
        path = self.dir / name
        if checker:
            arr = np.indices((90, 160)).sum(axis=0) % 2 * 255
            img = Image.fromarray(arr.astype('uint8'), mode='L').convert('RGB')
        else:
            img = Image.new('RGB', (160, 90), color)
        img.save(str(path))
        return {'seq': seq, 'ms': ms, 'path': str(path)}

    def eight_frames(self):
        colors = [(255, 0, 0), (0, 255, 0), (0, 0, 255), (255, 255, 0),
                  (255, 0, 255), (0, 255, 255), (255, 255, 255), (0, 0, 0)]
        return [self.make_frame('f%d.png' % i, colors[i], i * 1000, i + 1)
                for i in range(8)]

    def test_success_png_size_4x2_tile320(self):
        out = self.dir / 'nested' / 'strip.png'
        reply = aw.strip_command({
            'cmd': 'strip', 'reqId': 'r1', 'candidateId': 'a-1',
            'out': str(out), 'frames': self.eight_frames(),
            'cols': 4, 'tileW': 320, 'burnTime': True, 'targetCells': 8,
        })
        self.assertTrue(reply['ok'], reply)
        self.assertEqual(reply['reqId'], 'r1')
        self.assertEqual(reply['modelRuntime'], 'pillow')
        self.assertEqual((reply['width'], reply['height']), (1280, 396))
        self.assertEqual(reply['cells'], 8)
        self.assertEqual(reply['picked'], [1, 2, 3, 4, 5, 6, 7, 8])
        self.assertEqual(len(reply['areas']), 8)
        self.assertEqual(reply['areas'][0]['area'], 0.0)
        with Image.open(str(out)) as img:
            self.assertEqual(img.size, (1280, 396))

    def test_default_target_caps_at_eight(self):
        frames = [self.make_frame('g%d.png' % i, (i * 20, 0, 0), i * 500, i + 1)
                  for i in range(10)]
        out = self.dir / 'strip.png'
        reply = aw.strip_command({'out': str(out), 'frames': frames, 'cols': 4,
                                  'tileW': 320, 'burnTime': True})
        self.assertTrue(reply['ok'], reply)
        self.assertEqual(reply['cells'], 8)

    def test_burn_time_false_has_no_label_bar(self):
        frames = self.eight_frames()[:4]
        out = self.dir / 'strip.png'
        reply = aw.strip_command({'out': str(out), 'frames': frames, 'cols': 4,
                                  'tileW': 320, 'burnTime': False, 'targetCells': 4})
        self.assertTrue(reply['ok'], reply)
        self.assertEqual(reply['height'], 180)

    def test_missing_and_bad_frames_are_skipped(self):
        frames = self.eight_frames()
        bad = self.dir / 'bad.png'
        bad.write_text('not a png', encoding='utf-8')
        frames.insert(2, {'seq': 91, 'ms': 1500, 'path': str(self.dir / 'nope.png')})
        frames.insert(4, {'seq': 92, 'ms': 2500, 'path': str(bad)})
        reply = aw.strip_command({'reqId': 7, 'out': str(self.dir / 's.png'),
                                  'frames': frames, 'cols': 4, 'tileW': 320,
                                  'burnTime': True, 'targetCells': 8})
        self.assertTrue(reply['ok'], reply)
        self.assertEqual([item['seq'] for item in reply['skipped']], [91, 92])
        self.assertEqual(reply['cells'], 8)

    def test_all_frames_bad_returns_only_error_fields(self):
        reply = aw.strip_command({
            'reqId': 'rx', 'out': str(self.dir / 's.png'),
            'frames': [{'seq': 1, 'ms': 0, 'path': str(self.dir / 'gone.png')}],
            'cols': 4, 'tileW': 320,
        })
        self.assertFalse(reply['ok'])
        self.assertEqual(set(reply.keys()), {'ok', 'reqId', 'error'})
        self.assertEqual(reply['reqId'], 'rx')

    def test_missing_out_is_an_error_reply_not_a_raise(self):
        reply = aw.strip_command({'reqId': 3, 'frames': self.eight_frames()})
        self.assertFalse(reply['ok'])
        self.assertEqual(set(reply.keys()), {'ok', 'reqId', 'error'})


class ServeStripTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.dir = Path(self.tmp.name)

    def tearDown(self):
        self.tmp.cleanup()

    def test_strip_inside_serve_does_not_disturb_frames(self):
        black = self.dir / 'black.png'
        white = self.dir / 'white.png'
        Image.new('RGB', (160, 90), (0, 0, 0)).save(str(black))
        Image.new('RGB', (160, 90), (255, 255, 255)).save(str(white))
        strip_out = self.dir / 'strip.png'
        lines = [
            {'cmd': 'init', 'model': 'baseline', 'windowMs': 3000,
             'strideMs': 1000, 'fps': 5, 'warmupMs': 0},
            {'cmd': 'frame', 'seq': 1, 'ms': 0, 'path': str(black), 'epoch': 1},
            {'cmd': 'strip', 'reqId': 's1', 'out': str(strip_out),
             'frames': [{'seq': 1, 'ms': 0, 'path': str(black)},
                        {'seq': 2, 'ms': 1000, 'path': str(white)}],
             'cols': 2, 'tileW': 320, 'burnTime': True},
            {'cmd': 'frame', 'seq': 2, 'ms': 1000, 'path': str(white), 'epoch': 1},
            {'cmd': 'quit'},
        ]
        stdin = io.StringIO(chr(10).join(json.dumps(x) for x in lines) + chr(10))
        stdout = io.StringIO()
        code = aw.serve(stdin=stdin, stdout=stdout)
        self.assertEqual(code, 0)
        replies = [json.loads(x) for x in stdout.getvalue().splitlines() if x.strip()]
        self.assertEqual(len(replies), 5)
        self.assertTrue(replies[0]['ok'])
        # frame replies carry areas; first frame has no predecessor.
        self.assertEqual(replies[1]['areas'], [{'seq': 1, 'ms': 0, 'area': 0.0}])
        # strip succeeded between the two frames...
        self.assertTrue(replies[2]['ok'], replies[2])
        self.assertEqual(replies[2]['reqId'], 's1')
        self.assertTrue(strip_out.is_file())
        # ...and the following frame is processed normally, area vs previous.
        self.assertTrue(replies[3]['ok'], replies[3])
        self.assertEqual(replies[3]['seq'], 2)
        self.assertEqual(replies[3]['areas'][-1], {'seq': 2, 'ms': 1000, 'area': 1.0})
        self.assertTrue(replies[4]['ok'])


if __name__ == '__main__':
    unittest.main(verbosity=2)
