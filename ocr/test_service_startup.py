"""Regression tests for sidecar startup, without model inference."""

import io
import json
import os
import sys
import tempfile
import threading
import types
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from unittest.mock import Mock, patch
from urllib.error import HTTPError
from urllib.request import Request, urlopen

import service


class StartupTests(unittest.TestCase):
    def test_standard_keeps_default_rapidocr_configuration(self):
        rapidocr = Mock()
        with patch.dict(sys.modules, {"rapidocr": types.SimpleNamespace(RapidOCR=rapidocr)}):
            engine, load_ms = service.load_engine()
        rapidocr.assert_called_once_with()
        engine.assert_called_once()
        self.assertGreaterEqual(load_ms, 0)

    def test_high_missing_or_invalid_model_does_not_construct_default_engine(self):
        with tempfile.TemporaryDirectory() as temp:
            model_path = Path(temp) / "medium.onnx"
            with patch.object(service, "MODEL_PATH", model_path):
                construct = Mock()
                error = r"Missing or invalid OCR model: .*medium\.onnx.*setup_high_model\.py"
                with self.assertRaisesRegex(RuntimeError, error):
                    service.load_high_engine(construct)
                model_path.write_bytes(b"invalid model payload")
                with self.assertRaisesRegex(RuntimeError, error):
                    service.load_high_engine(construct)
                construct.assert_not_called()

    def test_starting_failure_and_authenticated_shutdown(self):
        started = threading.Event()
        fail = threading.Event()
        failure_reported = threading.Event()
        stop = threading.Event()
        original_server = service.ThreadingHTTPServer
        ports = []
        exit_codes = []

        def bind(address, handler):
            server = original_server(address, handler)
            ports.append(server.server_port)
            self.addCleanup(server.server_close)
            return server

        def load(quality):
            self.assertEqual(quality, "high")
            started.set()
            if not fail.wait(5):
                raise RuntimeError("test timed out waiting to report failure")
            raise RuntimeError("synthetic failure")

        class ErrorLog(io.StringIO):
            def write(self, text):
                result = super().write(text)
                if "synthetic failure" in text:
                    failure_reported.set()
                return result

        def run():
            try:
                exit_codes.append(service.main())
            finally:
                stop.set()

        def request(path, token=None, method="GET"):
            headers = {"x-dsh-ocr-shutdown-token": token} if token else {}
            req = Request(f"http://127.0.0.1:{ports[0]}{path}", method=method, headers=headers)
            try:
                response = urlopen(req, timeout=3)
            except HTTPError as exc:
                response = exc
            with response:
                return response.status, json.load(response)

        args = ["service.py", "--port", "0", "--quality", "high", "--instance", "public-instance"]
        token = "private-test-token"
        with patch.object(sys, "argv", args), patch.dict(os.environ, {"DSH_OCR_SHUTDOWN_TOKEN": token}), \
             patch.object(service, "ThreadingHTTPServer", side_effect=bind), patch.object(service, "load_engine", side_effect=load), \
             redirect_stderr(ErrorLog()), redirect_stdout(io.StringIO()):
            server_thread = threading.Thread(target=run, daemon=True)
            server_thread.start()
            try:
                self.assertTrue(started.wait(3), "loader did not start")
                pending = {"ok": False, "engine": "rapidocr", "quality": "high", "instance": "public-instance",
                           "loadMs": None, "pid": os.getpid()}
                self.assertEqual(request("/health"), (200, pending))
                self.assertEqual(request("/ocr", method="POST"), (503, {"error": "RapidOCR is starting"}))
                self.assertEqual(request("/shutdown", "public-instance", method="POST")[0], 403)
                fail.set()
                self.assertTrue(failure_reported.wait(3), "error was not logged")
                error = "high OCR engine load failed: synthetic failure"
                self.assertEqual(request("/health"), (200, dict(pending, error=error)))
                self.assertEqual(request("/ocr", method="POST"), (503, {"error": error}))
            finally:
                fail.set()
                if ports:
                    self.assertEqual(request("/shutdown", token, method="POST"), (200, {"ok": True}))
                self.assertTrue(stop.wait(3), "sidecar did not stop")
                server_thread.join()
        self.assertEqual(exit_codes, [2])


if __name__ == "__main__":
    unittest.main()
