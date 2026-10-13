"""Web の土台（起動確認 API・心拍・停止・静的配信・守り）と待ち受け"""
from __future__ import annotations

import json
import socket
import threading
import time
import unittest

from _support import IsolatedTestCase, free_port

import app
import launch_guard
import server
from foundation.idle_watch import IdleWatch
from foundation.web import Request, WebApp


class WebAppTests(IsolatedTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.web = WebApp(self.config, token="secret-token", port=self.port, log_dir="/logs")
        app.register(self.web)
        self.host = f"127.0.0.1:{self.port}"

    def req(self, method: str, path: str, *, body=None, headers=None, host=None):
        hdrs = {"Host": host if host is not None else self.host}
        hdrs.update(headers or {})
        raw = json.dumps(body).encode("utf-8") if isinstance(body, dict) else (body or b"")
        return self.web.handle(Request.build(method, path, hdrs, raw))

    def body(self, response) -> dict:
        return json.loads(response.body.decode("utf-8"))

    # -- 起動確認 ----------------------------------------------------------
    def test_起動確認APIはアプリIDと状態を返す(self) -> None:
        res = self.req("GET", "/api/health")
        self.assertEqual(res.status, 200)
        data = self.body(res)
        self.assertEqual(data["app_id"], "dodge-chaos")
        self.assertEqual(data["version"], self.config.version)
        self.assertFalse(data["ready"])
        self.assertIn("pid", data)
        self.assertEqual(data["heartbeat_seconds"], self.config.heartbeat_seconds)
        self.assertEqual(res.header("Cache-Control"), "no-store")

    def test_準備中は起動待機画面_準備後はゲーム画面(self) -> None:
        loading = self.req("GET", "/")
        self.assertIn("起動しています", loading.body.decode("utf-8"))
        self.assertIn("/api/health", loading.body.decode("utf-8"))
        self.web.mark_ready()
        page = self.req("GET", "/").body.decode("utf-8")
        self.assertIn('<meta name="app-token" content="secret-token" />', page)
        self.assertIn("DODGE CHAOS", page)
        self.assertIn("../static/js/backend-link.js", page)

    def test_起動失敗は起動確認APIで画面へ伝わる(self) -> None:
        self.web.mark_error("テスト用の失敗")
        data = self.body(self.req("GET", "/api/health"))
        self.assertEqual(data["startup_error"], "テスト用の失敗")
        self.assertFalse(data["ready"])

    # -- 守り ------------------------------------------------------------
    def test_宛先が127001でなければ断る(self) -> None:
        for host in ("evil.example", f"evil.example:{self.port}", "", f"127.0.0.1:{self.port + 1}"):
            with self.subTest(host=host):
                self.assertEqual(self.req("GET", "/api/health", host=host).status, 403)
        self.assertEqual(self.req("GET", "/api/health", host=f"localhost:{self.port}").status, 200)

    def test_別のサイトからのPOSTは鍵があっても断る(self) -> None:
        res = self.req("POST", "/api/shutdown", body={"token": "secret-token"},
                       headers={"Origin": "https://evil.example"})
        self.assertEqual(res.status, 403)

    def test_静的ファイルは種類を固定して返し_外へは出さない(self) -> None:
        js = self.req("GET", "/static/js/game.js")
        self.assertEqual(js.status, 200)
        self.assertEqual(js.header("Content-Type"), "text/javascript; charset=utf-8")
        css = self.req("GET", "/static/css/style.css")
        self.assertEqual(css.header("Content-Type"), "text/css; charset=utf-8")
        svg = self.req("GET", "/static/images/favicon.svg")
        self.assertEqual(svg.header("Content-Type"), "image/svg+xml")
        self.assertEqual(self.req("GET", "/static/../../config/app.json").status, 403)
        self.assertEqual(self.req("GET", "/static/js/none.js").status, 404)
        self.assertEqual(self.req("GET", "/api/none").status, 404)

    # -- 心拍 ------------------------------------------------------------
    def test_心拍は鍵が必要で_画面を数える(self) -> None:
        stops: list[str] = []
        self.web.idle_watch = IdleWatch(stops.append, idle_sec=90, grace_sec=8)
        res = self.req("POST", "/api/alive", body={"screen": "s1"})
        self.assertEqual(res.status, 403)
        self.assertTrue(self.body(res)["reload"])
        ok = self.req("POST", "/api/alive", body={"screen": "s1", "visible": True},
                      headers={"X-App-Token": "secret-token"})
        self.assertEqual(ok.status, 200)
        self.assertEqual(self.body(self.req("GET", "/api/health"))["screens"], 1)
        # sendBeacon はヘッダーを付けられないので、鍵は本文で受け取る
        leave = self.req("POST", "/api/alive", body={"screen": "s1", "leaving": True,
                                                    "token": "secret-token"},
                         headers={"Origin": f"http://127.0.0.1:{self.port}"})
        self.assertEqual(leave.status, 200)

    # -- 停止 ------------------------------------------------------------
    def test_停止は鍵が必要(self) -> None:
        self.assertEqual(self.req("POST", "/api/shutdown", body={}).status, 403)
        self.assertEqual(self.req("POST", "/api/shutdown", body={"token": "wrong"}).status, 403)

    def test_処理中なら止めず_forceなら止める(self) -> None:
        called = threading.Event()
        self.web.on_shutdown = lambda reason: called.set()
        self.web.busy = lambda: ["データ変換"]
        busy = self.req("POST", "/api/shutdown", body={"token": "secret-token"})
        self.assertEqual(busy.status, 409)
        self.assertEqual(self.body(busy)["running"], ["データ変換"])
        self.assertFalse(called.wait(0.6))
        forced = self.req("POST", "/api/shutdown", body={"token": "secret-token", "force": True})
        self.assertEqual(self.body(forced), {"stopped": True})
        self.assertTrue(called.wait(2))


class AppServerTests(IsolatedTestCase):
    def make_server(self, port: int) -> server.AppServer:
        web = WebApp(self.config, token="t0k3n", port=port)
        app.register(web)
        srv = server.AppServer(web, "127.0.0.1", port)
        web.on_shutdown = srv.stop
        return srv

    def test_待ち受けて応答し_停止の要求で終わる(self) -> None:
        srv = self.make_server(self.port)
        thread = srv.run_in_background()
        self.assertTrue(server.diagnose_listening(self.port, timeout=5).ok)
        health = launch_guard.probe_health(self.port)
        self.assertEqual(health["app_id"], "dodge-chaos")
        answer = launch_guard.request_shutdown(self.port, "t0k3n")
        self.assertEqual(answer, {"ok": True})
        self.assertTrue(srv.wait_stopped(5))
        thread.join(5)
        self.assertFalse(thread.is_alive())
        srv.stop("2回目")  # 2回呼んでも問題ない
        self.assertIsNone(launch_guard.probe_health(self.port, timeout=0.3))

    def test_使用中のポートは飛ばして次を使う(self) -> None:
        busy = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        busy.bind(("127.0.0.1", self.port))
        busy.listen(1)
        try:
            second = free_port()
            srv = server.bind_first_free(self.make_web, "127.0.0.1", [self.port, second])
            self.assertIsNotNone(srv)
            self.assertEqual(srv.port, second)
            srv._httpd.server_close()
            self.assertIsNone(server.bind_first_free(self.make_web, "127.0.0.1", [self.port]))
        finally:
            busy.close()

    def make_web(self, port: int) -> WebApp:
        return WebApp(self.config, token="x", port=port)

    def test_応答しない場合は理由を返す(self) -> None:
        start = time.monotonic()
        check = server.diagnose_listening(free_port(), timeout=0.5)
        self.assertFalse(check.ok)
        self.assertFalse(check.tcp_ok)
        self.assertIn("接続できません", check.hint)
        self.assertLess(time.monotonic() - start, 3)


if __name__ == "__main__":
    unittest.main()
