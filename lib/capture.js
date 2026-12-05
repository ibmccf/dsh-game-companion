/**
 * Screen capture for the game-companion tools.
 *
 * The Host process has no native screen-grab API, so this module drives the
 * Windows PowerShell that ships with the OS: one `-EncodedCommand` invocation per
 * call (never a script file, so execution policy never applies). The PowerShell
 * side is DPI aware, finds the target window with EnumWindows, downscales the
 * frame, and writes one JSON result file that this module reads back.
 *
 * Result transport is a file rather than a pipe on purpose: a confined Host may
 * deny piped child stdio, and a file keeps the UTF-8 window titles intact.
 *
 * Two modes:
 *   - `probe`   grabs pixels and returns only a coarse colour grid; no PNG is
 *               written. Used by the watch loop to decide whether anything moved.
 *   - `capture` writes the PNG and returns that grid plus the file metadata.
 *
 * @module dsh-game-companion/capture
 */

import { spawn } from 'node:child_process'
import { mkdir, readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** Grid cells sampled along each axis; 24x14 stays cheap and still catches字幕/场景切换. */
export const GRID_COLS = 24
export const GRID_ROWS = 14

const POWERSHELL = String.raw`
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type -AssemblyName System.Windows.Forms

if (-not ('DshGameCapture.Native' -as [type])) {
  Add-Type -TypeDefinition @"
using System; using System.Text; using System.Runtime.InteropServices;
namespace DshGameCapture {
  public delegate bool EnumProc(IntPtr h, IntPtr p);
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  public static class Native {
    [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc cb, IntPtr p);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr h);
    [DllImport("user32.dll")] public static extern int GetWindowTextLength(IntPtr h);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern int GetWindowText(IntPtr h, StringBuilder s, int n);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr h, out uint pid);
    [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h, out RECT r);
    [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
    [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
    [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hwnd);
  }
}
"@
}
[void][DshGameCapture.Native]::SetProcessDPIAware()

function Invoke-Dgc {
  # Listing targets is a separate job from capturing one: the page's dropdowns
  # ask for every capturable window, not for a frame. DGC_ALL drops every
  # filter so a diagnostic can tell "not visible to this process" apart from
  # "filtered out".
  if ($env:DGC_LIST -eq '1') {
    $listAll = $env:DGC_ALL -eq '1'
    $global:DgcAll = New-Object System.Collections.ArrayList
    $cbAll = [DshGameCapture.EnumProc]{
      param($h, $p)
      $visible = [DshGameCapture.Native]::IsWindowVisible($h)
      if (-not $visible -and -not $listAll) {
        # Keep large hidden windows too: a game can hide itself while unfocused,
        # and the user still needs it selectable in the dropdown.
        $hiddenRect = New-Object DshGameCapture.RECT
        [void][DshGameCapture.Native]::GetWindowRect($h, [ref]$hiddenRect)
        if (($hiddenRect.Right - $hiddenRect.Left) -lt 600 -or ($hiddenRect.Bottom - $hiddenRect.Top) -lt 400) { return $true }
      }      $r = New-Object DshGameCapture.RECT
      [void][DshGameCapture.Native]::GetWindowRect($h, [ref]$r)
      $w = $r.Right - $r.Left
      $hh = $r.Bottom - $r.Top
      $len = [DshGameCapture.Native]::GetWindowTextLength($h)
      $t = ''
      if ($len -gt 0) {
        $sb = New-Object System.Text.StringBuilder ($len + 1)
        [void][DshGameCapture.Native]::GetWindowText($h, $sb, $sb.Capacity)
        $t = $sb.ToString()
      }
      if (-not $listAll -and $t.Trim().Length -eq 0) {
        # Untitled windows are usually helpers; keep the large visible ones,
        # because some game engines never set a window title.
        if ($w -lt 400 -or $hh -lt 300) { return $true }
      }
      if (-not $listAll -and ($w -lt 200 -or $hh -lt 150)) { return $true }
      $procId = 0
      [void][DshGameCapture.Native]::GetWindowThreadProcessId($h, [ref]$procId)
      $pname = ''
      if ($procId -gt 0) {
        try { $pname = [System.Diagnostics.Process]::GetProcessById([int]$procId).ProcessName } catch { }
      }
      [void]$global:DgcAll.Add(@{
        title = $t
        process = $pname
        pid = $procId
        hwnd = $h.ToInt64()
        visible = $visible
        width = $w
        height = $hh
      })
      return $true
    }
    [void][DshGameCapture.Native]::EnumWindows($cbAll, [IntPtr]::Zero)
    $list = @($global:DgcAll | Sort-Object { $_.width * $_.height } -Descending | Select-Object -First 200)
    return @{ ok = $true; mode = 'list'; windows = $list }
  }

  $mode      = $env:DGC_MODE
  $target    = $env:DGC_TARGET
  $titleLike = $env:DGC_TITLE
  $procName  = $env:DGC_PROC
  $region    = $env:DGC_REGION
  $maxWidth  = [int]$env:DGC_MAXW
  $outDir    = $env:DGC_OUTDIR
  $cols      = [int]$env:DGC_COLS
  $rows      = [int]$env:DGC_ROWS

  $bounds = $null
  $hwnd = [IntPtr]::Zero
  $label = '(full desktop)'
  $hasTitle = $titleLike -and $titleLike.Trim().Length -gt 0
  $hasProc = $procName -and $procName.Trim().Length -gt 0

  if ($region -and $region.Trim().Length -gt 0) {
    $parts = $region.Split(',')
    if ($parts.Count -ne 4) { throw "region must be 'x,y,w,h'" }
    $bounds = @{ X = [int]$parts[0]; Y = [int]$parts[1]; W = [int]$parts[2]; H = [int]$parts[3] }
    $label = "region $region"
  }
  elseif ($target -eq 'window') {
    if (-not $hasTitle -and -not $hasProc) {
      throw 'capture mode is "window" but neither a window title nor a process name is configured'
    }
    $global:DgcHits = New-Object System.Collections.ArrayList
    $cb = [DshGameCapture.EnumProc]{
      param($h, $p)
      $visible = [DshGameCapture.Native]::IsWindowVisible($h)
      $len = [DshGameCapture.Native]::GetWindowTextLength($h)
      $t = ''
      if ($len -gt 0) {
        $sb = New-Object System.Text.StringBuilder ($len + 1)
        [void][DshGameCapture.Native]::GetWindowText($h, $sb, $sb.Capacity)
        $t = $sb.ToString()
      }
      # Never capture the companion's own UI: a loose process rule (msedge,
      # electron) matches both the game page and the DSH chat window, and this
      # one-shot script is the fallback used when the persistent agent is gone.
      # "dsh" only counts as a standalone token / title prefix, so a page about
      # the dsh-game-companion repo stays capturable.
      if ($t -match '(?i)deepseek|^dsh-pet|(^|[^a-z0-9_-])dsh([^a-z0-9_-]|$)') { return $true }
      $procId = 0
      [void][DshGameCapture.Native]::GetWindowThreadProcessId($h, [ref]$procId)
      $pname = ''
      if ($procId -gt 0) {
        # Process.GetProcessById works in confined shells where Get-Process yields
        # an empty ProcessName, and it costs no extra process spawn.
        try { $pname = [System.Diagnostics.Process]::GetProcessById([int]$procId).ProcessName } catch { }
      }
      if ($env:DGC_HAS_TITLE -eq '1') {
        if ($t.Length -eq 0 -or $t -notmatch $env:DGC_TITLE) { return $true }
      }
      if ($env:DGC_HAS_PROC -eq '1') {
        # Accept both the process name (Game) and the executable name
        # (game.exe); a user reading Task Manager usually quotes the latter.
        $pattern = $env:DGC_PROC
        $matchesProcess = $pname.Length -gt 0 -and (($pname -like $pattern) -or (($pname + '.exe') -like $pattern))
        if (-not $matchesProcess) { return $true }
      }
      $r = New-Object DshGameCapture.RECT
      [void][DshGameCapture.Native]::GetWindowRect($h, [ref]$r)
      $w = $r.Right - $r.Left
      $hh = $r.Bottom - $r.Top
      if ($w -lt 200 -or $hh -lt 150) { return $true }
      [void]$global:DgcHits.Add(@{
        Title = $t; Proc = $pname; Handle = $h
        X = $r.Left; Y = $r.Top; W = $w; H = $hh
        Visible = $visible
      })
      return $true
    }
    [void][DshGameCapture.Native]::EnumWindows($cb, [IntPtr]::Zero)
    # A visible match wins; a hidden match is reported with a remedy instead of
    # being silently skipped, because "no window matched" would be misleading.
    $hit = $global:DgcHits | Where-Object { $_.Visible } | Sort-Object { $_.W * $_.H } -Descending | Select-Object -First 1
    $hiddenHit = $global:DgcHits | Where-Object { -not $_.Visible } | Sort-Object { $_.W * $_.H } -Descending | Select-Object -First 1
    if (-not $hit) {
      $wanted = @()
      if ($hasTitle) { $wanted += "title=~'$titleLike'" }
      if ($hasProc) { $wanted += "process=$procName" }
      $what = ($wanted -join ' and ')
      if ($hiddenHit) {
        throw ("window matched $what but is hidden or minimized right now ($($hiddenHit.W)x$($hiddenHit.H)) — restore it to the foreground and retry")
      }
      throw ("no window matched " + $what)
    }
    $bounds = @{ X = $hit.X; Y = $hit.Y; W = $hit.W; H = $hit.H }
    $hwnd = [IntPtr]$hit.Handle
    $label = $hit.Title
  }
  else {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bounds = @{ X = $vs.X; Y = $vs.Y; W = $vs.Width; H = $vs.Height }
  }

  if ($bounds.W -le 0 -or $bounds.H -le 0) { throw "bad capture bounds $($bounds.W)x$($bounds.H)" }

  $scratch = New-Object System.Drawing.Bitmap $bounds.W, $bounds.H

  # A window that is not in front must render itself: CopyFromScreen would copy
  # whatever covers it. PrintWindow asks the target for its own pixels; when it
  # yields an empty (all near-black) frame — DirectX exclusive fullscreen often
  # does — fall back to bringing the window forward for the copy and restoring
  # the previous foreground window afterwards.
  $painted = $false
  # PrintWindow first even when the window is in front: CopyFromScreen copies the
  # screen rect, which for a DPI-unaware game window is larger than the drawn
  # area and drags neighbouring windows in at the edges (observed with Ib).
  if ($hwnd -ne [IntPtr]::Zero) {
    try {
      $gp = [System.Drawing.Graphics]::FromImage($scratch)
      $hdc = $gp.GetHdc()
      $painted = [DshGameCapture.Native]::PrintWindow($hwnd, $hdc, 2)
      $gp.ReleaseHdc($hdc)
      $gp.Dispose()
    }
    catch { $painted = $false }
    if ($painted) {
      $samples = 0
      $dark = 0
      for ($sy = 0; $sy -lt $bounds.H; $sy += [math]::Max(1, [int]($bounds.H / 12))) {
        for ($sx = 0; $sx -lt $bounds.W; $sx += [math]::Max(1, [int]($bounds.W / 12))) {
          $samples++
          $c = $scratch.GetPixel($sx, $sy)
          if (($c.R + $c.G + $c.B) -lt 24) { $dark++ }
        }
      }
      if ($samples -gt 0 -and ($dark / $samples) -gt 0.98) { $painted = $false }
    }
  }

  if (-not $painted) {
    $previousForeground = [IntPtr]::Zero
    $lifted = $false
    if ($hwnd -ne [IntPtr]::Zero) {
      $previousForeground = [DshGameCapture.Native]::GetForegroundWindow()
      if ($previousForeground -ne $hwnd) {
        $lifted = [DshGameCapture.Native]::SetForegroundWindow($hwnd)
        if ($lifted) { Start-Sleep -Milliseconds 260 }
      }
    }
    $g1 = [System.Drawing.Graphics]::FromImage($scratch)
    $g1.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $scratch.Size)
    $g1.Dispose()
    if ($lifted -and $previousForeground -ne [IntPtr]::Zero) {
      [void][DshGameCapture.Native]::SetForegroundWindow($previousForeground)
    }
  }

  # Collapse the whole frame onto a tiny bitmap: each cell then holds the average
  # colour of its region, which is what makes text-only changes visible. Sampling
  # one pixel per cell instead made thin UI text and small puzzle changes invisible.
  $cells = New-Object System.Collections.Generic.List[string]
  $tiny = New-Object System.Drawing.Bitmap $cols, $rows
  $gt = [System.Drawing.Graphics]::FromImage($tiny)
  $gt.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBilinear
  $gt.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::Half
  $gt.DrawImage($scratch, 0, 0, $cols, $rows)
  $gt.Dispose()
  for ($row = 0; $row -lt $rows; $row++) {
    for ($col = 0; $col -lt $cols; $col++) {
      $c = $tiny.GetPixel($col, $row)
      $cells.Add(('{0:x2}{1:x2}{2:x2}' -f $c.R, $c.G, $c.B))
    }
  }
  $tiny.Dispose()

  $path = ''
  $bytes = 0
  $outW = $bounds.W
  $outH = $bounds.H
  if ($mode -eq 'capture') {
    $scale = 1.0
    if ($bounds.W -gt $maxWidth) { $scale = [double]$maxWidth / $bounds.W }
    $outW = [int][math]::Round($bounds.W * $scale)
    $outH = [int][math]::Round($bounds.H * $scale)
    $final = New-Object System.Drawing.Bitmap $outW, $outH
    $g2 = [System.Drawing.Graphics]::FromImage($final)
    $g2.InterpolationMode = [System.Drawing.Drawing2D.InterpolationMode]::HighQualityBicubic
    $g2.PixelOffsetMode = [System.Drawing.Drawing2D.PixelOffsetMode]::HighQuality
    $g2.DrawImage($scratch, 0, 0, $outW, $outH)
    $g2.Dispose()
    if (-not (Test-Path $outDir)) { New-Item -ItemType Directory -Force -Path $outDir | Out-Null }
    $stamp = Get-Date -Format 'yyyyMMdd-HHmmss-fff'
    $path = Join-Path $outDir ("frame-" + $stamp + ".png")
    $final.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $final.Dispose()
    $bytes = (Get-Item $path).Length
  }
  $scratch.Dispose()

  return @{
    ok     = $true
    kind   = $mode
    method = $(if ($painted) { 'printwindow' } else { 'copyscreen' })
    window = $label
    process = $(if ($hit) { $hit.Proc } else { '' })
    path   = $path
    bytes  = $bytes
    source = @{ width = $bounds.W; height = $bounds.H }
    output = @{ width = $outW; height = $outH }
    cols   = $cols
    rows   = $rows
    cells  = $cells
  }
}

$utf8 = New-Object System.Text.UTF8Encoding $false
try {
  $result = Invoke-Dgc
  [System.IO.File]::WriteAllText($env:DGC_OUT, (ConvertTo-Json -Compress -InputObject $result), $utf8)
  exit 0
}
catch {
  $failure = @{ ok = $false; error = $_.Exception.Message }
  [System.IO.File]::WriteAllText($env:DGC_OUT, (ConvertTo-Json -Compress -InputObject $failure), $utf8)
  exit 1
}
`

let resultCounter = 0

/** UTF-8 with BOM, because Windows PowerShell 5.1 reads a BOM-less file as ANSI. */
const SCRIPT_BYTES = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(POWERSHELL, 'utf8')])

/**
 * Where frames live when the caller names no directory.
 *
 * The OS temp area is the one location a confined Host may still write, keeps
 * screenshots out of any repository, and holds nothing worth keeping between
 * sessions. Users who want a stable archive set `outDir` in the plugin Config.
 */
export function defaultFrameDir() {
  return join(tmpdir(), 'dsh-game-companion', 'frames')
}

/**
 * Run one capture.
 * @param {object} options
 * @param {'probe'|'capture'} [options.mode]
 * @param {'screen'|'window'} [options.target] capture the whole desktop, or one window
 * @param {string} [options.windowTitle] window-title regex for `target: 'window'`
 * @param {string} [options.processName] process name for `target: 'window'` (`*` wildcards allowed)
 * @param {string} [options.region] `x,y,w,h`; wins over the target
 * @param {number} [options.maxWidth] longest edge kept when writing the PNG
 * @param {string} [options.outDir] directory for PNG frames
 * @param {number} [options.timeoutMs]
 * @returns {Promise<{ok:boolean, window:string, process:string, path:string, bytes:number, source:{width:number,height:number}, output:{width:number,height:number}, cells:string[]}>}
 */
export async function captureFrame(options = {}) {
  const {
    mode = 'capture',
    target = 'screen',
    windowTitle = '',
    processName = '',
    region = '',
    maxWidth = 1280,
    outDir = defaultFrameDir(),
    timeoutMs = 15000,
  } = options

  if (process.platform !== 'win32') {
    throw new Error('game-companion screen capture requires Windows')
  }

  resultCounter += 1
  const resultPath = join(tmpdir(), `dsh-game-companion-${process.pid}-${resultCounter}.json`)
  const hasTitle = typeof windowTitle === 'string' && windowTitle.trim().length > 0
  const hasProcess = typeof processName === 'string' && processName.trim().length > 0
  const env = {
    ...process.env,
    DGC_LIST: '0',
    DGC_MODE: mode,
    DGC_TARGET: target === 'window' ? 'window' : 'screen',
    DGC_TITLE: hasTitle ? windowTitle : '',
    DGC_PROC: hasProcess ? processName.trim() : '',
    DGC_HAS_TITLE: hasTitle ? '1' : '0',
    DGC_HAS_PROC: hasProcess ? '1' : '0',
    DGC_REGION: region,
    DGC_MAXW: String(maxWidth),
    DGC_OUTDIR: outDir,
    DGC_COLS: String(GRID_COLS),
    DGC_ROWS: String(GRID_ROWS),
    DGC_OUT: resultPath,
  }
  return runCaptureScript(env, resultPath, timeoutMs)
}

/**
 * Every visible top-level window the page's dropdowns can offer.
 * @param {{timeoutMs?: number, all?: boolean}} [options] `all` drops every filter for diagnostics
 * @returns {Promise<Array<{title: string, process: string, pid: number, visible: boolean, width: number, height: number}>>}
 */
export async function listWindows(options = {}) {
  const { timeoutMs = 15000, all = false } = options
  if (process.platform !== 'win32') {
    throw new Error('game-companion target listing requires Windows')
  }
  resultCounter += 1
  const resultPath = join(tmpdir(), `dsh-game-companion-list-${process.pid}-${resultCounter}.json`)
  const payload = await runCaptureScript(
    { ...process.env, DGC_LIST: '1', DGC_ALL: all ? '1' : '0', DGC_OUT: resultPath },
    resultPath,
    timeoutMs,
  )
  return Array.isArray(payload.windows) ? payload.windows : []
}

/**
 * Run the embedded PowerShell once and read the JSON result it writes.
 *
 * The result travels through a file rather than a pipe: a confined Host may deny
 * piped child stdio, and a file keeps UTF-8 window titles intact.
 * @param {NodeJS.ProcessEnv} env
 * @param {string} resultPath
 * @param {number} timeoutMs
 * @returns {Promise<object>} the parsed payload
 */
async function runCaptureScript(env, resultPath, timeoutMs) {
  // The script travels as a file, not `-EncodedCommand`: the command line is
  // capped near 32 KiB and the base64 UTF-16 form of this script exceeds it.
  const scriptPath = `${resultPath}.ps1`
  await writeFile(scriptPath, SCRIPT_BYTES)
  let exitCode
  try {
    exitCode = await new Promise((resolvePromise, reject) => {
      const child = spawn(
        'powershell.exe',
        ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, env, stdio: 'ignore' },
      )
      const timer = setTimeout(() => {
        child.kill()
        reject(new Error(`screen capture timed out after ${timeoutMs} ms`))
      }, timeoutMs)
      child.on('error', (error) => {
        clearTimeout(timer)
        reject(error)
      })
      child.on('close', (code) => {
        clearTimeout(timer)
        resolvePromise(code)
      })
    })
  } catch (error) {
    await unlink(resultPath).catch(() => {})
    await unlink(scriptPath).catch(() => {})
    throw error
  }
  await unlink(scriptPath).catch(() => {})

  let payload
  try {
    payload = JSON.parse(await readFile(resultPath, 'utf8'))
  } catch (error) {
    throw new Error(`screen capture produced no readable result (exit ${exitCode}): ${error.message}`)
  } finally {
    await unlink(resultPath).catch(() => {})
  }

  if (!payload || payload.ok !== true) {
    throw new Error(payload?.error ? payload.error : `screen capture failed with exit code ${exitCode}`)
  }
  return payload
}

/**
 * Share of grid cells whose colour moved beyond `tolerance` per channel.
 * @param {string[]} before
 * @param {string[]} after
 * @param {number} [tolerance] per-channel byte difference treated as unchanged
 * @returns {number} ratio in 0..1
 */
export function changedRatio(before, after, tolerance = 12) {
  if (!Array.isArray(before) || !Array.isArray(after) || before.length !== after.length || before.length === 0) {
    return 1
  }
  let changed = 0
  for (let index = 0; index < before.length; index += 1) {
    const a = before[index]
    const b = after[index]
    if (a === b) continue
    const dr = Math.abs(parseInt(a.slice(0, 2), 16) - parseInt(b.slice(0, 2), 16))
    const dg = Math.abs(parseInt(a.slice(2, 4), 16) - parseInt(b.slice(2, 4), 16))
    const db = Math.abs(parseInt(a.slice(4, 6), 16) - parseInt(b.slice(4, 6), 16))
    if (dr > tolerance || dg > tolerance || db > tolerance) changed += 1
  }
  return changed / before.length
}

/**
 * Keep the newest `keep` unpinned PNG frames plus pinned evidence frames.
 *
 * One `stat` per file is the price of sorting by time, so the sweep waits until
 * the folder runs a little over the limit: with a multi-thousand-frame ring,
 * pruning on every save would stat the whole folder every few seconds.
 *
 * @param {string} dir
 * @param {number} keep
 * @param {{pin?: (path: string) => boolean}} [options]
 */
export async function pruneFrames(dir, keep, { pin = () => false } = {}) {
  if (!Number.isFinite(keep) || keep <= 0) return
  try {
    const names = (await readdir(dir)).filter(name => /^frame-.*\.png$/.test(name))
    const slack = keep >= 50 ? Math.max(5, Math.ceil(keep * 0.02)) : 0
    if (names.length <= keep + slack) return
    const entries = await Promise.all(names.map(async (name) => {
      const path = join(dir, name)
      try {
        return { path, mtime: (await stat(path)).mtimeMs }
      } catch {
        return null
      }
    }))
    const sorted = entries.filter(Boolean).sort((a, b) => b.mtime - a.mtime)
    const unpinned = sorted.filter((entry) => !pin(entry.path))
    await Promise.all(unpinned.slice(Math.max(0, Math.floor(keep))).map(entry => unlink(entry.path).catch(() => {})))
  } catch {
    // Pruning is housekeeping: a frame left behind must never fail a capture.
  }
}

/** Resolve a caller-supplied directory, expanding `~`. */
export function resolveFrameDir(dir) {
  if (!dir || !dir.trim()) return defaultFrameDir()
  const trimmed = dir.trim()
  return trimmed.startsWith('~') ? resolve(join(homedir(), trimmed.slice(1))) : resolve(trimmed)
}

/** A stable per-run directory used when the caller wants throwaway frames. */
export function tempFrameDir() {
  return join(tmpdir(), 'dsh-game-companion')
}
