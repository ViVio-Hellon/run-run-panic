"""多重起動の防止・インスタンスの判定・安全な停止"""
from __future__ import annotations

import dataclasses
import json
import subprocess
import sys
import time
import unittest
from pathlib import Path

from _support import IsolatedTestCase

import app
import launch_guard
import process_manager
import server
from foundation import local_area
from foundation.web import WebApp

SLEEPER = "import time\nwhile True:\n    time.sleep(0.2)\n"


class GuardTestCase(IsolatedTestCase):
    def setUp(self) -> None:
        super().setUp()
        local_area.ensure(self.config)
        self.procs: list[subprocess.Popen] = []
        self.servers: list[server.AppServer] = []

    def tearDown(self) -> None:
        for srv in self.servers:
            srv.stop("テスト終了")
            srv.wait_stopped(3)
        for proc in self.procs:
            if proc.poll() is None:
                proc.kill()
            proc.wait(5)
        super().tearDown()

    def spawn(self, script: Path) -> subprocess.Popen:
        proc = subprocess.Popen([sys.executable, str(script)])
        self.procs.append(proc)
        time.sleep(0.3)
        return proc

    def dead_pid(self) -> int:
        proc = subprocess.Popen([sys.executable, "-c", "pass"])
        proc.wait(5)
        return proc.pid

    def write_raw_lock(self, **fields) -> None:
        info = dataclasses.asdict(launch_guard.LockInfo(
            app_id="dodge-chaos", pid=0, port=0, url="", started_at=time.time()))
        info.update(fields)
        path = launch_guard.lock_path()
        path.write_text(json.dumps(info), encoding="utf-8")

    def run_server(self, *, version: str | None = None, busy=None) -> server.AppServer:
        conf = self.config if version is None else dataclasses.replace(self.config, version=version)
        web = WebApp(conf, token="tok", port=self.port)
        app.register(web)
        web.mark_ready()
        if busy:
            web.busy = busy
        srv = server.AppServer(web, "127.0.0.1", self.port)
        web.on_shutdown = srv.stop
        srv.run_in_background()
        self.assertTrue(server.diagnose_listening(self.port, timeout=5).ok)
        self.servers.append(srv)
        return srv


class LaunchGuardTests(GuardTestCase):
    def test_記録は1つしか作れない(self) -> None:
        self.assertTrue(launch_guard.try_acquire())
        self.assertFalse(launch_guard.try_acquire())
        launch_guard.remove_lock()
        self.assertTrue(launch_guard.try_acquire())

    def test_終了したプロセスの記録は片付けて起動する(self) -> None:
        self.write_raw_lock(pid=self.dead_pid(), port=self.port)
        result = launch_guard.check_existing()
        self.assertTrue(result.should_start)
        self.assertIsNone(launch_guard.read_lock())

    def test_PIDが生きていてもこのアプリでなければ起動する(self) -> None:
        sleeper = self.tmp / "sleeper.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        self.write_raw_lock(pid=proc.pid, port=self.port)  # そのポートでは何も待ち受けていない
        result = launch_guard.check_existing()
        self.assertTrue(result.should_start)
        self.assertIsNone(launch_guard.read_lock())
        self.assertIsNone(proc.poll(), "無関係なプロセスに手を出してはいけない")

    def test_同じアプリが動いていれば合流する(self) -> None:
        self.run_server()
        self.write_raw_lock(pid=self_pid(), port=self.port, url=f"http://127.0.0.1:{self.port}/")
        result = launch_guard.check_existing()
        self.assertFalse(result.should_start)
        self.assertEqual(result.url, f"http://127.0.0.1:{self.port}/")

    def test_別の版が動いていれば止めてから起動する(self) -> None:
        srv = self.run_server(version="0.9.0")
        self.write_raw_lock(pid=self_pid(), port=self.port, token="tok",
                            url=f"http://127.0.0.1:{self.port}/")
        result = launch_guard.check_existing()
        self.assertTrue(result.should_start, result.reason)
        self.assertTrue(srv.wait_stopped(5))

    def test_自分の記録だけを消す(self) -> None:
        self.write_raw_lock(pid=self.dead_pid(), port=1)
        launch_guard.remove_lock()
        self.assertIsNotNone(launch_guard.read_lock())
        launch_guard.remove_lock(only_mine=False)
        self.assertIsNone(launch_guard.read_lock())

    def test_コマンドラインでこのアプリかを照合する(self) -> None:
        fake_root = self.tmp / "AppRoot"
        fake_root.mkdir()
        script = fake_root / "start_app.py"
        script.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(script)
        self.assertTrue(launch_guard.looks_like_this_app(proc.pid, str(fake_root)))
        # 別の場所にある同じ名前のアプリ・無関係なプロセスは対象にしない
        self.assertFalse(launch_guard.looks_like_this_app(proc.pid, str(self.tmp / "Other")))
        self.assertFalse(launch_guard.looks_like_this_app(self_pid(), str(fake_root)))
        self.assertFalse(launch_guard.looks_like_this_app(self.dead_pid(), str(fake_root)))


class ProcessManagerTests(GuardTestCase):
    def test_起動していなければ何もしない(self) -> None:
        result = process_manager.stop()
        self.assertEqual(result.code, process_manager.EXIT_OK)
        self.assertEqual(result.method, "none")

    def test_残っていた記録だけを片付ける(self) -> None:
        self.write_raw_lock(pid=self.dead_pid(), port=self.port)
        result = process_manager.stop()
        self.assertEqual(result.code, process_manager.EXIT_OK)
        self.assertEqual(result.method, "stale")
        self.assertIsNone(launch_guard.read_lock())

    def test_このアプリと確認できないプロセスは止めない(self) -> None:
        sleeper = self.tmp / "other_app.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        self.write_raw_lock(pid=proc.pid, port=self.port, app_root=str(self.tmp / "AppRoot"))
        result = process_manager.stop(force=True)
        self.assertEqual(result.code, process_manager.EXIT_FAILED)
        self.assertEqual(result.method, "unverified")
        time.sleep(0.3)
        self.assertIsNone(proc.poll(), "無関係なプロセスを止めてしまった")
        self.assertIsNotNone(launch_guard.read_lock())

    def test_応答しないこのアプリはPIDで止める(self) -> None:
        fake_root = self.tmp / "AppRoot"
        fake_root.mkdir()
        script = fake_root / "start_app.py"
        script.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(script)
        self.write_raw_lock(pid=proc.pid, port=self.port, app_root=str(fake_root))
        result = process_manager.stop()
        self.assertEqual(result.code, process_manager.EXIT_OK, result.message)
        self.assertEqual(result.method, "terminate")
        self.assertIsNotNone(proc.wait(5))
        self.assertIsNone(launch_guard.read_lock())

    def test_処理中なら止めずに知らせる(self) -> None:
        srv = self.run_server(busy=lambda: ["データ変換"])
        self.write_raw_lock(pid=self_pid(), port=self.port, token="tok")
        result = process_manager.stop()
        self.assertEqual(result.code, process_manager.EXIT_BUSY)
        self.assertEqual(result.running, ["データ変換"])
        self.assertFalse(srv.stop_requested)

    def test_状態の確認(self) -> None:
        self.assertIsNone(process_manager.status())
        self.run_server()
        self.write_raw_lock(pid=self_pid(), port=self.port, token="tok")
        health = process_manager.status()
        self.assertEqual(health["app_id"], "dodge-chaos")
        self.assertEqual(health["_lock"]["port"], self.port)


def self_pid() -> int:
    import os
    return os.getpid()


if __name__ == "__main__":
    unittest.main()
