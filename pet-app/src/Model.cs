using System;
using System.Collections.Generic;

namespace DshPet
{
    /// <summary>One accepted bubble message, already segmented for display.</summary>
    public sealed class PetMessage
    {
        public string MessageId = "";
        public string StreamId = "";
        public long Generation;
        public string Kind = "comment";
        public int Priority = 50;
        public string Text = "";
        public bool Speak = true;
        public string Emotion = "neutral";
        /// <summary>Facial expression name (V4 pack). Empty keeps the emotion path.</summary>
        public string Expression = "";
        /// <summary>Body motion name. Empty means idle.</summary>
        public string Motion = "";
        public long StartByMs;
        public long ExpiresAtMs;
        public long ReceivedAtMs;
        public List<string> Segments = new List<string>();
        public bool Truncated;
        public int OriginalChars;
        public int VisibleChars;
    }

    public sealed class PlaybackJob
    {
        public long InternalId;
        public PetMessage Message;
        public string State = "queued";
        public int SegmentIndex = -1;
        public long EnqueuedAtMs;
        public long StartedAtMs;
        public int ShownSegments;
    }

    /// <summary>Per-stream generation and lease bookkeeping.</summary>
    public sealed class StreamChannel
    {
        public string StreamId = "";
        public long CurrentGeneration;
        public long CancelledUpTo = -1;
        public long LastSeq = -1;
        public int LeaseMs;
        public long LastRenewMs;
        public long LastStateAtMs;
    }

    public sealed class RecentMessage
    {
        public string MessageId = "";
        public string Text = "";
        public long AcceptedAtMs;
        public string Status = "queued";
    }

    /// <summary>Immutable-enough snapshot used by the renderer.</summary>
    public sealed class PetVisual
    {
        public long Version;
        public bool BubbleVisible;
        public string BubbleText = "";
        public int SegmentIndex = -1;
        public int SegmentCount;
        public string Emotion = "neutral";
        public string Expression = "";
        public string Motion = "";
        public bool Speaking;
        public bool Muted;
        public bool Truncated;
        public string MessageId = "";
        public string StreamId = "";
        public long Generation;
    }

    /// <summary>State the UI has to mirror (window visibility, click-through...).</summary>
    public sealed class PetUiState
    {
        public bool Visible = true;
        public bool ClickThrough = true;
        public bool MoveMode;
        public bool AlwaysOnTop = true;
        public bool Muted;
        public bool ExcludeFromCapture;
        public string ImagePath = "";
        public int PetSize = 190;
        public int BubbleWidth = 320;
        public string SpeechEngine = "sapi";
        public long Version;
    }

    public sealed class SpeechRuntimeInfo
    {
        public string Engine = "sapi";
        public bool Available;
        public string Voice = "";
        public string LastError = "";
        public string CloudMode = "stub";
    }
}
