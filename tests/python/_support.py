"""テストの共通部品

- リポジトリのルートを import できるようにする
- ローカル領域と設定ファイルを一時フォルダーへ切り替える（本番の %LOCALAPPDATA% を汚さない）
"""
from __future__ import annotations

import json
import os
import socket
import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))

import logging  # noqa: E402

from foundation import app_config  # noqa: E402

# テスト中のログは画面に出さない（各テストは結果だけを確かめる）
logging.getLogger("app").addHandler(logging.NullHandler())
logging.getLogger("app").propagate = False

BASE_CONFIG = json.loads((ROOT / "config" / "app.json").read_text(encoding="utf-8"))


def free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


def make_config(folder: Path, **changes) -> Path:
    """本番の設定をもとに一部だけ変えた設定ファイルを書く。

    `server={"port": 1234}` のように入れ子の節も一部だけ変えられる。
    """
    conf = json.loads(json.dumps(BASE_CONFIG))
    for key, value in changes.items():
        if isinstance(value, dict) and isinstance(conf.get(key), dict):
            conf[key].update(value)
        else:
            conf[key] = value
    path = folder / "app.json"
    path.write_text(json.dumps(conf, ensure_ascii=False), encoding="utf-8")
    return path


class IsolatedTestCase(unittest.TestCase):
    """ローカル領域と設定を一時フォルダーに向けたテスト。"""

    config_changes: dict = {}

    def setUp(self) -> None:
        self._tmp = tempfile.TemporaryDirectory()
        self.tmp = Path(self._tmp.name)
        self.local = self.tmp / "local"
        self.port = free_port()
        changes = dict(self.config_changes)
        server = dict(changes.pop("server", {}))
        server.setdefault("port", self.port)
        server.setdefault("port_retry", 0)
        self.config_path = make_config(self.tmp, server=server, **changes)
        self._saved_env = {k: os.environ.get(k) for k in ("APP_LOCAL_DIR", "APP_CONFIG_PATH")}
        os.environ["APP_LOCAL_DIR"] = str(self.local)
        os.environ["APP_CONFIG_PATH"] = str(self.config_path)
        self.config = app_config.load(refresh=True)

    def tearDown(self) -> None:
        for key, value in self._saved_env.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value
        self._tmp.cleanup()

    def child_env(self) -> dict:
        """子プロセス（start_app.py など）に渡す環境変数。"""
        env = dict(os.environ)
        env["APP_LOCAL_DIR"] = str(self.local)
        env["APP_CONFIG_PATH"] = str(self.config_path)
        env["PYTHONIOENCODING"] = "utf-8"
        env.pop("PYTHONDONTWRITEBYTECODE", None)
        return env
