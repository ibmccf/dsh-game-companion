using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Threading;
using System.Windows.Forms;

namespace DshPet
{
    /// <summary>Wires the core, window, tray, HTTP server and speech service into a
    /// WinForms application context and owns the UI timer and persistence.</summary>
    public sealed class PetHost : ApplicationContext
    {
        private readonly AppConfig _cfg;
        private readonly AppPaths _paths;
        private readonly bool _quiet;
        private readonly EventStore _events;
        private readonly SpeechService _speech;
        private readonly PetCore _core;
        private readonly PetWindow _window;
        private readonly TrayController _tray;
        private readonly System.Windows.Forms.Timer _timer;
        private System.Windows.Forms.Timer _openSettingsTimer;

        private HttpServer _http;
        private bool _shuttingDown;
        private bool _settingsOpen;
        private long _testSpeechSeq;
        private long _lastTraySync;

        private EventWaitHandle _signalShow;
        private EventWaitHandle _signalSettings;
        private Thread _signalThread;
        private volatile bool _pendingShow;
        private volatile bool _pendingSettings;

        public PetHost(AppConfig cfg, AppPaths paths, bool openSettings, bool quiet)
        {
            _cfg = cfg;
            _paths = paths;
            Log.Info("app", "data=" + paths.DataDir + " config=" + paths.ConfigFile + " audioDevices=" + Native.waveOutGetNumDevs().ToString(System.Globalization.CultureInfo.InvariantCulture));
            ClickSound.Warmup();
            _quiet = quiet;

            _events = new EventStore(cfg.MaxEventHistory);
            _speech = new SpeechService();
            _speech.Configure(cfg.Speech);
            _core = new PetCore(cfg, _events, _speech);
            _core.ServerRunning = false;
            // The tray checkmark and the window must agree on the persisted choice.
            _core.SetMoveMode(cfg.PetMoveMode);

            _window = new PetWindow(_core, cfg);
            _window.PositionChanged += OnWindowPositionChanged;
            _window.MenuProvider = delegate { return PetMenu.Create(_core.GetUiState(), OnTrayCommand); };
            _window.MoveModeFinished += OnMoveModeFinished;

            _tray = new TrayController();
            _tray.Command += OnTrayCommand;

            StartServer();

            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 40;
            _timer.Tick += OnTimerTick;
            _timer.Start();

            _core.MarkReady();
            _speech.Warmup();
            if (cfg.Visible) _window.ShowPet();
            else _window.HidePet();

            StartSignalThread();
            if (openSettings) ScheduleOpenSettings();
            Log.Info("host", "ready profile=" + cfg.Profile + " port=" + cfg.Port +
                              " visible=" + (cfg.Visible ? "1" : "0"));
        }

        public PetCore Core
        {
            get { return _core; }
        }

        public void Shutdown()
        {
            if (_shuttingDown) return;
            _shuttingDown = true;
            Log.Info("app", "shutdown begin");
            try
            {
                _timer.Stop();
                _timer.Dispose();
            }
            catch
            {
            }
            if (_openSettingsTimer != null)
            {
                try
                {
                    _openSettingsTimer.Stop();
                    _openSettingsTimer.Dispose();
                }
                catch
                {
                }
            }
            try
            {
                SaveConfig("shutdown");
            }
            catch
            {
            }
            try
            {
                if (_http != null)
                {
                    _http.Stop();
                    _http.Dispose();
                    _http = null;
                }
            }
            catch
            {
            }
            try
            {
                _core.ServerRunning = false;
            }
            catch
            {
            }
            try
            {
                _window.PrepareShutdown();
            }
            catch
            {
            }
            try
            {
                _tray.Dispose();
            }
            catch
            {
            }
            try
            {
                _window.Close();
                _window.Dispose();
            }
            catch
            {
            }
            try
            {
                _speech.Dispose();
            }
            catch
            {
            }
            try
            {
                if (_signalShow != null) _signalShow.Close();
                if (_signalSettings != null) _signalSettings.Close();
            }
            catch
            {
            }
            Log.Info("app", "shutdown done");
            ExitThread();
        }

        // ------------------------------------------------------------- lifecycle

        private void StartServer()
        {
            _http = new HttpServer(_core, _cfg);
            string error;
            if (_http.Start(out error))
            {
                _core.ServerRunning = true;
            }
            else
            {
                _core.ServerRunning = false;
                _tray.Balloon("端口无法监听",
                    "端口 " + _cfg.Port + " 无法使用（" + error + "）。请右键托盘图标打开设置更换端口。");
            }
        }

        private void RestartServer()
        {
            try
            {
                if (_http != null)
                {
                    _http.Stop();
                    _http.Dispose();
                }
            }
            catch
            {
            }
            _http = null;
            _core.ServerRunning = false;
            StartServer();
        }

        private void OnTimerTick(object sender, EventArgs e)
        {
            if (_shuttingDown) return;
            long now = Clock.UtcMs();
            try
            {
                _core.Tick(now);
                ApplyUiState(_core.GetUiState());
                _window.ApplyVisual(_core.GetVisual(), now);
                if (now - _lastTraySync > 900)
                {
                    _lastTraySync = now;
                    _tray.Sync(_core.GetUiState(), _http != null && _http.Running);
                }
                ProcessCommands(_core.TakeUiCommands());
                if (_pendingShow)
                {
                    _pendingShow = false;
                    ApplyControl("show", null);
                }
                if (_pendingSettings)
                {
                    _pendingSettings = false;
                    OpenSettings();
                }
                if (_core.ConsumeConfigDirty()) SaveConfig("runtime");
            }
            catch (Exception ex)
            {
                Log.Error("host", "tick failed: " + ex.GetType().Name + " " + ex.Message);
            }
        }

        private void ApplyUiState(PetUiState ui)
        {
            _window.SetImage(ui.ImagePath, ui.PetSize);
            _window.SetBubbleWidth(ui.BubbleWidth);
            _window.SetClickThrough(ui.ClickThrough);
            _window.SetMoveMode(ui.MoveMode);
            _window.SetAlwaysOnTop(ui.AlwaysOnTop);
            _window.SetCaptureExclusion(ui.ExcludeFromCapture);
            if (ui.Visible) _window.ShowPet();
            else _window.HidePet();
        }

        private void ProcessCommands(List<string> commands)
        {
            if (commands == null) return;
            for (int i = 0; i < commands.Count; i++)
            {
                string command = commands[i];
                if (string.Equals(command, "settings", StringComparison.Ordinal))
                {
                    OpenSettings();
                }
                else if (string.Equals(command, "quit", StringComparison.Ordinal))
                {
                    Shutdown();
                    return;
                }
            }
        }

        // ------------------------------------------------------------------ ui

        private void OnTrayCommand(string command)
        {
            if (_shuttingDown) return;
            switch (command)
            {
                case "toggle-visible":
                case "toggle-mute":
                case "skip":
                    ApplyControl(command, null);
                    break;
                case "move-mode":
                    // Persistent: the pet stays draggable until this is turned off.
                    ApplyControl(command, null);
                    _cfg.PetMoveMode = _core.GetUiState().MoveMode;
                    SaveConfig("move-mode");
                    break;
                case "settings":
                    OpenSettings();
                    break;
                case "logs":
                    OpenLogs();
                    break;
                case "copy-token":
                    CopyToken();
                    break;
                case "quit":
                    Shutdown();
                    break;
            }
        }

        private void ApplyControl(string action, bool? onValue)
        {
            ControlInput input = new ControlInput();
            input.Action = action;
            if (onValue.HasValue)
            {
                input.HasOn = true;
                input.On = onValue.Value;
            }
            _core.Control(input);
        }

        private void OpenSettings()
        {
            if (_settingsOpen || _shuttingDown) return;
            _settingsOpen = true;
            try
            {
                using (SettingsForm form = new SettingsForm(_cfg.Clone(), _paths))
                {
                    form.TopMost = true;
                    form.OnTestSpeech = TestSpeechFromDialog;
                    DialogResult result = form.ShowDialog();
                    if (result == DialogResult.OK && form.Result != null)
                    {
                        ApplySettings(form.Result);
                    }
                }
            }
            catch (Exception ex)
            {
                Log.Error("host", "settings dialog failed: " + ex.GetType().Name + " " + ex.Message);
            }
            finally
            {
                _settingsOpen = false;
                // A test may have swapped the live engine; put the saved one back
                // unless ApplySettings already did (it configures speech itself).
                try { _speech.Configure(_cfg.Speech); } catch { }
            }
        }

        /// <summary>
        /// Speak the dialog's test line through the real playback path: the bubble
        /// shows, the engine currently selected in the dialog speaks, and nothing
        /// is written to config.json until 保存 is pressed.
        /// </summary>
        private bool TestSpeechFromDialog(SpeechConfig draft, string text)
        {
            if (draft == null || string.IsNullOrEmpty(text)) return false;
            try { _speech.Configure(draft); }
            catch (Exception ex)
            {
                Log.Warn("speech", "test configure failed: " + ex.GetType().Name);
            }
            try
            {
                System.Collections.Generic.Dictionary<string, object> body =
                    new System.Collections.Generic.Dictionary<string, object>(StringComparer.Ordinal);
                body["messageId"] = "test-" + Clock.UtcMs().ToString(System.Globalization.CultureInfo.InvariantCulture) + "-" + (_testSpeechSeq.ToString(System.Globalization.CultureInfo.InvariantCulture));
                body["streamId"] = "pet-editor";
                body["generation"] = 1;
                body["seq"] = _testSpeechSeq;
                body["text"] = text;
                body["kind"] = "test";
                body["speak"] = true;
                body["emotion"] = "happy";
                body["expiresAt"] = Clock.UtcMs() + 20000;
                Validation validation = Protocol.ValidateMessageBody(Json.Serialize(body), _cfg, Clock.UtcMs());
                if (!validation.Ok || validation.Message == null)
                {
                    Log.Warn("host", "test speech rejected: " + validation.Error);
                    return false;
                }
                AcceptOutcome outcome = _core.Accept(validation.Message);
                if (!outcome.Accepted)
                {
                    Log.Warn("host", "test speech not accepted: " + outcome.Error);
                    return false;
                }
                return true;
            }
            catch (Exception ex)
            {
                Log.Warn("host", "test speech failed: " + ex.GetType().Name);
                return false;
            }
        }

        private void ScheduleOpenSettings()
        {
            _openSettingsTimer = new System.Windows.Forms.Timer();
            _openSettingsTimer.Interval = 600;
            _openSettingsTimer.Tick += delegate
            {
                _openSettingsTimer.Stop();
                _openSettingsTimer.Dispose();
                _openSettingsTimer = null;
                OpenSettings();
            };
            _openSettingsTimer.Start();
        }

        private void ApplySettings(AppConfig updated)
        {
            int oldPort = _cfg.Port;
            updated.Profile = _cfg.Profile;
            updated.InstallId = _cfg.InstallId;
            updated.Token = _cfg.Token;
            updated.PositionX = _cfg.PositionX;
            updated.PositionY = _cfg.PositionY;
            updated.Visible = _cfg.Visible;
            updated.Muted = _cfg.Muted;
            updated.Clamp();
            _cfg.CopyFrom(updated);
            Log.SetLevel(_cfg.LogLevel);

            _core.NotifyConfigChanged();
            _window.SetImage(_cfg.ImagePath, _cfg.PetSize);
            _window.SetBubbleWidth(_cfg.BubbleWidth);
            _window.SetSizePercent(_cfg.PetScalePercent);
            _window.SetClickThrough(_cfg.ClickThrough);
            _window.SetAlwaysOnTop(_cfg.AlwaysOnTop);
            _window.SetCaptureExclusion(_cfg.ExcludeFromCapture);
            if (_cfg.Visible) _window.ShowPet();
            else _window.HidePet();

            if (_cfg.Port != oldPort)
            {
                RestartServer();
                if (_cfg.Port == 0) Log.Warn("host", "server restart produced no port");
            }
            SaveConfig("settings");
            Log.Info("host", "settings applied port=" + _cfg.Port + " engine=" + _cfg.Speech.Engine +
                              " image=" + (string.IsNullOrEmpty(_cfg.ImagePath) ? "builtin" : "custom"));
        }

        private void OpenLogs()
        {
            try
            {
                Process.Start("explorer.exe", "\"" + _paths.LogDir + "\"");
            }
            catch (Exception ex)
            {
                Log.Warn("host", "cannot open log dir: " + ex.GetType().Name);
            }
        }

        private void CopyToken()
        {
            try
            {
                Clipboard.SetText(_cfg.Token);
                _tray.Balloon("已复制", "配对令牌已复制到剪贴板。");
            }
            catch (Exception ex)
            {
                Log.Warn("host", "clipboard failed: " + ex.GetType().Name);
            }
        }

        // ----------------------------------------------------------- persistence

        private void SaveConfig(string reason)
        {
            try
            {
                _cfg.Save(_paths.ConfigFile);
                Log.Info("config", "saved (" + reason + ") -> " + _paths.ConfigFile + " engine=" + _cfg.Speech.Engine + " mode=" + _cfg.Speech.CloudMode + " keyLen=" + (_cfg.Speech.CloudKey == null ? 0 : _cfg.Speech.CloudKey.Length).ToString(System.Globalization.CultureInfo.InvariantCulture));
            }
            catch (Exception ex)
            {
                Log.Error("config", "save failed: " + ex.GetType().Name);
            }
        }

        private void OnWindowPositionChanged(int x, int y)
        {
            _cfg.PositionX = x;
            _cfg.PositionY = y;
            SaveConfig("position");
        }

        private void OnMoveModeFinished()
        {
            // A drag ended; move mode itself stays on, only the position changed.
            _cfg.PetMoveMode = true;
            SaveConfig("move-mode");
        }

        // --------------------------------------------------------------- signals

        private void StartSignalThread()
        {
            try
            {
                _signalShow = new EventWaitHandle(false, EventResetMode.AutoReset,
                    "Local\\dsh-standalone-pet-" + _cfg.Profile + "-show");
                _signalSettings = new EventWaitHandle(false, EventResetMode.AutoReset,
                    "Local\\dsh-standalone-pet-" + _cfg.Profile + "-settings");
            }
            catch (Exception ex)
            {
                Log.Warn("app", "signal handles unavailable: " + ex.GetType().Name);
                return;
            }
            _signalThread = new Thread(SignalLoop);
            _signalThread.IsBackground = true;
            _signalThread.Name = "dsh-pet-signal";
            _signalThread.Start();
        }

        private void SignalLoop()
        {
            WaitHandle[] handles = new WaitHandle[] { _signalShow, _signalSettings };
            while (!_shuttingDown)
            {
                int index;
                try
                {
                    index = WaitHandle.WaitAny(handles, 1000);
                }
                catch (ObjectDisposedException)
                {
                    return;
                }
                catch (Exception)
                {
                    return;
                }
                if (_shuttingDown) return;
                if (index == 0) _pendingShow = true;
                else if (index == 1) _pendingSettings = true;
            }
        }
    }
}
