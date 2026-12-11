"""Robots policy, the on-disk cache, truncated responses, and public-only fetches. No network."""

import os
import socket
import stat
import unittest
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.error import URLError
from urllib.request import Request

from scraper.cache import HttpCache
from scraper.net import Fetcher, PublicRedirectHandler, robots_policy

PUBLIC = [(socket.AF_INET, socket.SOCK_STREAM, 6, "", ("1.1.1.1", 443))]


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
            with patch("scraper.net.socket.getaddrinfo", return_value=PUBLIC):
                with patch.object(fetcher.opener, "open", return_value=Page(b"abcd")):
                    response = fetcher.get("https://acme.example/big", max_bytes=4)
            self.assertTrue(response.truncated)
            self.assertEqual(response.body, b"abcd")
            self.assertIsNone(cache.load("https://acme.example/big"))


class _Body:
    def __init__(self, body, url, headers=None):
        self.body = body
        self.headers = headers if headers is not None else {"Content-Type": "text/html"}
        self._url = url

    def read(self, amount):
        return self.body[:amount]

    def geturl(self):
        return self._url

    def __enter__(self):
        return self

    def __exit__(self, *args):
        return False


class _Closed:
    def read(self, amount=-1):
        return b""

    def close(self):
        return None


class PublicEgress(unittest.TestCase):
    def test_a_redirect_to_loopback_or_metadata_is_refused(self):
        handler = PublicRedirectHandler()
        request = Request("http://public.example/start")
        for target in ("http://127.0.0.1/secret", "http://169.254.169.254/latest/meta-data"):
            with self.subTest(target=target):
                with self.assertRaises(URLError) as caught:
                    handler.http_error_302(request, _Closed(), 302, "Found", {"location": target})
                self.assertEqual(caught.exception.reason, "blocked: private address")
        with TemporaryDirectory() as folder:
            fetcher = Fetcher(delay=0, cache=HttpCache(Path(folder)))
        self.assertTrue(any(isinstance(item, PublicRedirectHandler) for item in fetcher.opener.handlers))

    def test_a_file_url_is_refused(self):
        with TemporaryDirectory() as folder:
            fetcher = Fetcher(delay=0, cache=HttpCache(Path(folder)))
            with patch.object(fetcher.opener, "open", side_effect=AssertionError("file URL was opened")):
                with self.assertRaises(URLError) as caught:
                    fetcher.get("file:///etc/passwd", attempts=1)
        self.assertEqual(caught.exception.reason, "blocked: unsupported scheme")

    def test_a_public_host_is_fetched_when_dns_says_so(self):
        seen = []

        def dns(host, port, *args, **kwargs):
            seen.append(host)
            return PUBLIC

        url = "https://public.example/program"
        with TemporaryDirectory() as folder:
            fetcher = Fetcher(delay=0, cache=HttpCache(Path(folder)))
            with patch("scraper.net.socket.getaddrinfo", side_effect=dns):
                with patch.object(fetcher.opener, "open", return_value=_Body(b"<p>Hello</p>", url)):
                    response = fetcher.get(url, attempts=1)
        self.assertEqual(seen, ["public.example"])
        self.assertEqual(response.body, b"<p>Hello</p>")

    def test_an_ipv4_mapped_private_address_is_refused_and_a_mapped_public_one_is_fetched(self):
        url = "https://public.example/program"

        def mapped(address):
            return [(socket.AF_INET6, socket.SOCK_STREAM, 6, "", (address, 443, 0, 0))]

        with TemporaryDirectory() as folder:
            fetcher = Fetcher(delay=0, cache=HttpCache(Path(folder)))
            with patch("scraper.net.socket.getaddrinfo", return_value=mapped("::ffff:127.0.0.1")):
                with self.assertRaises(URLError) as caught:
                    fetcher.get(url, attempts=1)
            self.assertEqual(caught.exception.reason, "blocked: private address")
            with patch("scraper.net.socket.getaddrinfo", return_value=mapped("::ffff:169.254.169.254")):
                with self.assertRaises(URLError) as caught:
                    fetcher.get(url, attempts=1)
            self.assertEqual(caught.exception.reason, "blocked: private address")
            with patch("scraper.net.socket.getaddrinfo", return_value=mapped("::ffff:100.64.0.1")):
                with self.assertRaises(URLError) as caught:
                    fetcher.get(url, attempts=1)
            self.assertEqual(caught.exception.reason, "blocked: private address")
            with patch("scraper.net.socket.getaddrinfo", return_value=mapped("::ffff:1.1.1.1")):
                with patch.object(fetcher.opener, "open", return_value=_Body(b"ok", url)):
                    response = fetcher.get(url, attempts=1)
        self.assertEqual(response.body, b"ok")


class RevalidatedBody(unittest.TestCase):
    def test_a_changed_body_with_the_same_visible_text_is_stored(self):
        from scraper.parse import Page

        url = "https://public.example/apply"
        old = b'<html><body><a href="/old-apply">Apply</a><script nonce="one">var n=1</script></body></html>'
        new = b'<html><body><a href="/new-apply">Apply</a><script nonce="two">var n=2</script></body></html>'
        self.assertNotEqual(old, new)
        self.assertEqual(Page.read(url, old.decode()).visible(), Page.read(url, new.decode()).visible())
        with TemporaryDirectory() as folder:
            cache = HttpCache(Path(folder))
            cache.store(url, old, "text/html", '"old"', None, url)
            fetcher = Fetcher(delay=0, cache=cache)
            headers = {"Content-Type": "text/html", "ETag": '"new"'}
            with patch("scraper.net.socket.getaddrinfo", return_value=PUBLIC):
                with patch.object(fetcher.opener, "open", return_value=_Body(new, url, headers)):
                    response = fetcher.get(url, attempts=1)
            self.assertEqual(response.body, new)
            stored = cache.load(url)
            self.assertIsNotNone(stored)
            assert stored is not None
            self.assertEqual(stored["body"], new)
            self.assertEqual(stored["etag"], '"new"')


if __name__ == "__main__":
    unittest.main()
