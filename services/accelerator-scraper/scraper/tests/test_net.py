"""Robots policy, the on-disk cache, and response size limits. No network."""

import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest import mock

from scraper.cache import HttpCache
from scraper.net import Fetcher, robots_policy


class Robots(unittest.TestCase):
    def test_4xx_robots_allows_and_unreachable_robots_disallows(self) -> None:
        # RFC 9309 §2.3.1.3: 4xx means "unavailable" (no rules); §2.3.1.4: 5xx means "unreachable".
        self.assertEqual(robots_policy(404), "allow")
        self.assertEqual(robots_policy(401), "allow")
        self.assertEqual(robots_policy(403), "allow")
        self.assertEqual(robots_policy(429), "disallow")
        self.assertEqual(robots_policy(500), "disallow")
        self.assertEqual(robots_policy(None), "disallow")


class Cache(unittest.TestCase):
    def test_round_trip_keeps_the_body_and_validators(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            cache.store("https://acme.example/a", b"<p>Hello</p>", "text/html", '"abc"', "Tue, 15 Nov 1994 12:45:26 GMT", "https://acme.example/a")
            loaded = cache.load("https://acme.example/a")
            self.assertIsNotNone(loaded)
            assert loaded is not None
            self.assertEqual(loaded["body"], b"<p>Hello</p>")
            self.assertEqual(loaded["etag"], '"abc"')
            self.assertEqual(loaded["last_modified"], "Tue, 15 Nov 1994 12:45:26 GMT")
            self.assertIsNone(cache.load("https://acme.example/missing"))

    def test_a_body_that_does_not_match_its_metadata_is_a_miss(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/a"
            cache.store(url, b"<p>Old</p>", "text/html", '"v1"', None, url)
            # A kill between the two replaces of a later store: new body, old validators.
            cache.path_for(url).with_suffix(".body").write_bytes(b"<p>New, longer body</p>")
            self.assertIsNone(cache.load(url))

    def test_metadata_without_a_body_digest_is_a_miss(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/a"
            base = cache.path_for(url)
            base.parent.mkdir(parents=True)
            base.with_suffix(".body").write_bytes(b"<p>Hello</p>")
            base.with_suffix(".json").write_text('{"url": "https://acme.example/a", "etag": "\\"abc\\""}')
            self.assertIsNone(cache.load(url))


class FakeResponse:
    def __init__(self, body: bytes) -> None:
        self.body = body
        self.headers = {"Content-Type": "text/html", "ETag": '"v1"'}

    def read(self, limit: int) -> bytes:
        return self.body[:limit]

    def geturl(self) -> str:
        return "https://acme.example/big"

    def __enter__(self) -> "FakeResponse":
        return self

    def __exit__(self, *exc: object) -> None:
        return None


class SizeLimit(unittest.TestCase):
    def get(self, cache: HttpCache, body: bytes, max_bytes: int):
        fetcher = Fetcher(delay=0, cache=cache)
        with mock.patch("scraper.net.urlopen", return_value=FakeResponse(body)):
            return fetcher.get("https://acme.example/big", attempts=1, max_bytes=max_bytes)

    def test_a_body_that_fills_max_bytes_is_marked_truncated_and_not_cached(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            response = self.get(cache, b"0123456789", max_bytes=10)
            self.assertTrue(response.truncated)
            self.assertEqual(response.body, b"0123456789")
            self.assertIsNone(cache.load("https://acme.example/big"))

    def test_a_body_under_max_bytes_is_whole_and_cached(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            response = self.get(cache, b"012345678", max_bytes=10)
            self.assertFalse(response.truncated)
            loaded = cache.load("https://acme.example/big")
            assert loaded is not None
            self.assertEqual(loaded["body"], b"012345678")


if __name__ == "__main__":
    unittest.main()
