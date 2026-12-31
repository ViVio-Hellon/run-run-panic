//! 利用者ごとのローカル領域（`%LOCALAPPDATA%\DodgeChaos`）。
//!
//! ```text
//! runtime 起動中の状態   logs 記録   cache 再取得できるデータ   work 一時ファイル
//! backup  バックアップ   data 残しておく値（自己ベスト。自動では消さない）
//! ```
//! 環境変数 `APP_LOCAL_DIR` で丸ごと差し替えられる（検証で本番の領域を汚さないため）。
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime};

use crate::config::Config;

pub const SUBDIRS: [&str; 6] = ["runtime", "logs", "cache", "work", "backup", "data"];

fn env(name: &str) -> Option<PathBuf> {
    std::env::var(name).ok().filter(|v| !v.trim().is_empty()).map(|v| PathBuf::from(v.trim()))
}

pub fn root(conf: &Config) -> PathBuf {
    let base = || env("LOCALAPPDATA").or_else(|| env("XDG_DATA_HOME"))
        .unwrap_or_else(|| env("HOME").unwrap_or_default().join(".local").join("share"));
    env("APP_LOCAL_DIR").unwrap_or_else(|| base().join(&conf.local_dir_name))
}

/// 領域を作り、書き込めることを確かめる
pub fn ensure(root: &Path) -> std::io::Result<()> {
    for name in SUBDIRS {
        std::fs::create_dir_all(root.join(name))?;
    }
    let probe = root.join("runtime").join(format!(".write-test-{}", std::process::id()));
    std::fs::write(&probe, "ok")?;
    std::fs::remove_file(probe)
}

/// `dir` の中で、最後に書かれてから `keep` を過ぎたものを消す。使用中などで消せなければ次回に回す
pub fn prune(dir: &Path, keep: Duration, now: SystemTime, only_logs: bool) -> usize {
    let old = |p: &Path| {
        let at = p.symlink_metadata().and_then(|m| m.modified()).ok();
        at.and_then(|t| now.duration_since(t).ok()).is_some_and(|age| age >= keep)
    };
    std::fs::read_dir(dir).into_iter().flatten().flatten().map(|e| e.path())
        .filter(|p| !only_logs || p.extension().is_some_and(|x| x == "log"))
        .filter(|p| old(p))
        .filter(|p| if p.is_dir() && !p.is_symlink() { std::fs::remove_dir_all(p) } else { std::fs::remove_file(p) }.is_ok())
        .count()
}

/// 一時ファイルとログのうち、保持期間を過ぎたものを消す
pub fn clean(root: &Path, conf: &Config) -> usize {
    let now = SystemTime::now();
    prune(&root.join("work"), Duration::from_secs_f64(conf.work_keep_hours * 3600.0), now, false)
        + prune(&root.join("logs"), Duration::from_secs(conf.log_keep_days as u64 * 86400), now, true)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn makes_the_area_and_prunes_only_old_files() {
        let t = tempfile::tempdir().unwrap();
        ensure(t.path()).unwrap();
        let logs = t.path().join("logs");
        std::fs::write(logs.join("20260101.log"), "x").unwrap();
        std::fs::write(logs.join("memo.txt"), "x").unwrap();
        let day = Duration::from_secs(86400);
        assert_eq!(prune(&logs, day, SystemTime::now(), true), 0);
        assert_eq!(prune(&logs, day, SystemTime::now() + day * 2, true), 1);
        assert!(logs.join("memo.txt").exists());
        std::fs::create_dir(t.path().join("work/dir")).unwrap();
        assert_eq!(prune(&t.path().join("work"), day, SystemTime::now() + day * 2, false), 1);
    }
}
