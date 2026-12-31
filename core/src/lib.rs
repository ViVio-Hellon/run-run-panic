//! DODGE CHAOS のサーバー側（ゲーム本体は app/ の JavaScript）。
//!
//! ```text
//! config      config/app.json の検査        local_area  %LOCALAPPDATA%\DodgeChaos
//! logging     logs\YYYYMMDD.log             saved       data\saved.json（自己ベストと制限時間）
//! router      画面と API の応答             web         ブラウザ版の待ち受け（127.0.0.1 のポート0）
//! idle        画面が無くなったら終わる      instance    多重起動の防止
//! control     連携契約 v1（通知・状態・停止）  legacy   前の版（Python）が残っていれば止める
//! ```
pub mod config;
pub mod control;
pub mod http;
pub mod idle;
pub mod instance;
pub mod legacy;
pub mod local_area;
pub mod logging;
pub mod process;
pub mod pyjson;
pub mod router;
pub mod saved;
pub mod start;
pub mod web;

pub const APP_ID: &str = "dodge-chaos";
pub const DISPLAY_NAME: &str = "DODGE CHAOS";
pub const VERSION: &str = env!("CARGO_PKG_VERSION");
