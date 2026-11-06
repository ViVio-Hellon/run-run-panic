#!/usr/bin/env python3
"""対象プロセスの確認と安全な停止

このアプリだけを止める。同じ PC で動く別の Python アプリを巻き添えにしない。

    1. まずアプリ自身へ正常終了を要求する（POST /api/shutdown）
    2. 応答しないときだけ、記録した PID を使う
    3. PID で止める前に、そのプロセスのコマンドラインにこのアプリの場所が
       入っているか（読めなければ実行ファイルと起動時刻が合うか）を確かめる。
       合わなければ、PC の再起動で番号が別のプログラムに使い回されたもの。
       そのプログラムには手を出さず、残った記録だけを片付ける
    4. python.exe をプロセス名だけで一括終了することはしない

処理中のもの（監視レベル2以上のアプリの実行キューなど）があるときは止めずに知らせる。
中断してよいかは利用者が決める（--force）。

使い方:
    python process_manager.py            停止する
    python process_manager.py --force    処理中でも止める・応答しなければ強制終了する
    python process_manager.py --status   状態を見るだけ

戻り値（stop.bat もそのまま返す）:
    0  止めた / もともと動いていない
    1  止められなかった（このアプリが応答せず、終了もできない）
    2  止めなかった（処理中のものがある。--force で止める）
"""
from __future__ import annotations

import sys

sys.dont_write_bytecode = True

import argparse  # noqa: E402
import os  # noqa: E402
import signal  # noqa: E402
import subprocess  # noqa: E402
import time  # noqa: E402
from dataclasses import dataclass, field  # noqa: E402
from pathlib import Path  # noqa: E402
from typing import Optional  # noqa: E402

APP_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(APP_ROOT))

from foundation import bootstrap  # noqa: E402

bootstrap.redirect_pycache()

from foundation import app_config, logging_setup  # noqa: E402

log = logging_setup.get_logger("stop")

GRACEFUL_WAIT_SEC = 8.0
TERMINATE_WAIT_SEC = 5.0

EXIT_OK = 0
EXIT_FAILED = 1
EXIT_BUSY = 2


@dataclass
class StopResult:
    code: int = EXIT_OK
    method: str = ""
    message: str = ""
    running: list[str] = field(default_factory=list)


def status() -> Optional[dict]:
    """動いていれば /api/health の中身（記録の内容を `_lock` に添える）。"""
    import launch_guard

    info = launch_guard.read_lock()
    if info is None or info.port == launch_guard.STARTING_PORT:
        return None
    health = launch_guard.probe_health(info.port)
    if not launch_guard.is_our_app(health):
        return None
    health["_lock"] = {"pid": info.pid, "port": info.port, "started": info.started_text,
                       "app_root": info.app_root}
    return health


def stop(*, force: bool = False) -> StopResult:
    import launch_guard

    info = launch_guard.read_lock()
    if info is None:
        if launch_guard.lock_unreadable():
            # 電源断で書きかけになった記録など。残っていると次の起動ができない
            launch_guard.remove_lock(only_mine=False)
            log.info("壊れていた起動の記録を%s", launch_guard.CLEANED_HINT)
            return StopResult(EXIT_OK, "stale", "壊れていた起動の記録を" + launch_guard.CLEANED_HINT)
        return StopResult(EXIT_OK, "none", "起動していません")

    health = launch_guard.probe_health(info.port) if info.port else None
    if launch_guard.is_our_app(health):
        # --- 1. 正常終了を要求する ---
        answer = launch_guard.request_shutdown(info.port, info.token, force=force,
                                               reason="stop.bat からの停止")
        if answer.get("busy"):
            running = list(answer["busy"])
            return StopResult(EXIT_BUSY, "busy",
                              "処理中のものがあるため止めませんでした: " + "、".join(running)
                              + "\n    中断して止めるには stop.bat --force を実行してください", running)
        # 待ち受けが閉じただけでは「終わった」と言わない。アプリの準備が固まっていると、
        # 待ち受けは閉じてもプロセスが残り、フォルダーが使用中のまま消せなくなる
        if answer.get("ok") and _wait_pid_gone(info.pid, GRACEFUL_WAIT_SEC + TERMINATE_WAIT_SEC):
            launch_guard.remove_lock(only_mine=False)
            return StopResult(EXIT_OK, "graceful", "正常に終了しました")
        if answer.get("ok"):
            log.warning("終了の要求は受け付けられましたが、pid=%s が残っています。PID で止めます", info.pid)
        else:
            log.info("正常終了の要求に応じませんでした。記録した PID で止めます")

    # --- 2. 応答しないときだけ PID を使う ---
    return _stop_by_pid(info, force=force)


def _stop_by_pid(info, *, force: bool) -> StopResult:
    import launch_guard

    if not launch_guard.is_process_alive(info.pid) or info.pid == os.getpid():
        launch_guard.remove_lock(only_mine=False)
        log.info("動いていませんでした。残っていた記録を%s", launch_guard.CLEANED_HINT)
        return StopResult(EXIT_OK, "stale", "動いていませんでした。残っていた記録を" + launch_guard.CLEANED_HINT)

    # --- 3. 本当にこのアプリか確かめる ---
    verified, how = launch_guard.verify_instance(info)
    if not verified:
        # PC の再起動の後、Windows が同じ番号を別のプログラムに割り当てた（PID の使い回し）。
        # このアプリは動いていない。そのプログラムには手を出さず、残った記録だけを片付ける
        launch_guard.remove_lock(only_mine=False)
        log.warning("pid=%s はこのアプリではありません（%s で照合）。止めずに、残っていた記録を%s",
                    info.pid, how, launch_guard.CLEANED_HINT)
        return StopResult(EXIT_OK, "stale-other",
                          f"pid {info.pid} は別のプログラムでした（このアプリは動いていません）。"
                          "残っていた記録を" + launch_guard.CLEANED_HINT)

    log.info("pid=%s はこのアプリと確認しました（%s）。終了を要求します", info.pid, how)
    if not _terminate(info.pid, hard=False):
        return StopResult(EXIT_FAILED, "error", f"pid {info.pid} を止められませんでした")
    if _wait_pid_gone(info.pid, TERMINATE_WAIT_SEC):
        launch_guard.remove_lock(only_mine=False)
        return StopResult(EXIT_OK, "terminate", "終了しました")

    if not force:
        return StopResult(EXIT_FAILED, "timeout",
                          "終了の要求に応じません。強制的に止めるには stop.bat --force を実行してください")
    log.warning("pid=%s を強制終了します", info.pid)
    _terminate(info.pid, hard=True)
    if _wait_pid_gone(info.pid, TERMINATE_WAIT_SEC):
        launch_guard.remove_lock(only_mine=False)
        return StopResult(EXIT_OK, "kill", "強制終了しました")
    return StopResult(EXIT_FAILED, "kill-failed", f"pid {info.pid} を強制終了できませんでした")


def _terminate(pid: int, *, hard: bool) -> bool:
    """PID を指定して1つだけ止める（プロセス名では止めない）。"""
    try:
        if os.name == "nt":
            # /T は付けない（子プロセスまで巻き込まない）。/F は強制のときだけ
            command = ["taskkill", "/PID", str(pid)] + (["/F"] if hard else [])
            result = subprocess.run(command, capture_output=True, text=True, timeout=10,
                                    creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
            if result.returncode != 0 and not hard:
                # 窓の無い pythonw は「閉じて」の依頼を受け取れない。照合済みなので終了させる
                os.kill(pid, signal.SIGTERM)
            return True
        os.kill(pid, signal.SIGKILL if hard else signal.SIGTERM)
        return True
    except (OSError, subprocess.SubprocessError) as exc:
        log.warning("pid=%s を止められませんでした: %s", pid, exc)
        return False


def _wait_pid_gone(pid: int, timeout: float) -> bool:
    import launch_guard

    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not launch_guard.is_process_alive(pid):
            return True
        time.sleep(0.2)
    return not launch_guard.is_process_alive(pid)


def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="アプリを安全に停止する")
    parser.add_argument("--force", action="store_true",
                        help="処理中でも止める。応答しなければ強制終了する")
    parser.add_argument("--status", action="store_true", help="状態を見るだけ")
    args = parser.parse_args(argv)

    try:
        conf = app_config.load()
        logging_setup.setup(conf)
    except (app_config.ConfigError, OSError) as exc:
        print(f"[エラー] {exc}")
        return EXIT_FAILED

    if args.status:
        health = status()
        if health is None:
            print(f"[--] {conf.display_name}: 起動していません")
        else:
            lock = health["_lock"]
            print(f"[稼働] {conf.display_name} {health.get('version')}: pid={lock['pid']} "
                  f"port={lock['port']} 起動={lock['started']} 画面={health.get('screens', 0)}")
        return EXIT_OK

    result = stop(force=args.force)
    log.info("停止の結果: %s (%s)", result.message.splitlines()[0], result.method)
    mark = "済" if result.code == EXIT_OK else "--"
    print(f"[{mark}] {conf.display_name}: {result.message}")
    return result.code


if __name__ == "__main__":
    raise SystemExit(main())
