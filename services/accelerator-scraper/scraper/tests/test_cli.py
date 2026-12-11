"""Refresh exit codes. No network."""

from __future__ import annotations

import io
import json
import unittest
from contextlib import ExitStack, redirect_stdout
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scraper.cli import main
from scraper.outcome import Outcome

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)


class RefreshExit(unittest.TestCase):
    def refresh(self, outcomes: dict[str, Outcome]) -> tuple[int, str]:
        buffer = io.StringIO()
        with ExitStack() as stack:
            stack.enter_context(patch("scraper.cli.program_ids", return_value=list(outcomes)))
            stack.enter_context(
                patch("scraper.cli.scrape_program", side_effect=lambda program_id, fetcher, moment, stamp: outcomes[program_id])
            )
            stack.enter_context(patch("scraper.cli.derive_tags", return_value=(0, 0)))
            stack.enter_context(patch("scraper.cli.record_observations"))
            stack.enter_context(patch("scraper.cli.record_logo_review"))
            stack.enter_context(patch("scraper.cli.record_ledger"))
            stack.enter_context(patch("scraper.cli.now", return_value=NOW))
            stack.enter_context(redirect_stdout(buffer))
            code = main(["refresh", "--no-enrich", *outcomes])
        return code, buffer.getvalue()

    def test_one_unreachable_program_exits_2_and_the_reachable_program_is_written(self) -> None:
        with TemporaryDirectory() as folder:
            root = Path(folder)
            reached_path = root / "reached.json"
            missed = Outcome("missed", {"id": "missed"}, root / "missed.json", reached=False)
            missed.observe("homepage", "inaccessible", NOW, "The page could not be fetched.")
            outcomes = {
                "reached": Outcome("reached", {"id": "reached"}, reached_path, changed=True, reached=True),
                "missed": missed,
            }
            code, output = self.refresh(outcomes)
            self.assertEqual(code, 2)
            self.assertIn("unreachable\tmissed\tThe page could not be fetched.", output)
            self.assertEqual(json.loads(reached_path.read_text())["id"], "reached")
            self.assertFalse((root / "missed.json").exists())

    def test_refresh_exits_0_when_both_programs_are_reached(self) -> None:
        with TemporaryDirectory() as folder:
            root = Path(folder)
            outcomes = {
                program_id: Outcome(program_id, {"id": program_id}, root / f"{program_id}.json", changed=True, reached=True)
                for program_id in ("one", "two")
            }
            code, output = self.refresh(outcomes)
            self.assertEqual(code, 0)
            self.assertNotIn("unreachable", output)
            self.assertTrue((root / "one.json").exists())
            self.assertTrue((root / "two.json").exists())


if __name__ == "__main__":
    unittest.main()
