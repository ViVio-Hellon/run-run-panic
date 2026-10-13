"""Web サーバーの起動だけを担当する

起動監視（launch_guard.py）と Web の処理（foundation/web.py・app/）の境界。
ここが知っているのは「どの WebApp を、どのポートで待ち受け、どう止めるか」だけ。

追加パッケージを使わないため、標準ライブラリの `http.server` で待ち受ける。
"""
from __future__ import annotations

import os
import socket
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Optional

from foundation.logging_setup import get_logger
from foundation.web import MAX_BODY_BYTES, Request, WebApp, json_response

log = get_logger("server")


class _Handler(BaseHTTPRequestHandler):
    # HTTP の Server ヘッダーは latin-1。日本語を入れると全応答が失敗するので ASCII に限る
    server_version = "LocalAppServer"
    sys_version = ""
    # 1要求ごとに接続を閉じる。つながったままの接続が残ると停止が遅れるため
    protocol_version = "HTTP/1.0"

    def _dispatch(self, method: str) -> None:
        web: WebApp = self.server.web  # type: ignore[attr-defined]
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length > MAX_BODY_BYTES:
            response = json_response({"error": "要求が大きすぎます"}, 413)
        else:
            body = self.rfile.read(length) if length > 0 else b""
            request = Request.build(method, self.path, dict(self.headers.items()), body)
            response = web.handle(request)
        self.send_response(response.status)
        for key, value in response.headers:
            self.send_header(key, value)
        self.send_header("Content-Length", str(len(response.body)))
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Referrer-Policy", "no-referrer")
        self.end_headers()
        if method != "HEAD":
            try:
                self.wfile.write(response.body)
            except (BrokenPipeError, ConnectionResetError):
                pass  # 画面が先に閉じた。問題ない

    def do_GET(self) -> None:  # noqa: N802 - http.server の決まり
        self._dispatch("GET")

    def do_HEAD(self) -> None:  # noqa: N802
        self._dispatch("HEAD")

    def do_POST(self) -> None:  # noqa: N802
        self._dispatch("POST")

    def log_message(self, fmt: str, *args) -> None:  # 要求ごとの記録はログを埋めるので残さない
        return

    def log_error(self, fmt: str, *args) -> None:
        log.warning("HTTP: " + fmt, *args)


class _HTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    # Windows の SO_REUSEADDR は「使用中のポートに後から割り込める」意味になる。
    # 2つ目の起動が同じポートを奪わないよう、Windows では付けずに排他指定にする
    allow_reuse_address = os.name != "nt"

    def server_bind(self) -> None:
        if os.name == "nt" and hasattr(socket, "SO_EXCLUSIVEADDRUSE"):
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_EXCLUSIVEADDRUSE, 1)
        super().server_bind()


class AppServer:
    """待ち受け1つ分。作った時点でポートを確保する（使用中なら OSError）。"""

    def __init__(self, web: WebApp, host: str, port: int) -> None:
        self.web = web
        self.host = host
        self.port = port
        self._httpd = _HTTPServer((host, port), _Handler)
        self._httpd.web = web  # type: ignore[attr-defined]
        self._stopped = threading.Event()
        self._stop_lock = threading.Lock()
        self._stop_requested = False
        self.stop_reason = ""
        self.url = f"http://{host}:{port}/"

    def serve_forever(self) -> None:
        log.info("待ち受け開始: %s", self.url)
        try:
            self._httpd.serve_forever(poll_interval=0.25)
        finally:
            self._httpd.server_close()
            self._stopped.set()
            log.info("待ち受け終了")

    def run_in_background(self) -> threading.Thread:
        thread = threading.Thread(target=self.serve_forever, name="http", daemon=True)
        thread.start()
        return thread

    def stop(self, reason: str = "") -> None:
        """待ち受けを閉じる。何度呼ばれても安全（画面と stop.bat が続けて来ることがある）。"""
        with self._stop_lock:
            if self._stop_requested:
                return
            self._stop_requested = True
            self.stop_reason = reason
        log.info("停止します（%s）", reason or "理由なし")
        # shutdown() は待ち受けのループが終わるまで戻らない。呼んだ側を止めないよう別スレッドで
        threading.Thread(target=self._httpd.shutdown, name="http-stop", daemon=True).start()

    @property
    def stop_requested(self) -> bool:
        return self._stop_requested

    def wait_stopped(self, timeout: Optional[float] = None) -> bool:
        return self._stopped.wait(timeout)


def bind_first_free(web_factory, host: str, candidates: list[int]) -> Optional[AppServer]:
    """候補のポートを順に試し、最初に確保できたもので待ち受けを作る。

    「空いているか調べてから使う」と、その間に別のアプリに取られることがある。
    実際に確保できたかで決める。
    """
    for port in candidates:
        try:
            return AppServer(web_factory(port), host, port)
        except OSError as exc:
            log.info("ポート %s は使えません（%s）", port, exc)
    return None


class ListenCheck:
    def __init__(self, ok: bool, tcp_ok: bool = False, hint: str = "") -> None:
        self.ok = ok
        self.tcp_ok = tcp_ok
        self.hint = hint


def diagnose_listening(port: int, *, timeout: float = 10.0) -> ListenCheck:
    """待ち受けが応答するまで待つ。駄目なら、どこで止まっているかの手がかりを返す。

    「繋がらない」（ポートの取り合い・セキュリティ製品）と
    「繋がるが応答が無い」（プロキシ）は、直し方がまったく違うので分けて伝える。
    """
    import launch_guard

    deadline = time.monotonic() + timeout
    tcp_ok = False
    while time.monotonic() < deadline:
        if launch_guard.probe_health(port, timeout=0.5) is not None:
            return ListenCheck(True, tcp_ok=True)
        if not tcp_ok:
            tcp_ok = launch_guard.is_port_accepting(port)
        time.sleep(0.05)

    if not tcp_ok:
        return ListenCheck(False, False, (
            f"127.0.0.1:{port} に接続できません。\n"
            "  ・別のアプリが同じポートを使っていないか\n"
            "  ・セキュリティ製品がローカル通信を止めていないか\n"
            "を確認してください。"))
    proxies = launch_guard.proxy_settings()
    hint = f"127.0.0.1:{port} には繋がりますが、応答が返りません。\n"
    if proxies:
        hint += ("  プロキシ設定が有効です: "
                 + ", ".join(f"{k}={v}" for k, v in sorted(proxies.items()))
                 + "\n  プロキシの除外一覧に 127.0.0.1 と localhost を入れてください。")
    else:
        hint += "  セキュリティ製品がローカル通信を検査していないか確認してください。"
    return ListenCheck(False, True, hint)
