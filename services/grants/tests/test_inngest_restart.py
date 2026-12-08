"""Opt-in process test against a dedicated, seeded web + Postgres + Inngest stack.

The outbox relay must be running. This test owns the native worker port and
registration. Keep other native Grants workers off this disposable instance.
"""

import json
import os
import subprocess
import sys
import time
from contextlib import contextmanager
from pathlib import Path
from uuid import uuid4

import httpx
import psycopg
import pytest
from psycopg.rows import dict_row

WEB = os.getenv("GRANTS_INNGEST_TEST_URL")
pytestmark = pytest.mark.skipif(
    not WEB, reason="requires dedicated Grants/Inngest stack"
)
HISTORY = """query Run($id: ID!) {
  functionRun(query: {functionRunId:$id,workspaceId:"00000000-0000-0000-0000-000000000000"}) {
    status history { type stepName }
  }
}"""


def until(read, description, timeout=180):
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        try:
            result = read()
        except httpx.ConnectError:
            result = None
        if result:
            return result
        time.sleep(0.35)
    pytest.fail("Timed out waiting for " + description)


@contextmanager
def owner():
    client = httpx.Client(base_url=WEB, timeout=45)
    res = client.post(
        "/api/auth/sign-in/email",
        headers={"origin": WEB},
        json={
            "email": os.getenv("GRANTS_TEST_EMAIL", "owner@launchstack.test"),
            "password": os.environ["DEV_SEED_PASSWORD"],
        },
    )
    res.raise_for_status()
    try:
        yield client
    finally:
        client.close()


def test_registered_review_survives_worker_replacement(tmp_path):
    base = os.environ["INNGEST_BASE_URL"].rstrip("/")
    port = os.environ.get("GRANTS_INNGEST_TEST_PORT", "8478")
    local = "http://127.0.0.1:" + port
    origin = os.getenv("INNGEST_SERVE_ORIGIN", local)
    directory = Path(os.getenv("GRANTS_TEST_EVIDENCE", tmp_path))
    transcript = {"provider": "seeded local provider fixture", "timeline": []}
    worker = None

    def record(action, **fields):
        transcript["timeline"].append({"at": time.time(), "action": action, **fields})
        (directory / "native-restart.json").write_text(
            json.dumps(transcript, indent=2, default=str) + "\n"
        )
        print(action, fields, flush=True)

    with (
        (directory / "native-worker-test.log").open("a") as log,
        psycopg.connect(
            os.environ["DATABASE_URL"], autocommit=True, row_factory=dict_row
        ) as db,
        httpx.Client(base_url=base, timeout=10) as broker,
    ):

        def start():
            child = subprocess.Popen(
                [
                    sys.executable,
                    "-m",
                    "uvicorn",
                    "grants.inngest_app:app",
                    "--port",
                    port,
                ],
                cwd=Path(__file__).resolve().parents[1],
                stdout=log,
                stderr=log,
                env={**os.environ, "INNGEST_SERVE_ORIGIN": origin},
            )
            try:
                until(
                    lambda: (
                        child.poll() is None
                        and httpx.get(local + "/healthz").is_success
                    ),
                    "native worker health",
                    20,
                )
                registration = httpx.put(local + "/api/inngest", timeout=15)
                registration.raise_for_status()
                record("worker registered", pid=child.pid, response=registration.json())
                return child
            except BaseException:
                child.kill()
                child.wait()
                raise

        def rows(sql, *params):
            return db.execute(sql, params).fetchall()

        try:
            worker = start()
            with owner() as initiator:
                added = initiator.post(
                    "/api/proposals/funders",
                    json={
                        "title": "Community literacy restart " + uuid4().hex[:8],
                        "funder": "Community Learning Fund",
                        "summary": "Fiscal sponsorship is required for the community literacy project.",
                    },
                )
                added.raise_for_status()
                oid = added.json()["funder"]["id"]
                endpoint = f"/api/proposals/funders/{oid}/qualify"
                headers = {"Idempotency-Key": uuid4().hex}
                accepted = initiator.post(endpoint, json={}, headers=headers)
                assert accepted.status_code == 202, accepted.text
                rid = accepted.json()["run"]["id"]
            record("initiating HTTP client closed", run_id=rid, opportunity_id=oid)
            path = f"/api/proposals/runs/{rid}"
            binding = until(
                lambda: rows(
                    "SELECT result->>'execution_id' binding FROM pdr_ai_v2_proposal_checkpoints "
                    "WHERE run_id=%s AND step_key='inngest:execution'",
                    rid,
                ),
                "native execution binding",
            )[0]["binding"]
            record("product bound to Inngest execution", execution_id=binding)

            def history():
                reply = broker.post(
                    "/v0/gql", json={"query": HISTORY, "variables": {"id": binding}}
                )
                reply.raise_for_status()
                return reply.json()["data"]["functionRun"]

            def registered(revision):
                trace = history()
                assert trace["status"] not in {"FAILED", "CANCELLED"}, trace
                return any(
                    e["type"] == "StepWaiting"
                    and e["stepName"] == f"wait-review-{revision}-1"
                    for e in trace["history"]
                )

            def receipts():
                return rows(
                    "SELECT step_key, call_key, response->>'modelId' model, created_at "
                    "FROM pdr_ai_v2_proposal_platform_calls WHERE run_id=%s ORDER BY step_key,call_key",
                    rid,
                )

            with owner() as reviewer:
                replay = reviewer.post(endpoint, json={}, headers=headers)
                assert (
                    replay.status_code == 202 and replay.json()["run"]["id"] == rid
                ), replay.text
                previous = None
                prior_receipts = []
                for revision, decision in [(1, "revise"), (2, "approve")]:
                    until(
                        lambda revision=revision: registered(revision),
                        f"broker wait for revision {revision}",
                    )
                    public_run = reviewer.get(path).raise_for_status().json()["run"]
                    review = public_run["reviewRequest"]
                    assert (
                        public_run["status"] == "waiting"
                        and review["revision"] == revision
                    )
                    assessment = review["assessment"]
                    assert assessment["eligible"] and assessment["citations"]
                    assert all(f["cites"] for f in assessment["findings"])
                    assert assessment["trace"]["branches"] >= 2
                    assert (
                        assessment["trace"]["modelChecks"]
                        == assessment["trace"]["branches"]
                    )
                    record(
                        "registered Inngest wait and cited assessment",
                        revision=revision,
                        request_id=review["id"],
                        graph=assessment["trace"],
                        citations=assessment["citations"],
                        findings=assessment["findings"],
                    )
                    before = receipts()
                    if previous:
                        assert [
                            r for r in before if r["step_key"] == "assess:1"
                        ] == prior_receipts
                        stale = reviewer.post(path + "/decisions", json=previous)
                        assert stale.status_code == 409, stale.text
                        record("stale revision refused", http=409)
                    worker.kill()
                    worker.wait(timeout=8)
                    assert worker.returncode < 0
                    record(
                        "worker terminated during registered wait",
                        pid=worker.pid,
                        revision=revision,
                    )
                    body = {
                        "requestId": review["id"],
                        "revision": revision,
                        "decision": decision,
                        "feedback": "Verify project coverage in the signed resolution."
                        if revision == 1
                        else "",
                    }
                    for expected, vote in [
                        (200, body),
                        (200, body),
                        (409, {**body, "decision": "decline"}),
                    ]:
                        res = reviewer.post(path + "/decisions", json=vote)
                        assert res.status_code == expected, res.text
                        record(
                            "offline decision",
                            decision=vote["decision"],
                            revision=revision,
                            http=expected,
                        )
                    assert receipts() == before
                    assert not rows(
                        "SELECT id FROM pdr_ai_v2_token_transactions WHERE reference_id=%s",
                        rid,
                    )
                    assert not rows(
                        "SELECT id FROM pdr_ai_v2_proposal_applications WHERE opportunity_id=%s",
                        oid,
                    )
                    until(
                        lambda request_id=review["id"]: rows(
                            "SELECT id FROM pdr_ai_v2_proposal_outbox WHERE run_id=%s "
                            "AND request_id=%s AND sent_at IS NOT NULL",
                            rid,
                            request_id,
                        ),
                        "decision delivery while offline",
                    )
                    previous, prior_receipts = body, before
                    old_pid = worker.pid
                    worker = start()
                    assert worker.pid != old_pid
                until(
                    lambda: history()["status"] == "COMPLETED",
                    "completed broker execution",
                )
                result = reviewer.get(path).raise_for_status().json()["run"]
                assert result["status"] == "completed"
            checkpoints = rows(
                "SELECT step_key,result FROM pdr_ai_v2_proposal_checkpoints WHERE run_id=%s",
                rid,
            )
            keys = {c["step_key"]: c["result"] for c in checkpoints}
            drafts = rows(
                "SELECT id FROM pdr_ai_v2_proposal_applications WHERE opportunity_id=%s",
                oid,
            )
            ledger = rows(
                "SELECT amount FROM pdr_ai_v2_token_transactions WHERE reference_id=%s",
                rid,
            )
            assert keys["inngest:execution"]["execution_id"] == binding
            assert (
                keys["start-draft"]["revision"] == 2
                and keys["start-draft"]["reviewRequestId"] == previous["requestId"]
            )
            assert drafts == [{"id": keys["start-draft"]["applicationId"]}]
            assert ledger == [{"amount": -2000}]
            assert {k for k in keys if k.startswith("assess:")} == {
                "assess:1",
                "assess:2",
            }
            assert receipts() == prior_receipts
            trace = history()
            for rev in [1, 2]:
                finished = [
                    e
                    for e in trace["history"]
                    if e["stepName"] == f"assess-{rev}" and e["type"] == "StepCompleted"
                ]
                assert len(finished) == 1, trace
            record(
                "completed on replacement worker",
                run_id=rid,
                execution_id=binding,
                checkpoint_keys=list(keys),
                approved=keys["start-draft"],
                drafts=drafts,
                debits=ledger,
                platform_receipts=receipts(),
                broker_history=trace,
                status="PASS",
            )
        finally:
            if worker is not None and worker.poll() is None:
                worker.terminate()
                worker.wait(timeout=10)
