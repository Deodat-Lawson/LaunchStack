"""The refresh ledger and `refresh --due`. No network; data lives in a temp directory."""

import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from scraper import cadence, iso, records
from scraper.cadence import due_ids, load_ledger, record_ledger
from scraper.outcome import Outcome
from scraper.records import dump, skeleton

T0 = datetime(2026, 12, 1, 9, tzinfo=timezone.utc)


def program(program_id: str, **cycle) -> dict:
    record = skeleton(program_id, program_id.title(), f"https://{program_id}.example/", f"https://{program_id}.example/", T0)
    record["cycles"][0].update(cycle)
    return record


class Ledger(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        programs = root / "programs"
        programs.mkdir()
        for patch in (
            mock.patch.object(records, "PROGRAMS", programs),
            mock.patch.object(cadence, "CHECKS", root / "checks"),
            mock.patch.object(cadence, "LEDGER", root / "intelligence" / "check-ledger.json"),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        deadline = (T0 + timedelta(days=20)).date().isoformat()
        for record in (program("daily", dateOnly=deadline), program("weekly", rolling=True), program("monthly")):
            (programs / f"{record['id']}.json").write_text(dump(record))

    def attempt(self, moment: datetime, reached: bool = True, ids: tuple[str, ...] = ("daily", "weekly", "monthly")) -> None:
        record_ledger([Outcome(program_id, {}, Path(program_id), reached=reached) for program_id in ids], moment)

    def test_a_refreshed_program_is_due_again_only_after_its_interval(self) -> None:
        # Rows from an earlier run must move; the old ledger kept them and --due chose everything.
        self.attempt(T0 - timedelta(days=60))
        self.assertEqual(due_ids(T0), ["daily", "monthly", "weekly"])
        self.attempt(T0)
        self.assertEqual(due_ids(T0 + timedelta(hours=6)), [])
        self.assertEqual(due_ids(T0 + timedelta(hours=22)), [])
        self.assertEqual(due_ids(T0 + timedelta(days=1)), ["daily"])
        self.assertEqual(due_ids(T0 + timedelta(days=6)), ["daily"])
        self.assertEqual(due_ids(T0 + timedelta(days=7)), ["daily", "weekly"])
        # The deadline (T0 + 20 days) has passed, so "daily" is now monthly too.
        self.assertEqual(due_ids(T0 + timedelta(days=29)), ["weekly"])
        self.assertEqual(due_ids(T0 + timedelta(days=30)), ["daily", "monthly", "weekly"])

    def test_a_program_never_attempted_is_due(self) -> None:
        self.attempt(T0, ids=("daily", "weekly"))
        self.assertEqual(due_ids(T0 + timedelta(hours=1)), ["monthly"])

    def test_a_failed_attempt_moves_the_attempt_and_keeps_the_last_success(self) -> None:
        self.attempt(T0, ids=("daily",))
        later = T0 + timedelta(days=1)
        self.attempt(later, reached=False, ids=("daily",))
        self.assertEqual(load_ledger()["daily"], {"lastAttemptAt": iso(later), "lastSuccessAt": iso(T0)})
        self.assertEqual(due_ids(later + timedelta(hours=6)), ["monthly", "weekly"])

    def test_a_first_attempt_that_fails_records_no_success(self) -> None:
        self.attempt(T0, reached=False, ids=("weekly",))
        self.assertEqual(json.loads(cadence.LEDGER.read_text())["programs"], {"weekly": {"lastAttemptAt": iso(T0)}})


if __name__ == "__main__":
    unittest.main()
