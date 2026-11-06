"""多重起動の防止とインスタンス管理

起動ごとにローカル領域の `runtime/instance.json` へ、PID・ポート・URL・起動時刻・
アプリの置き場所・停止用の鍵を書く。次の起動はそれを見て判断する。

    同じアプリが生きている     → 新しく起動せず、ブラウザーだけ開く
    同じアプリの別の版が居る   → 正常終了を頼んでから起動し直す
    起動途中の1つ目が居る       → 立ち上がるのを待って合流する
    死んだ記録が残っている     → 片付けて起動する

「生きているか」は2段で確かめる。
    1. PID のプロセスが存在するか
    2. そのポートの /api/health が同じ app_id を返すか
PID は使い回されるので1だけでは足りない。別のアプリが HTTP を返すこともあるので
2では app_id まで照合する。
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import time
import urllib.error
import urllib.request
from dataclasses import asdict, dataclass
from pathlib import Path
from typing import Optional

from foundation import app_config, local_area
from foundation.logging_setup import get_logger

log = get_logger("guard")

LOCK_NAME = "instance.json"
HEALTH_TIMEOUT_SEC = 1.5
# 起動途中（ポート未決定）の記録
STARTING_PORT = 0
STARTING_WAIT_SEC = 20.0
REPLACE_WAIT_SEC = 10.0
# 記録のプロセスがこのアプリと確かめられたのに応答しないとき、終わらせるまでに待つ秒数
UNRESPONSIVE_WAIT_SEC = 5.0
# 終わらせるよう頼んでから、強制終了するまでの秒数
TERMINATE_WAIT_SEC = 5.0
CLEANED_HINT = "片付けました。Start.vbs で起動できます"


@dataclass
class LockInfo:
    app_id: str
    pid: int
    port: int
    url: str
    started_at: float
    version: str = ""
    python: str = ""
    app_root: str = ""
    # 停止用の鍵。ローカル領域は利用者本人しか読めないので、ここに置いても
    # 「プロセスを直接止められる人」以上の権限は生まれない
    token: str = ""

    @property
    def started_text(self) -> str:
        return time.strftime("%Y/%m/%d %H:%M:%S", time.localtime(self.started_at))


def _config() -> app_config.AppConfig:
    return app_config.load()


def lock_path() -> Path:
    return local_area.local_dir(_config(), "runtime") / LOCK_NAME


# ----------------------------------------------------------------------
# 記録ファイル
# ----------------------------------------------------------------------
def _new_info(port: int, token: str = "") -> LockInfo:
    conf = _config()
    return LockInfo(app_id=conf.app_id, pid=os.getpid(), port=port,
                    url=f"http://{conf.host}:{port}/" if port else "",
                    started_at=time.time(), version=conf.version, python=sys.executable,
                    app_root=str(app_config.APP_ROOT), token=token)


def try_acquire() -> bool:
    """割り込まれない形で記録を作る。作れたら True。

    「無いことを確かめてから書く」と、その間に始まった2つ目も通ってしまう。
    O_CREAT | O_EXCL で作れたかどうかで決めるので、2つ目は必ず外れる。
    """
    path = lock_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    except FileExistsError:
        return False
    with os.fdopen(fd, "w", encoding="utf-8") as fp:
        json.dump(asdict(_new_info(STARTING_PORT)), fp, ensure_ascii=False, indent=2)
    log.info("起動の記録を作りました（pid=%s 起動中）", os.getpid())
    return True


def write_lock(port: int, token: str) -> LockInfo:
    """待ち受けが始まってから、ポートと鍵を書き込む。"""
    info = _new_info(port, token)
    path = lock_path()
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(asdict(info), ensure_ascii=False, indent=2), encoding="utf-8")
    try:
        os.chmod(tmp, 0o600)
    except OSError:
        pass
    os.replace(tmp, path)
    log.info("起動の記録を更新しました（pid=%s port=%s）", info.pid, port)
    return info


def read_lock() -> Optional[LockInfo]:
    """壊れていれば None（読めないことを理由に起動を止めない）。"""
    try:
        raw = json.loads(lock_path().read_text(encoding="utf-8"))
        return LockInfo(**{k: raw[k] for k in LockInfo.__dataclass_fields__ if k in raw})
    except FileNotFoundError:
        return None
    except (OSError, ValueError, TypeError) as exc:
        log.warning("起動の記録を読めませんでした: %s", exc)
        return None


def lock_unreadable() -> bool:
    """記録のファイルはあるのに読めない（電源断で書きかけ・形の違う記録）。"""
    return lock_path().exists() and read_lock() is None


def remove_lock(*, only_mine: bool = True) -> None:
    """記録を消す。既定では自分が書いたものだけを消す。"""
    info = read_lock()
    if only_mine and info is not None and info.pid != os.getpid():
        return
    try:
        lock_path().unlink()
        log.info("起動の記録を消しました")
    except FileNotFoundError:
        pass
    except OSError as exc:
        log.warning("起動の記録を消せませんでした: %s", exc)


# ----------------------------------------------------------------------
# プロセス
# ----------------------------------------------------------------------
def _no_window() -> int:
    return getattr(subprocess, "CREATE_NO_WINDOW", 0)


def is_process_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if os.name == "nt":
        try:
            out = subprocess.run(["tasklist", "/FI", f"PID eq {pid}", "/NH", "/FO", "CSV"],
                                 capture_output=True, text=True, timeout=5,
                                 creationflags=_no_window())
        except (OSError, subprocess.SubprocessError) as exc:
            log.warning("tasklist を実行できませんでした: %s", exc)
            return True  # 分からないときは「生きている」に倒す（誤って記録を消さない）
        return f'"{pid}"' in out.stdout
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    # 終了済みで親に回収されていないもの（ゾンビ）は生きていない
    try:
        stat = Path(f"/proc/{pid}/stat").read_text(encoding="ascii", errors="replace")
        return stat.rsplit(")", 1)[1].split()[0] != "Z"
    except (OSError, IndexError):
        return True


def process_command_line(pid: int) -> str:
    """そのプロセスが何を実行しているか。取れなければ空文字。

    停止の前に「本当にこのアプリか」を照合するために使う。
    Windows 11 の新しい版では wmic が無いので、PowerShell を先に試す。
    """
    if pid <= 0:
        return ""
    if os.name == "nt":
        commands = [
            ["powershell", "-NoProfile", "-NonInteractive", "-Command",
             f"(Get-CimInstance Win32_Process -Filter 'ProcessId={int(pid)}').CommandLine"],
            ["wmic", "process", "where", f"ProcessId={int(pid)}", "get", "CommandLine", "/format:list"],
        ]
        for command in commands:
            try:
                out = subprocess.run(command, capture_output=True, text=True, timeout=10,
                                     creationflags=_no_window())
            except (OSError, subprocess.SubprocessError):
                continue
            text = out.stdout.strip()
            if text.startswith("CommandLine="):
                text = text.split("=", 1)[1].strip()
            if text:
                return text
        return ""
    try:
        raw = Path(f"/proc/{pid}/cmdline").read_bytes()
    except OSError:
        return ""
    return raw.replace(b"\0", b" ").decode("utf-8", "replace").strip()


# 起動の記録を書くまでに、プロセスの起動からかかりうる時間（秒）。
# 1つ目の起動待ち（最大20秒）や別の版の入れ替え（最大10秒）を含めても余裕のある長さ
IDENTITY_WINDOW_SEC = 120.0


def process_identity(pid: int) -> Optional[dict]:
    """そのプロセスの実行ファイルと起動時刻。取れなければ None。

    コマンドラインが読めない端末（権限の制限・PowerShell の無効化）でも
    照合できるようにするためのもの。標準ライブラリの ctypes / /proc だけを使う。
    """
    if pid <= 0:
        return None
    if os.name == "nt":
        return _windows_identity(pid)
    try:
        image = os.readlink(f"/proc/{pid}/exe")
        start_ticks = int(Path(f"/proc/{pid}/stat").read_text(encoding="ascii").rsplit(")", 1)[1].split()[19])
        boot = 0.0
        for line in Path("/proc/stat").read_text(encoding="ascii").splitlines():
            if line.startswith("btime "):
                boot = float(line.split()[1])
        return {"image": image, "created": boot + start_ticks / os.sysconf("SC_CLK_TCK")}
    except (OSError, ValueError, IndexError):
        return None


def _windows_identity(pid: int) -> Optional[dict]:
    try:
        import ctypes
        from ctypes import wintypes

        kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)
        handle = kernel32.OpenProcess(0x1000, False, int(pid))  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return None
        try:
            buf = ctypes.create_unicode_buffer(32768)
            size = wintypes.DWORD(len(buf))
            image = buf.value if kernel32.QueryFullProcessImageNameW(handle, 0, buf, ctypes.byref(size)) else ""
            times = [wintypes.FILETIME() for _ in range(4)]
            created = None
            if kernel32.GetProcessTimes(handle, *[ctypes.byref(t) for t in times]):
                ticks = (times[0].dwHighDateTime << 32) | times[0].dwLowDateTime
                created = ticks / 1e7 - 11644473600.0  # 1601年起点 → UNIX 時刻
            return {"image": image, "created": created}
        finally:
            kernel32.CloseHandle(handle)
    except Exception:  # noqa: BLE001 - 取れなければ照合できないだけ
        return None


def identity_matches(identity: Optional[dict], started_at: float) -> bool:
    """実行ファイルが Python で、記録を書く少し前に起動したプロセスか。

    PID は使い回されるが、使い回された別のプロセスは記録より後に起動しているので
    ここで外れる。
    """
    if not identity or identity.get("created") is None:
        return False
    name = str(identity.get("image", "")).replace("\\", "/").rsplit("/", 1)[-1].lower()
    if not name.startswith("python"):
        return False
    lead = started_at - float(identity["created"])
    return -2.0 <= lead <= IDENTITY_WINDOW_SEC


def verify_instance(info: "LockInfo") -> tuple[bool, str]:
    """記録のプロセスが本当にこのアプリか。(確かめられたか, どう確かめたか)"""
    if process_command_line(info.pid):
        ok = looks_like_this_app(info.pid, info.app_root)
        return ok, "コマンドライン"
    # コマンドラインが読めない端末では、実行ファイルと起動時刻で確かめる
    return identity_matches(process_identity(info.pid), info.started_at), "実行ファイルと起動時刻"


def owner_of(info: "LockInfo") -> str:
    """記録の PID が今どうなっているか。

    'gone'  … そのプロセスは居ない
    'self'  … 自分自身（再起動の後、たまたま同じ番号を割り当てられた。記録は前回の残り）
    'other' … 動いているが、このアプリではない（Windows は PID を使い回す）
    'ours'  … このアプリ（コマンドライン、または実行ファイルと起動時刻が合う）
    """
    if info.pid == os.getpid():
        return "self"
    if not is_process_alive(info.pid):
        return "gone"
    verified, _how = verify_instance(info)
    return "ours" if verified else "other"


def terminate_process(pid: int, *, timeout: float = TERMINATE_WAIT_SEC) -> bool:
    """PID を指定して1つだけ止める（プロセス名では止めない）。止まったら True。

    呼ぶ前に、このアプリのプロセスだと確かめておくこと。
    """
    for hard in (False, True):
        try:
            if os.name == "nt":
                cmd = ["taskkill", "/PID", str(pid)] + (["/F"] if hard else [])
                subprocess.run(cmd, capture_output=True, text=True, timeout=10, creationflags=_no_window())
            else:
                os.kill(pid, 9 if hard else 15)
        except (OSError, subprocess.SubprocessError) as exc:
            log.warning("pid=%s を止められませんでした: %s", pid, exc)
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            if not is_process_alive(pid):
                return True
            time.sleep(0.2)
    return not is_process_alive(pid)


def looks_like_this_app(pid: int, app_root: str) -> bool:
    """コマンドラインに、このアプリの起動スクリプトの場所が入っているか。

    別のフォルダーにある同じアプリや、無関係な Python は対象にしない。
    コマンドラインが取れなければ False（止めずに知らせるほうが安全）。
    """
    cmdline = process_command_line(pid)
    if not cmdline:
        return False
    normalized = cmdline.replace("\\", "/").lower()
    root = (app_root or str(app_config.APP_ROOT)).replace("\\", "/").rstrip("/").lower()
    return f"{root}/start_app.py" in normalized


# ----------------------------------------------------------------------
# 起動確認 API
# ----------------------------------------------------------------------
# 自分自身（127.0.0.1）への通信にプロキシを通さない。社内 PC はプロキシ設定に
# 127.0.0.1 の除外が無いことがあり、自分への通信までプロキシへ送られて失敗する
_LOCAL_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def local_request(url: str, *, timeout: float, data: Optional[bytes] = None,
                  method: Optional[str] = None, headers: Optional[dict] = None):
    request = urllib.request.Request(url, data=data, method=method, headers=headers or {})
    return _LOCAL_OPENER.open(request, timeout=timeout)


def probe_health(port: int, *, timeout: float = HEALTH_TIMEOUT_SEC) -> Optional[dict]:
    try:
        with local_request(f"http://127.0.0.1:{port}/api/health", timeout=timeout) as res:
            value = json.loads(res.read().decode("utf-8"))
            return value if isinstance(value, dict) else None
    except (urllib.error.URLError, OSError, ValueError):
        return None


def is_port_accepting(port: int, *, timeout: float = 0.5) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(timeout)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def proxy_settings() -> dict[str, str]:
    try:
        return {k: v for k, v in urllib.request.getproxies().items() if k in ("http", "https")}
    except Exception:  # noqa: BLE001 - 調査用なので握る
        return {}


def is_our_app(health: Optional[dict]) -> bool:
    """その応答が、同じアプリ（同じ app_id）か。"""
    return bool(health) and health.get("app_id") == _config().app_id


def request_shutdown(port: int, token: str, *, force: bool = False,
                     reason: str = "") -> dict:
    """POST /api/shutdown を送る。

    返り値: {"ok": True} 受け付けられた / {"busy": [...]} 処理中で断られた /
            {"ok": False} 届かない・鍵が違う
    """
    body = json.dumps({"force": force, "token": token, "reason": reason}).encode("utf-8")
    headers = {"Content-Type": "application/json", "X-App-Token": token}
    try:
        with local_request(f"http://127.0.0.1:{port}/api/shutdown", timeout=5, data=body,
                           method="POST", headers=headers) as res:
            return {"ok": bool(json.loads(res.read().decode("utf-8")).get("stopped"))}
    except urllib.error.HTTPError as exc:
        if exc.code == 409:
            try:
                running = json.loads(exc.read().decode("utf-8")).get("running", [])
            except (ValueError, OSError):
                running = []
            return {"ok": False, "busy": running or ["(不明な処理)"]}
        log.info("停止の要求が %s で断られました", exc.code)
        return {"ok": False}
    except (urllib.error.URLError, OSError, ValueError) as exc:
        log.info("停止の要求を送れませんでした: %s", exc)
        return {"ok": False}


def wait_port_silent(port: int, timeout: float) -> bool:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if probe_health(port, timeout=0.3) is None:
            return True
        time.sleep(0.2)
    return False


# ----------------------------------------------------------------------
# 既存インスタンスの判定
# ----------------------------------------------------------------------
@dataclass
class GuardResult:
    should_start: bool
    url: str = ""
    reason: str = ""


def check_existing() -> GuardResult:
    """すでに同じアプリが動いていないか。動いていれば合流先の URL を返す。

    「記録の PID が動いている」だけでは起動中と判断しない。PC を再起動すると、Windows は
    同じ番号を別のプログラムに割り当てることがある。そのままだと、いつまでも起動中と
    判断して画面に接続できない。起動確認の応答か、PID の照合（コマンドライン、または
    実行ファイルと起動時刻）が合うときだけ起動中とみなし、合わなければ記録を片付けて起動する。
    """
    info = read_lock()
    if info is None:
        if lock_unreadable():
            # 読めない記録が残っていると、作り直せずに起動の判定を繰り返してしまう
            log.warning("起動の記録が壊れていました。%s", CLEANED_HINT)
            remove_lock(only_mine=False)
            return GuardResult(True, reason="壊れていた起動の記録を片付けました")
        return GuardResult(True, reason="記録なし")
    owner = owner_of(info)
    if owner == "gone":
        remove_lock(only_mine=False)
        return GuardResult(True, reason=f"記録は残っていたが pid {info.pid} の前回のツールは終了していた")

    # このアプリが記録のポートで応答していれば、動いている（合流する）
    if info.port != STARTING_PORT:
        health = probe_health(info.port)
        if is_our_app(health):
            return _join_or_replace(info, health)
    if owner == "self":
        remove_lock(only_mine=False)
        return GuardResult(True, reason="記録は前回の残り（今の自分と同じ番号だった）")
    if owner == "other":
        log.warning("記録の pid=%s は別のプログラムでした（PID の使い回し）。%s", info.pid, CLEANED_HINT)
        remove_lock(only_mine=False)
        return GuardResult(True, reason=f"記録の pid {info.pid} は別のプログラムだった")
    if info.port == STARTING_PORT:
        return _wait_for_starting(info)
    return _replace_unresponsive(info)


def _replace_unresponsive(info: "LockInfo") -> GuardResult:
    """前回のツールが本当に残っているが応答しない。少し待ってから終わらせて起動し直す。"""
    log.warning("前回のツール（pid=%s）が応答しません。%.0f秒 待ちます", info.pid, UNRESPONSIVE_WAIT_SEC)
    deadline = time.monotonic() + UNRESPONSIVE_WAIT_SEC
    while time.monotonic() < deadline:
        health = probe_health(info.port, timeout=0.5)
        if is_our_app(health):
            return _join_or_replace(info, health)
        if not is_process_alive(info.pid):
            remove_lock(only_mine=False)
            return GuardResult(True, reason="前回のツールは終了していた")
        time.sleep(0.3)
    log.warning("前回のツール（pid=%s）を終わらせてから起動し直します", info.pid)
    if not terminate_process(info.pid):
        log.warning("前回のツール（pid=%s）を終わらせられませんでした。このまま起動します", info.pid)
    remove_lock(only_mine=False)
    return GuardResult(True, reason="応答しない前回のツールを終わらせた")


def _join_or_replace(info: "LockInfo", health: dict) -> GuardResult:
    """このアプリが応答している。同じ版なら合流、違う版なら入れ替える。"""
    running = str(health.get("version", ""))
    mine = _config().version
    if running and running != mine:
        return _replace_other_version(info, running, mine)
    log.info("すでに起動しています（pid=%s port=%s）", info.pid, info.port)
    return GuardResult(False, url=info.url, reason="同じアプリが起動中")


def _wait_for_starting(info: LockInfo) -> GuardResult:
    """1つ目が立ち上がる途中。反応が無いと思って2回押したときにここへ来る。"""
    log.info("1つ目が起動中です（pid=%s）。立ち上がるのを待ちます", info.pid)
    deadline = time.monotonic() + STARTING_WAIT_SEC
    while time.monotonic() < deadline:
        time.sleep(0.3)
        now = read_lock()
        if now is None:
            return GuardResult(True, reason="起動中だった記録が消えました")
        if now.port != STARTING_PORT:
            return GuardResult(False, url=now.url, reason="起動中だった1つ目に合流します")
        if not is_process_alive(now.pid):
            remove_lock(only_mine=False)
            return GuardResult(True, reason="起動中のプロセスが居なくなりました")
    log.warning("1つ目が %.0f秒 で立ち上がりませんでした。引き継いで起動します", STARTING_WAIT_SEC)
    remove_lock(only_mine=False)
    return GuardResult(True, reason="起動中のまま応答がないので引き継ぎます")


def _replace_other_version(info: LockInfo, running: str, mine: str) -> GuardResult:
    """違う版が動いている。入れ替えた新しい版が動かないままにならないよう、止めて起動し直す。"""
    log.warning("別の版が動いています（動作中=%s / ファイル=%s）。終了を頼みます", running, mine)
    answer = request_shutdown(info.port, info.token, reason=f"新しい版 {mine} の起動")
    if answer.get("ok") and wait_port_silent(info.port, REPLACE_WAIT_SEC):
        remove_lock(only_mine=False)
        return GuardResult(True, reason=f"別の版（{running}）を終了しました")
    log.warning("別の版を終了できませんでした。そちらに合流します")
    return GuardResult(False, url=info.url, reason=f"別の版（{running}）が動いています")
