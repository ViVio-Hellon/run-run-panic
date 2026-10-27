"""起動の途中でアプリを組み立てられなかったときに、止められること

all-tools で起きた不具合の再発防止:
  起動の途中で本体を組み立てられない（フォルダーの一部が欠けた・部品が無い）と、
  理由の画面を出したまま Python が残り、stop.bat でも止まらず、しかも stop.bat が
  止まったかを確かめずに「終わりました」と表示していた。プロセスが残るとアプリの
  フォルダーが使用中のままになり、削除もできない。

ここでは、アプリ一式を一時フォルダーへ写して一部を壊し、実際に起動・停止して確かめる。
"""
from __future__ import annotations

import json
import os
import shutil
import subprocess
import sys
import time
import unittest
from pathlib import Path

from _support import ROOT, IsolatedTestCase

import launch_guard

APP_FILES = ("start_app.py", "launch_guard.py", "server.py", "process_manager.py", "loading.html")
APP_DIRS = ("foundation", "app", "config")
INIT_ANCHOR = '    web.mark_stage("画面を準備しています")'


class BrokenStartupTests(IsolatedTestCase):
    config_changes = {"monitoring": {"heartbeat_seconds": 1, "idle_exit_seconds": 30,
                                     "close_grace_seconds": 1, "sleep_gap_seconds": 2}}

    def setUp(self) -> None:
        super().setUp()
        self.app_root = self.tmp / "AppRoot"
        self.app_root.mkdir()
        for name in APP_FILES:
            shutil.copy2(ROOT / name, self.app_root / name)
        for name in APP_DIRS:
            shutil.copytree(ROOT / name, self.app_root / name,
                            ignore=shutil.ignore_patterns("__pycache__"))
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
    def break_initialize(self, code: str) -> None:
        path = self.app_root / "app" / "__init__.py"
        text = path.read_text(encoding="utf-8")
        self.assertIn(INIT_ANCHOR, text)
        path.write_text(text.replace(INIT_ANCHOR, INIT_ANCHOR + "\n" + code), encoding="utf-8")

    def launch(self, *args: str) -> subprocess.Popen:
        env = self.child_env()
        # ブラウザーを開く起動でも、テスト中は実際には開かない（何もしないコマンドに差し替える）
        env["BROWSER"] = f'"{sys.executable}" -c "pass" %s'
        proc = subprocess.Popen([sys.executable, str(self.app_root / "start_app.py"), *args],
                                cwd=str(self.app_root), env=env,
                                stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                                text=True, encoding="utf-8")
        self.procs.append(proc)
        return proc

    def stop_tool(self, *args: str) -> subprocess.CompletedProcess:
        return subprocess.run([sys.executable, str(self.app_root / "process_manager.py"), *args],
                              cwd=str(self.tmp), env=self.child_env(), capture_output=True,
                              text=True, encoding="utf-8", timeout=60)

    def wait_health(self, cond, timeout: float = 15) -> dict:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            info = launch_guard.read_lock()
            if info and info.port:
                health = launch_guard.probe_health(info.port, timeout=0.5)
                if health and cond(health):
                    return health
            time.sleep(0.1)
        self.fail("起動確認の応答が来ませんでした")

    def post(self, port: int, path: str, body: dict) -> int:
        data = json.dumps(body).encode("utf-8")
        with launch_guard.local_request(f"http://127.0.0.1:{port}{path}", timeout=3, data=data,
                                        method="POST", headers={"Content-Type": "application/json"}) as res:
            return res.status

    # -- 準備が失敗したとき ------------------------------------------------
    def test_準備が失敗して理由を出していても_stopで止まる(self) -> None:
        self.break_initialize('    raise RuntimeError("部品が足りません")')
        proc = self.launch("--no-browser")
        health = self.wait_health(lambda h: h.get("startup_error"))
        self.assertIn("部品が足りません", health["startup_error"])
        self.assertFalse(health["ready"])
        # 待機画面にも鍵が入っている（画面から終了を頼める）
        info = launch_guard.read_lock()
        with launch_guard.local_request(f"http://127.0.0.1:{info.port}/", timeout=3) as res:
            page = res.read().decode("utf-8")
        self.assertIn(f'<meta name="app-token" content="{info.token}" />', page)

        result = self.stop_tool()
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIn("正常に終了しました", result.stdout)
        self.assertIsNotNone(proc.poll(), "stop.bat が終わったと言ったのにプロセスが残っている")
        self.assertIsNone(launch_guard.read_lock())

    def test_理由の画面を閉じたら_バックエンドも終わる(self) -> None:
        self.break_initialize('    raise RuntimeError("部品が足りません")')
        proc = self.launch("--no-browser")
        self.wait_health(lambda h: h.get("startup_error"))
        info = launch_guard.read_lock()
        self.assertEqual(self.post(info.port, "/api/alive", {"token": info.token, "screen": "loading"}), 200)
        self.assertEqual(self.post(info.port, "/api/alive", {"token": info.token, "screen": "loading",
                                                            "leaving": True}), 200)
        self.assertEqual(proc.wait(15), 0)
        self.assertIsNone(launch_guard.read_lock())

    def test_準備が固まっていても_stopで確実に止まり_止まってから終わったと言う(self) -> None:
        self.break_initialize("    import time\n    time.sleep(10 ** 6)")
        proc = self.launch("--no-browser")
        self.wait_health(lambda h: h.get("stage") == "画面を準備しています")
        started = time.monotonic()
        result = self.stop_tool()
        elapsed = time.monotonic() - started
        self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        self.assertIsNotNone(proc.poll(), "stop.bat が終わったと言ったのにプロセスが残っている")
        self.assertLess(elapsed, 30)
        self.assertIsNone(launch_guard.read_lock())

    def test_実行中はアプリのフォルダーを作業フォルダーにしない(self) -> None:
        if not Path("/proc/self/cwd").exists():
            self.skipTest("/proc が無い環境")
        proc = self.launch("--no-browser")
        self.wait_health(lambda h: h.get("ready"))
        cwd = os.readlink(f"/proc/{proc.pid}/cwd")
        self.assertNotEqual(Path(cwd).resolve(), self.app_root.resolve())
        self.assertEqual(Path(cwd).resolve(), self.local.resolve())
        self.assertEqual(self.stop_tool().returncode, 0)

    # -- フォルダーの一部が欠けたとき -------------------------------------
    def test_アプリの一部が欠けていたら_理由を残して終わり_何も残さない(self) -> None:
        shutil.rmtree(self.app_root / "app" / "routes")
        proc = self.launch()  # ブラウザーを開く通常の起動（エラー画面を書く）
        code = proc.wait(20)
        self.assertEqual(code, 1)
        page = self.local / "work" / "startup-error.html"
        self.assertTrue(page.exists(), "理由の画面を書いていない")
        self.assertIn("アプリを組み立てられませんでした", page.read_text(encoding="utf-8"))
        self.assertIsNone(launch_guard.read_lock())

    def test_共通基盤が欠けていても_黙って終わらない(self) -> None:
        shutil.rmtree(self.app_root / "foundation")
        proc = self.launch("--no-browser")
        _out, err = proc.communicate(timeout=20)
        self.assertEqual(proc.returncode, 1)
        self.assertIn("アプリのファイルを読み込めません", err)


if __name__ == "__main__":
    unittest.main()
