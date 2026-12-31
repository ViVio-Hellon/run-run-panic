//! 多重起動の防止。1台のPC（利用者）で動くのは、ブラウザ版・デスクトップ版のどちらか1つ。
//!
//! Windows は名前付きミューテックス（終われば OS が消す）、それ以外（開発機）は `runtime` のファイルの錠。
use std::path::Path;

pub struct Held(#[allow(dead_code)] sys::Lock);

/// 取れたら錠を返す。もう動いていれば None
pub fn acquire(root: &Path) -> Option<Held> {
    sys::create(root).map(Held)
}

pub fn running(root: &Path) -> bool {
    sys::exists(root)
}

#[cfg(windows)]
mod sys {
    use std::ffi::c_void;
    use std::path::Path;

    #[link(name = "kernel32")]
    extern "system" {
        fn CreateMutexW(attrs: *mut c_void, owner: i32, name: *const u16) -> *mut c_void;
        fn OpenMutexW(access: u32, inherit: i32, name: *const u16) -> *mut c_void;
        fn CloseHandle(h: *mut c_void) -> i32;
        fn GetLastError() -> u32;
    }

    pub struct Lock(*mut c_void);
    impl Drop for Lock {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0) };
        }
    }

    fn name() -> Vec<u16> {
        format!("Local\\{}.instance\0", crate::APP_ID).encode_utf16().collect()
    }

    pub fn create(_root: &Path) -> Option<Lock> {
        unsafe {
            let h = CreateMutexW(std::ptr::null_mut(), 0, name().as_ptr());
            let existed = GetLastError() == 183; // ERROR_ALREADY_EXISTS
            if h.is_null() {
                return None;
            }
            let lock = Lock(h);
            (!existed).then_some(lock)
        }
    }

    pub fn exists(_root: &Path) -> bool {
        unsafe {
            let h = OpenMutexW(0x0010_0000, 0, name().as_ptr()); // SYNCHRONIZE
            if h.is_null() {
                return false;
            }
            CloseHandle(h);
            true
        }
    }
}

#[cfg(not(windows))]
mod sys {
    use std::fs::{File, OpenOptions};
    use std::path::Path;

    pub type Lock = File;

    pub fn create(root: &Path) -> Option<Lock> {
        let file = OpenOptions::new().create(true).append(true).open(root.join("runtime").join("instance.lock")).ok()?;
        file.try_lock().is_ok().then_some(file)
    }

    pub fn exists(root: &Path) -> bool {
        root.join("runtime").is_dir() && create(root).is_none()
    }
}
