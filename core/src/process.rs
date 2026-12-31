//! プロセスの確認。番号の使い回しがあるので、起動時刻と組で確かめる

/// 起動時刻（OS の値そのまま）。動いていなければ None
#[cfg(windows)]
pub fn started(pid: u32) -> Option<u64> {
    use std::ffi::c_void;
    #[link(name = "kernel32")]
    extern "system" {
        fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
        fn GetProcessTimes(h: *mut c_void, c: *mut u64, e: *mut u64, k: *mut u64, u: *mut u64) -> i32;
        fn GetExitCodeProcess(h: *mut c_void, code: *mut u32) -> i32;
        fn CloseHandle(h: *mut c_void) -> i32;
    }
    unsafe {
        let h = OpenProcess(0x1000, 0, pid); // PROCESS_QUERY_LIMITED_INFORMATION
        if h.is_null() {
            return None;
        }
        let (mut c, mut e, mut k, mut u, mut code) = (0u64, 0u64, 0u64, 0u64, 0u32);
        let ok = GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) != 0;
        let alive = GetExitCodeProcess(h, &mut code) != 0 && code == 259; // STILL_ACTIVE
        CloseHandle(h);
        (ok && alive).then_some(c)
    }
}

#[cfg(not(windows))]
pub fn started(pid: u32) -> Option<u64> {
    let stat = std::fs::read_to_string(format!("/proc/{pid}/stat")).ok()?;
    let fields: Vec<&str> = stat.rsplit_once(')')?.1.split_whitespace().collect();
    if fields.first() == Some(&"Z") {
        return None; // 終わったが親が片付けていない
    }
    fields.get(19)?.parse().ok()
}

/// 起動時刻まで合うプロセスだけを落とす
pub fn kill(pid: u32, start: u64) -> bool {
    if pid == 0 || started(pid) != Some(start) {
        return false;
    }
    #[cfg(windows)]
    unsafe {
        use std::ffi::c_void;
        #[link(name = "kernel32")]
        extern "system" {
            fn OpenProcess(access: u32, inherit: i32, pid: u32) -> *mut c_void;
            fn TerminateProcess(h: *mut c_void, code: u32) -> i32;
            fn CloseHandle(h: *mut c_void) -> i32;
        }
        let h = OpenProcess(0x0001, 0, pid); // PROCESS_TERMINATE
        if h.is_null() {
            return false;
        }
        let ok = TerminateProcess(h, 1) != 0;
        CloseHandle(h);
        ok
    }
    #[cfg(not(windows))]
    unsafe {
        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        kill(pid as i32, 9) == 0
    }
}
