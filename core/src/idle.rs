//! ブラウザ版: 画面が1つも無くなったら終わる（決まりは前の版と同じ）
//!
//! 1. 閉じた合図を受けても猶予を待つ（再読み込みでも合図は飛ぶ）
//! 2. 裏に回った画面は、合図が止まっても12時間は生きているとみなす（連携契約 v1 §10）
//! 3. 1度も画面が開いていなければ終わらない
//! 4. 見張りの間が大きく空いたらスリープとみなし、数え直して長めに待つ
//!
//! 時刻は秒。`mono` は進み続ける時計、`wall` は壁の時計。どちらかが飛べばスリープとみなす。
use std::collections::HashMap;

use crate::config::Config;
use crate::logging;

pub const CLOSED: &str = "画面が閉じられました";
pub const SILENT: &str = "画面からの応答が途絶えました";
const HIDDEN_LAPSE: f64 = 12.0 * 3600.0;

struct Screen {
    seen: f64,
    hidden: bool,
    leaving_at: Option<f64>,
}

pub struct Idle {
    idle: f64,
    grace: f64,
    gap: f64,
    resume: f64,
    screens: HashMap<String, Screen>,
    ever: bool,
    last: (f64, f64),
    resume_until: Option<f64>,
}

impl Idle {
    pub fn new(conf: &Config, mono: f64, wall: f64) -> Idle {
        Idle {
            idle: conf.idle_exit_seconds,
            grace: conf.close_grace_seconds,
            gap: conf.sleep_gap_seconds,
            resume: conf.resume_grace_seconds.max(conf.idle_exit_seconds),
            screens: HashMap::new(),
            ever: false,
            last: (mono, wall),
            resume_until: None,
        }
    }

    fn screen(&mut self, id: &str, now: f64) -> &mut Screen {
        self.screens.entry(id.into()).or_insert(Screen { seen: now, hidden: false, leaving_at: None })
    }

    /// 画面が生きている。閉じた合図も取り消す（再読み込みで戻ってきたとき）
    pub fn beat(&mut self, id: &str, visible: bool, now: f64) {
        self.ever = true;
        self.resume_until = None;
        let s = self.screen(id, now);
        s.seen = now;
        s.leaving_at = None;
        if visible {
            s.hidden = false;
        }
    }

    /// 裏に回った。閉じた合図は取り消さない（届く順番が前後することがあるため）
    pub fn hide(&mut self, id: &str, now: f64) {
        self.ever = true;
        let s = self.screen(id, now);
        s.seen = now;
        s.hidden = true;
    }

    pub fn leaving(&mut self, id: &str, now: f64) {
        if !self.ever {
            return;
        }
        self.screen(id, now).leaving_at = Some(now);
        logging::info("idle", &format!("画面が閉じました（{}）。{:.0}秒 待って様子を見ます", if id.is_empty() { "-" } else { id }, self.grace));
    }

    pub fn count(&self) -> usize {
        self.screens.len()
    }

    /// 終わるべきなら理由、まだなら None
    pub fn overdue(&mut self, now: f64, wall: f64) -> Option<&'static str> {
        let gap = (now - self.last.0).max(wall - self.last.1);
        self.last = (now, wall);
        if gap > self.gap {
            self.screens.values_mut().for_each(|s| s.seen = now);
            self.resume_until = Some(now + self.resume);
            logging::info("idle", &format!("スリープなどから戻りました（{gap:.0}秒 止まっていました）。心拍が戻るのを最大 {:.0}秒 待ちます", self.resume));
        }
        if !self.ever {
            return None;
        }
        let resuming = self.resume_until.is_some_and(|t| now < t);
        let (mut closed, mut silent) = (false, false);
        let (idle, grace) = (self.idle, self.grace);
        self.screens.retain(|_, s| {
            if let Some(at) = s.leaving_at {
                let gone = now - at >= grace;
                closed |= gone;
                return !gone;
            }
            let lapse = if s.hidden { HIDDEN_LAPSE } else { idle };
            let gone = !resuming && now - s.seen >= lapse;
            silent |= gone;
            !gone
        });
        if !self.screens.is_empty() {
            return None;
        }
        Some(if closed && !silent { CLOSED } else { SILENT })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn hidden_screen_waits_twelve_hours() {
        let mut w = Idle::new(&crate::config::embedded(), 0.0, 0.0);
        w.beat("a", true, 0.0);
        w.hide("a", 0.0);
        let mut t = 0.0;
        while t < HIDDEN_LAPSE - 20.0 {
            t += 10.0;
            assert_eq!(w.overdue(t, t), None, "{t}");
        }
        assert_eq!(w.overdue(t + 20.0, t + 20.0), Some(SILENT));
    }
}
