# Rust 移行台帳（DODGE CHAOS / app_id `dodge-chaos`）

Python の部分（起動と配信、約2,300行）を Rust に移すための一覧と、決めたことの理由。
移行前の先頭はブランチ `before-rust`（v1.8.2）、引き継ぎの版は `cee09e4`（v1.9.0・Python の最後）、Rust 版は v2.0.0。契約の写しは [連携契約_v1.md](連携契約_v1.md)（アプリIDの表に1行足した）。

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
4. **見本**（`tests/golden/`）は 1.9.0 の Python から取った。HTTP 120件、設定の検査 49件、自動終了の判定 120場面、保存ファイル。
   取るための `capture.py` は 1.9.0 のコミットにある（Python なので、いまの版には置かない）。
   見本を取った後の画面の変更は、`saved-values.js` から `keepalive` を1行外したことだけ。同じ `capture.py` で取り直した。
5. 起動の入口は変えない。`Start.vbs` / `start.bat` はブラウザ版、`DodgeChaos.exe` を直接開くとデスクトップ版（新しく増えた）。
6. 前の版（Python）が動いたまま新しい版を起動したら、終了を頼んでから始める。自己ベストの持ち主を2つにしないため。
7. Visual C++ の再頒布パッケージが要らないよう、CRT を EXE に入れる（`.cargo/config.toml`）。
8. ゲームの中に未保存の状態は無いので、`--stop` が 3 になるのは契約確認の試験のときだけ。遊んでいる途中でも 0 で止まる（前の版と同じ）。

## 5. 前の版と変わること（契約・作りに合わせた結果）

| 項目 | 前の版 | いま | 理由 |
| --- | --- | --- | --- |
| ポート | 8765〜8768 | OS が選ぶ | 契約 §4 |
| 応答が途絶えて終わるまで | 10分。裏の画面は無期限 | 3分。裏の画面は12時間 | 契約 §10（`idle_exit_seconds` を書けば変えられる） |
| `stop.bat` の戻り値（処理中） | 2 | 3 | 契約 §6 |
| `stop.bat --status` の戻り値 | いつも 0 | 0 / 2 / 1 | 契約 §5 |
| `stop.bat` 失敗時の一時停止（pause） | あり | なし | 契約 §8 |
| 「起動し直されました」の帯 | 同じポートで起動し直すと出る | ふつうは出ない（ポートが変わるため「接続が切れました」になる） | 契約 §4 |
| `config/app.json` の `version`・`server.port`・`port_retry` | 使う | 残っていても使わない | 版は EXE が持つ。契約 §4 |
| `app/static` の書き換え（難易度の調整など） | 置き換えればすぐ効く | EXE に埋め込み。作り直しが要る | EXE 1つにする条件 |
| HTTP | 1.0 | 1.1（1要求ごとに閉じるのは同じ） | Axum |
| 設定ファイルの書き間違いの2行目 | Python の英語の文 | Rust の英語の文 | 1行目（日本語）は同じ |
| `--check` の Python・プロキシの行 | あり | なし | Python が無くなった。自分の確認はプロキシを通さない |

## 6. Python の側の誤りと思う点

いまの動きに合わせたうえで残したもの:

- `/static//js/main.js` のように `/` が重なる道は 404 ではなく 403 になる（害は無い）。
- 画面を閉じても、まれにすぐ終わらない。2つの画面を続けて閉じる試験で、Python 1.9.0 は418回中5回、
  Rust は同じ時間帯の321回中6回（差は誤差の範囲。それより前の約310回でも6回ほど）。
  通信を記録した2回は、どちらも Chromium が接続を開いただけで「閉じた」の知らせを送っておらず、サーバーには届いていない。
  このときは、応答が途絶えたとみなすまで（表の画面は3分、裏の画面は12時間）動き続ける。
  データは失われず、次に起動すれば動いているものにつながり、`stop.bat` でも止まる。
  デスクトップ版は窓を閉じたことを EXE が直接知るので、関係しない。
  Actions でも、閉じた後に終わることを確かめる試験が、まれにこの理由で失敗しうる。

## 7. 確認の結果

Windows の Actions（`.github/workflows/windows.yml`）で通したもの:

- 見本との比較、起動用ファイル、ゲームのロジック 137件
- 窓の操作（WebView2 を実際に操作。制限時間の選択・プレイ・途中終了・自己ベストの保存・「アプリを終了」・開き直し）
- ブラウザ版の画面、起動と停止、設定の誤り、残った記録ファイル
- 1.8.2 → 1.9.0 → 2.0.0 の自己ベストの引き継ぎ（前の版を履歴から取り出し、本物の Python で動かした）
- Python を PATH から外した別の PC で、`Start.vbs`・`start.bat`・`stop.bat`・`launcher_*.bat` と、連携契約 v1 の確認（`-Strict`）全項目

プロセスの一時停止を使う2件（スリープ明け、応答しない相手の強制終了）は Windows では行えず、Linux だけで確かめた。
窓を操作する口は、Actions の中だけで WebView2 のポリシーを使って開ける。配る EXE に試験用の口は無い。

## 8. 実機待ち

- ラインPC で、いつも使うブラウザーから 1.9.0 を開いて自己ベストが写ること（手順は運用手順の「更新」）。
- ラインPC に WebView2（Windows 11 と、更新済みの Windows 10 には入っている）があること。無ければ `Start.vbs` で遊べる。
- 署名の無い EXE を、社内のセキュリティ製品や SmartScreen が止めないこと。共有フォルダーからの起動も含む。
- 実際のスリープ・復帰（試験では、プロセスの一時停止で確かめた）。
- ランチャーへの登録（EXE の場所を登録するのは利用者）。
