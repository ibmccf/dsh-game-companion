# Dot-sourced only when the action branch requested continuous raw frames.
# This file never starts capture. Sample() and SavePng() run on the same host
# thread: SavePng returns the retained sample, not a fresh desktop capture.
function New-WgcRawRing($cfg, $info, [long]$hwnd) {
  if ($cfg.invalidRect) { throw 'invalid raw crop' }
  Add-Type -AssemblyName System.Drawing
  $codec = [Drawing.Imaging.ImageCodecInfo]::GetImageEncoders() | Where-Object MimeType -eq 'image/jpeg' | Select-Object -First 1
  if (-not $codec) { throw 'JPEG encoder unavailable' }
  $params = [Drawing.Imaging.EncoderParameters]::new(1)
  $params.Param[0] = [Drawing.Imaging.EncoderParameter]::new([Drawing.Imaging.Encoder]::Quality, [long]60)
  $dir = [IO.Directory]::CreateDirectory($cfg.dir).FullName
  $stream = if ($cfg.streamId) { $cfg.streamId } else { '0x' + $hwnd.ToString('X') }
  return @{ dir=$dir; codec=$codec; params=$params; keep=[int]($cfg.fps*$cfg.keepSec)+2; slot=[int][Math]::Round(1000/$cfg.fps);
    seq=0; due=-1L; last=-1L; cfg=$cfg; pid=$info.Pid; stream=$stream; anchorW=$info.W; anchorH=$info.H }
}

function Close-WgcRawRing($raw) {
  try { $raw.params.Dispose() } catch {}
  if (-not $raw.cfg.retainDebugFrames) {
    for ($i = [Math]::Max(1, $raw.seq - $raw.keep + 1); $i -le $raw.seq; $i++) {
      try { [IO.File]::Delete((Join-Path $raw.dir ('raw-{0:D6}.jpg' -f $i))) } catch {}
    }
  }
  foreach ($name in 'sample.png','sample.part') { try { [IO.File]::Delete((Join-Path $raw.dir $name)) } catch {} }
  try { [IO.Directory]::Delete($raw.dir, $false) } catch {}
}

function Test-WgcRawAllowed($raw, $session, $sample) {
  if ($raw.pid -le 0 -or $sample.Pid -ne $raw.pid -or $session.CurrentPid() -ne $raw.pid -or
      $session.CurrentTitle() -cne $sample.Title -or -not $session.TargetVisible()) { return $false }
  # Other top-level windows are absent from the WGC surface. Never write pixels
  # if the selected window itself matches a privacy mask, including title-only
  # matches after a window changes caption. Invalid regexes fail closed.
  foreach ($mask in $raw.cfg.mask) {
    $token = [string]$mask.proc
    $title = [string]$mask.title
    if ($token) {
      $glob = '^' + [regex]::Escape($token).Replace('\*', '.*') + '$'
      if ($sample.Proc -match $glob -or ($sample.Proc + '.exe') -match $glob -or
          ([IO.Path]::GetFileNameWithoutExtension($sample.Proc)) -match $glob) { return $false }
    }
    if (-not $title) { $title = $token }
    if ($title -and [regex]::IsMatch($sample.Title, $title, [Text.RegularExpressions.RegexOptions]::IgnoreCase, [TimeSpan]::FromMilliseconds(100))) { return $false }
  }
  return $true
}

function Write-WgcRawSample($raw, $session, $sample) {
  $ms = [long]$sample.T
  if ($ms -lt $raw.due) { return }
  if ($raw.due -lt 0 -or $raw.due + $raw.slot -le $ms) { $raw.due = $ms + $raw.slot } else { $raw.due += $raw.slot }
  $seq = $raw.seq + 1
  $png = Join-Path $raw.dir 'sample.png'
  $part = Join-Path $raw.dir 'sample.part'
  try {
    if (-not (Test-WgcRawAllowed $raw $session $sample)) { throw 'window changed or masked' }
    $rect = $null
    if ($raw.cfg.rect) {
      $v = $raw.cfg.rect.values
      $sx = [double]$sample.W; $sy = [double]$sample.H
      if ($raw.cfg.rect.mode -eq 'absolute') { $sx /= $raw.anchorW; $sy /= $raw.anchorH }
      $rect = [int[]]@([Math]::Round($v[0]*$sx), [Math]::Round($v[1]*$sy), [Math]::Round($v[2]*$sx), [Math]::Round($v[3]*$sy))
    }
    $result = $session.SavePng($png, [int]$raw.cfg.maxW, ($null -ne $rect), $rect, $sample.Seq)
    if (-not $result.Ok) { throw 'sample copy failed' }
    $image = [Drawing.Image]::FromFile($png)
    try { $image.Save($part, $raw.codec, $raw.params) } finally { $image.Dispose() }
    if (-not (Test-WgcRawAllowed $raw $session $sample)) { throw 'window changed or masked' }
    # Retained debug mode is a short bounded window; normal mode stays an ephemeral ring.
    $keep = if ($raw.cfg.retainDebugFrames) { [Math]::Min($raw.keep, [int]($raw.cfg.fps*30)+2) } else { $raw.keep }
    if ($seq -gt $keep) { [IO.File]::Delete((Join-Path $raw.dir ('raw-{0:D6}.jpg' -f ($seq-$keep)))) }
    $path = Join-Path $raw.dir ('raw-{0:D6}.jpg' -f $seq)
    [IO.File]::Move($part, $path)
    $raw.seq = $seq
    $line = @{ ev='rawframe'; type='rawframe'; seq=$seq; ms=$ms; path=$path; w=$result.W; h=$result.H; cropRev=$raw.cfg.cropRev; streamId=$raw.stream }
    $gap = $ms - $raw.last - $raw.slot
    if ($raw.last -ge 0 -and $gap -gt $raw.slot/2) { $line.gapMs = $gap }
    $raw.last = $ms
    OutLine ($line | ConvertTo-Json -Compress)
  } catch {
    OutLine (@{ev='rawframe-error';type='rawframe-error';seq=$seq;error=$_.Exception.Message} | ConvertTo-Json -Compress)
  } finally {
    foreach ($tmp in $png,$part) { try { [IO.File]::Delete($tmp) } catch {} }
  }
}
