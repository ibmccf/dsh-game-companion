param(
  [long]$Hwnd = 0,
  [string]$Title = '',
  [string]$Proc = '',
  [string]$Dll = ''
)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding($false) } catch { }
if (-not $Dll) { $Dll = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) 'build\WgcPs.dll' }
$tmp = Join-Path $env:TEMP ('wgcps-check-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Force -Path $tmp | Out-Null
Copy-Item $Dll (Join-Path $tmp 'WgcPs.dll')
Add-Type -Path (Join-Path $tmp 'WgcPs.dll')

$esc = { param($s) if ($null -eq $s) { '' } else { $s.Replace('\', '\\').Replace('"', '\"') } }
$os = [Environment]::OSVersion.Version
$isSupported = [WgcPs.WgcProbe]::IsSupported()
$device = [WgcPs.WgcProbe]::DeviceProbe()
$itemProbe = 'skipped'
$probeHwnd = $Hwnd
if ($probeHwnd -le 0 -and ($Title -or $Proc)) {
  $found = [WgcPs.Win32]::FindWindowsAny($Title, $Proc)
  if ($found.Length -gt 0) { $probeHwnd = $found[0].ToInt64() }
}
if ($probeHwnd -gt 0) { $itemProbe = [WgcPs.WgcProbe]::ItemProbe($probeHwnd) }
$psVersion = $PSVersionTable.PSVersion.ToString()
$clr = [System.Environment]::Version.ToString()
$json = '{"ev":"check","helper":"wgcps","protocol":"wgc-ps/1","backend":"wgc","osBuild":' + $os.Build + ',"osVersion":"' + $os.ToString() + '","arch":"' + $env:PROCESSOR_ARCHITECTURE + '","processArch":"' + [System.Runtime.InteropServices.RuntimeInformation]::ProcessArchitecture.ToString() + '","powershell":"' + $psVersion + '","clr":"' + $clr + '","isSupported":' + $isSupported.ToString().ToLower() + ',"deviceProbe":"' + (& $esc $device) + '","itemProbe":"' + (& $esc $itemProbe) + '","hwnd":' + $probeHwnd + ',"winmd":"C:\\Windows\\System32\\WinMetadata","wall":' + [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() + '}'
[Console]::Out.WriteLine($json)
[Console]::Out.Flush()
Remove-Item $tmp -Recurse -Force -ErrorAction SilentlyContinue
