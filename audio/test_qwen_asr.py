"""Qwen adapter contract tests, without weights, PyTorch or audio capture."""
import sys
import tempfile
import unittest
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
from asr import create_backend


class QwenAsrTest(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.model_dir = directory.name
        (Path(directory.name) / 'config.json').write_text('{}', encoding='utf-8')
        self.torch = SimpleNamespace(
            float16=object(), float32=object(), get_num_threads=lambda: 12,
            set_num_threads=Mock(), cuda=SimpleNamespace(is_available=lambda: False),
        )
        self.model = Mock()
        self.model.transcribe.return_value = [SimpleNamespace(text='  测试成功。  ', language='Chinese')]
        self.loader = Mock(return_value=self.model)
        modules = patch.dict(sys.modules, {'torch': self.torch,
            'qwen_asr': SimpleNamespace(Qwen3ASRModel=SimpleNamespace(from_pretrained=self.loader))})
        modules.start()
        self.addCleanup(modules.stop)

    def build(self, **config):
        return create_backend({'engine': 'qwen3-asr', 'model': self.model_dir, **config})

    def test_cpu_utterance_context_language_and_no_fabricated_confidence(self):
        backend = self.build(language='zh', hotwords='小明，术语')
        self.loader.assert_called_once_with(self.model_dir, dtype=self.torch.float32,
            device_map='cpu', local_files_only=True, max_inference_batch_size=1, max_new_tokens=256)
        self.torch.set_num_threads.assert_called_once_with(4)
        pcm = np.zeros(16000, dtype=np.float32)
        result = backend.transcribe(pcm)
        self.model.transcribe.assert_called_once_with(audio=(pcm, 16000), language='Chinese', context='小明、术语')
        self.assertEqual(result['text'], '测试成功。')
        self.assertEqual(result['language'], 'Chinese')
        self.assertGreaterEqual(result['ms'], 0)
        self.assertNotIn('confidence', result)

    def test_auto_cuda_and_diagnostic(self):
        with self.assertRaisesRegex(RuntimeError, 'CUDA unavailable'):
            self.build(device='cuda')
        self.torch.cuda.is_available = lambda: True
        backend = self.build(device='cuda', language='auto')
        self.assertIsNone(backend.language)
        self.assertEqual(self.loader.call_args.kwargs['device_map'], 'cuda:0')
        self.assertIs(self.loader.call_args.kwargs['dtype'], self.torch.float16)
        self.torch.set_num_threads.assert_not_called()

    def test_missing_model_fails_without_loading_or_downloading(self):
        with self.assertRaisesRegex(FileNotFoundError, 'Qwen3-ASR model not found'):
            self.build(model=str(Path(self.model_dir) / 'missing'))
        self.loader.assert_not_called()


if __name__ == '__main__':
    unittest.main()
