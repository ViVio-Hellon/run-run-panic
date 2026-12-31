"""自己ベストと制限時間の保存先（data/saved.json）"""
from __future__ import annotations

import json
import unittest

from _support import IsolatedTestCase

from app import saved_values

BEST = "dodge-chaos.best-score.v1"
SETTING = "dodge-chaos.line-settings.v1"


class SavedValuesTests(IsolatedTestCase):
    def setUp(self) -> None:
        super().setUp()
        self.path = self.local / "data" / "saved.json"

    def test_自己ベストは大きいほうを残し_設定は置き換える(self) -> None:
        saved_values.merge(self.path, {BEST: "900", SETTING: '{"timeLimit":3}'})
        merged = saved_values.merge(self.path, {BEST: "100", SETTING: '{"timeLimit":5}'})
        self.assertEqual(merged, {BEST: "900", SETTING: '{"timeLimit":5}'})
        self.assertEqual(saved_values.merge(self.path, {BEST: "1000"})[BEST], "1000")
        self.assertEqual(saved_values.load(self.path)[BEST], "1000")

    def test_関係のない鍵や壊れた値は入れない(self) -> None:
        bad = {"other": "1", BEST: "-5", "dodge-chaos.line-best.v1.3m": "abc", "dodge-chaos.x/../y": "1", SETTING: 5}
        self.assertEqual(saved_values.merge(self.path, bad), {})
        self.assertFalse(self.path.exists())

    def test_壊れたファイルは消さずによける(self) -> None:
        self.path.parent.mkdir(parents=True)
        self.path.write_text('{"values": {', encoding="utf-8")
        self.assertEqual(saved_values.load(self.path), {})
        self.assertEqual(len(list(self.path.parent.glob("saved.json.broken-*"))), 1)
        saved_values.merge(self.path, {BEST: "1"})
        self.assertEqual(json.loads(self.path.read_text(encoding="utf-8")), {"values": {BEST: "1"}})


if __name__ == "__main__":
    unittest.main()
