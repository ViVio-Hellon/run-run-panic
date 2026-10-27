"""アプリ固有値の読み取り（`config/app.json`）

起動基盤（start_app / launch_guard / server / process_manager）は、アプリごとに
変わる値をすべてここから受け取る。コードの中にアプリ名やポート番号を書き散らさない。

必須の値（app_id・display_name・local_dir_name）が読めない場合は起動しない。
アプリの識別ができないと、多重起動の判定や安全な停止で別のアプリを取り違えるため。
それ以外の値は省略されていれば既定値で補う。
"""
from __future__ import annotations

import json
import os
import re
from dataclasses import dataclass
from pathlib import Path
from typing import Any, Optional

# このファイルの1つ上がアプリ本体のルート
APP_ROOT = Path(__file__).resolve().parent.parent

# 検証時に本番の設定を書き換えずに試せるよう、環境変数で差し替えられる
CONFIG_ENV = "APP_CONFIG_PATH"
DEFAULT_CONFIG_PATH = APP_ROOT / "config" / "app.json"

_ID_FORM = re.compile(r"^[a-z0-9][a-z0-9._-]{0,63}$")
_DIR_FORM = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_LOOPBACK = ("127.0.0.1", "localhost")

# 省略されたときの値
_DEFAULTS: dict[str, Any] = {
    "version": "0.0.0",
    "monitor_level": 1,
    "server": {"host": "127.0.0.1", "port": 8765, "port_retry": 3},
    # idle_exit_seconds: 心拍が途絶えてから止めるまで。ブラウザーが落ちたときの保険なので長め
    #   （閉じたときは閉じた合図で早く止まる）。スリープ・タブの休止で心拍が遅れても誤って止めない
    # sleep_gap_seconds: 見張りがこれより長く止まっていたらスリープ明けとみなす
    # resume_grace_seconds: スリープ明けに、心拍が戻るのを待つ長さ
    "monitoring": {"heartbeat_seconds": 15, "idle_exit_seconds": 600, "close_grace_seconds": 8,
                   "sleep_gap_seconds": 30, "resume_grace_seconds": 300},
    "retention": {"log_keep_days": 14, "work_keep_hours": 24},
}


class ConfigError(Exception):
    """設定ファイルが読めない・値がおかしい。メッセージはそのまま利用者に見せる。"""


@dataclass(frozen=True)
class AppConfig:
    app_id: str
    display_name: str
    version: str
    monitor_level: int
    local_dir_name: str
    host: str
    port: int
    port_retry: int
    heartbeat_seconds: float
    idle_exit_seconds: float
    close_grace_seconds: float
    sleep_gap_seconds: float
    resume_grace_seconds: float
    log_keep_days: int
    work_keep_hours: float
    path: Path

    def port_candidates(self) -> list[int]:
        """使用中だったときに順に試すポート。"""
        return [self.port + i for i in range(self.port_retry + 1)]

    def describe(self) -> str:
        """診断用の一覧（start.bat の確認とログの先頭に出す）。"""
        return "\n".join([
            f"アプリID      : {self.app_id}",
            f"表示名        : {self.display_name}",
            f"バージョン    : {self.version}",
            f"監視レベル    : {self.monitor_level}",
            f"設定ファイル  : {self.path}",
            f"アプリ本体    : {APP_ROOT}",
            f"待ち受け      : {self.host}  ポート候補 {self.port_candidates()}",
        ])


def config_path() -> Path:
    override = os.environ.get(CONFIG_ENV, "").strip()
    return Path(override) if override else DEFAULT_CONFIG_PATH


def _merge(base: dict[str, Any], override: dict[str, Any]) -> dict[str, Any]:
    result = {k: (_merge(v, {}) if isinstance(v, dict) else v) for k, v in base.items()}
    for key, value in override.items():
        if isinstance(value, dict) and isinstance(result.get(key), dict):
            result[key] = _merge(result[key], value)
        else:
            result[key] = value
    return result


def _number(raw: Any, name: str, *, minimum: float, maximum: float, integer: bool = False):
    if isinstance(raw, bool) or not isinstance(raw, (int, float)):
        raise ConfigError(f"{name} は数値で書いてください（いまは {raw!r}）")
    if integer and int(raw) != raw:
        raise ConfigError(f"{name} は整数で書いてください（いまは {raw!r}）")
    if not minimum <= raw <= maximum:
        raise ConfigError(f"{name} は {minimum}〜{maximum} の範囲で書いてください（いまは {raw!r}）")
    return int(raw) if integer else float(raw)


def parse(raw: Any, path: Path) -> AppConfig:
    """読み込んだ JSON を検査して `AppConfig` にする。"""
    if not isinstance(raw, dict):
        raise ConfigError(f"設定ファイルの形が違います（オブジェクトではありません）: {path}")
    for key in ("app_id", "display_name", "local_dir_name"):
        if not isinstance(raw.get(key), str) or not raw[key].strip():
            raise ConfigError(f"設定ファイルに {key} がありません: {path}")
    if not _ID_FORM.match(raw["app_id"]):
        raise ConfigError(f"app_id は英小文字・数字・記号(. _ -)で書いてください: {raw['app_id']!r}")
    if not _DIR_FORM.match(raw["local_dir_name"]):
        raise ConfigError(
            f"local_dir_name は英数字と記号(. _ -)で書いてください: {raw['local_dir_name']!r}")

    conf = _merge(_DEFAULTS, raw)
    server = conf["server"]
    monitoring = conf["monitoring"]
    retention = conf["retention"]
    host = str(server.get("host", "127.0.0.1"))
    if host not in _LOOPBACK:
        # LAN から届く待ち受けにすると、ファイアウォールの警告と第三者からの操作の両方を招く
        raise ConfigError(f"server.host は 127.0.0.1 にしてください（いまは {host!r}）")

    heartbeat = _number(monitoring["heartbeat_seconds"], "monitoring.heartbeat_seconds", minimum=1, maximum=600)
    idle = _number(monitoring["idle_exit_seconds"], "monitoring.idle_exit_seconds", minimum=1, maximum=86400)
    sleep_gap = _number(monitoring["sleep_gap_seconds"], "monitoring.sleep_gap_seconds", minimum=2, maximum=3600)
    # 心拍が途絶えたと決める前に、スリープ明けを見分けられないといけない。
    # 無応答の待ち時間が「スリープの見分け＋心拍2回分」より短いと、短いスリープでも誤って止まる
    if idle < sleep_gap + heartbeat * 2:
        raise ConfigError(
            f"monitoring.idle_exit_seconds（{idle:g}秒）は、sleep_gap_seconds（{sleep_gap:g}秒）＋"
            f"heartbeat_seconds の2倍（{heartbeat * 2:g}秒）以上にしてください。"
            f"短いと、スリープやタブの休止から戻ったときに誤って終了します")

    return AppConfig(
        app_id=raw["app_id"],
        display_name=raw["display_name"],
        version=str(conf["version"]),
        monitor_level=_number(conf["monitor_level"], "monitor_level", minimum=1, maximum=3, integer=True),
        local_dir_name=raw["local_dir_name"],
        host=host,
        port=_number(server["port"], "server.port", minimum=1024, maximum=65000, integer=True),
        port_retry=_number(server["port_retry"], "server.port_retry", minimum=0, maximum=20, integer=True),
        heartbeat_seconds=heartbeat,
        idle_exit_seconds=idle,
        close_grace_seconds=_number(monitoring["close_grace_seconds"], "monitoring.close_grace_seconds",
                                    minimum=0, maximum=3600),
        sleep_gap_seconds=sleep_gap,
        resume_grace_seconds=_number(monitoring["resume_grace_seconds"], "monitoring.resume_grace_seconds",
                                     minimum=0, maximum=86400),
        log_keep_days=_number(retention["log_keep_days"], "retention.log_keep_days",
                              minimum=1, maximum=3650, integer=True),
        work_keep_hours=_number(retention["work_keep_hours"], "retention.work_keep_hours",
                                minimum=0, maximum=24 * 365),
        path=path,
    )


_cache: dict[Path, AppConfig] = {}


def load(path: Optional[Path] = None, *, refresh: bool = False) -> AppConfig:
    """設定を読む。読めなければ `ConfigError`（理由と場所をメッセージに入れる）。"""
    target = Path(path) if path else config_path()
    if not refresh and target in _cache:
        return _cache[target]
    try:
        raw = json.loads(target.read_text(encoding="utf-8"))
    except FileNotFoundError:
        raise ConfigError(f"設定ファイルがありません: {target}") from None
    except (OSError, ValueError) as exc:
        raise ConfigError(f"設定ファイルを読めません: {target}\n{exc}") from None
    conf = parse(raw, target)
    _cache[target] = conf
    return conf
