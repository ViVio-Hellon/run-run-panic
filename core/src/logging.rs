//! 記録（`logs\YYYYMMDD.log`）。1行は前の版と同じ形:
//! `2026-12-31 10:00:00,123 [pid] app.server INFO 待ち受け開始`
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::OnceLock;

static FILE: OnceLock<PathBuf> = OnceLock::new();

pub fn setup(root: &Path) {
    let _ = FILE.set(root.join("logs").join(format!("{}.log", chrono::Local::now().format("%Y%m%d"))));
}

fn write(level: &str, name: &str, text: &str) {
    if level != "INFO" {
        let _ = writeln!(std::io::stderr(), "{level} {text}");
    }
    let Some(path) = FILE.get() else { return };
    let line = format!("{} [{}] app.{name} {level} {text}\n", chrono::Local::now().format("%Y-%m-%d %H:%M:%S,%3f"), std::process::id());
    if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(path) {
        let _ = f.write_all(line.as_bytes());
    }
}

pub fn info(name: &str, text: &str) {
    write("INFO", name, text);
}
pub fn warning(name: &str, text: &str) {
    write("WARNING", name, text);
}
pub fn error(name: &str, text: &str) {
    write("ERROR", name, text);
}
