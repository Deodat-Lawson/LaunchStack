"""Reuse of rendered pages. No browser: the renderer is faked."""

import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from scraper import iso
from scraper.cache import HttpCache
from scraper.render import rendered_html

URL = "https://acme.example/apply"


class RenderedPages(unittest.TestCase):
    def setUp(self) -> None:
        folder = TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        self.cache = HttpCache(Path(folder.name))
        self.now = datetime.now(timezone.utc).replace(microsecond=0)
        self.renders = 0

        def render(url: str):
            self.renders += 1
            return "<p>Applications close 15 March.</p>", None

        patch = mock.patch("scraper.render._render", side_effect=render)
        patch.start()
        self.addCleanup(patch.stop)

    def store(self, age: timedelta) -> None:
        html = b"<p>Applications close 15 January.</p>"
        self.cache.store(URL, html, "text/html; charset=utf-8", None, None, URL, rendered=True, rendered_at=iso(self.now - age))

    def test_a_render_older_than_the_interval_is_rendered_again(self) -> None:
        self.store(timedelta(days=8))
        html, gap = rendered_html(URL, self.cache, since=self.now - timedelta(days=7))
        self.assertEqual((html, gap, self.renders), ("<p>Applications close 15 March.</p>", None, 1))
        # The new render is stored with its time and is reused by the next read.
        self.assertEqual(rendered_html(URL, self.cache, since=self.now - timedelta(days=7))[0], html)
        self.assertEqual(self.renders, 1)

    def test_a_fresh_render_is_reused_without_rendering(self) -> None:
        self.store(timedelta(days=2))
        html, gap = rendered_html(URL, self.cache, since=self.now - timedelta(days=7))
        self.assertEqual((html, gap, self.renders), ("<p>Applications close 15 January.</p>", None, 0))

    def test_a_render_without_a_time_is_rendered_again(self) -> None:
        self.cache.store(URL, b"<p>old</p>", "text/html; charset=utf-8", None, None, URL, rendered=True)
        rendered_html(URL, self.cache, since=self.now - timedelta(days=30))
        self.assertEqual(self.renders, 1)


if __name__ == "__main__":
    unittest.main()
