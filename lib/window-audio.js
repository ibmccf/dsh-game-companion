/** Window audio is pinned to the verified window owner, not an exe-name or desktop guess. */
export function verifiedWindowAudioTarget(capture) {
  if (capture?.mode !== 'window' || capture.status !== 'ok') return null
  const { hwnd, pid } = capture
  if (!Number.isSafeInteger(hwnd) || hwnd <= 0 || !Number.isInteger(pid) || pid <= 0 || pid > 0xffffffff) return null
  return { hwnd: `0x${hwnd.toString(16).toUpperCase()}`, pid }
}

export function sameWindowAudioTarget(a, b) {
  return a != null && b != null && typeof a.hwnd === 'string' && typeof b.hwnd === 'string'
    && a.hwnd.toUpperCase() === b.hwnd.toUpperCase() && a.pid === b.pid
}

export function matchesWindowAudioBinding(binding, row) {
  return sameWindowAudioTarget(binding, row) && typeof binding.bindingId === 'string'
    && binding.bindingId !== '' && row.bindingId === binding.bindingId
}
