"""start_app.py を実際のプロセスとして動かして確かめる（起動から停止まで）"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import unittest

from _support import ROOT, IsolatedTestCase, make_config

import launch_guard


def pycache_dirs() -> set[str]:
    found = set()
    for dirpath, dirnames, _files in os.walk(ROOT):
        dirnames[:] = [d for d in dirnames if d not in (".git", "node_modules", "tests")]
        if "__pycache__" in dirnames:
            found.add(os.path.join(dirpath, "__pycache__"))
    return found


class StartAppTests(IsolatedTestCase):
    config_changes = {"monitoring": {"heartbeat_seconds": 1, "idle_exit_seconds": 5,
                                     "close_grace_seconds": 1, "sleep_gap_seconds": 2,
                                     "resume_grace_seconds": 5}}

    def setUp(self) -> None:
        super().setUp()
        self.procs: list[subprocess.Popen] = []

    def tearDown(self) -> None:
        for proc in self.procs:
            if proc.poll() is None:
                proc.kill()
            proc.wait(5)
            for stream in (proc.stdout, proc.stderr):
                if stream:
                    stream.close()
        super().tearDown()

    # -- 道具 ------------------------------------------------------------
    def launch(self, *args: str, env: dict | None = None) -> subprocess.Popen:
        proc = subprocess.Popen([sys.executable, str(ROOT / "start_app.py"), "--no-browser", *args],
                                cwd=str(self.tmp), env=env or self.child_env(),
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8")
        self.procs.append(proc)
        return proc

    def run_tool(self, script: str, *args: str, timeout: float = 30) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(ROOT / script), *args], cwd=str(self.tmp),
                              env=self.child_env(), capture_output=True, text=True,
                              encoding="utf-8", timeout=timeout)

    def wait_ready(self, port: int | None = None, timeout: float = 15) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            info = launch_guard.read_lock()
            if info and info.port:
                health = launch_guard.probe_health(port or info.port, timeout=0.5)
                if health and health.get("ready"):
                    return health
            time.sleep(0.1)
        self.fail("起動しませんでした")

    def post_alive(self, port: int, token: str, **body) -> int:
        payload = json.dumps({"token": token, "screen": "test", **body}).encode("utf-8")
        with launch_guard.local_request(f"http://127.0.0.1:{port}/api/alive", timeout=3,
                                        data=payload, method="POST",
                                        headers={"Content-Type": "application/json"}) as res:
            return res.status

    # -- テスト ----------------------------------------------------------
    def test_確認だけの起動(self) -> None:
        result = self.run_tool("start_app.py", "--check")
        self.assertEqual(result.returncode, 0, result.stderr)
        self.assertIn("問題ありません", result.stdout)
        self.assertIn("dodge-chaos", result.stdout)
        self.assertIn(str(self.local), result.stdout)

    def test_設定が壊れていれば理由を示して終わる(self) -> None:
        self.config_path.write_text("{", encoding="utf-8")
        result = self.run_tool("start_app.py", "--check")
        self.assertEqual(result.returncode, 1)
        self.assertIn("設定ファイルを読めません", result.stderr)

    def test_起動_合流_停止の一連の流れ(self) -> None:
        before = pycache_dirs()
        first = self.launch()
        health = self.wait_ready()
        self.assertEqual(health["app_id"], "dodge-chaos")
        self.assertEqual(health["pid"], first.pid)
        info = launch_guard.read_lock()
        self.assertEqual(info.pid, first.pid)
        self.assertTrue(info.token)

        # 2つ目は起動せずに合流する
        second = self.launch()
        out, _err = second.communicate(timeout=20)
        self.assertEqual(second.returncode, 0)
        self.assertIn("すでに起動しています", out)
        self.assertIsNone(first.poll())

        # 状態の確認と停止
        status = self.run_tool("process_manager.py", "--status")
        self.assertIn("[稼働]", status.stdout)
        stopped = self.run_tool("process_manager.py")
        self.assertEqual(stopped.returncode, 0, stopped.stdout + stopped.stderr)
        self.assertIn("正常に終了しました", stopped.stdout)
        self.assertEqual(first.wait(10), 0)
        self.assertIsNone(launch_guard.read_lock())

        # 実行中に変化するファイルはローカル領域にだけ作られる
        self.assertEqual(pycache_dirs(), before, "アプリ本体の中に __pycache__ が作られた")
        cached = list((self.local / "pycache").rglob("*.pyc"))
        self.assertTrue(cached, "Python のキャッシュがローカル領域に無い")
        logs = list((self.local / "logs").glob("*.log"))
        self.assertEqual(len(logs), 1)
        text = logs[0].read_text(encoding="utf-8")
        self.assertIn("起動: DODGE CHAOS", text)
        self.assertIn("既存のインスタンスに合流します", text)
        self.assertIn("終了しました", text)

    def test_画面を閉じたらバックエンドも終わる(self) -> None:
        proc = self.launch()
        self.wait_ready()
        info = launch_guard.read_lock()
        self.assertEqual(self.post_alive(info.port, info.token, visible=True), 200)
        self.assertEqual(self.post_alive(info.port, info.token, leaving=True), 200)
        self.assertEqual(proc.wait(15), 0)
        self.assertIsNone(launch_guard.read_lock())

    def test_画面からの応答が途絶えたら終わる(self) -> None:
        proc = self.launch()
        self.wait_ready()
        info = launch_guard.read_lock()
        self.post_alive(info.port, info.token, visible=True)
        self.assertEqual(proc.wait(20), 0)

    def test_残った記録が壊れていても_PIDが別のプログラムでも_そのまま起動できる(self) -> None:
        # 電源断で書きかけになった記録（以前は、いつまでも起動しなかった）
        lock = launch_guard.lock_path()
        lock.parent.mkdir(parents=True, exist_ok=True)
        lock.write_text('{"app_id": "dodge-ch', encoding="utf-8")
        proc = self.launch()
        self.assertTrue(self.wait_ready(timeout=10)["ready"])
        self.assertEqual(launch_guard.read_lock().pid, proc.pid)
        self.assertEqual(self.run_tool("process_manager.py").returncode, 0)
        proc.wait(15)
        # 再起動の後、記録の番号を関係のないプログラムが使っている（起動途中のまま残った記録）
        other = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
        self.procs.append(other)
        lock.write_text(json.dumps({"app_id": "dodge-chaos", "pid": other.pid, "port": 0, "url": "",
                                    "started_at": time.time() - 86400}), encoding="utf-8")
        started = time.monotonic()
        proc = self.launch()
        self.assertTrue(self.wait_ready(timeout=10)["ready"])
        self.assertLess(time.monotonic() - started, 8, "起動途中と思って待ってしまった")
        self.assertIsNone(other.poll(), "関係のないプログラムに手を出した")

    def test_画面が1度も繋がらなければ終わらない(self) -> None:
        proc = self.launch()
        self.wait_ready()
        time.sleep(7)  # idle_exit_seconds(5) を過ぎても
        self.assertIsNone(proc.poll())

    def test_別の版が動いていたら入れ替える(self) -> None:
        (self.tmp / "old").mkdir()
        old_conf = make_config(self.tmp / "old", server={"port": self.port, "port_retry": 0},
                               version="1.0.0")
        env = self.child_env()
        env["APP_CONFIG_PATH"] = str(old_conf)
        old = self.launch(env=env)
        self.assertEqual(self.wait_ready()["version"], "1.0.0")
        new = self.launch()
        deadline = time.monotonic() + 20
        version = None
        while time.monotonic() < deadline:
            health = launch_guard.probe_health(self.port, timeout=0.5)
            version = health and health.get("version")
            if version == self.config.version:
                break
            time.sleep(0.2)
        self.assertEqual(version, self.config.version)
        self.assertEqual(old.wait(10), 0)
        self.assertIsNone(new.poll())

    def test_ポートが使われていれば次の候補を使う(self) -> None:
        conf_path = make_config(self.tmp, server={"port": self.port, "port_retry": 2})
        env = self.child_env()
        env["APP_CONFIG_PATH"] = str(conf_path)
        blocker = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        blocker.bind(("127.0.0.1", self.port))
        blocker.listen(1)
        try:
            self.launch(env=env)
            health = self.wait_ready()
            self.assertNotEqual(health["port"], self.port)
            self.assertIn(health["port"], (self.port + 1, self.port + 2))
        finally:
            blocker.close()


if __name__ == "__main__":
    unittest.main()
