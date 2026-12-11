"""音乐支路纯逻辑单测：特征、环形缓冲、取窗。

只用 numpy，不加载任何权重；两种解释器都能跑：
    ml\venv\Scripts\python.exe -m unittest audio.test_music_features -v
    asr\venv\Scripts\python.exe -m unittest audio.test_music_features -v
"""

import os
import sys
import unittest

import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import music_features as mf  # noqa: E402
from music_ring import MusicRing, WindowPlanner  # noqa: E402


def tone(seconds=5.0, rate=mf.MODEL_RATE, frequency=220.0, amplitude=0.2):
    times = np.arange(int(rate * seconds)) / rate
    return (amplitude * np.sin(2 * np.pi * frequency * times)).astype(np.float32)


class ConversionTest(unittest.TestCase):
    def test_int16_stereo_is_scaled_to_unit_range(self):
        samples = np.array([[0, 0], [16384, 16384], [-32768, -32768]], dtype=np.int16)
        mono = mf.to_mono(samples)
        self.assertEqual(mono.dtype, np.float32)
        self.assertEqual(mono.shape, (3,))
        self.assertAlmostEqual(float(mono[0]), 0.0, places=6)
        self.assertAlmostEqual(float(mono[1]), 0.5, places=4)
        self.assertAlmostEqual(float(mono[2]), -1.0, places=6)

    def test_float_stereo_is_averaged_without_rescaling(self):
        samples = np.array([[0.5, -0.5], [0.25, 0.75]], dtype=np.float32)
        mono = mf.to_mono(samples)
        self.assertAlmostEqual(float(mono[0]), 0.0, places=6)
        self.assertAlmostEqual(float(mono[1]), 0.5, places=6)

    def test_resample_48k_to_24k_halves_the_length_and_keeps_dc(self):
        data = np.ones(48000, dtype=np.float32) * 0.25
        out = mf.resample(data, 48000, 24000)
        self.assertEqual(out.size, 24000)
        self.assertAlmostEqual(float(out.mean()), 0.25, places=6)

    def test_resample_non_integer_ratio_is_monotonic_in_length(self):
        data = np.zeros(44100, dtype=np.float32)
        out = mf.resample(data, 44100, 24000)
        self.assertLess(abs(out.size - 24000), 10)


class MfccTest(unittest.TestCase):
    def test_shape_and_finiteness(self):
        coefficients = mf.mfcc(tone(1.0), sr=mf.MODEL_RATE)
        self.assertEqual(coefficients.shape[1], 20)
        self.assertGreater(coefficients.shape[0], 50)
        self.assertTrue(np.isfinite(coefficients).all())

    def test_short_window_returns_empty_instead_of_raising(self):
        self.assertEqual(mf.mfcc(np.zeros(100, dtype=np.float32)).shape[0], 0)

    def test_deltas_keep_the_shape_and_extra_frames_are_zero(self):
        coefficients = mf.mfcc(tone(1.0), sr=mf.MODEL_RATE)
        differ = mf.deltas(coefficients)
        self.assertEqual(differ.shape, coefficients.shape)
        self.assertTrue(np.isfinite(differ).all())
        short = np.zeros((2, 20), dtype=np.float32)
        self.assertTrue(np.allclose(mf.deltas(short), 0.0))


class MusicPresenceTest(unittest.TestCase):
    def test_a_steady_two_tone_reads_as_music(self):
        rate = mf.MODEL_RATE
        signal = tone(5.0, rate, 220.0, 0.2) + tone(5.0, rate, 330.0, 0.1)
        score, detail = mf.music_presence(signal, sr=rate)
        self.assertGreater(score, 0.5, detail)
        self.assertGreater(detail["tonalShare"], 0.5)

    def test_white_noise_is_not_music(self):
        noise = (np.random.default_rng(7).standard_normal(mf.MODEL_RATE * 5) * 0.1).astype(np.float32)
        score, _detail = mf.music_presence(noise, sr=mf.MODEL_RATE)
        self.assertLess(score, 0.1)

    def test_silence_is_not_music(self):
        score, detail = mf.music_presence(np.zeros(mf.MODEL_RATE * 5, dtype=np.float32), sr=mf.MODEL_RATE)
        self.assertEqual(score, 0.0)
        self.assertEqual(detail["activeShare"], 0.0)

    def test_an_empty_window_does_not_raise(self):
        score, _detail = mf.music_presence(np.zeros(0, dtype=np.float32), sr=mf.MODEL_RATE)
        self.assertEqual(score, 0.0)


class BaselineFeaturesTest(unittest.TestCase):
    def test_vector_is_finite_and_named(self):
        vector, names = mf.baseline_features(tone(2.0), sr=mf.MODEL_RATE)
        self.assertEqual(vector.shape, (73,))
        self.assertEqual(len(names), 73)
        self.assertTrue(np.isfinite(vector).all())

    def test_summary_is_small_and_deterministic(self):
        vector, _names = mf.baseline_features(tone(2.0), sr=mf.MODEL_RATE)
        first = mf.feature_summary(vector)
        second = mf.feature_summary(vector.copy())
        self.assertEqual(first, second)
        self.assertEqual(first["dim"], 73)
        self.assertEqual(len(first["proj"]), mf._SUMMARY_DIM)


class MusicRingTest(unittest.TestCase):
    def test_window_returns_the_requested_tail(self):
        ring = MusicRing(10, channels=2)
        ring.append(np.arange(20, dtype=np.int16).reshape(10, 2))
        window = ring.window(10, 5)
        self.assertEqual(window.shape, (5, 2))
        self.assertEqual(window[0, 0], 10)
        self.assertEqual(window[-1, 0], 18)

    def test_window_that_is_not_retained_returns_none(self):
        ring = MusicRing(10, channels=2)
        ring.append(np.zeros((10, 2), dtype=np.int16))
        self.assertIsNone(ring.window(10, 15))

    def test_ring_wraps_and_keeps_the_latest_frames(self):
        ring = MusicRing(4, channels=1)
        ring.append(np.array([[1], [2], [3]], dtype=np.int16))
        ring.append(np.array([[4], [5]], dtype=np.int16))
        self.assertEqual(ring.total, 5)
        window = ring.window(5, 4)
        self.assertEqual([int(value) for value in window[:, 0]], [2, 3, 4, 5])

    def test_oversized_write_keeps_only_the_tail(self):
        ring = MusicRing(3, channels=1)
        ring.append(np.array([[1], [2], [3], [4], [5]], dtype=np.int16))
        self.assertEqual([int(value) for value in ring.window(5, 3)[:, 0]], [3, 4, 5])

    def test_reset_empties_everything(self):
        ring = MusicRing(4, channels=1)
        ring.append(np.ones((4, 1), dtype=np.int16))
        ring.reset()
        self.assertEqual(ring.total, 0)
        self.assertIsNone(ring.window(4, 2))


class WindowPlannerTest(unittest.TestCase):
    def test_first_window_waits_for_a_full_buffer(self):
        planner = WindowPlanner(window_frames=5000, stride_frames=2500)
        self.assertIsNone(planner.due(4999))
        self.assertEqual(planner.due(5000), 5000)

    def test_stride_spacing_and_no_duplicates(self):
        planner = WindowPlanner(window_frames=5000, stride_frames=2500)
        self.assertEqual(planner.due(6000), 5000)
        planner.mark(5000)
        self.assertIsNone(planner.due(6000))
        self.assertEqual(planner.due(7500), 7500)
        planner.mark(7500)
        self.assertIsNone(planner.due(7500))
        self.assertEqual(planner.due(10000), 10000)

    def test_a_long_gap_only_nominates_one_aligned_window(self):
        planner = WindowPlanner(window_frames=5000, stride_frames=2500)
        planner.mark(5000)
        self.assertEqual(planner.due(20000), 20000)
        self.assertEqual(planner.skipped(20000), 15000)


if __name__ == '__main__':
    unittest.main(verbosity=2)
