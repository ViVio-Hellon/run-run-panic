"""ゲーム画面の配信

    GET /           ゲーム画面（app/templates/index.html）
    GET /static/…   CSS・JavaScript・画像
    POST /api/saved 自己ベストと制限時間をローカル領域に残す（鍵が必要）

画面の HTML には、起動ごとの鍵（心拍と停止に使う）をサーバーが埋め込む。
同じ HTML を GitHub Pages や直接表示で開いたときは鍵が空のままで、
ゲームはバックエンド無しで単体で動く。
"""
from __future__ import annotations

import html
import json
from pathlib import Path

from foundation import local_area
from foundation.web import TOKEN_SLOT, Request, Response, WebApp, html_response, json_response

from .. import saved_values

APP_DIR = Path(__file__).resolve().parent.parent
TEMPLATE = APP_DIR / "templates" / "index.html"
STATIC_DIR = APP_DIR / "static"
SAVED_SLOT = '<meta name="app-saved" content="" />'


def render_index(token: str, saved: dict[str, str]) -> str:
    page = TEMPLATE.read_text(encoding="utf-8")
    if TOKEN_SLOT not in page:
        raise RuntimeError(f"{TEMPLATE} に鍵の差し込み口がありません: {TOKEN_SLOT}")
    filled = f'<meta name="app-token" content="{html.escape(token, quote=True)}" />'
    page = page.replace(TOKEN_SLOT, filled, 1)
    text = json.dumps(saved, ensure_ascii=False)
    return page.replace(SAVED_SLOT, f'<meta name="app-saved" content="{html.escape(text, quote=True)}" />', 1)


def register(web: WebApp) -> None:
    web.mount_static("/static", STATIC_DIR)
    saved_file = local_area.local_root(web.config) / "data" / "saved.json"

    @web.route("GET", "/")
    def index(_request: Request) -> Response:
        try:
            saved = saved_values.load(saved_file)
        except OSError:
            saved = {}  # 読めなくてもゲームは出す（保存するときに、もう一度確かめる）
        return html_response(render_index(web.token, saved))

    @web.route("POST", "/api/saved")
    def saved(request: Request) -> Response:
        body = request.json()
        if not web.has_token(request, body):
            return json_response({"error": "鍵が違います", "reload": True}, 403)
        incoming = body.get("values")
        if not isinstance(incoming, dict):
            return json_response({"error": "values がありません"}, 400)
        try:
            return json_response({"values": saved_values.merge(saved_file, incoming)})
        except OSError as exc:
            return json_response({"error": f"保存できませんでした: {exc}"}, 500)
