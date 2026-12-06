$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$md = 'C:\Windows\System32\WinMetadata'
$fac = 'C:\Program Files (x86)\Reference Assemblies\Microsoft\Framework\.NETFramework\v4.7.1\Facades'
$src = Join-Path $root 'src\WgcPs.cs'
$outDir = Join-Path $root 'build'
New-Item -ItemType Directory -Force -Path $outDir | Out-Null
$outDll = Join-Path $outDir 'WgcPs.dll'
$cscArgs = @(
  '/nologo',
  '/target:library',
  '/platform:x64',
  '/optimize+',
  ('/out:' + $outDll),
  ('/r:' + (Join-Path $md 'Windows.Graphics.winmd')),
  ('/r:' + (Join-Path $md 'Windows.Foundation.winmd')),
  ('/r:' + (Join-Path $md 'Windows.Storage.winmd')),
  ('/r:' + (Join-Path $fac 'System.Runtime.dll')),
  ('/r:' + (Join-Path $fac 'System.Runtime.InteropServices.WindowsRuntime.dll')),
  '/r:C:\Windows\Microsoft.NET\Framework64\v4.0.30319\System.Runtime.WindowsRuntime.dll',
  '/r:System.Drawing.dll',
  $src
)
& $csc $cscArgs
if ($LASTEXITCODE -ne 0) { throw ('csc failed with ' + $LASTEXITCODE) }
Write-Output ('built ' + $outDll)
