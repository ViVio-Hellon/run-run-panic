"""Python キャッシュの置き場所をローカル領域へ向ける

アプリ本体が共有フォルダーにあると、Python は既定でその中に `__pycache__` を作る。
利用者ごとに書き込みがぶつかり、権限が無ければ毎回コンパイルし直すことになる。

入口のスクリプト（start_app.py / process_manager.py）は、最初に
`sys.dont_write_bytecode = True` にしてからこのモジュールを読み、
`redirect_pycache()` でローカル領域の `pycache` へ向け直す。
それ以降に読み込むモジュールのキャッシュは、すべてローカル領域に置かれる。
"""
from __future__ import annotations

import sys
from pathlib import Path
from typing import Optional


def redirect_pycache() -> Optional[Path]:
    """`sys.pycache_prefix` をローカル領域へ向ける。向けた先を返す。

    設定が読めない・フォルダーを作れないときは、キャッシュを書かないまま続ける
    （共有側を汚すよりは、毎回コンパイルするほうがよい）。
    """
    from . import app_config, local_area

    try:
        conf = app_config.load()
        target = local_area.local_dir(conf, "pycache")
        target.mkdir(parents=True, exist_ok=True)
    except (app_config.ConfigError, OSError):
        sys.dont_write_bytecode = True
        return None
    sys.pycache_prefix = str(target)
    sys.dont_write_bytecode = False
    return target
