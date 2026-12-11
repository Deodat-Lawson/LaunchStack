"""Render cache freshness with and without a refresh interval. No network."""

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
    def test_a_daily_refresh_reuses_a_recent_render_but_renders_again_within_cadence_slack(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/"
            interval = timedelta(days=1)
            with patch("scraper.render._render", side_effect=[("<p>1</p>", None), ("<p>2</p>", None)]):
                first = rendered_html(url, cache, max_age=interval, now=NOW)
                recent = rendered_html(url, cache, max_age=interval, now=NOW + timedelta(hours=1))
                due = rendered_html(url, cache, max_age=interval, now=NOW + timedelta(hours=23, minutes=30))

        self.assertEqual(first, ("<p>1</p>", None))
        self.assertEqual(recent, first)
        self.assertEqual(due, ("<p>2</p>", None))

    def test_without_a_refresh_interval_only_a_recent_render_is_reused(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/"
            with patch("scraper.render._render", side_effect=[("<p>1</p>", None), ("<p>2</p>", None)]):
                first = rendered_html(url, cache, now=NOW)
                recent = rendered_html(url, cache, now=NOW + timedelta(minutes=5))
                stale = rendered_html(url, cache, now=NOW + timedelta(minutes=20))

        self.assertEqual(first, ("<p>1</p>", None))
        self.assertEqual(recent, first)
        self.assertEqual(stale, ("<p>2</p>", None))

    def test_an_interval_shorter_than_the_slack_does_not_reuse_even_a_brand_new_render(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/"
            with patch("scraper.render._render", side_effect=[("<p>1</p>", None), ("<p>2</p>", None)]):
                first = rendered_html(url, cache, max_age=timedelta(minutes=30), now=NOW)
                second = rendered_html(url, cache, max_age=timedelta(minutes=30), now=NOW)

        self.assertEqual(first, ("<p>1</p>", None))
        self.assertEqual(second, ("<p>2</p>", None))


if __name__ == "__main__":
    unittest.main()
