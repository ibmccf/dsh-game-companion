"""Tie the Windows audio sidecar's lifetime to its Host, not a venv launcher."""

import ctypes
from ctypes import wintypes
import os
import threading


def watch_host(pid):
    # Retain a kernel handle to this process instance: polling by PID would
    # confuse PID reuse with the original Host still running.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel.OpenProcess.restype = wintypes.HANDLE
    kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel.WaitForSingleObject.restype = wintypes.DWORD
    kernel.CloseHandle.argtypes = [wintypes.HANDLE]
    kernel.CloseHandle.restype = wintypes.BOOL
    handle = kernel.OpenProcess(0x00100000, False, pid)  # SYNCHRONIZE only
    if not handle:
        raise ctypes.WinError(ctypes.get_last_error())
    if kernel.WaitForSingleObject(handle, 0) != 0x102:  # WAIT_TIMEOUT means still live
        kernel.CloseHandle(handle)
        raise RuntimeError("audio sidecar Host process is not live")

    def watch():
        result = kernel.WaitForSingleObject(handle, 0xffffffff)
        kernel.CloseHandle(handle)
        # No HTTP requests are safe to keep serving without the owning Host.
        # Exiting releases the helper's pipe lease even if VAD/driver is hung.
        os._exit(0 if result == 0 else 1)

    threading.Thread(target=watch, name="audio-host-watchdog", daemon=True).start()
