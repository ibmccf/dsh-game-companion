using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace DshPet
{
    /// <summary>Outcome of validating one inbound protocol body.</summary>
    public sealed class Validation
    {
        public bool Ok = true;
        public int HttpStatus = 200;
        public string Error = "";
        public string Detail = "";
        public IDictionary<string, object> Body;
        public PetMessage Message;
        public StreamStateInput StreamState;
        public ControlInput Control;

        public static Validation Fail(int status, string error, string detail)
        {
            Validation v = new Validation();
            v.Ok = false;
            v.HttpStatus = status;
            v.Error = error;
            v.Detail = detail;
            return v;
        }
    }

    public sealed class StreamStateInput
    {
        public string StreamId = "";
        public long Generation;
        public long Seq;
        public int LeaseMs;
        public bool Cancelled;
        public string Reason = "";
    }

    public sealed class ControlInput
    {
        public string Action = "";
        public bool HasOn;
        public bool On;
        public string Engine = "";
        public string CloudMode = "";
        public string Voice = "";
        public int Rate = int.MinValue;
        public int Volume = int.MinValue;
        public int CloudTimeoutMs = int.MinValue;
        public int CloudStubDelayMs = int.MinValue;
        public string Reason = "";
    }

    /// <summary>
    /// Protocol v1 parsing and validation. Everything inbound is untrusted: field
    /// presence, JSON type, length, character set, whitelists and deadlines are
    /// checked here before the core sees a message. Text is always plain text.
    /// </summary>
    public static class Protocol
    {
        public const int Version = 1;
        public const int MaxBodyBytes = 32 * 1024;
        public const int MaxMessageIdLength = 128;
        public const int MaxStreamIdLength = 64;

        public static readonly string[] Kinds = new string[]
        {
            "comment", "hint", "system", "test", "alert", "narrative"
        };

        public static readonly string[] Emotions = new string[]
        {
            "neutral", "happy", "curious", "surprised", "sad", "excited", "puzzled", "calm"
        };

        /// <summary>
        /// Expression and motion names a V4 pack can draw. Kept separate from
        /// `Emotions`: an emotion is a mood the app already had, an expression
        /// is a drawing, and a pack may be missing either without breaking.
        /// </summary>
        public static readonly string[] Expressions = new string[]
        {
            "neutral", "happy", "sad", "angry", "surprised", "shy", "thinking", "loading", "sleepy", "laugh"
        };

        public static readonly string[] Motions = new string[]
        {
            "idle", "nod", "shake", "jump", "wave", "sleep"
        };

        public static readonly string[] ControlActions = new string[]
        {
            "show", "hide", "toggle-visible",
            "mute", "unmute", "toggle-mute",
            "skip",
            "move-mode",
            "click-through",
            "always-on-top",
            "speech",
            "settings",
            "quit"
        };

        public static Validation ValidateMessageBody(string body, AppConfig cfg, long nowMs)
        {
            IDictionary<string, object> d;
            Validation baseResult = ParseObjectBody(body, out d);
            if (baseResult != null) return baseResult;

            Validation v = new Validation();
            v.Body = d;

            object raw;
            string text;

            if (!TryRequiredString(d, "messageId", MaxMessageIdLength, out text, out raw))
                return FailField("messageId", raw, "missing or not a string");
            if (!IsSafeId(text))
                return FailField("messageId", raw, "invalid characters");
            string messageId = text;

            if (!TryRequiredString(d, "streamId", MaxStreamIdLength, out text, out raw))
                return FailField("streamId", raw, "missing or not a string");
            if (!IsSafeId(text))
                return FailField("streamId", raw, "invalid characters");
            string streamId = text;

            long generation;
            if (!Json.TryGet(d, "generation", out raw)) return FailField("generation", raw, "missing");
            if (!Json.TryToLong(raw, out generation) || generation < 0 || generation > 1000000000L)
                return FailField("generation", raw, "expected non-negative integer");

            if (!Json.TryGet(d, "text", out raw) || !(raw is string))
                return FailField("text", raw, "missing or not a string");
            string rawText = (string)raw;
            int graphemes = TextSegmenter.CountChars(rawText);
            if (graphemes == 0) return FailField("text", raw, "empty");
            if (graphemes > cfg.MaxTextChars)
                return Validation.Fail(413, "text-too-long", "text has " + graphemes.ToString(CultureInfo.InvariantCulture) +
                    " visible characters, limit is " + cfg.MaxTextChars.ToString(CultureInfo.InvariantCulture));
            if (HasControlChars(rawText)) return FailField("text", raw, "control characters are not allowed");

            string kind = "comment";
            if (Json.TryGet(d, "kind", out raw))
            {
                if (!(raw is string)) return FailField("kind", raw, "expected string");
                kind = (string)raw;
                if (!Contains(Kinds, kind)) return FailField("kind", raw, "unknown kind");
            }

            int priority = 50;
            if (Json.TryGet(d, "priority", out raw))
            {
                long p;
                if (!Json.TryToLong(raw, out p) || p < 0 || p > 100) return FailField("priority", raw, "expected 0..100 integer");
                priority = (int)p;
            }

            bool speak = true;
            if (Json.TryGet(d, "speak", out raw))
            {
                if (!(raw is bool)) return FailField("speak", raw, "expected boolean");
                speak = (bool)raw;
            }

            string emotion = "neutral";
            if (Json.TryGet(d, "emotion", out raw))
            {
                if (!(raw is string)) return FailField("emotion", raw, "expected string");
                emotion = (string)raw;
                if (!Contains(Emotions, emotion)) return FailField("emotion", raw, "unknown emotion");
            }

            string expression = "";
            if (Json.TryGet(d, "expression", out raw))
            {
                if (!(raw is string)) return FailField("expression", raw, "expected string");
                expression = (string)raw;
                if (expression.Length > 24) return FailField("expression", raw, "too long");
                if (!Contains(Expressions, expression)) return FailField("expression", raw, "unknown expression");
            }

            string motion = "";
            if (Json.TryGet(d, "motion", out raw))
            {
                if (!(raw is string)) return FailField("motion", raw, "expected string");
                motion = (string)raw;
                if (motion.Length > 24) return FailField("motion", raw, "too long");
                if (!Contains(Motions, motion)) return FailField("motion", raw, "unknown motion");
            }

            long startBy = 0;
            if (Json.TryGet(d, "startBy", out raw))
            {
                if (!Json.TryToLong(raw, out startBy) || startBy < 0) return FailField("startBy", raw, "expected epoch ms integer");
            }
            long expiresAt = 0;
            if (Json.TryGet(d, "expiresAt", out raw))
            {
                if (!Json.TryToLong(raw, out expiresAt) || expiresAt < 0) return FailField("expiresAt", raw, "expected epoch ms integer");
            }
            if (startBy > 0 && expiresAt > 0 && expiresAt < startBy) return FailField("expiresAt", raw, "expiresAt before startBy");
            if (expiresAt > 0 && expiresAt <= nowMs) return Validation.Fail(410, "expired", "message expiresAt already passed");
            if (startBy > 0 && startBy <= nowMs) return Validation.Fail(410, "start-by-passed", "message startBy already passed");

            PetMessage msg = new PetMessage();
            msg.MessageId = messageId;
            msg.StreamId = streamId;
            msg.Generation = generation;
            msg.Kind = kind;
            msg.Priority = priority;
            msg.Text = rawText;
            msg.Speak = speak;
            msg.Emotion = emotion;
            msg.Expression = expression;
            msg.Motion = motion;
            msg.StartByMs = startBy;
            msg.ExpiresAtMs = expiresAt;
            msg.ReceivedAtMs = nowMs;

            bool truncated;
            int originalChars;
            List<string> segments = TextSegmenter.Split(rawText, cfg.SegmentChars, cfg.DisplayBudgetChars, out truncated, out originalChars);
            if (segments.Count == 0) return FailField("text", raw, "no displayable text");
            msg.Segments = segments;
            msg.Truncated = truncated;
            msg.OriginalChars = originalChars;
            int visible = 0;
            for (int i = 0; i < segments.Count; i++) visible += TextSegmenter.CountChars(segments[i]);
            msg.VisibleChars = visible;
            if (visible > cfg.DisplayBudgetChars + 1)
                return Validation.Fail(500, "segment-budget-bug", "segmentation exceeded display budget");

            v.Message = msg;
            return v;
        }

        public static Validation ValidateStreamStateBody(string body, string pathStreamId)
        {
            IDictionary<string, object> d;
            Validation baseResult = ParseObjectBody(body, out d);
            if (baseResult != null) return baseResult;

            Validation v = new Validation();
            v.Body = d;
            object raw;

            string streamId = pathStreamId;
            if (Json.TryGet(d, "streamId", out raw))
            {
                if (!(raw is string)) return FailField("streamId", raw, "expected string");
                string bodyStreamId = (string)raw;
                if (!IsSafeId(bodyStreamId) || bodyStreamId.Length > MaxStreamIdLength)
                    return FailField("streamId", raw, "invalid characters");
                if (!string.IsNullOrEmpty(streamId) && !string.Equals(streamId, bodyStreamId, StringComparison.Ordinal))
                    return FailField("streamId", raw, "does not match path streamId");
                streamId = bodyStreamId;
            }
            if (string.IsNullOrEmpty(streamId)) return FailField("streamId", null, "missing");

            long generation;
            if (!Json.TryGet(d, "generation", out raw)) return FailField("generation", raw, "missing");
            if (!Json.TryToLong(raw, out generation) || generation < 0 || generation > 1000000000L)
                return FailField("generation", raw, "expected non-negative integer");

            long seq;
            if (!Json.TryGet(d, "seq", out raw)) return FailField("seq", raw, "missing");
            if (!Json.TryToLong(raw, out seq) || seq < 0) return FailField("seq", raw, "expected non-negative integer");

            int leaseMs = 0;
            if (Json.TryGet(d, "leaseMs", out raw))
            {
                long lease;
                if (!Json.TryToLong(raw, out lease) || lease < 0 || lease > 60000)
                    return FailField("leaseMs", raw, "expected 0..60000 integer");
                leaseMs = (int)lease;
            }

            bool cancelled = false;
            if (Json.TryGet(d, "cancelled", out raw))
            {
                if (!(raw is bool)) return FailField("cancelled", raw, "expected boolean");
                cancelled = (bool)raw;
            }
            string state = null;
            if (Json.TryGet(d, "state", out raw))
            {
                if (!(raw is string)) return FailField("state", raw, "expected string");
                state = (string)raw;
                if (state == "cancelled" || state == "cancelled-generation" || state == "stopped" || state == "stop")
                    cancelled = true;
                else if (state == "active" || state == "renew") cancelled = false;
                else return FailField("state", raw, "expected active|cancelled");
            }
            if (cancelled && leaseMs > 0) leaseMs = 0;

            string reason = "";
            if (Json.TryGet(d, "reason", out raw))
            {
                if (!(raw is string)) return FailField("reason", raw, "expected string");
                reason = (string)raw;
                if (reason.Length > 64) reason = reason.Substring(0, 64);
            }

            StreamStateInput input = new StreamStateInput();
            input.StreamId = streamId;
            input.Generation = generation;
            input.Seq = seq;
            input.LeaseMs = leaseMs;
            input.Cancelled = cancelled;
            input.Reason = reason;
            v.StreamState = input;
            return v;
        }

        public static Validation ValidateControlBody(string body)
        {
            IDictionary<string, object> d;
            Validation baseResult = ParseObjectBody(body, out d);
            if (baseResult != null) return baseResult;

            Validation v = new Validation();
            v.Body = d;
            object raw;

            if (!Json.TryGet(d, "action", out raw) || !(raw is string)) return FailField("action", raw, "missing or not a string");
            string action = (string)raw;
            if (!Contains(ControlActions, action)) return FailField("action", raw, "unknown action");

            ControlInput input = new ControlInput();
            input.Action = action;

            if (Json.TryGet(d, "on", out raw))
            {
                if (!(raw is bool)) return FailField("on", raw, "expected boolean");
                input.HasOn = true;
                input.On = (bool)raw;
            }

            if (Json.TryGet(d, "engine", out raw))
            {
                if (!(raw is string)) return FailField("engine", raw, "expected string");
                input.Engine = (string)raw;
                if (input.Engine != "sapi" && input.Engine != "silent" && input.Engine != "cloud")
                    return FailField("engine", raw, "expected sapi|silent|cloud");
            }

            if (Json.TryGet(d, "cloudMode", out raw))
            {
                if (!(raw is string)) return FailField("cloudMode", raw, "expected string");
                input.CloudMode = (string)raw;
                if (input.CloudMode != "stub" && input.CloudMode != "http" && input.CloudMode != "azure" && input.CloudMode != "qwen")
                    return FailField("cloudMode", raw, "expected stub|http|azure|qwen");
            }

            if (Json.TryGet(d, "voice", out raw))
            {
                if (!(raw is string)) return FailField("voice", raw, "expected string");
                input.Voice = (string)raw;
                if (input.Voice.Length > 128) return FailField("voice", raw, "too long");
            }

            if (Json.TryGet(d, "rate", out raw))
            {
                long rate;
                if (!Json.TryToLong(raw, out rate) || rate < -10 || rate > 10) return FailField("rate", raw, "expected -10..10 integer");
                input.Rate = (int)rate;
            }

            if (Json.TryGet(d, "volume", out raw))
            {
                long volume;
                if (!Json.TryToLong(raw, out volume) || volume < 0 || volume > 100) return FailField("volume", raw, "expected 0..100 integer");
                input.Volume = (int)volume;
            }

            if (Json.TryGet(d, "cloudTimeoutMs", out raw))
            {
                long timeout;
                if (!Json.TryToLong(raw, out timeout) || timeout < 100 || timeout > 15000)
                    return FailField("cloudTimeoutMs", raw, "expected 100..15000 integer");
                input.CloudTimeoutMs = (int)timeout;
            }

            if (Json.TryGet(d, "cloudStubDelayMs", out raw))
            {
                long delay;
                if (!Json.TryToLong(raw, out delay) || delay < 0 || delay > 30000)
                    return FailField("cloudStubDelayMs", raw, "expected 0..30000 integer");
                input.CloudStubDelayMs = (int)delay;
            }

            if (Json.TryGet(d, "reason", out raw))
            {
                if (!(raw is string)) return FailField("reason", raw, "expected string");
                input.Reason = (string)raw;
                if (input.Reason.Length > 64) input.Reason = input.Reason.Substring(0, 64);
            }

            v.Control = input;
            return v;
        }

        public static bool IsSafeId(string value)
        {
            if (string.IsNullOrEmpty(value)) return false;
            for (int i = 0; i < value.Length; i++)
            {
                char c = value[i];
                bool ok = (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9')
                          || c == '.' || c == '_' || c == ':' || c == '-';
                if (!ok) return false;
            }
            return true;
        }

        public static byte[] EncodeJson(object value)
        {
            return new UTF8Encoding(false).GetBytes(Json.Serialize(value));
        }

        private static Validation ParseObjectBody(string body, out IDictionary<string, object> d)
        {
            d = null;
            if (string.IsNullOrEmpty(body)) return Validation.Fail(400, "empty-body", "request body is required");
            object raw;
            string parseError;
            if (!Json.TryParse(body, out raw, out parseError)) return Validation.Fail(400, "invalid-json", parseError);
            d = Json.AsObject(raw);
            if (d == null) return Validation.Fail(400, "invalid-body", "body must be a JSON object");
            return null;
        }

        private static bool TryRequiredString(IDictionary<string, object> d, string key, int maxLength, out string value, out object raw)
        {
            value = null;
            if (!Json.TryGet(d, key, out raw)) return false;
            string s = raw as string;
            if (s == null || s.Length == 0 || s.Length > maxLength) return false;
            value = s;
            return true;
        }

        private static Validation FailField(string field, object raw, string detail)
        {
            string kind = "missing";
            if (raw != null) kind = raw.GetType().Name;
            return Validation.Fail(400, "invalid-" + field, field + ": " + detail + " (got " + kind + ")");
        }

        private static bool Contains(string[] values, string value)
        {
            if (value == null) return false;
            for (int i = 0; i < values.Length; i++)
            {
                if (string.Equals(values[i], value, StringComparison.Ordinal)) return true;
            }
            return false;
        }

        private static bool HasControlChars(string text)
        {
            for (int i = 0; i < text.Length; i++)
            {
                char c = text[i];
                if (c == '\n' || c == '\t') continue;
                if (c < 32 || c == 127) return true;
            }
            return false;
        }
    }
}
