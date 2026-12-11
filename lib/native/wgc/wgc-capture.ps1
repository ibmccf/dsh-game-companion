param(
  [long]$Hwnd = 0,
  [string]$Title = '',
  [string]$Proc = '',
  [double]$Fps = 5,
  [string]$Dll = '',
  [double]$Duration = 0,
  [int]$Buffer = 2,
  [int]$StallMs = 1000,
  [string]$Log = '',
  [string]$PreviewWindow = '',
  [string]$RawFrameConfig = ''
)
$ErrorActionPreference = 'Stop'
# JSONL is UTF-8 on the wire even when stdout is a pipe or a file. Windows
# PowerShell otherwise writes with the OEM code page, which turns CJK window
# titles into mojibake and breaks both the chat display and the provenance
# title comparison.
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
try { $OutputEncoding = New-Object System.Text.UTF8Encoding $false } catch { }
$Protocol = 'wgc-ps/1'
$script:logPath = $Log
$script:frames = 0
$script:stop = $false
$script:session = $null
$script:hwndValue = 0

function Esc([string]$s) {
  if ($null -eq $s) { return '' }
  $sb = New-Object System.Text.StringBuilder
  foreach ($ch in $s.ToCharArray()) {
    $code = [int]$ch
    if ($ch -eq '"') { [void]$sb.Append('\"') }
    elseif ($code -eq 92) { [void]$sb.Append('\\') }
    elseif ($code -eq 10) { [void]$sb.Append('\n') }
    elseif ($code -eq 13) { [void]$sb.Append('\r') }
    elseif ($code -eq 9) { [void]$sb.Append('\t') }
    elseif ($code -lt 32) { [void]$sb.AppendFormat('\u{0:x4}', $code) }
    else { [void]$sb.Append($ch) }
  }
  return $sb.ToString()
}

function Fmt2([double]$v) { return [string]::Format([Globalization.CultureInfo]::InvariantCulture, '{0:F2}', $v) }

function OutLine([string]$line) {
  [Console]::Out.WriteLine($line)
  [Console]::Out.Flush()
  if ($script:logPath) { [System.IO.File]::AppendAllText($script:logPath, $line + [Environment]::NewLine) }
}

function EmitCaptureStatus([string]$status, [string]$reason) {
  $liveTitle = ''
  $livePid = 0
  if ($script:session -ne $null) {
    try { $liveTitle = $script:session.CurrentTitle() } catch { }
    try { $livePid = $script:session.CurrentPid() } catch { }
  }
  if ($livePid -le 0 -and $script:info -ne $null) { $livePid = $script:info.Pid }
  OutLine ('{"ev":"captureStatus","captureStatus":"' + $status + '","captureReason":"' + (Esc $reason) + '","backend":"wgc","sourceMode":"window","hwnd":' + $script:hwndValue + ',"pid":' + $livePid + ',"title":"' + (Esc $liveTitle) + '"}')
}

# Same literal process substring against ProcessName as Win32.FindWindowsRegex/Any.
# Unlike BitBlt, WGC treats '*' and '.exe' literally. The picker supplies ProcessName.
function Test-PreviewProcess([string]$name, [string]$selector) {
  return $name.IndexOf($selector, [StringComparison]::OrdinalIgnoreCase) -ge 0
}

# WGC composites only the selected window. If that window is itself masked,
# withhold it; overlay windows from other processes never enter the surface.
function Test-PreviewTarget([IntPtr]$candidate) {
  if (-not [WgcPs.Win32]::IsVisible($candidate) -or [WgcPs.Win32]::IsIconic($candidate)) { return $false }
  $processId = [WgcPs.Win32]::GetPid($candidate)
  if ($processId -le 0 -or ($preview.pid -gt 0 -and $preview.pid -ne $processId)) { return $false }
  $name = [System.Diagnostics.Process]::GetProcessById($processId).ProcessName
  $caption = [WgcPs.Win32]::Title($candidate)
  if ($name -match 'deepseek|^dsh-pet|(^|[^a-z0-9_-])dsh([^a-z0-9_-]|$)' -or $caption -match 'deepseek|^dsh-pet|(^|[^a-z0-9_-])dsh([^a-z0-9_-]|$)') { return $false }
  if ($titlePattern -and -not $titlePattern.IsMatch($caption)) { return $false }
  if (-not (Test-PreviewProcess $name $preview.proc)) { return $false }
  foreach ($mask in $preview.mask) {
    $token = [string]$mask.proc
    if (-not $token) { continue }
    $maskPattern = '^' + [regex]::Escape($token).Replace('\*', '.*') + '$'
    if ($name -match $maskPattern -or ($name + '.exe') -match $maskPattern -or [regex]::IsMatch($caption, $token, [Text.RegularExpressions.RegexOptions]::IgnoreCase, [TimeSpan]::FromMilliseconds(100))) {
      throw 'selected window is masked'
    }
  }
  return $true
}

function HandleCommand([string]$line) {
  $cmd = $null
  try { $cmd = $line | ConvertFrom-Json } catch {
    OutLine ('{"id":0,"ev":"error","msg":"bad-json","code":"E_JSON"}')
    return
  }
  $id = 0
  if ($null -ne $cmd.id) { $id = [int]$cmd.id }
  $name = [string]$cmd.cmd
  if ($name -eq 'stop') {
    OutLine ('{"id":' + $id + ',"ev":"ok","cmd":"stop"}')
    $script:stop = $true
    return
  }
  if ($name -eq 'status') {
    $closedText = 'false'
    if ($script:session.Closed) { $closedText = 'true' }
    OutLine ('{"id":' + $id + ',"ev":"ok","cmd":"status","frames":' + $script:frames + ',"rawFrames":' + $script:session.RawFrames + ',"recreated":' + $script:session.RecreateCount + ',"elapsedMs":' + $script:session.ElapsedMs + ',"closed":' + $closedText + ',"lastError":"' + (Esc $script:session.LastError) + '"}')
    return
  }
  if ($name -eq 'save') {
    $rectArr = $null
    if ($null -ne $cmd.rect) { $rectArr = @([int]$cmd.rect[0], [int]$cmd.rect[1], [int]$cmd.rect[2], [int]$cmd.rect[3]) }
    $maxW = 0
    if ($null -ne $cmd.maxWidth) { $maxW = [int]$cmd.maxWidth }
    $crop = $false
    if ($null -ne $cmd.crop) { $crop = [bool]$cmd.crop }
    $sampleId = 0
    if ($null -ne $cmd.sampleId) { $sampleId = [int]$cmd.sampleId }
    if ($preview -and ($null -eq $sample -or $sampleId -ne $sample.Seq -or $sample.Pid -ne $info.Pid -or $sample.Pid -ne $script:session.CurrentPid() -or
        -not (Test-PreviewTarget ([IntPtr]$script:hwndValue)) -or $sample.Title -cne $script:session.CurrentTitle())) {
      OutLine ('{"id":' + $id + ',"ev":"error","msg":"preview window or sample changed"}')
      return
    }
    $res = $script:session.SavePng([string]$cmd.path, $maxW, $crop, $rectArr, $sampleId)
    if ($res.Ok) {
      OutLine ('{"id":' + $id + ',"ev":"ok","cmd":"save","ok":true,"bytes":' + $res.Bytes + ',"w":' + $res.W + ',"h":' + $res.H + ',"sampleId":' + $res.SampleId + ',"path":"' + (Esc $res.Path) + '"}')
    } else {
      OutLine ('{"id":' + $id + ',"ev":"error","cmd":"save","msg":"' + (Esc $res.Error) + '","code":"E_SAVE"}')
    }
    return
  }
  OutLine ('{"id":' + $id + ',"ev":"error","msg":"unknown-cmd","code":"E_CMD"}')
}

try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
if ($script:logPath) {
  $logDir = Split-Path -Parent $script:logPath
  if ($logDir -and -not (Test-Path $logDir)) { New-Item -ItemType Directory -Force -Path $logDir | Out-Null }
}

if (-not $Dll) { $Dll = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'build\WgcPs.dll' }
# An isolated preview uses the staged DLL in memory; killing it during startup
# cannot leave a copied/locked DLL directory behind.
$preview = $null
if ($PreviewWindow) {
  $preview = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($PreviewWindow)) | ConvertFrom-Json
  [void][Reflection.Assembly]::Load([IO.File]::ReadAllBytes($Dll))
} else {
  $tmpDir = Join-Path $env:TEMP ('wgcps-' + [guid]::NewGuid().ToString('N'))
  New-Item -ItemType Directory -Force -Path $tmpDir | Out-Null
  Copy-Item $Dll (Join-Path $tmpDir 'WgcPs.dll')
  Add-Type -Path (Join-Path $tmpDir 'WgcPs.dll')
}

try {
  $hwndValue = $Hwnd
  if ($preview) {
    if (-not $preview.title -and -not $preview.proc) { throw 'window selector required' }
    $regexOptions = [Text.RegularExpressions.RegexOptions]::IgnoreCase
    $regexTimeout = [TimeSpan]::FromMilliseconds(100)
    $titlePattern = if ($preview.title) { [regex]::new($preview.title, $regexOptions, $regexTimeout) }
    $candidates = if ($preview.hwnd -gt 0) { [IntPtr][long]$preview.hwnd } else { [WgcPs.Win32]::FindWindowsAny('', '') }
    foreach ($candidate in $candidates) {
      if (Test-PreviewTarget $candidate) { $hwndValue = $candidate.ToInt64(); break }
    }
    if ($hwndValue -le 0) { throw 'window-not-found' }
  } elseif ($hwndValue -le 0) {
    if (-not $Title -and -not $Proc) { throw 'need -Hwnd or -Title or -Proc' }
    if ($Title) {
      try { $found = [WgcPs.Win32]::FindWindowsRegex($Title, $Proc) }
      catch {
        EmitCaptureStatus 'error' ('invalid-title-regex: ' + $_.Exception.Message)
        [Environment]::Exit(3)
      }
    }
    else {
      $found = [WgcPs.Win32]::FindWindowsAny('', $Proc)
    }
    if ($found.Length -eq 0) {
      EmitCaptureStatus 'blocked' 'window-not-found'
      [Environment]::Exit(3)
    }
    $hwndValue = $found[0].ToInt64()
  }
  $script:hwndValue = $hwndValue
  $script:session = New-Object WgcPs.WgcSession
  try {
    $info = $script:session.Start($hwndValue, $Buffer)
  } catch {
    EmitCaptureStatus 'error' ('item-create-failed: ' + $_.Exception.Message)
    [Environment]::Exit(2)
  }
  $tid = [System.Threading.Thread]::CurrentThread.ManagedThreadId
  OutLine ('{"ev":"ready","protocol":"' + $Protocol + '","backend":"wgc","hwnd":' + $hwndValue + ',"pid":' + $info.Pid + ',"thread":' + $tid + ',"title":"' + (Esc $info.Title) + '","proc":"' + (Esc $info.Proc) + '","w":' + $info.W + ',"h":' + $info.H + '}')
  EmitCaptureStatus 'ok' 'session-started'

  $queue = New-Object 'System.Collections.Concurrent.ConcurrentQueue[string]'
  $rs = [runspacefactory]::CreateRunspace()
  $rs.Open()
  $reader = [powershell]::Create()
  $reader.Runspace = $rs
  [void]$reader.AddScript({
    param($q)
    while ($true) {
      $line = [Console]::In.ReadLine()
      if ($null -eq $line) { break }
      if ($line.Length -gt 0) { $q.Enqueue($line) }
    }
  }).AddArgument($queue)
  $readerHandle = $reader.BeginInvoke()

  $started = [DateTime]::UtcNow
  $fpsInterval = 200.0
  if ($Fps -gt 0) { $fpsInterval = 1000.0 / $Fps }
  $lastFrameAt = $null
  $blocked = $false
  $raw = $null
  if ($RawFrameConfig -and -not $preview) {
    try {
      . (Join-Path $PSScriptRoot 'wgc-raw-ring.ps1')
      $cfg = [Text.Encoding]::UTF8.GetString([Convert]::FromBase64String($RawFrameConfig)) | ConvertFrom-Json
      $raw = New-WgcRawRing $cfg $info $hwndValue
    } catch { OutLine '{"ev":"rawframe-error","type":"rawframe-error","seq":0,"error":"ring setup failed"}' }
  }

  while (-not $script:stop) {
    $cmdLine = $null
    while ($queue.TryDequeue([ref]$cmdLine)) {
      if ($null -eq $cmdLine) { break }
      try { HandleCommand $cmdLine } catch { OutLine ('{"id":0,"ev":"error","msg":"' + (Esc $_.Exception.Message) + '","code":"E_CMD"}') }
    }
    # Raw capture has no independent lease: a vanished Host must not keep a
    # private frame ring alive. The reader completes at stdin EOF.
    if ($script:stop -or ($RawFrameConfig -and $readerHandle.IsCompleted)) { break }

    if (-not $script:session.TargetAlive()) {
      EmitCaptureStatus 'blocked' 'window-closed'
      break
    }
    if (-not $script:session.TargetVisible()) {
      if (-not $blocked) { $blocked = $true; EmitCaptureStatus 'blocked' 'window-minimized-or-hidden' }
      Start-Sleep -Milliseconds 100
      continue
    }
    if ($preview -and $script:frames -gt 0) { Start-Sleep -Milliseconds 15; continue }
    $t0 = [DateTime]::UtcNow
    $sample = $script:session.Sample()
    if ($null -ne $sample) {
      $script:frames++
      $gridSb = New-Object System.Text.StringBuilder
      [void]$gridSb.Append('[')
      $g = $sample.Grid
      if ($null -ne $g) {
        for ($gi = 0; $gi -lt $g.Length; $gi += 3) {
          if ($gi -gt 0) { [void]$gridSb.Append(',') }
          [void]$gridSb.Append('[' + $g[$gi] + ',' + $g[$gi + 1] + ',' + $g[$gi + 2] + ']')
        }
      }
      [void]$gridSb.Append(']')
      $frameLine = '{"ev":"frame","seq":' + $sample.Seq + ',"t":' + $sample.T + ',"w":' + $sample.W + ',"h":' + $sample.H + ',"mean":[' + (Fmt2 $sample.MeanR) + ',' + (Fmt2 $sample.MeanG) + ',' + (Fmt2 $sample.MeanB) + '],"hash":"' + $sample.Hash + '","backend":"wgc","sourceMode":"window","hwnd":' + $hwndValue + ',"pid":' + $sample.Pid + ',"title":"' + (Esc $sample.Title) + '","proc":"' + (Esc $sample.Proc) + '","sampledAt":' + $sample.SampledAt + ',"grid":' + $gridSb.ToString() + '}'
      OutLine $frameLine
      if ($null -ne $raw) { Write-WgcRawSample $raw $script:session $sample }
      if ($blocked) { $blocked = $false; EmitCaptureStatus 'ok' 'frames-resumed' }
      $lastFrameAt = [DateTime]::UtcNow
    }
    else {
      if ($null -ne $lastFrameAt) {
        $idle = ([DateTime]::UtcNow - $lastFrameAt).TotalMilliseconds
        if ($idle -ge $StallMs -and -not $blocked) {
          $blocked = $true
          EmitCaptureStatus 'blocked' ('no-frames-for-' + [int]$idle + 'ms')
        }
      }
    }

    if ($script:session.Closed) {
      EmitCaptureStatus 'blocked' 'window-closed'
      break
    }
    if ($Duration -gt 0 -and ([DateTime]::UtcNow - $started).TotalMilliseconds -ge ($Duration * 1000)) { break }

    $elapsed = ([DateTime]::UtcNow - $t0).TotalMilliseconds
    $sleep = [int][math]::Floor($fpsInterval - $elapsed)
    if ($sleep -lt 5) { $sleep = 5 }
    Start-Sleep -Milliseconds $sleep
  }

  OutLine ('{"ev":"captureStatus","captureStatus":"ok","captureReason":"capture-stopped","backend":"wgc","sourceMode":"window","hwnd":' + $hwndValue + ',"frames":' + $script:frames + ',"rawFrames":' + $script:session.RawFrames + ',"recreated":' + $script:session.RecreateCount + '}')
  try { $script:session.Stop() } catch { }
  # Normally Node also cleans the unique session directory after close. On
  # parent death it cannot do so; delete only files this ring owns here.
  if ($raw) { Close-WgcRawRing $raw }
  [Environment]::Exit(0)
}
catch {
  try { EmitCaptureStatus 'error' ($_.Exception.Message) } catch { }
  [Environment]::Exit(1)
}
