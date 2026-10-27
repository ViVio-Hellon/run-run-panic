"""画面が無くなったらバックエンドを止める（監視レベル1）

このアプリに窓は無く、見えているのはブラウザーのタブだけなので、
利用者はタブを閉じたら終わったつもりになる。Python が残っていると、
次の起動が「すでに起動しています」と判定して古いプロセスに合流してしまう。

画面は一定間隔で心拍（POST /api/alive）を送り、閉じるときは `sendBeacon` で
「閉じます」を送る。ここではそれを画面ごとに数え、画面が1つも残っていなければ止める。

間違って止めないための決まり:
  1. 閉じた合図を受けても猶予（close_grace_seconds）を待つ。再読み込みでも合図は飛ぶ
  2. 裏に回った画面（別のタブ・最小化）は、心拍が間引かれても生きているものとして数える
  3. 1度も繋がっていなければ止めない（--no-browser での起動や、ブラウザーが開く前）
  4. PC がスリープしていた後は待ち直す（時計だけが進んで「途絶えた」と見えるため）。
     スリープ明けは、ブラウザーが動き出すのが遅れることがあるので、長めに待つ（resume_grace）
  5. 処理中（busy）なら止めない。監視レベル2以上のアプリが処理中の判定を渡す
  6. 心拍が途絶えたことだけで止めるのは、ブラウザーが落ちたときの保険。待ち時間（idle_sec）は
     長めにとる（ふつうに閉じたときは、閉じた合図で早く止まる）。Python が少し長く残っても、
     次の起動は動いているものに合流するので困らない

スリープの見分け方:
  見張りは tick 秒ごとに回る。前の回から、monotonic か壁時計（時刻）のどちらかが sleep_gap 秒より
  多く進んでいたら、その間このプロセスは止まっていた（スリープ・休止）とみなす。
  - Windows（Python 3.12 まで）の monotonic はスリープ中も進む。壁時計は戻った直後の時刻合わせで
    戻ることがあるので、壁時計だけでは見逃す
  - Linux などの monotonic はスリープ中は止まる。この場合は壁時計の飛びで分かる
  どちらにも飛びが無いなら、monotonic で数えた待ち時間も進んでいないので、誤って止まらない。
"""
from __future__ import annotations

import threading
import time
from dataclasses import dataclass
from typing import Callable, Optional

from .logging_setup import get_logger

log = get_logger("idle")

CLOSED = "画面が閉じられました"
SILENT = "画面からの応答が途絶えました"


@dataclass
class _Screen:
    seen: float
    hidden: bool = False
    leaving_at: Optional[float] = None


class IdleWatch:
    def __init__(self, stop: Callable[[str], None], *,
                 idle_sec: float, grace_sec: float,
                 busy: Optional[Callable[[], bool]] = None,
                 tick_sec: float = 1.0, sleep_gap_sec: float = 30.0,
                 resume_grace_sec: float = 300.0,
                 clock: Callable[[], float] = time.monotonic,
                 wall: Callable[[], float] = time.time) -> None:
        self._stop = stop
        self._busy = busy or (lambda: False)
        self.idle_sec = idle_sec
        self.grace_sec = grace_sec
        self.tick_sec = tick_sec
        self.sleep_gap_sec = sleep_gap_sec
        # スリープ明けに、心拍が戻るのを待つ長さ（idle_sec より短くはしない）
        self.resume_grace_sec = max(resume_grace_sec, idle_sec)
        self._clock = clock
        self._wall = wall
        self._lock = threading.Lock()
        self._screens: dict[str, _Screen] = {}
        self._ever = False
        self._done = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self._last_wall = wall()
        self._last_mono = clock()
        self._resume_until: Optional[float] = None  # スリープ明けの待ちが終わる時刻（monotonic）
        self.resumes = 0

    # -- 画面から --------------------------------------------------------
    def beat(self, screen: str, *, visible: Optional[bool] = None) -> None:
        """画面が生きている。閉じた合図も取り消す（再読み込みで戻ってきたとき）。"""
        now = self._clock()
        with self._lock:
            self._ever = True
            self._resume_until = None  # 心拍が戻った。スリープ明けの待ちは終わり
            s = self._screens.setdefault(screen, _Screen(seen=now))
            s.seen = now
            s.leaving_at = None
            if visible is not None:
                s.hidden = not visible

    def hide(self, screen: str) -> None:
        """裏に回った。閉じた合図は取り消さない（届く順番が前後することがあるため）。"""
        now = self._clock()
        with self._lock:
            self._ever = True
            s = self._screens.setdefault(screen, _Screen(seen=now))
            s.seen = now
            s.hidden = True

    def leaving(self, screen: str) -> None:
        """画面が閉じた。猶予の後で、その画面を数えなくなる。"""
        now = self._clock()
        with self._lock:
            if not self._ever:
                return
            s = self._screens.setdefault(screen, _Screen(seen=now))
            s.leaving_at = now
        log.info("画面が閉じました（%s）。%.0f秒 待って様子を見ます", screen or "-", self.grace_sec)

    @property
    def screen_count(self) -> int:
        with self._lock:
            return len(self._screens)

    # -- 判定 ------------------------------------------------------------
    def overdue(self) -> Optional[str]:
        """止めるべきなら理由、まだなら None。"""
        now = self._clock()
        wall_now = self._wall()
        with self._lock:
            gap = max(now - self._last_mono, wall_now - self._last_wall)
            if gap > self.sleep_gap_sec:
                # スリープから戻った。どの画面も今から数え直し、心拍が戻るのを長めに待つ
                for s in self._screens.values():
                    s.seen = now
                self._resume_until = now + self.resume_grace_sec
                self.resumes += 1
                log.info("スリープなどから戻りました（%.0f秒 止まっていました）。心拍が戻るのを最大 %.0f秒 待ちます",
                         gap, self.resume_grace_sec)
            self._last_wall = wall_now
            self._last_mono = now
            if not self._ever:
                return None
            resuming = self._resume_until is not None and now < self._resume_until
            closed = silent = 0
            for key in list(self._screens):
                s = self._screens[key]
                if s.leaving_at is not None:
                    if now - s.leaving_at >= self.grace_sec:
                        del self._screens[key]
                        closed += 1
                    continue
                if not s.hidden and not resuming and now - s.seen >= self.idle_sec:
                    del self._screens[key]
                    silent += 1
            if self._screens:
                return None
            return CLOSED if closed and not silent else SILENT

    def check(self) -> Optional[str]:
        """1回分の見張り。止めたら理由を返す（止めるのは1回だけ）。"""
        if self._done.is_set():
            return None
        why = self.overdue()
        if why is None:
            return None
        if self._busy():
            log.info("%s が、処理中なので止めません", why)
            return None
        log.info("%s。バックエンドを停止します", why)
        self._done.set()
        self._stop(why)
        return why

    # -- 見張りのスレッド --------------------------------------------------
    def start(self) -> None:
        if self._thread is not None:
            return
        self._thread = threading.Thread(target=self._loop, name="idle-watch", daemon=True)
        self._thread.start()
        log.info("自動終了の見張りを始めました（無応答 %.0f秒 / 閉じた後 %.0f秒）",
                 self.idle_sec, self.grace_sec)

    def cancel(self) -> None:
        self._done.set()

    def _loop(self) -> None:
        while not self._done.wait(self.tick_sec):
            try:
                if self.check():
                    return
            except Exception:  # noqa: BLE001 - 見張りが落ちると自動終了が効かなくなる
                log.exception("自動終了の見張りでエラーが起きました")
