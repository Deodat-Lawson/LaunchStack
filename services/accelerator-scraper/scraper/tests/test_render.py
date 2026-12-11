"""Rendered pages are reused only while they are younger than the refresh interval. No network."""

from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scraper.cache import HttpCache
from scraper.render import rendered_html

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)


class RenderedAge(unittest.TestCase):
    def test_a_fresh_render_is_reused_and_an_older_one_is_rendered_again(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            calls: list[str] = []

            def render(url: str) -> tuple[str, None]:
                calls.append(url)
                return f"<p>{len(calls)}</p>", None

            with patch("scraper.render._render", side_effect=render):
                first, gap = rendered_html("https://acme.example/", cache, max_age=timedelta(days=7), now=NOW)
                second, _gap = rendered_html("https://acme.example/", cache, max_age=timedelta(days=7), now=NOW)
                third, _gap = rendered_html(
                    "https://acme.example/",
                    cache,
                    max_age=timedelta(days=7),
                    now=NOW + timedelta(days=7),
                )
            self.assertEqual(gap, None)
            self.assertEqual(first, "<p>1</p>")
            self.assertEqual(second, "<p>1</p>")
            self.assertEqual(third, "<p>2</p>")
            self.assertEqual(len(calls), 2)


if __name__ == "__main__":
    unittest.main()
