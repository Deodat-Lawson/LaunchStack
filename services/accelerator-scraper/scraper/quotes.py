"""Re-check every stored quote; rebuild homepage records whose page has moved on."""

from __future__ import annotations

import json
from datetime import datetime
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlparse

from . import LOGO_REVIEW, OBSERVATIONS, PROGRAMS, iso
from .cadence import refresh_interval
from .logos import NONE_PATH, refresh_logo
from .net import Fetcher, unreachable
from .outcome import Outcome
from .parse import Page
from .records import _junk_narrative, _without, atomic_write, dump, is_homepage_record, load_program, narrative_from
from .render import render_gap_for
from .text import bot_wall, clip, collapse, mostly_quoted, needs_render, searchable, still_quoted


def read(fetcher: Fetcher, url: str, program: dict | None = None, now: datetime | None = None) -> tuple[str, Page]:
    response = fetcher.fetch(url)
    html = response.text()
    page = Page.read(response.url, html)
    if needs_render(html, page.visible()) or bot_wall(page.visible()):
        max_age = refresh_interval(program, now) if program is not None and now is not None else None
        rendered, gap = render_gap_for(fetcher, response.url, max_age=max_age, now=now)
        if rendered:
            rendered_page = Page.read(response.url, rendered)
            if not bot_wall(rendered_page.visible()) and len(rendered_page.visible()) >= len(page.visible()):
                return rendered, rendered_page
        page.render_gap = gap
    return html, page


def _strip_form(program: dict) -> bool:
    """Homepage records do not carry a Form. Curated records are left alone by the caller."""
    changed = False
    for cycle in program.get("cycles", []):
        if "form" in cycle:
            cycle.pop("form", None)
            changed = True
    return changed


def _page_key(url: str) -> tuple[str, str, str] | None:
    """Scheme, host, and path, ignoring case and a trailing slash."""
    parsed = urlparse((url or "").strip())
    if parsed.scheme not in {"http", "https"} or not parsed.netloc:
        return None
    return (parsed.scheme.lower(), parsed.netloc.lower(), parsed.path.rstrip("/"))


def _homepage_key(program: dict) -> tuple[str, str, str] | None:
    """The page whose read decides whether a curated Program was reached: the source at the
    Program's websiteUrl, else the source with id `homepage`, else the page its official mark was
    taken from (some curated records quote only an inner page)."""
    sources = program.get("sources") or []
    website = _page_key(program.get("websiteUrl") or "")
    if website is not None and any(_page_key(source["url"]) == website for source in sources):
        return website
    for wanted in ("homepage", "official-logo"):
        for source in sources:
            if source["id"] == wanted:
                return _page_key(source["url"])
    return None


def _failure_reason(error: Exception) -> str:
    """What the request itself said: the HTTP status, the connection error, or the robots refusal."""
    if isinstance(error, HTTPError):
        return f"HTTP {error.code}"
    if isinstance(error, URLError):
        return str(error.reason)
    return str(error) or type(error).__name__


def refresh_homepage(fetcher: Fetcher, outcome: Outcome, now: datetime, stamp: bool) -> None:
    """The Program is reached only when its homepage is fetched and reads as real content."""
    program = outcome.program
    source = next(item for item in program["sources"] if item["id"] == "homepage")
    if _strip_form(program):
        outcome.changed = True
    try:
        html, page = read(fetcher, source["url"], program, now)
    except Exception as error:
        status, detail = unreachable(error)
        outcome.note(status, f"{source['url']}\t{error}")
        outcome.observe("homepage", "inaccessible", now, detail)
        outcome.failure = _failure_reason(error)
        _replace_junk_narrative(outcome, None)
        return
    visible = page.visible()
    wall = bot_wall(visible)
    if wall:
        outcome.note("blocked", wall)
        outcome.observe("homepage", "inaccessible", now, wall + " The stored excerpt was kept.")
        outcome.failure = wall
        _replace_junk_narrative(outcome, page)
        refresh_logo(fetcher, outcome, html, page, now, stamp)
        return
    outcome.reached = True
    if mostly_quoted(source["quote"], searchable(visible, html)):
        outcome.note("current", source["url"])
        if stamp:
            source["checkedAt"] = iso(now)
            outcome.stamped = True
        _replace_junk_narrative(outcome, page)
    else:
        quote = clip(visible)
        source["quote"] = quote
        source["checkedAt"] = iso(now)
        program["description"], program["targetApplicants"] = narrative_from(page)
        outcome.changed = outcome.drift = True
        outcome.note("updated", f"{source['url']}\t{quote[:80]}")
    refresh_logo(fetcher, outcome, html, page, now, stamp)


def _replace_junk_narrative(outcome: Outcome, page: Page | None) -> None:
    program = outcome.program
    description = program.get("description", {}).get("text", "")
    target = program.get("targetApplicants", {}).get("text", "")
    if not _junk_narrative(description) and not _junk_narrative(target):
        return
    if page is None:
        from .records import MISSING_NARRATIVE

        blank = {"text": MISSING_NARRATIVE, "sourceIds": ["homepage"], "interpretation": True}
        program["description"], program["targetApplicants"] = dict(blank), dict(blank)
    else:
        program["description"], program["targetApplicants"] = narrative_from(page)
    outcome.changed = True


def recheck_curated(fetcher: Fetcher, outcome: Outcome, now: datetime, stamp: bool) -> None:
    """Hand-collected records are only re-checked; a missing quote is reported, never rewritten.
    The Program is reached only when its homepage (see _homepage_key) is read; other sources
    succeeding does not count."""
    home = _homepage_key(outcome.program)
    pages: dict[str, tuple[str, str | None] | Exception] = {}
    home_failure: str | None = None
    home_read = False
    for source in outcome.program["sources"]:
        url = source["url"]
        is_home = home is not None and _page_key(url) == home
        if url not in pages:
            try:
                html, page = read(fetcher, url, outcome.program, now)
                visible = page.visible()
                pages[url] = (searchable(visible, html), bot_wall(visible) if is_home else None)
            except Exception as error:
                pages[url] = error
        stored = pages[url]
        if isinstance(stored, Exception):
            status, detail = unreachable(stored)
            outcome.note(status, f"{source['id']}\t{stored}")
            outcome.observe(source["id"], "inaccessible", now, detail)
            if is_home:
                home_failure = home_failure or _failure_reason(stored)
            continue
        haystack, wall = stored
        if wall:
            outcome.note("blocked", f"{source['id']}\t{wall}")
            outcome.observe(source["id"], "inaccessible", now, wall + " The stored excerpt was kept.")
            home_failure = home_failure or wall
            continue
        home_read = home_read or is_home
        if still_quoted(source["quote"], haystack):
            outcome.note("current", source["id"])
            if stamp:
                source["checkedAt"] = iso(now)
                outcome.stamped = True
        else:
            outcome.drift = True
            outcome.note("stale", f"{source['id']}\t{collapse(source['quote'])[:80]}")
            outcome.observe(source["id"], "stale", now, "The stored excerpt is no longer on the page. It was not replaced.")
    if home_failure:
        outcome.failure = home_failure
    elif home_read:
        outcome.reached = True
    else:
        outcome.failure = "no source is the Program's homepage"


def scrape_program(program_id: str, fetcher: Fetcher, now: datetime, stamp: bool) -> Outcome:
    program = load_program(program_id)
    outcome = Outcome(program_id, program, PROGRAMS / f"{program_id}.json")
    if is_homepage_record(program):
        refresh_homepage(fetcher, outcome, now, stamp)
    else:
        recheck_curated(fetcher, outcome, now, stamp)
    return outcome


def commit(outcomes: list[Outcome]) -> None:
    for outcome in outcomes:
        if outcome.logo:
            target, png = outcome.logo
            target.parent.mkdir(parents=True, exist_ok=True)
            if not target.exists() or target.read_bytes() != png:
                atomic_write(target, png)
            old = outcome.old_logo
            # none.png is shared by every Program without a mark; replacing one Program's
            # placeholder must never delete it for the others.
            if old and old.exists() and old != target and old.name != Path(NONE_PATH).name:
                old.unlink()
        if not (outcome.changed or outcome.stamped):
            continue
        if outcome.path.exists():
            previous = json.loads(outcome.path.read_text())
            if previous == outcome.program:
                continue
            unchanged = _without(previous, ("checkedAt",)) == _without(outcome.program, ("checkedAt",))
            if unchanged and not outcome.stamped:
                continue
        atomic_write(outcome.path, dump(outcome.program))


def merge_report(path, outcomes: list[Outcome], items: list[dict], header: dict) -> None:
    """Replace the scraped Programs' rows in a report and keep every other Program's."""
    scraped = {outcome.program_id for outcome in outcomes}
    kept: list[dict] = []
    if path.exists():
        kept = [item for item in json.loads(path.read_text()).get("items", []) if item["programId"] not in scraped]
    merged = sorted(kept + items, key=lambda item: (item["programId"], item.get("evidenceId", "")))
    if not merged and not path.exists():
        return
    document = {**header, "items": merged}
    if path.exists() and _without(json.loads(path.read_text()), ("checkedAt",)) == _without(document, ("checkedAt",)):
        return
    atomic_write(path, json.dumps(document, indent=2, ensure_ascii=False) + "\n")


def record_observations(outcomes: list[Outcome], now: datetime) -> None:
    items = [item for outcome in outcomes for item in outcome.observations]
    merge_report(OBSERVATIONS, outcomes, items, {"checkedAt": iso(now)})


def record_logo_review(outcomes: list[Outcome], now: datetime) -> None:
    items = [
        {
            "programId": outcome.program_id,
            "storedUrl": outcome.suspect_logo,
            "checkedAt": iso(now),
            "detail": "The stored mark is a page image whose file name or alt text does not name the Program, so it may be a partner's or a portfolio company's logo. No header mark or site icon could replace it automatically.",
        }
        for outcome in outcomes
        if outcome.suspect_logo
    ]
    merge_report(LOGO_REVIEW, outcomes, items, {})
