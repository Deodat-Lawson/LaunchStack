"""On-disk HTTP cache. Conditional requests use ETag and Last-Modified.

A warm cache keeps reruns cheap. A changed response always replaces the stored
body with its new validators; unchanged records are not rewritten downstream.
"""

from __future__ import annotations

import hashlib
import json
from pathlib import Path

from .records import replace_staged, staged_write


class HttpCache:
    def __init__(self, directory: Path) -> None:
        self.directory = directory

    def path_for(self, url: str, rendered: bool = False) -> Path:
        digest = hashlib.sha256(f"{url}|{'rendered' if rendered else 'raw'}".encode()).hexdigest()
        return self.directory / digest[:2] / digest

    def load(self, url: str, rendered: bool = False) -> dict | None:
        base = self.path_for(url, rendered)
        meta_path, body_path = base.with_suffix(".json"), base.with_suffix(".body")
        try:
            record = json.loads(meta_path.read_text())
            body = body_path.read_bytes()
        except (OSError, ValueError):
            return None
        if not isinstance(record, dict) or record.get("bodySha256") != hashlib.sha256(body).hexdigest():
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
        """Stage both files before replacing body then metadata; readers reject a mismatched pair."""
        base = self.path_for(url, rendered)
        metadata = {
            "url": url,
            "final_url": final_url,
            "content_type": content_type,
            "etag": etag,
            "last_modified": last_modified,
            "bodySha256": hashlib.sha256(body).hexdigest(),
        }
        if rendered_at:
            metadata["renderedAt"] = rendered_at
        body_path, meta_path = base.with_suffix(".body"), base.with_suffix(".json")
        with staged_write(body_path, body) as new_body, staged_write(meta_path, json.dumps(metadata, indent=2) + "\n") as new_meta:
            replace_staged(new_body, body_path)
            replace_staged(new_meta, meta_path)
