"""自己ベストと制限時間の保存先（ローカル領域の `data/saved.json`）

画面の localStorage はポートの番号ごとに分かれるので、番号が変わると空に見える。
同じ値をここにも残し、画面を開くたびに突き合わせる（app/static/js/saved-values.js）。

    {"values": {"dodge-chaos.best-score.v1": "1234", "dodge-chaos.line-settings.v1": "{\\"timeLimit\\":3}"}}

自己ベストは大きいほうを残す。設定は後から来た値で置き換える。
"""
from __future__ import annotations

import json
import os
import re
import threading
import time
from pathlib import Path

from foundation.logging_setup import get_logger

log = get_logger("saved")

KEY_FORM = re.compile(r"dodge-chaos\.[a-z0-9.-]{1,60}")
BEST_FORM = re.compile(r"[0-9]{1,15}")
MAX_VALUE = 1000
_lock = threading.Lock()


def _is_setting(key: str) -> bool:
    return "settings" in key


def _valid(key, value) -> bool:
    if not isinstance(key, str) or not isinstance(value, str) or not KEY_FORM.fullmatch(key):
        return False
    return len(value) <= MAX_VALUE if _is_setting(key) else bool(BEST_FORM.fullmatch(value))


def load(path: Path) -> dict[str, str]:
    """保存した値。無ければ空。壊れていれば別名でよけて空にする（消さない）。"""
    try:
        raw = json.loads(path.read_text(encoding="utf-8"))
        values = raw["values"]
        return {k: v for k, v in values.items() if _valid(k, v)}
    except FileNotFoundError:
        return {}
    except (ValueError, KeyError, TypeError, AttributeError) as exc:
        aside = path.with_name(f"{path.name}.broken-{int(time.time())}")
        log.warning("保存した値を読めません（%s）。%s へよけます", exc, aside.name)
        try:
            path.replace(aside)
        except OSError:
            pass
        return {}


def merge(path: Path, incoming: dict) -> dict[str, str]:
    """届いた値を合わせて書く。合わせた後の値を返す。書けなければ OSError。"""
    with _lock:
        values = load(path)
        before = dict(values)
        for key, value in incoming.items():
            if not _valid(key, value):
                continue
            if _is_setting(key) or key not in values or int(value) > int(values[key]):
                values[key] = value
        if values != before:
            path.parent.mkdir(parents=True, exist_ok=True)
            tmp = path.with_name(path.name + ".tmp")
            tmp.write_text(json.dumps({"values": values}, ensure_ascii=False), encoding="utf-8")
            os.replace(tmp, path)
        return values
