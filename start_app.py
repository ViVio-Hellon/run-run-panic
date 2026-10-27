#!/usr/bin/env python3
"""Python 側の起動開始点

アプリ本体を読む前に実行環境を整え、多重起動を判定し、サーバーを立てて
ブラウザーを開く。業務の処理はここに書かない。

    Start.vbs（通常） / start.bat（診断）
        └─ start_app.py              ← ここ
             ├─ Python キャッシュをローカル領域へ向ける
             ├─ 実行環境の確認         （Python の版・設定・ローカル領域への書き込み）
             ├─ launch_guard           （多重起動の判定）
             ├─ server                 （待ち受け。準備が終わるまでは起動待機画面）
             ├─ ブラウザーを開く
             └─ app.initialize        （アプリの準備）→ 準備完了

使い方:
    python start_app.py               起動してブラウザーを開く
    python start_app.py --no-browser  ブラウザーを開かない（検証用）
    python start_app.py --check       実行環境の確認だけして終わる（診断用）
"""
from __future__ import annotations

import sys

# ローカル領域が決まるまでは、共有されうるアプリ本体の中に __pycache__ を作らない
sys.dont_write_bytecode = True

import argparse  # noqa: E402
import os  # noqa: E402
import secrets  # noqa: E402
import signal  # noqa: E402
import threading  # noqa: E402
import time  # noqa: E402
import webbrowser  # noqa: E402
from pathlib import Path  # noqa: E402
from typing import Optional  # noqa: E402

APP_ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(APP_ROOT))


def _report_broken_install(exc: BaseException) -> None:
    """共通基盤そのものが読めない（フォルダーの一部が欠けた等）ときの知らせ方。

    Start.vbs（pythonw）には画面が無いので、黙って終わると「何も起きない」に見える。
    標準ライブラリだけで、理由を書いた HTML を一時フォルダーに置いてブラウザーで開く。
    """
    import html
    import tempfile

    message = f"アプリのファイルを読み込めません: {exc}"
    if sys.stderr is not None:
        print(f"[エラー] {message}", file=sys.stderr)
    if "--no-browser" in sys.argv or "--check" in sys.argv:
        return
    try:
        target = Path(tempfile.gettempdir()) / "app-startup-error.html"
        target.write_text(
            "<!doctype html><meta charset='utf-8'><title>起動できませんでした</title>"
            "<body style='font-family:Meiryo,sans-serif;background:#05060f;color:#e8f6ff;padding:32px'>"
            "<h1 style='color:#ff7fe6'>起動できませんでした</h1>"
            f"<p>{html.escape(message)}</p>"
            f"<p>アプリのフォルダー（{html.escape(str(APP_ROOT))}）の一部が欠けている可能性があります。"
            "配布元のフォルダーを丸ごとコピーし直してください。</p>"
            "<p>詳しい原因は start.bat を実行すると表示されます。</p></body>",
            encoding="utf-8")
        webbrowser.open(target.as_uri())
    except Exception:  # noqa: BLE001 - 失敗の報告で失敗しない
        pass


try:
    from foundation import bootstrap

    bootstrap.redirect_pycache()

    from foundation import app_config, local_area, logging_setup
except Exception as _exc:  # noqa: BLE001 - 理由を伝えてから終わる
    _report_broken_install(_exc)
    raise SystemExit(1)

MIN_PYTHON = (3, 9)
LISTEN_TIMEOUT_SEC = 15.0
# 停止を頼んでから待ち受けが終わるまでの上限。過ぎたら確実に終了する
# （残ったプロセスがあると、次の起動が古いものに合流してしまう）
EXIT_WAIT_SEC = 6.0
# 停止を頼まれてから、プロセスが確実に終わるまでの上限。
# アプリの準備が固まっていても（ネットワークの応答待ちなど）、これを過ぎたら終了する。
# 残ったプロセスはアプリのフォルダーを使用中のままにし、削除も入れ替えもできなくする
STOP_DEADLINE_SEC = EXIT_WAIT_SEC + 2.0

_BOOT_AT = time.monotonic()
log = logging_setup.get_logger("launcher")


class StartupError(RuntimeError):
    """利用者に見せる、次に何をすればよいかが分かる形のエラー。"""

    def __init__(self, message: str, hint: str = "") -> None:
        super().__init__(message)
        self.hint = hint


# ----------------------------------------------------------------------
# 1. 実行環境の確認
# ----------------------------------------------------------------------
def check_python_version() -> None:
    if sys.version_info < MIN_PYTHON:
        raise StartupError(
            f"Python {MIN_PYTHON[0]}.{MIN_PYTHON[1]} 以上が必要です（いまは {sys.version.split()[0]}）",
            "https://www.python.org/downloads/ から新しい Python を入れてください。")


def load_config() -> app_config.AppConfig:
    try:
        return app_config.load()
    except app_config.ConfigError as exc:
        raise StartupError(str(exc), "config/app.json を配布元の内容に戻してください。") from None


def check_local_area(conf: app_config.AppConfig) -> Path:
    try:
        return local_area.ensure(conf)
    except OSError as exc:
        raise StartupError(
            f"作業用フォルダーを作れません: {local_area.local_root(conf)}",
            f"書き込みの権限と、ディスクの空きを確認してください。\n({exc})") from None


def run_environment_checks() -> app_config.AppConfig:
    check_python_version()
    conf = load_config()
    check_local_area(conf)
    return conf


def describe_environment(conf: app_config.AppConfig) -> str:
    import launch_guard

    proxies = launch_guard.proxy_settings()
    lines = [
        conf.describe(),
        local_area.describe(conf),
        f"Python        : {sys.version.split()[0]} ({sys.executable})",
        f"Python キャッシュ: {sys.pycache_prefix or '(書き込まない)'}",
        "プロキシ設定  : " + (", ".join(f"{k}={v}" for k, v in sorted(proxies.items())) or "なし"),
    ]
    if proxies:
        lines.append("  ※このアプリはプロキシを通さずに 127.0.0.1 へ接続します。"
                     "ブラウザー側でも 127.0.0.1 が除外されているか確認してください。")
    return "\n".join(lines)


# ----------------------------------------------------------------------
# 2. 起動
# ----------------------------------------------------------------------
def start(conf: app_config.AppConfig, *, open_browser: bool = True) -> int:
    import app
    import launch_guard
    import server as server_module
    from foundation.idle_watch import IdleWatch
    from foundation.web import WebApp

    log.info("=" * 60)
    log.info("起動: %s %s (pid=%s)", conf.display_name, conf.version, os.getpid())
    log.info("Python: %s (%s)", sys.version.split()[0], sys.executable)
    log.info("アプリ本体: %s", APP_ROOT)
    log.info("ローカル領域: %s", local_area.local_root(conf))
    removed = local_area.clean_work(conf) + logging_setup.prune(conf)
    if removed:
        log.info("古い一時ファイル・ログを %s 件片付けました", removed)

    # --- 多重起動の判定 ---
    # 先に記録を作る（作れたかどうかで決める）ので、同時に押されても2つ目は必ず外れる
    while not launch_guard.try_acquire():
        guard = launch_guard.check_existing()
        if not guard.should_start:
            log.info("既存のインスタンスに合流します: %s（%s）", guard.url, guard.reason)
            print(f"すでに起動しています。ブラウザーを開きます: {guard.url}")
            if open_browser and guard.url:
                webbrowser.open(guard.url)
            return 0
        log.info("多重起動の判定: %s", guard.reason)

    token = secrets.token_urlsafe(24)
    log_dir = str(local_area.local_dir(conf, "logs"))

    def make_web(port: int) -> WebApp:
        web = WebApp(conf, token=token, port=port, log_dir=log_dir)
        app.register(web)
        return web

    # ここから先の失敗は、必ず記録を消してから伝える（残すと次の起動が待たされる）
    try:
        srv = server_module.bind_first_free(make_web, conf.host, conf.port_candidates())
        if srv is None:
            raise StartupError(
                f"使えるポートがありません（試した番号: {conf.port_candidates()}）",
                "他のアプリが使っている可能性があります。config/app.json の port を変えるか、"
                "そのアプリを終了してください。")
        thread = srv.run_in_background()
        check = server_module.diagnose_listening(srv.port, timeout=LISTEN_TIMEOUT_SEC)
        if not check.ok and not check.tcp_ok:
            srv.stop("起動の確認に失敗")
            raise StartupError("サーバーを起動できませんでした", check.hint)
    except BaseException:
        launch_guard.remove_lock()
        raise
    if not check.ok:
        # 待ち受けはできている。確認の経路（プロキシなど）の問題なので、続けて画面を開く
        log.warning("起動確認の応答を取れませんでしたが、続行します:\n%s", check.hint)
        print("[注意] 起動の確認応答を取れませんでした。画面が出ない場合は次を確認してください:")
        print(check.hint)

    launch_guard.write_lock(srv.port, token)
    web = srv.web
    stopper = _Stopper(srv)
    web.on_shutdown = stopper.request
    _install_signal_handlers(stopper)

    # 実行中はアプリのフォルダーを作業フォルダーにしない（使用中のままにしないため）
    try:
        os.chdir(local_area.local_root(conf))
    except OSError:
        pass

    try:
        # 画面が無くなったら止める（監視レベル1）。準備の前から見張る ──
        # 準備が失敗・停滞して理由の画面を出しているときも、その画面を閉じれば終わる
        watch = IdleWatch(stopper.request, idle_sec=conf.idle_exit_seconds,
                          grace_sec=conf.close_grace_seconds,
                          sleep_gap_sec=conf.sleep_gap_seconds,
                          resume_grace_sec=conf.resume_grace_seconds,
                          busy=lambda: bool(web.busy()))
        web.idle_watch = watch
        watch.start()

        if open_browser:
            log.info("ブラウザーを開きます: %s", srv.url)
            webbrowser.open(srv.url)
        else:
            print(f"起動しました: {srv.url}", flush=True)
        log.info("起動待機画面まで %.2f秒", time.monotonic() - _BOOT_AT)

        try:
            app.initialize(web)
        except Exception as exc:  # noqa: BLE001 - サーバーは落とさず、画面に理由を出す
            log.exception("アプリの準備に失敗しました")
            web.mark_error(f"アプリの準備に失敗しました: {exc}")
        else:
            if not srv.stop_requested:
                web.mark_ready()

        _hold_until_stopped(srv, thread)
        return 0
    finally:
        launch_guard.remove_lock()
        log.info("終了しました（%s）", srv.stop_reason or "理由なし")


class _Stopper:
    """停止の受付口。画面・stop.bat・自動終了・シグナルはすべてここを通る。

    待ち受けを閉じるだけでは足りない。アプリの準備が固まっていると、メインの処理が
    戻ってこないので、待ち受けが閉じてもプロセスは残る（stop.bat は「止めた」と
    思い、フォルダーは使用中のまま消せなくなる）。そこで停止を頼まれたら見張りを
    立て、期限までに終わらなければ記録を片付けてから確実に終了させる。
    """

    def __init__(self, srv) -> None:
        self.srv = srv
        self._armed = threading.Event()

    def request(self, reason: str = "") -> None:
        self.srv.stop(reason)
        if self._armed.is_set():
            return
        self._armed.set()
        threading.Thread(target=self._deadline, name="stop-deadline", daemon=True).start()

    def _deadline(self) -> None:
        time.sleep(STOP_DEADLINE_SEC)
        # ここまで来たら、メインの処理が戻ってきていない
        log.warning("停止の要求から %.0f秒 たっても終わらないので、プロセスを終了します",
                    STOP_DEADLINE_SEC)
        _force_exit()


def _force_exit() -> None:
    """記録を片付けてから、確実にプロセスを終える。"""
    import logging

    import launch_guard
    launch_guard.remove_lock()
    logging.shutdown()
    os._exit(0)


def _install_signal_handlers(stopper) -> None:
    """Ctrl+C（診断起動）や終了シグナルで、後片付けをしてから止める。"""
    def handler(signum, _frame):
        stopper.request(f"シグナル {signum}")

    for name in ("SIGINT", "SIGTERM", "SIGBREAK"):
        sig = getattr(signal, name, None)
        if sig is None:
            continue
        try:
            signal.signal(sig, handler)
        except (ValueError, OSError):
            pass


def _hold_until_stopped(srv, thread) -> None:
    """待ち受けが終わるまで待つ。停止を頼まれた後は上限つきで待ち、過ぎたら確実に終了する。"""
    while thread.is_alive():
        thread.join(timeout=0.5)
        if not srv.stop_requested:
            continue
        thread.join(timeout=EXIT_WAIT_SEC)
        if thread.is_alive():
            log.warning("待ち受けが %.0f秒 で終わらないので、プロセスを終了します", EXIT_WAIT_SEC)
            _force_exit()
        return


# ----------------------------------------------------------------------
# 3. 失敗の伝え方
# ----------------------------------------------------------------------
def report_failure(error: StartupError, *, open_browser: bool,
                   conf: Optional[app_config.AppConfig] = None) -> None:
    """コンソールとブラウザーの両方に出す。

    Start.vbs（pythonw）から起動した場合は標準出力が見えないので、
    エラーの HTML をローカル領域に書いてブラウザーで開く。
    """
    if sys.stderr is not None:
        print(f"\n[エラー] {error}", file=sys.stderr)
        if error.hint:
            print(error.hint, file=sys.stderr)
    log.error("起動に失敗: %s / %s", error, error.hint)
    if not open_browser:
        return
    log_dir = "(ローカル領域を特定できませんでした)"
    target = None
    if conf is not None:
        log_dir = str(local_area.local_dir(conf, "logs"))
        target = local_area.local_dir(conf, "work") / "startup-error.html"
    try:
        path = _write_error_page(str(error), error.hint, log_dir, target)
        webbrowser.open(path.as_uri())
    except Exception as exc:  # noqa: BLE001 - 失敗の報告で失敗しない
        if sys.stderr is not None:
            print(f"(エラー画面を出せませんでした: {exc})", file=sys.stderr)


def _write_error_page(message: str, hint: str, log_dir: str, target: Optional[Path]) -> Path:
    import html
    import tempfile

    if target is None:
        target = Path(tempfile.gettempdir()) / "app-startup-error.html"
    target.parent.mkdir(parents=True, exist_ok=True)
    hint_html = f'<div class="hint">{html.escape(hint)}</div>' if hint else ""
    target.write_text(f"""<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>起動できませんでした</title>
<style>
 body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#05060f;color:#e8f6ff;
      font-family:"Segoe UI","Meiryo",system-ui,sans-serif;line-height:1.7}}
 .box{{width:min(600px,calc(100vw - 32px));border:1px solid #ff2bd6;border-radius:8px;padding:28px;
      background:#0a1030;box-shadow:0 0 24px rgba(255,43,214,.25)}}
 h1{{margin:0 0 12px;font-size:20px;color:#ff7fe6}}
 .hint{{margin-top:14px;padding:12px 14px;background:rgba(255,43,214,.1);border-left:3px solid #ff2bd6;
       white-space:pre-wrap}}
 code{{font-family:Consolas,monospace;background:rgba(255,255,255,.08);padding:2px 6px;border-radius:3px;
      word-break:break-all}}
 dt{{margin-top:14px;color:#8fa3c7;font-size:13px}} dd{{margin:2px 0 0}}
</style></head>
<body><main class="box">
<h1>起動できませんでした</h1>
<p>{html.escape(message)}</p>
{hint_html}
<dl><dt>ログの場所</dt><dd><code>{html.escape(log_dir)}</code></dd>
<dt>原因を詳しく見るには</dt><dd>アプリのフォルダーにある <code>start.bat</code> を実行してください。</dd></dl>
</main></body></html>
""", encoding="utf-8")
    return target


# ----------------------------------------------------------------------
# CLI
# ----------------------------------------------------------------------
def main(argv: Optional[list[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="アプリを起動する")
    parser.add_argument("--no-browser", action="store_true", help="ブラウザーを開かない（検証用）")
    parser.add_argument("--check", action="store_true", help="実行環境の確認だけして終わる（診断用）")
    args = parser.parse_args(argv)
    open_browser = not args.no_browser

    conf = None
    try:
        conf = run_environment_checks()
        logging_setup.setup(conf)
        if args.check:
            print("実行環境の確認: 問題ありません\n")
            print(describe_environment(conf))
            return 0
        return start(conf, open_browser=open_browser)
    except StartupError as exc:
        if conf is not None:
            try:
                logging_setup.setup(conf)
            except OSError:
                pass
        report_failure(exc, open_browser=open_browser and not args.check, conf=conf)
        return 1
    except KeyboardInterrupt:
        print("\n中断しました")
        return 0
    except Exception as exc:  # noqa: BLE001 - 想定外の失敗でも理由を画面に出す
        log.exception("起動中に想定外のエラーが起きました")
        report_failure(StartupError(
            f"アプリを組み立てられませんでした: {exc}",
            "アプリのフォルダーの一部が欠けている・壊れている可能性があります。\n"
            "配布元のフォルダーを丸ごとコピーし直してください。"),
            open_browser=open_browser, conf=conf)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
