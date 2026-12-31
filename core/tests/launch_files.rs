//! 起動用ファイル（CP932 + CRLF・EXE の呼び出しだけ）と、Python が残っていないこと
use std::path::{Path, PathBuf};

fn root() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn read(name: &str) -> (Vec<u8>, String) {
    let raw = std::fs::read(root().join(name)).unwrap();
    let (text, _, bad) = encoding_rs::SHIFT_JIS.decode(&raw);
    assert!(!bad, "{name} が CP932 で読めない");
    let text = text.into_owned();
    (raw, text)
}

#[test]
fn cp932_crlf_and_only_call_the_exe() {
    for name in ["Start.vbs", "start.bat", "stop.bat", "launcher_check.bat", "launcher_stop.bat"] {
        let (raw, text) = read(name);
        assert!(std::str::from_utf8(&raw).is_err(), "{name} が UTF-8 になっている");
        assert!(!text.replace("\r\n", "").contains('\n'), "{name} に LF だけの改行がある");
        assert!(text.contains("DodgeChaos.exe"), "{name}");
        assert!(!text.to_lowercase().contains("python"), "{name}");
        if name.ends_with(".bat") {
            let at = raw.windows(8).position(|w| w == b"chcp 932").unwrap();
            assert!(raw[..at].is_ascii(), "{name}: chcp より前に日本語がある");
        }
    }
}

/// 連携契約 v1 §8: 終了コードをそのまま返す・pause を置かない
#[test]
fn launcher_entries_return_the_exe_code() {
    for (name, args) in [("launcher_check.bat", "--status --text"), ("launcher_stop.bat", "--stop %*"), ("stop.bat", "--stop %*")] {
        let (_, text) = read(name);
        assert!(text.contains(&format!("start \"\" /b /wait \"%EXE%\" {args}\r\nexit /b %errorlevel%")), "{name}");
        assert!(!text.contains("pause"), "{name}");
    }
}

fn walk(dir: &Path, out: &mut Vec<PathBuf>) {
    for e in std::fs::read_dir(dir).unwrap().flatten() {
        let name = e.file_name();
        if e.path().is_dir() {
            if !["target", ".git", "node_modules", "test-results"].iter().any(|skip| name == *skip) {
                walk(&e.path(), out);
            }
        } else {
            out.push(e.path());
        }
    }
}

#[test]
fn no_python_left() {
    let mut files = Vec::new();
    walk(&root(), &mut files);
    files.retain(|f| f.extension().is_some_and(|x| x == "py" || x == "pyc") || f.ends_with("requirements.txt"));
    assert!(files.is_empty(), "{files:?}");
}

#[test]
fn package_json_has_the_same_version() {
    let v: serde_json::Value = serde_json::from_slice(&std::fs::read(root().join("package.json")).unwrap()).unwrap();
    assert_eq!(v["version"], dodge_core::VERSION);
}
