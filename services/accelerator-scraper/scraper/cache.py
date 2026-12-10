"""On-disk HTTP cache. Conditional requests use ETag and Last-Modified.

A warm cache keeps reruns cheap. When a revalidated body has the same visible
text as the stored body, the stored body is kept so extraction stays stable.

An entry is a body file and a metadata file. The metadata names the body's sha256, so
an entry whose two files come from different stores (a crash between the two replaces,
or a concurrent store) loads as a miss instead of pairing a body with another body's
validators.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from .records import discard, publish, stage


class HttpCache:
    def __init__(self, directory: Path) -> None:
        self.directory = directory

    def path_for(self, url: str, rendered: bool = False) -> Path:
        digest = hashlib.sha256(f"{url}|{'rendered' if rendered else 'raw'}".encode()).hexdigest()
        return self.directory / digest[:2] / digest

    def load(self, url: str, rendered: bool = False) -> dict | None:
        base = self.path_for(url, rendered)
        try:
            record = json.loads(base.with_suffix(".json").read_text())
            body = base.with_suffix(".body").read_bytes()
        except (OSError, ValueError):
            return None
        if record.get("sha256") != hashlib.sha256(body).hexdigest():
            return None
        record["body"] = body
        return record

    def store(
        self,
        url: str,
        body: bytes,
        content_type: str,
        etag: str | None,
        last_modified: str | None,
        final_url: str,
        rendered: bool = False,
        rendered_at: str | None = None,
    ) -> None:
        """Stage body and metadata, then replace the body first and the metadata last."""
        base = self.path_for(url, rendered)
        body_path, meta_path = base.with_suffix(".body"), base.with_suffix(".json")
        meta = {
            "url": url,
            "final_url": final_url,
            "content_type": content_type,
            "etag": etag,
            "last_modified": last_modified,
            "sha256": hashlib.sha256(body).hexdigest(),
        }
        if rendered_at is not None:
            meta["renderedAt"] = rendered_at
        staged_body = stage(body_path, body)
        try:
            staged_meta = stage(meta_path, json.dumps(meta, indent=2) + "\n")
        except BaseException:
            discard(staged_body)
            raise
        try:
            publish(staged_body, body_path)
        except BaseException:
            discard(staged_meta)
            raise
        publish(staged_meta, meta_path)
