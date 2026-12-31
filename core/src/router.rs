//! 画面と API の応答。ブラウザ版（HTTP）とデスクトップ版（app://localhost）で同じものを使う。
//!
//! ```text
//! GET  /              ゲーム画面（起動ごとの鍵と、保存した自己ベストを差し込む）。準備中は待機画面
//! GET  /static/…      CSS・JavaScript・画像（EXE に埋め込み）
//! GET  /api/health    起動確認（鍵は不要）
//! POST /api/alive     画面の心拍・裏に回った・閉じた（鍵が必要）
//! POST /api/saved     自己ベストと制限時間を残す（鍵が必要）
//! POST /api/shutdown  終了の要求（鍵が必要）
//! ```
//!
//! 守り: Host が 127.0.0.1 / localhost でなければ断る（DNS リバインディング）。別のオリジンからの POST は
//! 鍵があっても断る。CORS ヘッダーを返さないので、別のサイトは画面に埋め込んだ鍵を読めない。
use std::path::PathBuf;
use std::sync::atomic::{AtomicU16, Ordering};
use std::sync::{Mutex, MutexGuard};
use std::time::{Instant, SystemTime, UNIX_EPOCH};

use serde_json::{json, Map, Value};

use crate::config::{self, Config};
use crate::idle::Idle;
use crate::{logging, pyjson, saved, APP_ID, VERSION};

pub const MAX_BODY_BYTES: usize = 64 * 1024;
const INDEX: &str = include_str!("../../app/templates/index.html");
const LOADING: &str = include_str!("../../loading.html");
const TOKEN_SLOT: &str = r#"<meta name="app-token" content="" />"#;
const SAVED_SLOT: &str = r#"<meta name="app-saved" content="" />"#;
const HTML: &str = "text/html; charset=utf-8";
const JSON: &str = "application/json; charset=utf-8";
const TEXT: &str = "text/plain; charset=utf-8";

#[derive(rust_embed::RustEmbed)]
#[folder = "../app/static"]
struct Static;

#[derive(Default)]
pub struct Life {
    pub ready: bool,
    pub stage: String,
    pub startup_error: String,
}

type Hook = Box<dyn Fn(&str) + Send + Sync>;

/// 動いているアプリ1つ分
pub struct App {
    pub conf: Config,
    /// ローカル領域
    pub root: PathBuf,
    pub token: String,
    pub mode: &'static str,
    /// ブラウザ版の待ち受け。デスクトップ版は 0（ポートを開かない）
    pub port: AtomicU16,
    pub life: Mutex<Life>,
    pub idle: Mutex<Idle>,
    /// 処理中のものの名前。空なら止めてよい
    pub running: Mutex<Vec<String>>,
    /// 終了の要求（理由）
    pub on_shutdown: Hook,
    /// 画面から合図が来た（画面の番号）
    pub on_screen: Hook,
    clock: Instant,
}

pub fn held<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

fn wall() -> f64 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs_f64()
}

impl App {
    pub fn new(conf: Config, root: PathBuf, mode: &'static str, on_shutdown: Hook, on_screen: Hook) -> App {
        let idle = Mutex::new(Idle::new(&conf, 0.0, wall()));
        let life = Mutex::new(Life { stage: "起動しています".into(), ..Life::default() });
        App { conf, root, token: random_id(), mode, port: AtomicU16::new(0), life, idle, running: Mutex::default(),
              on_shutdown, on_screen, clock: Instant::now() }
    }

    fn now(&self) -> f64 {
        self.clock.elapsed().as_secs_f64()
    }

    /// 画面が無くなって終わるべきなら理由
    pub fn overdue(&self) -> Option<&'static str> {
        held(&self.idle).overdue(self.now(), wall())
    }

    pub fn mark_ready(&self) {
        let mut life = held(&self.life);
        life.ready = true;
        life.stage = "準備完了".into();
        logging::info("web", "準備完了");
    }

    fn health(&self) -> Value {
        let life = held(&self.life);
        json!({
            "app_id": APP_ID,
            "display_name": self.conf.display_name,
            "version": VERSION,
            "monitor_level": self.conf.monitor_level,
            "app_root": config::app_root().to_string_lossy(),
            "pid": std::process::id(),
            "port": self.port.load(Ordering::SeqCst),
            "ready": life.ready,
            "stage": life.stage,
            "startup_error": life.startup_error,
            "log_dir": self.root.join("logs").to_string_lossy(),
            "uptime_sec": (self.now() * 10.0).round() / 10.0,
            "heartbeat_seconds": self.conf.heartbeat_seconds,
            "screens": held(&self.idle).count(),
            "running": *held(&self.running),
        })
    }
}

/// 当てられない文字列（鍵・停止の頼みの番号）
pub fn random_id() -> String {
    let mut b = [0u8; 24];
    getrandom::getrandom(&mut b).expect("OS の乱数");
    b.iter().map(|x| format!("{x:02x}")).collect()
}

pub struct Request<'a> {
    pub method: &'a str,
    /// 道と `?` 以降
    pub target: &'a str,
    pub headers: &'a [(String, String)],
    pub body: &'a [u8],
}

impl Request<'_> {
    fn header(&self, name: &str) -> &str {
        self.headers.iter().rev().find(|(k, _)| k.eq_ignore_ascii_case(name)).map_or("", |(_, v)| v)
    }

    fn json(&self) -> Map<String, Value> {
        match serde_json::from_slice(self.body) {
            Ok(Value::Object(m)) => m,
            _ => Map::new(),
        }
    }
}

#[derive(Debug, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub headers: Vec<(&'static str, &'static str)>,
    pub body: Vec<u8>,
}

fn reply(status: u16, kind: &'static str, cache: &'static str, body: impl Into<Vec<u8>>) -> Reply {
    let headers = [("Content-Type", kind), ("Cache-Control", cache), ("X-Content-Type-Options", "nosniff"), ("Referrer-Policy", "no-referrer")];
    Reply { status, headers: headers.into_iter().filter(|(_, v)| !v.is_empty()).collect(), body: body.into() }
}

fn json_reply(status: u16, value: Value) -> Reply {
    reply(status, JSON, "no-store", pyjson::dumps(&value))
}

fn refuse(status: u16, why: &str) -> Reply {
    json_reply(status, json!({"error": why}))
}

pub fn too_large() -> Reply {
    refuse(413, "要求が大きすぎます")
}

pub fn broken() -> Reply {
    refuse(500, "サーバー内部でエラーが起きました")
}

fn escape(text: &str) -> String {
    text.replace('&', "&amp;").replace('<', "&lt;").replace('>', "&gt;").replace('"', "&quot;").replace('\'', "&#x27;")
}

fn unquote(path: &str) -> String {
    let b = path.as_bytes();
    let mut out = Vec::with_capacity(b.len());
    let mut i = 0;
    while i < b.len() {
        let hex = (b[i] == b'%').then(|| b.get(i + 1..i + 3)).flatten()
            .filter(|h| h.iter().all(u8::is_ascii_hexdigit))
            .and_then(|h| u8::from_str_radix(std::str::from_utf8(h).ok()?, 16).ok());
        out.push(hex.unwrap_or(b[i]));
        i += if hex.is_some() { 3 } else { 1 };
    }
    String::from_utf8_lossy(&out).into_owned()
}

fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64() != Some(0.0),
        Some(Value::String(s)) => !s.is_empty(),
        Some(Value::Array(a)) => !a.is_empty(),
        Some(Value::Object(m)) => !m.is_empty(),
    }
}

fn text(body: &Map<String, Value>, key: &str, limit: usize) -> String {
    body.get(key).and_then(Value::as_str).unwrap_or("").chars().take(limit).collect()
}

/// `over_http`: ブラウザ版。Host と Origin を確かめる（デスクトップ版の app:// は、この窓からしか呼べない）
pub fn handle(app: &App, req: &Request, over_http: bool) -> Reply {
    let mut r = respond(app, req, over_http);
    if req.method == "HEAD" {
        r.body.clear();
    }
    r
}

fn respond(app: &App, req: &Request, over_http: bool) -> Reply {
    if req.body.len() > MAX_BODY_BYTES {
        return too_large();
    }
    if over_http {
        let port = app.port.load(Ordering::SeqCst);
        let hosts = [format!("127.0.0.1:{port}"), format!("localhost:{port}")];
        if !hosts.contains(&req.header("host").to_lowercase()) {
            return refuse(403, "許可されていない宛先です");
        }
        let origin = req.header("origin");
        if req.method == "POST" && !origin.is_empty() && !hosts.iter().any(|h| origin.strip_prefix("http://") == Some(h)) {
            return refuse(403, "別のサイトからの要求は受け付けません");
        }
    }
    let path = match unquote(req.target.split(['?', '#']).next().unwrap_or("")) {
        p if p.is_empty() => "/".into(),
        p => p,
    };
    let get = matches!(req.method, "GET" | "HEAD");
    match (get, path.as_str()) {
        (true, "/") => return page(app),
        (true, "/api/health") => return json_reply(200, app.health()),
        (true, "/favicon.ico") => return reply(204, "", "no-store", ""),
        (false, "/api/alive") => return alive(app, req),
        (false, "/api/saved") => return save(app, req),
        (false, "/api/shutdown") => return shutdown(app, req),
        _ => {}
    }
    if let Some(r) = path.strip_prefix("/static/").filter(|_| get).and_then(static_file) {
        return r;
    }
    if path.starts_with("/api/") {
        return refuse(404, "見つかりません");
    }
    reply(404, TEXT, "", "見つかりません")
}

fn page(app: &App) -> Reply {
    let token = format!(r#"<meta name="app-token" content="{}" />"#, escape(&app.token));
    // 待機画面にも鍵を渡す。起動に失敗して理由を出しているときに、画面から終了を頼めるように
    if !held(&app.life).ready {
        return reply(200, HTML, "no-store", LOADING.replacen(TOKEN_SLOT, &token, 1));
    }
    // 読めなくてもゲームは出す（保存するときに、もう一度確かめる）
    let values = saved::load(&saved::file(&app.root)).unwrap_or_default();
    let values = format!(r#"<meta name="app-saved" content="{}" />"#, escape(&pyjson::dumps(&Value::Object(values))));
    reply(200, HTML, "no-store", INDEX.replacen(TOKEN_SLOT, &token, 1).replacen(SAVED_SLOT, &values, 1))
}

fn static_file(rest: &str) -> Option<Reply> {
    let mut parts: Vec<&str> = Vec::new();
    let mut outside = rest.starts_with('/');
    for part in rest.split('/') {
        match part {
            "" | "." => {}
            ".." => outside |= parts.pop().is_none(),
            p => parts.push(p),
        }
    }
    if outside {
        return Some(refuse(403, "許可されていない場所です"));
    }
    let name = parts.join("/");
    // 種類は表で決める（Windows の登録に左右されないように）。表に無い種類は配らない
    let kind = match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "html" => HTML,
        "css" => "text/css; charset=utf-8",
        "js" => "text/javascript; charset=utf-8",
        "json" => JSON,
        "svg" => "image/svg+xml",
        "png" => "image/png",
        "jpg" | "jpeg" => "image/jpeg",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "ico" => "image/x-icon",
        "woff2" => "font/woff2",
        "txt" => TEXT,
        _ => return None,
    };
    Some(reply(200, kind, "no-cache", Static::get(&name)?.data.into_owned()))
}

fn has_token(app: &App, req: &Request, body: &Map<String, Value>) -> bool {
    let given = match req.header("x-app-token") {
        "" => body.get("token").and_then(Value::as_str).unwrap_or(""),
        h => h,
    };
    given.len() == app.token.len() && given.bytes().zip(app.token.bytes()).fold(0, |d, (a, b)| d | (a ^ b)) == 0
}

fn wrong_token() -> Reply {
    // 起動し直したサーバーに古い画面が話しかけている。画面に再読み込みを促させる
    json_reply(403, json!({"error": "鍵が違います", "reload": true}))
}

fn alive(app: &App, req: &Request) -> Reply {
    let body = req.json();
    if !has_token(app, req, &body) {
        return wrong_token();
    }
    let screen = text(&body, "screen", 64);
    let now = app.now();
    let leaving = truthy(body.get("leaving"));
    {
        let mut idle = held(&app.idle);
        if leaving {
            idle.leaving(&screen, now);
        } else if body.get("visible") == Some(&Value::Bool(false)) {
            idle.hide(&screen, now);
        } else {
            idle.beat(&screen, truthy(body.get("visible")), now);
        }
    }
    if !leaving {
        (app.on_screen)(&screen);
    }
    json_reply(200, json!({"ok": true}))
}

fn save(app: &App, req: &Request) -> Reply {
    let body = req.json();
    if !has_token(app, req, &body) {
        return wrong_token();
    }
    let Some(incoming) = body.get("values").and_then(Value::as_object) else {
        return refuse(400, "values がありません");
    };
    match saved::merge(&saved::file(&app.root), incoming) {
        Ok(values) => json_reply(200, json!({"values": values})),
        Err(e) => {
            logging::error("saved", &format!("保存できませんでした: {e}"));
            refuse(500, &format!("保存できませんでした: {e}"))
        }
    }
}

fn shutdown(app: &App, req: &Request) -> Reply {
    let body = req.json();
    if !has_token(app, req, &body) {
        return refuse(403, "鍵が違います");
    }
    let running = held(&app.running).clone();
    if !running.is_empty() && !truthy(body.get("force")) {
        return json_reply(409, json!({"stopped": false, "running": running}));
    }
    let reason = match text(&body, "reason", 120) {
        r if r.is_empty() => "停止の要求を受けました".into(),
        r => r,
    };
    logging::info("web", &format!("停止の要求を受けました（{reason}）"));
    (app.on_shutdown)(&reason);
    json_reply(200, json!({"stopped": true}))
}
