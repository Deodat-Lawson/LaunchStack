"""Program records on disk: loading, recognising homepage records, and writing without churn."""

from __future__ import annotations

import json
import os
import re
import stat
from contextlib import contextmanager
from datetime import datetime
from pathlib import Path
from typing import Iterator
from uuid import uuid4

from . import PROGRAMS, iso

ID_PATTERN = re.compile(r"^[a-z0-9][a-z0-9-]{0,63}$")


def dump(record: object) -> str:
    return json.dumps(record, indent=2, ensure_ascii=False) + "\n"


@contextmanager
def staged_write(path: Path, data: str | bytes) -> Iterator[Path]:
    """Write and sync a sibling temp file; discard it if the caller doesn't replace the target."""
    path.parent.mkdir(parents=True, exist_ok=True)
    try:
        mode = stat.S_IMODE(path.stat().st_mode)
    except FileNotFoundError:
        mode = None

    temporary = path.with_name(f".{path.name}.{uuid4().hex}.tmp")
    flags = os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0)
    # Let the kernel apply the umask, without changing it in this multithreaded process.
    descriptor = os.open(temporary, flags, 0o666 if mode is None else 0o600)
    try:
        try:
            with os.fdopen(descriptor, "wb", closefd=False) as handle:
                handle.write(data.encode("utf-8") if isinstance(data, str) else data)
                handle.flush()
                if mode is not None:
                    temporary.chmod(mode)
                os.fsync(descriptor)
        finally:
            os.close(descriptor)
        yield temporary
    finally:
        temporary.unlink(missing_ok=True)


def replace_staged(temporary: Path, path: Path) -> None:
    """Publish a staged file and sync its directory where supported."""
    os.replace(temporary, path)
    try:
        descriptor = os.open(path.parent, os.O_RDONLY)
        try:
            os.fsync(descriptor)
        finally:
            os.close(descriptor)
    except OSError:
        # Some platforms, including Windows, do not support syncing directories.
        pass


def atomic_write(path: Path, data: str | bytes) -> None:
    """Replace path in one step. A failure before the replace leaves the previous file in place."""
    with staged_write(path, data) as temporary:
        replace_staged(temporary, path)


def _without(value: object, ignore: tuple[str, ...]) -> object:
    """Drop timestamp fields at every level so a warm rerun does not rewrite files."""
    if isinstance(value, dict):
        return {key: _without(item, ignore) for key, item in value.items() if key not in ignore}
    if isinstance(value, list):
        return [_without(item, ignore) for item in value]
    return value


def write_if_changed(path: Path, record: dict, ignore: tuple[str, ...] = ("checkedAt", "lastAttemptAt", "lastSuccessAt", "harvestedAt")) -> bool:
    """Write only when something other than the ignored fields changed, so git stays quiet."""
    if path.exists() and _without(json.loads(path.read_text()), ignore) == _without(record, ignore):
        return False
    atomic_write(path, dump(record))
    return True


def program_ids(requested: list[str] | None = None) -> list[str]:
    if requested:
        missing = [program_id for program_id in requested if not (PROGRAMS / f"{program_id}.json").exists()]
        if missing:
            raise SystemExit(f"No Program file for: {', '.join(missing)}")
        return list(requested)
    ids = sorted(path.stem for path in PROGRAMS.glob("*.json"))
    if not ids:
        raise SystemExit(f"No Program files in {PROGRAMS}")
    return ids


def load_program(program_id: str) -> dict:
    path = PROGRAMS / f"{program_id}.json"
    program = json.loads(path.read_text())
    if program.get("id") != program_id:
        raise SystemExit(f"{path} id does not match the filename")
    return program


def is_homepage_record(program: dict) -> bool:
    """Records this tool owns: one homepage quote, one logo source, one empty public-page cycle."""
    ids = sorted(source["id"] for source in program["sources"])
    cycles = program["cycles"]
    return (
        ids == ["homepage", "official-logo"]
        and len(cycles) == 1
        and cycles[0]["id"] == "public-page"
        and not cycles[0].get("form", {}).get("fields")
    )


MISSING_NARRATIVE = "Not published on the official page."
_WHO = re.compile(r"\b(?:founders?|start-?ups?|entrepreneurs?|teams?)\b", re.I)


def narrative_from(page: object) -> tuple[dict, dict]:
    """A real description from the meta description or the first substantive paragraphs.

    Navigation, script boilerplate, and browser warnings are not a narrative. When the page
    does not publish one, both fields say so instead of inventing a summary.
    """
    meta = getattr(page, "meta_description", "") or ""
    paragraphs = [item for item in getattr(page, "paragraphs", []) if not _junk_narrative(item)]
    description_text = meta if len(meta) >= 40 and not _junk_narrative(meta) else (paragraphs[0] if paragraphs else "")
    who = next((item for item in paragraphs if _WHO.search(item)), "")
    if not description_text or _junk_narrative(description_text):
        description_text = MISSING_NARRATIVE
    if not who or _junk_narrative(who):
        who = MISSING_NARRATIVE
    return (
        {"text": description_text[:1200], "sourceIds": ["homepage"], "interpretation": True},
        {"text": who[:1200], "sourceIds": ["homepage"], "interpretation": True},
    )


def _junk_narrative(text: str) -> bool:
    lowered = text.lower()
    return (
        "generated by fixtures/accelerators/scrape.py" in lowered
        or "does not add a deadline" in lowered
        or "you are using an unsupported browser" in lowered
        or lowered.startswith("skip to ")
    )


def narratives(quote: str, now: datetime) -> tuple[dict, dict]:
    """Kept for callers that only have a quote. Prefer narrative_from when the page was read."""
    del now
    text = quote.strip()
    if not text or _junk_narrative(text):
        text = MISSING_NARRATIVE
    record = {"text": text[:1200], "sourceIds": ["homepage"], "interpretation": True}
    return record, dict(record)


def skeleton(program_id: str, name: str, url: str, apply_url: str, now: datetime) -> dict:
    stamp = iso(now)
    return {
        "schemaVersion": 2,
        "id": program_id,
        "name": name,
        "logo": {"path": f"/accelerators/logos/{program_id}.png", "sourceId": "official-logo"},
        "websiteUrl": url,
        "applyUrl": apply_url,
        "description": {"text": "Not collected yet.", "sourceIds": ["homepage"], "interpretation": True},
        "targetApplicants": {"text": "Not collected yet.", "sourceIds": ["homepage"], "interpretation": True},
        "sources": [
            {"id": "official-logo", "url": url, "title": f"{name} — official mark on the retrieved page", "quote": "", "checkedAt": stamp},
            {"id": "homepage", "url": url, "title": f"{name} — visible page text", "quote": "", "checkedAt": stamp},
        ],
        "cycles": [
            {
                "id": "public-page",
                "label": "Public page",
                "deadlineAt": None,
                "deadlineTimezone": None,
                "rolling": False,
                "sourceIds": ["homepage"],

            }
        ],
    }
