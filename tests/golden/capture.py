"""いまの Python の答えを、見本（tests/golden/*.json）として書き出す。

    python -B tests/golden/capture.py

起動ごとに変わる値は印に置き換える: <TOKEN> <PORT> <PID> <VERSION> <APP_ROOT> <LOG_DIR> <UPTIME>
"""
from __future__ import annotations

import hashlib
import json
import os
import random
import re
import socket
import sys
import tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
OUT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
tmp = tempfile.mkdtemp()
os.environ["APP_LOCAL_DIR"] = tmp + "/local"
os.environ.pop("APP_CONFIG_PATH", None)

import app  # noqa: E402
import server  # noqa: E402
from app import saved_values  # noqa: E402
from foundation import app_config, local_area  # noqa: E402
from foundation.idle_watch import IdleWatch  # noqa: E402
from foundation.web import WebApp  # noqa: E402

TOKEN = "golden-token-0123456789"
conf = app_config.load()
local_area.ensure(conf)
log_dir = str(local_area.local_dir(conf, "logs"))
stops: list[str] = []


def dump(name: str, value) -> None:
    (OUT / name).write_text(json.dumps(value, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")


# ---------------------------------------------------------------- HTTP
def make(port: int) -> WebApp:
    web = WebApp(conf, token=TOKEN, port=port, log_dir=log_dir)
    app.register(web)
    web.on_shutdown = stops.append
    web.idle_watch = IdleWatch(stops.append, idle_sec=600, grace_sec=8)
    return web


srv = server.bind_first_free(make, "127.0.0.1", [0])
srv.port = srv._httpd.server_address[1]
srv.web.port = srv.port
srv.run_in_background()


def mask(text: str) -> str:
    text = text.replace(TOKEN, "<TOKEN>").replace(log_dir, "<LOG_DIR>").replace(str(ROOT), "<APP_ROOT>")
    text = text.replace(f'"version": "{conf.version}"', '"version": "<VERSION>"')
    text = re.sub(r'"pid": \d+', '"pid": <PID>', text)
    text = re.sub(r'"uptime_sec": [\d.]+', '"uptime_sec": <UPTIME>', text)
    return text.replace(f'"port": {srv.port}', '"port": <PORT>')


def call(method: str, path: str, *, host=None, headers=None, body: str = "") -> dict:
    send = {"Host": host or f"127.0.0.1:{srv.port}", **(headers or {})}
    raw = body.encode("utf-8")
    if raw or method == "POST":
        send.setdefault("Content-Length", str(len(raw)))
    head = f"{method} {path} HTTP/1.1\r\n" + "".join(f"{k}: {v}\r\n" for k, v in send.items()) + "\r\n"
    s = socket.create_connection(("127.0.0.1", srv.port), timeout=10)
    s.sendall(head.replace("<PORT>", str(srv.port)).encode("utf-8") + raw)
    got = b""
    while True:
        try:
            part = s.recv(65536)
        except ConnectionResetError:
            break
        if not part:
            break
        got += part
    top, _, payload = got.partition(b"\r\n\r\n")
    lines = top.decode("latin-1").split("\r\n")
    answer = {k: v for k, v in (line.split(": ", 1) for line in lines[1:]) if k not in ("Server", "Date", "Content-Length")}
    length = next(int(l.split(": ")[1]) for l in lines if l.startswith("Content-Length"))
    result = {"status": int(lines[0].split()[1]), "headers": answer}
    kind = answer.get("Content-Type", "")
    if method == "HEAD":
        result["body"] = ""
    elif path.startswith("/static/") and result["status"] == 200:
        result["sha256"] = hashlib.sha256(payload).hexdigest()
        result["length"] = length
    elif "html" in kind:
        result["html_sha256"] = hashlib.sha256(mask(payload.decode("utf-8")).encode("utf-8")).hexdigest()
    else:
        result["body"] = mask(payload.decode("utf-8"))
    return result


cases: list[dict] = []


def case(state: str, method: str, path: str, **kw) -> None:
    srv.web.ready = state != "loading"
    srv.web.stage = "準備完了" if state != "loading" else "起動しています"
    srv.web.busy = (lambda: ["作業"]) if state == "busy" else (lambda: [])
    cases.append({"state": state, "method": method, "path": path,
                  **{k: mask(v) if isinstance(v, str) else {a: mask(b) for a, b in v.items()} for k, v in kw.items()},
                  "expect": call(method, path, **kw)})


KEY = {"X-App-Token": TOKEN, "Content-Type": "application/json"}
BEST = "dodge-chaos.best-score.v1"
SET = "dodge-chaos.line-settings.v1"
for m, p in [("GET", "/"), ("HEAD", "/"), ("GET", "/api/health"), ("GET", "/static/css/style.css"), ("GET", "/none")]:
    case("loading", m, p)
for m in ("GET", "HEAD", "POST"):
    for p in ("/", "/api/health", "/favicon.ico", "/none", "/api/none", "/api/alive", "/static/js/main.js"):
        case("ready", m, p)
for f in sorted((ROOT / "app" / "static").rglob("*")):
    if f.is_file():
        case("ready", "GET", "/static/" + f.relative_to(ROOT / "app" / "static").as_posix())
for p in ("/static", "/static/", "/static/js", "/static/js/none.js", "/static/../templates/index.html", "/static/js/../css/style.css",
          "/static/%2e%2e/templates/index.html", "/static//js/main.js", "/static/js/./main.js", "/static/js/%6dain.js",
          "/static/../../config/app.json", "/?q=1", "/api/health?x=1", "/api/saved", "/api/shutdown", "/index.html",
          "/static/js/main.js?v=1", "/loading.html", "/api/"):
    case("ready", "GET", p)
case("ready", "GET", "/", host="localhost:<PORT>")
case("ready", "GET", "/", host="LOCALHOST:<PORT>")
for h in ("example.com", "127.0.0.1", "127.0.0.1:1", "example.com:<PORT>"):
    case("ready", "GET", "/", host=h)
    case("ready", "POST", "/api/alive", host=h, headers=KEY, body="{}")
for o in ("http://example.com", "null", "http://127.0.0.1:<PORT>", "http://localhost:<PORT>", "https://127.0.0.1:<PORT>"):
    case("ready", "POST", "/api/alive", headers={**KEY, "Origin": o}, body='{"screen": "a"}')
    case("ready", "GET", "/api/health", headers={"Origin": o})
    srv.web.idle_watch = IdleWatch(stops.append, idle_sec=600, grace_sec=8)
for b in ("", "{}", "[]", "x", '{"token": "wrong"}', '{"token": "%s"}' % TOKEN, '{"token": "%s", "leaving": true}' % TOKEN,
          '{"token": "%s", "visible": false, "screen": "b"}' % TOKEN):
    case("ready", "POST", "/api/alive", body=b)
    case("ready", "GET", "/api/health")
case("ready", "POST", "/api/alive", headers={"X-App-Token": "wrong"}, body='{"token": "%s"}' % TOKEN)
case("ready", "POST", "/api/shutdown", body="{}")
case("busy", "POST", "/api/shutdown", headers=KEY, body="{}")
case("busy", "GET", "/api/health")
case("busy", "POST", "/api/shutdown", headers=KEY, body='{"force": true}')
case("ready", "POST", "/api/shutdown", headers=KEY, body='{"reason": "見本"}')
case("ready", "POST", "/api/saved", body='{"values": {}}')
for b in ("", "{}", '{"values": []}', '{"values": {}}', '{"values": {"%s": "120"}}' % BEST, '{"values": {"%s": "90"}}' % BEST,
          '{"values": {"other": "1", "%s": 5, "dodge-chaos.line-best.v1.3m": "-1"}}' % BEST,
          json.dumps({"values": {SET: '{"timeLimit":5}', "dodge-chaos.maze-best.v1.1m": "7"}}),
          json.dumps({"values": {SET: "<b>&'\"漢字"}}, ensure_ascii=False)):
    case("ready", "POST", "/api/saved", headers=KEY, body=b)
case("ready", "GET", "/")
case("ready", "POST", "/api/alive", headers={**KEY, "Content-Length": "70000"})
dump("http.json", cases)

# ---------------------------------------------------------------- 設定の検査
base = {"app_id": "dodge-chaos", "display_name": "DODGE CHAOS", "local_dir_name": "DodgeChaos"}


def with_(**kw):
    return {**base, **kw}


raws = [base, json.loads((ROOT / "config" / "app.json").read_text(encoding="utf-8")), [], "x", None, {}, with_(app_id=""),
        with_(app_id=5), with_(app_id="Dodge"), with_(display_name="  "), with_(local_dir_name="a/b"), with_(local_dir_name=None),
        with_(server={"host": "0.0.0.0"}), with_(server={"host": "localhost"}), with_(monitor_level=4), with_(monitor_level=1.5),
        with_(monitor_level=2.0), with_(monitor_level=True), with_(retention={"log_keep_days": 0}), with_(retention={"log_keep_days": 1.5}),
        with_(retention={"work_keep_hours": 8761}), with_(retention={"work_keep_hours": 0}), with_(retention={"work_keep_hours": 0.5})]
for name, values in {"heartbeat_seconds": [0, 1, 601, "15", None, True, 0.5, 100000.5], "idle_exit_seconds": [0, 59, 60, 59.5, 86401],
                     "close_grace_seconds": [-1, 0, 1.5, 3601], "sleep_gap_seconds": [1, 2, 3601, 600, 570], "resume_grace_seconds": [-0.5, 0, 86401],
                     "unknown": [1]}.items():
    raws += [with_(monitoring={name: v}) for v in values]
configs = []
for raw in raws:
    try:
        c = app_config.parse(raw, Path("<PATH>"))
        expect = {k: getattr(c, k) for k in ("display_name", "monitor_level", "local_dir_name", "heartbeat_seconds", "idle_exit_seconds",
                                             "close_grace_seconds", "sleep_gap_seconds", "resume_grace_seconds", "log_keep_days", "work_keep_hours")}
    except app_config.ConfigError as exc:
        expect = {"error": str(exc)}
    configs.append({"raw": raw, "expect": expect})
dump("config.json", configs)

# ---------------------------------------------------------------- 自動終了の判定
rng = random.Random(20261231)
scenes = []
for n in range(120):
    now = {"mono": 1000.0, "wall": 5000.0}
    idle, grace, gap, resume = rng.choice([(600, 8, 30, 300), (6, 1.5, 2, 15), (60, 0, 5, 0)])
    watch = IdleWatch(lambda why: None, idle_sec=idle, grace_sec=grace, sleep_gap_sec=gap, resume_grace_sec=resume,
                      clock=lambda: now["mono"], wall=lambda: now["wall"])
    steps = []
    for _ in range(rng.randint(5, 40)):
        step = rng.choice([0.5, 1, 1, gap - 0.5, gap + 1, idle / 4])
        kind = rng.random()
        mono, wall = (0, step) if kind < 0.05 else (step, 0) if kind < 0.1 else (step, step)
        now["mono"] += mono
        now["wall"] += wall
        act = rng.choice(["beat", "visible", "hide", "leaving", "none", "none", "none", "none"])
        screen = rng.choice("ab")
        if act == "beat":
            watch.beat(screen)
        elif act == "visible":
            watch.beat(screen, visible=True)
        elif act == "hide":
            watch.hide(screen)
        elif act == "leaving":
            watch.leaving(screen)
        why = watch.overdue()
        steps.append([mono, wall, act, screen, why, watch.screen_count])
        if why:
            break
    scenes.append({"idle": idle, "grace": grace, "gap": gap, "resume": resume, "steps": steps})
dump("idle.json", scenes)

# ---------------------------------------------------------------- 保存した値のファイル
path = Path(tmp) / "saved.json"
saved_values.merge(path, {BEST: "1200", SET: '{"timeLimit":3}'})
saved_values.merge(path, {BEST: "5", "dodge-chaos.fork-best.v1.2m": "33"})
dump("saved.json", {"file": path.read_text(encoding="utf-8")})
srv.stop("見本を取り終えた")
print(len(cases), len(configs), len(scenes), sum(1 for s in scenes if s["steps"][-1][4]))
