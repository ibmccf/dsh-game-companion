#!/usr/bin/env python3
"""Optional Z3 sidecar for the puzzle overlay.

Loopback only, started lazily by the plugin the first time a constraint set is
too hard for the Node solvers (kind='smt' or an enumeration that needs real
theories). z3 is an *optional* dependency: if it is missing the service still
answers /health with {"ok": true, "z3": false}, and every solve comes back as
{"status": "unavailable"}, which the plugin degrades from.

Protocol (spec §8.2):
  GET  /health                 -> {ok, z3, version}
  POST /solve     {spec}       -> {status, count, reason, elapsedMs}
  POST /verify    {spec, candidate} -> {match, reason}
  POST /enumerate {spec, limit}-> {count, items}
  POST /shutdown

The DSL is the same JSON the Node solver takes (spec §8.1). Only the ops Z3 can
express are supported here; `concat` (string building) stays on the Node side.
"""

import json
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HOST = "127.0.0.1"
MAX_BODY = 1_000_000

try:
    import z3  # noqa: F401
    HAS_Z3 = True
    Z3_VERSION = z3.get_version_string()
except Exception:  # pragma: no cover - optional dependency
    z3 = None
    HAS_Z3 = False
    Z3_VERSION = ""


def now_ms():
    return int(time.time() * 1000)


def fail(status, reason, started):
    return {"status": status, "count": 0, "reason": reason, "elapsedMs": now_ms() - started}


def build_vars(spec):
    """domain -> (vars, values or None, length, distinct)."""
    domain = spec.get("domain") or {}
    values = domain.get("values")
    length = domain.get("length")
    if isinstance(values, list) and values:
        values = [int(v) for v in values]
        length = len(values) if length is None else int(length)
    else:
        values = None
        length = int(length) if length else 4
    distinct = domain.get("distinct", True) is not False
    vs = [z3.Int(f"x{i}") for i in range(length)]
    return vs, values, length, distinct


def number(side, vs):
    if not isinstance(side, dict):
        raise ValueError("constraint side must be an object")
    if "const" in side:
        return z3.IntVal(int(side["const"]))
    if "var" in side:
        index = int(side["var"])
        return vs[index]
    raise ValueError("unsupported side: " + json.dumps(side))


def apply_constraint(rule, vs, solver):
    op = rule.get("op")
    if op in ("eq", "ne", "lt", "gt", "lte", "gte"):
        left = number(rule.get("lhs"), vs)
        right = number(rule.get("rhs"), vs)
        expr = {"eq": left == right, "ne": left != right, "lt": left < right,
                "gt": left > right, "lte": left <= right, "gte": left >= right}[op]
        solver.add(expr)
    elif op == "in":
        value = number(rule.get("lhs"), vs)
        allowed = [int(v) for v in (rule.get("rhs") or {}).get("set", [])]
        solver.add(z3.Or([value == z3.IntVal(v) for v in allowed]))
    elif op == "sum":
        total = z3.IntVal(0)
        for index in rule.get("vars", []):
            total = total + vs[int(index)]
        solver.add(total == z3.IntVal(int(rule.get("eq"))))
    elif op == "parity":
        value = vs[int(rule.get("var"))]
        if rule.get("odd", True):
            solver.add(value % 2 == 1)
        else:
            solver.add(value % 2 == 0)
    elif op == "all_different":
        solver.add(z3.Distinct(vs))
    else:
        raise ValueError("op not supported by the Z3 sidecar: " + str(op))


def check_spec(spec):
    if not isinstance(spec, dict):
        return "constraints 必须是对象"
    if spec.get("kind") not in ("smt", "permutation", "combination", "arithmetic"):
        return "Z3 sidecar only handles smt/permutation/combination/arithmetic"
    return None


def enumerate_solutions(spec, limit):
    started = now_ms()
    problem = check_spec(spec)
    if problem:
        return fail("invalid", problem, started)
    try:
        vs, values, length, distinct = build_vars(spec)
        solver = z3.Solver()
        if values is not None:
            for v in vs:
                solver.add(z3.Or([v == z3.IntVal(x) for x in values]))
        if distinct:
            solver.add(z3.Distinct(vs))
        for rule in spec.get("constraints") or []:
            apply_constraint(rule, vs, solver)
        items = []
        total = 0
        while True:
            if now_ms() - started > int(spec.get("timeoutMs") or 2000) * 4:
                return fail("unavailable", "Z3 求解超时", started)
            if solver.check() != z3.sat:
                break
            model = solver.model()
            item = [model.eval(v, model_completion=True).as_long() for v in vs]
            items.append(item)
            total += 1
            if len(items) > limit or total > 500:
                break
            solver.add(z3.Or([v != z3.IntVal(x) for v, x in zip(vs, item)]))
        if total == 0:
            return {"status": "none", "count": 0, "items": [], "reason": "约束不可满足", "elapsedMs": now_ms() - started}
        if total > limit:
            return {"status": "multiple", "count": total, "items": items[:limit], "reason": "候选超过上限", "elapsedMs": now_ms() - started}
        return {"status": "unique" if total == 1 else "multiple", "count": total, "items": items,
                "reason": "" if total == 1 else "存在多个满足约束的解", "elapsedMs": now_ms() - started}
    except Exception as error:  # malformed DSL
        return fail("invalid", str(error), started)


def solve_spec(spec):
    result = enumerate_solutions(spec, 20)
    return {k: result[k] for k in ("status", "count", "reason", "elapsedMs")}


def verify_spec(spec, candidate):
    started = now_ms()
    problem = check_spec(spec)
    if problem:
        return {"match": False, "reason": problem}
    try:
        vs, values, length, distinct = build_vars(spec)
        solver = z3.Solver()
        if values is not None:
            for v in vs:
                solver.add(z3.Or([v == z3.IntVal(x) for x in values]))
        if distinct:
            solver.add(z3.Distinct(vs))
        for rule in spec.get("constraints") or []:
            apply_constraint(rule, vs, solver)
        digits = [int(ch) for ch in str(candidate) if ch.isdigit()]
        if len(digits) != len(vs):
            return {"match": False, "reason": "候选长度不符"}
        for v, digit in zip(vs, digits):
            solver.add(v == z3.IntVal(digit))
        return {"match": solver.check() == z3.sat, "reason": "", "elapsedMs": now_ms() - started}
    except Exception as error:
        return {"match": False, "reason": str(error)}


class Handler(BaseHTTPRequestHandler):
    server_version = "dsh-puzzle-solver/1"

    def log_message(self, fmt, *args):  # quiet: the plugin polls health
        pass

    def send_json(self, status, payload):
        body = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("content-type", "application/json")
        self.send_header("content-length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def read_json(self):
        length = int(self.headers.get("content-length") or 0)
        if length <= 0 or length > MAX_BODY:
            return None
        try:
            return json.loads(self.rfile.read(length).decode("utf-8"))
        except Exception:
            return None

    def do_GET(self):
        if self.path == "/health":
            self.send_json(200, {"ok": True, "z3": HAS_Z3, "version": Z3_VERSION})
        else:
            self.send_json(404, {"ok": False, "error": "not found"})

    def do_POST(self):
        if self.path == "/shutdown":
            self.send_json(200, {"ok": True})
            threading.Thread(target=self.server.shutdown, daemon=True).start()
            return
        payload = self.read_json()
        if payload is None:
            self.send_json(400, {"ok": False, "error": "invalid json"})
            return
        if not HAS_Z3:
            self.send_json(200, {"status": "unavailable", "count": 0, "reason": "z3 未安装（pip install -r requirements-solver.txt）", "elapsedMs": 0})
            return
        if self.path == "/solve":
            self.send_json(200, solve_spec(payload))
        elif self.path == "/verify":
            self.send_json(200, verify_spec(payload.get("spec") or {}, payload.get("candidate")))
        elif self.path == "/enumerate":
            limit = int(payload.get("limit") or 20)
            self.send_json(200, enumerate_solutions(payload.get("spec") or {}, max(1, min(200, limit))))
        else:
            self.send_json(404, {"ok": False, "error": "not found"})


def main():
    port = 8767
    args = sys.argv[1:]
    if "--port" in args:
        try:
            port = int(args[args.index("--port") + 1])
        except (IndexError, ValueError):
            print("bad --port", file=sys.stderr)
            return 2
    server = ThreadingHTTPServer((HOST, port), Handler)
    print(f"solver sidecar on http://{HOST}:{port} (z3={HAS_Z3})", flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        pass
    return 0


if __name__ == "__main__":
    sys.exit(main())
