"""Device selector and stop/restart coverage without opening a real device."""
import sys
import threading
import unittest
from types import SimpleNamespace
from unittest.mock import MagicMock, patch

import service


class CaptureLifecycleTest(unittest.TestCase):
    def setUp(self):
        self.fake = MagicMock()
        self.fake.open.side_effect = OSError("fake capture not available")
        self.fake.get_default_wasapi_loopback.return_value = self.device(5, " Default output ")
        self.fake.get_default_input_device_info.return_value = self.device(6, "Default microphone")
        self.fake.get_device_info_by_index.return_value = self.device(9, "Per-app capture")
        module_patch = patch.dict(sys.modules, pyaudiowpatch=SimpleNamespace(PyAudio=lambda: self.fake, paInt16=8))
        module_patch.start()
        self.addCleanup(module_patch.stop)
        self.addCleanup(service.stop_all_channels)

    @staticmethod
    def device(index, name):
        return dict(index=index, name=name, defaultSampleRate=48000, maxInputChannels=2)

    def test_default_and_index_selectors_open_only_matching_devices(self):
        desktop = service.start_channel("desktop", "loopback", expected_name="Default output")
        player = service.start_channel("player", "default", expected_name="Default microphone")
        indexed = service.start_channel("game", "9", expected_name="Per-app capture", enabled=True)
        self.fake.get_default_wasapi_loopback.assert_called_once_with()
        self.fake.get_default_input_device_info.assert_called_once_with()
        self.fake.get_device_info_by_index.assert_called_once_with(9)
        self.assertEqual([5, 6, 9], [call.kwargs["input_device_index"] for call in self.fake.open.call_args_list])
        self.assertTrue(all(not row["ok"] and row["error"] == "fake capture not available"
                            for row in (desktop, player, indexed)))
        self.fake.reset_mock()
        result = service.start_channel("game", "9", expected_name="Former name", enabled=True)
        self.assertIn("capture device changed", result["error"])
        self.assertIn("named virtual input", service.start_channel("game", "9", enabled=True)["error"])
        self.assertIn("named virtual input", service.start_channel("game", "loopback", enabled=True)["error"])
        self.fake.open.assert_not_called()

    def test_stop_invalidates_remaining_items_of_an_older_start_request(self):
        with service.STATE_LOCK:
            revision = service.STOP_REVISION["desktop"]
        service.stop_all_channels()
        result = service.start_channel("desktop", "synthetic", revision=revision)
        self.assertEqual("capture cancelled", result["error"])
        self.assertTrue(service.start_channel("desktop", "synthetic")["ok"])

    def test_inflight_open_cannot_take_over_the_restarted_channel(self):
        entered, release, first_complete = threading.Event(), threading.Event(), threading.Event()
        original = service.capture_loop
        results = []

        def capture(name, state, tagger):
            if state["source"] == "9":
                entered.set()
                release.wait(5)
                try:
                    original(name, state, tagger)
                finally:
                    first_complete.set()
            else:
                original(name, state, tagger)

        with patch.object(service, "capture_loop", side_effect=capture):
            first = threading.Thread(target=lambda: results.append(service.start_channel("player", "9")), daemon=True)
            first.start()
            try:
                self.assertTrue(entered.wait(2))
                self.assertTrue(service.stop_channel("player")["ok"])
                self.assertTrue(service.start_channel("player", "synthetic")["ok"])
            finally:
                release.set()
            self.assertTrue(first_complete.wait(2))
            first.join(timeout=2)
            self.assertEqual("capture cancelled", results[0]["error"])
            current = next(row for row in service.channel_status() if row["channel"] == "player")
            self.assertTrue(current["running"])
            self.assertEqual("synthetic", current["device"]["name"])
