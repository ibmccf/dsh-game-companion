using System;
using System.Globalization;
using System.Threading;
using System.Windows.Forms;

namespace DshPet
{
    internal sealed class CliOptions
    {
        public string Profile = "default";
        public string DataDir = "";
        public int Port = -1;
        public string LogLevel = "";
        public bool Quiet;
        public bool OpenSettings;

        public static CliOptions Parse(string[] args)
        {
            CliOptions options = new CliOptions();
            if (args == null) return options;
            for (int i = 0; i < args.Length; i++)
            {
                string arg = args[i] == null ? "" : args[i];
                string value = null;
                int eq = arg.IndexOf('=');
                if (eq > 1)
                {
                    value = arg.Substring(eq + 1);
                    arg = arg.Substring(0, eq);
                }
                switch (arg.ToLowerInvariant())
                {
                    case "--profile":
                        options.Profile = value == null ? Next(args, ref i) : value;
                        break;
                    case "--data-dir":
                        options.DataDir = value == null ? Next(args, ref i) : value;
                        break;
                    case "--port":
                        {
                            string text = value == null ? Next(args, ref i) : value;
                            int port;
                            if (int.TryParse(text, NumberStyles.Integer, CultureInfo.InvariantCulture, out port))
                                options.Port = port;
                            break;
                        }
                    case "--log-level":
                        options.LogLevel = value == null ? Next(args, ref i) : value;
                        break;
                    case "--quiet":
                        options.Quiet = true;
                        break;
                    case "--settings":
                        options.OpenSettings = true;
                        break;
                }
            }
            if (options.Profile == null) options.Profile = "default";
            if (options.DataDir == null) options.DataDir = "";
            if (options.LogLevel == null) options.LogLevel = "";
            return options;
        }

        public string Describe()
        {
            return "profile=" + Profile + " port=" + (Port > 0 ? Port.ToString(CultureInfo.InvariantCulture) : "-") +
                   " settings=" + (OpenSettings ? "1" : "0") + " quiet=" + (Quiet ? "1" : "0");
        }

        private static string Next(string[] args, ref int index)
        {
            if (index + 1 < args.Length) return args[++index];
            return null;
        }
    }

    internal static class Program
    {
        /// <summary>The value that follows `name`, or null.</summary>
        private static string ValueAfter(string[] args, string name)
        {
            if (args == null) return null;
            for (int i = 0; i + 1 < args.Length; i++)
            {
                if (string.Equals(args[i], name, StringComparison.OrdinalIgnoreCase)) return args[i + 1];
            }
            return null;
        }

        [STAThread]
        private static int Main(string[] args)
        {
            // V4-2: compose two frames headlessly, so the runtime can be checked
            // without a desktop session (speaking vs idle).
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] != "--pack-render") continue;
                string renderDir = i + 1 < args.Length ? args[i + 1] : "";
                string prefix = i + 2 < args.Length ? args[i + 2] : "frame";
                PetPack renderPack = PetPack.Load(renderDir);
                if (!renderPack.Ok)
                {
                    Console.WriteLine(Json.Serialize(renderPack.ToReport(), true));
                    return 1;
                }
                using (PetPackRuntime runtime = new PetPackRuntime(renderPack))
                {
                    System.Collections.Generic.List<string> written = new System.Collections.Generic.List<string>();
                    string[] moments = new string[] { "idle", "speaking", "blink" };
                    for (int m = 0; m < moments.Length; m++)
                    {
                        bool speaking = moments[m] == "speaking";
                        // 7800 ms is the first blink for a run whose first frame is
                        // drawn at 5000 ms (next blink = now + 2800).
                        using (System.Drawing.Bitmap frame = new System.Drawing.Bitmap(256, 256, System.Drawing.Imaging.PixelFormat.Format32bppPArgb))
                        {
                            using (System.Drawing.Graphics g = System.Drawing.Graphics.FromImage(frame))
                            {
                                g.Clear(System.Drawing.Color.Transparent);
                                runtime.Compose(g, new System.Drawing.Rectangle(0, 0, 256, 256), "surprised", speaking, moments[m] == "blink" ? 7800 : 5000 + m * 400);
                            }
                            string outPath = System.IO.Path.GetFullPath(prefix + "-" + moments[m] + ".png");
                            string outDir = System.IO.Path.GetDirectoryName(outPath);
                            if (!string.IsNullOrEmpty(outDir)) System.IO.Directory.CreateDirectory(outDir);
                            frame.Save(outPath, System.Drawing.Imaging.ImageFormat.Png);
                            written.Add(outPath);
                        }
                    }
                    System.Collections.Generic.Dictionary<string, object> report = new System.Collections.Generic.Dictionary<string, object>();
                    report["ok"] = true;
                    report["frames"] = written;
                    Console.WriteLine(Json.Serialize(report, true));
                }
                return 0;
            }
            // V4-1: a pack can be validated without starting the pet.
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] != "--validate-pack") continue;
                string packDir = i + 1 < args.Length ? args[i + 1] : "";
                PetPack pack = PetPack.Load(packDir);
                Console.WriteLine(Json.Serialize(pack.ToReport(), true));
                return pack.Ok ? 0 : 1;
            }
            // Cloud TTS check without starting the pet: proves key, region/endpoint
            // and a style in one command, and leaves the WAV in the cache.
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] != "--tts-test") continue;
                CliOptions ttsOptions = CliOptions.Parse(args);
                AppPaths ttsPaths = AppPaths.Create(ttsOptions.Profile, ttsOptions.DataDir);
                // This branch returns before the normal startup path, so the log
                // would stay uninitialised and a failed probe would be silent.
                try { ttsPaths.Ensure(); } catch { }
                Log.Init(ttsPaths.LogFile, string.IsNullOrEmpty(ttsOptions.LogLevel) ? "info" : ttsOptions.LogLevel);
                AzureTts.DataDir = ttsPaths.DataDir;
                AppConfig ttsConfig = AppConfig.Load(ttsPaths.ConfigFile, ttsPaths.Profile);
                string mode = ValueAfter(args, "--mode") ?? ttsConfig.Speech.CloudMode;
                string style = ValueAfter(args, "--style") ?? "";
                string text = ValueAfter(args, "--text") ?? "你终于回来了，我等了好久好久。";
                byte[] audio;
                string error;
                bool ok;
                string label;
                if (mode == "qwen")
                {
                    string voice = string.IsNullOrEmpty(ttsConfig.Speech.CloudVoice) ? QwenTts.DefaultVoice : ttsConfig.Speech.CloudVoice;
                    string model = string.IsNullOrEmpty(ttsConfig.Speech.CloudModel) ? QwenTts.DefaultModel : ttsConfig.Speech.CloudModel;
                    string endpoint = string.IsNullOrEmpty(ttsConfig.Speech.CloudEndpoint) ? QwenTts.DefaultEndpoint : ttsConfig.Speech.CloudEndpoint;
                    label = "qwen model=" + model + " voice=" + voice + " instruction=" + QwenTts.InstructionFor(style);
                    ok = QwenTts.Synthesize(text, model, voice, QwenTts.InstructionFor(style), endpoint,
                        ttsConfig.Speech.CloudKey, ttsConfig.Speech.Volume, Math.Max(6000, ttsConfig.Speech.CloudTimeoutMs),
                        out audio, out error);
                }
                else
                {
                    string mapped, degree, pitch;
                    AzureTts.StyleFor(style, out mapped, out degree, out pitch);
                    label = "azure style=" + mapped + " voice=" + ttsConfig.Speech.CloudVoice;
                    ok = AzureTts.Synthesize(text, ttsConfig.Speech.CloudVoice, mapped, degree, pitch,
                        ttsConfig.Speech.CloudKey, ttsConfig.Speech.CloudRegion, Math.Max(2000, ttsConfig.Speech.CloudTimeoutMs),
                        out audio, out error);
                }
                long duration = ok ? AzureTts.DurationMs(audio) : 0;
                if (ok)
                {
                    Console.WriteLine("ok " + label + " durationMs=" + duration);
                    Log.Info("speech", "tts-test ok " + label + " durationMs=" + duration);
                    if (!AzureTts.PlayVoice(audio)) { Console.WriteLine("failed error=audio-output-playback-rejected"); return 1; }
                    System.Threading.Thread.Sleep((int)Math.Min(15000, Math.Max(800, duration + 400)));
                    AzureTts.StopPlayback();
                }
                else
                {
                    Console.WriteLine("failed error=" + error + " mode=" + mode + " " + label +
                                      " key=" + (string.IsNullOrEmpty(ttsConfig.Speech.CloudKey) ? "empty" : "set"));
                    Log.Warn("speech", "tts-test failed mode=" + mode + " error=" + error + " " + label);
                }
                return ok ? 0 : 1;
            }
            // One-shot self check: paths, permissions, audio, voices. Run it from a
            // console when the pet is silent and nothing writes to the data dir.
            for (int i = 0; i < args.Length; i++)
            {
                if (args[i] != "--selfcheck") continue;
                System.Collections.Generic.List<string> report = new System.Collections.Generic.List<string>();
                Action<string> say = delegate(string line) { Console.WriteLine(line); report.Add(line); };
                CliOptions checkOptions = CliOptions.Parse(args);
                AppPaths checkPaths = AppPaths.Create(checkOptions.Profile, checkOptions.DataDir);
                say("version=" + AppInfo.Version);
                say("data=" + checkPaths.DataDir);
                say("config=" + checkPaths.ConfigFile);
                try
                {
                    checkPaths.Ensure();
                    say("ensure=ok");
                }
                catch (Exception ex)
                {
                    say("ensure=FAILED " + ex.GetType().Name + ": " + ex.Message);
                }
                say("write=" + (AppPaths.Writable(checkPaths.DataDir) ? "ok" : "FAILED"));
                try
                {
                    string probe = System.IO.Path.Combine(checkPaths.DataDir, ".selfcheck-" + Guid.NewGuid().ToString("N"));
                    System.IO.File.WriteAllText(probe, "x");
                    System.IO.File.Delete(probe);
                    say("writeDirect=ok");
                }
                catch (Exception ex)
                {
                    say("writeDirect=FAILED " + ex.GetType().Name + ": " + ex.Message);
                }
                say("configExists=" + System.IO.File.Exists(checkPaths.ConfigFile));
                if (System.IO.File.Exists(checkPaths.ConfigFile))
                {
                    try
                    {
                        AppConfig existing = AppConfig.Load(checkPaths.ConfigFile, checkPaths.Profile);
                        say("savedEngine=" + existing.Speech.Engine + " savedMode=" + existing.Speech.CloudMode +
                                          " savedKeyLen=" + (existing.Speech.CloudKey == null ? 0 : existing.Speech.CloudKey.Length));
                    }
                    catch (Exception ex)
                    {
                        say("configRead=FAILED " + ex.GetType().Name);
                    }
                }
                say("audioDevices=" + Native.waveOutGetNumDevs().ToString(System.Globalization.CultureInfo.InvariantCulture));
                AzureTts.DataDir = checkPaths.DataDir;
                say("cache=" + (AzureTts.CacheDir() ?? "disabled"));
                say("writable.local=" + AppPaths.Writable(System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), "dsh-standalone-pet")).ToString());
                if (Array.IndexOf(args, "--audio") >= 0)
                {
                    say("clickPlayback=" + (ClickSound.PlayTest() ? "accepted" : "rejected"));
                    using (ISpeechBackend local = new SapiBackend(new SpeechConfig()))
                    {
                        say("sapiReady=" + (local.Available ? "yes (" + local.VoiceName + ")" : local.LastError));
                        if (local.Available)
                        {
                            string spoken = null;
                            ManualResetEvent done = new ManualResetEvent(false);
                            local.Speak("本地语音测试", null, null, null,
                                delegate (object t, long ms) { done.Set(); },
                                delegate (object t, string reason) { spoken = reason ?? "failed"; done.Set(); });
                            bool finished = done.WaitOne(8000);
                            say("sapiSpeak=" + (!finished ? "timeout" : (spoken == null ? "ok" : spoken)));
                        }
                    }
                }
                try
                {
                    System.Collections.Generic.List<string> voices = SpeechCatalog.GetInstalledVoices();
                    say("sapiVoices=" + voices.Count.ToString(System.Globalization.CultureInfo.InvariantCulture));
                    for (int v = 0; v < voices.Count && v < 5; v++) say("  voice=" + voices[v]);
                }
                catch (Exception ex)
                {
                    say("sapiVoices=FAILED " + ex.GetType().Name);
                }
                try { System.IO.File.WriteAllLines(System.IO.Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "selfcheck.txt"), report.ToArray()); } catch { }
                return 0;
            }
            CliOptions options = CliOptions.Parse(args);
            Native.EnableBestDpiAwareness();
            AppPaths paths = AppPaths.Create(options.Profile, options.DataDir);
            try
            {
                paths.Ensure();
            }
            catch (Exception ex)
            {
                MessageBox.Show("无法创建数据目录：" + paths.DataDir + "\r\n" + ex.Message,
                    "肥鱼桌宠", MessageBoxButtons.OK, MessageBoxIcon.Error);
                return 3;
            }

            Log.Init(paths.LogFile, string.IsNullOrEmpty(options.LogLevel) ? "info" : options.LogLevel);
            Log.Info("app", "starting version=" + AppInfo.Version + " profile=" + paths.Profile + " cli=" + options.Describe());

            Mutex mutex = null;
            bool created = true;
            try
            {
                mutex = new Mutex(true, "Local\\dsh-standalone-pet-" + paths.Profile, out created);
            }
            catch (Exception ex)
            {
                Log.Warn("app", "single-instance mutex failed: " + ex.GetType().Name);
                created = true;
            }

            if (!created)
            {
                SignalExisting(paths.Profile, options.OpenSettings);
                Log.Info("app", "another instance already runs; signalled it and exited");
                if (mutex != null)
                {
                    try { mutex.Close(); } catch { }
                }
                return 0;
            }

            try
            {
                paths.MigrateConfig();
                AzureTts.DataDir = paths.DataDir;
                AppConfig cfg = AppConfig.Load(paths.ConfigFile, paths.Profile);
                if (options.Port > 0) cfg.Port = options.Port;
                if (!string.IsNullOrEmpty(options.LogLevel)) cfg.LogLevel = options.LogLevel;
                cfg.Clamp();
                Log.SetLevel(cfg.LogLevel);
                try
                {
                    cfg.Save(paths.ConfigFile);
                }
                catch (Exception ex)
                {
                    Log.Error("config", "initial save failed: " + ex.GetType().Name);
                }

                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.ThreadException += OnThreadException;
                AppDomain.CurrentDomain.UnhandledException += OnUnhandledException;

                using (PetHost host = new PetHost(cfg, paths, options.OpenSettings, options.Quiet))
                {
                    Application.Run(host);
                }
                Log.Info("app", "stopped");
                return 0;
            }
            catch (Exception ex)
            {
                Log.Error("app", "fatal " + ex.GetType().Name + ": " + ex.Message);
                if (!options.Quiet)
                {
                    MessageBox.Show("肥鱼桌宠启动失败：" + ex.Message + "\r\n\r\n日志：" + paths.LogFile,
                        "肥鱼桌宠", MessageBoxButtons.OK, MessageBoxIcon.Error);
                }
                return 2;
            }
            finally
            {
                if (mutex != null)
                {
                    try { mutex.ReleaseMutex(); } catch { }
                    try { mutex.Close(); } catch { }
                }
            }
        }

        private static void OnThreadException(object sender, ThreadExceptionEventArgs e)
        {
            Log.Error("app", "UI exception " + e.Exception.GetType().Name + ": " + e.Exception.Message);
        }

        private static void OnUnhandledException(object sender, UnhandledExceptionEventArgs e)
        {
            Exception ex = e.ExceptionObject as Exception;
            Log.Error("app", "unhandled " + (ex == null ? "unknown" : ex.GetType().Name));
        }

        private static void SignalExisting(string profile, bool openSettings)
        {
            string suffix = openSettings ? "-settings" : "-show";
            string name = "Local\\dsh-standalone-pet-" + profile + suffix;
            for (int attempt = 0; attempt < 20; attempt++)
            {
                try
                {
                    using (EventWaitHandle handle = EventWaitHandle.OpenExisting(name))
                    {
                        handle.Set();
                        return;
                    }
                }
                catch (WaitHandleCannotBeOpenedException)
                {
                    Thread.Sleep(100);
                }
                catch (Exception)
                {
                    return;
                }
            }
        }
    }
}
