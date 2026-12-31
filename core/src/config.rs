//! 設定（`config/app.json`）の読み取りと検査。言葉は前の版と同じ。
//!
//! EXE の隣に `config\app.json` があればそれを、無ければ EXE に埋め込んだ同じ内容を使う。
//! 前の版の設定にある `version` と `server.port` は使わない（版は EXE が持ち、ポートは毎回 OS が選ぶ）。
use std::path::{Path, PathBuf};

use serde_json::Value;

const EMBEDDED: &str = include_str!("../../config/app.json");

#[derive(Debug, Clone, PartialEq)]
pub struct Config {
    pub display_name: String,
    pub monitor_level: i64,
    pub local_dir_name: String,
    pub heartbeat_seconds: f64,
    pub idle_exit_seconds: f64,
    pub close_grace_seconds: f64,
    pub sleep_gap_seconds: f64,
    pub resume_grace_seconds: f64,
    pub log_keep_days: i64,
    pub work_keep_hours: f64,
    /// 読んだ場所（埋め込みなら空）
    pub path: PathBuf,
}

/// EXE の置き場所
pub fn app_root() -> PathBuf {
    std::env::current_exe().ok().and_then(|p| p.parent().map(Path::to_path_buf)).unwrap_or_default()
}

pub fn embedded() -> Config {
    parse(&serde_json::from_str(EMBEDDED).expect("埋め込みの設定"), Path::new("")).expect("埋め込みの設定")
}

pub fn load() -> Result<Config, String> {
    let given = std::env::var("APP_CONFIG_PATH").unwrap_or_default();
    let path = match given.trim() {
        "" => {
            let beside = app_root().join("config").join("app.json");
            if !beside.exists() {
                return Ok(embedded());
            }
            beside
        }
        p => PathBuf::from(p),
    };
    let text = std::fs::read_to_string(&path).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => format!("設定ファイルがありません: {}", path.display()),
        _ => format!("設定ファイルを読めません: {}\n{e}", path.display()),
    })?;
    let raw = serde_json::from_str(&text).map_err(|e| format!("設定ファイルを読めません: {}\n{e}", path.display()))?;
    parse(&raw, &path)
}

fn name_form(text: &str, upper: bool) -> bool {
    let ok = |c: char| c.is_ascii_digit() || c.is_ascii_lowercase() || (upper && c.is_ascii_uppercase());
    text.len() <= 64 && text.starts_with(ok) && text.chars().all(|c| ok(c) || matches!(c, '.' | '_' | '-'))
}

/// Python の repr と同じ書き方（エラーの文に、いまの値を出すため）
fn repr(v: &Value) -> String {
    match v {
        Value::Null => "None".into(),
        Value::Bool(true) => "True".into(),
        Value::Bool(false) => "False".into(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => {
            let q = if s.contains('\'') && !s.contains('"') { '"' } else { '\'' };
            let mut out = String::from(q);
            for c in s.chars() {
                match c {
                    '\\' => out.push_str("\\\\"),
                    '\n' => out.push_str("\\n"),
                    '\r' => out.push_str("\\r"),
                    '\t' => out.push_str("\\t"),
                    c if c == q => out.extend(['\\', c]),
                    c => out.push(c),
                }
            }
            out.push(q);
            out
        }
        Value::Array(a) => format!("[{}]", a.iter().map(repr).collect::<Vec<_>>().join(", ")),
        Value::Object(m) => format!("{{{}}}", m.iter().map(|(k, v)| format!("{}: {}", repr(&Value::from(k.as_str())), repr(v))).collect::<Vec<_>>().join(", ")),
    }
}

/// Python の `{:g}`（有効数字6桁）
fn general(v: f64) -> String {
    let digits = 6 - 1 - if v == 0.0 { 0 } else { v.abs().log10().floor() as i32 };
    let text = format!("{:.*}", digits.max(0) as usize, v);
    if text.contains('.') { text.trim_end_matches('0').trim_end_matches('.').to_string() } else { text }
}

struct Section<'a> {
    name: &'a str,
    raw: Option<&'a Value>,
}

impl Section<'_> {
    fn number(&self, key: &str, default: f64, min: i64, max: i64, integer: bool) -> Result<f64, String> {
        let default = Value::from(default);
        let raw = self.raw.and_then(|s| s.get(key)).unwrap_or(&default);
        let name = if self.name.is_empty() { key.to_string() } else { format!("{}.{key}", self.name) };
        let Some(v) = raw.as_f64() else {
            return Err(format!("{name} は数値で書いてください（いまは {}）", repr(raw)));
        };
        if integer && v.fract() != 0.0 {
            return Err(format!("{name} は整数で書いてください（いまは {}）", repr(raw)));
        }
        if !(min as f64 <= v && v <= max as f64) {
            return Err(format!("{name} は {min}〜{max} の範囲で書いてください（いまは {}）", repr(raw)));
        }
        Ok(v)
    }
}

pub fn parse(raw: &Value, path: &Path) -> Result<Config, String> {
    let shown = path.display();
    if !raw.is_object() {
        return Err(format!("設定ファイルの形が違います（オブジェクトではありません）: {shown}"));
    }
    let text = |key: &str| match raw.get(key).and_then(Value::as_str) {
        Some(s) if !s.trim().is_empty() => Ok(s.to_string()),
        _ => Err(format!("設定ファイルに {key} がありません: {shown}")),
    };
    let (app_id, display_name, local_dir_name) = (text("app_id")?, text("display_name")?, text("local_dir_name")?);
    if !name_form(&app_id, false) {
        return Err(format!("app_id は英小文字・数字・記号(. _ -)で書いてください: {}", repr(&raw["app_id"])));
    }
    if !name_form(&local_dir_name, true) {
        return Err(format!("local_dir_name は英数字と記号(. _ -)で書いてください: {}", repr(&raw["local_dir_name"])));
    }
    let section = |name: &'static str| match raw.get(name) {
        Some(v) if !v.is_object() => Err(format!("設定ファイルの {name} の形が違います（オブジェクトではありません）: {shown}")),
        v => Ok(Section { name, raw: v }),
    };
    if let Some(host) = section("server")?.raw.and_then(|s| s.get("host")) {
        if !matches!(host.as_str(), Some("127.0.0.1" | "localhost")) {
            return Err(format!("server.host は 127.0.0.1 にしてください（いまは {}）", repr(host)));
        }
    }
    let monitoring = section("monitoring")?;
    let retention = section("retention")?;
    let heartbeat = monitoring.number("heartbeat_seconds", 15.0, 1, 600, false)?;
    let idle = monitoring.number("idle_exit_seconds", 600.0, 1, 86400, false)?;
    let gap = monitoring.number("sleep_gap_seconds", 30.0, 2, 3600, false)?;
    if idle < gap + heartbeat * 2.0 {
        return Err(format!(
            "monitoring.idle_exit_seconds（{}秒）は、sleep_gap_seconds（{}秒）＋heartbeat_seconds の2倍（{}秒）以上にしてください。\
             短いと、スリープやタブの休止から戻ったときに誤って終了します",
            general(idle), general(gap), general(heartbeat * 2.0)));
    }
    Ok(Config {
        display_name,
        local_dir_name,
        monitor_level: Section { name: "", raw: Some(raw) }.number("monitor_level", 1.0, 1, 3, true)? as i64,
        heartbeat_seconds: heartbeat,
        idle_exit_seconds: idle,
        close_grace_seconds: monitoring.number("close_grace_seconds", 8.0, 0, 3600, false)?,
        sleep_gap_seconds: gap,
        resume_grace_seconds: monitoring.number("resume_grace_seconds", 300.0, 0, 86400, false)?,
        log_keep_days: retention.number("log_keep_days", 14.0, 1, 3650, true)? as i64,
        work_keep_hours: retention.number("work_keep_hours", 24.0, 0, 24 * 365, false)?,
        path: path.to_path_buf(),
    })
}
