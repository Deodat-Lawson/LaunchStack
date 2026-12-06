"""Relay committed Grants starts and reviewer notifications to self-hosted Inngest."""

import json
import logging
import os
import signal
import threading
from http.client import HTTPException
from urllib.error import HTTPError
from urllib.parse import quote, urlparse
from urllib.request import Request, build_opener

import psycopg
from psycopg.rows import dict_row

from .platform import NoRedirect
from .runtime import OUTBOX, REV, RUN

log = logging.getLogger("grants.outbox")


class DeliveryError(Exception):
    """The event gateway has not acknowledged this delivery generation."""


def publisher():
    base = os.environ["INNGEST_BASE_URL"].rstrip("/")
    key = os.environ["INNGEST_EVENT_KEY"]
    if not key or urlparse(base).scheme not in ("http", "https"):
        raise ValueError(
            "Set INNGEST_BASE_URL and INNGEST_EVENT_KEY for the Grants relay"
        )
    url = f"{base}/e/{quote(key, safe='')}"
    opener = build_opener(NoRedirect())

    def send(event):
        request = Request(
            url,
            data=json.dumps(event).encode(),
            headers={"Content-Type": "application/json"},
        )
        try:
            with opener.open(request, timeout=5) as response:
                ack = json.load(response)
        except HTTPError as exc:
            raise DeliveryError(f"Event gateway returned HTTP {exc.code}") from None
        except (OSError, HTTPException, ValueError) as exc:
            # A transport error can contain the secret-bearing event URL.
            raise DeliveryError(
                f"Event gateway unavailable ({type(exc).__name__})"
            ) from None
        if (
            not isinstance(ack, dict)
            or ack.get("status") != 200
            or not isinstance(ack.get("ids"), list)
            or len(ack["ids"]) != 1
            or not isinstance(ack["ids"][0], str)
            or not ack["ids"][0]
        ):
            raise DeliveryError("Event gateway did not acknowledge delivery")

    return send


def deliver_one(conn, send):
    # Lock only the outbox row across the bounded HTTP request. SKIP LOCKED
    # allows several relays to drain the same table without claiming a product run.
    with conn.transaction():
        row = conn.execute(f"""
            SELECT o.id, o.run_id, o.request_id, o.generation, o.attempts,
                   r.company_id, r.workflow_revision, q.revision
            FROM {OUTBOX} o JOIN {RUN} r ON r.id=o.run_id
            LEFT JOIN {REV} q ON q.id=o.request_id AND q.run_id=o.run_id
            WHERE o.consumed_at IS NULL AND o.available_at<=clock_timestamp()
              AND r.executor='inngest' AND r.status IN ('queued','running','waiting')
              AND (o.request_id IS NULL OR q.decision IS NOT NULL)
            ORDER BY o.available_at, o.id LIMIT 1 FOR UPDATE OF o SKIP LOCKED
        """).fetchone()
        if not row:
            return False
        data = {"run_id": row["run_id"], "workspace_id": str(row["company_id"])}
        if row["request_id"] is None:
            name = "grants/run.requested"
            data["revision"] = row["workflow_revision"]
        else:
            name = "grants/review.decided"
            data.update(request_id=row["request_id"], revision=row["revision"])
        generation = row["generation"]
        event_id = row["id"] if generation == 0 else f"{row['id']}-{generation}"
        try:
            send({"id": event_id, "name": name, "data": data})
        except DeliveryError as exc:
            # If the gateway accepted it and the ACK was lost, this exact ID
            # makes the retry safe. Crashing before the SQL commit works the same way.
            delay = min(60, 2 ** min(row["attempts"], 6))
            conn.execute(
                f"""UPDATE {OUTBOX} SET attempts=attempts+1,
                    available_at=clock_timestamp()+%s*interval '1 second' WHERE id=%s""",
                (delay, row["id"]),
            )
            log.warning("Retrying %s in %ss: %s", event_id, delay, exc)
        else:
            # An HTTP ACK can precede function registration or establishment of
            # a review wait. Re-wake with a fresh transport ID until the product
            # handler acknowledges this logical intent in its own transaction.
            delay = min(60, 2 ** min(generation + 1, 6))
            conn.execute(
                f"""UPDATE {OUTBOX} SET sent_at=clock_timestamp(),generation=generation+1,attempts=0,
                    available_at=clock_timestamp()+%s*interval '1 second' WHERE id=%s""",
                (delay, row["id"]),
            )
            log.info("Dispatched %s (%s)", event_id, name)
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    send = publisher()
    poll = max(0.05, float(os.getenv("GRANTS_POLL_SECONDS", "1")))
    stopped = threading.Event()
    for signum in (signal.SIGTERM, signal.SIGINT):
        signal.signal(signum, lambda *_: stopped.set())
    while not stopped.is_set():
        try:
            with psycopg.connect(
                os.environ["DATABASE_URL"], autocommit=True, row_factory=dict_row
            ) as conn:
                while not stopped.is_set():
                    if not deliver_one(conn, send):
                        stopped.wait(poll)
        except psycopg.Error:
            log.exception("Database unavailable; reconnecting")
            stopped.wait(poll)


if __name__ == "__main__":
    main()
