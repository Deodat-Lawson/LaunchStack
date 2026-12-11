"""Robots policy, the on-disk cache, and truncated responses. No network."""

import os
import stat
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch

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

    def test_metadata_that_does_not_match_the_body_is_a_miss(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/a"
            cache.store(url, b"<p>Hello</p>", "text/html", '"abc"', None, url)
            cache.path_for(url).with_suffix(".body").write_bytes(b"<p>Other</p>")
            self.assertIsNone(cache.load(url))

    def test_failure_syncing_new_metadata_preserves_the_previous_entry(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/a"
            cache.store(url, b"previous", "text/html", '"abc"', None, url)
            previous = cache.load(url)
            self.assertIsNotNone(previous)
            fsync = os.fsync
            synced_files = 0

            def fail_second_file(descriptor):
                nonlocal synced_files
                if stat.S_ISREG(os.fstat(descriptor).st_mode):
                    synced_files += 1
                    if synced_files == 2:
                        raise OSError("metadata write failed")
                fsync(descriptor)

            with patch("scraper.records.os.fsync", side_effect=fail_second_file):
                with self.assertRaisesRegex(OSError, "metadata write failed"):
                    cache.store(url, b"replacement", "text/html", '"new"', None, url)
            self.assertEqual(cache.load(url), previous)
            self.assertEqual(sorted(path.suffix for path in cache.path_for(url).parent.iterdir()), [".body", ".json"])

    def test_corrupt_or_unreadable_metadata_is_a_miss(self) -> None:
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            url = "https://acme.example/a"
            cache.store(url, b"cached", "text/html", None, None, url)
            meta = cache.path_for(url).with_suffix(".json")
            for corrupt in (b"{", b"[]", b"\xff"):
                with self.subTest(corrupt=corrupt):
                    meta.write_bytes(corrupt)
                    self.assertIsNone(cache.load(url))
            meta.unlink()
            meta.mkdir()
            self.assertIsNone(cache.load(url))


class TruncatedBody(unittest.TestCase):
    def test_a_body_that_fills_max_bytes_is_returned_truncated_and_not_cached(self) -> None:
        class Page:
            def __init__(self, body: bytes) -> None:
                self.body = body
                self.headers = {"Content-Type": "text/html"}

            def read(self, amount: int) -> bytes:
                return self.body[:amount]

            def geturl(self) -> str:
                return "https://acme.example/big"

            def __enter__(self) -> "Page":
                return self

            def __exit__(self, *args: object) -> bool:
                return False

        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            fetcher = Fetcher(delay=0, cache=cache)
            with patch("scraper.net.urlopen", return_value=Page(b"abcd")):
                response = fetcher.get("https://acme.example/big", max_bytes=4)
            self.assertTrue(response.truncated)
            self.assertEqual(response.body, b"abcd")
            self.assertIsNone(cache.load("https://acme.example/big"))


if __name__ == "__main__":
    unittest.main()
