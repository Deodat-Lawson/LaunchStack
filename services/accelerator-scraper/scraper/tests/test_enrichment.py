"""Sitemap scope and a bot-wall homepage. No network."""

from __future__ import annotations

import json
import unittest
from datetime import datetime, timezone
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

from scraper.enrichment import _sitemap_candidates, enrich, save
from scraper.parse import Page
from scraper.records import skeleton
from scraper.text import bot_wall

NOW = datetime(2026, 12, 7, 12, 0, tzinfo=timezone.utc)
SEEDS = ["https://acme.example/", "https://acme.example/apply"]


class _Text:
    def __init__(self, body: str) -> None:
        self.body = body

    def text(self) -> str:
        return self.body


class SitemapScope(unittest.TestCase):
    def test_off_site_and_non_http_sitemaps_are_not_fetched(self) -> None:
        pages = {
            "https://acme.example/robots.txt": (
                "User-agent: *\n"
                "Sitemap: https://evil.example/sitemap.xml\n"
                "Sitemap: file:///tmp/secret.xml\n"
                "Sitemap: https://acme.example/sitemap.xml\n"
            ),
            "https://acme.example/sitemap.xml": (
                "<sitemapindex>"
                "<sitemap><loc>https://evil.example/a.xml</loc></sitemap>"
                "<sitemap><loc>https://acme.example/pages.xml</loc></sitemap>"
                "<sitemap><loc>file:///tmp/b.xml</loc></sitemap>"
                "</sitemapindex>"
            ),
            "https://acme.example/pages.xml": (
                "<urlset>"
                "<url><loc>https://acme.example/apply</loc></url>"
                "<url><loc>https://evil.example/apply</loc></url>"
                "<url><loc>javascript:alert(1)</loc></url>"
                "</urlset>"
            ),
        }

        class Recording:
            def __init__(self) -> None:
                self.seen: list[str] = []

            def get(self, url: str, attempts: int = 1) -> _Text:
                self.seen.append(url)
                return _Text(pages[url])

            def fetch(self, url: str, attempts: int = 1, max_bytes: int = 2_000_000) -> _Text:
                self.seen.append(url)
                if url not in pages:
                    raise OSError(url)
                return _Text(pages[url])

        fetcher = Recording()
        found = _sitemap_candidates(fetcher, "https://acme.example", SEEDS)
        self.assertEqual(found, [("https://acme.example/apply", "application")])
        self.assertNotIn("https://evil.example/sitemap.xml", fetcher.seen)
        self.assertNotIn("https://evil.example/a.xml", fetcher.seen)
        self.assertNotIn("file:///tmp/secret.xml", fetcher.seen)
        self.assertNotIn("file:///tmp/b.xml", fetcher.seen)
        self.assertIn("https://acme.example/pages.xml", fetcher.seen)


class BotWall(unittest.TestCase):
    def test_a_bot_wall_homepage_leaves_saved_checks_unchanged(self) -> None:
        program = skeleton(
            "acme-labs",
            "Acme Labs",
            "https://acme.example/",
            "https://acme.example/apply",
            NOW,
        )
        wall = "Just a moment... " + ("x" * 400)
        html = f"<html><body><p>{wall}</p></body></html>"
        page = Page.read(program["websiteUrl"], html)
        self.assertIsNotNone(bot_wall(page.visible()))

        class DeadFetcher:
            def get(self, *args, **kwargs):
                raise AssertionError("a bot wall must not be crawled")

            def fetch(self, *args, **kwargs):
                raise AssertionError("a bot wall must not be crawled")

        with TemporaryDirectory() as folder:
            checks = Path(folder) / "checks"
            checks.mkdir()
            path = checks / "acme-labs.json"
            previous = json.dumps({"programId": "acme-labs", "evidence": [{"id": "kept"}]}, indent=2) + "\n"
            path.write_text(previous)
            with patch("scraper.enrichment.CHECKS", checks), patch("scraper.enrichment.read", return_value=(html, page)):
                result, discovery = enrich(program, DeadFetcher(), NOW)
                written = save(program["id"], result, discovery)
            self.assertIsNone(result)
            self.assertEqual(written, [])
            self.assertEqual(path.read_text(), previous)


if __name__ == "__main__":
    unittest.main()
