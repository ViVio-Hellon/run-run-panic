"""ユーザー別ローカル領域（`%LOCALAPPDATA%\\<local_dir_name>`）

アプリ本体（共有フォルダーやクラウド同期領域に置かれることがある）と、
実行中に変化するファイルを分ける。共有側に書き込むと、速度低下・同期競合・
アクセス権の問題が起き、利用者どうしの実行状態もぶつかる。

    runtime … 起動中のプロセスID・URL・状態（停止後は消してよい）
    logs    … 起動・監視・停止の記録
    pycache … Python のキャッシュ（共有側に __pycache__ を作らない）
    cache   … 再取得できる高速化用データ
    work    … 一時ファイル（起動時に古いものを片付ける）
    backup  … 利用者ごとのバックアップ（自動では消さない）

Windows 以外（開発機・検証）では XDG の慣習に従う。
環境変数 `APP_LOCAL_DIR` で丸ごと差し替えられる（検証で本番の領域を汚さないため）。
"""
from __future__ import annotations

import os
import shutil
import time
from pathlib import Path

from .app_config import AppConfig

LOCAL_DIR_ENV = "APP_LOCAL_DIR"
SUBDIRS = ("runtime", "logs", "pycache", "cache", "work", "backup")


def local_root(config: AppConfig) -> Path:
    override = os.environ.get(LOCAL_DIR_ENV, "").strip()
    if override:
        return Path(override)
    base = os.environ.get("LOCALAPPDATA", "").strip()
    if base:
        return Path(base) / config.local_dir_name
    xdg = os.environ.get("XDG_DATA_HOME", "").strip()
    if xdg:
        return Path(xdg) / config.local_dir_name
    return Path.home() / ".local" / "share" / config.local_dir_name


def local_dir(config: AppConfig, name: str) -> Path:
    if name not in SUBDIRS:
        raise ValueError(f"未知のローカル領域: {name!r}（使えるのは {', '.join(SUBDIRS)}）")
    return local_root(config) / name


def ensure(config: AppConfig) -> Path:
    """領域を作り、書き込めることを確かめる。失敗したら OSError。"""
    root = local_root(config)
    for name in SUBDIRS:
        (root / name).mkdir(parents=True, exist_ok=True)
    probe = root / "runtime" / f".write-test-{os.getpid()}"
    probe.write_text("ok", encoding="utf-8")
    probe.unlink()
    return root


def clean_work(config: AppConfig, *, now: float | None = None) -> int:
    """一時ファイルのうち、保持時間を過ぎたものを消す。消した数を返す。

    起動中の別処理が使っている可能性があるので、全消しはしない。
    """
    limit = config.work_keep_hours * 3600
    current = time.time() if now is None else now
    removed = 0
    work = local_dir(config, "work")
    if not work.is_dir():
        return 0
    for entry in work.iterdir():
        try:
            if current - entry.stat().st_mtime < limit:
                continue
            if entry.is_dir():
                shutil.rmtree(entry)
            else:
                entry.unlink()
            removed += 1
        except OSError:
            continue  # 使用中などで消せないものは次回に回す
    return removed


def describe(config: AppConfig) -> str:
    root = local_root(config)
    lines = [f"ローカル領域  : {root}"]
    for name in SUBDIRS:
        lines.append(f"  {name:<8}: {root / name}")
    return "\n".join(lines)
