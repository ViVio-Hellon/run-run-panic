//! DODGE CHAOS（EXE は1つ）
//!
//! ```text
//! DodgeChaos.exe              デスクトップ版: 窓 ── app://localhost/… ──▶ dodge-core。ポートを開かない
//! DodgeChaos.exe --browser    ブラウザ版: 127.0.0.1 のポート0で待ち受け、ブラウザーで開く（Start.vbs / start.bat）
//!                --no-browser ブラウザーを開かない（検証用）
//! DodgeChaos.exe --check      実行環境の確認だけして終わる（診断）
//! DodgeChaos.exe --version
//! DodgeChaos.exe --status [--text]  / --stop [--force]   連携契約 v1 §5・§6
//! … --launcher-protocol 1     ランチャー管理下（§2・§3）。標準出力に通知を書き、窓もブラウザーも自分では出さない
//! ```
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

use std::path::Path;
use std::sync::Arc;
use std::time::Duration;

use dodge_core::router::{self, App};
use dodge_core::start::{self, Failure};
use dodge_core::{control, http, instance, legacy, logging, web, DISPLAY_NAME, VERSION};
use tauri::http::Response;
use tauri::{Manager, RunEvent, WebviewUrl, WebviewWindowBuilder};

const START_URL: &str = if cfg!(windows) { "http://app.localhost/" } else { "app://localhost/" };
const STARTING_WAIT: Duration = Duration::from_secs(20);

/// コンソールから起こされたとき（start.bat・--check）は、そのコンソールへ書けるようにする。
/// 標準出力がパイプやファイルのとき（ランチャーが読むとき）は付け替えない（連携契約 v1 §10）
fn attach_console() {
    #[cfg(windows)]
    unsafe {
        #[link(name = "kernel32")]
        extern "system" {
            fn GetStdHandle(n: u32) -> *mut std::ffi::c_void;
            fn AttachConsole(pid: u32) -> i32;
        }
        let out = GetStdHandle(-11i32 as u32); // STD_OUTPUT_HANDLE
        if out.is_null() || out as isize == -1 {
            AttachConsole(u32::MAX); // ATTACH_PARENT_PROCESS
        }
    }
}

/// 窓での知らせ。ランチャー管理下と、押す人のいない確認（APP_QUIET=1）では出さない
fn notice(text: &str) {
    logging::warning("launcher", &text.replace('\n', " / "));
    if control::launcher() || std::env::var("APP_QUIET").is_ok_and(|v| !v.trim().is_empty()) {
        return;
    }
    #[cfg(windows)]
    unsafe {
        #[link(name = "user32")]
        extern "system" {
            fn MessageBoxW(hwnd: *mut std::ffi::c_void, text: *const u16, caption: *const u16, kind: u32) -> i32;
        }
        let wide = |t: &str| t.encode_utf16().chain([0]).collect::<Vec<u16>>();
        MessageBoxW(std::ptr::null_mut(), wide(text).as_ptr(), wide(DISPLAY_NAME).as_ptr(), 0x40);
    }
}

fn internal(message: String, root: &Path) -> Failure {
    Failure { code: "internal", message, hint: String::new(), root: Some(root.into()) }
}

fn new_app(conf: dodge_core::config::Config, root: &Path, mode: &'static str, on_screen: fn()) -> Arc<App> {
    let app = Arc::new(App::new(conf, root.into(), mode, Box::new(control::request_exit), Box::new(move |_| on_screen())));
    control::begin(app.clone());
    // 実行中は、アプリのフォルダーを作業フォルダーにしない（使用中のままにしないため）
    let _ = std::env::set_current_dir(root);
    app
}

// ---------------------------------------------------------------- ブラウザ版
fn run_browser(open: bool) -> Result<i32, Failure> {
    let (conf, root) = start::prepare()?;
    start::log_start(&conf, &root, "ブラウザ版");
    let mut tries = 0;
    let _held = loop {
        if let Some(held) = instance::acquire(&root) {
            break held;
        }
        let s = control::wait_ready(&root, STARTING_WAIT);
        if let Some(code) = join_running(&root, &s, open) {
            return Ok(code);
        }
        tries += 1;
        if tries > 5 {
            return Err(internal("もう動いている方の準備が終わりません。stop.bat --force で止めてから、もう一度起動してください。".into(), &root));
        }
        std::thread::sleep(Duration::from_millis(500));
    };
    legacy::take_over(&root).map_err(|e| internal(e, &root))?;
    let app = new_app(conf, &root, "browser", || {});
    web::run(app, |url| {
        if open {
            logging::info("launcher", &format!("ブラウザーを開きます: {url}"));
            let _ = webbrowser::open(url);
        }
        if !control::launcher() {
            control::out_line(&format!("起動しました: {url}"));
        }
    }).map_err(|message| {
        control::finish("待ち受けを始められませんでした");
        Failure { code: "bind_failed", message, hint: String::new(), root: Some(root.clone()) }
    })?;
    Ok(0)
}

/// もう動いているものに合流する。終わらせて起動し直すなら None
fn join_running(root: &Path, s: &control::Seen, open: bool) -> Option<i32> {
    if !s.usable() {
        return None;
    }
    if s.mode == "desktop" {
        let text = "デスクトップ版が動いています。そちらの窓を使ってください。";
        control::emit_error("browser", "already_running_other_mode", text);
        logging::warning("launcher", text);
        if open {
            // 引数なしでもう一度起こすと、開いている窓が前に出る
            let _ = std::env::current_exe().and_then(|me| std::process::Command::new(me).spawn());
        }
        return Some(2);
    }
    let port = s.url.trim_end_matches('/').rsplit(':').next().and_then(|p| p.parse().ok()).unwrap_or(0);
    if !(0..3).any(|_| http::health(port).is_some()) {
        logging::warning("guard", "動いているはずの方が答えないので、終わらせて起動し直します");
        control::stop(root, true);
        return None;
    }
    if control::launcher() {
        return control::emit_reused(s).then_some(0);
    }
    if s.version != VERSION {
        logging::info("guard", &format!("別の版（{}）が動いているので、止めて起動し直します", s.version));
        if control::stop(root, false).1 == 0 {
            return None;
        }
    }
    logging::info("guard", &format!("既存のインスタンスに合流します: {}", s.url));
    control::out_line(&format!("すでに起動しています。ブラウザーを開きます: {}", s.url));
    if open {
        let _ = webbrowser::open(&s.url);
    }
    Some(0)
}

// ---------------------------------------------------------------- デスクトップ版
fn run_desktop() -> Result<i32, Failure> {
    let (conf, root) = start::prepare()?;
    let held = instance::acquire(&root);
    if held.is_none() {
        let s = control::wait_ready(&root, STARTING_WAIT);
        if s.mode == "browser" {
            let text = "ブラウザ版が動いています。ブラウザ版を終えてから開いてください。";
            control::emit_error("desktop", "already_running_other_mode", text);
            notice(text);
            return Ok(2);
        }
        if control::launcher() {
            return if control::emit_reused(&s) { Ok(0) } else { Err(internal("もう動いている方の準備が終わりません。".into(), &root)) };
        }
        // このまま進むと、single-instance が開いている窓を前に出して終わる
    }
    let first = held.is_some();
    let app = if first {
        start::log_start(&conf, &root, "デスクトップ版");
        legacy::take_over(&root).map_err(|e| internal(e, &root))?;
        new_app(conf, &root, "desktop", || control::ready(""))
    } else {
        Arc::new(App::new(conf, root.clone(), "desktop", Box::new(|_| {}), Box::new(|_| {})))
    };
    let webview_dir = root.join("cache").join("webview");

    let window = tauri::Builder::default()
        .plugin(tauri_plugin_single_instance::init(|handle, _args, _cwd| {
            if let Some(w) = handle.get_webview_window("main") {
                let _ = w.unminimize();
                let _ = w.show();
                let _ = w.set_focus();
            }
        }))
        // 画面の要求を dodge-core へ渡す（ポートを使わない）
        .register_asynchronous_uri_scheme_protocol("app", move |_ctx, request, responder| {
            let app = app.clone();
            std::thread::spawn(move || {
                let headers: Vec<_> = request.headers().iter()
                    .filter_map(|(k, v)| Some((k.to_string(), v.to_str().ok()?.to_string()))).collect();
                let target = request.uri().path_and_query().map_or("/", |p| p.as_str());
                let answer = router::handle(&app, &router::Request {
                    method: request.method().as_str(), target, headers: &headers, body: request.body() }, false);
                let mut b = Response::builder().status(answer.status);
                for (k, v) in answer.headers {
                    b = b.header(k, v);
                }
                responder.respond(b.body(answer.body).unwrap());
            });
        })
        .setup(move |handle| {
            if !first {
                std::process::exit(0); // 前に出せなかった環境でも、2つ目の窓は開かない
            }
            let closer = handle.handle().clone();
            control::set_exit_hook(move || closer.exit(0));
            WebviewWindowBuilder::new(handle, "main", WebviewUrl::CustomProtocol(START_URL.parse()?))
                .title(DISPLAY_NAME)
                .inner_size(1280.0, 800.0)
                .min_inner_size(800.0, 600.0)
                .data_directory(webview_dir)
                .build()?;
            Ok(())
        })
        .build(tauri::generate_context!())
        .map_err(|e| {
            control::finish("窓を作れませんでした");
            Failure { code: "internal", message: format!("窓を作れませんでした: {e}"),
                      hint: "Start.vbs で起動すると、ブラウザーで遊べます。".into(), root: Some(root.clone()) }
        })?;
    window.run(|_, event| {
        if let RunEvent::Exit = event {
            control::finish("窓が閉じられました");
        }
    });
    Ok(0)
}

// ----------------------------------------------------------------
fn report(f: &Failure, mode: &str, open: bool) {
    logging::error("launcher", &format!("起動に失敗: {} / {}", f.message, f.hint));
    control::emit_error(mode, f.code, &f.message);
    if mode == "desktop" {
        notice(&start::failure_text(f));
    } else if open {
        if let Ok(path) = start::error_page(f) {
            let url = format!("file:///{}", path.to_string_lossy().replace('\\', "/").trim_start_matches('/'));
            if webbrowser::open(&url).is_err() {
                notice(&start::failure_text(f));
            }
        }
    }
}

fn main() {
    let args: Vec<String> = std::env::args().skip(1).collect();
    let has = |f: &str| args.iter().any(|a| a == f);
    control::set_launcher(args.windows(2).any(|w| w[0] == "--launcher-protocol" && w[1] == "1"));
    if ["--check", "--console", "--version", "--status", "--stop"].iter().any(|f| has(f)) {
        attach_console();
    }
    let answer = |(line, code): (String, i32)| -> ! {
        control::out_line(&line);
        std::process::exit(code)
    };
    if has("--version") {
        answer((format!("{DISPLAY_NAME} {VERSION}"), 0));
    }
    if has("--status") {
        // stop.bat --status は、人が読む文で答える
        answer(control::status(&start::root_anyway(), has("--text") || has("--stop")));
    }
    if has("--stop") {
        let root = start::root_anyway();
        logging::setup(&root);
        answer(control::stop(&root, has("--force")));
    }
    if has("--check") {
        match start::prepare() {
            Ok((conf, root)) => answer((start::describe(&conf, &root), 0)),
            Err(f) => {
                logging::error("launcher", &format!("{}\n{}", f.message, f.hint));
                std::process::exit(1);
            }
        }
    }
    let browser = has("--browser");
    let open = !has("--no-browser") && !control::launcher();
    let result = if browser { run_browser(open) } else { run_desktop() };
    std::process::exit(result.unwrap_or_else(|f| {
        report(&f, if browser { "browser" } else { "desktop" }, open);
        1
    }));
}
