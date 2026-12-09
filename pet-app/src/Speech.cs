using System;
using System.Collections.Concurrent;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Reflection;
using System.Speech.Synthesis;
using System.Text;
using System.Threading;

namespace DshPet
{
    public interface ISpeechService : IDisposable
    {
        SpeechRuntimeInfo Runtime { get; }
        void Configure(SpeechConfig cfg);
        void Start(string text, string style, object token, Action<object, long> onStarted, Action<object, long> onCompleted, Action<object, string> onFailed);
        void Stop();
        void Warmup();
        void SpeakPreview(string text);
    }

    internal interface ISpeechBackend : IDisposable
    {
        bool Available { get; }
        string VoiceName { get; }
        string LastError { get; }
        void Speak(string text, string style, object token, Action<object, long> started, Action<object, long> completed, Action<object, string> failed);
        void Cancel();
    }

    public static class SpeechCatalog
    {
        public static void Preview(string voice, int rate, int volume, string text)
        {
            Thread preview = new Thread(delegate ()
            {
                try
                {
                    using (SpeechSynthesizer synth = new SpeechSynthesizer())
                    {
                        try { synth.SelectVoice(voice); } catch { }
                        synth.Rate = rate;
                        synth.Volume = volume;
                        synth.SetOutputToDefaultAudioDevice();
                        synth.Speak(text);
                    }
                }
                catch (Exception ex)
                {
                    Log.Warn("speech", "voice preview failed: " + ex.GetType().Name);
                }
            });
            preview.IsBackground = true;
            preview.Name = "dsh-pet-voice-preview";
            try { preview.SetApartmentState(ApartmentState.STA); } catch { }
            preview.Start();
        }

        public static List<string> GetInstalledVoices()
        {
            List<string> names = new List<string>();
            try
            {
                using (SpeechSynthesizer synth = new SpeechSynthesizer())
                {
                    foreach (InstalledVoice voice in synth.GetInstalledVoices())
                    {
                        if (voice == null || voice.VoiceInfo == null) continue;
                        if (!voice.Enabled) continue;
                        names.Add(voice.VoiceInfo.Name);
                    }
                }
            }
            catch (Exception ex)
            {
                Log.Warn("speech", "voice enumeration failed: " + ex.GetType().Name);
            }
            return names;
        }
    }

    /// <summary>
    /// Owns the speech engine on a dedicated STA worker thread. The UI and HTTP
    /// threads only enqueue commands; callbacks arrive on worker threads and the
    /// core treats them as advisory (stale tokens are ignored).
    /// </summary>
    public sealed class SpeechService : ISpeechService
    {
        private readonly object _gate = new object();
        private readonly BlockingCollection<Action> _commands = new BlockingCollection<Action>();
        private readonly Thread _thread;
        private volatile bool _disposed;
        private ISpeechBackend _backend;
        /** Local voice kept ready when the cloud one is allowed to fail over. */
        private ISpeechBackend _fallback;
        private SpeechConfig _cfg = new SpeechConfig();
        private readonly SpeechRuntimeInfo _runtime = new SpeechRuntimeInfo();
        private int _epoch;

        public SpeechService()
        {
            _runtime.Engine = "sapi";
            _runtime.Available = false;
            _thread = new Thread(WorkerLoop);
            _thread.IsBackground = true;
            _thread.Name = "dsh-pet-speech";
            try
            {
                _thread.SetApartmentState(ApartmentState.STA);
            }
            catch
            {
            }
            _thread.Start();
        }

        public SpeechRuntimeInfo Runtime
        {
            get
            {
                lock (_gate) return CopyRuntimeLocked();
            }
        }

        public void Configure(SpeechConfig cfg)
        {
            if (cfg == null) return;
            SpeechConfig clone = cfg.Clone();
            lock (_gate) { _cfg = clone; }
            Post(delegate { ApplyBackend(); });
        }

        public void Warmup()
        {
            Post(delegate { ApplyBackend(); });
        }

        public void Start(string text, string style, object token, Action<object, long> onStarted,
            Action<object, long> onCompleted, Action<object, string> onFailed)
        {
            int epoch;
            lock (_gate) { epoch = ++_epoch; }
            Post(delegate
            {
                ISpeechBackend backend;
                lock (_gate)
                {
                    if (epoch != _epoch) return;
                    backend = _backend;
                }
                if (backend == null)
                {
                    if (onFailed != null) onFailed(token, "speech-not-ready");
                    return;
                }
                if (!backend.Available)
                {
                    if (onFailed != null) onFailed(token, DescribeBackendError(backend));
                    return;
                }
                ISpeechBackend fallback;
                lock (_gate) { fallback = _fallback; }
                Action<object, string> failedHandler = onFailed;
                if (fallback != null && fallback.Available && !object.ReferenceEquals(backend, fallback))
                {
                    ISpeechBackend local = fallback;
                    failedHandler = delegate (object t, string reason)
                    {
                        try
                        {
                            if (local.Available)
                            {
                                Log.Warn("speech", "cloud failed (" + (reason ?? "?") + "), finishing with the local voice");
                                local.Speak(text, null, t, onStarted, onCompleted, onFailed);
                                return;
                            }
                        }
                        catch (Exception ex)
                        {
                            Log.Warn("speech", "fallback failed: " + ex.GetType().Name);
                        }
                        if (onFailed != null) onFailed(t, reason);
                    };
                }
                try
                {
                    backend.Speak(text, style, token, onStarted, onCompleted, failedHandler);
                }
                catch (Exception ex)
                {
                    Log.Error("speech", "speak threw: " + ex.GetType().Name);
                    if (onFailed != null) onFailed(token, "speak-exception");
                }
            });
        }

        public void Stop()
        {
            lock (_gate) { _epoch++; }
            Post(delegate
            {
                ISpeechBackend backend;
                lock (_gate) { backend = _backend; }
                if (backend == null) return;
                try
                {
                    backend.Cancel();
                }
                catch
                {
                }
            });
        }

        public void SpeakPreview(string text)
        {
            SpeechConfig cfg;
            lock (_gate) { cfg = _cfg.Clone(); }
            Thread preview = new Thread(delegate ()
            {
                try
                {
                    using (SpeechSynthesizer synth = new SpeechSynthesizer())
                    {
                        try { synth.SelectVoice(cfg.Voice); } catch { }
                        synth.Rate = cfg.Rate;
                        synth.Volume = cfg.Volume;
                        synth.SetOutputToDefaultAudioDevice();
                        synth.Speak(text);
                    }
                }
                catch (Exception ex)
                {
                    Log.Warn("speech", "preview failed: " + ex.GetType().Name);
                }
            });
            preview.IsBackground = true;
            preview.Name = "dsh-pet-preview";
            try { preview.SetApartmentState(ApartmentState.STA); } catch { }
            preview.Start();
        }

        public void Dispose()
        {
            if (_disposed) return;
            _disposed = true;
            try
            {
                _commands.Add(delegate { DisposeBackend(); });
            }
            catch
            {
            }
            try
            {
                _commands.CompleteAdding();
            }
            catch
            {
            }
            try
            {
                _thread.Join(2500);
            }
            catch
            {
            }
            try
            {
                _commands.Dispose();
            }
            catch
            {
            }
        }

        private void Post(Action action)
        {
            if (_disposed) return;
            try
            {
                _commands.Add(action);
            }
            catch (ObjectDisposedException)
            {
            }
            catch (InvalidOperationException)
            {
            }
        }

        private void WorkerLoop()
        {
            try
            {
                foreach (Action action in _commands.GetConsumingEnumerable())
                {
                    try
                    {
                        action();
                    }
                    catch (Exception ex)
                    {
                        Log.Error("speech", "command failed: " + ex.GetType().Name + " " + ex.Message);
                    }
                }
            }
            catch (ObjectDisposedException)
            {
            }
        }

        private void ApplyBackend()
        {
            SpeechConfig cfg;
            lock (_gate) { cfg = _cfg.Clone(); }
            ISpeechBackend old;
            lock (_gate)
            {
                old = _backend;
                _backend = null;
            }
            if (old != null)
            {
                try { old.Cancel(); } catch { }
                try { old.Dispose(); } catch { }
            }

            ISpeechBackend created = null;
            try
            {
                if (cfg.Engine == "silent") created = new SilentBackend();
                // local engine: native SAPI first, System.Speech only as a backup
                else if (cfg.Engine == "cloud") created = new CloudBackend(cfg);
                else created = new SapiBackend(cfg);
            }
            catch (Exception ex)
            {
                Log.Error("speech", "backend init failed engine=" + cfg.Engine + " " + ex.GetType().Name);
                created = null;
            }

            ISpeechBackend fallback = null;
            if (cfg.Engine == "cloud" && cfg.CloudFallbackLocal)
            {
                try { fallback = new SapiBackend(cfg); }
                catch (Exception ex) { Log.Warn("speech", "fallback init failed: " + ex.GetType().Name); }
                if (fallback != null && !fallback.Available)
                {
                    Log.Warn("speech", "local fallback unavailable: " + DescribeBackendError(fallback));
                    try { fallback.Dispose(); } catch { }
                    fallback = null;
                }
            }

            lock (_gate)
            {
                ISpeechBackend previous = _fallback;
                _fallback = fallback;
                if (previous != null)
                {
                    try { previous.Dispose(); } catch { }
                }
                _backend = created;
                _runtime.Engine = cfg.Engine;
                _runtime.CloudMode = cfg.CloudMode;
                if (created == null)
                {
                    _runtime.Available = false;
                    _runtime.Voice = "";
                    _runtime.LastError = "backend-init-failed";
                }
                else
                {
                    _runtime.Available = created.Available;
                    _runtime.Voice = created.VoiceName;
                    _runtime.LastError = created.LastError;
                }
            }
            Log.Info("speech", "engine=" + cfg.Engine +
                               " available=" + (created != null && created.Available ? "1" : "0") +
                               (created != null && !string.IsNullOrEmpty(created.VoiceName) ? " voice=" + created.VoiceName : "") +
                               (created != null && !string.IsNullOrEmpty(created.LastError) ? " error=" + created.LastError : ""));
        }

        private void DisposeBackend()
        {
            ISpeechBackend backend;
            ISpeechBackend fallback;
            lock (_gate)
            {
                backend = _backend;
                _backend = null;
                fallback = _fallback;
                _fallback = null;
            }
            if (fallback != null)
            {
                try { fallback.Cancel(); } catch { }
                try { fallback.Dispose(); } catch { }
            }
            if (backend == null) return;
            try { backend.Cancel(); } catch { }
            try { backend.Dispose(); } catch { }
        }

        private SpeechRuntimeInfo CopyRuntimeLocked()
        {
            SpeechRuntimeInfo r = new SpeechRuntimeInfo();
            r.Engine = _runtime.Engine;
            r.Available = _runtime.Available;
            r.Voice = _runtime.Voice;
            r.LastError = _runtime.LastError;
            r.CloudMode = _runtime.CloudMode;
            return r;
        }

        private static string DescribeBackendError(ISpeechBackend backend)
        {
            string err = backend.LastError;
            if (string.IsNullOrEmpty(err)) return "speech-unavailable";
            return "speech-unavailable:" + err;
        }
    }

    internal sealed class SilentBackend : ISpeechBackend
    {
        public bool Available
        {
            get { return true; }
        }

        public string VoiceName
        {
            get { return ""; }
        }

        public string LastError
        {
            get { return ""; }
        }

        public void Speak(string text, string style, object token, Action<object, long> started, Action<object, long> completed, Action<object, string> failed)
        {
            if (failed != null) failed(token, "engine-silent");
        }

        public void Cancel()
        {
        }

        public void Dispose()
        {
        }
    }

    /// <summary>Offline System.Speech engine using the installed Huihui zh-CN voice.</summary>
    internal sealed class SapiBackend : ISpeechBackend
    {
        private readonly object _gate = new object();
        private readonly SpeechSynthesizer _synth;
        private readonly string _selectedVoice;
        private readonly string _error;
        private readonly bool _available;
        private object _tag;
        private Action<object, long> _started;
        private Action<object, long> _completed;
        private Action<object, string> _failed;
        private bool _active;
        private int _ignoreCompletions;

        public SapiBackend(SpeechConfig cfg)
        {
            bool available = false;
            string selected = "";
            string error = "";
            _synth = new SpeechSynthesizer();
            _synth.Rate = cfg.Rate;
            _synth.Volume = cfg.Volume;
            try
            {
                _synth.SetOutputToDefaultAudioDevice();
                available = TrySelectVoice(_synth, cfg.Voice, out selected, out error);
            }
            catch (Exception ex)
            {
                available = false;
                error = "voice-init-" + ex.GetType().Name;
            }
            if (available)
            {
                try
                {
                    _synth.SetOutputToDefaultAudioDevice();
                }
                catch (Exception ex)
                {
                    available = false;
                    error = "audio-output-" + ex.GetType().Name;
                }
            }
            _selectedVoice = selected;
            _error = error;
            _available = available;
            if (available)
            {
                _synth.SpeakStarted += OnStarted;
                _synth.SpeakCompleted += OnCompleted;
                Log.Info("speech", "sapi ready voice=" + selected);
            }
            else
            {
                Log.Warn("speech", "sapi unavailable: " + error);
            }
        }

        public bool Available
        {
            get { return _available; }
        }

        public string VoiceName
        {
            get { return _selectedVoice; }
        }

        public string LastError
        {
            get { return _error; }
        }

        public void Speak(string text, string style, object token, Action<object, long> started,
            Action<object, long> completed, Action<object, string> failed)
        {
            lock (_gate)
            {
                if (_active) _ignoreCompletions++;
                _tag = token;
                _started = started;
                _completed = completed;
                _failed = failed;
                _active = true;
                try
                {
                    _synth.SpeakAsyncCancelAll();
                }
                catch
                {
                }
                try
                {
                    _synth.SpeakAsync(text);
                }
                catch (Exception ex)
                {
                    _active = false;
                    _tag = null;
                    if (failed != null) failed(token, "sapi-" + ex.GetType().Name);
                }
            }
        }

        public void Cancel()
        {
            lock (_gate)
            {
                if (_active) _ignoreCompletions++;
                _active = false;
                _tag = null;
                _started = null;
                _completed = null;
                _failed = null;
                try
                {
                    _synth.SpeakAsyncCancelAll();
                }
                catch
                {
                }
            }
        }

        public void Dispose()
        {
            try
            {
                _synth.SpeakCompleted -= OnCompleted;
                _synth.SpeakStarted -= OnStarted;
                _synth.SpeakAsyncCancelAll();
            }
            catch
            {
            }
            try
            {
                _synth.Dispose();
            }
            catch
            {
            }
        }

        private void OnStarted(object sender, SpeakStartedEventArgs e)
        {
            object tag;
            Action<object, long> callback;
            lock (_gate)
            {
                tag = _tag;
                callback = _started;
            }
            if (tag == null || callback == null) return;
            try
            {
                callback(tag, Clock.UtcMs());
            }
            catch
            {
            }
        }

        private void OnCompleted(object sender, SpeakCompletedEventArgs e)
        {
            object tag;
            Action<object, long> completed;
            Action<object, string> failed;
            lock (_gate)
            {
                if (_ignoreCompletions > 0)
                {
                    _ignoreCompletions--;
                    return;
                }
                if (!_active) return;
                _active = false;
                tag = _tag;
                completed = _completed;
                failed = _failed;
                _tag = null;
                _started = null;
                _completed = null;
                _failed = null;
            }
            if (tag == null) return;
            if (e.Error != null)
            {
                if (failed != null) failed(tag, "sapi-" + e.Error.GetType().Name);
                return;
            }
            if (completed != null) completed(tag, Clock.UtcMs());
        }

        /// <summary>
        /// Three level fallback: configured name (exact, case-insensitive), then
        /// any zh voice, then the first enabled voice. If every SelectVoice call
        /// fails we still accept the synthesizer default when it has one, so a
        /// stale configured name never disables speech.
        /// </summary>
        private static bool TrySelectVoice(SpeechSynthesizer synth, string wanted, out string selected, out string error)
        {
            selected = "";
            error = "";
            List<InstalledVoice> voices = new List<InstalledVoice>();
            try
            {
                foreach (InstalledVoice voice in synth.GetInstalledVoices())
                {
                    if (voice == null || voice.VoiceInfo == null || !voice.Enabled) continue;
                    voices.Add(voice);
                }
            }
            catch (Exception ex)
            {
                error = "voice-enum-" + ex.GetType().Name;
                return false;
            }
            if (voices.Count == 0)
            {
                error = "no-voice-installed";
                return false;
            }

            List<InstalledVoice> candidates = new List<InstalledVoice>();
            if (!string.IsNullOrEmpty(wanted))
            {
                for (int i = 0; i < voices.Count; i++)
                {
                    if (string.Equals(voices[i].VoiceInfo.Name, wanted, StringComparison.OrdinalIgnoreCase))
                    {
                        candidates.Add(voices[i]);
                        break;
                    }
                }
            }
            for (int i = 0; i < voices.Count; i++)
            {
                string culture = voices[i].VoiceInfo.Culture == null ? "" : voices[i].VoiceInfo.Culture.Name;
                if (culture.StartsWith("zh", StringComparison.OrdinalIgnoreCase) && !candidates.Contains(voices[i]))
                    candidates.Add(voices[i]);
            }
            if (candidates.Count == 0) candidates.Add(voices[0]);

            string lastError = "";
            for (int i = 0; i < candidates.Count; i++)
            {
                try
                {
                    synth.SelectVoice(candidates[i].VoiceInfo.Name);
                    selected = candidates[i].VoiceInfo.Name;
                    return true;
                }
                catch (Exception ex)
                {
                    lastError = "voice-select-" + ex.GetType().Name;
                    Log.Warn("speech", "SelectVoice failed for " + candidates[i].VoiceInfo.Name + ": " + ex.GetType().Name);
                }
            }

            try
            {
                VoiceInfo current = synth.Voice;
                if (current != null && !string.IsNullOrEmpty(current.Name))
                {
                    selected = current.Name;
                    Log.Warn("speech", "using synthesizer default voice " + selected);
                    return true;
                }
            }
            catch
            {
            }
            error = string.IsNullOrEmpty(lastError) ? "voice-select-failed" : lastError;
            return false;
        }
    }

    /// <summary>
    /// Cloud TTS adapter. This round never calls a real service by default: the
    /// stub transport simulates latency so the timeout-to-text fallback is
    /// testable offline. The http transport is wired but opt-in via config.
    /// </summary>
    internal sealed class CloudBackend : ISpeechBackend
    {
        private readonly object _gate = new object();
        private readonly SpeechConfig _cfg;
        private readonly ICloudTtsTransport _transport;
        private readonly bool _available;
        private readonly string _initialError;
        private string _lastError = "";
        private int _op;
        private bool _done = true;
        private Timer _timer;
        private object _token;
        private Action<object, string> _failed;

        public CloudBackend(SpeechConfig cfg)
        {
            _cfg = cfg.Clone();
            if (_cfg.CloudMode == "azure")
            {
                _transport = new AzureCloudTransport();
                if (string.IsNullOrEmpty(_cfg.CloudKey))
                {
                    _available = false;
                    _initialError = "cloud-not-configured";
                }
                else
                {
                    _available = true;
                }
            }
            else if (_cfg.CloudMode == "qwen")
            {
                _transport = new QwenCloudTransport();
                if (string.IsNullOrEmpty(_cfg.CloudKey))
                {
                    _available = false;
                    _initialError = "cloud-not-configured";
                }
                else
                {
                    _available = true;
                }
            }
            else if (_cfg.CloudMode == "http")
            {
                _transport = new HttpCloudTransport();
                if (string.IsNullOrEmpty(_cfg.CloudEndpoint))
                {
                    _available = false;
                    _initialError = "cloud-not-configured";
                }
                else
                {
                    _available = true;
                }
            }
            else
            {
                _transport = new StubCloudTransport();
                _available = true;
            }
        }

        public bool Available
        {
            get { return _available; }
        }

        public string VoiceName
        {
            get
            {
                if (!string.IsNullOrEmpty(_cfg.CloudVoice)) return _cfg.CloudVoice;
                return _cfg.CloudMode == "qwen" ? QwenTts.DefaultVoice : "";
            }
        }

        public string LastError
        {
            get { return string.IsNullOrEmpty(_lastError) ? _initialError : _lastError; }
        }

        public void Speak(string text, string style, object token, Action<object, long> started, Action<object, long> completed, Action<object, string> failed)
        {
            int op;
            lock (_gate)
            {
                op = ++_op;
                _done = false;
                _token = token;
                _failed = failed;
                DisposeTimerLocked();
                _timer = new Timer(OnTimeout, op, _cfg.CloudTimeoutMs, Timeout.Infinite);
            }
            int chars = text == null ? 0 : text.Length;
            _transport.Synthesize(text, style, _cfg, delegate (bool ok, string error, long readyMs, byte[] audio)
            {
                if (!ok)
                {
                    FailOp(op, token, failed, string.IsNullOrEmpty(error) ? "cloud-error" : error);
                    return;
                }
                string playbackError = null;
                bool go;
                lock (_gate)
                {
                    go = op == _op && !_done;
                    if (go && audio != null && !AzureTts.PlayVoice(audio)) playbackError = "audio-output-playback-rejected";
                    if (go && playbackError == null) _done = true;
                    if (go) DisposeTimerLocked();
                }
                if (!go) return;
                if (playbackError != null) { FailOp(op, token, failed, playbackError); return; }
                long now = Clock.UtcMs();
                if (started != null)
                {
                    try { started(token, now); } catch { }
                }
                // A real renderer knows how long the audio is; the estimate stays
                // for transports that only report "ready" (stub, generic http).
                long duration = audio != null ? AzureTts.DurationMs(audio) : 400 + Math.Min(4000, chars * 90);
                ThreadPool.QueueUserWorkItem(delegate
                {
                    Thread.Sleep((int)Math.Min(60000, duration));
                    bool still;
                    lock (_gate)
                    {
                        still = op == _op;
                    }
                    if (!still) return;
                    if (completed != null)
                    {
                        try { completed(token, Clock.UtcMs()); } catch { }
                    }
                });
            });
        }

        public void Cancel()
        {
            lock (_gate)
            {
                _op++;
                _done = true;
                DisposeTimerLocked();
                _token = null;
                _failed = null;
            }
            // A cloud renderer may already be speaking; stop it so the pet does
            // not talk over the player who just interrupted it.
            try { _transport.Stop(); } catch { }
        }

        public void Dispose()
        {
            Cancel();
        }

        private void FailOp(int op, object token, Action<object, string> failed, string error)
        {
            Action<object, string> callback;
            lock (_gate)
            {
                if (op != _op || _done) return;
                _done = true;
                _op++;
                DisposeTimerLocked();
                _lastError = error;
                callback = failed;
                _token = null;
                _failed = null;
            }
            if (callback != null)
            {
                try { callback(token, error); } catch { }
            }
        }

        private void OnTimeout(object state)
        {
            int op = (int)state;
            object token;
            Action<object, string> callback;
            lock (_gate)
            {
                if (op != _op || _done) return;
                _done = true;
                _op++;
                DisposeTimerLocked();
                _lastError = "cloud-timeout";
                token = _token;
                callback = _failed;
                _token = null;
                _failed = null;
            }
            Log.Warn("speech", "cloud timeout after " + _cfg.CloudTimeoutMs.ToString(CultureInfo.InvariantCulture) + "ms");
            if (callback != null)
            {
                try { callback(token, "cloud-timeout"); } catch { }
            }
        }

        private void DisposeTimerLocked()
        {
            if (_timer != null)
            {
                try { _timer.Dispose(); } catch { }
                _timer = null;
            }
        }
    }

    internal interface ICloudTtsTransport
    {
        /// <summary>Render (and play) one line; `done(ok, error, readyMs, durationMs)`.</summary>
        void Synthesize(string text, string style, SpeechConfig cfg, Action<bool, string, long, byte[]> done);
        /// <summary>Stop whatever this transport is playing.</summary>
        void Stop();
    }

    internal sealed class StubCloudTransport : ICloudTtsTransport
    {
        public void Synthesize(string text, string style, SpeechConfig cfg, Action<bool, string, long, byte[]> done)
        {
            int delay = Math.Max(0, cfg.CloudStubDelayMs);
            ThreadPool.QueueUserWorkItem(delegate
            {
                long start = Clock.UtcMs();
                Thread.Sleep(delay);
                done(true, null, Clock.UtcMs() - start, null);
            });
        }

        public void Stop()
        {
        }
    }

    /// <summary>
    /// Azure Speech: SSML request, cached WAV on disk, played through winmm.
    ///
    /// The style comes from the pet's emotion (`AzureTts.StyleFor`), so a happy
    /// line is `cheerful` and a sad one is `sad` without the plugin knowing what
    /// SSML looks like.
    /// </summary>
    internal sealed class AzureCloudTransport : ICloudTtsTransport
    {
        public void Synthesize(string text, string style, SpeechConfig cfg, Action<bool, string, long, byte[]> done)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                long start = Clock.UtcMs();
                string voice = string.IsNullOrEmpty(cfg.CloudVoice) ? "zh-CN-XiaoyiNeural" : cfg.CloudVoice;
                string mappedStyle, degree, pitch;
                AzureTts.StyleFor(style, out mappedStyle, out degree, out pitch);
                byte[] audio;
                string error;
                bool ok = AzureTts.Synthesize(text, voice, mappedStyle, degree, pitch,
                    cfg.CloudKey, cfg.CloudRegion, cfg.CloudTimeoutMs, out audio, out error);
                long ready = Clock.UtcMs() - start;
                if (!ok)
                {
                    done(false, error, ready, null);
                    return;
                }
                long duration = AzureTts.DurationMs(audio);
                if (duration <= 0) duration = Math.Max(600, (text == null ? 0 : text.Length) * 90);

                Log.Info("speech", "azure style=" + mappedStyle + " ready=" + ready.ToString(CultureInfo.InvariantCulture) +
                                   "ms dur=" + duration.ToString(CultureInfo.InvariantCulture) + "ms");
                done(true, null, ready, audio);
            });
        }

        public void Stop()
        {
            AzureTts.StopPlayback();
        }
    }

    internal sealed class QwenCloudTransport : ICloudTtsTransport
    {
        public void Synthesize(string text, string style, SpeechConfig cfg, Action<bool, string, long, byte[]> done)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                long start = Clock.UtcMs();
                string model = string.IsNullOrEmpty(cfg.CloudModel) ? QwenTts.DefaultModel : cfg.CloudModel;
                string voice = string.IsNullOrEmpty(cfg.CloudVoice) ? QwenTts.DefaultVoice : cfg.CloudVoice;
                string instruction = QwenTts.InstructionFor(style);
                string endpoint = string.IsNullOrEmpty(cfg.CloudEndpoint) ? QwenTts.DefaultEndpoint : cfg.CloudEndpoint;
                byte[] audio;
                string error;
                bool ok = QwenTts.Synthesize(text, model, voice, instruction, endpoint,
                    cfg.CloudKey, cfg.Volume, cfg.CloudTimeoutMs, out audio, out error);
                long ready = Clock.UtcMs() - start;
                if (!ok)
                {
                    done(false, error, ready, null);
                    return;
                }
                long duration = AzureTts.DurationMs(audio);
                if (duration <= 0) duration = Math.Max(600, (text == null ? 0 : text.Length) * 90);
                Log.Info("speech", "qwen model=" + model + " voice=" + voice +
                                   " ready=" + ready.ToString(CultureInfo.InvariantCulture) +
                                   "ms dur=" + duration.ToString(CultureInfo.InvariantCulture) + "ms");
                done(true, null, ready, audio);
            });
        }

        public void Stop()
        {
            AzureTts.StopPlayback();
        }
    }

    /// <summary>
    /// Generic HTTP adapter for a hand-written gateway: it POSTs {text,voice,format}
    /// and treats 2xx as "audio ready". It plays nothing, so it is only useful when
    /// the endpoint itself speaks or when only the round trip matters.
    /// </summary>
    internal sealed class HttpCloudTransport : ICloudTtsTransport
    {
        public void Stop()
        {
        }

        public void Synthesize(string text, string style, SpeechConfig cfg, Action<bool, string, long, byte[]> done)
        {
            ThreadPool.QueueUserWorkItem(delegate
            {
                long start = Clock.UtcMs();
                try
                {
                    HttpWebRequest request = (HttpWebRequest)WebRequest.Create(cfg.CloudEndpoint);
                    request.Method = "POST";
                    request.Proxy = null;
                    request.Timeout = cfg.CloudTimeoutMs;
                    request.ReadWriteTimeout = cfg.CloudTimeoutMs;
                    request.ContentType = "application/json; charset=utf-8";
                    request.UserAgent = AppInfo.UserAgent;
                    if (!string.IsNullOrEmpty(cfg.CloudKey))
                        request.Headers["Authorization"] = "Bearer " + cfg.CloudKey;

                    Dictionary<string, object> payload = new Dictionary<string, object>(StringComparer.Ordinal);
                    payload["text"] = text;
                    payload["voice"] = cfg.CloudVoice;
                    payload["style"] = style ?? "";
                    payload["format"] = "wav";
                    byte[] body = Protocol.EncodeJson(payload);
                    request.ContentLength = body.Length;
                    using (Stream stream = request.GetRequestStream())
                    {
                        stream.Write(body, 0, body.Length);
                    }
                    using (HttpWebResponse response = (HttpWebResponse)request.GetResponse())
                    {
                        int status = (int)response.StatusCode;
                        long bytes = 0;
                        using (Stream rs = response.GetResponseStream())
                        {
                            byte[] buffer = new byte[8192];
                            int read;
                            while (rs != null && (read = rs.Read(buffer, 0, buffer.Length)) > 0)
                            {
                                bytes += read;
                                if (bytes > 16L * 1024L * 1024L) break;
                            }
                        }
                        if (status >= 200 && status < 300)
                        {
                            Log.Info("speech", "cloud ok bytes=" + bytes.ToString(CultureInfo.InvariantCulture));
                            done(true, null, Clock.UtcMs() - start, null);
                        }
                        else
                        {
                            done(false, "cloud-http-" + status.ToString(CultureInfo.InvariantCulture), 0, null);
                        }
                    }
                }
                catch (WebException ex)
                {
                    HttpWebResponse response = ex.Response as HttpWebResponse;
                    if (response != null)
                    {
                        int status = (int)response.StatusCode;
                        response.Close();
                        done(false, "cloud-http-" + status.ToString(CultureInfo.InvariantCulture), 0, null);
                    }
                    else
                    {
                        done(false, "cloud-network", 0, null);
                    }
                }
                catch (Exception ex)
                {
                    done(false, "cloud-" + ex.GetType().Name, 0, null);
                }
            });
        }
    }
}
