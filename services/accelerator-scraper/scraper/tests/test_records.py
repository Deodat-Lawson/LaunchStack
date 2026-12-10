import json
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

from scraper import CANDIDATES, CHECKS, DISCOVERIES, PROGRAMS
from scraper.cadence import refresh_interval
from scraper.records import ID_PATTERN, is_homepage_record, skeleton, write_atomic, write_if_changed

NOW = datetime(2026, 11, 11, tzinfo=timezone.utc)


class Records(unittest.TestCase):
    def test_new_records_are_homepage_records(self) -> None:
        self.assertTrue(is_homepage_record(skeleton("acme-labs", "Acme Labs", "https://acme.example/", "https://acme.example/apply", NOW)))

    def test_catalogue_kinds(self) -> None:
        if (PROGRAMS / "accel-atoms.json").exists():
            self.assertTrue(is_homepage_record(json.loads((PROGRAMS / "accel-atoms.json").read_text())))
        if (PROGRAMS / "y-combinator.json").exists():
            self.assertFalse(is_homepage_record(json.loads((PROGRAMS / "y-combinator.json").read_text())))

    def test_ids(self) -> None:
        self.assertTrue(ID_PATTERN.match("acme-labs"))
        self.assertFalse(ID_PATTERN.match("Acme Labs"))

    def test_unchanged_content_is_not_rewritten(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "record.json"
            self.assertTrue(write_if_changed(path, {"checkedAt": "a", "value": 1}))
            self.assertFalse(write_if_changed(path, {"checkedAt": "b", "value": 1}))
            self.assertTrue(write_if_changed(path, {"checkedAt": "c", "value": 2}))


class AtomicWrite(unittest.TestCase):
    def test_a_write_that_fails_before_the_replace_leaves_the_old_file_and_no_temp_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "us-candidates.json"
            path.write_text('{"candidates": []}\n')
            with mock.patch("scraper.records.os.replace", side_effect=OSError("disk full")):
                with self.assertRaises(OSError):
                    write_atomic(path, '{"candidates": [{"key": "acme"}]}\n')
            self.assertEqual(path.read_text(), '{"candidates": []}\n')
            self.assertEqual(sorted(item.name for item in Path(folder).iterdir()), ["us-candidates.json"])

    def test_a_write_replaces_the_content_and_keeps_the_mode(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "logo.png"
            path.write_bytes(b"old")
            path.chmod(0o644)
            write_atomic(path, b"new")
            self.assertEqual(path.read_bytes(), b"new")
            self.assertEqual(path.stat().st_mode & 0o777, 0o644)
            self.assertEqual(sorted(item.name for item in Path(folder).iterdir()), ["logo.png"])


class FixtureIntegrity(unittest.TestCase):
    """The committed catalogue after curation: removed Programs stay removed, and every Program
    has its check and discovery files."""

    def test_no_program_file_for_a_rejected_candidate(self) -> None:
        if not CANDIDATES.exists():
            self.skipTest("no candidates file")
        rejected = [
            entry["programId"]
            for entry in json.loads(CANDIDATES.read_text())["candidates"]
            if entry["status"] == "rejected" and entry.get("programId")
        ]
        self.assertEqual([program_id for program_id in rejected if (PROGRAMS / f"{program_id}.json").exists()], [])

    def test_every_program_has_checks_and_discoveries(self) -> None:
        ids = sorted(path.stem for path in PROGRAMS.glob("*.json"))
        self.assertTrue(ids)
        self.assertEqual([program_id for program_id in ids if not (CHECKS / f"{program_id}.json").exists()], [])
        self.assertEqual([program_id for program_id in ids if not (DISCOVERIES / f"{program_id}.json").exists()], [])


class Cadence(unittest.TestCase):
    def program(self, **cycle) -> dict:
        record = skeleton("zz-cadence-test", "Cadence Test", "https://cadence.example/", "https://cadence.example/", NOW)
        record["cycles"][0].update(cycle)
        return record

    def test_intervals(self) -> None:
        soon = (NOW + timedelta(days=10)).date().isoformat()
        later = (NOW + timedelta(days=90)).date().isoformat()
        self.assertEqual(refresh_interval(self.program(dateOnly=soon), NOW), timedelta(days=1))
        self.assertEqual(refresh_interval(self.program(dateOnly=later), NOW), timedelta(days=7))
        self.assertEqual(refresh_interval(self.program(rolling=True), NOW), timedelta(days=7))
        self.assertEqual(refresh_interval(self.program(), NOW), timedelta(days=30))


if __name__ == "__main__":
    unittest.main()
