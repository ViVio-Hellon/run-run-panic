"""ログの初期化

ログはローカル領域の `logs` に、日付ごとのファイル（`YYYYMMDD.log`）で残す。
起動・停止・監視・画面からの通知を1つのファイルに時系列で並べ、
各行にプロセスIDと出どころ（launcher / server / guard / stop …）を付ける。
起動と停止は別プロセスなので、同じファイルに追記して前後関係を追えるようにする。

`pythonw`（Start.vbs からの起動）には標準エラーが無いので、そのときはファイルだけに書く。
"""
from __future__ import annotations

import logging
import sys
import time
from pathlib import Path

from .app_config import AppConfig
from . import local_area

LOGGER_ROOT = "app"
_FORMAT = "%(asctime)s [%(process)d] %(name)s %(levelname)s %(message)s"
_configured = False


def log_file(config: AppConfig, *, day: float | None = None) -> Path:
    stamp = time.strftime("%Y%m%d", time.localtime(day))
    return local_area.local_dir(config, "logs") / f"{stamp}.log"


def setup(config: AppConfig, *, console: bool = True) -> Path:
    """ログを使える状態にする。2回目以降は何もしない。書き出し先を返す。"""
    global _configured
    path = log_file(config)
    if _configured:
        return path
    path.parent.mkdir(parents=True, exist_ok=True)
    root = logging.getLogger(LOGGER_ROOT)
    root.setLevel(logging.INFO)
    file_handler = logging.FileHandler(path, encoding="utf-8")
    file_handler.setFormatter(logging.Formatter(_FORMAT))
    root.addHandler(file_handler)
    if console and sys.stderr is not None:
        stream = logging.StreamHandler(sys.stderr)
        stream.setFormatter(logging.Formatter("%(levelname)s %(message)s"))
        stream.setLevel(logging.WARNING)
        root.addHandler(stream)
    root.propagate = False
    _configured = True
    return path


def get_logger(name: str) -> logging.Logger:
    """`app.<name>` のロガー。setup 前でも呼べる（その間は捨てられる）。"""
    return logging.getLogger(f"{LOGGER_ROOT}.{name}")


def prune(config: AppConfig, *, now: float | None = None) -> int:
    """保持日数を過ぎたログを消す。消した数を返す。"""
    current = time.time() if now is None else now
    limit = config.log_keep_days * 86400
    removed = 0
    folder = local_area.local_dir(config, "logs")
    if not folder.is_dir():
        return 0
    for entry in folder.glob("*.log"):
        try:
            if current - entry.stat().st_mtime > limit:
                entry.unlink()
                removed += 1
        except OSError:
            continue
    return removed
