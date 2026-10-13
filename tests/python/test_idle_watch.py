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


if __name__ == "__main__":
    unittest.main()
