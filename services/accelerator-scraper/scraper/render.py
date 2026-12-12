"""Headless render, used only when static HTML has too little visible text.

Playwright is optional. If it is not installed the caller records that and keeps going.
Rendered HTML is cached on disk and reused until the refresh cadence (with one hour of
schedule slack) says it is due. Without a refresh interval, it is reused for ten minutes.
"""

from __future__ import annotations

import threading
from datetime import datetime, timedelta, timezone

from . import USER_AGENT, iso
from .cache import HttpCache
from .net import Fetcher, ensure_public

_LOCK = threading.Lock()
_MISSING: bool | None = None


def rendered_html(
    url: str,
    cache: HttpCache,
    max_age: timedelta | None = None,
    now: datetime | None = None,
) -> tuple[str | None, str | None]:
    """Return (html, gap). gap is playwright_missing or render_failed when html is None.

    A render without a renderedAt timestamp is never reused.
    """
    moment = now or datetime.now(timezone.utc).replace(microsecond=0)
    cached = cache.load(url, rendered=True)
    if cached and _rendered_fresh(cached, max_age, moment):
        return cached["body"].decode("utf-8", "replace"), None
    html, gap = _render(url)
    if html:
        cache.store(
            url,
            html.encode("utf-8"),
            "text/html; charset=utf-8",
            None,
            None,
            url,
            rendered=True,
            rendered_at=iso(moment),
        )
    return html, gap


def _guard_route(route):
    """Abort anything that is not http(s) to a public host. The same rule as Fetcher.get."""
    try:
        ensure_public(route.request.url)
    except Exception:
        route.abort()
        return
    route.continue_()


def _install_guard(page):
    page.route("**/*", _guard_route)


def _rendered_fresh(cached: dict, max_age: timedelta | None, now: datetime) -> bool:
    stamp = cached.get("renderedAt")
    if not stamp:
        return False
    age = now - datetime.fromisoformat(stamp.replace("Z", "+00:00"))
    freshness = timedelta(minutes=10) if max_age is None else max(timedelta(0), max_age - timedelta(hours=1))
    return age < freshness


def _render(url: str) -> tuple[str | None, str | None]:
    global _MISSING
    if _MISSING:
        return None, "playwright_missing"
    try:
        from playwright.sync_api import sync_playwright
    except ImportError:
        _MISSING = True
        return None, "playwright_missing"
    try:
        with _LOCK:
            with sync_playwright() as playwright:
                browser = playwright.chromium.launch(headless=True)
                try:
                    page = browser.new_page()
                    _install_guard(page)
                    page.goto(url, wait_until="domcontentloaded", timeout=20000)
                    page.wait_for_timeout(400)
                    return page.content(), None
                finally:
                    browser.close()
    except Exception:
        return None, "render_failed"


def browser_fetch(url: str) -> tuple[str, bytes, str]:
    """GET one URL through headless Chromium with TLS verification on, as LaunchStack's crawler.
    Returns (final URL, body, content type); an HTTP error status raises HTTPError."""
    from urllib.error import HTTPError

    try:
        from playwright.sync_api import sync_playwright
    except ImportError as error:
        raise RuntimeError("certificate chain incomplete and Playwright is not installed") from error
    with _LOCK:
        with sync_playwright() as playwright:
            browser = playwright.chromium.launch(headless=True)
            try:
                page = browser.new_page(user_agent=USER_AGENT)
                _install_guard(page)
                response = page.goto(url, wait_until="domcontentloaded", timeout=25000)
                if response is None:
                    raise RuntimeError("no response")
                if response.status >= 400:
                    raise HTTPError(url, response.status, response.status_text, None, None)  # type: ignore[arg-type]
                return page.url, response.body(), response.headers.get("content-type", "")
            finally:
                browser.close()


def render_gap_for(
    fetcher: Fetcher,
    url: str,
    max_age: timedelta | None = None,
    now: datetime | None = None,
) -> tuple[str | None, str | None]:
    return rendered_html(url, fetcher.cache, max_age=max_age, now=now)
