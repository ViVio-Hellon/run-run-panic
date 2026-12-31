//! 起動の準備と診断（ブラウザ版・デスクトップ版で同じ）
use std::path::{Path, PathBuf};

use crate::config::{self, Config};
use crate::{local_area, logging, DISPLAY_NAME, VERSION};

/// 起動できない理由。`code` は連携契約 v1 §3 の error の code
#[derive(Debug)]
pub struct Failure {
    pub code: &'static str,
    pub message: String,
    pub hint: String,
    pub root: Option<PathBuf>,
}

pub fn prepare() -> Result<(Config, PathBuf), Failure> {
    let conf = config::load().map_err(|message| Failure {
        code: "config_error", message, hint: "config/app.json を配布元の内容に戻してください。".into(), root: None })?;
    let root = local_area::root(&conf);
    local_area::ensure(&root).map_err(|e| Failure {
        code: "data_unavailable",
        message: format!("作業用フォルダーを作れません: {}", root.display()),
        hint: format!("書き込みの権限と、ディスクの空きを確認してください。\n({e})"),
        root: None,
    })?;
    logging::setup(&root);
    Ok((conf, root))
}

/// 状態の確認・停止で使う場所（設定が壊れていても、止められるように）
pub fn root_anyway() -> PathBuf {
    local_area::root(&config::load().unwrap_or_else(|_| config::embedded()))
}

pub fn log_start(conf: &Config, root: &Path, mode: &str) {
    logging::info("launcher", &"=".repeat(60));
    logging::info("launcher", &format!("起動: {} {VERSION} (pid={}・{mode})", conf.display_name, std::process::id()));
    logging::info("launcher", &format!("アプリ本体: {}", config::app_root().display()));
    logging::info("launcher", &format!("ローカル領域: {}", root.display()));
    let removed = local_area::clean(root, conf);
    if removed > 0 {
        logging::info("launcher", &format!("古い一時ファイル・ログを {removed} 件片付けました"));
    }
    if !crate::saved::file(root).exists() && root.join("pycache").is_dir() {
        logging::warning("saved", "自己ベストの引き継ぎがまだです。1.9.0 を1回開くと引き継がれます（docs/運用手順.md の「更新」）");
    }
}

/// `--check` の答え
pub fn describe(conf: &Config, root: &Path) -> String {
    let mut out = format!(
        "実行環境の確認: 問題ありません\n\nアプリID      : {}\n表示名        : {}\nバージョン    : {VERSION}\n監視レベル    : {}\n\
         設定ファイル  : {}\nアプリ本体    : {}\n待ち受け      : ブラウザ版だけ 127.0.0.1（番号は起動ごとに変わる）\nローカル領域  : {}",
        crate::APP_ID, conf.display_name, conf.monitor_level,
        if conf.path.as_os_str().is_empty() { "(EXE に埋め込み)".into() } else { conf.path.display().to_string() },
        config::app_root().display(), root.display());
    for name in local_area::SUBDIRS {
        out.push_str(&format!("\n  {name:<8}: {}", root.join(name).display()));
    }
    let saved = crate::saved::file(root);
    out.push_str(&format!("\n自己ベスト    : {}", if saved.exists() { saved.display().to_string() } else { "まだ保存していません".into() }));
    out
}

fn escape(t: &str) -> String {
    t.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;")
}

/// 起動できなかった理由の画面を書く（Start.vbs からの起動には、文字を出す窓が無いため）
pub fn error_page(f: &Failure) -> std::io::Result<PathBuf> {
    let (path, logs) = match &f.root {
        Some(r) => (r.join("work").join("startup-error.html"), r.join("logs").display().to_string()),
        None => (std::env::temp_dir().join("app-startup-error.html"), "(ローカル領域を特定できませんでした)".into()),
    };
    let hint = if f.hint.is_empty() { String::new() } else { format!("<div class=\"hint\">{}</div>", escape(&f.hint)) };
    let page = format!(r#"<!doctype html>
<html lang="ja"><head><meta charset="utf-8"><title>起動できませんでした</title>
<style>
 body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#05060f;color:#e8f6ff;
      font-family:"Segoe UI","Meiryo",system-ui,sans-serif;line-height:1.7}}
 .box{{width:min(600px,calc(100vw - 32px));border:1px solid #ff2bd6;border-radius:8px;padding:28px;
      background:#0a1030;box-shadow:0 0 24px rgba(255,43,214,.25)}}
 h1{{margin:0 0 12px;font-size:20px;color:#ff7fe6}}
 .hint{{margin-top:14px;padding:12px 14px;background:rgba(255,43,214,.1);border-left:3px solid #ff2bd6;
       white-space:pre-wrap}}
 code{{font-family:Consolas,monospace;background:rgba(255,255,255,.08);padding:2px 6px;border-radius:3px;
      word-break:break-all}}
 dt{{margin-top:14px;color:#8fa3c7;font-size:13px}} dd{{margin:2px 0 0}}
</style></head>
<body><main class="box">
<h1>起動できませんでした</h1>
<p>{}</p>
{hint}
<dl><dt>ログの場所</dt><dd><code>{}</code></dd>
<dt>原因を詳しく見るには</dt><dd>アプリのフォルダーにある <code>start.bat</code> を実行してください。</dd></dl>
</main></body></html>
"#, escape(&f.message), escape(&logs));
    std::fs::write(&path, page)?;
    Ok(path)
}

/// 窓に出す文
pub fn failure_text(f: &Failure) -> String {
    format!("{DISPLAY_NAME} を起動できませんでした。\n\n{}\n{}", f.message, f.hint)
}
