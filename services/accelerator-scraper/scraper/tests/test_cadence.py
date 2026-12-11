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


class Due(unittest.TestCase):
    def program(self, programs: Path, program_id: str, **cycle: object) -> None:
        record = skeleton(program_id, program_id, f"https://{program_id}.example/", f"https://{program_id}.example/", NOW)
        record["cycles"][0].update(cycle)
        (programs / f"{program_id}.json").write_text(json.dumps(record))

    def test_a_program_refreshed_today_is_not_due_until_its_interval_has_passed(self) -> None:
        with TemporaryDirectory() as folder:
            root = Path(folder)
            programs, checks = root / "programs", root / "checks"
            programs.mkdir()
            checks.mkdir()
            ledger = root / "check-ledger.json"
            soon = (NOW + timedelta(days=10)).date().isoformat()
            self.program(programs, "daily-one", dateOnly=soon)
            self.program(programs, "weekly-one", rolling=True)
            self.program(programs, "monthly-one")
            with ExitStack() as stack:
                stack.enter_context(patch("scraper.records.PROGRAMS", programs))
                stack.enter_context(patch("scraper.cadence.CHECKS", checks))
                stack.enter_context(patch("scraper.cadence.LEDGER", ledger))
                record_ledger(
                    [
                        Outcome(program_id, {}, programs / f"{program_id}.json", reached=True)
                        for program_id in ("daily-one", "weekly-one", "monthly-one")
                    ],
                    NOW,
                )
                self.assertEqual(due_ids(NOW), [])
                stored = load_ledger()
                stored["daily-one"]["lastAttemptAt"] = stamp(NOW - timedelta(days=1))
                stored["weekly-one"]["lastAttemptAt"] = stamp(NOW - timedelta(days=7))
                stored["monthly-one"]["lastAttemptAt"] = stamp(NOW - timedelta(days=30))
                ledger.write_text(json.dumps({"programs": stored}) + "\n")
                self.assertEqual(due_ids(NOW), ["daily-one", "monthly-one", "weekly-one"])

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
