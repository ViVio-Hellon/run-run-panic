r"""起動ファイル（.bat / .vbs）の文字コードと、配置のきまり

Linux で編集して Windows で実行するので、文字コードと改行はここで機械的に押さえる。
壊れると、現場では「ダブルクリックしても何も起きない」としか見えない。

- .bat は cmd.exe がコンソールのコードページ（日本語 Windows は 932）で読む
- .vbs は WSH がシステム ANSI コードページ（932）で読む
- CP932 の2バイト目は \ や ^ などバッチの特殊文字と同じ値になりうるので、
  chcp 932 を最初の非 ASCII より前に置き、実行される行ではそうした文字を使わない
"""
from __future__ import annotations

import json
import re
import unittest
from pathlib import Path

from _support import ROOT

BATCH_FILES = ("start.bat", "stop.bat")
VBS_FILES = ("Start.vbs",)
LAUNCH_FILES = BATCH_FILES + VBS_FILES
TRAIL_META = {0x5C, 0x5E, 0x7C, 0x26, 0x3C, 0x3E, 0x25, 0x22, 0x28, 0x29, 0x40}


def read_bytes(name: str) -> bytes:
    return (ROOT / name).read_bytes()


def executed_lines(text: str) -> list[str]:
    lines = []
    for line in text.splitlines():
        stripped = line.strip()
        if not stripped or stripped.startswith(":") or stripped.lower().startswith("rem"):
            continue
        lines.append(stripped)
    return lines


def risky_chars(text: str) -> list[str]:
    found = []
    for ch in text:
        raw = ch.encode("cp932")
        if len(raw) == 2 and raw[1] in TRAIL_META:
            found.append(ch)
    return found


class LaunchFileTests(unittest.TestCase):
    def test_起動ファイルはこの3つだけ(self) -> None:
        found = {p.name for p in ROOT.glob("*.bat")} | {p.name for p in ROOT.glob("*.vbs")}
        self.assertEqual(found, set(LAUNCH_FILES))

    def test_CP932で正しく読める(self) -> None:
        for name in LAUNCH_FILES:
            with self.subTest(name=name):
                text = read_bytes(name).decode("cp932")
                self.assertIn("DODGE CHAOS", text)
                # UTF-8 のまま保存されていると、CP932 で読んだときに日本語が化けて一致しない
                self.assertRegex(text, "起動|停止")

    def test_改行はCRLFだけ(self) -> None:
        for name in LAUNCH_FILES:
            with self.subTest(name=name):
                data = read_bytes(name)
                self.assertNotIn(b"\n", data.replace(b"\r\n", b""))
                self.assertTrue(data.endswith(b"\r\n"))

    def test_バッチはchcpを非ASCIIより前に置く(self) -> None:
        for name in BATCH_FILES:
            with self.subTest(name=name):
                data = read_bytes(name)
                first = next(i for i, b in enumerate(data) if b > 0x7F)
                chcp = data.find(b"chcp 932")
                self.assertGreaterEqual(chcp, 0)
                self.assertLess(chcp, first)

    def test_実行される行に危ない文字を使わない(self) -> None:
        for name in BATCH_FILES:
            text = read_bytes(name).decode("cp932")
            for line in executed_lines(text):
                with self.subTest(name=name, line=line):
                    self.assertEqual(risky_chars(line), [])

    def test_入口の役割(self) -> None:
        vbs = read_bytes("Start.vbs").decode("cp932")
        self.assertIn('"start_app.py"', vbs)
        self.assertIn("pythonw", vbs)
        self.assertRegex(vbs, r"shell\.Run cmd, 0, False")  # 画面を出さず、待たない
        start = read_bytes("start.bat").decode("cp932")
        self.assertIn("python start_app.py --check", start)
        self.assertIn('pushd "%~dp0"', start)  # 共有フォルダー（UNC）でも動く
        stop = read_bytes("stop.bat").decode("cp932")
        self.assertIn("python process_manager.py %*", stop)

    def test_gitで改行を変えさせない(self) -> None:
        attrs = (ROOT / ".gitattributes").read_text(encoding="utf-8")
        self.assertIn("*.bat text eol=crlf", attrs)
        self.assertIn("*.vbs text eol=crlf", attrs)


class SafeStopRuleTests(unittest.TestCase):
    def test_プロセス名で一括終了しない(self) -> None:
        pattern = re.compile(r"taskkill[^\n]*/IM|pkill|killall|Stop-Process\s+-Name", re.IGNORECASE)
        for path in list(ROOT.glob("*.py")) + list(ROOT.glob("*.bat")) + list(ROOT.glob("foundation/*.py")):
            text = path.read_bytes().decode("cp932" if path.suffix == ".bat" else "utf-8")
            code = "\n".join(line for line in text.splitlines() if not line.strip().startswith(("#", "rem")))
            with self.subTest(file=path.name):
                self.assertIsNone(pattern.search(code))


class LayoutTests(unittest.TestCase):
    def test_推奨構成の入口がそろっている(self) -> None:
        for name in ("Start.vbs", "start.bat", "stop.bat", "start_app.py", "launch_guard.py",
                     "server.py", "process_manager.py", "loading.html", "requirements.txt",
                     "README.md", "config/app.json", "app/__init__.py", "app/routes/__init__.py",
                     "app/templates/index.html", "app/static/css/style.css",
                     "app/static/js/main.js", "app/static/images/favicon.svg", "docs", "tests"):
            with self.subTest(name=name):
                self.assertTrue((ROOT / name).exists(), name)

    def test_追加パッケージを必要としない(self) -> None:
        lines = (ROOT / "requirements.txt").read_text(encoding="utf-8").splitlines()
        packages = [line for line in lines if line.strip() and not line.strip().startswith("#")]
        self.assertEqual(packages, [])

    def test_共通基盤にアプリ固有の名前を入れない(self) -> None:
        conf = json.loads((ROOT / "config" / "app.json").read_text(encoding="utf-8"))
        words = {conf["app_id"], conf["display_name"], conf["local_dir_name"], "コイル", "coil"}
        files = list((ROOT / "foundation").glob("*.py")) + [ROOT / name for name in (
            "start_app.py", "launch_guard.py", "server.py", "process_manager.py")]
        for path in files:
            text = path.read_text(encoding="utf-8").lower()
            for word in words:
                with self.subTest(file=path.name, word=word):
                    self.assertNotIn(word.lower(), text)

    def test_画面の参照先がすべて存在する(self) -> None:
        template = ROOT / "app" / "templates" / "index.html"
        html = template.read_text(encoding="utf-8")
        refs = re.findall(r'(?:src|href)="([^"]+)"', html)
        self.assertGreater(len(refs), 10)
        for ref in refs:
            with self.subTest(ref=ref):
                self.assertFalse(ref.startswith(("/", "http")), "絶対パス・外部参照は使わない")
                self.assertTrue((template.parent / ref).resolve().is_file(), ref)
        self.assertIn('<meta name="app-token" content="" />', html)

    def test_ルートのindexはゲーム画面へ案内する(self) -> None:
        html = (ROOT / "index.html").read_text(encoding="utf-8")
        self.assertIn('url=app/templates/index.html', html)


if __name__ == "__main__":
    unittest.main()
