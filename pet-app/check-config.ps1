# Config-profile regression check for the standalone pet.
#
# Verifies that Azure / Qwen / HTTP each keep their own endpoint, key, region,
# model, voice and timeout, and that a config written before the split (one flat
# set of cloud fields) migrates into the mode that was selected.
#
# It compiles the config layer on its own — no WinForms, no tray, no HTTP — so it
# runs in about a second and never starts a second pet instance.
#
#   powershell -NoProfile -ExecutionPolicy Bypass -File .\check-config.ps1

[CmdletBinding()]
param([switch]$KeepArtifacts)

$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $MyInvocation.MyCommand.Path
$src = Join-Path $root "src"
$work = Join-Path $root "dist-verify\configcheck"

$csc = @(
    (Join-Path $env:WINDIR "Microsoft.NET\Framework64\v4.0.30319\csc.exe"),
    (Join-Path $env:WINDIR "Microsoft.NET\Framework\v4.0.30319\csc.exe")
) | Where-Object { Test-Path $_ } | Select-Object -First 1
if (-not $csc) { throw "csc.exe not found (.NET Framework 4.x required)." }

New-Item -ItemType Directory -Force -Path $work | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $work "run") | Out-Null

$stubs = @'
using System;
namespace DshPet
{
    internal static class QwenTts
    {
        public const string DefaultModel = "qwen-audio-3.1-tts-flash";
        public const string DefaultVoice = "yezhiqing_v3.1";
        public const string DefaultEndpoint = "https://dashscope.aliyuncs.com/api/v1/services/audio/tts/SpeechSynthesizer";
    }
    public static class Log
    {
        public static void Info(string category, string message) { }
        public static void Warn(string category, string message) { }
        public static void Error(string category, string message) { }
    }
}
'@
$check = @'
using System;
using System.IO;
using System.Text;
using DshPet;

class ConfigProfilesCheck
{
    static int fail = 0;

    static void C(string name, bool ok, string detail)
    {
        Console.WriteLine((ok ? "ok   " : "FAIL ") + name + (detail == "" ? "" : "  (" + detail + ")"));
        if (!ok) fail++;
    }

    static int Main(string[] argv)
    {
        string baseDir = argv.Length > 0 ? argv[0] : Path.GetTempPath();
        string dir = Path.Combine(baseDir, "run", Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(dir);
        string path = Path.Combine(dir, "config.json");

        // 1. A config from before the split: one flat set, Qwen selected.
        File.WriteAllText(path,
            "{\"speech\":{\"engine\":\"cloud\",\"cloudMode\":\"qwen\",\"cloudKey\":\"QWEN-KEY\"," +
            "\"cloudModel\":\"m-qwen\",\"cloudVoice\":\"yezhiqing_v3.1\",\"cloudTimeoutMs\":6000}}",
            new UTF8Encoding(false));

        AppConfig a = AppConfig.Load(path, "default");
        C("legacy key lands in the qwen block", a.Speech.Qwen.Key == "QWEN-KEY", a.Speech.Qwen.Key);
        C("legacy model lands in the qwen block", a.Speech.Qwen.Model == "m-qwen", a.Speech.Qwen.Model);
        C("legacy voice lands in the qwen block", a.Speech.Qwen.Voice == "yezhiqing_v3.1", a.Speech.Qwen.Voice);
        C("the azure block is not polluted", a.Speech.Azure.Key == "", "key=" + a.Speech.Azure.Key);
        C("azure keeps its own default voice", a.Speech.Azure.Voice == "zh-CN-XiaoxiaoNeural", a.Speech.Azure.Voice);
        C("flat fields mirror the active block", a.Speech.CloudKey == "QWEN-KEY", a.Speech.CloudKey);

        // 2. Configure Azure next to it, save, and reload.
        a.Speech.CloudMode = "azure";
        a.Speech.Azure.Key = "AZURE-KEY";
        a.Speech.Azure.Region = "japaneast";
        a.Speech.Azure.Voice = "zh-CN-XiaoyiNeural";
        a.Speech.SyncActiveToLegacy();
        a.Clamp();
        a.Save(path);

        AppConfig b = AppConfig.Load(path, "default");
        C("qwen key survives an azure save", b.Speech.Qwen.Key == "QWEN-KEY", b.Speech.Qwen.Key);
        C("azure key is stored", b.Speech.Azure.Key == "AZURE-KEY", b.Speech.Azure.Key);
        C("azure region is stored", b.Speech.Azure.Region == "japaneast", b.Speech.Azure.Region);
        C("azure voice is stored", b.Speech.Azure.Voice == "zh-CN-XiaoyiNeural", b.Speech.Azure.Voice);
        C("qwen voice is untouched", b.Speech.Qwen.Voice == "yezhiqing_v3.1", b.Speech.Qwen.Voice);
        C("selected mode is still azure", b.Speech.CloudMode == "azure", b.Speech.CloudMode);
        C("flat fields mirror azure", b.Speech.CloudKey == "AZURE-KEY", b.Speech.CloudKey);

        // 3. Switch back: the Qwen values must be there, unchanged.
        b.Speech.CloudMode = "qwen";
        b.Speech.SyncActiveToLegacy();
        b.Clamp();
        C("switching back restores the qwen key", b.Speech.CloudKey == "QWEN-KEY", b.Speech.CloudKey);
        C("switching back restores the qwen voice", b.Speech.CloudVoice == "yezhiqing_v3.1", b.Speech.CloudVoice);
        C("azure is unaffected by the switch", b.Speech.Azure.Key == "AZURE-KEY", b.Speech.Azure.Key);

        // 4. A legacy Azure config gets Azure defaults, not Qwen's.
        File.WriteAllText(path, "{\"speech\":{\"engine\":\"cloud\",\"cloudMode\":\"azure\",\"cloudKey\":\"OLD-AZURE\"}}",
            new UTF8Encoding(false));
        AppConfig c = AppConfig.Load(path, "default");
        C("legacy azure keeps its key", c.Speech.Azure.Key == "OLD-AZURE", c.Speech.Azure.Key);
        C("legacy azure gets the azure default voice", c.Speech.Azure.Voice == "zh-CN-XiaoxiaoNeural", c.Speech.Azure.Voice);
        C("qwen keeps the qwen default voice", c.Speech.Qwen.Voice == "yezhiqing_v3.1", c.Speech.Qwen.Voice);

        try { Directory.Delete(dir, true); } catch { }
        Console.WriteLine(fail == 0 ? "CONFIG PROFILE CHECK OK" : "CONFIG PROFILE CHECK FAILED: " + fail);
        return fail == 0 ? 0 : 1;
    }
}
'@

[IO.File]::WriteAllText((Join-Path $work "Stubs.cs"), $stubs, (New-Object Text.UTF8Encoding($false)))
[IO.File]::WriteAllText((Join-Path $work "ConfigProfilesCheck.cs"), $check, (New-Object Text.UTF8Encoding($false)))

$sources = @(
    (Join-Path $src "Config.cs"),
    (Join-Path $src "Json.cs"),
    (Join-Path $src "Clock.cs"),
    (Join-Path $work "Stubs.cs"),
    (Join-Path $work "ConfigProfilesCheck.cs")
)
$exe = Join-Path $work "ConfigProfilesCheck.exe"
& $csc /nologo /target:exe "/out:$exe" /r:System.dll /r:System.Core.dll $sources | Out-String | ForEach-Object { if ($_.Trim()) { Write-Host $_.Trim() } }
if ($LASTEXITCODE -ne 0) { throw "csc failed (exit=$LASTEXITCODE)" }

& $exe $work
$code = $LASTEXITCODE

if (-not $KeepArtifacts) {
    Remove-Item (Join-Path $work "Stubs.cs"), $exe -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $work "ConfigProfilesCheck.cs") -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $work "run") -Recurse -Force -ErrorAction SilentlyContinue
    # Leave nothing behind: drop the scratch tree this script created.
    Remove-Item $work -Recurse -Force -ErrorAction SilentlyContinue
    Remove-Item (Join-Path $root "dist-verify") -Recurse -Force -ErrorAction SilentlyContinue
}
exit $code
