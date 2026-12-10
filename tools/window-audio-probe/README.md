# Windows 窗口音频探针与助手（P3）

这个命令行工具用 WASAPI 进程回环测试「指定窗口的进程及子进程是否有音频」，不改音频设备，不依赖 OBS 或虚拟声卡。下文的独立探针模式只显示电平和帧数，不录音、不转写、不上传；不会回退到桌面混音。同一构建产物也可作为插件「跟随盯屏窗口」的本地助手，见[插件配置与安装方法](<../../docs/AUDIO-CHANNELS.md#windows--跟随盯屏窗口p3>)。

## 构建与指定目标

需要 Windows 和 .NET 8 SDK，无第三方包。以下从工作区根目录执行；指定的输出目录应可写：

```powershell
$project = '.\dsh-game-companion\tools\window-audio-probe'
dotnet build -c Release $project
$probe = Join-Path $project 'bin\Release\net8.0\WindowAudioProbe.dll'
```

如果当前命令环境禁止写入源码树，用 .NET 8 的 `--artifacts-path` 将输出指定到可写的临时目录，构建结束时会打印 DLL 路径。

用窗口标题列表找到 **OBS 选中的那个游戏或浏览器窗口**，不要选 OBS 自身或桌宠。窗口有多个时，可先把目标窗口激活再确认其标题。列表只读，不触发采集：

```powershell
Get-Process | Where-Object { $_.MainWindowHandle -ne 0 } |
  Select-Object Id, ProcessName, MainWindowTitle, @{n='Hwnd';e={'0x{0:X}' -f $_.MainWindowHandle.ToInt64()}} |
  Format-Table -AutoSize
```

把下面的 `0x123456` 换成表里对应的十六进制 `Hwnd`；也能用 `--pid` 加数字进程号，两者二选一：

```powershell
dotnet $probe --hwnd 0x123456 --interval-ms 1000 --measurements 12
# 或：dotnet $probe --pid 1234 --interval-ms 1000 --measurements 12
```

`ready` 只表示 Windows 成功启动进程采集，**不等于有目标声音**。随后 `measurement` 的 `peak`、`rms` 是线性幅值；正常有声时 `frames` 与 `rms` 都应大于零。`frames:0` 表示这段时间没有包，`frames>0` 且电平为零则表示收到静音。`error` 有 Win32/COM 阶段和 HRESULT。窗口或进程消失时主动停，不自动跳到其他目标。

## 三组复测

| 操作 | 候选通过条件 |
|---|---|
| 视频暂停，只让桌宠说话 | 窗口探针接近静音，至少不应跟随桌宠明显起伏 |
| 只播放网页视频 | 窗口探针电平随视频台词变化 |
| 两者同时发声 | 窗口探针仍有跟随视频的信号；若要排查微弱串音，可另外用 OBS 单独录窗口轨试听 |

先复现现有浏览器窗口，再试游戏进程或实际所需的应用。即使通过，也只证明本机这组目标可用，不承诺同一浏览器里的单标签页隔离。

## 合成隔离检查

本机有 Windows Python 时，可以用 [合成夹具](<../test-window-audio-probe.py>)。它启动一个持续播放自生成 440 Hz 短音的进程和一个静音进程，分别按静音 PID 与有声窗口 HWND 检查采集；不抓真实应用。短音可能从默认播放设备听到。

```powershell
py -3.9 .\dsh-game-companion\tools\test-window-audio-probe.py $probe
```

原理参考：[Microsoft 进程回环示例](https://learn.microsoft.com/en-us/samples/microsoft/windows-classic-samples/applicationloopbackaudio-sample/)与 [OBS WASAPI 实现](https://github.com/obsproject/obs-studio/blob/master/plugins/win-wasapi/win-wasapi.cpp)。运行时实测 API，不按构建号先拒绝。
