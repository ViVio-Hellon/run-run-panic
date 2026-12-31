//! 前の版（Python）が動いたままなら、正常終了を頼んでから始める。
//!
//! 自己ベストの持ち主を2つにしないため。記録は `runtime\instance.json`（pid・ポート・鍵）。
use std::path::Path;
use std::time::{Duration, Instant};

use serde_json::Value;

use crate::{http, logging, process};

/// 前の版が残っていれば止める。止めたら true。止められなければ理由
pub fn take_over(root: &Path) -> Result<bool, String> {
    let path = root.join("runtime").join("instance.json");
    let Ok(bytes) = std::fs::read(&path) else { return Ok(false) };
    let info: Value = serde_json::from_slice(&bytes).unwrap_or_default();
    let port = info["port"].as_u64().and_then(|p| u16::try_from(p).ok()).unwrap_or(0);
    let pid = info["pid"].as_u64().and_then(|p| u32::try_from(p).ok()).unwrap_or(0);
    let alive = port != 0 && http::health(port).is_some();
    if alive {
        logging::info("guard", &format!("前の版が動いているので、終了を頼みます（pid={pid}）"));
        let token = info["token"].as_str().unwrap_or("");
        let started = process::started(pid);
        http::call(port, "POST", "/api/shutdown", token, r#"{"reason": "新しい版への入れ替え"}"#, Duration::from_secs(3));
        let end = Instant::now() + Duration::from_secs(12);
        while http::health(port).is_some() || (started.is_some() && process::started(pid) == started) {
            if Instant::now() > end {
                return Err("前の版が終わりません。前の版の画面で「アプリを終了」を押してから、もう一度起動してください。".into());
            }
            std::thread::sleep(Duration::from_millis(200));
        }
    }
    let _ = std::fs::remove_file(path); // 前の版が消していれば何もしない
    Ok(alive)
}
