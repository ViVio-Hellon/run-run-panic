"""設定ファイル・ユーザー別ローカル領域・ログの整理・Python キャッシュの向け先"""
from __future__ import annotations

import os
import sys
import time
import unittest
from pathlib import Path
from unittest import mock

from _support import ROOT, IsolatedTestCase, make_config

from foundation import app_config, bootstrap, local_area, logging_setup


class AppConfigTests(IsolatedTestCase):
    def test_本番の設定が読める(self) -> None:
        conf = app_config.load(ROOT / "config" / "app.json", refresh=True)
        self.assertEqual(conf.app_id, "dodge-chaos")
        self.assertEqual(conf.display_name, "DODGE CHAOS")
        self.assertEqual(conf.monitor_level, 1)
        self.assertEqual(conf.local_dir_name, "DodgeChaos")
        self.assertEqual(conf.host, "127.0.0.1")
        self.assertEqual(conf.port_candidates(), [8765, 8766, 8767, 8768])

    def test_必須の値が無ければ理由を示して止める(self) -> None:
        for key in ("app_id", "display_name", "local_dir_name"):
            with self.subTest(key=key):
                path = make_config(self.tmp, **{key: ""})
                with self.assertRaises(app_config.ConfigError) as ctx:
                    app_config.load(path, refresh=True)
                self.assertIn(key, str(ctx.exception))

    def test_LANに公開する待ち受けは許さない(self) -> None:
        path = make_config(self.tmp, server={"host": "0.0.0.0"})
        with self.assertRaises(app_config.ConfigError):
            app_config.load(path, refresh=True)

    def test_おかしな値は起動前に分かる(self) -> None:
        cases = [{"server": {"port": "8765"}}, {"server": {"port": 80}},
                 {"monitor_level": 4}, {"monitoring": {"heartbeat_seconds": 0}},
                 {"app_id": "Dodge Chaos"}, {"local_dir_name": "..\\evil"}]
        for change in cases:
            with self.subTest(change=change):
                with self.assertRaises(app_config.ConfigError):
                    app_config.load(make_config(self.tmp, **change), refresh=True)

    def test_自動終了の時間は_スリープや休止で誤って止まらない長さ(self) -> None:
        conf = app_config.load(ROOT / "config" / "app.json", refresh=True)
        self.assertGreaterEqual(conf.idle_exit_seconds, 600)
        self.assertEqual(conf.sleep_gap_seconds, 30)
        self.assertEqual(conf.resume_grace_seconds, 300)
        self.assertGreaterEqual(conf.idle_exit_seconds, conf.sleep_gap_seconds + conf.heartbeat_seconds * 2)

    def test_無応答の時間がスリープの見分けより短い設定はエラー(self) -> None:
        # 30 + 15×2 = 60 秒より短いと、短いスリープでも誤って止まる
        bad = make_config(self.tmp, monitoring={"idle_exit_seconds": 59})
        with self.assertRaises(app_config.ConfigError) as ctx:
            app_config.load(bad, refresh=True)
        self.assertIn("sleep_gap_seconds", str(ctx.exception))
        ok = make_config(self.tmp, monitoring={"idle_exit_seconds": 60})
        self.assertEqual(app_config.load(ok, refresh=True).idle_exit_seconds, 60)
        # スリープの見分けを短くすれば、短い時間も使える（テスト用の設定など）
        short = make_config(self.tmp, monitoring={"heartbeat_seconds": 1, "idle_exit_seconds": 5,
                                                  "sleep_gap_seconds": 2})
        self.assertEqual(app_config.load(short, refresh=True).idle_exit_seconds, 5)

    def test_省略された節は既定値で補う(self) -> None:
        path = self.tmp / "min.json"
        path.write_text('{"app_id": "x", "display_name": "X", "local_dir_name": "X"}', encoding="utf-8")
        conf = app_config.load(path, refresh=True)
        self.assertEqual(conf.port, 8765)
        self.assertEqual(conf.monitor_level, 1)
        self.assertEqual(conf.log_keep_days, 14)
        self.assertEqual(conf.idle_exit_seconds, 600)
        self.assertEqual(conf.resume_grace_seconds, 300)

    def test_ファイルが無い_壊れている(self) -> None:
        with self.assertRaises(app_config.ConfigError) as ctx:
            app_config.load(self.tmp / "none.json", refresh=True)
        self.assertIn("none.json", str(ctx.exception))
        broken = self.tmp / "broken.json"
        broken.write_text("{ app_id: ", encoding="utf-8")
        with self.assertRaises(app_config.ConfigError):
            app_config.load(broken, refresh=True)


class LocalAreaTests(IsolatedTestCase):
    def test_LOCALAPPDATAの下にアプリ名のフォルダーを使う(self) -> None:
        env = {"LOCALAPPDATA": str(self.tmp / "AppData" / "Local")}
        with mock.patch.dict(os.environ, env):
            os.environ.pop("APP_LOCAL_DIR", None)
            root = local_area.local_root(self.config)
        self.assertEqual(root, self.tmp / "AppData" / "Local" / "DodgeChaos")

    def test_6つの領域を作り_書き込めることを確かめる(self) -> None:
        root = local_area.ensure(self.config)
        self.assertEqual(root, self.local)
        for name in ("runtime", "logs", "pycache", "cache", "work", "backup"):
            self.assertTrue((root / name).is_dir(), name)
        self.assertEqual(list((root / "runtime").iterdir()), [])  # 書き込み確認の跡を残さない
        with self.assertRaises(ValueError):
            local_area.local_dir(self.config, "data")

    def test_一時ファイルは保持時間を過ぎたものだけ消す(self) -> None:
        local_area.ensure(self.config)
        work = local_area.local_dir(self.config, "work")
        old = work / "old.tmp"
        new = work / "new.tmp"
        old_dir = work / "old-dir"
        for p in (old, new):
            p.write_text("x", encoding="utf-8")
        old_dir.mkdir()
        (old_dir / "a.txt").write_text("x", encoding="utf-8")
        past = time.time() - 48 * 3600
        os.utime(old, (past, past))
        os.utime(old_dir, (past, past))
        self.assertEqual(local_area.clean_work(self.config), 2)
        self.assertFalse(old.exists())
        self.assertFalse(old_dir.exists())
        self.assertTrue(new.exists())

    def test_保持日数を過ぎたログを消す(self) -> None:
        local_area.ensure(self.config)
        logs = local_area.local_dir(self.config, "logs")
        old = logs / "20200101.log"
        new = logs / "20991231.log"
        old.write_text("x", encoding="utf-8")
        new.write_text("x", encoding="utf-8")
        past = time.time() - 30 * 86400
        os.utime(old, (past, past))
        self.assertEqual(logging_setup.prune(self.config), 1)
        self.assertFalse(old.exists())
        self.assertTrue(new.exists())

    def test_Pythonキャッシュをローカル領域へ向ける(self) -> None:
        saved = (sys.pycache_prefix, sys.dont_write_bytecode)
        try:
            target = bootstrap.redirect_pycache()
            self.assertEqual(Path(target), self.local / "pycache")
            self.assertEqual(sys.pycache_prefix, str(self.local / "pycache"))
            self.assertFalse(sys.dont_write_bytecode)
        finally:
            sys.pycache_prefix, sys.dont_write_bytecode = saved

    def test_設定が読めなければキャッシュを書かない(self) -> None:
        saved = (sys.pycache_prefix, sys.dont_write_bytecode)
        try:
            with mock.patch.dict(os.environ, {"APP_CONFIG_PATH": str(self.tmp / "none.json")}):
                self.assertIsNone(bootstrap.redirect_pycache())
            self.assertTrue(sys.dont_write_bytecode)
        finally:
            sys.pycache_prefix, sys.dont_write_bytecode = saved


if __name__ == "__main__":
    unittest.main()
