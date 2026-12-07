[CmdletBinding()]
param(
    [int]$Port = 17891,
    [string]$Profile = "selftest",
    [string]$DataDir = "",
    [int]$StartupTimeoutMs = 20000,
    [switch]$RunFromOriginal
)

$ErrorActionPreference = "Continue"
try { [Console]::OutputEncoding = [System.Text.Encoding]::UTF8 } catch { }

$script:root = Split-Path -Parent $MyInvocation.MyCommand.Path
Set-Location $script:root
$script:port = $Port
$script:token = ""
$script:cursor = 0
$script:passed = 0
$script:failed = 0
$script:checks = New-Object System.Collections.ArrayList
$script:events = New-Object System.Collections.ArrayList
$script:proc = $null
$script:exe = Join-Path $script:root "dist\Pet.exe"
$script:runExe = $script:exe

if ([string]::IsNullOrEmpty($DataDir)) {
    $DataDir = Join-Path $script:root ".selftest-data"
}
$script:dataDir = $DataDir
$script:logPath = Join-Path $DataDir "logs\pet.log"

function Write-Banner([string]$text) {
    Write-Host ""
    Write-Host ("=== " + $text + " ===") -ForegroundColor Cyan
}

function Write-Info([string]$text) {
    Write-Host ("    " + $text)
}

function Check([string]$name, [bool]$ok, [string]$detail) {
    if ($ok) { $script:passed++ } else { $script:failed++ }
    $tag = if ($ok) { "PASS" } else { "FAIL" }
    $color = if ($ok) { "Green" } else { "Red" }
    Write-Host ("[{0}] {1} {2}" -f $tag, $name, $detail) -ForegroundColor $color
    [void]$script:checks.Add([pscustomobject]@{ Name = $name; Ok = $ok; Detail = $detail })
}

function Invoke-Pet {
    param(
        [string]$Method,
        [string]$Path,
        [string]$Body = $null,
        [string]$TokenValue = $null,
        [switch]$NoAuth,
        [int]$RequestTimeoutMs = 10000
    )
    $uri = "http://127.0.0.1:" + $script:port + $Path
    $req = [System.Net.HttpWebRequest]::Create($uri)
    $req.Method = $Method
    $req.Proxy = $null
    $req.Timeout = $RequestTimeoutMs
    $req.ReadWriteTimeout = $RequestTimeoutMs
    $req.KeepAlive = $false
    if (-not $NoAuth -and -not [string]::IsNullOrEmpty($TokenValue)) {
        $req.Headers.Add("Authorization", "Bearer " + $TokenValue)
    }
    if ($null -ne $Body) {
        $bytes = [System.Text.Encoding]::UTF8.GetBytes($Body)
        $req.ContentType = "application/json; charset=utf-8"
        $req.ContentLength = $bytes.Length
        try {
            $stream = $req.GetRequestStream()
            $stream.Write($bytes, 0, $bytes.Length)
            $stream.Close()
        } catch {
        }
    }
    $resp = $null
    try {
        $resp = $req.GetResponse()
    } catch [System.Net.WebException] {
        $resp = $_.Exception.Response
    } catch {
        $resp = $null
    }
    $status = 0
    $content = ""
    if ($null -ne $resp) {
        try { $status = [int]$resp.StatusCode } catch { $status = -1 }
        try {
            $reader = New-Object System.IO.StreamReader($resp.GetResponseStream(), [System.Text.Encoding]::UTF8)
            $content = $reader.ReadToEnd()
            $reader.Close()
        } catch {
        }
        try { $resp.Close() } catch {
        }
    }
    $json = $null
    if (-not [string]::IsNullOrEmpty($content)) {
        try { $json = $content | ConvertFrom-Json } catch { $json = $null }
    }
    $out = New-Object psobject
    Add-Member -InputObject $out -MemberType NoteProperty -Name Status -Value $status
    Add-Member -InputObject $out -MemberType NoteProperty -Name Content -Value $content
    Add-Member -InputObject $out -MemberType NoteProperty -Name Json -Value $json
    return $out
}

function Get-Status {
    return Invoke-Pet -Method "GET" -Path "/v1/status" -NoAuth
}

function Wait-Status([int]$timeoutMs) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        $r = Get-Status
        if ($r.Status -eq 200 -and $null -ne $r.Json) { return $r }
        Start-Sleep -Milliseconds 100
    }
    return $null
}

function Update-Events {
    $r = Invoke-Pet -Method "GET" -Path ("/v1/events?after=" + $script:cursor) -TokenValue $script:token
    if ($r.Status -ne 200 -or $null -eq $r.Json) { return $false }
    if ($r.Json.cursorReset -eq $true) {
        $script:events.Clear()
        $script:cursor = 0
        return $false
    }
    foreach ($e in @($r.Json.events)) {
        [void]$script:events.Add($e)
        $id = [long]$e.id
        if ($id -gt $script:cursor) { $script:cursor = $id }
    }
    return $true
}

function Wait-MsgType([string]$messageId, [string]$type, [int]$timeoutMs) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        [void](Update-Events)
        $hit = @($script:events | Where-Object { $_.messageId -eq $messageId -and $_.type -eq $type })
        if ($hit.Count -gt 0) { return $hit[0] }
        Start-Sleep -Milliseconds 50
    }
    return $null
}

function Wait-MsgAny([string]$messageId, [string[]]$types, [int]$timeoutMs) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        [void](Update-Events)
        foreach ($type in $types) {
            $hit = @($script:events | Where-Object { $_.messageId -eq $messageId -and $_.type -eq $type })
            if ($hit.Count -gt 0) { return $hit[0] }
        }
        Start-Sleep -Milliseconds 50
    }
    return $null
}

function Wait-StreamEvent([string]$streamId, [string]$type, [int]$timeoutMs) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        [void](Update-Events)
        $hit = @($script:events | Where-Object { $_.streamId -eq $streamId -and $_.type -eq $type })
        if ($hit.Count -gt 0) { return $hit[0] }
        Start-Sleep -Milliseconds 50
    }
    return $null
}

function Get-MsgEvents([string]$messageId) {
    return @($script:events | Where-Object { $_.messageId -eq $messageId })
}

function Send-Message([hashtable]$fields) {
    $json = $fields | ConvertTo-Json -Compress -Depth 5
    $sentAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    $resp = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body $json -TokenValue $script:token
    $out = New-Object psobject
    Add-Member -InputObject $out -MemberType NoteProperty -Name SentAt -Value $sentAt
    Add-Member -InputObject $out -MemberType NoteProperty -Name Response -Value $resp
    return $out
}

function Control([string]$action, [string]$extraJson = "") {
    $body = '{' + '"action":"' + $action + '"' + $extraJson + '}'
    return Invoke-Pet -Method "POST" -Path "/v1/control" -Body $body -TokenValue $script:token
}

function State-Of([string]$field) {
    $st = Get-Status
    if ($null -eq $st.Json) { return $null }
    return $st.Json.state.$field
}

function Wait-State([string]$field, [object]$expected, [int]$timeoutMs) {
    $deadline = [DateTime]::UtcNow.AddMilliseconds($timeoutMs)
    while ([DateTime]::UtcNow -lt $deadline) {
        $value = State-Of $field
        if ($null -ne $value -and $value -eq $expected) { return $true }
        Start-Sleep -Milliseconds 50
    }
    return $false
}

function Start-PetProcess([string]$exePath, [string]$argumentLine) {
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $exePath
    $psi.Arguments = $argumentLine
    $psi.WorkingDirectory = $script:root
    $psi.UseShellExecute = $false
    $psi.CreateNoWindow = $true
    return [System.Diagnostics.Process]::Start($psi)
}

function Stop-PetProcess {
    if ($null -ne $script:proc) {
        try {
            if (-not $script:proc.HasExited) {
                $script:proc.WaitForExit(4000) | Out-Null
            }
        } catch {
        }
        try {
            if (-not $script:proc.HasExited) { Stop-Process -Id $script:proc.Id -Force -ErrorAction SilentlyContinue }
        } catch {
        }
    }
}

Write-Banner "肥鱼桌宠 自检 selftest"
Write-Info ("exe      : " + $script:exe)
Write-Info ("port     : " + $script:port)
Write-Info ("profile  : " + $Profile)
Write-Info ("data dir : " + $script:dataDir)

Write-Banner "1. 预检与启动"

if (-not (Test-Path $script:exe)) {
    Check "dist/Pet.exe 存在" $false ("缺少构建产物，请先运行 build.ps1: " + $script:exe)
    Write-Host "RESULT: FAIL"
    exit 1
}
Check "dist/Pet.exe 存在" $true ("" + (Get-Item $script:exe).Length + " bytes")

try {
    if (Test-Path $script:dataDir) { Remove-Item $script:dataDir -Recurse -Force }
    New-Item -ItemType Directory -Force -Path $script:dataDir | Out-Null
    Check "自检数据目录可写" $true $script:dataDir
} catch {
    Check "自检数据目录可写" $false ($_.Exception.Message)
    Write-Host "RESULT: FAIL"
    exit 1
}

if (-not $RunFromOriginal) {
    $copyDir = Join-Path $env:TEMP ("dsh-standalone-pet-selftest-" + $script:port)
    try {
        New-Item -ItemType Directory -Force -Path $copyDir | Out-Null
        $copyExe = Join-Path $copyDir "Pet.exe"
        Copy-Item -Path $script:exe -Destination $copyExe -Force
        $script:runExe = $copyExe
        Check "自检运行副本" $true $copyExe
    } catch {
        Write-Info ("复制到临时目录失败，改为原地运行: " + $_.Exception.Message)
        $script:runExe = $script:exe
    }
}

$portFree = $true
try {
    $probeListener = New-Object System.Net.Sockets.TcpListener([System.Net.IPAddress]::Loopback, $script:port)
    $probeListener.Start()
    $probeListener.Stop()
} catch {
    $portFree = $false
}
Check ("端口 " + $script:port + " 空闲") $portFree $(if ($portFree) { "127.0.0.1" } else { "端口被占用，请使用 -Port 指定其他端口" })
if (-not $portFree) {
    Write-Host "RESULT: FAIL"
    exit 1
}

$launchArgs = "--profile " + $Profile + " --port " + $script:port + " --data-dir """ + $script:dataDir + """ --quiet"
$launchWatch = [System.Diagnostics.Stopwatch]::StartNew()
try {
    $script:proc = Start-PetProcess -exePath $script:runExe -argumentLine $launchArgs
} catch {
    Check "启动进程" $false ($_.Exception.Message)
    Write-Host "RESULT: FAIL"
    exit 1
}
$statusResp = Wait-Status $StartupTimeoutMs
$startupMs = $launchWatch.ElapsedMilliseconds
Check "启动并响应 /v1/status" ($null -ne $statusResp) ("pid=" + $script:proc.Id + " " + $startupMs + " ms")
if ($null -eq $statusResp) {
    if (Test-Path $script:logPath) {
        Write-Host "--- log tail ---"
        Get-Content $script:logPath -Tail 30
    }
    Stop-PetProcess
    Write-Host "RESULT: FAIL"
    exit 1
}

$status = $statusResp.Json
Check "/v1/status ready" ($status.instance.readyAt -gt 0) ("startedAt=" + $status.instance.startedAt + " readyAt=" + $status.instance.readyAt)
$internalReadyMs = [long]$status.instance.readyAt - [long]$status.instance.startedAt
Write-Info ("内部启动耗时: " + $internalReadyMs + " ms")

Check "协议版本 v1" ([int]$status.protocol.version -eq 1) ("version=" + $status.protocol.version + " name=" + $status.protocol.name)
Check "只监听 127.0.0.1" ("127.0.0.1" -eq [string]$status.server.address) ("address=" + $status.server.address + " port=" + $status.server.port)
Check "令牌校验开启" ($status.server.authRequired -eq $true) ("authRequired=" + $status.server.authRequired)
Check "状态可读" ($null -ne $status.state) ("visible=" + $status.state.visible + " muted=" + $status.state.muted + " engine=" + $status.state.speechEngine)

$configPath = Join-Path $script:dataDir "config.json"
for ($i = 0; $i -lt 50; $i++) {
    if (Test-Path $configPath) { break }
    Start-Sleep -Milliseconds 100
}
$configOk = Test-Path $configPath
Check "配置文件已生成" $configOk $configPath
if ($configOk) {
    try {
        $configJson = Get-Content $configPath -Raw -Encoding UTF8 | ConvertFrom-Json
        $script:token = [string]$configJson.token
    } catch {
        $script:token = ""
    }
}
Check "配对令牌长度 48" ($script:token.Length -eq 48) ("len=" + $script:token.Length)

[void](Update-Events)
$noAuthEvents = Invoke-Pet -Method "GET" -Path "/v1/events?after=0" -NoAuth
Check "无令牌请求拒绝" ($noAuthEvents.Status -eq 401) ("status=" + $noAuthEvents.Status + " error=" + $noAuthEvents.Json.error)
$badAuthMessages = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body "{}" -TokenValue "deadbeef" 
Check "错误令牌拒绝" ($badAuthMessages.Status -eq 401) ("status=" + $badAuthMessages.Status)

$speechAvailable = $false
if ($null -ne $status.state.speechAvailable) { $speechAvailable = [bool]$status.state.speechAvailable }
$speechEngine = [string]$status.state.speechEngine
$speechVoice = [string]$status.state.speechVoice
$speechError = [string]$status.state.speechLastError
Write-Info ("语音引擎: " + $speechEngine + " available=" + $speechAvailable + " voice=" + $speechVoice + " error=" + $speechError)

$installedVoices = @()
$voiceProbeOk = $false
try {
    Add-Type -AssemblyName System.Speech
    $voiceProbe = New-Object System.Speech.Synthesis.SpeechSynthesizer
    foreach ($voice in $voiceProbe.GetInstalledVoices()) {
        if ($null -ne $voice -and $voice.Enabled -and $null -ne $voice.VoiceInfo) {
            $installedVoices += [string]$voice.VoiceInfo.Name
        }
    }
    $voiceProbe.Dispose()
    $voiceProbeOk = $true
} catch {
    $voiceProbeOk = $false
}
$expectSpeech = ($voiceProbeOk -and $installedVoices.Count -gt 0)
if ($installedVoices.Count -gt 0) {
    Write-Info ("系统语音: " + ($installedVoices -join ", "))
} else {
    Write-Info "系统语音: （未检测到）"
}
if ($voiceProbeOk) {
    Check "SAPI 可用性与系统语音一致" ($speechAvailable -eq $expectSpeech) ("expect=" + $expectSpeech + " actual=" + $speechAvailable)
}
if ($expectSpeech -and $speechAvailable) {
    Check "语音名为已安装音色" ($installedVoices -contains $speechVoice) ("voice=" + $speechVoice)
}

$secondArgs = $launchArgs
$second = Start-PetProcess -exePath $script:runExe -argumentLine $secondArgs
$secondExited = $second.WaitForExit(6000)
Check "单实例：第二个进程立即退出" ($secondExited -and $second.ExitCode -eq 0) ("exited=" + $secondExited + " code=" + $(if ($secondExited) { $second.ExitCode } else { "n/a" }))
if (-not $secondExited) { try { Stop-Process -Id $second.Id -Force } catch { } }
$afterSecond = Get-Status
Check "单实例：首进程仍在线" ($afterSecond.Status -eq 200) ("status=" + $afterSecond.Status)

Write-Banner "2. 短消息（默认语音引擎，首屏/首音）"

$msg1Text = "盯屏已连接，我在这儿呢。"
$m1 = Send-Message @{ messageId = "msg-1"; streamId = "selftest"; generation = 1; kind = "test"; priority = 60; text = $msg1Text; speak = $true; emotion = "happy" }
Check "msg1 接收" ($m1.Response.Status -eq 200 -and $m1.Response.Json.accepted -eq $true) ("status=" + $m1.Response.Status + " " + $m1.Response.Content)
Check "msg1 单段" ([int]$m1.Response.Json.segments -eq 1) ("segments=" + $m1.Response.Json.segments)

$shown1 = Wait-MsgType "msg-1" "bubbleShown" 6000
$firstShowMs = -1
$appFirstShowMs = -1
if ($null -ne $shown1) {
    $firstShowMs = [long]$shown1.ts - [long]$m1.SentAt
    if ($null -ne $shown1.latencyMs) { $appFirstShowMs = [long]$shown1.latencyMs }
}
Check "msg1 气泡可见事件" ($null -ne $shown1) ("firstShow=" + $firstShowMs + " ms")
Check "msg1 显示文本正确" ($null -ne $shown1 -and [string]$shown1.text -eq $msg1Text) ("text=" + $(if ($null -ne $shown1) { $shown1.text } else { "" }))

$firstSpeechMs = -1
$speech1Type = ""
$speech1 = $null
if ($expectSpeech) {
    $speech1 = Wait-MsgType "msg-1" "speechStarted" 12000
} else {
    $speech1 = Wait-MsgAny "msg-1" @("speechSkipped", "speechFailed") 6000
}
if ($null -ne $speech1) {
    $speech1Type = [string]$speech1.type
    if ($speech1Type -eq "speechStarted") { $firstSpeechMs = [long]$speech1.ts - [long]$m1.SentAt }
}
if ($expectSpeech) {
    Check "msg1 语音开始 speechStarted" ($speech1Type -eq "speechStarted") ("voice=" + $speechVoice + " firstSpeech=" + $firstSpeechMs + " ms")
    $ended1 = Wait-MsgType "msg-1" "speechEnded" 20000
    Check "msg1 语音结束 speechEnded" ($null -ne $ended1) ("duration=" + $(if ($null -ne $ended1) { $ended1.durationMs } else { "-" }) + " ms")
} else {
    Check "msg1 语音降级（无可用语音）" ($null -ne $speech1 -and @("speechSkipped", "speechFailed") -contains $speech1Type) ("type=" + $speech1Type + " reason=" + $(if ($null -ne $speech1) { $speech1.reason } else { "" }))
}
$done1 = Wait-MsgType "msg-1" "completed" 12000
Check "msg1 播报完成" ($null -ne $done1) ("duration=" + $(if ($null -ne $done1) { $done1.durationMs } else { "-" }) + " ms")

$m1dup = Send-Message @{ messageId = "msg-1"; streamId = "selftest"; generation = 1; kind = "test"; priority = 60; text = $msg1Text; speak = $true; emotion = "happy" }
Check "同 ID 同内容幂等" ($m1dup.Response.Status -eq 200 -and $m1dup.Response.Json.duplicate -eq $true) ("duplicate=" + $m1dup.Response.Json.duplicate)
$m1conflict = Send-Message @{ messageId = "msg-1"; streamId = "selftest"; generation = 1; kind = "test"; text = "完全不同的内容"; speak = $false }
Check "同 ID 异内容拒绝" ($m1conflict.Response.Status -eq 409 -and $m1conflict.Response.Json.error -eq "duplicate-conflict") ("status=" + $m1conflict.Response.Status + " error=" + $m1conflict.Response.Json.error)
[void](Update-Events)
$shown1Count = @($script:events | Where-Object { $_.messageId -eq "msg-1" -and $_.type -eq "bubbleShown" }).Count
Check "重复提交不重复显示" ($shown1Count -eq 1) ("bubbleShown count=" + $shown1Count)

Write-Banner "2b. 真实语音：静音仍显示气泡"

if ($expectSpeech -and $speechAvailable) {
    $muteControl = Control "mute"
    Check "静音开关" ($muteControl.Status -eq 200 -and $muteControl.Json.state.muted -eq $true) ("muted=" + $muteControl.Json.state.muted)
    $msgMuteText = "静音时只显示气泡，不朗读这句话。"
    $mMute = Send-Message @{ messageId = "msg-mute"; streamId = "selftest"; generation = 1; kind = "test"; text = $msgMuteText; speak = $true }
    $shownMute = Wait-MsgType "msg-mute" "bubbleShown" 6000
    Check "静音时气泡照常显示" ($null -ne $shownMute -and [string]$shownMute.text -eq $msgMuteText) ("accept=" + $mMute.Response.Status)
    $skippedMute = Wait-MsgType "msg-mute" "speechSkipped" 6000
    Check "静音时跳过语音(muted)" ($null -ne $skippedMute -and [string]$skippedMute.reason -eq "muted") ("reason=" + $(if ($null -ne $skippedMute) { $skippedMute.reason } else { "" }))
    [void](Update-Events)
    $startedMute = @($script:events | Where-Object { $_.messageId -eq "msg-mute" -and $_.type -eq "speechStarted" }).Count
    Check "静音时没有 speechStarted" ($startedMute -eq 0) ("speechStarted=" + $startedMute)
    $doneMute = Wait-MsgType "msg-mute" "completed" 15000
    Check "静音消息完成" ($null -ne $doneMute) ("duration=" + $(if ($null -ne $doneMute) { $doneMute.durationMs } else { "-" }) + " ms")
    $unmuteControl = Control "unmute"
    Check "恢复非静音" ($unmuteControl.Status -eq 200 -and $unmuteControl.Json.state.muted -eq $false) ("muted=" + $unmuteControl.Json.state.muted)
    $msgResumeText = "解除静音后重新开始朗读。"
    $mResume = Send-Message @{ messageId = "msg-resume"; streamId = "selftest"; generation = 1; kind = "test"; text = $msgResumeText; speak = $true }
    $resumeStart = Wait-MsgType "msg-resume" "speechStarted" 10000
    Check "解除静音后恢复朗读" ($null -ne $resumeStart) ("firstSpeech=" + $(if ($null -ne $resumeStart) { [long]$resumeStart.ts - [long]$mResume.SentAt } else { -1 }) + " ms")
    $doneResume = Wait-MsgType "msg-resume" "completed" 15000
    Check "恢复朗读消息完成" ($null -ne $doneResume) ("duration=" + $(if ($null -ne $doneResume) { $doneResume.durationMs } else { "-" }) + " ms")
} else {
    Write-Info "系统无可用 SAPI 语音，跳过真实语音静音检查（降级路径已在第 2 节验证）"
}

Write-Banner "3. 两句消息（分段与顺序）"

$msg2Text = "第一句先说给你听，数字 2026 和英文 word 都要完整。第二句跟上来，看看分段是不是按句子走。"
$m2 = Send-Message @{ messageId = "msg-2"; streamId = "selftest"; generation = 1; kind = "comment"; text = $msg2Text; speak = $false }
Check "msg2 接收" ($m2.Response.Status -eq 200 -and $m2.Response.Json.accepted -eq $true) ("status=" + $m2.Response.Status + " segments=" + $m2.Response.Json.segments)
Check "msg2 分为 2 段" ([int]$m2.Response.Json.segments -eq 2) ("segments=" + $m2.Response.Json.segments + " visible=" + $m2.Response.Json.visibleChars)
$done2 = Wait-MsgType "msg-2" "completed" 20000
Check "msg2 播报完成" ($null -ne $done2) ("duration=" + $(if ($null -ne $done2) { $done2.durationMs } else { "-" }) + " ms")
$shown2 = @(Get-MsgEvents "msg-2" | Where-Object { $_.type -eq "bubbleShown" })
$order2 = $true
for ($i = 0; $i -lt $shown2.Count; $i++) {
    if ([int]$shown2[$i].segmentIndex -ne $i) { $order2 = $false }
}
Check "msg2 两段依次显示" ($shown2.Count -eq 2 -and $order2) ("count=" + $shown2.Count + " order=" + $order2)
$joined2 = ""
foreach ($e in $shown2) { $joined2 = $joined2 + [string]$e.text }
Check "分段拼接完整还原" ($joined2 -eq $msg2Text) ("joinedLen=" + $joined2.Length + " sourceLen=" + $msg2Text.Length)

Write-Banner "4. 长文本（截断与预算）"

$msg3Text = "第一段用来测试长文本分段的边界情况，桌宠需要按照中文句号把内容拆成多个气泡依次显示。第二段继续补充一些描述，确保整条消息的可见字符数明显超过一百二十个字符的显示预算。第三段加入英文 token 和数字 2026，检查中英混排时不会把单词拆坏。第四段是一些额外的尾巴内容，用来说明截断时会加上省略号标记。第五段通常不会显示出来，因为它已经超出预算了。"
$m3 = Send-Message @{ messageId = "msg-3"; streamId = "selftest"; generation = 1; kind = "comment"; text = $msg3Text; speak = $false; emotion = "curious" }
$segments3 = [int]$m3.Response.Json.segments
Check "msg3 接收" ($m3.Response.Status -eq 200 -and $m3.Response.Json.accepted -eq $true) ("status=" + $m3.Response.Status + " segments=" + $segments3)
Check "msg3 触发截断" ($m3.Response.Json.truncated -eq $true) ("truncated=" + $m3.Response.Json.truncated + " original=" + $m3.Response.Json.originalChars)
Check "msg3 显示预算内" ([int]$m3.Response.Json.visibleChars -le 120) ("visibleChars=" + $m3.Response.Json.visibleChars)
Check "msg3 至少 3 段" ($segments3 -ge 3) ("segments=" + $segments3)
$done3 = Wait-MsgType "msg-3" "completed" 40000
Check "msg3 播报完成" ($null -ne $done3) ("duration=" + $(if ($null -ne $done3) { $done3.durationMs } else { "-" }) + " ms")
$shown3 = @(Get-MsgEvents "msg-3" | Where-Object { $_.type -eq "bubbleShown" })
$order3 = $true
$chars3 = 0
for ($i = 0; $i -lt $shown3.Count; $i++) {
    if ([int]$shown3[$i].segmentIndex -ne $i) { $order3 = $false }
    $chars3 = $chars3 + [int]$shown3[$i].chars
}
Check "msg3 事件段数与接收一致" ($shown3.Count -eq $segments3 -and $order3) ("events=" + $shown3.Count + " accept=" + $segments3 + " order=" + $order3)
$tail3 = ""
if ($shown3.Count -gt 0) { $tail3 = [string]$shown3[$shown3.Count - 1].text }
Check "msg3 末尾有截断标记" ($tail3.EndsWith([string][char]0x2026)) ("tail=" + $tail3)
Check "msg3 事件字符总量不超预算" ($chars3 -le 120) ("eventChars=" + $chars3)

Write-Banner "5. 事件游标与顺序"

Check "存在 bubbleHidden 事件" (@($script:events | Where-Object { $_.type -eq "bubbleHidden" }).Count -gt 0) ("count=" + @($script:events | Where-Object { $_.type -eq "bubbleHidden" }).Count)
$ids = @($script:events | ForEach-Object { [long]$_.id })
$monotonic = $true
for ($i = 1; $i -lt $ids.Count; $i++) {
    if ($ids[$i] -le $ids[$i - 1]) { $monotonic = $false }
}
Check "事件序号单调递增" $monotonic ("count=" + $ids.Count + " last=" + $script:cursor)
$emptyCursor = Invoke-Pet -Method "GET" -Path ("/v1/events?after=" + $script:cursor) -TokenValue $script:token
Check "游标幂等（无新事件）" ($emptyCursor.Status -eq 200 -and [int]$emptyCursor.Json.count -eq 0) ("count=" + $emptyCursor.Json.count + " next=" + $emptyCursor.Json.next)

Write-Banner "6. 云语音桩与静音"

$cloudSwitch = Control "speech" ', "engine":"cloud", "cloudMode":"stub", "cloudTimeoutMs":1200, "cloudStubDelayMs":100'
Check "切换到云语音桩" ($cloudSwitch.Status -eq 200 -and $cloudSwitch.Json.ok -eq $true -and $cloudSwitch.Json.state.speechEngine -eq "cloud") ("engine=" + $cloudSwitch.Json.state.speechEngine)
$cloudAvailable = $false
for ($i = 0; $i -lt 40; $i++) {
    $cloudStatus = Get-Status
    if ($null -ne $cloudStatus.Json -and $cloudStatus.Json.state.speechAvailable -eq $true) {
        $cloudAvailable = $true
        break
    }
    Start-Sleep -Milliseconds 100
}
Check "云桩引擎可用" ($cloudAvailable -eq $true) ("available=" + $cloudAvailable)

$msg4Text = "语音链路测试，这段应该触发合成事件。"
$m4 = Send-Message @{ messageId = "msg-4"; streamId = "selftest"; generation = 1; kind = "test"; text = $msg4Text; speak = $true; emotion = "calm" }
$shown4 = Wait-MsgType "msg-4" "bubbleShown" 5000
Check "msg4 气泡显示" ($null -ne $shown4) ("accept=" + $m4.Response.Status)
$speech4 = Wait-MsgType "msg-4" "speechStarted" 5000
$cloudFirstSpeechMs = -1
if ($null -ne $speech4) { $cloudFirstSpeechMs = [long]$speech4.ts - [long]$m4.SentAt }
Check "云桩语音开始事件" ($null -ne $speech4) ("firstSpeech=" + $cloudFirstSpeechMs + " ms")
$speechEnd4 = Wait-MsgType "msg-4" "speechEnded" 8000
Check "云桩语音结束事件" ($null -ne $speechEnd4) ("duration=" + $(if ($null -ne $speechEnd4) { $speechEnd4.durationMs } else { "-" }) + " ms")
$done4 = Wait-MsgType "msg-4" "completed" 8000
Check "msg4 播报完成" ($null -ne $done4) ("duration=" + $(if ($null -ne $done4) { $done4.durationMs } else { "-" }) + " ms")

$timeoutSwitch = Control "speech" ', "engine":"cloud", "cloudMode":"stub", "cloudTimeoutMs":300, "cloudStubDelayMs":2000'
Check "切换云桩超时模式" ($timeoutSwitch.Status -eq 200 -and $timeoutSwitch.Json.state.speechEngine -eq "cloud") ("engine=" + $timeoutSwitch.Json.state.speechEngine)
$msgTText = "云语音超时应该降级为纯文本气泡。"
$mT = Send-Message @{ messageId = "msg-cloud-timeout"; streamId = "selftest"; generation = 1; kind = "test"; text = $msgTText; speak = $true }
$shownT = Wait-MsgType "msg-cloud-timeout" "bubbleShown" 5000
$showTMs = -1
if ($null -ne $shownT) { $showTMs = [long]$shownT.ts - [long]$mT.SentAt }
Check "超时前气泡先显示" ($null -ne $shownT -and $showTMs -le 1000) ("firstShow=" + $showTMs + " ms")
$failedT = Wait-MsgType "msg-cloud-timeout" "speechFailed" 6000
Check "云语音超时降级" ($null -ne $failedT -and [string]$failedT.reason -eq "cloud-timeout") ("reason=" + $(if ($null -ne $failedT) { $failedT.reason } else { "" }))
$doneT = Wait-MsgType "msg-cloud-timeout" "completed" 15000
Check "超时消息仍完成" ($null -ne $doneT) ("duration=" + $(if ($null -ne $doneT) { $doneT.durationMs } else { "-" }) + " ms")
$restoreSapi = Control "speech" ', "engine":"sapi"'
Check "恢复默认语音引擎" ($restoreSapi.Status -eq 200 -and $restoreSapi.Json.state.speechEngine -eq "sapi") ("engine=" + $restoreSapi.Json.state.speechEngine)

Write-Banner "7. 跳过当前播报"

$msg6Text = "这一段会先显示出来，然后立刻被跳过操作清除，后面的分段不应该再弹出来，这是跳过测试的关键。"
$m6 = Send-Message @{ messageId = "msg-6"; streamId = "selftest"; generation = 1; kind = "comment"; text = $msg6Text; speak = $false }
$shown6 = Wait-MsgType "msg-6" "bubbleShown" 6000
Check "msg6 第一段显示" ($null -ne $shown6) ("accept=" + $m6.Response.Status + " segments=" + $m6.Response.Json.segments)
$skipSentAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
$skipResp = Control "skip"
$skipEvent = Wait-MsgType "msg-6" "dropped" 3000
$skipLatency = -1
if ($null -ne $skipEvent) { $skipLatency = [long]$skipEvent.ts - $skipSentAt }
Check "跳过产生 dropped(skip)" ($null -ne $skipEvent -and [string]$skipEvent.reason -eq "skip") ("latency=" + $skipLatency + " ms")
Start-Sleep -Milliseconds 900
[void](Update-Events)
$shown6All = @($script:events | Where-Object { $_.messageId -eq "msg-6" -and $_.type -eq "bubbleShown" })
Check "跳过后不再显示新分段" ($shown6All.Count -eq 1) ("bubbleShown=" + $shown6All.Count + " acceptSegments=" + $m6.Response.Json.segments)
$hidden6 = @($script:events | Where-Object { $_.messageId -eq "msg-6" -and $_.type -eq "bubbleHidden" }).Count
Check "跳过隐藏当前气泡" ($hidden6 -ge 1) ("bubbleHidden=" + $hidden6)

if ($expectSpeech -and $speechAvailable) {
    $msgSkipSpeechText = "跳过测试：这段会真正开始朗读，然后在播放过程中被跳过，后半段不应继续念出来。"
    $mSkipSpeech = Send-Message @{ messageId = "msg-speech-skip"; streamId = "selftest"; generation = 1; kind = "comment"; text = $msgSkipSpeechText; speak = $true }
    $shownSkipSpeech = Wait-MsgType "msg-speech-skip" "bubbleShown" 6000
    $startedSkipSpeech = Wait-MsgType "msg-speech-skip" "speechStarted" 10000
    Check "真实语音已开始(跳过前)" ($null -ne $startedSkipSpeech) ("accept=" + $mSkipSpeech.Response.Status)
    $stopSentAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    [void](Control "skip")
    $stopped = Wait-MsgType "msg-speech-skip" "dropped" 3000
    $stopLatency = -1
    if ($null -ne $stopped) { $stopLatency = [long]$stopped.ts - [long]$stopSentAt }
    Check "跳过正在播放的消息" ($null -ne $stopped -and [string]$stopped.reason -eq "skip") ("latency=" + $stopLatency + " ms")
    [void](Update-Events)
    $endedSkipSpeech = @($script:events | Where-Object { $_.messageId -eq "msg-speech-skip" -and $_.type -eq "speechEnded" -and $_.reason -eq "skip" }).Count
    Check "跳过立即停止语音" ($endedSkipSpeech -ge 1) ("speechEnded(skip)=" + $endedSkipSpeech)
}

Write-Banner "8. 代次与租约"

$genText = "代次测试用的长文本，需要保证第一段会显示出来，然后被新代次取消掉，剩余分段不得再弹出。"
$genState1 = Invoke-Pet -Method "POST" -Path "/v1/streams/gen-test/state" -Body '{"generation":1,"seq":1,"leaseMs":5000}' -TokenValue $script:token
Check "流状态接入" ($genState1.Status -eq 200 -and $genState1.Json.ok -eq $true) ("status=" + $genState1.Status + " gen=" + $genState1.Json.generation)
$m7 = Send-Message @{ messageId = "msg-7"; streamId = "gen-test"; generation = 1; kind = "comment"; text = $genText; speak = $false }
$shown7 = Wait-MsgType "msg-7" "bubbleShown" 6000
Check "msg7 显示" ($null -ne $shown7) ("accept=" + $m7.Response.Status)
$genState2 = Invoke-Pet -Method "POST" -Path "/v1/streams/gen-test/state" -Body '{"generation":2,"seq":2,"leaseMs":5000}' -TokenValue $script:token
Check "升代返回丢弃数" ($genState2.Status -eq 200 -and [int]$genState2.Json.droppedMessages -ge 0) ("dropped=" + $genState2.Json.droppedMessages)
$drop7 = Wait-MsgType "msg-7" "dropped" 3000
Check "旧代消息被取消" ($null -ne $drop7 -and [string]$drop7.reason -eq "generation-changed") ("reason=" + $(if ($null -ne $drop7) { $drop7.reason } else { "" }))
$stale = Send-Message @{ messageId = "msg-8"; streamId = "gen-test"; generation = 1; kind = "comment"; text = "旧代消息"; speak = $false }
Check "旧代消息拒收" ($stale.Response.Status -eq 409 -and $stale.Response.Json.error -eq "stale-generation") ("status=" + $stale.Response.Status + " error=" + $stale.Response.Json.error)
$m9 = Send-Message @{ messageId = "msg-9"; streamId = "gen-test"; generation = 2; kind = "comment"; text = "新代消息可以正常显示。"; speak = $false }
Check "新代消息接收" ($m9.Response.Status -eq 200 -and $m9.Response.Json.accepted -eq $true) ("status=" + $m9.Response.Status)
$done9 = Wait-MsgType "msg-9" "completed" 12000
Check "新代消息完成" ($null -ne $done9) ("duration=" + $(if ($null -ne $done9) { $done9.durationMs } else { "-" }) + " ms")
$staleSeq = Invoke-Pet -Method "POST" -Path "/v1/streams/gen-test/state" -Body '{"generation":2,"seq":2}' -TokenValue $script:token
Check "落后 seq 拒绝" ($staleSeq.Status -eq 409 -and $staleSeq.Json.error -eq "stale-seq") ("status=" + $staleSeq.Status + " error=" + $staleSeq.Json.error)

$leaseState = Invoke-Pet -Method "POST" -Path "/v1/streams/lease-test/state" -Body '{"generation":5,"seq":1,"leaseMs":400}' -TokenValue $script:token
Check "租约流接入" ($leaseState.Status -eq 200 -and $leaseState.Json.ok -eq $true) ("leaseMs=400")
$m10 = Send-Message @{ messageId = "msg-10"; streamId = "lease-test"; generation = 5; kind = "comment"; text = $genText; speak = $false }
$shown10 = Wait-MsgType "msg-10" "bubbleShown" 6000
Check "msg10 显示" ($null -ne $shown10) ("accept=" + $m10.Response.Status)
$drop10 = Wait-MsgType "msg-10" "dropped" 4000
Check "租约过期取消播放" ($null -ne $drop10 -and [string]$drop10.reason -eq "lease-expired") ("reason=" + $(if ($null -ne $drop10) { $drop10.reason } else { "" }))
$leaseEvent = Wait-StreamEvent "lease-test" "leaseExpired" 3000
Check "租约过期事件" ($null -ne $leaseEvent) ("reason=" + $(if ($null -ne $leaseEvent) { $leaseEvent.reason } else { "" }))
$staleLease = Send-Message @{ messageId = "msg-11"; streamId = "lease-test"; generation = 5; kind = "comment"; text = "过期代次"; speak = $false }
Check "过期代次拒收" ($staleLease.Response.Status -eq 409) ("status=" + $staleLease.Response.Status)
$renew = Invoke-Pet -Method "POST" -Path "/v1/streams/lease-test/state" -Body '{"generation":6,"seq":2,"leaseMs":0}' -TokenValue $script:token
Check "重新握手新代次" ($renew.Status -eq 200 -and $renew.Json.ok -eq $true) ("gen=" + $renew.Json.generation)
$m12 = Send-Message @{ messageId = "msg-12"; streamId = "lease-test"; generation = 6; kind = "comment"; text = "重新握手后的消息。"; speak = $false }
$done12 = Wait-MsgType "msg-12" "completed" 12000
Check "新代次消息完成" ($null -ne $done12 -and $m12.Response.Status -eq 200) ("status=" + $m12.Response.Status)

$cancelState = Invoke-Pet -Method "POST" -Path "/v1/streams/cancel-test/state" -Body '{"generation":1,"seq":1,"leaseMs":5000}' -TokenValue $script:token
$m13 = Send-Message @{ messageId = "msg-13"; streamId = "cancel-test"; generation = 1; kind = "comment"; text = $genText; speak = $false }
$shown13 = Wait-MsgType "msg-13" "bubbleShown" 6000
Check "msg13 显示" ($null -ne $shown13) ("accept=" + $m13.Response.Status)
$cancelResp = Invoke-Pet -Method "POST" -Path "/v1/streams/cancel-test/state" -Body '{"generation":1,"seq":2,"cancelled":true}' -TokenValue $script:token
Check "显式取消返回" ($cancelResp.Status -eq 200 -and $cancelResp.Json.ok -eq $true) ("cancelledUpTo=" + $cancelResp.Json.cancelledUpTo)
$drop13 = Wait-MsgType "msg-13" "dropped" 3000
Check "取消后停止播放" ($null -ne $drop13 -and [string]$drop13.reason -eq "stream-cancelled") ("reason=" + $(if ($null -ne $drop13) { $drop13.reason } else { "" }))
$cancelledMsg = Send-Message @{ messageId = "msg-14"; streamId = "cancel-test"; generation = 1; kind = "comment"; text = "取消代次的消息"; speak = $false }
Check "取消代次消息拒收" ($cancelledMsg.Response.Status -eq 409) ("status=" + $cancelledMsg.Response.Status)

Write-Banner "9. 输入校验"

$badJson = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body "not-json" -TokenValue $script:token
Check "非法 JSON 拒绝" ($badJson.Status -eq 400 -and $badJson.Json.error -eq "invalid-json") ("status=" + $badJson.Status + " error=" + $badJson.Json.error)
$tooLong = "A" * 500
$tooLongResp = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body ('{"messageId":"msg-long","streamId":"selftest","generation":1,"text":"' + $tooLong + '"}') -TokenValue $script:token
Check "超长文本拒绝" ($tooLongResp.Status -eq 413 -and $tooLongResp.Json.error -eq "text-too-long") ("status=" + $tooLongResp.Status + " error=" + $tooLongResp.Json.error)
$badType = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body '{"messageId":"msg-badtype","streamId":"selftest","generation":1,"text":"x","priority":"high"}' -TokenValue $script:token
Check "字段类型错误拒绝" ($badType.Status -eq 400 -and $badType.Json.error -eq "invalid-priority") ("status=" + $badType.Status + " error=" + $badType.Json.error)
$badKind = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body '{"messageId":"msg-badkind","streamId":"selftest","generation":1,"text":"x","kind":"bogus"}' -TokenValue $script:token
Check "未知 kind 拒绝" ($badKind.Status -eq 400 -and $badKind.Json.error -eq "invalid-kind") ("status=" + $badKind.Status + " error=" + $badKind.Json.error)
$expiredAt = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - 5000
$expired = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body ('{"messageId":"msg-expired","streamId":"selftest","generation":1,"text":"过期消息","expiresAt":' + $expiredAt + '}') -TokenValue $script:token
Check "过期消息拒绝" ($expired.Status -eq 410 -and $expired.Json.error -eq "expired") ("status=" + $expired.Status + " error=" + $expired.Json.error)
$notFound = Invoke-Pet -Method "GET" -Path "/v1/nope" -TokenValue $script:token
Check "未知路由 404" ($notFound.Status -eq 404) ("status=" + $notFound.Status)
$badAction = Control "dance"
Check "未知控制动作拒绝" ($badAction.Status -eq 400 -and (@("invalid-action", "unknown-action") -contains [string]$badAction.Json.error)) ("status=" + $badAction.Status + " error=" + $badAction.Json.error)
$bigBody = '{"messageId":"msg-big","streamId":"selftest","generation":1,"text":"' + ("B" * 40000) + '"}'
$bigResp = Invoke-Pet -Method "POST" -Path "/v1/messages" -Body $bigBody -TokenValue $script:token
Check "超大请求体拒绝" ($bigResp.Status -eq 413 -and $bigResp.Json.error -eq "body-too-large") ("status=" + $bigResp.Status + " error=" + $bigResp.Json.error)

Write-Banner "10. 显示/穿透/移动模式控制"

$hide = Control "hide"
Check "隐藏控制" ($hide.Status -eq 200 -and (Wait-State "visible" $false 3000)) ("visible=" + $hide.Json.state.visible)
$show = Control "show"
Check "显示控制" ($show.Status -eq 200 -and (Wait-State "visible" $true 3000)) ("visible=" + $show.Json.state.visible)
$move = Control "move-mode" ', "on":true'
Check "移动模式开启" ($move.Status -eq 200 -and (Wait-State "moveMode" $true 3000)) ("moveMode=" + $move.Json.state.moveMode)
$moveOff = Control "move-mode" ', "on":false'
Check "移动模式关闭" ($moveOff.Status -eq 200 -and (Wait-State "moveMode" $false 3000)) ("moveMode=" + $moveOff.Json.state.moveMode)
$clickOff = Control "click-through" ', "on":false'
Check "关闭鼠标穿透" ($clickOff.Status -eq 200 -and (Wait-State "clickThrough" $false 3000)) ("clickThrough=" + $clickOff.Json.state.clickThrough)
$clickOn = Control "click-through" ', "on":true'
Check "恢复鼠标穿透" ($clickOn.Status -eq 200 -and (Wait-State "clickThrough" $true 3000)) ("clickThrough=" + $clickOn.Json.state.clickThrough)

$restoreSpeech = Control "speech" ', "engine":"sapi"'
Check "引擎回到 SAPI" ($restoreSpeech.Status -eq 200 -and $restoreSpeech.Json.state.speechEngine -eq "sapi") ("engine=" + $restoreSpeech.Json.state.speechEngine)

Write-Banner "11. 退出与日志"

$quit = Control "quit"
Check "退出请求接受" ($quit.Status -eq 200 -and $quit.Json.ok -eq $true) ("status=" + $quit.Status)
$exited = $script:proc.WaitForExit(8000)
Check "进程正常退出" ($exited -and $script:proc.ExitCode -eq 0) ("exited=" + $exited + " code=" + $(if ($exited) { $script:proc.ExitCode } else { "n/a" }))
if (-not $exited) { Stop-PetProcess }
$afterQuit = Get-Status
Check "退出后端口关闭" ($afterQuit.Status -eq 0) ("status=" + $afterQuit.Status)

$logExists = Test-Path $script:logPath
Check "日志文件存在" $logExists $script:logPath
if ($logExists) {
    $logText = Get-Content $script:logPath -Raw -Encoding UTF8
    $hasRaw = $false
    if ($logText -match [regex]::Escape($msg1Text)) { $hasRaw = $true }
    if ($logText -match [regex]::Escape($msg2Text)) { $hasRaw = $true }
    Check "日志不记录发言原文" (-not $hasRaw) ("containsRawText=" + $hasRaw)
    Check "日志记录文本长度" ($logText -match "len=") ("len= lines=" + ([regex]::Matches($logText, "len=").Count))
    Check "日志记录语音/降级原因" (($logText -match "reason=") -or ($logText -match "speech")) "matched"
}

if (-not $RunFromOriginal -and $script:runExe -ne $script:exe) {
    try { Remove-Item (Split-Path -Parent $script:runExe) -Recurse -Force } catch { }
}

Write-Banner "自检结果"
$total = $script:passed + $script:failed
Write-Host ("checks : {0} passed / {1} total" -f $script:passed, $total)
Write-Host ("startup: {0} ms (process start -> /v1/status 200)" -f $startupMs)
Write-Host ("speech: available={0} voice={1}" -f $speechAvailable, $speechVoice)
Write-Host ("first bubble (msg-1, end-to-end): {0} ms" -f $firstShowMs)
Write-Host ("first bubble (msg-1, app latencyMs): {0} ms" -f $appFirstShowMs)
if ($firstSpeechMs -ge 0) {
    Write-Host ("first speech (msg-1, {0}): {1} ms" -f $speech1Type, $firstSpeechMs)
} else {
    Write-Host ("first speech (msg-1): N/A (speech {0}; reason={1})" -f $speech1Type, $(if ($null -ne $speech1) { $speech1.reason } else { "" }))
}
Write-Host ("first speech (cloud stub, msg-4): {0} ms" -f $cloudFirstSpeechMs)
Write-Host ("segments: msg-1=1 msg-2={0} msg-3={1} (truncated={2})" -f $m2.Response.Json.segments, $segments3, $m3.Response.Json.truncated)
Write-Host ("skip latency: {0} ms" -f $skipLatency)
Write-Host ("log: {0}" -f $script:logPath)

if ($script:failed -eq 0) {
    Write-Host "RESULT: PASS" -ForegroundColor Green
    exit 0
} else {
    Write-Host ("RESULT: FAIL ({0} failed)" -f $script:failed) -ForegroundColor Red
    exit 1
}
