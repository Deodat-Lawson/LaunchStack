import json
import os
import stat
import tempfile
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest.mock import patch

from scraper import CHECKS, DISCOVERIES, PROGRAMS
from scraper.cadence import refresh_interval
from scraper.records import ID_PATTERN, atomic_write, is_homepage_record, skeleton, write_if_changed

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

    @unittest.skipIf(os.name == "nt", "POSIX file permissions")
    def test_atomic_write_preserves_existing_permissions(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "record.json"
            path.write_text("old")
            path.chmod(0o644)

            atomic_write(path, "new")

            self.assertEqual(stat.S_IMODE(path.stat().st_mode), 0o644)
            self.assertEqual(path.read_text(), "new")

    @unittest.skipIf(os.name == "nt", "POSIX file permissions")
    def test_new_file_permissions_respect_the_umask(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            for mask, mode in ((0o022, 0o644), (0o027, 0o640)):
                with self.subTest(mask=oct(mask)):
                    path = Path(folder) / f"{mask}.json"
                    old = os.umask(mask)
                    try:
                        atomic_write(path, "new")
                    finally:
                        os.umask(old)
                    self.assertEqual(stat.S_IMODE(path.stat().st_mode), mode)

    def test_a_failed_write_leaves_the_previous_file_and_no_temp_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "record.json"
            path.write_text("old")
            with patch("scraper.records.os.fsync", side_effect=OSError("disk")):
                with self.assertRaises(OSError):
                    atomic_write(path, "new")
            self.assertEqual(path.read_text(), "old")
            self.assertEqual([item.name for item in Path(folder).iterdir()], ["record.json"])

    def test_fdopen_failure_closes_the_descriptor_and_removes_the_temp_file(self) -> None:
        with tempfile.TemporaryDirectory() as folder:
            path = Path(folder) / "record.json"
            descriptors = []

            def fail_fdopen(descriptor, *args, **kwargs):
                descriptors.append(descriptor)
                raise OSError("fdopen failed")

            with patch("scraper.records.os.fdopen", side_effect=fail_fdopen):
                with self.assertRaisesRegex(OSError, "fdopen failed"):
                    atomic_write(path, "new")
            self.assertEqual(list(Path(folder).iterdir()), [])
            with self.assertRaises(OSError):
                os.fstat(descriptors[0])


class FixtureIntegrity(unittest.TestCase):
    def test_rejected_candidates_have_no_program_and_every_program_has_its_files(self) -> None:
        from scraper import CANDIDATES

        if CANDIDATES.exists():
            for entry in json.loads(CANDIDATES.read_text())["candidates"]:
                if entry["status"] != "rejected":
                    continue
                program_id = entry.get("programId")
                if program_id:
                    self.assertFalse((PROGRAMS / f"{program_id}.json").exists(), program_id)
        for path in PROGRAMS.glob("*.json"):
            self.assertTrue((CHECKS / f"{path.stem}.json").exists(), path.stem)
            self.assertTrue((DISCOVERIES / f"{path.stem}.json").exists(), path.stem)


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
