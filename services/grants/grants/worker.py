"""Run with python -m grants.worker. Postgres is both dispatch queue and workflow store."""

import logging
import os
import signal
import threading

import psycopg
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb

from .platform import PlatformError
from .runtime import JOB, RUN, uid
from .workflow import Superseded, execute, fence

log = logging.getLogger("grants.worker")


def connect():
    return psycopg.connect(
        os.environ["DATABASE_URL"], autocommit=True, row_factory=dict_row
    )


def claim(conn, seconds):
    token = uid()
    with conn.transaction():
        job = conn.execute(f"""
            SELECT j.run_id,r.company_id FROM {JOB} j JOIN {RUN} r ON r.id=j.run_id
            WHERE r.executor='poller' AND j.available_at<=clock_timestamp()
              AND (j.lease_until IS NULL OR j.lease_until<=clock_timestamp())
              AND r.status IN ('queued','running','waiting')
            ORDER BY j.available_at,r.created_at
            LIMIT 1 FOR UPDATE OF j SKIP LOCKED
        """).fetchone()
        if not job:
            return None
        conn.execute(
            f"""UPDATE {JOB} SET lease_token=%s,lease_until=clock_timestamp()+%s*interval '1 second'
                         WHERE run_id=%s""",
            (token, seconds, job["run_id"]),
        )
        conn.execute(
            f"""UPDATE {RUN} SET status='running',started_at=coalesce(started_at,clock_timestamp()),
                         updated_at=now() WHERE id=%s""",
            (job["run_id"],),
        )
    return job["run_id"], job["company_id"], token


def renew(stop, run_id, token, seconds):
    # Independent connection so a provider call does not block the heartbeat.
    try:
        with connect() as conn:
            while not stop.wait(seconds / 3):
                changed = conn.execute(
                    f"""UPDATE {JOB} SET lease_until=clock_timestamp()+%s*interval '1 second'
                                      WHERE run_id=%s AND lease_token=%s AND lease_until>clock_timestamp()""",
                    (seconds, run_id, token),
                )
                if not changed.rowcount:
                    return
    except psycopg.Error:
        log.exception("Lease renewal interrupted for %s", run_id)


def record_failure(conn, job, exc):
    run_id, _, token = job
    with conn.transaction():
        fence(conn, run_id, token)
        attempts = conn.execute(
            f"SELECT attempts FROM {JOB} WHERE run_id=%s", (run_id,)
        ).fetchone()["attempts"]
        # The web platform can take longer to boot than an ordinary provider
        # retry. Preserve its dispatch until it is reachable, including through
        # another worker restart. Domain and known provider errors stay bounded.
        unavailable = isinstance(
            exc, (ConnectionError, TimeoutError, psycopg.OperationalError)
        ) or (isinstance(exc, PlatformError) and exc.status in (429, 503, 504))
        provider_error = isinstance(exc, PlatformError) and exc.status >= 500
        if unavailable or (provider_error and attempts < 4):
            conn.execute(
                f"""UPDATE {JOB} SET attempts=attempts+1,lease_token=NULL,lease_until=NULL,
                             available_at=clock_timestamp()+%s*interval '1 second' WHERE run_id=%s""",
                (min(60, 2 ** min(attempts, 6)), run_id),
            )
            return
        row = conn.execute(f"SELECT steps FROM {RUN} WHERE id=%s", (run_id,)).fetchone()
        for s in row["steps"]:
            if s["status"] == "running":
                s.update(status="failed", detail=str(exc))
            elif s["status"] == "waiting":
                s["status"] = "skipped"
        conn.execute(
            f"""UPDATE {RUN} SET status='failed', error=%s,steps=%s,
                         completed_at=clock_timestamp(),updated_at=now() WHERE id=%s""",
            (str(exc)[:2000], Jsonb(row["steps"]), run_id),
        )
        conn.execute(f"DELETE FROM {JOB} WHERE run_id=%s", (run_id,))


def work_once(conn, seconds):
    job = claim(conn, seconds)
    if not job:
        return False
    log.info("Claimed %s", job[0])
    done = threading.Event()
    heartbeat = threading.Thread(
        target=renew, args=(done, job[0], job[2], seconds), daemon=True
    )
    heartbeat.start()
    try:
        execute(conn, *job)
    except Superseded:
        log.info("Released obsolete delivery %s", job[0])
    except Exception as exc:
        log.exception("Delivery failed for %s", job[0])
        try:
            record_failure(conn, job, exc)
        except Superseded:
            log.info("Successor owns %s", job[0])
    finally:
        done.set()
        heartbeat.join(timeout=2)
    return True


def main():
    logging.basicConfig(level=logging.INFO)
    seconds = max(1, int(os.getenv("GRANTS_LEASE_SECONDS", "90")))
    poll = max(0.05, float(os.getenv("GRANTS_POLL_SECONDS", "1")))
    stopped = threading.Event()
    for signum in (signal.SIGINT, signal.SIGTERM):
        signal.signal(signum, lambda *_: stopped.set())
    while not stopped.is_set():
        try:
            with connect() as conn:
                while not stopped.is_set():
                    if not work_once(conn, seconds):
                        stopped.wait(poll)
        except psycopg.Error:
            log.exception("Database unavailable; reconnecting")
            stopped.wait(poll)


if __name__ == "__main__":
    main()
