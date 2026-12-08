# Read-only Windows smoke test: parse the agent and compile its C# without
# invoking initialization, validating real windows, or activating/copying them.
$ErrorActionPreference = 'Stop'
$agent = Join-Path $PSScriptRoot '../lib/capture-agent.ps1'
$tokens = $errors = $null
$ast = [System.Management.Automation.Language.Parser]::ParseFile($agent, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$native = $ast.Find({ param($node)
    $node -is [System.Management.Automation.Language.StringConstantExpressionAst] -and $node.Value.StartsWith('using System;')
}, $true)
if (-not $native) { throw 'native source missing' }
Add-Type -AssemblyName System.Drawing
Add-Type -ReferencedAssemblies System.Drawing -TypeDefinition $native.Value
if (-not ('Grabber' -as [type])) { throw 'native compiler produced no Grabber' }
# Execute the real provenance state machine with a fake Win32 surface to
# reproduce focus loss just after a copy, focus recovery and command races.
Add-Type -TypeDefinition @'
public static class FakeGrabber {
    public class Snapshot {
        public long Hwnd = 42, Foreground = 42;
        public uint Pid = 123, Thread = 99;
        public string Reason = "", Title = "Game", Proc = "game";
        public int X = 20, Y = 20, W = 720, H = 480;
        public bool SameTargetAndBounds(Snapshot o) { return o != null && Hwnd == o.Hwnd && W == o.W; }
    }
    public static Snapshot Next, After;
    public static int Copies;
    public static Snapshot ValidateWindow(string title, string proc, long hwnd, uint pid, uint thread, bool strict = true) { return Next; }
    public static long[] FindWindow(string title, string proc) { return null; }
    public static void SetRegion(int x, int y, int w, int h) { }
    public static bool Grab() { Copies++; Next = After; return true; }
}
'@
$assigned = $ast.Find({ param($n)
    $n -is [System.Management.Automation.Language.AssignmentStatementAst] -and $n.Left.Extent.Text -eq '$state'
}, $true)
. ([scriptblock]::Create($assigned.Extent.Text))
$functions = 'With-Provenance', 'Publish-Transition', 'Invalidate-Sample', 'Resolve-Target', 'Apply-Masks', 'Take-Sample', 'Update-SurfaceValidity', 'Test-Surface'
foreach ($name in $functions) {
    $definition = $ast.Find({ param($n)
        $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq $name
    }, $true)
    if (-not $definition) { throw "capture function $name missing" }
    . ([scriptblock]::Create($definition.Extent.Text.Replace('[Grabber]', '[FakeGrabber]')))
}
$messages = New-Object System.Collections.ArrayList
function Emit($obj) { [void]$messages.Add($obj) }
function Assert($test, $message) { if (-not $test) { throw $message } }

$state.mode = 'window'
$state.running = $true
$base = New-Object 'FakeGrabber+Snapshot'
$retitled = New-Object 'FakeGrabber+Snapshot'
$retitled.Title = 'Another episode'
$retitled.Foreground = 7
[FakeGrabber]::Next = $base; [FakeGrabber]::After = $retitled
Assert (Take-Sample) 'a caption or focus change must not pause the watch'
Publish-Transition
Assert ($messages[0].captureStatus -eq 'ok') 'a retitled window still publishes an ok sample'
Assert ($state.surface.id -eq 1) 'the retitled window surface is retained'
Assert (Test-Surface @{ id = 10; sampleId = 1 }) 'exact retained surface unavailable'

# Only a real rectangle change between the two reads rejects the mixed frame.
$moved = New-Object 'FakeGrabber+Snapshot'
$moved.W = 800
[FakeGrabber]::Next = $base; [FakeGrabber]::After = $moved
Assert (-not (Take-Sample)) 'a rectangle change after BitBlt must not validate the copied bitmap'
Assert ($state.status -eq 'blocked' -and $state.reason -eq 'target_changed') 'rectangle change lost its reason'
Publish-Transition
Assert ($messages[1].captureStatus -eq 'blocked' -and $messages[1].captureReason -eq 'target_changed') 'failed sample must publish its reason'
Assert (-not (Test-Surface @{ id = 11 })) 'invalid surface must not save'
Assert ($messages[2].ev -eq 'blocked' -and $messages[2].captureReason -eq 'target_changed') 'failed save loses capture reason'

[FakeGrabber]::Next = $base; [FakeGrabber]::After = $base
Assert (Take-Sample) 'a valid sample did not recover after the rectangle settled'
Publish-Transition
Assert ($messages[3].captureStatus -eq 'ok' -and $messages[3].sampleId -eq 2) 'recovery must publish sampled provenance'
Assert (Test-Surface @{ id = 12; sampleId = 2 }) 'exact retained surface unavailable'
Assert (-not (Test-Surface @{ id = 13; sampleId = 99 })) 'exact ID mismatch must not use newest surface'
Assert ($state.status -eq 'ok' -and $messages[4].captureReason -eq 'sample_replaced') 'command-local mismatch corrupted global status'

$gone = New-Object 'FakeGrabber+Snapshot'
$gone.Hwnd = 0; $gone.Reason = 'target_gone'
[FakeGrabber]::Next = $gone
Assert (-not (Test-Surface @{ id = 14 })) 'a retained sample must not save after the target is gone'
Assert ($messages[5].ev -eq 'captureStatus' -and $messages[6].ev -eq 'blocked') 'failure transition must precede the command reply'
Assert ([FakeGrabber]::Copies -eq 3) 'saving/validating must never copy the live screen'

# The pause policy must stay deleted: no occlusion/foreground/visibility gate.
foreach ($needle in 'CheckOcclusion', 'target_covered', 'target_minimized', 'target_not_foreground', 'DwmGetWindowAttribute') {
    Assert (-not ($native.Value.Contains($needle))) "pause policy still present: $needle"
}
# Exercise the actual WGC process matcher for draft and HWND-pinned previews;
# parse the script and extract this pure function without starting the helper.
$wgc = Join-Path $PSScriptRoot '../lib/native/wgc/wgc-capture.ps1'
$wgcAst = [System.Management.Automation.Language.Parser]::ParseFile($wgc, [ref]$tokens, [ref]$errors)
if ($errors.Count) { throw ($errors | Out-String) }
$matcher = $wgcAst.Find({ param($n) $n -is [System.Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Test-PreviewProcess' }, $true)
. ([scriptblock]::Create($matcher.Extent.Text))
Assert (Test-PreviewProcess 'MyGame' 'gAm') 'WGC matches case-insensitive literal substrings'
Assert (-not (Test-PreviewProcess 'MyGame' '*game*')) 'WGC must not interpret process wildcards'
Assert (-not (Test-PreviewProcess 'MyGame' 'MyGame.exe')) 'WGC compares ProcessName without extending it'
'Windows PowerShell parses and compiles native code; fake-native and WGC process matcher cases passed (no native calls).'
