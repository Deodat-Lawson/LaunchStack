"""`refresh` exit codes. No network: the fetcher is faked and data lives in a temp directory."""

import contextlib
import io
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest import mock
from urllib.error import HTTPError, URLError

from scraper import cadence, cli, logos, quotes, records
from scraper.cache import HttpCache
from scraper.net import Response
from scraper.records import dump, skeleton

PAGE = (
    "<html><head><title>{name}</title></head><body><main><h1>{name}</h1>"
    "<p>{name} runs a twelve-week accelerator for early-stage founders building software companies. "
    "Each cohort receives mentorship, office hours with operators, and an investment on standard terms. "
    "Applications for the spring cohort are reviewed on a rolling basis.</p></main></body></html>"
)


class FakeFetcher:
    """Serves a page for each host in `up`; every other host refuses the connection."""

    def __init__(self, cache: HttpCache, up: set[str]) -> None:
        self.cache = cache
        self.up = up

    def fetch(self, url: str, attempts: int = 3, max_bytes: int = 0) -> Response:
        host = url.split("/")[2]
        if host not in self.up:
            raise URLError("[Errno 61] Connection refused")
        if url == f"https://{host}/":
            name = host.split(".")[0].title()
            return Response(url, PAGE.format(name=name).encode(), "text/html; charset=utf-8")
        raise HTTPError(url, 404, "Not Found", None, None)  # type: ignore[arg-type]


class Refresh(unittest.TestCase):
    def setUp(self) -> None:
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.root = Path(folder.name)
        self.programs = self.root / "programs"
        self.programs.mkdir()
        intelligence = self.root / "intelligence"
        for patch in (
            mock.patch.object(records, "PROGRAMS", self.programs),
            mock.patch.object(quotes, "PROGRAMS", self.programs),
            mock.patch.object(quotes, "OBSERVATIONS", intelligence / "refresh-observations.json"),
            mock.patch.object(quotes, "LOGO_REVIEW", intelligence / "logo-review.json"),
            mock.patch.object(logos, "LOGOS", self.root / "logos"),
            mock.patch.object(cadence, "CHECKS", self.root / "checks"),
            mock.patch.object(cadence, "LEDGER", intelligence / "check-ledger.json"),
            mock.patch.object(cli, "derive_tags", lambda now: (0, 0)),
        ):
            patch.start()
            self.addCleanup(patch.stop)
        moment = datetime(2026, 12, 1, tzinfo=timezone.utc)
        for program_id in ("alpha", "beta"):
            url = f"https://{program_id}.example/"
            (self.programs / f"{program_id}.json").write_text(dump(skeleton(program_id, program_id.title(), url, url, moment)))

    def run_refresh(self, up: set[str]) -> tuple[int, str]:
        fetcher = FakeFetcher(HttpCache(self.root / "cache"), up)
        output = io.StringIO()
        with mock.patch.object(cli, "Fetcher", lambda: fetcher), contextlib.redirect_stdout(output):
            code = cli.main(["refresh", "--no-enrich", "alpha", "beta"])
        return code, output.getvalue()

    def homepage_quote(self, program_id: str) -> str:
        record = json.loads((self.programs / f"{program_id}.json").read_text())
        return next(source["quote"] for source in record["sources"] if source["id"] == "homepage")

    def test_an_unreachable_program_exits_2_after_the_reachable_one_is_written(self) -> None:
        code, output = self.run_refresh({"alpha.example"})
        self.assertEqual(code, 2)
        lines = [line.split("\t") for line in output.splitlines() if line.startswith("unreachable\t")]
        self.assertEqual([line[1] for line in lines], ["beta"])
        self.assertIn("Connection refused", lines[0][2])
        self.assertIn("twelve-week accelerator", self.homepage_quote("alpha"))
        self.assertEqual(self.homepage_quote("beta"), "")
        ledger = cadence.load_ledger()
        self.assertIn("lastSuccessAt", ledger["alpha"])
        self.assertNotIn("lastSuccessAt", ledger["beta"])

    def test_every_program_reached_exits_0(self) -> None:
        code, output = self.run_refresh({"alpha.example", "beta.example"})
        self.assertEqual(code, 0)
        self.assertNotIn("unreachable\t", output)
        self.assertIn("twelve-week accelerator", self.homepage_quote("beta"))


class Workers(unittest.TestCase):
    def test_workers_are_clamped_to_one_through_eight(self) -> None:
        self.assertEqual([cli.worker_count(value) for value in ("-3", "0", "1", "5", "8", "64")], [1, 1, 1, 5, 8, 8])


if __name__ == "__main__":
    unittest.main()
