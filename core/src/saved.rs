//! 自己ベストと制限時間の保存先（`data\saved.json`）。前の版 1.9.0 と同じファイル・同じ形。
//!
//! 自己ベストは大きいほうを残す。設定は後から来た値で置き換える。
use std::io;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, MutexGuard};

use serde_json::{json, Map, Value};

use crate::{logging, pyjson};

static LOCK: Mutex<()> = Mutex::new(());

pub fn file(root: &Path) -> PathBuf {
    root.join("data").join("saved.json")
}

/// 書いている途中で終わらないための錠
pub fn lock() -> MutexGuard<'static, ()> {
    LOCK.lock().unwrap_or_else(|e| e.into_inner())
}

fn is_setting(key: &str) -> bool {
    key.contains("settings")
}

fn valid(key: &str, value: &Value) -> bool {
    let Some(rest) = key.strip_prefix("dodge-chaos.") else { return false };
    let Some(text) = value.as_str() else { return false };
    let key_ok = (1..=60).contains(&rest.len()) && rest.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || matches!(b, b'.' | b'-'));
    key_ok && if is_setting(key) {
        text.chars().count() <= 1000
    } else {
        (1..=15).contains(&text.len()) && text.bytes().all(|b| b.is_ascii_digit())
    }
}

/// 保存した値。無ければ空。壊れていれば別名でよけて空にする（消さない）
pub fn load(path: &Path) -> io::Result<Map<String, Value>> {
    let bytes = match std::fs::read(path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Map::new()),
        r => r?,
    };
    let parsed: Option<Value> = serde_json::from_slice(&bytes).ok();
    match parsed.as_ref().and_then(|v| v.get("values")).and_then(Value::as_object) {
        Some(values) => Ok(values.iter().filter(|(k, v)| valid(k, v)).map(|(k, v)| (k.clone(), v.clone())).collect()),
        None => {
            let aside = path.with_file_name(format!("saved.json.broken-{}", chrono::Local::now().timestamp()));
            logging::warning("saved", &format!("保存した値を読めません。{} へよけます", aside.display()));
            std::fs::rename(path, aside)?;
            Ok(Map::new())
        }
    }
}

/// 届いた値を合わせて書く。合わせた後の値を返す
pub fn merge(path: &Path, incoming: &Map<String, Value>) -> io::Result<Map<String, Value>> {
    let _held = lock();
    let mut values = load(path)?;
    let before = values.clone();
    let score = |v: &Value| v.as_str().and_then(|s| s.parse::<u64>().ok());
    for (key, value) in incoming.iter().filter(|(k, v)| valid(k, v)) {
        if is_setting(key) || values.get(key).is_none_or(|old| score(value) > score(old)) {
            values.insert(key.clone(), value.clone());
        }
    }
    if values != before {
        if let Some(dir) = path.parent() {
            std::fs::create_dir_all(dir)?;
        }
        let tmp = path.with_file_name("saved.json.tmp");
        std::fs::write(&tmp, pyjson::dumps(&json!({"values": values})))?;
        std::fs::rename(tmp, path)?;
    }
    Ok(values)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn broken_file_is_put_aside_not_deleted() {
        let t = tempfile::tempdir().unwrap();
        let path = file(t.path());
        std::fs::create_dir_all(path.parent().unwrap()).unwrap();
        std::fs::write(&path, "{\"values\": {").unwrap();
        assert!(load(&path).unwrap().is_empty());
        let kept = std::fs::read_dir(t.path().join("data")).unwrap().flatten().next().unwrap();
        assert!(kept.file_name().to_string_lossy().starts_with("saved.json.broken-"));
        assert_eq!(std::fs::read_to_string(kept.path()).unwrap(), "{\"values\": {");
    }
}
