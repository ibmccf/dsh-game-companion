/**
 * Screen capture for the game-companion tools.
 *
 * The Host process has no native screen-grab API, so this module drives the
 * Windows PowerShell that ships with the OS: one invocation per call. Window
 * capture shares the persistent agent's target-window binding, which never
 * waits for focus or an uncovered window. Explicit screen/region capture keeps
 * the desktop contract and separate provenance.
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
import { readFileSync } from 'node:fs'
import { readdir, readFile, stat, unlink, writeFile } from 'node:fs/promises'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'

/** Grid cells sampled along each axis; 24x14 stays cheap and still catches字幕/场景切换. */
export const GRID_COLS = 24
export const GRID_ROWS = 14

// A marker-delimited block keeps the one-shot window policy exactly the same as
// the persistent agent without starting the agent or requiring piped stdio.
const nativeScript = readFileSync(new URL('./capture-agent.ps1', import.meta.url), 'utf8')
const nativeBlock = nativeScript.match(/# BEGIN SHARED CAPTURE NATIVE\r?\n([\s\S]*?)\r?\n# END SHARED CAPTURE NATIVE/)
if (!nativeBlock) throw new Error('shared capture validator missing')

export const oneShotCaptureScript = String.raw`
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
  }
}
"@
}

${nativeBlock[1]}

function New-Blocked($window, $reason) {
  @{
    ok = $false; captureStatus = 'blocked'; captureReason = $reason; sourceMode = 'window'
    hwnd = $window.Hwnd; foreground = $window.Foreground; pid = $window.Pid
    title = $window.Title; proc = $window.Proc; sampleId = 0; sampledAt = 0
    x = $window.X; y = $window.Y; sourceW = $window.W; sourceH = $window.H
  }
}

# The listing branch uses the existing enumerator and never grabs pixels.
if ($env:DGC_LIST -eq '1') {
  [void][DshGameCapture.Native]::SetProcessDPIAware()
} else {
  [void][Grabber]::Init()
}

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

  $sourceMode = if ($region) { 'region' } else { $target }
  $window = $null
  $label = '(full desktop)'
  if ($sourceMode -eq 'region') {
    $parts = $region.Split(',')
    if ($parts.Count -ne 4) { throw "region must be 'x,y,w,h'" }
    $bounds = @{ X = [int]$parts[0]; Y = [int]$parts[1]; W = [int]$parts[2]; H = [int]$parts[3] }
    $label = "region $region"
  } elseif ($sourceMode -eq 'window') {
    # Find the configured window even while another window is in front; the
    # one-shot path must not depend on which window happens to be foreground.
    $found = [Grabber]::FindWindow($titleLike, $procName)
    if ($null -ne $found -and @($found).Count -ge 3) {
      $window = [Grabber]::ValidateWindow($titleLike, $procName, [long]$found[0], [uint32]$found[1], [uint32]$found[2])
    } else {
      $window = [Grabber]::ValidateWindow($titleLike, $procName, 0, 0, 0)
    }
    if ($window.Reason) { return (New-Blocked $window $window.Reason) }
    $bounds = @{ X = $window.X; Y = $window.Y; W = $window.W; H = $window.H }
    $label = $window.Title
  } else {
    $vs = [System.Windows.Forms.SystemInformation]::VirtualScreen
    $bounds = @{ X = $vs.X; Y = $vs.Y; W = $vs.Width; H = $vs.Height }
  }

  if ($bounds.W -le 0 -or $bounds.H -le 0) { throw "bad capture bounds $($bounds.W)x$($bounds.H)" }
  $scratch = New-Object System.Drawing.Bitmap $bounds.W, $bounds.H
  $foreground = [Grabber]::Foreground().ToInt64()
  $sampledAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
  $g1 = [System.Drawing.Graphics]::FromImage($scratch)
  try { $g1.CopyFromScreen($bounds.X, $bounds.Y, 0, 0, $scratch.Size) }
  finally { $g1.Dispose() }
  if ($null -ne $window) {
    $after = [Grabber]::ValidateWindow($titleLike, $procName, $window.Hwnd, $window.Pid, $window.Thread)
    if ($after.Reason -or -not $window.SameTargetAndBounds($after)) {
      $scratch.Dispose()
      $reason = if ($after.Reason) { $after.Reason } else { 'target_changed' }
      return (New-Blocked $after $reason)
    }
    $foreground = $window.Foreground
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
    method = 'copyscreen'
    captureStatus = 'ok'
    captureReason = ''
    sourceMode = $sourceMode
    hwnd = if ($window) { $window.Hwnd } else { 0 }
    title = if ($window) { $window.Title } else { '' }
    proc = if ($window) { $window.Proc } else { '' }
    pid = if ($window) { $window.Pid } else { 0 }
    foreground = $foreground
    sampleId = [long]$env:DGC_SAMPLE_ID
    sampledAt = $sampledAt
    x = $bounds.X; y = $bounds.Y; sourceW = $bounds.W; sourceH = $bounds.H
    window = $label
    process = $(if ($window) { $window.Proc } else { '' })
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
const SCRIPT_BYTES = Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(oneShotCaptureScript, 'utf8')])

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

  if (target !== 'window' && target !== 'screen') throw new Error('invalid capture target')
  resultCounter += 1
  const resultPath = join(tmpdir(), `dsh-game-companion-${process.pid}-${resultCounter}.json`)
  const hasTitle = typeof windowTitle === 'string' && windowTitle.trim().length > 0
  const hasProcess = typeof processName === 'string' && processName.trim().length > 0
  const env = {
    ...process.env,
    DGC_LIST: '0',
    DGC_MODE: mode,
    DGC_TARGET: target,
    DGC_TITLE: hasTitle ? windowTitle : '',
    DGC_PROC: hasProcess ? processName.trim() : '',
    DGC_SAMPLE_ID: String(resultCounter),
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

  if (exitCode === 0 && payload?.captureStatus === 'blocked') return payload
  if (exitCode !== 0 || !payload || payload.ok !== true) {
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
