"""Database effects called by native Inngest steps. Only references leave this module."""

import logging
import math
import os
import re
import threading
from dataclasses import dataclass
from datetime import UTC, datetime, timedelta

import inngest
from psycopg.types.json import Jsonb

from . import platform
from .runtime import COST, JOB, OUTBOX, REV, RUN, RunError, step, uid
from .worker import connect, renew
from .workflow import (
    Superseded,
    approved_draft,
    assessment_review,
    fence,
    finish,
    receipt,
    run_item,
    save,
)

REVISION = "grants-inngest-v1"
BINDING = "inngest:execution"
log = logging.getLogger(__name__)


@dataclass(frozen=True)
class Target:
    run_id: str
    workspace_id: str
    execution_id: str

    @classmethod
    def parse(cls, data, execution_id):
        if (
            not isinstance(data, dict)
            or data.get("revision") != REVISION
            or not isinstance(execution_id, str)
            or not execution_id
        ):
            return None
        run_id, workspace = data.get("run_id"), data.get("workspace_id")
        if not isinstance(run_id, str) or not re.fullmatch(
            r"[A-Za-z0-9_-]{1,64}", run_id
        ):
            return None
        if (
            not isinstance(workspace, str)
            or not re.fullmatch(r"[1-9][0-9]{0,18}", workspace)
            or int(workspace) > 2**63 - 1
        ):
            return None
        return cls(run_id, workspace, execution_id)


def lock_run(conn, target):
    # Use the same first lock as API decisions and the product effect transaction.
    job = conn.execute(
        f"""SELECT lease_token,
                           extract(epoch FROM lease_until-clock_timestamp()) AS remaining
                           FROM {JOB} WHERE run_id=%s FOR UPDATE""",
        (target.run_id,),
    ).fetchone()
    run = conn.execute(
        f"""SELECT * FROM {RUN} WHERE id=%s AND company_id=%s AND executor='inngest'
                           AND workflow_revision=%s FOR UPDATE""",
        (target.run_id, target.workspace_id, REVISION),
    ).fetchone()
    return run, job


def start(conn, target, run, token):
    if run["input"].get("workflowVersion") != 1:
        raise RunError(409, "Unsupported Grants input version")
    return {"kind": run["kind"], "section_ids": run["input"].get("sectionIds", [])}


def mark_failed(conn, run, message):
    for entry in run["steps"]:
        if entry["status"] == "running":
            entry.update(status="failed", detail=message)
        elif entry["status"] == "waiting":
            entry["status"] = "skipped"
    conn.execute(
        f"""UPDATE {RUN} SET status='failed',error=%s,steps=%s,
                          updated_at=now(),completed_at=clock_timestamp() WHERE id=%s""",
        (message, Jsonb(run["steps"]), run["id"]),
    )
    conn.execute(f"DELETE FROM {JOB} WHERE run_id=%s", (run["id"],))


def leased(target, action, *args):
    """A fresh token per callback. A retry cannot race a living generation."""
    seconds = max(1, int(os.getenv("GRANTS_LEASE_SECONDS", "90")))
    token = uid()
    with connect() as conn:
        with conn.transaction():
            run, job = lock_run(conn, target)
            if not run or run["status"] in ("failed", "completed") or not job:
                return {"stop": run["status"] if run else "ignored"}
            bound = receipt(conn, run["id"], BINDING)
            if bound is None:
                if action is not start:
                    return {"stop": "ignored"}
                save(conn, run["id"], BINDING, {"execution_id": target.execution_id})
                conn.execute(
                    f"""UPDATE {OUTBOX} SET consumed_at=clock_timestamp()
                                WHERE run_id=%s AND request_id IS NULL AND consumed_at IS NULL""",
                    (run["id"],),
                )
            elif bound["execution_id"] != target.execution_id:
                return {"stop": "ignored"}
            if job["lease_token"] and job["remaining"] and job["remaining"] > 0:
                raise inngest.RetryAfterError(
                    "A prior attempt still holds this step",
                    timedelta(seconds=math.ceil(job["remaining"]) + 1),
                )
            conn.execute(
                f"""UPDATE {JOB} SET lease_token=%s,lease_until=clock_timestamp()+%s*interval '1 second'
                                   WHERE run_id=%s""",
                (token, seconds, run["id"]),
            )
            if run["status"] == "queued":
                conn.execute(
                    f"UPDATE {RUN} SET status='running',started_at=coalesce(started_at,now()),updated_at=now() WHERE id=%s",
                    (run["id"],),
                )
        done = threading.Event()
        heartbeat = threading.Thread(
            target=renew, args=(done, run["id"], token, seconds), daemon=True
        )
        heartbeat.start()
        try:
            return action(conn, target, run, token, *args)
        except Superseded:
            raise inngest.RetryAfterError(
                "This step lease has been replaced", timedelta(seconds=1)
            ) from None
        except (RunError, PermissionError, ValueError, platform.PlatformError) as exc:
            retryable = isinstance(exc, platform.PlatformError) and (
                exc.status >= 500 or exc.status == 429
            )
            if retryable:
                raise RuntimeError("Grants platform temporarily unavailable") from None
            with conn.transaction():
                fence(conn, run["id"], token)
                mark_failed(conn, run, str(exc)[:2000])
            raise inngest.NonRetriableError(
                "Grants rejected this step; see the product run"
            ) from None
        except Exception:
            log.exception("Grants native step failed for %s", run["id"])
            raise RuntimeError("Grants step failed") from None
        finally:
            done.set()
            heartbeat.join(timeout=2)
            conn.execute(
                f"UPDATE {JOB} SET lease_token=NULL,lease_until=NULL WHERE run_id=%s AND lease_token=%s",
                (run["id"], token),
            )


def actor(run):
    return {
        "orgId": str(run["company_id"]),
        "userId": run["user_id"],
        "runId": run["id"],
    }


def checkpoint_effect(conn, run, key):
    value = receipt(conn, run["id"], key)
    if value is None:
        raise RunError(409, "Required Grants checkpoint is missing")
    return value.get("effect", value)


def work_item(conn, target, run, token, section_id=None):
    kind = run["kind"]
    item = {"kind": kind, "key": kind}
    keys = [s["id"] for s in run["steps"]]
    if kind in ("draft", "rewrite"):
        ids = run["input"]["sectionIds"]
        index = ids.index(section_id)
        if index:
            previous = receipt(conn, run["id"], kind + ":" + ids[index - 1])
            if not previous or not previous.get("applicationVersionAfter"):
                raise RunError(409, "Prior section checkpoint is missing")
            run["expectedApplicationVersion"] = previous["applicationVersionAfter"]
        item.update(key=kind + ":" + section_id, sectionId=section_id)
        keys = [item["key"] if kind == "draft" else "rewrite"]
    run_item(conn, actor(run), run, token, item, keys)
    return {"checkpoint": item["key"]}


def complete(conn, target, run, token):
    kind = run["kind"]
    amount = COST[kind]
    if kind in ("draft", "rewrite"):
        ids = run["input"]["sectionIds"]
        summaries = [checkpoint_effect(conn, run, kind + ":" + s) for s in ids]
        if kind == "draft":
            n = len(summaries)
            amount *= n
            summary = {
                "headline": f"{n} section{'s' if n != 1 else ''} drafted",
                "counts": {"drafted": n},
            }
        else:
            summary = summaries[0]
    else:
        summary = checkpoint_effect(conn, run, kind)
    with conn.transaction():
        finish(conn, run, token, summary, amount)
    return {"status": "completed"}


def assess(conn, target, run, token, revision, previous_request):
    feedback = None
    if revision > 1:
        before = conn.execute(
            f"SELECT decision,feedback FROM {REV} WHERE id=%s AND run_id=%s AND revision=%s",
            (previous_request, run["id"], revision - 1),
        ).fetchone()
        if not before or before["decision"] != "revise":
            raise RunError(409, "A new assessment requires a revision decision")
        feedback = before["feedback"]
    key = f"assess:{revision}"
    if not any(s["id"] == key for s in run["steps"]):
        run["steps"].append(step(key, f"Assess eligibility (revision {revision})"))
    run_item(
        conn,
        actor(run),
        run,
        token,
        {
            "key": key,
            "kind": "qualify",
            "revision": revision,
            "opportunityId": run["input"]["opportunityId"],
            "feedback": feedback,
        },
        [key],
        assessing=True,
    )
    return {"checkpoint": key}


def review_state(conn, target, run, token, revision, request_id=None):
    assessment = checkpoint_effect(conn, run, f"assess:{revision}")
    with conn.transaction():
        # On registration & every wake, read the product decision under the
        # same lock as the HTTP route. Event payloads never stand in for authorization.
        fence(conn, run["id"], token)
        decision_key = f"decision:{revision}"
        consumed = receipt(conn, run["id"], decision_key)
        if consumed is not None:
            if request_id and request_id != consumed["request_id"]:
                raise RunError(409, "Review does not match the recorded decision")
            return consumed
        if (
            request_id
            and not conn.execute(
                f"SELECT 1 FROM {REV} WHERE run_id=%s AND id=%s AND revision=%s",
                (run["id"], request_id, revision),
            ).fetchone()
        ):
            raise RunError(409, "Review does not match the active assessment")
        assessment_review(
            conn,
            actor(run),
            run,
            token,
            {"revision": revision},
            assessment,
            native=True,
        )
        req = conn.execute(
            f"SELECT id,decision,deadline FROM {REV} WHERE run_id=%s AND revision=%s",
            (run["id"], revision),
        ).fetchone()
        if req["decision"]:
            conn.execute(
                f"""UPDATE {OUTBOX} SET consumed_at=clock_timestamp()
                            WHERE run_id=%s AND request_id=%s AND consumed_at IS NULL""",
                (run["id"], req["id"]),
            )
            conn.execute(f"UPDATE {RUN} SET status='running' WHERE id=%s", (run["id"],))
        result = {
            "request_id": req["id"],
            "decision": req["decision"],
            "seconds_left": max(
                1, math.ceil((req["deadline"] - datetime.now(UTC)).total_seconds())
            ),
        }
        if req["decision"]:
            save(conn, run["id"], decision_key, result)
        return result


def finish_review(conn, target, run, token, revision, request_id):
    with conn.transaction():
        fence(conn, run["id"], token)
        req = conn.execute(
            f"SELECT * FROM {REV} WHERE run_id=%s AND revision=%s AND id=%s",
            (run["id"], revision, request_id),
        ).fetchone()
        if not req:
            raise RunError(409, "The review request is missing")
        if req["decision"] == "approve":
            summary = approved_draft(conn, actor(run), run, token, req)
        else:
            outcome = req["decision"]
            if outcome == "revise" and revision == 3:
                outcome = "revision_limit"
            labels = {
                "decline": "Assessment declined",
                "expired": "Review expired",
                "revision_limit": "Assessment revision limit reached",
            }
            if outcome not in labels:
                raise RunError(409, "This review has no terminal decision")
            summary = {
                "headline": labels[outcome],
                "outcome": outcome,
                "revision": revision,
            }
        finish(conn, run, token, summary, COST["qualify"])
    return {"status": "completed", "outcome": summary["outcome"]}


def failed(target):
    """Inngest exhausted retries. Ignore callbacks from any other invocation."""
    with connect() as conn, conn.transaction():
        run, job = lock_run(conn, target)
        if not run or not job or run["status"] in ("completed", "failed"):
            return
        bound = receipt(conn, run["id"], BINDING)
        if bound and bound["execution_id"] == target.execution_id:
            mark_failed(conn, run, "The background workflow exhausted its retries.")
