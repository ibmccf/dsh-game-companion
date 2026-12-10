"""The cloud engine cuts WAV locally and never loads a transcriber in Python."""
import base64
import io
import unittest
import wave
from time import monotonic, sleep
from unittest.mock import patch

import numpy as np

from asr import create_backend
from asr_runtime import AsrRuntime


class DeepSeekDeferredTest(unittest.TestCase):
    def test_cloud_engine_queues_pcm16_with_local_timestamp_and_channel(self):
        runtime = AsrRuntime()
        self.addCleanup(runtime.stop)
        with patch('asr_runtime.create_backend', side_effect=AssertionError('deferred engine loaded a backend')) as backend:
            started = runtime.start({'engine': 'deepseek-asr', 'vadEngine': 'energy', 'vadHangoverMs': 100})
            self.assertTrue(started['ok'])
            self.assertTrue(runtime.status()['deferred'])
            self.assertEqual(runtime.status()['model'], '')
            runtime.feed(np.full(16000, 0.2, np.float32), 'player', capture_end_ms=18250)
            runtime.feed(np.zeros(16000, np.float32), 'player', capture_end_ms=19250)
            deadline = monotonic() + 2
            while monotonic() < deadline and not runtime.segments_since(0):
                sleep(0.01)
            segment, = runtime.segments_since(0)
            self.assertEqual((segment['t'], segment['channel'], segment['durSec']), (17250, 'player', 1.1))
            self.assertEqual((segment['captureStartMs'], segment['captureEndMs']), (17250, 18350))
            self.assertEqual(runtime.segments_since(segment['id']), [])
            self.assertEqual(runtime.events_since(0), [])
            with wave.open(io.BytesIO(base64.b64decode(segment['wav'])), 'rb') as wav:
                self.assertEqual((wav.getnchannels(), wav.getsampwidth(), wav.getframerate(), wav.getnframes()), (1, 2, 16000, 17600))
            backend.assert_not_called()
        with self.assertRaisesRegex(ValueError, 'plugin host'):
            create_backend({'engine': 'deepseek-asr'})
