"""Render cache freshness with and without a refresh interval. No network."""

from __future__ import annotations

import socket
import sys
import types
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scraper.cache import HttpCache
from scraper.render import _guard_route, rendered_html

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


class _Route:
    def __init__(self, url: str) -> None:
        self.request = types.SimpleNamespace(url=url)
        self.action: str | None = None

    def abort(self) -> None:
        self.action = "abort"

    def continue_(self) -> None:
        self.action = "continue"


class BrowserGuard(unittest.TestCase):
    def test_private_and_non_http_requests_are_aborted(self) -> None:
        real = socket.getaddrinfo

        def dns(host, port, *args, **kwargs):
            if host == "cdn.example":
                return [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.1", port or 443))]
            return real(host, port, *args, **kwargs)

        cases = (
            ("http://127.0.0.1/secret", "abort"),
            ("http://169.254.169.254/latest/meta-data", "abort"),
            ("file:///etc/passwd", "abort"),
            ("https://cdn.example/app.js", "continue"),
        )
        with patch("scraper.net.socket.getaddrinfo", side_effect=dns):
            for url, action in cases:
                with self.subTest(url=url):
                    route = _Route(url)
                    _guard_route(route)
                    self.assertEqual(route.action, action)

    def test_render_and_browser_fetch_guard_every_request(self) -> None:
        import scraper.render as render

        installed: list[str] = []

        class Page:
            url = "https://acme.example/"

            def route(self, pattern, handler):
                installed.append(pattern)
                self.handler = handler

            def goto(self, url, **kwargs):
                class Response:
                    status = 200
                    status_text = "OK"
                    headers = {"content-type": "text/html"}

                    def body(self):
                        return b"<p>ok</p>"

                return Response()

            def wait_for_timeout(self, ms):
                return None

            def content(self):
                return "<p>ok</p>"

        class Browser:
            def new_page(self, **kwargs):
                return Page()

            def close(self):
                return None

        class Chromium:
            def launch(self, **kwargs):
                return Browser()

        class Manager:
            chromium = Chromium()

            def __enter__(self):
                return self

            def __exit__(self, *args):
                return False

        def sync_playwright():
            return Manager()

        package = types.ModuleType("playwright")
        package.__path__ = []
        sync_api = types.ModuleType("playwright.sync_api")
        sync_api.sync_playwright = sync_playwright
        package.sync_api = sync_api
        previous = render._MISSING
        render._MISSING = None
        try:
            with patch.dict(sys.modules, {"playwright": package, "playwright.sync_api": sync_api}):
                html, gap = render._render("https://acme.example/")
                final, body, content_type = render.browser_fetch("https://acme.example/")
        finally:
            render._MISSING = previous
        self.assertEqual((html, gap), ("<p>ok</p>", None))
        self.assertEqual(final, "https://acme.example/")
        self.assertEqual(body, b"<p>ok</p>")
        self.assertEqual(content_type, "text/html")
        self.assertEqual(installed, ["**/*", "**/*"])


if __name__ == "__main__":
    unittest.main()
