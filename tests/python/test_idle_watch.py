"""画面が無くなったら止める見張り（監視レベル1）"""
from __future__ import annotations

import unittest

import _support  # noqa: F401 - import の経路を整える

from foundation.idle_watch import CLOSED, SILENT, IdleWatch


class FakeClock:
    def __init__(self) -> None:
        self.mono = 1000.0
        self.wall = 50000.0

    def advance(self, sec: float, *, wall: float | None = None) -> None:
        self.mono += sec
        self.wall += sec if wall is None else wall


class IdleWatchTests(unittest.TestCase):
    def make(self, busy=lambda: False):
        self.clock = FakeClock()
        self.stops: list[str] = []
        return IdleWatch(self.stops.append, idle_sec=90, grace_sec=8, busy=busy,
                         clock=lambda: self.clock.mono, wall=lambda: self.clock.wall)

    def tick(self, watch, sec: float, step: float = 1.0) -> None:
        t = 0.0
        while t < sec:
            self.clock.advance(step)
            watch.check()
            t += step

    def test_1度も繋がっていなければ止めない(self) -> None:
        watch = self.make()
        self.tick(watch, 600)
        self.assertEqual(self.stops, [])

    def test_閉じた合図の後_猶予を待ってから止める(self) -> None:
        watch = self.make()
        watch.beat("a", visible=True)
        watch.leaving("a")
        self.tick(watch, 7)
        self.assertEqual(self.stops, [])
        self.tick(watch, 2)
        self.assertEqual(self.stops, [CLOSED])

    def test_再読み込みで戻ってきたら止めない(self) -> None:
        watch = self.make()
        watch.beat("a", visible=True)
        watch.leaving("a")
        self.tick(watch, 3)
        watch.beat("a", visible=True)
        self.tick(watch, 30)
        self.assertEqual(self.stops, [])

    def test_心拍が途絶えたら止める(self) -> None:
        watch = self.make()
        watch.beat("a", visible=True)
        self.tick(watch, 89)
        self.assertEqual(self.stops, [])
        self.tick(watch, 2)
        self.assertEqual(self.stops, [SILENT])

    def test_裏に回った画面は心拍が間引かれても止めない(self) -> None:
        watch = self.make()
        watch.beat("a", visible=True)
        watch.hide("a")
        self.tick(watch, 3600, step=10)
        self.assertEqual(self.stops, [])
        watch.leaving("a")  # 裏のまま閉じられた
        self.tick(watch, 10)
        self.assertEqual(self.stops, [CLOSED])

    def test_もう1つの画面が開いていれば止めない(self) -> None:
        watch = self.make()
        watch.beat("a", visible=True)
        watch.beat("b", visible=True)
        watch.leaving("a")
        for _ in range(20):
            self.clock.advance(10)
            watch.beat("b", visible=True)
            watch.check()
        self.assertEqual(self.stops, [])
        self.assertEqual(watch.screen_count, 1)

    def test_スリープ明けは数え直す(self) -> None:
        watch = self.make()
        watch.beat("a", visible=True)
        # 2時間スリープ（どちらの時計も進む）
        self.clock.advance(7200)
        self.assertIsNone(watch.check())
        self.tick(watch, 60)
        self.assertEqual(self.stops, [])

    def test_処理中は止めない(self) -> None:
        busy = [True]
        watch = self.make(busy=lambda: busy[0])
        watch.beat("a", visible=True)
        watch.leaving("a")
        self.tick(watch, 30)
        self.assertEqual(self.stops, [])
        busy[0] = False
        watch.beat("a", visible=True)
        watch.leaving("a")
        self.tick(watch, 10)
        self.assertEqual(self.stops, [CLOSED])

    def test_止めるのは1回だけ(self) -> None:
        watch = self.make()
        watch.beat("a", visible=True)
        watch.leaving("a")
        self.tick(watch, 20)
        self.assertEqual(len(self.stops), 1)


class SleepAndThrottleTests(unittest.TestCase):
    """スリープ明けの時計のずれ・タブの休止で、誤って止めないこと（本番と同じ時間で）。

    本番の設定: 心拍15秒 / 無応答で止めるまで600秒 / 閉じた後8秒 / スリープの見分け30秒 /
    スリープ明けに心拍を待つ300秒
    """

    IDLE, GRACE, GAP, RESUME = 600.0, 8.0, 30.0, 300.0

    def setUp(self) -> None:
        self.clock = FakeClock()
        self.stops: list[str] = []
        self.watch = IdleWatch(self.stops.append, idle_sec=self.IDLE, grace_sec=self.GRACE,
                               sleep_gap_sec=self.GAP, resume_grace_sec=self.RESUME,
                               clock=lambda: self.clock.mono, wall=lambda: self.clock.wall)
        self.watch.beat("a", visible=True)
        self.run_for(20, beats=True)

    def run_for(self, sec: float, *, beats: bool = False, step: float = 1.0, every: float = 15.0) -> None:
        """sec 秒、見張りを回す。beats=True なら every 秒ごとに表示中の心拍が来る。"""
        t = 0.0
        since = 0.0
        while t < sec:
            self.clock.advance(step)
            t += step
            since += step
            if beats and since >= every:
                self.watch.beat("a", visible=True)
                since = 0.0
            self.watch.check()

    def sleep(self, sec: float, *, mono: bool = True, wall: float | None = None) -> None:
        """PC 全体が止まる。mono: monotonic もその間進むか / wall: 壁時計の進み（既定は sec）"""
        self.clock.mono += sec if mono else 0
        self.clock.wall += sec if wall is None else wall

    def test_スリープ明け直後の時刻合わせで時計が戻っても_止めない(self) -> None:
        # Windows: monotonic はスリープ中も進む。壁時計は戻った直後に10分戻される
        self.sleep(600, wall=0)
        self.run_for(10)
        self.assertEqual(self.stops, [])
        self.assertEqual(self.watch.resumes, 1)

    def test_Linuxのようにmonotonicがスリープ中に止まる時計でも_見分けられる(self) -> None:
        self.sleep(3600, mono=False)
        self.run_for(1)
        self.assertEqual(self.watch.resumes, 1)
        self.run_for(60, beats=True)
        self.assertEqual(self.stops, [])

    def test_スリープ明けにブラウザーの再開が遅れても_待つ(self) -> None:
        self.sleep(3600)
        self.run_for(self.RESUME - 10)  # 心拍が戻らないまま約5分
        self.assertEqual(self.stops, [])
        self.run_for(30, beats=True)  # 戻った
        self.run_for(self.IDLE - 30, beats=True)
        self.assertEqual(self.stops, [])

    def test_スリープ明けに画面が戻らなければ_保険として最後は止める(self) -> None:
        # スリープ中にブラウザーが落ちた
        self.sleep(3600)
        self.run_for(self.IDLE + 5)
        self.assertEqual(self.stops, ["画面からの応答が途絶えました"])

    def test_省電力でPythonだけ間欠的に動き_ブラウザーが止まっていても_止めない(self) -> None:
        # 20秒おきにしか見張りが回らない（スリープとは見分けられない）まま、心拍が5分止まる
        self.run_for(300, step=20)
        self.assertEqual(self.stops, [])
        self.run_for(30, beats=True)
        self.assertEqual(self.stops, [])

    def test_表示中のタブが休止して心拍が5分止まっても_止めない(self) -> None:
        self.run_for(300)
        self.assertEqual(self.stops, [])
        self.run_for(20, beats=True)
        self.assertEqual(self.stops, [])

    def test_閉じたときは今までどおり猶予の後すぐ止まる(self) -> None:
        self.watch.leaving("a")
        self.run_for(self.GRACE + 1)
        self.assertEqual(self.stops, ["画面が閉じられました"])

    def test_スリープ明けでも_閉じた合図なら猶予の後に止まる(self) -> None:
        self.sleep(3600)
        self.run_for(2)
        self.watch.leaving("a")
        self.run_for(self.GRACE + 1)
        self.assertEqual(self.stops, ["画面が閉じられました"])

    def test_時計が少し飛んだだけでは_スリープ扱いにしない(self) -> None:
        self.sleep(self.GAP - 5)
        self.run_for(1)
        self.assertEqual(self.watch.resumes, 0)


if __name__ == "__main__":
    unittest.main()
