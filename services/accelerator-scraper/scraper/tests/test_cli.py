"""Refresh exit codes and the ledger, through the real scrape, commit, and ledger. No network."""

from __future__ import annotations

import io
import json
import unittest
from concurrent.futures import ThreadPoolExecutor
from contextlib import ExitStack, redirect_stdout
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import HTTPError, URLError

from scraper.cli import main
from scraper.net import Response
from scraper.records import skeleton

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)
EARLIER = NOW - timedelta(days=3)
FILLER = "Our community meets every week to share lessons and plan what comes next for founders. " * 6
REFUSED = URLError(ConnectionRefusedError(61, "Connection refused"))
BOT_WALL = "<html><body><main><p>Just a moment... Checking your browser before you reach the site. " + FILLER + "</p></main></body></html>"


def stamp(moment: datetime) -> str:
    return moment.strftime("%Y-%m-%dT%H:%M:%S.000Z")


def page(text: str) -> str:
    return f"<html><head><title>Program</title></head><body><main><p>{text}</p><p>{FILLER}</p></main></body></html>"


class FakeFetcher:
    """Serves pages from a dict: a string is HTML, an exception is raised, anything else is a 404."""

    def __init__(self, pages: dict[str, str | Exception]) -> None:
        self.pages = pages

    def fetch(self, url: str, attempts: int = 3, max_bytes: int = 0) -> Response:
        result = self.pages.get(url)
        if isinstance(result, Exception):
            raise result
        if result is None:
            raise HTTPError(url, 404, "Not Found", None, None)  # type: ignore[arg-type]
        return Response(url, result.encode("utf-8"), "text/html; charset=utf-8")


class Refresh(unittest.TestCase):
    def setUp(self) -> None:
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        root = Path(folder.name)
        self.programs = root / "programs"
        self.ledger = root / "intelligence" / "check-ledger.json"
        for directory in (self.programs, root / "checks", root / "intelligence", root / "logos"):
            directory.mkdir()
        self.pages: dict[str, str | Exception] = {}
        self.pools: list[int] = []

        def recording_pool(max_workers: int) -> ThreadPoolExecutor:
            self.pools.append(max_workers)
            return ThreadPoolExecutor(max_workers=max_workers)

        stack = ExitStack()
        self.addCleanup(stack.close)
        for target, value in (
            ("scraper.records.PROGRAMS", self.programs),
            ("scraper.quotes.PROGRAMS", self.programs),
            ("scraper.quotes.OBSERVATIONS", root / "intelligence" / "refresh-observations.json"),
            ("scraper.quotes.LOGO_REVIEW", root / "intelligence" / "logo-review.json"),
            ("scraper.cadence.CHECKS", root / "checks"),
            ("scraper.cadence.LEDGER", self.ledger),
            ("scraper.logos.LOGOS", root / "logos"),
        ):
            stack.enter_context(patch(target, value))
        stack.enter_context(patch("scraper.cli.Fetcher", side_effect=lambda: FakeFetcher(self.pages)))
        stack.enter_context(patch("scraper.cli.ThreadPoolExecutor", side_effect=recording_pool))
        stack.enter_context(patch("scraper.quotes.render_gap_for", return_value=(None, "playwright_missing")))
        stack.enter_context(patch("scraper.cli.derive_tags", return_value=(0, 0)))
        stack.enter_context(patch("scraper.cli.now", return_value=NOW))

    def homepage_program(self, program_id: str) -> str:
        url = f"https://{program_id}.example/"
        (self.programs / f"{program_id}.json").write_text(json.dumps(skeleton(program_id, program_id, url, url, EARLIER)))
        return url

    def curated_program(self, program_id: str) -> tuple[str, str]:
        """A hand-collected record whose homepage source is `<id>-homepage`, not `homepage`."""
        home, apply = f"https://{program_id}.example", f"https://{program_id}.example/apply"
        record = skeleton(program_id, program_id, home + "/", apply, EARLIER)
        record["sources"] = [
            {"id": f"{program_id}-homepage", "url": home, "title": "Home", "quote": "We back technical founders", "checkedAt": stamp(EARLIER)},
            {"id": "apply", "url": apply, "title": "Apply", "quote": "Applications are open", "checkedAt": stamp(EARLIER)},
        ]
        (self.programs / f"{program_id}.json").write_text(json.dumps(record))
        return home, apply

    def seed_ledger(self, *program_ids: str) -> None:
        entry = {"lastAttemptAt": stamp(EARLIER), "lastSuccessAt": stamp(EARLIER)}
        self.ledger.write_text(json.dumps({"programs": {program_id: dict(entry) for program_id in program_ids}}))

    def row(self, program_id: str) -> dict:
        return json.loads(self.ledger.read_text())["programs"][program_id]

    def refresh(self, *args: str) -> tuple[int, str]:
        buffer = io.StringIO()
        with redirect_stdout(buffer):
            code = main(["refresh", "--no-enrich", *args])
        return code, buffer.getvalue()

    def test_a_refused_connection_exits_2_and_keeps_its_last_success(self) -> None:
        up = self.homepage_program("up")
        down = self.homepage_program("down")
        self.pages.update({up: page("Up Labs funds seed founders."), down: REFUSED})
        self.seed_ledger("up", "down")
        code, output = self.refresh("up", "down")
        self.assertEqual(code, 2)
        self.assertIn("unreachable\tdown\t[Errno 61] Connection refused", output)
        self.assertNotIn("unreachable\tup", output)
        written = json.loads((self.programs / "up.json").read_text())
        homepage = next(source for source in written["sources"] if source["id"] == "homepage")
        self.assertIn("Up Labs funds seed founders.", homepage["quote"])
        self.assertEqual(self.row("up"), {"lastAttemptAt": stamp(NOW), "lastSuccessAt": stamp(NOW)})
        self.assertEqual(self.row("down"), {"lastAttemptAt": stamp(NOW), "lastSuccessAt": stamp(EARLIER)})

    def test_a_bot_wall_homepage_is_not_reached(self) -> None:
        walled = self.homepage_program("walled")
        self.pages[walled] = BOT_WALL
        self.seed_ledger("walled")
        code, output = self.refresh("walled")
        self.assertEqual(code, 2)
        self.assertIn('unreachable\twalled\tThe page returned a bot check ("just a moment...")', output)
        self.assertEqual(self.row("walled"), {"lastAttemptAt": stamp(NOW), "lastSuccessAt": stamp(EARLIER)})

    def test_a_curated_program_is_not_reached_when_only_another_source_loads(self) -> None:
        home, apply = self.curated_program("acme")
        self.pages.update({home: HTTPError(home, 503, "Service Unavailable", None, None), apply: page("Applications are open")})  # type: ignore[arg-type]
        self.seed_ledger("acme")
        code, output = self.refresh("acme")
        self.assertEqual(code, 2)
        self.assertIn("unreachable\tacme\tHTTP 503", output)
        self.assertIn("current\tacme\tapply", output)
        self.assertEqual(self.row("acme"), {"lastAttemptAt": stamp(NOW), "lastSuccessAt": stamp(EARLIER)})

    def test_refresh_exits_0_when_every_homepage_is_read(self) -> None:
        up = self.homepage_program("up")
        home, apply = self.curated_program("acme")
        self.pages.update({up: page("Up Labs funds seed founders."), home: page("We back technical founders"), apply: page("Applications are open")})
        self.seed_ledger("up", "acme")
        code, output = self.refresh("up", "acme")
        self.assertEqual(code, 0)
        self.assertNotIn("unreachable", output)
        self.assertEqual(self.row("up")["lastSuccessAt"], stamp(NOW))
        self.assertEqual(self.row("acme")["lastSuccessAt"], stamp(NOW))

    def test_workers_are_clamped_between_1_and_8(self) -> None:
        up = self.homepage_program("up")
        self.pages[up] = page("Up Labs funds seed founders.")
        for requested, used in (("0", 1), ("-3", 1), ("50", 8)):
            with self.subTest(workers=requested):
                self.pools.clear()
                code, _ = self.refresh(f"--workers={requested}", "up")
                self.assertEqual(code, 0)
                self.assertEqual(self.pools, [used])


if __name__ == "__main__":
    unittest.main()
