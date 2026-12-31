# Rust 移行台帳（DODGE CHAOS / app_id `dodge-chaos`）

Python の部分（起動と配信、約2,300行）を Rust に移すための一覧と、決めたことの理由。
移行前の先頭はブランチ `before-rust`（v1.8.2）。契約の写しは [連携契約_v1.md](連携契約_v1.md)（アプリIDの表に1行足した）。

## 1. 機能

| 機能 | Python（移行前） | Rust | 確かめ方 |
| --- | --- | --- | --- |
| 画面・静的ファイルの配信 | `foundation/web.py` `app/routes/pages.py` | `core/src/router.rs` | 見本 `http.json` |
| 起動待機・起動失敗の画面 | `loading.html` | 同じ HTML を配る | 見本 `http.json` |
| 鍵・Host・Origin の検査 | `foundation/web.py` | `core/src/router.rs` | 見本 `http.json` |
| `/api/health` `/api/alive` `/api/shutdown` | `foundation/web.py` | `core/src/router.rs` | 見本 `http.json` |
| 自己ベストの保存 `/api/saved` | `app/saved_values.py`（1.9.0 で追加） | `core/src/saved.rs` | 見本 `http.json` `saved.json` |
| 設定の検査 | `foundation/app_config.py` | `core/src/config.rs` | 見本 `config.json` |
| ローカル領域・古いファイルの整理 | `foundation/local_area.py` | `core/src/local_area.rs` | 単体試験 |
| ログ（形・14日） | `foundation/logging_setup.py` | `core/src/logging.rs` | 単体試験 |
| 画面が無くなったら終わる・スリープの見分け | `foundation/idle_watch.py` | `core/src/idle.rs` | 見本 `idle.json` |
| 多重起動の防止・版の入れ替え | `launch_guard.py` | `core/src/instance.rs` `control.rs` | e2e・契約の確認 |
| 停止 | `process_manager.py` | `core/src/control.rs`（`--stop`） | e2e・契約の確認 |
| 起動・診断・失敗の伝え方 | `start_app.py` `server.py` | `src-tauri/src/main.rs` `core/src/web.rs` | e2e |
| ゲーム本体 | `app/static` `app/templates` | そのまま EXE に埋め込む | JS の試験 |

## 2. データ

| データ | 場所 | 扱い |
| --- | --- | --- |
| 自己ベスト（通常・梱包・イライラ棒・運搬×1〜5分）、選んだ制限時間 | 1.8.2 まで: ブラウザーの localStorage（`http://127.0.0.1:8765`〜`8768`）。1.9.0 から: `%LOCALAPPDATA%\DodgeChaos\data\saved.json` にも | 消さない。大きいほうを残す |
| 起動の記録 | `runtime\instance.json`（Python）→ `runtime\state.json`（Rust） | 止まれば消える |
| ログ | `logs\YYYYMMDD.log` | 同じ場所・同じ形で続ける |
| `cache` `work` `backup` | 同じ | 変えない |
| `pycache` | Python のキャッシュ | Rust は作らない・触らない（手で消してよい） |

DB・CSV・帳票・印刷・共有フォルダーは使っていない。

## 3. 外とのつながり

- ブラウザー（`http://127.0.0.1`）、ランチャー（連携契約 v1）、GitHub Pages や `index.html` の直接表示（サーバー無し。localStorage だけで遊べる）。
- 外部への通信は無い。

## 4. 決めたことと理由

1. **自己ベストは2段で引き継ぐ。** localStorage はポートごとに分かれ、契約はポート0を求める。
   Rust 版からは前のポートの localStorage を読めないので、Python の最後の版 **1.9.0** が、いままでのポートのまま
   `data\saved.json` へ写す。Rust 版（2.0.0 以降）は同じファイルを読む。
   そのため、入れ替える前に 1.9.0 を利用者ごとに1回開く（[運用手順.md](運用手順.md) の「更新」）。
2. JavaScript の変更は、保存先と突き合わせる `saved-values.js` の追加と、言葉から「Python」を外しただけ。
   どちらも 1.9.0 で済ませ、見本はその後に取った。
3. 自己ベストの突き合わせは大きいほう、制限時間は保存先のほうを使う。鍵の無い画面（GitHub Pages など）は何もしない。
