"""ゲーム画面の配信

    GET /           ゲーム画面（app/templates/index.html）
    GET /static/…   CSS・JavaScript・画像

画面の HTML には、起動ごとの鍵（心拍と停止に使う）をサーバーが埋め込む。
同じ HTML を GitHub Pages や直接表示で開いたときは鍵が空のままで、
ゲームはバックエンド無しで単体で動く。
"""
from __future__ import annotations

import html
from pathlib import Path

from foundation.web import Request, Response, WebApp, html_response

APP_DIR = Path(__file__).resolve().parent.parent
TEMPLATE = APP_DIR / "templates" / "index.html"
STATIC_DIR = APP_DIR / "static"

TOKEN_SLOT = '<meta name="app-token" content="" />'


def render_index(token: str) -> str:
    page = TEMPLATE.read_text(encoding="utf-8")
    if TOKEN_SLOT not in page:
        raise RuntimeError(f"{TEMPLATE} に鍵の差し込み口がありません: {TOKEN_SLOT}")
    filled = f'<meta name="app-token" content="{html.escape(token, quote=True)}" />'
    return page.replace(TOKEN_SLOT, filled, 1)


def register(web: WebApp) -> None:
    web.mount_static("/static", STATIC_DIR)

    @web.route("GET", "/")
    def index(_request: Request) -> Response:
        return html_response(render_index(web.token))
