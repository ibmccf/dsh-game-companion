# Offline integration: SavePng draws a solid bitmap; no DLL, window or capture API.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../lib/native/wgc/wgc-raw-ring.ps1')
$dir = Join-Path $PSScriptRoot ('wgc-ring-test-' + [guid]::NewGuid().ToString('N'))
$lines = [Collections.Generic.List[object]]::new()
function OutLine($line) { $lines.Add(($line | ConvertFrom-Json)) }
try {
  $cfg = @{ dir=$dir; fps=2; maxW=128; keepSec=2; cropRev=2; mask=@(@{proc='private'}); rect=@{mode='fraction';values=@(0,0,0.5,0.5)} }
  $ring = New-WgcRawRing $cfg @{Pid=7;W=320;H=180} 42
  $session = [pscustomobject]@{ title='fake'; copies=0 }
  $session | Add-Member ScriptMethod CurrentPid { 7 }
  $session | Add-Member ScriptMethod CurrentTitle { $this.title }
  $session | Add-Member ScriptMethod TargetVisible { $true }
  $session | Add-Member ScriptMethod SavePng { param($path,$width,$crop,$rect,$seq)
    if ($crop) { if (($rect -join ',') -ne '0,0,160,90' -or $width -ne 128) { throw 'wrong crop/size' } }
    elseif ($null -ne $rect) { throw 'uncropped save got a rect' }
    $this.copies++
    $image = [Drawing.Bitmap]::new(128,72)
    try { $image.Save($path,[Drawing.Imaging.ImageFormat]::Png) } finally { $image.Dispose() }
    return @{Ok=$true; W=128; H=72}
  }
  $sample = @{W=320;H=180;Pid=7;Title='fake';Proc='fake';Seq=1;T=0}
  foreach ($ms in 0,150,500,1500,2000,2500,3000,3500) { $sample.T=$ms; Write-WgcRawSample $ring $session $sample }
  if ($lines.Count -ne 7 -or $lines[0].ev -ne 'rawframe' -or $lines[2].gapMs -ne 500 -or $lines[0].streamId -ne '0x2A' -or $lines[0].cropRev -ne 2) { throw ('wire/pacing: ' + ($lines | ConvertTo-Json -Compress)) }
  if ((Get-ChildItem $dir).Count -ne 6 -or (Test-Path $lines[0].path)) { throw 'retention failed' }
  $jpg = [IO.File]::ReadAllBytes($lines[6].path)
  if ($jpg[0] -ne 255 -or $jpg[1] -ne 216) { throw 'not a JPEG' }
  $sample.Title = $session.title = 'private mail'; $sample.T = 4000
  Write-WgcRawSample $ring $session $sample
  if ($lines[7].ev -ne 'rawframe-error' -or $session.copies -ne 7) { throw 'mask was not enforced before copy' }
  # Debug mode keeps its bounded JPEGs for the Host to seal with a manifest; the
  # temp PNG/part files are still removed and the ring never outgrows 30 fps.
  $debugDir = $dir + '-debug'
  $debugCfg = @{dir=$debugDir;fps=2;maxW=128;keepSec=30;cropRev=0;mask=@();retainDebugFrames=$true;rect=$null}
  $debug = New-WgcRawRing $debugCfg @{Pid=7;W=320;H=180} 42
  # The mask case above retitled the session; a fresh window title is required.
  $session.title = 'fake'
  $sample = @{W=320;H=180;Pid=7;Title='fake';Proc='fake';Seq=1;T=0}
  foreach ($ms in 0,500,1000,1500,2000) { $sample.T=$ms; Write-WgcRawSample $debug $session $sample }
  Close-WgcRawRing $debug
  if ((Get-ChildItem $debugDir -Filter '*.jpg').Count -ne 5 -or (Get-ChildItem $debugDir -Filter 'sample.*').Count -ne 0) { throw 'debug retention/cleanup failed' }
  Remove-Item -LiteralPath $debugDir -Recurse -Force
  'PASS offline WGC ring: crop, same-sample JPEG, monotonic pacing/gap, retention, mask, debug cleanup'
} finally {
  if ($ring) { $ring.params.Dispose() }
  if ($debug) { try { $debug.params.Dispose() } catch {} }
  foreach ($candidate in @($dir, ($dir + '-debug'))) {
    if ((Split-Path -Parent $candidate) -eq $PSScriptRoot -and (Split-Path -Leaf $candidate) -match '^wgc-ring-test-[0-9a-f]{32}(-debug)?$' -and (Test-Path -LiteralPath $candidate)) { Remove-Item -LiteralPath $candidate -Recurse -Force }
  }
}
