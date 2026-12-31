//! 前の版（Python 1.9.0）の答えを固めた見本（tests/golden/*.json）と比べる
use std::path::{Path, PathBuf};
use std::sync::atomic::Ordering;

use dodge_core::idle::Idle;
use dodge_core::router::{self, held, App, Request};
use dodge_core::{config, saved, VERSION};
use serde_json::{Map, Value};
use sha2::{Digest, Sha256};

fn golden(name: &str) -> Value {
    let path = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/golden").join(name);
    serde_json::from_slice(&std::fs::read(path).unwrap()).unwrap()
}

fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes).iter().map(|b| format!("{b:02x}")).collect()
}

fn app(root: PathBuf) -> App {
    let a = App::new(config::embedded(), root, "browser", Box::new(|_| {}), Box::new(|_| {}));
    a.port.store(54321, Ordering::SeqCst);
    a
}

/// 起動ごとに変わる値を、見本と同じ印にする
fn mask(text: &str, a: &App) -> String {
    let mut t = text.replace(&a.token, "<TOKEN>").replace(&format!("\"version\": \"{VERSION}\""), "\"version\": \"<VERSION>\"");
    let quoted = |p: PathBuf| Value::from(p.to_string_lossy()).to_string();
    t = t.replace(&quoted(a.root.join("logs")), "\"<LOG_DIR>\"").replace(&quoted(config::app_root()), "\"<APP_ROOT>\"");
    t = t.replace(&format!("\"pid\": {}", std::process::id()), "\"pid\": <PID>").replace("\"port\": 54321", "\"port\": <PORT>");
    if let Some((head, rest)) = t.split_once("\"uptime_sec\": ") {
        t = format!("{head}\"uptime_sec\": <UPTIME>{}", &rest[rest.find(',').unwrap()..]);
    }
    t
}

#[test]
fn http_answers_match_python() {
    let t = tempfile::tempdir().unwrap();
    let a = app(t.path().to_path_buf());
    let fill = |s: &str| s.replace("<TOKEN>", &a.token).replace("<PORT>", "54321");
    let cases = golden("http.json");
    let mut wrong = Vec::new();
    for c in cases.as_array().unwrap() {
        {
            let mut life = held(&a.life);
            life.ready = c["state"] != "loading";
            life.stage = if life.ready { "準備完了" } else { "起動しています" }.into();
            *held(&a.running) = if c["state"] == "busy" { vec!["作業".into()] } else { vec![] };
        }
        let mut headers = vec![("host".to_string(), fill(c["host"].as_str().unwrap_or("127.0.0.1:<PORT>")))];
        for (k, v) in c["headers"].as_object().unwrap_or(&Map::new()) {
            headers.push((k.to_lowercase(), fill(v.as_str().unwrap())));
        }
        let method = c["method"].as_str().unwrap();
        let want = &c["expect"];
        let got = if c["headers"]["Content-Length"] == "70000" {
            router::too_large() // 待ち受けが、本文を読む前に断る
        } else {
            let body = fill(c["body"].as_str().unwrap_or(""));
            router::handle(&a, &Request { method, target: c["path"].as_str().unwrap(), headers: &headers, body: body.as_bytes() }, true)
        };
        if method == "GET" && c["headers"]["Origin"].is_string() {
            *held(&a.idle) = Idle::new(&a.conf, 0.0, 0.0); // 見本を取ったときも、ここで数え直した
        }
        let mut h = Map::new();
        for (k, v) in &got.headers {
            h.insert((*k).into(), (*v).into());
        }
        let body_ok = if let Some(s) = want["sha256"].as_str() {
            s == sha(&got.body)
        } else if let Some(s) = want["html_sha256"].as_str() {
            s == sha(mask(&String::from_utf8_lossy(&got.body), &a).as_bytes())
        } else {
            want["body"] == mask(&String::from_utf8_lossy(&got.body), &a)
        };
        if want["status"] != got.status || want["headers"] != Value::Object(h.clone()) || !body_ok {
            wrong.push(format!("{} {} {}\n  見本 {want}\n  いま {} {} {}", c["state"], method, c["path"], got.status, Value::Object(h),
                               mask(&String::from_utf8_lossy(&got.body), &a).chars().take(300).collect::<String>()));
        }
    }
    assert!(cases.as_array().unwrap().len() >= 120);
    assert!(wrong.is_empty(), "{} 件違う\n{}", wrong.len(), wrong.join("\n"));
}

#[test]
fn config_checks_match_python() {
    for c in golden("config.json").as_array().unwrap() {
        let want = &c["expect"];
        match config::parse(&c["raw"], Path::new("<PATH>")) {
            Err(e) => assert_eq!(want["error"], e, "{}", c["raw"]),
            Ok(got) => {
                let same = |k: &str, v: f64| assert_eq!(want[k].as_f64(), Some(v), "{k}: {}", c["raw"]);
                assert_eq!(want["display_name"], got.display_name.as_str(), "{}", c["raw"]);
                assert_eq!(want["local_dir_name"], got.local_dir_name.as_str());
                same("monitor_level", got.monitor_level as f64);
                same("heartbeat_seconds", got.heartbeat_seconds);
                same("idle_exit_seconds", got.idle_exit_seconds);
                same("close_grace_seconds", got.close_grace_seconds);
                same("sleep_gap_seconds", got.sleep_gap_seconds);
                same("resume_grace_seconds", got.resume_grace_seconds);
                same("log_keep_days", got.log_keep_days as f64);
                same("work_keep_hours", got.work_keep_hours);
            }
        }
    }
}

#[test]
fn idle_decisions_match_python() {
    let mut ended = 0;
    for (n, scene) in golden("idle.json").as_array().unwrap().iter().enumerate() {
        let num = |k: &str| scene[k].as_f64().unwrap();
        let mut conf = config::embedded();
        conf.idle_exit_seconds = num("idle");
        conf.close_grace_seconds = num("grace");
        conf.sleep_gap_seconds = num("gap");
        conf.resume_grace_seconds = num("resume");
        let (mut mono, mut wall) = (1000.0, 5000.0);
        let mut w = Idle::new(&conf, mono, wall);
        for (i, s) in scene["steps"].as_array().unwrap().iter().enumerate() {
            mono += s[0].as_f64().unwrap();
            wall += s[1].as_f64().unwrap();
            let id = s[3].as_str().unwrap();
            match s[2].as_str().unwrap() {
                "beat" => w.beat(id, false, mono),
                "visible" => w.beat(id, true, mono),
                "hide" => w.hide(id, mono),
                "leaving" => w.leaving(id, mono),
                _ => {}
            }
            assert_eq!(s[4].as_str(), w.overdue(mono, wall), "場面 {n} の {i} 手目");
            assert_eq!(s[5], w.count(), "場面 {n} の {i} 手目");
            ended += s[4].is_string() as usize;
        }
    }
    assert!(ended > 20);
}

#[test]
fn saved_file_is_byte_identical_to_python() {
    let t = tempfile::tempdir().unwrap();
    let path = saved::file(t.path());
    let put = |pairs: Value| saved::merge(&path, pairs.as_object().unwrap()).unwrap();
    put(serde_json::json!({"dodge-chaos.best-score.v1": "1200", "dodge-chaos.line-settings.v1": "{\"timeLimit\":3}"}));
    put(serde_json::json!({"dodge-chaos.best-score.v1": "5", "dodge-chaos.fork-best.v1.2m": "33"}));
    assert_eq!(golden("saved.json")["file"], std::fs::read_to_string(&path).unwrap());
}
