[CmdletBinding()]
param(
    [string]$OutDir = "dist",
    [switch]$Clean,
    [switch]$DebugBuild
)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
Push-Location $root
try {
    $cscCandidates = @(
        (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
        (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe")
    )
    $csc = $cscCandidates | Where-Object { Test-Path $_ } | Select-Object -First 1
    if (-not $csc) {
        throw "csc.exe not found. Install .NET Framework 4.x (C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe)."
    }

    $speech = $null
    try {
        $speech = [System.Reflection.Assembly]::LoadWithPartialName("System.Speech").Location
    } catch {
    }
    if (-not $speech -or -not (Test-Path $speech)) {
        $gac = Join-Path $env:WINDIR "Microsoft.NET\assembly\GAC_MSIL\System.Speech"
        if (Test-Path $gac) {
            $speech = Get-ChildItem $gac -Recurse -Filter "System.Speech.dll" -ErrorAction SilentlyContinue |
                Select-Object -First 1 -ExpandProperty FullName
        }
    }
    if (-not $speech -or -not (Test-Path $speech)) {
        throw "System.Speech.dll not found (desktop speech component required)."
    }

    $assets = Join-Path $root "assets"
    foreach ($required in @("builtin_pet.png", "pet.ico", "app.manifest")) {
        $path = Join-Path $assets $required
        if (-not (Test-Path $path)) { throw "Missing asset: $path" }
    }

    $outPath = Join-Path $root (Join-Path $OutDir "Pet.exe")
    $outParent = Split-Path -Parent $outPath
    if (-not (Test-Path $outParent)) { New-Item -ItemType Directory -Path $outParent | Out-Null }
    if ($Clean -and (Test-Path $outPath)) { Remove-Item $outPath -Force }

    $sources = @(Get-ChildItem (Join-Path $root "src") -Filter "*.cs" | Sort-Object Name | ForEach-Object { $_.FullName })
    if ($sources.Count -eq 0) { throw "No C# sources in src/." }

    $cmdArgs = @(
        "/nologo",
        "/target:winexe",
        "/platform:x64",
        "/codepage:65001",
        "/utf8output",
        "/optimize+",
        "/warn:4",
        ("/out:" + $outPath),
        ("/win32manifest:" + (Join-Path $assets "app.manifest")),
        ("/win32icon:" + (Join-Path $assets "pet.ico")),
        ("/resource:" + (Join-Path $assets "builtin_pet.png") + ",PetSprite.png"),
        "/r:System.dll",
        "/r:System.Core.dll",
        "/r:System.Drawing.dll",
        "/r:System.Windows.Forms.dll",
        ("/r:" + $speech)
    )
    if ($DebugBuild) {
        $cmdArgs += "/define:DEBUG"
        $cmdArgs += "/debug:full"
    }
    $cmdArgs += $sources

    $watch = [System.Diagnostics.Stopwatch]::StartNew()
    $output = (& $csc $cmdArgs 2>&1 | Out-String)
    $watch.Stop()
    $code = $LASTEXITCODE
    if ($output.Trim().Length -gt 0) { Write-Host $output.TrimEnd() }

    if ($code -ne 0 -or -not (Test-Path $outPath)) {
        throw "csc failed (exit=$code)"
    }

    $item = Get-Item $outPath
    Write-Host ("[build] OK -> {0}" -f $outPath)
    Write-Host ("[build] size={0:N0} bytes  elapsed={1:N0} ms" -f $item.Length, $watch.ElapsedMilliseconds)
    Write-Host ("[build] csc={0}" -f $csc)
    Write-Host ("[build] System.Speech={0}" -f $speech)
} finally {
    Pop-Location
}
