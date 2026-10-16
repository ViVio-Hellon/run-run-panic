"""標準ライブラリだけで動く、小さな Web アプリの土台

`http.server` の上に、ルーティング・静的ファイル配信・JSON 応答と、
どのアプリにも共通の API を載せる。業務の画面や API は `app/` が登録する。

    GET  /api/health    起動確認と生存監視。app_id を返す（鍵は不要）
    POST /api/alive     画面の心拍・裏に回った・閉じた（鍵が必要）
    POST /api/shutdown  安全な停止の要求（鍵が必要）

【守り】
- 待ち受けは 127.0.0.1 だけ（config で強制）。
- Host ヘッダーが 127.0.0.1 / localhost 以外なら断る。悪意あるサイトが自分の
  ドメインを 127.0.0.1 に向ける手口（DNS リバインディング）を防ぐ。
- 状態を変える API は鍵（起動ごとに作るトークン）を求める。鍵は画面の HTML に
  サーバーが埋め込む。別のサイトのページは、ここが返す HTML を読めない
  （CORS ヘッダーを返さないため）ので、鍵を知ることができない。
- 別のオリジンから来た POST は、鍵があっても断る。
"""
from __future__ import annotations

import hmac
import html
import json
import os
import threading
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Callable, Optional
from urllib.parse import parse_qsl, unquote, urlsplit

from .app_config import APP_ROOT, AppConfig
from .logging_setup import get_logger

log = get_logger("web")

TOKEN_HEADER = "X-App-Token"
# 画面の HTML に起動ごとの鍵を差し込む場所
TOKEN_SLOT = '<meta name="app-token" content="" />'
MAX_BODY_BYTES = 64 * 1024

# Windows の mimetypes はレジストリを読むため、.js が text/plain になる端末がある。
# 配るファイルの種類は決まっているので、表で固定する
CONTENT_TYPES = {
    ".html": "text/html; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".gif": "image/gif",
    ".webp": "image/webp",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
}


@dataclass
class Request:
    method: str
    path: str
    query: dict[str, str]
    headers: dict[str, str]
    body: bytes = b""

    @classmethod
    def build(cls, method: str, target: str, headers: dict[str, str], body: bytes = b"") -> "Request":
        parts = urlsplit(target)
        return cls(method=method.upper(), path=unquote(parts.path) or "/",
                   query=dict(parse_qsl(parts.query)),
                   headers={k.lower(): v for k, v in headers.items()}, body=body)

    def header(self, name: str) -> str:
        return self.headers.get(name.lower(), "")

    def json(self) -> dict:
        if not self.body:
            return {}
        try:
            value = json.loads(self.body.decode("utf-8"))
        except (UnicodeDecodeError, ValueError):
            return {}
        return value if isinstance(value, dict) else {}


@dataclass
class Response:
    status: int = 200
    body: bytes = b""
    headers: list[tuple[str, str]] = field(default_factory=list)

    def header(self, name: str) -> str:
        for key, value in self.headers:
            if key.lower() == name.lower():
                return value
        return ""


def json_response(payload: dict, status: int = 200) -> Response:
    body = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    return Response(status, body, [("Content-Type", CONTENT_TYPES[".json"]),
                                   ("Cache-Control", "no-store")])


def html_response(text: str, status: int = 200) -> Response:
    return Response(status, text.encode("utf-8"), [("Content-Type", CONTENT_TYPES[".html"]),
                                                   ("Cache-Control", "no-store")])


def empty_response(status: int = 204) -> Response:
    return Response(status, b"", [("Cache-Control", "no-store")])


Handler = Callable[[Request], Response]


class WebApp:
    """ルート表と、起動状態（準備中・準備完了・起動失敗）を持つ。"""

    def __init__(self, config: AppConfig, *, token: str, port: int,
                 loading_page: Optional[Path] = None, log_dir: str = "") -> None:
        self.config = config
        self.token = token
        self.port = port
        self.loading_page = loading_page or (APP_ROOT / "loading.html")
        self.log_dir = log_dir
        self.started_at = time.time()
        self.ready = False
        self.stage = "起動しています"
        self.startup_error = ""
        self.idle_watch = None                       # foundation.idle_watch.IdleWatch
        self.on_shutdown: Optional[Callable[[str], None]] = None
        # 処理中のものの名前を返す。空なら止めてよい（監視レベル2以上のアプリが差し替える）
        self.busy: Callable[[], list[str]] = lambda: []
        self._routes: dict[tuple[str, str], Handler] = {}
        self._static: list[tuple[str, Path]] = []
        self._lock = threading.Lock()
        install_system_routes(self)

    # -- 登録 ------------------------------------------------------------
    def route(self, method: str, path: str) -> Callable[[Handler], Handler]:
        def register(func: Handler) -> Handler:
            self._routes[(method.upper(), path)] = func
            return func
        return register

    def mount_static(self, prefix: str, directory: Path) -> None:
        """`prefix` で始まる URL を `directory` の中のファイルとして返す。"""
        self._static.append((prefix.rstrip("/") + "/", Path(directory).resolve()))

    # -- 起動状態 ----------------------------------------------------------
    def mark_stage(self, stage: str) -> None:
        with self._lock:
            self.stage = stage

    def mark_ready(self) -> None:
        with self._lock:
            self.ready = True
            self.stage = "準備完了"
        log.info("準備完了")

    def mark_error(self, message: str) -> None:
        with self._lock:
            self.startup_error = message
            self.stage = "起動に失敗しました"
        log.error("起動エラー: %s", message)

    # -- 判定 ------------------------------------------------------------
    def allowed_hosts(self) -> set[str]:
        return {f"127.0.0.1:{self.port}", f"localhost:{self.port}"}

    def allowed_origins(self) -> set[str]:
        return {f"http://{host}" for host in self.allowed_hosts()}

    def has_token(self, request: Request, body: Optional[dict] = None) -> bool:
        given = request.header(TOKEN_HEADER) or str((body or {}).get("token", ""))
        return bool(given) and hmac.compare_digest(given.encode("utf-8"), self.token.encode("utf-8"))

    # -- 応答 ------------------------------------------------------------
    def handle(self, request: Request) -> Response:
        if request.header("host").lower() not in self.allowed_hosts():
            return json_response({"error": "許可されていない宛先です"}, 403)
        origin = request.header("origin")
        if request.method == "POST" and origin and origin not in self.allowed_origins():
            return json_response({"error": "別のサイトからの要求は受け付けません"}, 403)
        try:
            if request.method in ("GET", "HEAD") and request.path == "/" and not self.ready:
                return self._loading()
            handler = self._routes.get((request.method if request.method != "HEAD" else "GET",
                                        request.path))
            if handler is not None:
                return handler(request)
            if request.method in ("GET", "HEAD"):
                static = self._serve_static(request.path)
                if static is not None:
                    return static
            if request.path.startswith("/api/"):
                return json_response({"error": "見つかりません"}, 404)
            return Response(404, "見つかりません".encode("utf-8"),
                            [("Content-Type", CONTENT_TYPES[".txt"])])
        except Exception:  # noqa: BLE001 - 1件の失敗でサーバーを止めない
            log.exception("要求の処理に失敗しました: %s %s", request.method, request.path)
            return json_response({"error": "サーバー内部でエラーが起きました"}, 500)

    def _loading(self) -> Response:
        try:
            page = self.loading_page.read_text(encoding="utf-8")
            # 待機画面にも鍵を渡す。起動に失敗して理由を出しているときに、
            # 画面から終了を頼めるように・閉じたら終われるようにするため
            filled = f'<meta name="app-token" content="{html.escape(self.token, quote=True)}" />'
            return html_response(page.replace(TOKEN_SLOT, filled, 1))
        except OSError:
            return html_response("<!doctype html><meta charset='utf-8'><title>起動中</title>"
                                 "<p>起動しています…</p><script>setTimeout(()=>location.reload(),500)</script>")

    def _serve_static(self, path: str) -> Optional[Response]:
        for prefix, folder in self._static:
            if not path.startswith(prefix):
                continue
            target = (folder / path[len(prefix):]).resolve()
            try:
                target.relative_to(folder)
            except ValueError:
                return json_response({"error": "許可されていない場所です"}, 403)
            if not target.is_file():
                return None
            kind = CONTENT_TYPES.get(target.suffix.lower())
            if kind is None:
                return None  # 配る予定の無い種類のファイルは返さない
            # 入れ替えた新しい版がすぐ効くよう、毎回確かめさせる
            return Response(200, target.read_bytes(), [("Content-Type", kind),
                                                       ("Cache-Control", "no-cache")])
        return None

    # -- 状態 ------------------------------------------------------------
    def health(self) -> dict:
        with self._lock:
            return {
                "app_id": self.config.app_id,
                "display_name": self.config.display_name,
                "version": self.config.version,
                "monitor_level": self.config.monitor_level,
                "app_root": str(APP_ROOT),
                "pid": os.getpid(),
                "port": self.port,
                "ready": self.ready,
                "stage": self.stage,
                "startup_error": self.startup_error,
                "log_dir": self.log_dir,
                "uptime_sec": round(time.time() - self.started_at, 1),
                "heartbeat_seconds": self.config.heartbeat_seconds,
                "screens": self.idle_watch.screen_count if self.idle_watch else 0,
                "running": list(self.busy()),
            }


# ----------------------------------------------------------------------
# 共通 API
# ----------------------------------------------------------------------
SHUTDOWN_DELAY_SEC = 0.3


def install_system_routes(web: WebApp) -> None:
    @web.route("GET", "/api/health")
    def health(_request: Request) -> Response:
        return json_response(web.health())

    @web.route("GET", "/favicon.ico")
    def favicon(_request: Request) -> Response:
        return empty_response(204)

    @web.route("POST", "/api/alive")
    def alive(request: Request) -> Response:
        body = request.json()
        if not web.has_token(request, body):
            # 再起動したサーバーに古い画面が話しかけている。画面に再読み込みを促させる
            return json_response({"error": "鍵が違います", "reload": True}, 403)
        watch = web.idle_watch
        screen = str(body.get("screen", ""))[:64]
        if watch is not None:
            if body.get("leaving"):
                watch.leaving(screen)
            elif body.get("visible") is False:
                watch.hide(screen)
            else:
                watch.beat(screen, visible=True if body.get("visible") else None)
        return json_response({"ok": True})

    @web.route("POST", "/api/shutdown")
    def shutdown(request: Request) -> Response:
        body = request.json()
        if not web.has_token(request, body):
            return json_response({"error": "鍵が違います"}, 403)
        running = list(web.busy())
        if running and not body.get("force"):
            return json_response({"stopped": False, "running": running}, 409)
        reason = str(body.get("reason", "停止の要求を受けました"))[:120]
        log.info("停止の要求を受けました（%s）", reason)
        if web.on_shutdown is not None:
            # 応答を返し切ってから止める。先に止めると、要求した側に結果が届かない
            timer = threading.Timer(SHUTDOWN_DELAY_SEC, web.on_shutdown, args=(reason,))
            timer.daemon = True
            timer.start()
        return json_response({"stopped": True})
