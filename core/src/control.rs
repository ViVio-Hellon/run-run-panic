//! 連携契約 v1（ランチャー ⇔ ツール）の、ツール側の仕組み。
//!
//! ```text
//! 動いている EXE（デスクトップ版・ブラウザ版のどちらか1つ）
//!   runtime\state.json         pid・起動時刻・モード・URL・状態（starting / ready / busy）を書く
//!   runtime\stop_request.json  を 0.3 秒ごとに見て、runtime\stop_reply.json に 0 / 3 を答える
//! 別に起こした EXE
//!   --status  state.json と錠と pid（起動時刻つき）で答える
//!   --stop    stop_request.json を置いて答えを待つ（--force は、答えが無ければ pid を落とす）
//! ```
//!
//! デスクトップ版はポートを開かないので、停止の頼みは利用者のフォルダの中のファイルで受ける（両モード共通）。
//! 標準出力に書けなくても止まらない（`println!` は使わない）。
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde_json::{json, Value};

use crate::router::{held, random_id, App};
use crate::{instance, legacy, logging, process, saved, APP_ID, VERSION};

/// デスクトップ版: 画面から合図が来なくても、これだけ経てば ready を出す
const DESKTOP_READY_FALLBACK: Duration = Duration::from_secs(20);

// ---------------------------------------------------------------- 標準出力
pub fn out_line(text: &str) {
    let mut out = std::io::stdout().lock();
    let _ = out.write_all(format!("{text}\n").as_bytes()).and_then(|_| out.flush());
}

static LAUNCHER: AtomicBool = AtomicBool::new(false);

/// `--launcher-protocol 1` で起こされた（ブラウザもエラーの窓も自分では出さない）
pub fn launcher() -> bool {
    LAUNCHER.load(Ordering::SeqCst)
}

pub fn set_launcher(on: bool) {
    LAUNCHER.store(on, Ordering::SeqCst);
}

/// ランチャーへの通知（JSON Lines）。ランチャー管理下のときだけ書く
pub fn emit(event: &str, mode: &str, pid: u32, extra: Value) {
    if !launcher() {
        return;
    }
    let mut line = json!({"protocol": 1, "event": event, "app_id": APP_ID, "mode": mode, "pid": pid, "version": VERSION});
    if let (Some(line), Value::Object(extra)) = (line.as_object_mut(), extra) {
        line.extend(extra);
    }
    out_line(&line.to_string());
}

pub fn emit_error(mode: &str, code: &str, message: &str) {
    emit("error", mode, std::process::id(), json!({"code": code, "message": message}));
}

fn emit_ready(mode: &str, pid: u32, url: &str, reused: bool) {
    let extra = if mode == "browser" { json!({"url": url, "reused": reused}) } else { json!({"reused": reused}) };
    emit("ready", mode, pid, extra);
}

// ---------------------------------------------------------------- ファイル
fn state_file(root: &Path) -> PathBuf {
    root.join("runtime").join("state.json")
}
fn request_file(root: &Path) -> PathBuf {
    root.join("runtime").join("stop_request.json")
}
fn reply_file(root: &Path) -> PathBuf {
    root.join("runtime").join("stop_reply.json")
}

/// 置き換えで書く。Windows では、読まれている最中は置き換えられないので少し粘る
fn write_json(path: &Path, v: &Value) -> bool {
    let tmp = path.with_extension(format!("tmp{}", std::process::id()));
    if std::fs::write(&tmp, v.to_string()).is_err() {
        return false;
    }
    for _ in 0..20 {
        if std::fs::rename(&tmp, path).is_ok() {
            return true;
        }
        std::thread::sleep(Duration::from_millis(25));
    }
    let _ = std::fs::remove_file(tmp);
    false
}

fn read_json(path: &Path) -> Option<Value> {
    serde_json::from_slice(&std::fs::read(path).ok()?).ok()
}

// ---------------------------------------------------------------- 動いている側
type ExitHook = Box<dyn Fn() + Send>;

struct Live {
    app: Arc<App>,
    nonce: String,
    started: u64,
    url: Mutex<String>,
    exit: Mutex<Option<ExitHook>>,
    written: Mutex<String>,
}

static LIVE: OnceLock<Live> = OnceLock::new();
static STOPPING: AtomicBool = AtomicBool::new(false);

/// 起動を始めた（錠を握ったあと）。見回りを始める
pub fn begin(app: Arc<App>) {
    // 契約 §9: 試験のときだけ、起動直後から処理中として振る舞う
    if launcher() && std::env::var("LAUNCHER_CONTRACT_TEST_BUSY").is_ok_and(|v| v.trim() == "1") {
        held(&app.running).push("契約確認の試験".into());
    }
    let _ = std::fs::remove_file(request_file(&app.root));
    let _ = std::fs::remove_file(reply_file(&app.root));
    let live = Live {
        nonce: random_id(),
        started: process::started(std::process::id()).unwrap_or(0),
        url: Mutex::default(),
        exit: Mutex::default(),
        written: Mutex::default(),
        app,
    };
    if LIVE.set(live).is_ok() {
        write_state();
        std::thread::spawn(watch);
    }
}

/// 画面を開ける状態になった（1回だけ通知する。デスクトップ版の url は空）
pub fn ready(url: &str) {
    let Some(live) = LIVE.get() else { return };
    {
        let mut kept = held(&live.url);
        if held(&live.app.life).ready {
            return;
        }
        *kept = url.into();
        live.app.mark_ready();
    }
    write_state();
    emit_ready(live.app.mode, std::process::id(), url, false);
}

/// 終わり方（窓を閉じる）を登録する。無ければ、そのままプロセスを終える
pub fn set_exit_hook(f: impl Fn() + Send + 'static) {
    if let Some(live) = LIVE.get() {
        *held(&live.exit) = Some(Box::new(f));
    }
}

/// 終わる。画面・--stop・自動終了はすべてここを通る（何度呼んでもよい）
pub fn request_exit(reason: &str) {
    if STOPPING.swap(true, Ordering::SeqCst) {
        return;
    }
    logging::info("server", &format!("停止します（{reason}）"));
    let reason = reason.to_string();
    std::thread::spawn(move || {
        std::thread::sleep(Duration::from_millis(300)); // 要求した側へ、応答を返し切ってから
        if let Some(live) = LIVE.get() {
            if let Some(close) = held(&live.exit).as_ref() {
                close();
                std::thread::sleep(Duration::from_secs(5)); // 窓が閉じなくても、必ず終わる
            }
        }
        finish(&reason);
        std::process::exit(0);
    });
}

/// 後片付け（書きかけの保存を待ち、この EXE が書いた状態だけを消す）
pub fn finish(reason: &str) {
    static DONE: AtomicBool = AtomicBool::new(false);
    let Some(live) = LIVE.get() else { return };
    if DONE.swap(true, Ordering::SeqCst) {
        return;
    }
    STOPPING.store(true, Ordering::SeqCst);
    std::mem::forget(saved::lock()); // これより後に書き始めさせない
    let mut written = held(&live.written);
    *written = "終了".into();
    let _ = std::fs::remove_file(state_file(&live.app.root));
    logging::info("launcher", &format!("終了しました（{reason}）"));
}

fn write_state() {
    let Some(live) = LIVE.get() else { return };
    let state = if !held(&live.app.life).ready {
        "starting"
    } else if held(&live.app.running).is_empty() {
        "ready"
    } else {
        "busy"
    };
    let v = json!({"app_id": APP_ID, "pid": std::process::id(), "started": live.started, "mode": live.app.mode,
                   "url": *held(&live.url), "state": state, "nonce": live.nonce, "version": VERSION});
    let mut written = held(&live.written);
    // 書けなければ、次の見回りでもう一度書く
    if *written != "終了" && *written != v.to_string() && write_json(&state_file(&live.app.root), &v) {
        *written = v.to_string();
    }
}

fn watch() {
    let Some(live) = LIVE.get() else { return };
    let since = Instant::now();
    loop {
        std::thread::sleep(Duration::from_millis(300));
        if STOPPING.load(Ordering::SeqCst) {
            return;
        }
        if live.app.mode == "browser" {
            let why = live.app.overdue();
            if let Some(why) = why.filter(|_| held(&live.app.running).is_empty()) {
                logging::info("idle", why);
                request_exit(why);
                return;
            }
        } else if since.elapsed() > DESKTOP_READY_FALLBACK {
            ready("");
        }
        answer_request(live);
        write_state();
    }
}

fn answer_request(live: &Live) {
    let root = &live.app.root;
    let Some(req) = read_json(&request_file(root)) else { return };
    let _ = std::fs::remove_file(request_file(root));
    let running = held(&live.app.running).join("、");
    let (code, message) = if req["nonce"] != live.nonce.as_str() {
        (1, "停止の頼みが、いま動いている版のものではありません。".to_string())
    } else if !running.is_empty() && req["force"] != true {
        (3, format!("処理中のものがあるため止めませんでした: {running}"))
    } else {
        (0, "終了します。".to_string())
    };
    write_json(&reply_file(root), &json!({"id": req["id"], "code": code, "message": message}));
    if code == 0 {
        request_exit(if req["force"] == true { "強制の停止の頼み" } else { "停止の頼み" });
    } else {
        logging::info("stop", &message);
    }
}

// ---------------------------------------------------------------- 別に起こした EXE の側
#[derive(Debug, Clone, Default)]
pub struct Seen {
    /// stopped / starting / ready / busy
    pub state: String,
    pub mode: String,
    pub pid: Option<u32>,
    pub url: String,
    pub version: String,
    started: u64,
    nonce: String,
}

impl Seen {
    pub fn usable(&self) -> bool {
        matches!(self.state.as_str(), "ready" | "busy")
    }

    fn label(&self) -> &'static str {
        match self.mode.as_str() {
            "browser" => "ブラウザ版",
            "desktop" => "デスクトップ版",
            _ => "",
        }
    }
}

/// いま動いているもの（state.json は pid と起動時刻で確かめる）
pub fn seen(root: &Path) -> Seen {
    if let Some(v) = read_json(&state_file(root)) {
        let text = |k: &str| v[k].as_str().unwrap_or("").to_string();
        let pid = v["pid"].as_u64().and_then(|p| u32::try_from(p).ok()).unwrap_or(0);
        let started = v["started"].as_u64().unwrap_or(0);
        if pid != 0 && process::started(pid) == Some(started) {
            return Seen { state: text("state"), mode: text("mode"), pid: Some(pid), url: text("url"), version: text("version"),
                          started, nonce: text("nonce") };
        }
    }
    // 残った記録（異常終了）は、次の起動が上書きする
    Seen { state: if instance::running(root) { "starting" } else { "stopped" }.into(), ..Seen::default() }
}

/// 準備ができるまで待つ
pub fn wait_ready(root: &Path, limit: Duration) -> Seen {
    let end = Instant::now() + limit;
    loop {
        let s = seen(root);
        if s.state != "starting" || Instant::now() > end {
            return s;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
}

/// 同じモードの2つ目: 動いている方の ready（reused）を出す
pub fn emit_reused(s: &Seen) -> bool {
    if let (true, Some(pid)) = (s.usable(), s.pid) {
        emit_ready(&s.mode, pid, &s.url, true);
        return true;
    }
    false
}

/// `--status`。(標準出力の1行, 終了コード)
pub fn status(root: &Path, text: bool) -> (String, i32) {
    let s = seen(root);
    let label = s.label();
    let at = if s.url.is_empty() { String::new() } else { format!("({})", s.url) };
    let (message, code) = match s.state.as_str() {
        "ready" => (format!("{label}が使えます{at}"), 0),
        "busy" => (format!("{label}が使えます(処理中){at}"), 0),
        "starting" => (format!("{label}準備中です"), 2),
        _ => ("動いていません".to_string(), 1),
    };
    if text {
        return (message, code);
    }
    let mut v = json!({"protocol": 1, "app_id": APP_ID, "state": s.state,
                       "mode": (!s.mode.is_empty()).then_some(&s.mode), "pid": s.pid, "message": message});
    if !s.url.is_empty() {
        v["url"] = json!(s.url);
    }
    (v.to_string(), code)
}

fn wait_gone(s: &Seen, limit: Duration) -> bool {
    let end = Instant::now() + limit;
    while s.pid.and_then(process::started) == Some(s.started) {
        if Instant::now() > end {
            return false;
        }
        std::thread::sleep(Duration::from_millis(100));
    }
    true
}

/// `--stop`。(標準出力の1行, 終了コード 0 / 3 / 1)
pub fn stop(root: &Path, force: bool) -> (String, i32) {
    let s = wait_ready(root, Duration::from_secs(if force { 3 } else { 10 }));
    if s.state == "stopped" {
        return match legacy::take_over(root) {
            Ok(true) => ("前の版を終了しました。".into(), 0),
            Ok(false) => ("動いていません(止める必要はありません)。".into(), 0),
            Err(why) => (why, 1),
        };
    }
    let Some(pid) = s.pid else {
        return ("起動の途中で、止める相手を確かめられませんでした。少し待ってからもう一度止めてください。".into(), 1);
    };
    let label = s.label();
    let id = random_id();
    let _ = std::fs::remove_file(reply_file(root));
    write_json(&request_file(root), &json!({"id": id, "force": force, "nonce": s.nonce}));
    let end = Instant::now() + Duration::from_secs(if force { 5 } else { 10 });
    let mut reply = None;
    while reply.is_none() && Instant::now() < end && process::started(pid) == Some(s.started) {
        std::thread::sleep(Duration::from_millis(100));
        reply = read_json(&reply_file(root)).filter(|r| r["id"] == id.as_str());
    }
    let _ = std::fs::remove_file(request_file(root));
    let _ = std::fs::remove_file(reply_file(root));
    if let Some(code @ 1..) = reply.as_ref().and_then(|r| r["code"].as_i64()) {
        return (reply.unwrap()["message"].as_str().unwrap_or("止められませんでした。").into(), code as i32);
    }
    if wait_gone(&s, Duration::from_secs(if reply.is_some() { 15 } else { 0 })) {
        return (format!("{label}を終了しました。"), 0);
    }
    if force && process::kill(pid, s.started) && wait_gone(&s, Duration::from_secs(10)) {
        logging::warning("stop", &format!("pid={pid} が答えないので強制終了しました"));
        return (format!("{label}が答えないので強制終了しました。"), 0);
    }
    (format!("{label}が答えません。強制終了するときは stop.bat --force を実行してください。"), 1)
}
