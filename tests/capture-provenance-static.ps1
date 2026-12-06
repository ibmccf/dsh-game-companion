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
$focus = New-Object 'FakeGrabber+Snapshot'
$blocked = New-Object 'FakeGrabber+Snapshot'
$blocked.Foreground = 7; $blocked.Reason = 'target_not_foreground'
[FakeGrabber]::Next = $focus; [FakeGrabber]::After = $blocked
Assert (-not (Take-Sample)) 'focus lost after BitBlt must not validate the copied bitmap'
Publish-Transition
Assert ($messages[0].captureStatus -eq 'blocked' -and $null -eq $state.surface) 'no surface after validation failure'
Assert (-not (Test-Surface @{ id = 11 })) 'invalid surface must not save'
Assert ($messages[1].ev -eq 'blocked' -and $messages[1].captureReason -eq 'target_not_foreground') 'blocked save loses capture reason'
[FakeGrabber]::Next = $focus; [FakeGrabber]::After = $focus
Assert (Take-Sample) 'valid foreground sample did not recover'
Publish-Transition
Assert ($messages[2].captureStatus -eq 'ok' -and $messages[2].sampleId -eq 1) 'recovery must publish sampled provenance'
Assert (Test-Surface @{ id = 12; sampleId = 1 }) 'exact retained surface unavailable'
Assert (-not (Test-Surface @{ id = 13; sampleId = 2 })) 'exact ID mismatch must not use newest surface'
Assert ($state.status -eq 'ok' -and $messages[3].captureReason -eq 'sample_replaced') 'command-local mismatch corrupted global status'
[FakeGrabber]::Next = $blocked
Assert (-not (Test-Surface @{ id = 14 })) 'a retained sample must not save after focus loss'
Assert ($messages[4].ev -eq 'captureStatus' -and $messages[5].ev -eq 'blocked') 'blocked transition must precede the command reply'
Assert ([FakeGrabber]::Copies -eq 2) 'saving/validating must never copy the live screen'
'Windows PowerShell parses and compiles native code; fake-native provenance cases passed (no native calls).'
