"""The Qwen cloud engine also defers transcription to the Host.

The sidecar must keep cutting and tagging locally, and must never try to load a
Python ASR backend for it: the audio leaves this process only through the Host,
which enforces the per-channel remote-ASR permission.
"""
import base64
import io
import unittest
import wave
from time import monotonic, sleep
from unittest.mock import patch

import numpy as np

from asr import create_backend
from asr_runtime import AsrRuntime


class QwenCloudDeferredTest(unittest.TestCase):
    def test_qwen_cloud_engine_queues_pcm16_and_reports_its_model(self):
        runtime = AsrRuntime()
        self.addCleanup(runtime.stop)
        with patch('asr_runtime.create_backend', side_effect=AssertionError('deferred engine loaded a backend')) as backend:
            started = runtime.start({
                'engine': 'qwen-cloud',
                'model': 'qwen-audio-3.1-asr-flash',
                'vadEngine': 'energy',
                'vadHangoverMs': 100,
            })
            self.assertTrue(started['ok'])
            status = runtime.status()
            self.assertTrue(status['deferred'])
            self.assertEqual(status['engine'], 'qwen-cloud')
            self.assertEqual(status['model'], 'qwen-audio-3.1-asr-flash')
            runtime.feed(np.full(16000, 0.2, np.float32), 'game', capture_end_ms=12000)
            runtime.feed(np.zeros(16000, np.float32), 'game', capture_end_ms=13000)
            deadline = monotonic() + 2
            while monotonic() < deadline and not runtime.segments_since(0):
                sleep(0.01)
            segment, = runtime.segments_since(0)
            self.assertEqual((segment['channel'], segment['durSec']), ('game', 1.1))
            self.assertEqual(runtime.events_since(0), [])
            with wave.open(io.BytesIO(base64.b64decode(segment['wav'])), 'rb') as wav:
                self.assertEqual((wav.getnchannels(), wav.getsampwidth(), wav.getframerate()), (1, 2, 16000))
            backend.assert_not_called()
        with self.assertRaisesRegex(ValueError, 'plugin host'):
            create_backend({'engine': 'qwen-cloud'})


if __name__ == '__main__':
    unittest.main()
