using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

namespace DshPet
{
    /// <summary>
    /// Minimal HTTP/1.1 server bound to 127.0.0.1 only. A hand written parser is
    /// used instead of HttpListener so the app needs no URL ACL reservation and
    /// cannot be reached from another interface.
    /// </summary>
    public sealed class HttpServer : IDisposable
    {
        private const int MaxHeaderBytes = 16 * 1024;
        private const int MaxConnections = 16;

        private readonly PetCore _core;
        private readonly AppConfig _cfg;
        private TcpListener _listener;
        private Thread _acceptThread;
        private volatile bool _running;
        private int _activeConnections;
        private int _requests;
        private int _failures;

        public HttpServer(PetCore core, AppConfig cfg)
        {
            _core = core;
            _cfg = cfg;
        }

        public bool Running
        {
            get { return _running; }
        }

        public int Port
        {
            get { return _cfg.Port; }
        }

        public bool Start(out string error)
        {
            error = null;
            try
            {
                TcpListener listener = new TcpListener(IPAddress.Loopback, _cfg.Port);
                listener.Server.SetSocketOption(SocketOptionLevel.Socket, SocketOptionName.ReuseAddress, false);
                listener.Start(MaxConnections);
                _listener = listener;
                _running = true;
                _acceptThread = new Thread(AcceptLoop);
                _acceptThread.IsBackground = true;
                _acceptThread.Name = "dsh-pet-http";
                _acceptThread.Start();
                Log.Info("http", "listening on 127.0.0.1:" + _cfg.Port.ToString(CultureInfo.InvariantCulture));
                return true;
            }
            catch (SocketException ex)
            {
                error = "bind-failed:" + ex.SocketErrorCode.ToString();
                Log.Error("http", "bind failed port=" + _cfg.Port.ToString(CultureInfo.InvariantCulture) +
                                  " error=" + ex.SocketErrorCode.ToString());
                return false;
            }
            catch (Exception ex)
            {
                error = "bind-failed:" + ex.GetType().Name;
                Log.Error("http", "bind failed port=" + _cfg.Port.ToString(CultureInfo.InvariantCulture) +
                                  " error=" + ex.GetType().Name);
                return false;
            }
        }

        public void Stop()
        {
            if (!_running && _listener == null) return;
            _running = false;
            try
            {
                if (_listener != null) _listener.Stop();
            }
            catch
            {
            }
            _listener = null;
            Thread thread = _acceptThread;
            _acceptThread = null;
            if (thread != null)
            {
                try
                {
                    thread.Join(1500);
                }
                catch
                {
                }
            }
            Log.Info("http", "stopped");
        }

        public void Dispose()
        {
            Stop();
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                TcpClient client;
                try
                {
                    client = _listener.AcceptTcpClient();
                }
                catch (SocketException)
                {
                    if (!_running) break;
                    continue;
                }
                catch (ObjectDisposedException)
                {
                    break;
                }
                catch (InvalidOperationException)
                {
                    break;
                }
                catch (Exception ex)
                {
                    Log.Warn("http", "accept failed: " + ex.GetType().Name);
                    continue;
                }

                if (Interlocked.Increment(ref _activeConnections) > MaxConnections)
                {
                    Interlocked.Decrement(ref _activeConnections);
                    try { client.Close(); } catch { }
                    continue;
                }
                ThreadPool.QueueUserWorkItem(HandleClient, client);
            }
        }

        private void HandleClient(object state)
        {
            TcpClient client = state as TcpClient;
            if (client == null)
            {
                Interlocked.Decrement(ref _activeConnections);
                return;
            }
            Stopwatch watch = Stopwatch.StartNew();
            string method = "-";
            string route = "-";
            int status = 0;
            try
            {
                client.ReceiveTimeout = 5000;
                client.SendTimeout = 5000;
                client.NoDelay = true;

                IPEndPoint remote = client.Client.RemoteEndPoint as IPEndPoint;
                if (remote == null || !(IPAddress.Loopback.Equals(remote.Address)))
                {
                    status = 403;
                    return;
                }

                NetworkStream stream = client.GetStream();
                byte[] buffer = new byte[MaxHeaderBytes];
                int used = 0;
                int headerEnd = -1;
                while (used < buffer.Length)
                {
                    int read = stream.Read(buffer, used, buffer.Length - used);
                    if (read <= 0) break;
                    used += read;
                    headerEnd = FindHeaderEnd(buffer, used);
                    if (headerEnd >= 0) break;
                }
                if (headerEnd < 0)
                {
                    status = 431;
                    SendSimple(stream, 431, "Request Header Fields Too Large", "{\"ok\":false,\"error\":\"header-too-large\"}", true);
                    return;
                }

                string head = Encoding.ASCII.GetString(buffer, 0, headerEnd - 4);
                string[] lines = head.Split(new string[] { "\r\n" }, StringSplitOptions.None);
                if (lines.Length == 0)
                {
                    status = 400;
                    SendSimple(stream, 400, "Bad Request", "{\"ok\":false,\"error\":\"bad-request\"}", true);
                    return;
                }
                string[] requestLine = lines[0].Split(' ');
                if (requestLine.Length < 3)
                {
                    status = 400;
                    SendSimple(stream, 400, "Bad Request", "{\"ok\":false,\"error\":\"bad-request-line\"}", true);
                    return;
                }
                method = requestLine[0].ToUpperInvariant();
                string target = requestLine[1];
                if (!target.StartsWith("/", StringComparison.Ordinal))
                {
                    status = 400;
                    SendSimple(stream, 400, "Bad Request", "{\"ok\":false,\"error\":\"absolute-uri-not-supported\"}", true);
                    return;
                }

                Dictionary<string, string> headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                for (int i = 1; i < lines.Length; i++)
                {
                    string line = lines[i];
                    if (line.Length == 0) continue;
                    int colon = line.IndexOf(':');
                    if (colon <= 0) continue;
                    string name = line.Substring(0, colon).Trim();
                    string value = line.Substring(colon + 1).Trim();
                    if (name.Length > 0) headers[name] = value;
                }

                string pathPart = target;
                string queryPart = "";
                int q = target.IndexOf('?');
                if (q >= 0)
                {
                    pathPart = target.Substring(0, q);
                    queryPart = target.Substring(q + 1);
                }
                string decodedPath = UrlDecode(pathPart);
                route = NormalizeRoute(decodedPath);

                int contentLength;
                string clHeader;
                if (headers.TryGetValue("Content-Length", out clHeader))
                {
                    if (!int.TryParse(clHeader, NumberStyles.Integer, CultureInfo.InvariantCulture, out contentLength) || contentLength < 0)
                    {
                        status = 400;
                        SendSimple(stream, 400, "Bad Request", "{\"ok\":false,\"error\":\"bad-content-length\"}", true);
                        return;
                    }
                }
                else
                {
                    contentLength = 0;
                }
                if (contentLength > Protocol.MaxBodyBytes)
                {
                    status = 413;
                    try { client.ReceiveTimeout = 900; } catch { }
                    SendSimple(stream, 413, "Payload Too Large",
                        "{\"ok\":false,\"error\":\"body-too-large\",\"maxBodyBytes\":" + Protocol.MaxBodyBytes.ToString(CultureInfo.InvariantCulture) + "}", true);
                    DrainBody(stream, contentLength);
                    return;
                }

                int bodyStart = headerEnd;
                int already = used - bodyStart;
                byte[] body = new byte[contentLength];
                int copied = 0;
                if (already > 0)
                {
                    copied = Math.Min(already, contentLength);
                    Array.Copy(buffer, bodyStart, body, 0, copied);
                }
                while (copied < contentLength)
                {
                    int read = stream.Read(body, copied, contentLength - copied);
                    if (read <= 0) throw new IOException("short body");
                    copied += read;
                }

                string bodyText = contentLength > 0 ? Encoding.UTF8.GetString(body) : "";
                status = Dispatch(stream, method, route, queryPart, headers, bodyText);
            }
            catch (IOException)
            {
                status = status == 0 ? 499 : status;
            }
            catch (SocketException)
            {
                status = status == 0 ? 499 : status;
            }
            catch (ObjectDisposedException)
            {
                status = status == 0 ? 499 : status;
            }
            catch (Exception ex)
            {
                status = 500;
                Interlocked.Increment(ref _failures);
                Log.Error("http", "handler failure " + ex.GetType().Name + " " + ex.Message);
            }
            finally
            {
                if (status >= 400 && status != 499) Interlocked.Increment(ref _failures);
                Interlocked.Increment(ref _requests);
                Log.Debug("http", method + " " + route + " " + status.ToString(CultureInfo.InvariantCulture) +
                                  " " + watch.ElapsedMilliseconds.ToString(CultureInfo.InvariantCulture) + "ms");
                try { client.Close(); } catch { }
                Interlocked.Decrement(ref _activeConnections);
            }
        }

        private int Dispatch(NetworkStream stream, string method, string route, string query,
            IDictionary<string, string> headers, string body)
        {
            bool isGet = method == "GET" || method == "HEAD";
            bool includeBody = method != "HEAD";

            if (route == "/v1/status" && isGet)
            {
                return SendJson(stream, 200, _core.GetStatusJson(), includeBody);
            }

            if (route == "/v1/health" && isGet)
            {
                Dictionary<string, object> health = new Dictionary<string, object>(StringComparer.Ordinal);
                health["ok"] = true;
                health["ready"] = _core.ReadyAtMs > 0;
                health["port"] = _cfg.Port;
                return SendJson(stream, 200, health, includeBody);
            }

            if (!Authorized(headers))
            {
                return SendError(stream, 401, "unauthorized", "missing or invalid bearer token", includeBody);
            }

            if (route == "/v1/events" && isGet)
            {
                long after = ParseLong(GetQueryValue(query, "after"), 0);
                int limit = (int)ParseLong(GetQueryValue(query, "limit"), 100);
                return SendJson(stream, 200, _core.GetEventsJson(after, limit), includeBody);
            }

            if (route == "/v1/messages")
            {
                if (method != "POST") return MethodNotAllowed(stream, "POST", includeBody);
                Validation validation = Protocol.ValidateMessageBody(body, _cfg, Clock.UtcMs());
                if (!validation.Ok)
                {
                    return SendValidationError(stream, validation, includeBody);
                }
                AcceptOutcome outcome = _core.Accept(validation.Message);
                if (!outcome.Accepted)
                {
                    Dictionary<string, object> fail = new Dictionary<string, object>(StringComparer.Ordinal);
                    fail["accepted"] = false;
                    fail["error"] = outcome.Error;
                    fail["detail"] = outcome.Detail;
                    if (outcome.Extra != null)
                        foreach (KeyValuePair<string, object> pair in outcome.Extra) fail[pair.Key] = pair.Value;
                    return SendJson(stream, outcome.HttpStatus, fail, includeBody);
                }
                Dictionary<string, object> ok = new Dictionary<string, object>(StringComparer.Ordinal);
                ok["accepted"] = true;
                ok["duplicate"] = outcome.Duplicate;
                ok["messageId"] = outcome.Message.MessageId;
                ok["streamId"] = outcome.Message.StreamId;
                ok["generation"] = outcome.Message.Generation;
                ok["status"] = outcome.Status;
                ok["segments"] = outcome.Message.Segments.Count;
                ok["truncated"] = outcome.Message.Truncated;
                ok["originalChars"] = outcome.Message.OriginalChars;
                ok["visibleChars"] = outcome.Message.VisibleChars;
                ok["pending"] = outcome.Pending;
                ok["lastEventId"] = _core.GetLastEventId();
                if (outcome.Extra != null)
                    foreach (KeyValuePair<string, object> pair in outcome.Extra) ok[pair.Key] = pair.Value;
                return SendJson(stream, 200, ok, includeBody);
            }

            if (route.StartsWith("/v1/streams/", StringComparison.Ordinal) && route.EndsWith("/state", StringComparison.Ordinal))
            {
                if (method != "POST") return MethodNotAllowed(stream, "POST", includeBody);
                string streamId = route.Substring("/v1/streams/".Length);
                streamId = streamId.Substring(0, streamId.Length - "/state".Length);
                if (streamId.Length == 0)
                    return SendError(stream, 400, "invalid-stream-id", "empty stream id", includeBody);
                Validation validation = Protocol.ValidateStreamStateBody(body, streamId);
                if (!validation.Ok) return SendValidationError(stream, validation, includeBody);
                StreamOutcome outcome = _core.UpdateStream(validation.StreamState);
                Dictionary<string, object> result = new Dictionary<string, object>(StringComparer.Ordinal);
                if (outcome.Ok)
                {
                    result["ok"] = true;
                    result["streamId"] = validation.StreamState.StreamId;
                    result["generation"] = outcome.Generation;
                    result["seq"] = outcome.Seq;
                    result["cancelledUpTo"] = outcome.CancelledUpTo;
                    result["droppedMessages"] = outcome.DroppedMessages;
                    result["pending"] = outcome.Pending;
                    result["lastEventId"] = _core.GetLastEventId();
                    return SendJson(stream, 200, result, includeBody);
                }
                result["ok"] = false;
                result["error"] = outcome.Error;
                result["detail"] = outcome.Detail;
                result["generation"] = outcome.Generation;
                result["seq"] = outcome.Seq;
                result["cancelledUpTo"] = outcome.CancelledUpTo;
                return SendJson(stream, outcome.HttpStatus, result, includeBody);
            }

            if (route == "/v1/control")
            {
                if (method != "POST") return MethodNotAllowed(stream, "POST", includeBody);
                Validation validation = Protocol.ValidateControlBody(body);
                if (!validation.Ok) return SendValidationError(stream, validation, includeBody);
                ControlOutcome outcome = _core.Control(validation.Control);
                Dictionary<string, object> result = new Dictionary<string, object>(StringComparer.Ordinal);
                if (!outcome.Ok)
                {
                    result["ok"] = false;
                    result["error"] = outcome.Error;
                    result["detail"] = outcome.Detail;
                    return SendJson(stream, outcome.HttpStatus, result, includeBody);
                }
                result["ok"] = true;
                result["action"] = outcome.Action;
                result["state"] = outcome.State;
                result["lastEventId"] = _core.GetLastEventId();
                return SendJson(stream, 200, result, includeBody);
            }

            return SendError(stream, 404, "not-found", "unknown endpoint", includeBody);
        }

        private bool Authorized(IDictionary<string, string> headers)
        {
            if (!_cfg.RequireToken) return true;
            string value;
            string token = null;
            if (headers.TryGetValue("Authorization", out value) && !string.IsNullOrEmpty(value))
            {
                value = value.Trim();
                if (value.StartsWith("Bearer ", StringComparison.OrdinalIgnoreCase))
                    token = value.Substring(7).Trim();
                else
                    token = value;
            }
            else if (headers.TryGetValue("X-Pet-Token", out value))
            {
                token = value == null ? null : value.Trim();
            }
            if (string.IsNullOrEmpty(token)) return false;
            return FixedTimeEquals(token, _cfg.Token);
        }

        private static bool FixedTimeEquals(string a, string b)
        {
            if (a == null || b == null) return false;
            if (a.Length != b.Length) return false;
            int diff = 0;
            for (int i = 0; i < a.Length; i++) diff |= a[i] ^ b[i];
            return diff == 0;
        }

        private static int SendValidationError(NetworkStream stream, Validation validation, bool includeBody)
        {
            return SendError(stream, validation.HttpStatus, validation.Error, validation.Detail, includeBody);
        }

        private static int SendError(NetworkStream stream, int status, string error, string detail, bool includeBody)
        {
            Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
            d["ok"] = false;
            d["error"] = error;
            if (!string.IsNullOrEmpty(detail)) d["detail"] = detail;
            return SendJson(stream, status, d, includeBody);
        }

        private static int SendJson(NetworkStream stream, int status, IDictionary<string, object> payload, bool includeBody)
        {
            byte[] bytes = Protocol.EncodeJson(payload);
            SendSimple(stream, status, StatusText(status), bytes, includeBody);
            return status;
        }

        private static int MethodNotAllowed(NetworkStream stream, string allow, bool includeBody)
        {
            Dictionary<string, object> d = new Dictionary<string, object>(StringComparer.Ordinal);
            d["ok"] = false;
            d["error"] = "method-not-allowed";
            d["allow"] = allow;
            byte[] bytes = Protocol.EncodeJson(d);
            string head = BuildHead(405, "Method Not Allowed", bytes.Length, allow);
            byte[] headBytes = Encoding.ASCII.GetBytes(head);
            stream.Write(headBytes, 0, headBytes.Length);
            if (includeBody) stream.Write(bytes, 0, bytes.Length);
            stream.Flush();
            return 405;
        }

        private static void SendSimple(NetworkStream stream, int status, string reason, string json, bool includeBody)
        {
            byte[] bytes = Encoding.UTF8.GetBytes(json);
            SendSimple(stream, status, reason, bytes, includeBody);
        }

        private static void SendSimple(NetworkStream stream, int status, string reason, byte[] body, bool includeBody)
        {
            byte[] head = Encoding.ASCII.GetBytes(BuildHead(status, reason, body.Length, null));
            stream.Write(head, 0, head.Length);
            if (includeBody && body.Length > 0) stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static string BuildHead(int status, string reason, int contentLength, string allow)
        {
            StringBuilder sb = new StringBuilder(192);
            sb.Append("HTTP/1.1 ").Append(status.ToString(CultureInfo.InvariantCulture)).Append(' ').Append(reason).Append("\r\n");
            sb.Append("Content-Type: application/json; charset=utf-8\r\n");
            sb.Append("Content-Length: ").Append(contentLength.ToString(CultureInfo.InvariantCulture)).Append("\r\n");
            sb.Append("Connection: close\r\n");
            sb.Append("Cache-Control: no-store\r\n");
            if (!string.IsNullOrEmpty(allow)) sb.Append("Allow: ").Append(allow).Append("\r\n");
            sb.Append("Server: ").Append(AppInfo.UserAgent).Append("\r\n");
            sb.Append("\r\n");
            return sb.ToString();
        }

        private static string StatusText(int status)
        {
            switch (status)
            {
                case 200: return "OK";
                case 400: return "Bad Request";
                case 401: return "Unauthorized";
                case 403: return "Forbidden";
                case 404: return "Not Found";
                case 405: return "Method Not Allowed";
                case 409: return "Conflict";
                case 410: return "Gone";
                case 413: return "Payload Too Large";
                case 429: return "Too Many Requests";
                case 431: return "Request Header Fields Too Large";
                case 500: return "Internal Server Error";
                default: return "Status";
            }
        }

        private static void DrainBody(NetworkStream stream, int declaredLength)
        {
            try
            {
                int limit = Math.Min(declaredLength, 1024 * 1024);
                byte[] scratch = new byte[8192];
                int total = 0;
                while (total < limit)
                {
                    int read = stream.Read(scratch, 0, Math.Min(scratch.Length, limit - total));
                    if (read <= 0) break;
                    total += read;
                }
            }
            catch
            {
            }
        }

        private static int FindHeaderEnd(byte[] buffer, int length)
        {
            for (int i = 3; i < length; i++)
            {
                if (buffer[i] == (byte)'\n' && buffer[i - 1] == (byte)'\r' &&
                    buffer[i - 2] == (byte)'\n' && buffer[i - 3] == (byte)'\r')
                {
                    return i + 1;
                }
            }
            return -1;
        }

        private static string NormalizeRoute(string path)
        {
            if (string.IsNullOrEmpty(path)) return "/";
            string route = path;
            if (route.Length > 1 && route.EndsWith("/", StringComparison.Ordinal))
                route = route.Substring(0, route.Length - 1);
            return route;
        }

        private static string GetQueryValue(string query, string key)
        {
            if (string.IsNullOrEmpty(query) || string.IsNullOrEmpty(key)) return null;
            string[] parts = query.Split('&');
            for (int i = 0; i < parts.Length; i++)
            {
                string part = parts[i];
                if (part.Length == 0) continue;
                int eq = part.IndexOf('=');
                string name = eq < 0 ? part : part.Substring(0, eq);
                if (!string.Equals(UrlDecode(name), key, StringComparison.Ordinal)) continue;
                return eq < 0 ? "" : UrlDecode(part.Substring(eq + 1));
            }
            return null;
        }

        private static string UrlDecode(string value)
        {
            if (string.IsNullOrEmpty(value)) return value;
            try
            {
                return Uri.UnescapeDataString(value);
            }
            catch
            {
                return value;
            }
        }

        private static long ParseLong(string value, long fallback)
        {
            if (string.IsNullOrEmpty(value)) return fallback;
            long parsed;
            if (long.TryParse(value, NumberStyles.Integer, CultureInfo.InvariantCulture, out parsed)) return parsed;
            return fallback;
        }
    }
}
