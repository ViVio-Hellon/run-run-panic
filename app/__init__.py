"""DODGE CHAOS のアプリ本体（業務側）

共通基盤（foundation/）とは分けて、このアプリ固有のものだけを置く。

    routes/     画面の URL と API の受付
    templates/  画面の HTML
    static/     ブラウザーが直接使う CSS・JavaScript・画像

ゲームの処理（当たり判定・難易度・描画など）はすべてブラウザー側の JavaScript で
完結しているため、サーバー側の services / repositories / models は持たない。
サーバー側に業務の処理やデータの保存が必要になったときに、その時点で追加する。
"""
from __future__ import annotations

from foundation.web import WebApp

from .routes import pages


def register(web: WebApp) -> None:
    """画面と API を WebApp に登録する。"""
    pages.register(web)


def initialize(web: WebApp) -> None:
    """サーバーが待ち受けを始めた後の準備。

    このアプリには時間のかかる準備（データの取り込みなど）が無い。
    必要になったら、ここで `web.mark_stage("…")` を使って段階を知らせながら行う。
    """
    web.mark_stage("画面を準備しています")
