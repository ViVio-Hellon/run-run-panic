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

    def test_起動途中の記録でもPIDが別のプログラムなら待たずに起動する(self) -> None:
        sleeper = self.tmp / "sleeper.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        self.write_raw_lock(pid=proc.pid, port=launch_guard.STARTING_PORT, started_at=time.time() - 86400)
        started = time.monotonic()
        result = launch_guard.check_existing()
        self.assertTrue(result.should_start, result.reason)
        self.assertLess(time.monotonic() - started, 3, "起動途中と思って待ってしまった")
        self.assertIsNone(launch_guard.read_lock())
        self.assertIsNone(proc.poll(), "無関係なプロセスに手を出してはいけない")

    def test_壊れた記録は片付けて起動する(self) -> None:
        # 電源断で書きかけになった記録。以前は作り直せずに起動の判定を繰り返していた
        launch_guard.lock_path().write_text('{"app_id": "dodge-ch', encoding="utf-8")
        result = launch_guard.check_existing()
        self.assertTrue(result.should_start)
        self.assertFalse(launch_guard.lock_path().exists())
        self.assertTrue(launch_guard.try_acquire())

    def test_記録のPIDが自分自身なら前回の残りとして片付ける(self) -> None:
        # 再起動の後、たまたま前回と同じ番号を割り当てられた（自分を止めてはいけない）
        self.write_raw_lock(pid=self_pid(), port=self.port, app_root=str(self.tmp / "AppRoot"))
        result = launch_guard.check_existing()
        self.assertTrue(result.should_start)
        self.assertIsNone(launch_guard.read_lock())

    def test_前回のツールが残っていて応答しなければ_終わらせてから起動する(self) -> None:
        fake_root = self.tmp / "AppRoot"
        fake_root.mkdir()
        script = fake_root / "start_app.py"
        script.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(script)  # このアプリ（照合が合う）だが、何も応答しない
        self.write_raw_lock(pid=proc.pid, port=self.port, app_root=str(fake_root))
        started = time.monotonic()
        result = launch_guard.check_existing()
        waited = time.monotonic() - started
        self.assertTrue(result.should_start, result.reason)
        self.assertGreaterEqual(waited, launch_guard.UNRESPONSIVE_WAIT_SEC - 0.5, "待たずに終わらせた")
        self.assertIsNotNone(proc.wait(5), "前回のツールが残っている")
        self.assertIsNone(launch_guard.read_lock())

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

    def test_記録のPIDが別のプログラムなら止めずに記録だけ片付ける(self) -> None:
        # PC の再起動の後、Windows が同じ番号を別のプログラムに割り当てた
        sleeper = self.tmp / "other_app.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        self.write_raw_lock(pid=proc.pid, port=self.port, app_root=str(self.tmp / "AppRoot"))
        result = process_manager.stop(force=True)
        self.assertEqual(result.code, process_manager.EXIT_OK, result.message)
        self.assertEqual(result.method, "stale-other")
        self.assertIn("片付けました。Start.vbs で起動できます", result.message)
        time.sleep(0.3)
        self.assertIsNone(proc.poll(), "無関係なプロセスを止めてしまった")
        self.assertIsNone(launch_guard.read_lock(), "記録が残っている")

    def test_壊れた記録はstopで片付ける(self) -> None:
        launch_guard.lock_path().write_text('{"app_id": "dodge-ch', encoding="utf-8")
        result = process_manager.stop()
        self.assertEqual(result.code, process_manager.EXIT_OK)
        self.assertEqual(result.method, "stale")
        self.assertIn("片付けました", result.message)
        self.assertFalse(launch_guard.lock_path().exists())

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


class IdentityFallbackTests(GuardTestCase):
    """コマンドラインが読めない端末でも、実行ファイルと起動時刻でこのアプリかを確かめる。"""

    def test_起動時刻と実行ファイルで照合する(self) -> None:
        now = time.time()
        python = {"image": "C:\\Python312\\pythonw.exe", "created": now - 3}
        self.assertTrue(launch_guard.identity_matches(python, now))
        # 記録より後に起動したプロセス（PID の使い回し）は別物
        self.assertFalse(launch_guard.identity_matches({"image": "pythonw.exe", "created": now + 30}, now))
        # 記録よりずっと前から動いているプロセスも別物
        self.assertFalse(launch_guard.identity_matches({"image": "python.exe", "created": now - 3600}, now))
        # Python ではない
        self.assertFalse(launch_guard.identity_matches({"image": "C:\\Windows\\notepad.exe", "created": now - 3}, now))
        self.assertFalse(launch_guard.identity_matches(None, now))
        self.assertFalse(launch_guard.identity_matches({"image": "python.exe", "created": None}, now))

    def test_実際のプロセスの実行ファイルと起動時刻が取れる(self) -> None:
        sleeper = self.tmp / "sleeper.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        identity = launch_guard.process_identity(proc.pid)
        if identity is None:
            self.skipTest("この環境ではプロセスの情報を取れない")
        self.assertIn("python", identity["image"].lower())
        self.assertLess(abs(identity["created"] - time.time()), 30)

    def test_コマンドラインが読めないときは起動時刻で照合して止める(self) -> None:
        sleeper = self.tmp / "sleeper.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        if launch_guard.process_identity(proc.pid) is None:
            self.skipTest("この環境ではプロセスの情報を取れない")
        self.write_raw_lock(pid=proc.pid, port=self.port, started_at=time.time(),
                            app_root=str(self.tmp / "AppRoot"))
        original = launch_guard.process_command_line
        launch_guard.process_command_line = lambda pid: ""
        try:
            self.assertEqual(launch_guard.verify_instance(launch_guard.read_lock()),
                             (True, "実行ファイルと起動時刻"))
            result = process_manager.stop()
        finally:
            launch_guard.process_command_line = original
        self.assertEqual(result.code, process_manager.EXIT_OK, result.message)
        self.assertIsNotNone(proc.wait(5))

    def test_コマンドラインが読めず起動時刻も合わなければ止めずに記録だけ片付ける(self) -> None:
        sleeper = self.tmp / "sleeper.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        # 記録はこのプロセスの起動より前（= PID が使い回された別のプロセス）
        self.write_raw_lock(pid=proc.pid, port=self.port, started_at=time.time() - 600)
        original = launch_guard.process_command_line
        launch_guard.process_command_line = lambda pid: ""
        try:
            result = process_manager.stop(force=True)
        finally:
            launch_guard.process_command_line = original
        self.assertEqual(result.code, process_manager.EXIT_OK, result.message)
        self.assertEqual(result.method, "stale-other")
        time.sleep(0.3)
        self.assertIsNone(proc.poll(), "無関係なプロセスを止めてしまった")
        self.assertIsNone(launch_guard.read_lock())


class StopVerificationTests(GuardTestCase):
    def test_終了を受け付けられてもプロセスが残っていれば_終わったと言わない(self) -> None:
        # 終了の要求には答えて待ち受けを閉じるが、記録の PID（無関係なプロセス）は残る状況
        sleeper = self.tmp / "other_app.py"
        sleeper.write_text(SLEEPER, encoding="utf-8")
        proc = self.spawn(sleeper)
        self.run_server()
        self.write_raw_lock(pid=proc.pid, port=self.port, token="tok",
                            app_root=str(self.tmp / "AppRoot"))
        original = process_manager.GRACEFUL_WAIT_SEC, process_manager.TERMINATE_WAIT_SEC
        process_manager.GRACEFUL_WAIT_SEC, process_manager.TERMINATE_WAIT_SEC = 1.0, 1.0
        try:
            result = process_manager.stop(force=True)
        finally:
            process_manager.GRACEFUL_WAIT_SEC, process_manager.TERMINATE_WAIT_SEC = original
        self.assertNotIn("正常に終了しました", result.message)
        # 記録の PID はこのアプリではない（使い回された番号）。そのプログラムには手を出さず、
        # 残った記録だけを片付ける
        self.assertEqual(result.method, "stale-other", result.message)
        time.sleep(0.3)
        self.assertIsNone(proc.poll(), "確認できないプロセスを止めてしまった")
        self.assertIsNone(launch_guard.read_lock())
