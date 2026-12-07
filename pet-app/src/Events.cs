using System;
using System.Collections.Generic;

namespace DshPet
{
    public sealed class PetEvent
    {
        public long Id;
        public long Ts;
        public string Type = "";
        public string MessageId;
        public string StreamId;
        public long Generation;
        public int SegmentIndex = -1;
        public int SegmentCount;
        public int Chars;
        public string Text;
        public string Reason;
        public long LatencyMs = -1;
        public long DurationMs = -1;
        public long LeaseMs = -1;

        public IDictionary<string, object> ToJson(bool includeText)
        {
            Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
            d["id"] = Id;
            d["ts"] = Ts;
            d["type"] = Type;
            if (!string.IsNullOrEmpty(MessageId)) d["messageId"] = MessageId;
            if (!string.IsNullOrEmpty(StreamId)) d["streamId"] = StreamId;
            if (Generation > 0) d["generation"] = Generation;
            if (SegmentIndex >= 0) d["segmentIndex"] = SegmentIndex;
            if (SegmentCount > 0) d["segmentCount"] = SegmentCount;
            if (Chars > 0) d["chars"] = Chars;
            if (includeText && Text != null) d["text"] = Text;
            if (!string.IsNullOrEmpty(Reason)) d["reason"] = Reason;
            if (LatencyMs >= 0) d["latencyMs"] = LatencyMs;
            if (DurationMs >= 0) d["durationMs"] = DurationMs;
            if (LeaseMs >= 0) d["leaseMs"] = LeaseMs;
            return d;
        }
    }

    /// <summary>Bounded in-memory event ring with monotonic ids.</summary>
    public sealed class EventStore
    {
        private readonly object _gate = new object();
        private readonly List<PetEvent> _items = new List<PetEvent>();
        private readonly int _capacity;
        private long _nextId = 1;

        public EventStore(int capacity)
        {
            _capacity = capacity < 100 ? 100 : capacity;
        }

        public PetEvent Add(PetEvent e)
        {
            lock (_gate)
            {
                e.Id = _nextId;
                _nextId++;
                if (e.Ts == 0) e.Ts = Clock.UtcMs();
                _items.Add(e);
                if (_items.Count > _capacity) _items.RemoveRange(0, _items.Count - _capacity);
                return e;
            }
        }

        public long FirstId
        {
            get
            {
                lock (_gate)
                {
                    return _items.Count == 0 ? _nextId : _items[0].Id;
                }
            }
        }

        public long LastId
        {
            get
            {
                lock (_gate)
                {
                    return _items.Count == 0 ? 0 : _items[_items.Count - 1].Id;
                }
            }
        }

        public List<PetEvent> After(long afterId, int limit, out bool cursorReset)
        {
            cursorReset = false;
            if (limit < 1) limit = 100;
            if (limit > 500) limit = 500;
            lock (_gate)
            {
                long firstAvailable = _items.Count == 0 ? _nextId : _items[0].Id;
                if (afterId > 0 && afterId + 1 < firstAvailable)
                {
                    cursorReset = true;
                    return new List<PetEvent>();
                }
                List<PetEvent> result = new List<PetEvent>();
                for (int i = 0; i < _items.Count && result.Count < limit; i++)
                {
                    if (_items[i].Id > afterId) result.Add(_items[i]);
                }
                return result;
            }
        }

        public List<PetEvent> Recent(int count)
        {
            lock (_gate)
            {
                if (count < 1) count = 1;
                if (count > _items.Count) count = _items.Count;
                List<PetEvent> result = new List<PetEvent>(count);
                for (int i = _items.Count - count; i < _items.Count; i++) result.Add(_items[i]);
                return result;
            }
        }
    }
}
