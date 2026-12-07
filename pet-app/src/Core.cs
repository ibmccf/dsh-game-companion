using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;

namespace DshPet
{
    public sealed class AcceptOutcome
    {
        public bool Accepted;
        public bool Duplicate;
        public int HttpStatus = 200;
        public string Error = "";
        public string Detail = "";
        public PetMessage Message;
        public string Status = "queued";
        public int Pending;
        public IDictionary<string, object> Extra;
    }

    public sealed class StreamOutcome
    {
        public bool Ok;
        public int HttpStatus = 200;
        public string Error = "";
        public string Detail = "";
        public long Generation;
        public long Seq;
        public long CancelledUpTo;
        public int DroppedMessages;
        public int Pending;
    }

    public sealed class ControlOutcome
    {
        public bool Ok;
        public int HttpStatus = 200;
        public string Error = "";
        public string Detail = "";
        public string Action = "";
        public IDictionary<string, object> State;
    }

    /// <summary>
    /// Protocol state, playback queue and generation/lease bookkeeping. All
    /// members are thread safe: HTTP worker threads call Accept/UpdateStream/
    /// Control, the UI timer calls Tick, and speech callbacks arrive on the
    /// speech worker thread.
    /// </summary>
    public sealed class PetCore
    {
        private readonly object _gate = new object();
        private readonly AppConfig _cfg;
        private readonly EventStore _events;
        private readonly ISpeechService _speech;

        private readonly Dictionary<string, StreamChannel> _streams =
            new Dictionary<string, StreamChannel>(StringComparer.Ordinal);
        private readonly List<PlaybackJob> _pending = new List<PlaybackJob>();
        private readonly Dictionary<string, RecentMessage> _recent =
            new Dictionary<string, RecentMessage>(StringComparer.Ordinal);
        private readonly Queue<string> _recentOrder = new Queue<string>();
        private readonly List<string> _uiCommands = new List<string>();

        private readonly long _startedAtMs;
        private long _readyAtMs;
        private long _nextJobId = 1;

        private PlaybackJob _current;
        private long _gapUntil;
        private bool _segmentActive;
        private long _segmentStartedAt;
        private long _segmentMinEnd;
        private long _segmentSpeechDeadline;
        private long _segmentWatchdog;
        private bool _speechPending;
        private bool _speechStarted;
        private bool _speechDone = true;
        private object _speechToken;
        private long _speechStartedAtMs;

        private long _stateVersion = 1;
        private long _visualVersion = 1;
        private bool _configDirty;
        private bool _moveMode;
        private bool _shutdownRequested;
        private bool _serverRunning;
        private long _lastTickMs;

        private long _accepted;
        private long _duplicates;
        private long _rejected;
        private long _completed;
        private long _dropped;
        private long _segmentsShown;
        private long _speechStarts;
        private long _speechFails;
        private long _lastFirstShowMs = -1;
        private long _lastFirstSpeechMs = -1;

        public PetCore(AppConfig cfg, EventStore events, ISpeechService speech)
        {
            _cfg = cfg;
            _events = events;
            _speech = speech;
            _startedAtMs = Clock.UtcMs();
        }

        public AppConfig Config
        {
            get { return _cfg; }
        }

        public ISpeechService Speech
        {
            get { return _speech; }
        }

        public long StartedAtMs
        {
            get { return _startedAtMs; }
        }

        public long ReadyAtMs
        {
            get
            {
                lock (_gate) return _readyAtMs;
            }
        }

        public long LastTickMs
        {
            get
            {
                lock (_gate) return _lastTickMs;
            }
        }

        public bool ServerRunning
        {
            get
            {
                lock (_gate) return _serverRunning;
            }
            set
            {
                lock (_gate) { _serverRunning = value; _stateVersion++; }
            }
        }

        public long GetLastEventId()
        {
            lock (_gate) return _events.LastId;
        }

        public bool ShutdownRequested
        {
            get
            {
                lock (_gate) return _shutdownRequested;
            }
        }

        public void MarkReady()
        {
            lock (_gate)
            {
                if (_readyAtMs == 0) _readyAtMs = Clock.UtcMs();
            }
        }

        public List<string> TakeUiCommands()
        {
            lock (_gate)
            {
                List<string> copy = new List<string>(_uiCommands);
                _uiCommands.Clear();
                return copy;
            }
        }

        public bool ConsumeConfigDirty()
        {
            lock (_gate)
            {
                bool dirty = _configDirty;
                _configDirty = false;
                return dirty;
            }
        }

        public AppConfig SnapshotConfig()
        {
            lock (_gate)
            {
                return _cfg.Clone();
            }
        }

        public void SetMoveMode(bool on)
        {
            lock (_gate)
            {
                if (_moveMode == on) return;
                _moveMode = on;
                _stateVersion++;
            }
        }

        public void NotifyConfigChanged()
        {
            lock (_gate)
            {
                _speech.Configure(_cfg.Speech);
                _stateVersion++;
                _visualVersion++;
            }
        }

        // ---------------------------------------------------------------- input

        public AcceptOutcome Accept(PetMessage msg)
        {
            lock (_gate)
            {
                RecentMessage existing;
                if (_recent.TryGetValue(msg.MessageId, out existing))
                {
                    if (string.Equals(existing.Text, msg.Text, StringComparison.Ordinal))
                    {
                        _duplicates++;
                        AcceptOutcome dup = new AcceptOutcome();
                        dup.Accepted = true;
                        dup.Duplicate = true;
                        dup.Message = msg;
                        dup.Status = existing.Status;
                        dup.Pending = _pending.Count;
                        Dictionary<string, object> extra = new Dictionary<string, object>(StringComparer.Ordinal);
                        extra["acceptedAt"] = existing.AcceptedAtMs;
                        extra["originalStatus"] = existing.Status;
                        dup.Extra = extra;
                        return dup;
                    }
                    _rejected++;
                    return AcceptFail(409, "duplicate-conflict", "messageId was already used with different text");
                }

                StreamChannel channel = GetOrCreateStreamLocked(msg.StreamId);
                if (msg.Generation <= channel.CancelledUpTo || msg.Generation < channel.CurrentGeneration)
                {
                    _rejected++;
                    AcceptOutcome stale = AcceptFail(409, "stale-generation",
                        "generation " + msg.Generation.ToString(CultureInfo.InvariantCulture) + " is not current");
                    Dictionary<string, object> extra = new Dictionary<string, object>(StringComparer.Ordinal);
                    extra["currentGeneration"] = channel.CurrentGeneration;
                    extra["cancelledUpTo"] = channel.CancelledUpTo;
                    stale.Extra = extra;
                    return stale;
                }

                long now = Clock.UtcMs();
                if (msg.ExpiresAtMs > 0 && msg.ExpiresAtMs <= now)
                {
                    _rejected++;
                    return AcceptFail(410, "expired", "expiresAt has already passed");
                }

                if (msg.Generation > channel.CurrentGeneration)
                {
                    channel.CurrentGeneration = msg.Generation;
                    int cancelled = DropStreamJobsBeforeLocked(msg.StreamId, msg.Generation, "generation-changed");
                    if (cancelled > 0)
                        Log.Info("core", "generation advanced stream=" + msg.StreamId + " gen=" + msg.Generation +
                                         " dropped=" + cancelled.ToString(CultureInfo.InvariantCulture));
                }

                if (_current != null && msg.Priority > _current.Message.Priority)
                {
                    Log.Info("core", "preempting current priority=" + _current.Message.Priority + " by=" + msg.Priority);
                    DropCurrentLocked("preempted");
                }

                PlaybackJob job = new PlaybackJob();
                job.InternalId = _nextJobId++;
                job.Message = msg;
                job.EnqueuedAtMs = now;
                job.State = "queued";
                _pending.Add(job);
                SortPendingLocked();

                while (_pending.Count > _cfg.MaxPendingMessages)
                {
                    PlaybackJob victim = _pending[_pending.Count - 1];
                    if (object.ReferenceEquals(victim, job))
                    {
                        _pending.Remove(job);
                        _rejected++;
                        return AcceptFail(429, "queue-full", "playback queue is full");
                    }
                    _pending.RemoveAt(_pending.Count - 1);
                    EmitDroppedLocked(victim, "superseded", -1);
                }

                RememberLocked(msg);
                _accepted++;
                _stateVersion++;
                Log.Info("queue", "accepted id=" + msg.MessageId + " stream=" + msg.StreamId +
                                  " gen=" + msg.Generation.ToString(CultureInfo.InvariantCulture) +
                                  " kind=" + msg.Kind + " prio=" + msg.Priority.ToString(CultureInfo.InvariantCulture) +
                                  " chars=" + msg.OriginalChars.ToString(CultureInfo.InvariantCulture) +
                                  " visible=" + msg.VisibleChars.ToString(CultureInfo.InvariantCulture) +
                                  " segments=" + msg.Segments.Count.ToString(CultureInfo.InvariantCulture) +
                                  (msg.Truncated ? " truncated=1" : ""));

                if (_current == null && now >= _gapUntil) StartNextLocked(now);

                AcceptOutcome outcome = new AcceptOutcome();
                outcome.Accepted = true;
                outcome.Message = msg;
                outcome.Status = job.State;
                outcome.Pending = _pending.Count;
                return outcome;
            }
        }

        public StreamOutcome UpdateStream(StreamStateInput input)
        {
            lock (_gate)
            {
                StreamChannel channel = GetOrCreateStreamLocked(input.StreamId);
                if (input.Seq <= channel.LastSeq)
                {
                    _rejected++;
                    StreamOutcome stale = new StreamOutcome();
                    stale.Ok = false;
                    stale.HttpStatus = 409;
                    stale.Error = "stale-seq";
                    stale.Detail = "seq " + input.Seq.ToString(CultureInfo.InvariantCulture) +
                                   " <= last " + channel.LastSeq.ToString(CultureInfo.InvariantCulture);
                    stale.Generation = channel.CurrentGeneration;
                    stale.Seq = channel.LastSeq;
                    stale.CancelledUpTo = channel.CancelledUpTo;
                    stale.Pending = _pending.Count;
                    return stale;
                }
                if (input.Generation < channel.CurrentGeneration)
                {
                    _rejected++;
                    StreamOutcome stale = new StreamOutcome();
                    stale.Ok = false;
                    stale.HttpStatus = 409;
                    stale.Error = "stale-generation";
                    stale.Detail = "generation " + input.Generation.ToString(CultureInfo.InvariantCulture) +
                                   " < current " + channel.CurrentGeneration.ToString(CultureInfo.InvariantCulture);
                    stale.Generation = channel.CurrentGeneration;
                    stale.Seq = channel.LastSeq;
                    stale.CancelledUpTo = channel.CancelledUpTo;
                    stale.Pending = _pending.Count;
                    return stale;
                }

                long now = Clock.UtcMs();
                int dropped = 0;
                channel.LastSeq = input.Seq;
                channel.LastStateAtMs = now;

                if (input.Generation > channel.CurrentGeneration)
                {
                    channel.CurrentGeneration = input.Generation;
                    dropped += DropStreamJobsBeforeLocked(input.StreamId, input.Generation, "generation-changed");
                }

                if (input.Cancelled)
                {
                    if (input.Generation > channel.CancelledUpTo) channel.CancelledUpTo = input.Generation;
                    dropped += DropStreamJobsBeforeLocked(input.StreamId, input.Generation + 1, "stream-cancelled");
                    channel.LeaseMs = 0;
                }
                else
                {
                    channel.LeaseMs = input.LeaseMs;
                    channel.LastRenewMs = now;
                }

                PetEvent e = NewEventLocked("streamState", null);
                e.StreamId = input.StreamId;
                e.Generation = input.Generation;
                e.Reason = input.Cancelled ? "cancelled" : (input.LeaseMs > 0 ? "renew" : "active");
                e.LeaseMs = input.LeaseMs;
                e.DurationMs = dropped;
                EmitEventLocked(e);
                _stateVersion++;
                Log.Info("stream", "state stream=" + input.StreamId +
                                   " gen=" + input.Generation.ToString(CultureInfo.InvariantCulture) +
                                   " seq=" + input.Seq.ToString(CultureInfo.InvariantCulture) +
                                   (input.Cancelled ? " cancelled=1" : " lease=" + input.LeaseMs.ToString(CultureInfo.InvariantCulture)) +
                                   " dropped=" + dropped.ToString(CultureInfo.InvariantCulture));

                StreamOutcome outcome = new StreamOutcome();
                outcome.Ok = true;
                outcome.Generation = channel.CurrentGeneration;
                outcome.Seq = channel.LastSeq;
                outcome.CancelledUpTo = channel.CancelledUpTo;
                outcome.DroppedMessages = dropped;
                outcome.Pending = _pending.Count;
                return outcome;
            }
        }

        public ControlOutcome Control(ControlInput input)
        {
            lock (_gate)
            {
                string action = input.Action == null ? "" : input.Action;
                ControlOutcome outcome = new ControlOutcome();
                outcome.Action = action;
                switch (action)
                {
                    case "show":
                        _cfg.Visible = true;
                        _configDirty = true;
                        break;
                    case "hide":
                        _cfg.Visible = false;
                        _configDirty = true;
                        break;
                    case "toggle-visible":
                        _cfg.Visible = !_cfg.Visible;
                        _configDirty = true;
                        break;
                    case "mute":
                        SetMutedLocked(true);
                        break;
                    case "unmute":
                        SetMutedLocked(false);
                        break;
                    case "toggle-mute":
                        SetMutedLocked(!_cfg.Muted);
                        break;
                    case "skip":
                        SkipAllLocked();
                        break;
                    case "move-mode":
                        _moveMode = input.HasOn ? input.On : !_moveMode;
                        // Move mode is persisted, so a drag stays available after
                        // a restart instead of silently reverting to click-through.
                        _cfg.PetMoveMode = _moveMode;
                        _configDirty = true;
                        break;
                    case "click-through":
                        _cfg.ClickThrough = input.HasOn ? input.On : !_cfg.ClickThrough;
                        _configDirty = true;
                        break;
                    case "always-on-top":
                        _cfg.AlwaysOnTop = input.HasOn ? input.On : !_cfg.AlwaysOnTop;
                        _configDirty = true;
                        break;
                    case "speech":
                        ApplySpeechControlLocked(input);
                        break;
                    case "settings":
                        _uiCommands.Add("settings");
                        break;
                    case "quit":
                        _uiCommands.Add("quit");
                        _shutdownRequested = true;
                        break;
                    default:
                        outcome.Ok = false;
                        outcome.HttpStatus = 400;
                        outcome.Error = "unknown-action";
                        outcome.Detail = "unsupported control action";
                        return outcome;
                }
                _stateVersion++;
                _visualVersion++;
                outcome.Ok = true;
                outcome.State = StateJsonLocked();
                Log.Info("control", "action=" + action + " muted=" + (_cfg.Muted ? "1" : "0") +
                                   " visible=" + (_cfg.Visible ? "1" : "0") +
                                   " moveMode=" + (_moveMode ? "1" : "0"));
                return outcome;
            }
        }

        // ---------------------------------------------------------------- ticks

        public void Tick(long now)
        {
            lock (_gate)
            {
                _lastTickMs = now;
                WatchLeasesLocked(now);
                CheckExpiriesLocked(now);

                if (_current == null)
                {
                    if (_pending.Count > 0 && now >= _gapUntil) StartNextLocked(now);
                }
                else
                {
                    HandleCurrentLocked(now);
                    if (_current == null && _pending.Count > 0 && now >= _gapUntil) StartNextLocked(now);
                }
            }
        }

        // --------------------------------------------------------------- output

        public PetVisual GetVisual()
        {
            lock (_gate)
            {
                PetVisual v = new PetVisual();
                v.Version = _visualVersion;
                PlaybackJob job = _current;
                if (job != null && _segmentActive)
                {
                    v.BubbleVisible = true;
                    v.SegmentIndex = job.SegmentIndex;
                    v.SegmentCount = job.Message.Segments.Count;
                    if (job.SegmentIndex >= 0 && job.SegmentIndex < job.Message.Segments.Count)
                        v.BubbleText = job.Message.Segments[job.SegmentIndex];
                    v.Emotion = job.Message.Emotion;
            v.Expression = job.Message.Expression;
                    // A model that only sends an emotion still gets a drawing:
                    // the app maps the eight moods onto the pack expression names.
                    if (string.IsNullOrEmpty(v.Expression)) v.Expression = ExpressionFor(v.Emotion);
            v.Motion = job.Message.Motion;
                    v.Muted = _cfg.Muted;
                    v.Truncated = job.Message.Truncated;
                    v.MessageId = job.Message.MessageId;
                    v.StreamId = job.Message.StreamId;
                    v.Generation = job.Message.Generation;
                    v.Speaking = _speechStarted && !_speechDone;
                }
                return v;
            }
        }


        /// <summary>Emotion → expression name, for clients that send no expression.</summary>
        private static string ExpressionFor(string emotion)
        {
            switch ((emotion ?? "").ToLowerInvariant())
            {
                case "happy": return "happy";
                case "excited": return "laugh";
                case "sad": return "sad";
                case "surprised": return "surprised";
                case "puzzled": return "thinking";
                case "curious": return "thinking";
                case "calm": return "sleepy";
                default: return "neutral";
            }
        }

        public PetUiState GetUiState()
        {
            lock (_gate)
            {
                PetUiState s = new PetUiState();
                s.Visible = _cfg.Visible;
                s.ClickThrough = _cfg.ClickThrough;
                s.MoveMode = _moveMode;
                s.AlwaysOnTop = _cfg.AlwaysOnTop;
                s.Muted = _cfg.Muted;
                s.ExcludeFromCapture = _cfg.ExcludeFromCapture;
                s.ImagePath = _cfg.ImagePath;
                s.PetSize = _cfg.PetSize;
                s.BubbleWidth = _cfg.BubbleWidth;
                s.SpeechEngine = _cfg.Speech.Engine;
                s.Version = _stateVersion;
                return s;
            }
        }

        public IDictionary<string, object> GetStatusJson()
        {
            lock (_gate)
            {
                long now = Clock.UtcMs();
                Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);

                Dictionary<string, object> protocol = new Dictionary<string, object>(StringComparer.Ordinal);
                protocol["name"] = AppInfo.ProtocolName;
                protocol["version"] = Protocol.Version;
                protocol["minVersion"] = 1;
                d["protocol"] = protocol;

                Dictionary<string, object> app = new Dictionary<string, object>(StringComparer.Ordinal);
                app["name"] = AppInfo.Name;
                app["version"] = AppInfo.Version;
                app["profile"] = _cfg.Profile;
                d["app"] = app;

                Dictionary<string, object> instance = new Dictionary<string, object>(StringComparer.Ordinal);
                instance["installId"] = _cfg.InstallId;
                instance["pid"] = Process.GetCurrentProcess().Id;
                instance["startedAt"] = _startedAtMs;
                instance["readyAt"] = _readyAtMs;
                instance["uptimeMs"] = now - _startedAtMs;
                d["instance"] = instance;

                Dictionary<string, object> server = new Dictionary<string, object>(StringComparer.Ordinal);
                server["address"] = "127.0.0.1";
                server["port"] = _cfg.Port;
                server["running"] = _serverRunning;
                server["authRequired"] = _cfg.RequireToken;
                server["token"] = _cfg.RequireToken ? "required" : "disabled";
                d["server"] = server;

                Dictionary<string, object> caps = new Dictionary<string, object>(StringComparer.Ordinal);
                caps["maxTextChars"] = _cfg.MaxTextChars;
                caps["segmentChars"] = _cfg.SegmentChars;
                caps["displayBudgetChars"] = _cfg.DisplayBudgetChars;
                caps["maxBodyBytes"] = Protocol.MaxBodyBytes;
                caps["maxPendingMessages"] = _cfg.MaxPendingMessages;
                caps["eventHistory"] = _cfg.MaxEventHistory;
                caps["eventsWithText"] = _cfg.IncludeEventText;
                caps["kinds"] = new List<object>(Protocol.Kinds);
                caps["emotions"] = new List<object>(Protocol.Emotions);
                caps["speechEngines"] = new List<object>(new object[] { "sapi", "silent", "cloud" });
                caps["controlActions"] = new List<object>(Protocol.ControlActions);
                d["capabilities"] = caps;

                d["state"] = StateJsonLocked();
                d["playback"] = PlaybackJsonLocked();
                d["stats"] = StatsJsonLocked();
                return d;
            }
        }

        public IDictionary<string, object> GetEventsJson(long after, int limit)
        {
            lock (_gate)
            {
                bool cursorReset;
                List<PetEvent> items = _events.After(after, limit, out cursorReset);
                List<object> list = new List<object>(items.Count);
                for (int i = 0; i < items.Count; i++) list.Add(items[i].ToJson(_cfg.IncludeEventText));
                Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
                d["events"] = list;
                d["next"] = items.Count == 0 ? after : items[items.Count - 1].Id;
                d["last"] = _events.LastId;
                d["firstAvailable"] = _events.FirstId;
                d["cursorReset"] = cursorReset;
                d["count"] = list.Count;
                return d;
            }
        }

        // ------------------------------------------------------------- playback

        private void StartNextLocked(long now)
        {
            if (_pending.Count == 0) return;
            PlaybackJob job = _pending[0];
            _pending.RemoveAt(0);
            _current = job;
            job.StartedAtMs = now;
            job.State = "playing";
            TouchRecentLocked(job.Message.MessageId, "playing");
            StartSegmentLocked(now);
        }

        private void StartSegmentLocked(long now)
        {
            PlaybackJob job = _current;
            if (job == null) return;
            if (job.Message.ExpiresAtMs > 0 && now > job.Message.ExpiresAtMs)
            {
                DropCurrentLocked("expired");
                return;
            }
            int next = job.SegmentIndex + 1;
            if (next >= job.Message.Segments.Count)
            {
                CompleteCurrentLocked(now);
                return;
            }
            if (next == 0 && job.Message.StartByMs > 0 && now > job.Message.StartByMs)
            {
                DropCurrentLocked("start-by-passed");
                return;
            }

            job.SegmentIndex = next;
            string text = job.Message.Segments[next];
            _segmentActive = true;
            _segmentStartedAt = now;
            _segmentMinEnd = now + ComputeReadMsLocked(text);
            ResetSegmentSpeechLocked();

            long firstShowLatency = -1;
            if (job.ShownSegments == 0)
            {
                firstShowLatency = Math.Max(0, Clock.UtcMs() - job.Message.ReceivedAtMs);
                _lastFirstShowMs = firstShowLatency;
            }

            PetEvent shown = NewEventLocked("bubbleShown", job);
            shown.SegmentIndex = next;
            shown.Text = text;
            shown.Chars = TextSegmenter.CountChars(text);
            shown.LatencyMs = firstShowLatency;
            EmitEventLocked(shown);
            Log.Text("playback", "bubbleShown id=" + job.Message.MessageId + " seg=" + next, text, null);

            job.ShownSegments++;
            _segmentsShown++;
            _stateVersion++;

            if (job.Message.Speak)
            {
                if (_cfg.Muted)
                {
                    EmitSpeechSkippedLocked(job, next, "muted");
                }
                else
                {
                    SpeechRuntimeInfo info = _speech.Runtime;
                    if (job.Message.StreamId == "pet-editor")
                    {
                        // The worker applies the settings draft before this queued speech command.
                        StartSpeechLocked(job, next, text, now, info);
                    }
                    else if (!info.Available)
                    {
                        EmitSpeechSkippedLocked(job, next, "speech-unavailable" +
                            (string.IsNullOrEmpty(info.LastError) ? "" : ":" + info.LastError));
                    }
                    else if (info.Engine == "silent")
                    {
                        EmitSpeechSkippedLocked(job, next, "engine-silent");
                    }
                    else
                    {
                        StartSpeechLocked(job, next, text, now, info);
                    }
                }
            }
            _visualVersion++;
        }

        private void HandleCurrentLocked(long now)
        {
            PlaybackJob job = _current;
            if (job == null) return;
            if (job.Message.ExpiresAtMs > 0 && now > job.Message.ExpiresAtMs)
            {
                DropCurrentLocked("expired");
                return;
            }
            if (!_segmentActive) return;

            if (_speechPending)
            {
                if (_speechStarted)
                {
                    if (_segmentWatchdog > 0 && now > _segmentWatchdog)
                        ForceSpeechDoneLocked("speech-timeout", now);
                }
                else if (_segmentSpeechDeadline > 0 && now > _segmentSpeechDeadline)
                {
                    ForceSpeechDoneLocked("speech-timeout", now);
                }
            }

            bool canAdvance = _speechDone && now >= _segmentMinEnd;
            if (!canAdvance && now - _segmentStartedAt > 30000)
            {
                ForceSpeechDoneLocked("segment-hold-timeout", now);
                canAdvance = true;
            }
            if (canAdvance) EndSegmentLocked(now);
        }

        private void EndSegmentLocked(long now)
        {
            PlaybackJob job = _current;
            if (job == null) return;
            if (_segmentActive)
            {
                PetEvent hidden = NewEventLocked("bubbleHidden", job);
                hidden.SegmentIndex = job.SegmentIndex;
                hidden.Reason = "segment-end";
                EmitEventLocked(hidden);
            }
            _segmentActive = false;
            if (job.Message.ExpiresAtMs > 0 && now > job.Message.ExpiresAtMs)
            {
                DropCurrentLocked("expired");
                return;
            }
            if (job.SegmentIndex + 1 >= job.Message.Segments.Count)
            {
                CompleteCurrentLocked(now);
                return;
            }
            StartSegmentLocked(now);
        }

        private void CompleteCurrentLocked(long now)
        {
            PlaybackJob job = _current;
            if (job == null) return;
            job.State = "completed";
            _completed++;
            PetEvent e = NewEventLocked("completed", job);
            e.SegmentIndex = job.SegmentIndex;
            e.SegmentCount = job.Message.Segments.Count;
            e.DurationMs = Math.Max(0, now - job.StartedAtMs);
            EmitEventLocked(e);
            TouchRecentLocked(job.Message.MessageId, "completed");
            Log.Info("playback", "completed id=" + job.Message.MessageId + " segments=" + job.ShownSegments +
                                   " ms=" + e.DurationMs.ToString(CultureInfo.InvariantCulture));
            _current = null;
            _segmentActive = false;
            ResetSegmentSpeechLocked();
            _gapUntil = now + 40;
            _stateVersion++;
            _visualVersion++;
        }

        private void DropCurrentLocked(string reason)
        {
            PlaybackJob job = _current;
            if (job == null) return;
            StopSpeechLocked(reason);
            if (_segmentActive)
            {
                PetEvent hidden = NewEventLocked("bubbleHidden", job);
                hidden.SegmentIndex = job.SegmentIndex;
                hidden.Reason = reason;
                EmitEventLocked(hidden);
            }
            _segmentActive = false;
            job.State = "dropped";
            _dropped++;
            PetEvent e = NewEventLocked("dropped", job);
            e.SegmentIndex = job.SegmentIndex;
            e.SegmentCount = job.Message.Segments.Count;
            e.Reason = reason;
            EmitEventLocked(e);
            TouchRecentLocked(job.Message.MessageId, "dropped");
            Log.Info("playback", "dropped id=" + job.Message.MessageId + " reason=" + reason +
                                   " atSegment=" + job.SegmentIndex.ToString(CultureInfo.InvariantCulture));
            _current = null;
            _gapUntil = Clock.UtcMs();
            _stateVersion++;
            _visualVersion++;
        }

        private void EmitDroppedLocked(PlaybackJob job, string reason, int atSegment)
        {
            if (job == null) return;
            job.State = "dropped";
            _dropped++;
            PetEvent e = NewEventLocked("dropped", job);
            e.SegmentIndex = atSegment;
            e.SegmentCount = job.Message.Segments.Count;
            e.Reason = reason;
            EmitEventLocked(e);
            TouchRecentLocked(job.Message.MessageId, "dropped");
            Log.Info("playback", "dropped id=" + job.Message.MessageId + " reason=" + reason + " queued=1");
            _stateVersion++;
        }

        private void SkipAllLocked()
        {
            DropCurrentLocked("skip");
            while (_pending.Count > 0)
            {
                PlaybackJob job = _pending[_pending.Count - 1];
                _pending.RemoveAt(_pending.Count - 1);
                EmitDroppedLocked(job, "skip", -1);
            }
            _gapUntil = Clock.UtcMs();
        }

        private int DropStreamJobsBeforeLocked(string streamId, long keepGeneration, string reason)
        {
            int dropped = 0;
            for (int i = _pending.Count - 1; i >= 0; i--)
            {
                PlaybackJob job = _pending[i];
                if (string.Equals(job.Message.StreamId, streamId, StringComparison.Ordinal) &&
                    job.Message.Generation < keepGeneration)
                {
                    _pending.RemoveAt(i);
                    EmitDroppedLocked(job, reason, -1);
                    dropped++;
                }
            }
            if (_current != null &&
                string.Equals(_current.Message.StreamId, streamId, StringComparison.Ordinal) &&
                _current.Message.Generation < keepGeneration)
            {
                DropCurrentLocked(reason);
                dropped++;
            }
            return dropped;
        }

        private void WatchLeasesLocked(long now)
        {
            foreach (KeyValuePair<string, StreamChannel> pair in _streams)
            {
                StreamChannel ch = pair.Value;
                if (ch.LeaseMs <= 0) continue;
                if (now - ch.LastRenewMs <= ch.LeaseMs) continue;
                ch.LeaseMs = 0;
                if (ch.CurrentGeneration > ch.CancelledUpTo) ch.CancelledUpTo = ch.CurrentGeneration;
                int dropped = DropStreamJobsBeforeLocked(ch.StreamId, ch.CurrentGeneration + 1, "lease-expired");
                PetEvent e = NewEventLocked("leaseExpired", null);
                e.StreamId = ch.StreamId;
                e.Generation = ch.CurrentGeneration;
                e.Reason = "lease-timeout";
                e.DurationMs = Math.Max(0, now - ch.LastRenewMs);
                EmitEventLocked(e);
                Log.Warn("core", "lease expired stream=" + ch.StreamId + " gen=" + ch.CurrentGeneration +
                                  " dropped=" + dropped.ToString(CultureInfo.InvariantCulture));
            }
        }

        private void CheckExpiriesLocked(long now)
        {
            if (_current != null && _current.Message.ExpiresAtMs > 0 && now > _current.Message.ExpiresAtMs)
                DropCurrentLocked("expired");

            for (int i = _pending.Count - 1; i >= 0; i--)
            {
                PlaybackJob job = _pending[i];
                bool drop = false;
                string reason = null;
                if (job.Message.ExpiresAtMs > 0 && now > job.Message.ExpiresAtMs)
                {
                    drop = true;
                    reason = "expired";
                }
                else if (job.Message.StartByMs > 0 && now > job.Message.StartByMs)
                {
                    drop = true;
                    reason = "start-by-passed";
                }
                if (drop)
                {
                    _pending.RemoveAt(i);
                    EmitDroppedLocked(job, reason, -1);
                }
            }
        }

        private long ComputeReadMsLocked(string text)
        {
            int chars = TextSegmenter.CountChars(text);
            long ms = chars * (long)_cfg.ReadMsPerChar;
            if (ms > 6000) ms = 6000;
            if (ms < _cfg.MinReadMs) ms = _cfg.MinReadMs;
            return ms;
        }

        // ---------------------------------------------------------------- speech

        private void StartSpeechLocked(PlaybackJob job, int index, string text, long now, SpeechRuntimeInfo info)
        {
            object token = new object();
            _speechToken = token;
            _speechPending = true;
            _speechDone = false;
            _speechStarted = false;
            _segmentSpeechDeadline = now + (info.Engine == "cloud" ? _cfg.Speech.CloudTimeoutMs + 1500 : 8000);
            _segmentWatchdog = 0;
            _speech.Start(text, job.Message.Emotion, token, OnSpeechStarted, OnSpeechCompleted, OnSpeechFailed);
        }

        private void OnSpeechStarted(object token, long utcMs)
        {
            lock (_gate)
            {
                if (!object.ReferenceEquals(_speechToken, token)) return;
                PlaybackJob job = _current;
                if (job == null) return;
                _speechPending = false;
                _speechStarted = true;
                _speechDone = false;
                _speechStartedAtMs = Clock.UtcMs();
                long latency = Math.Max(0, _speechStartedAtMs - job.Message.ReceivedAtMs);
                if (job.ShownSegments <= 1) _lastFirstSpeechMs = latency;
                _segmentWatchdog = _speechStartedAtMs + Math.Max(8000, ComputeReadMsLocked(job.Message.Segments[job.SegmentIndex]) * 4);
                PetEvent e = NewEventLocked("speechStarted", job);
                e.SegmentIndex = job.SegmentIndex;
                e.Text = job.Message.Segments[job.SegmentIndex];
                e.Chars = TextSegmenter.CountChars(e.Text);
                e.LatencyMs = latency;
                EmitEventLocked(e);
                _speechStarts++;
                Log.Text("speech", "started id=" + job.Message.MessageId + " seg=" + job.SegmentIndex,
                    e.Text, "latency=" + latency.ToString(CultureInfo.InvariantCulture));
                _visualVersion++;
            }
        }

        private void OnSpeechCompleted(object token, long utcMs)
        {
            lock (_gate)
            {
                if (!object.ReferenceEquals(_speechToken, token)) return;
                PlaybackJob job = _current;
                if (job == null) return;
                long now = Clock.UtcMs();
                if (!_speechStarted)
                {
                    _speechStarted = true;
                    _speechStartedAtMs = now;
                }
                _speechPending = false;
                _speechDone = true;
                _speechToken = null;
                _segmentMinEnd = Math.Max(_segmentMinEnd, now + 150);
                PetEvent e = NewEventLocked("speechEnded", job);
                e.SegmentIndex = job.SegmentIndex;
                e.Reason = "completed";
                e.DurationMs = Math.Max(0, now - _speechStartedAtMs);
                EmitEventLocked(e);
                Log.Text("speech", "ended id=" + job.Message.MessageId + " seg=" + job.SegmentIndex,
                    job.Message.Segments[job.SegmentIndex], "ms=" + e.DurationMs.ToString(CultureInfo.InvariantCulture));
                _visualVersion++;
            }
        }

        private void OnSpeechFailed(object token, string reason)
        {
            lock (_gate)
            {
                if (!object.ReferenceEquals(_speechToken, token)) return;
                PlaybackJob job = _current;
                if (job == null) return;
                _speechPending = false;
                _speechDone = true;
                _speechStarted = false;
                _speechToken = null;
                _speechFails++;
                PetEvent e = NewEventLocked("speechFailed", job);
                e.SegmentIndex = job.SegmentIndex;
                e.Reason = string.IsNullOrEmpty(reason) ? "speech-failed" : reason;
                EmitEventLocked(e);
                Log.Warn("speech", "failed id=" + job.Message.MessageId + " seg=" + job.SegmentIndex +
                                   " reason=" + e.Reason);
                _visualVersion++;
            }
        }

        private void EmitSpeechSkippedLocked(PlaybackJob job, int index, string reason)
        {
            PetEvent e = NewEventLocked("speechSkipped", job);
            e.SegmentIndex = index;
            e.Reason = reason;
            e.Text = job.Message.Segments[index];
            e.Chars = TextSegmenter.CountChars(e.Text);
            EmitEventLocked(e);
            Log.Text("speech", "skipped id=" + job.Message.MessageId + " seg=" + index, e.Text, reason);
        }

        private void StopSpeechLocked(string reason)
        {
            bool wasStarted = _speechStarted;
            bool wasPending = _speechPending || _speechStarted;
            _speech.Stop();
            _speechPending = false;
            _speechDone = true;
            _speechStarted = false;
            _speechToken = null;
            if (wasPending && _current != null)
            {
                PetEvent e = NewEventLocked(wasStarted ? "speechEnded" : "speechSkipped", _current);
                e.SegmentIndex = _current.SegmentIndex;
                e.Reason = reason;
                if (wasStarted) e.DurationMs = Math.Max(0, Clock.UtcMs() - _speechStartedAtMs);
                EmitEventLocked(e);
                Log.Warn("speech", "stopped id=" + _current.Message.MessageId + " reason=" + reason);
            }
            _visualVersion++;
        }

        private void ForceSpeechDoneLocked(string reason, long now)
        {
            bool wasStarted = _speechStarted;
            PlaybackJob job = _current;
            if (job == null) return;
            _speech.Stop();
            _speechPending = false;
            _speechDone = true;
            _speechStarted = false;
            _speechToken = null;
            _speechFails++;
            PetEvent e = NewEventLocked(wasStarted ? "speechEnded" : "speechFailed", job);
            e.SegmentIndex = job.SegmentIndex;
            e.Reason = reason;
            if (wasStarted) e.DurationMs = Math.Max(0, now - _speechStartedAtMs);
            EmitEventLocked(e);
            Log.Warn("speech", "timeout id=" + job.Message.MessageId + " reason=" + reason);
            if (_segmentMinEnd > now) _segmentMinEnd = now;
            _visualVersion++;
        }

        private void ResetSegmentSpeechLocked()
        {
            _speechPending = false;
            _speechStarted = false;
            _speechDone = true;
            _speechToken = null;
            _segmentSpeechDeadline = 0;
            _segmentWatchdog = 0;
        }

        private void SetMutedLocked(bool mute)
        {
            if (_cfg.Muted == mute) return;
            _cfg.Muted = mute;
            _configDirty = true;
            if (mute && _current != null && (_speechPending || _speechStarted))
                StopSpeechLocked("muted");
            _visualVersion++;
            _stateVersion++;
        }

        private void ApplySpeechControlLocked(ControlInput input)
        {
            if (!string.IsNullOrEmpty(input.Engine)) _cfg.Speech.Engine = input.Engine;
            if (!string.IsNullOrEmpty(input.CloudMode)) _cfg.Speech.CloudMode = input.CloudMode;
            if (!string.IsNullOrEmpty(input.Voice)) _cfg.Speech.Voice = input.Voice;
            if (input.Rate != int.MinValue) _cfg.Speech.Rate = input.Rate;
            if (input.Volume != int.MinValue) _cfg.Speech.Volume = input.Volume;
            if (input.CloudTimeoutMs != int.MinValue) _cfg.Speech.CloudTimeoutMs = input.CloudTimeoutMs;
            if (input.CloudStubDelayMs != int.MinValue) _cfg.Speech.CloudStubDelayMs = input.CloudStubDelayMs;
            _configDirty = true;
            _speech.Configure(_cfg.Speech);
            if (_cfg.Speech.Engine == "silent" && _current != null && (_speechPending || _speechStarted))
                StopSpeechLocked("engine-changed");
            _stateVersion++;
        }

        // --------------------------------------------------------------- helpers

        private StreamChannel GetOrCreateStreamLocked(string streamId)
        {
            StreamChannel ch;
            if (_streams.TryGetValue(streamId, out ch)) return ch;
            ch = new StreamChannel();
            ch.StreamId = streamId;
            ch.CancelledUpTo = -1;
            ch.LastSeq = -1;
            _streams[streamId] = ch;
            return ch;
        }

        private void SortPendingLocked()
        {
            _pending.Sort(delegate(PlaybackJob a, PlaybackJob b)
            {
                int byPriority = b.Message.Priority.CompareTo(a.Message.Priority);
                if (byPriority != 0) return byPriority;
                return a.EnqueuedAtMs.CompareTo(b.EnqueuedAtMs);
            });
        }

        private void RememberLocked(PetMessage msg)
        {
            RecentMessage recent = new RecentMessage();
            recent.MessageId = msg.MessageId;
            recent.Text = msg.Text;
            recent.AcceptedAtMs = Clock.UtcMs();
            recent.Status = "queued";
            _recent[msg.MessageId] = recent;
            _recentOrder.Enqueue(msg.MessageId);
            while (_recentOrder.Count > 500)
            {
                string old = _recentOrder.Dequeue();
                _recent.Remove(old);
            }
        }

        private void TouchRecentLocked(string messageId, string status)
        {
            if (string.IsNullOrEmpty(messageId)) return;
            RecentMessage recent;
            if (_recent.TryGetValue(messageId, out recent)) recent.Status = status;
        }

        private PetEvent NewEventLocked(string type, PlaybackJob job)
        {
            PetEvent e = new PetEvent();
            e.Type = type;
            e.Ts = Clock.UtcMs();
            if (job != null)
            {
                e.MessageId = job.Message.MessageId;
                e.StreamId = job.Message.StreamId;
                e.Generation = job.Message.Generation;
                e.SegmentCount = job.Message.Segments.Count;
            }
            return e;
        }

        private void EmitEventLocked(PetEvent e)
        {
            _events.Add(e);
        }

        private IDictionary<string, object> StateJsonLocked()
        {
            Dictionary<string, object> s = new Dictionary<string, object>(StringComparer.Ordinal);
            s["visible"] = _cfg.Visible;
            s["muted"] = _cfg.Muted;
            s["clickThrough"] = _cfg.ClickThrough;
            s["moveMode"] = _moveMode;
            s["alwaysOnTop"] = _cfg.AlwaysOnTop;
            s["speechEngine"] = _cfg.Speech.Engine;
            s["speechAvailable"] = _speech.Runtime.Available;
            s["speechVoice"] = _speech.Runtime.Voice;
            s["speechLastError"] = _speech.Runtime.LastError;
            s["cloudMode"] = _cfg.Speech.CloudMode;
            s["speechCloudTimeoutMs"] = _cfg.Speech.CloudTimeoutMs;
            s["speechCloudStubDelayMs"] = _cfg.Speech.CloudStubDelayMs;
            s["image"] = string.IsNullOrEmpty(_cfg.ImagePath) ? "builtin" : _cfg.ImagePath;
            s["petSize"] = _cfg.PetSize;
            s["bubbleWidth"] = _cfg.BubbleWidth;
            return s;
        }

        private IDictionary<string, object> PlaybackJsonLocked()
        {
            Dictionary<string, object> p = new Dictionary<string, object>(StringComparer.Ordinal);
            PlaybackJob job = _current;
            if (job != null)
            {
                Dictionary<string, object> c = new Dictionary<string, object>(StringComparer.Ordinal);
                c["messageId"] = job.Message.MessageId;
                c["streamId"] = job.Message.StreamId;
                c["generation"] = job.Message.Generation;
                c["kind"] = job.Message.Kind;
                c["priority"] = job.Message.Priority;
                c["segmentIndex"] = job.SegmentIndex;
                c["segmentCount"] = job.Message.Segments.Count;
                c["shownSegments"] = job.ShownSegments;
                c["speech"] = job.Message.Speak && !_cfg.Muted;
                c["startedAt"] = job.StartedAtMs;
                c["expiresAt"] = job.Message.ExpiresAtMs;
                p["current"] = c;
            }
            else
            {
                p["current"] = null;
            }
            p["pending"] = _pending.Count;
            p["lastEventId"] = _events.LastId;
            p["dropCount"] = _dropped;
            return p;
        }

        private IDictionary<string, object> StatsJsonLocked()
        {
            Dictionary<string, object> s = new Dictionary<string, object>(StringComparer.Ordinal);
            s["accepted"] = _accepted;
            s["duplicates"] = _duplicates;
            s["rejected"] = _rejected;
            s["completed"] = _completed;
            s["dropped"] = _dropped;
            s["segmentsShown"] = _segmentsShown;
            s["speechStarted"] = _speechStarts;
            s["speechFailed"] = _speechFails;
            s["lastFirstShowMs"] = _lastFirstShowMs;
            s["lastFirstSpeechMs"] = _lastFirstSpeechMs;
            s["lastTick"] = _lastTickMs;
            return s;
        }

        private static AcceptOutcome AcceptFail(int status, string error, string detail)
        {
            AcceptOutcome outcome = new AcceptOutcome();
            outcome.Accepted = false;
            outcome.HttpStatus = status;
            outcome.Error = error;
            outcome.Detail = detail;
            return outcome;
        }
    }
}
