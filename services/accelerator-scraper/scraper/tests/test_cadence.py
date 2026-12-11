"""When a Program is due for refresh. No network."""

from __future__ import annotations

import json
import unittest
from contextlib import ExitStack
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scraper.cadence import due_ids, load_ledger, record_ledger
from scraper.outcome import Outcome
from scraper.records import skeleton

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)


def stamp(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%S.000Z")


DAILY = {"dateOnly": (NOW + timedelta(days=10)).date().isoformat()}
WEEKLY = {"rolling": True}
MONTHLY: dict[str, object] = {}


class Due(unittest.TestCase):
    def due_after(self, cycle: dict[str, object], age: timedelta) -> bool:
        """Whether one Program, last attempted `age` before NOW, is due at NOW."""
        with TemporaryDirectory() as folder:
            root = Path(folder)
            programs, checks = root / "programs", root / "checks"
            programs.mkdir()
            checks.mkdir()
            ledger = root / "check-ledger.json"
            record = skeleton("acme", "Acme", "https://acme.example/", "https://acme.example/", NOW)
            record["cycles"][0].update(cycle)
            (programs / "acme.json").write_text(json.dumps(record))
            with ExitStack() as stack:
                stack.enter_context(patch("scraper.records.PROGRAMS", programs))
                stack.enter_context(patch("scraper.cadence.CHECKS", checks))
                stack.enter_context(patch("scraper.cadence.LEDGER", ledger))
                record_ledger([Outcome("acme", record, programs / "acme.json", reached=True)], NOW - age)
                return due_ids(NOW) == ["acme"]

    def test_weekly_is_not_due_after_one_day(self) -> None:
        self.assertFalse(self.due_after(WEEKLY, timedelta(days=1)))

    def test_weekly_is_due_after_seven_days(self) -> None:
        self.assertTrue(self.due_after(WEEKLY, timedelta(days=7)))

    def test_monthly_is_not_due_after_seven_days(self) -> None:
        self.assertFalse(self.due_after(MONTHLY, timedelta(days=7)))

    def test_monthly_is_due_after_thirty_days(self) -> None:
        self.assertTrue(self.due_after(MONTHLY, timedelta(days=30)))

    def test_daily_is_due_after_one_day(self) -> None:
        self.assertTrue(self.due_after(DAILY, timedelta(days=1)))

    def test_an_hour_of_slack_lets_a_schedule_run_slightly_early(self) -> None:
        self.assertTrue(self.due_after(DAILY, timedelta(hours=23, minutes=30)))
        self.assertFalse(self.due_after(DAILY, timedelta(hours=22)))

    def test_a_program_attempted_just_now_is_not_due(self) -> None:
        for cycle in (DAILY, WEEKLY, MONTHLY):
            with self.subTest(cycle=cycle):
                self.assertFalse(self.due_after(cycle, timedelta(0)))

    def test_a_failed_attempt_moves_last_attempt_and_keeps_last_success(self) -> None:
        with TemporaryDirectory() as folder:
            ledger = Path(folder) / "check-ledger.json"
            with patch("scraper.cadence.LEDGER", ledger):
                record_ledger([Outcome("acme", {}, Path("acme.json"), reached=True)], NOW)
                later = NOW + timedelta(days=2)
                record_ledger([Outcome("acme", {}, Path("acme.json"), reached=False)], later)
                row = load_ledger()["acme"]
            self.assertEqual(row["lastAttemptAt"], stamp(later))
            self.assertEqual(row["lastSuccessAt"], stamp(NOW))


if __name__ == "__main__":
    unittest.main()
