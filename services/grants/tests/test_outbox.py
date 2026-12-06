"""Run on an isolated migrated database using GRANTS_TEST_DATABASE_URL."""

import json
import os
import socket
import subprocess
import sys
import threading
import time
import unittest
from concurrent.futures import ThreadPoolExecutor
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from queue import Queue
from unittest.mock import patch
from uuid import uuid4

import psycopg
from grants import outbox, runtime, stages_evidence, worker
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


@unittest.skipUnless(
    os.getenv("GRANTS_TEST_DATABASE_URL"), "requires an isolated migrated database"
)
class OutboxTests(unittest.TestCase):
    def setUp(self):
        self.dsn = os.environ["GRANTS_TEST_DATABASE_URL"]
        self.db = psycopg.connect(self.dsn, autocommit=True, row_factory=dict_row)
        self.addCleanup(self.db.close)
        self.org = self.db.execute(
            """INSERT INTO pdr_ai_v2_company (name,"numberOfEmployees") VALUES (%s,'1-10') RETURNING id""",
            ("Grants relay test " + uuid4().hex,),
        ).fetchone()["id"]
        self.addCleanup(
            self.db.execute, "DELETE FROM pdr_ai_v2_company WHERE id=%s", (self.org,)
        )
        self.actor = {"orgId": str(self.org), "userId": "writer", "role": "admin"}
        self.preflight = self.enterContext(
            patch.object(
                runtime.platform,
                "call",
                return_value={
                    "meteringEnforced": False,
                    "all": True,
                    "documentIds": [],
                },
            )
        )
        self.enterContext(patch.dict(os.environ, {"GRANTS_EXECUTOR": "inngest"}))
        self.body = {"keywords": ["Science"]}

    def submit(self, body=None, actor=None, path="/funders/search"):
        with psycopg.connect(self.dsn, row_factory=dict_row) as conn:
            return runtime.handle(
                conn,
                actor or self.actor,
                "POST",
                path,
                self.body if body is None else body,
                {},
            )[1]

    def one(self, sql, *params):
        return self.db.execute(sql, params).fetchone()

    def test_concurrent_admission_scope_conflict_and_deliberate_starts(self):
        actor = {**self.actor, "submissionKey": "retry-601"}
        with ThreadPoolExecutor(max_workers=8) as pool:
            ids = {
                r["run"]["id"]
                for r in pool.map(lambda _: self.submit(actor=actor), range(8))
            }
        self.assertEqual(1, len(ids))
        self.assertEqual(1, self.preflight.call_count)
        with self.assertRaises(runtime.RunError) as cm:
            self.submit(body={"keywords": ["Changed"]}, actor=actor)
        self.assertEqual(409, cm.exception.status)
        with self.assertRaises(runtime.RunError) as cm:
            self.submit(body={"submissionKey": "conflicting"}, actor=actor)
        self.assertEqual(400, cm.exception.status)
        self.assertNotIn(
            self.submit(actor={**actor, "userId": "another"})["run"]["id"], ids
        )
        self.assertNotEqual(self.submit()["run"]["id"], self.submit()["run"]["id"])
        run = ids.pop()
        self.assertEqual(
            {"executor": "inngest", "workflow_revision": "grants-inngest-v1"},
            self.one(
                f"SELECT executor,workflow_revision FROM {runtime.RUN} WHERE id=%s", run
            ),
        )
        self.db.execute(f"DELETE FROM {runtime.RUN} WHERE id=%s", (run,))
        with self.assertRaises(runtime.RunError) as cm:
            self.submit(actor=actor)
        self.assertEqual(410, cm.exception.status)

    def test_compound_application_receipt_and_rollback(self):
        actor = {**self.actor, "submissionKey": "application-retry"}
        body = {"title": "Joint application", "requestText": "Describe your work"}
        self.preflight.side_effect = RuntimeError("preflight interrupted")
        with self.assertRaisesRegex(RuntimeError, "interrupted"):
            self.submit(path="/applications", body=body, actor=actor)
        self.assertEqual(
            0,
            self.one(
                f"SELECT count(*) AS n FROM {runtime.SUBMISSIONS} WHERE company_id=%s",
                self.org,
            )["n"],
        )
        self.assertEqual(
            0,
            self.one(
                f"SELECT count(*) AS n FROM {runtime.APP} WHERE company_id=%s", self.org
            )["n"],
        )
        self.preflight.side_effect = None
        first = self.submit(path="/applications", body=body, actor=actor)
        again = self.submit(path="/applications", body=body, actor=actor)
        self.assertEqual(first["application"]["id"], again["application"]["id"])
        self.assertEqual(first["run"]["id"], again["run"]["id"])
        self.assertEqual(
            1,
            self.one(
                f"SELECT count(*) AS n FROM {runtime.APP} WHERE company_id=%s", self.org
            )["n"],
        )
        # A create without a request has no child run to use as its receipt.
        title = {"title": "No extraction", "submissionKey": "no-run"}
        first = self.submit(path="/applications", body=title)
        self.assertIsNone(first["run"])
        self.assertEqual(first, self.submit(path="/applications", body=title))

    def test_rollback_admission_preserves_existing_owners_and_old_binary_isolation(
        self,
    ):
        native = self.submit()["run"]["id"]
        # Simulate available_at updates by older API binaries on a rolling deployment.
        self.db.execute(
            f"UPDATE {runtime.JOB} SET available_at=now() WHERE run_id=%s", (native,)
        )
        self.assertIsNone(
            self.one(
                f"SELECT 1 FROM {runtime.JOB} WHERE run_id=%s AND available_at<=now()",
                native,
            )
        )
        with self.assertRaises(psycopg.errors.RaiseException):
            self.db.execute(
                f"UPDATE {runtime.RUN} SET executor='poller',workflow_revision='grants-poller-v1' WHERE id=%s",
                (native,),
            )
        with patch.dict(os.environ, {"GRANTS_EXECUTOR": "poller"}):
            old = self.submit()["run"]["id"]
        self.assertEqual(old, worker.claim(self.db, 15)[0])
        self.assertIsNone(worker.claim(self.db, 15))
        self.assertIsNone(
            self.one(f"SELECT 1 FROM {runtime.OUTBOX} WHERE run_id=%s", old)
        )
        self.assertEqual(
            "inngest",
            self.one(f"SELECT executor FROM {runtime.RUN} WHERE id=%s", native)[
                "executor"
            ],
        )

    def pending_review(self, executor="inngest"):
        oid, request_id = uuid4().hex, uuid4().hex
        self.db.execute(
            f"""INSERT INTO {runtime.OPP} (id,company_id,source,external_id,title,funder,created_by_user_id)
                VALUES (%s,%s,'manual',%s,'Sponsor grant','City fund','writer')""",
            (oid, self.org, oid),
        )
        with patch.dict(os.environ, {"GRANTS_EXECUTOR": executor}):
            run = self.submit(path=f"/funders/{oid}/qualify", body={})["run"]["id"]
        self.db.execute(
            f"UPDATE {runtime.RUN} SET status='waiting' WHERE id=%s", (run,)
        )
        proof = {"sourceDocumentIds": [42], "eligible": True}
        self.db.execute(
            f"""INSERT INTO {runtime.REV} (id,run_id,revision,assessment,deadline)
            VALUES (%s,%s,1,%s,now()+interval '1 day')""",
            (request_id, run, Jsonb(proof)),
        )
        self.db.execute("SET lock_timeout='1s'")
        return run, {"requestId": request_id, "revision": 1, "decision": "approve"}

    def test_slow_authorization_allows_heartbeat_and_replacement_revision(self):
        run, body = self.pending_review("poller")
        self.db.execute(
            f"UPDATE {runtime.JOB} SET lease_token='old',lease_until=now()+interval '4 seconds' WHERE run_id=%s",
            (run,),
        )
        blocked, release = threading.Event(), threading.Event()

        def slow_read(*_):
            blocked.set()
            self.assertTrue(release.wait(8))
            return {"documentIds": [42], "all": False}

        with (
            patch.object(stages_evidence, "call", slow_read),
            ThreadPoolExecutor(1) as pool,
        ):
            response = pool.submit(self.submit, body, None, f"/runs/{run}/decisions")
            try:
                self.assertTrue(blocked.wait(5))
                # Renew through the same conditional write as the running worker.
                changed = self.one(
                    f"""UPDATE {runtime.JOB} SET lease_until=clock_timestamp()+interval '90 seconds'
                    WHERE run_id=%s AND lease_token='old' AND lease_until>clock_timestamp() RETURNING run_id""",
                    run,
                )
                self.assertEqual(run, changed["run_id"])
                self.db.execute(
                    f"UPDATE {runtime.JOB} SET lease_until=now()-interval '1 second' WHERE run_id=%s",
                    (run,),
                )
                claimed, _, token = worker.claim(self.db, 60)
                self.assertEqual(run, claimed)
                self.assertNotEqual("old", token)
                with self.db.transaction():
                    worker.fence(self.db, run, token)
                    self.db.execute(
                        f"""INSERT INTO {runtime.REV} (id,run_id,revision,assessment,deadline)
                        VALUES (%s,%s,2,%s,now()+interval '1 day')""",
                        (
                            uuid4().hex,
                            run,
                            Jsonb({"sourceDocumentIds": [43], "eligible": False}),
                        ),
                    )
                    self.db.execute(
                        f"UPDATE {runtime.RUN} SET status='waiting' WHERE id=%s", (run,)
                    )
            finally:
                release.set()
            with self.assertRaises(runtime.RunError) as stale:
                response.result(timeout=5)
        self.assertEqual(409, stale.exception.status)
        self.assertIsNone(
            self.one(
                f"SELECT 1 FROM {runtime.REV} WHERE run_id=%s AND decision IS NOT NULL",
                run,
            )
        )

    def test_decision_binds_remote_authorization_to_exact_assessment(self):
        run, body = self.pending_review()

        def changed_during_lookup(*_):
            self.db.execute(
                f"UPDATE {runtime.REV} SET assessment=%s WHERE id=%s",
                (
                    Jsonb({"sourceDocumentIds": [43], "eligible": True}),
                    body["requestId"],
                ),
            )
            return {"documentIds": [42], "all": False}

        with (
            patch.object(stages_evidence, "call", changed_during_lookup),
            self.assertRaises(runtime.RunError) as stale,
        ):
            self.submit(body, path=f"/runs/{run}/decisions")
        self.assertEqual(409, stale.exception.status)
        self.assertIsNone(
            self.one(
                f"SELECT 1 FROM {runtime.OUTBOX} WHERE request_id=%s", body["requestId"]
            )
        )

    def test_slow_response_after_decision_releases_lock_for_duplicate_and_worker(self):
        run, body = self.pending_review()
        entered, release = Queue(), threading.Event()
        allowed = {"documentIds": [42], "all": False}

        def slow_detail(*_):
            entered.put(True)
            self.assertTrue(release.wait(8))
            return allowed

        self.preflight.side_effect = slow_detail
        with (
            patch.object(stages_evidence, "call", return_value=allowed),
            ThreadPoolExecutor(2) as pool,
        ):
            try:
                path = f"/runs/{run}/decisions"
                first = pool.submit(self.submit, body, None, path)
                entered.get(timeout=5)
                # The response is still rendering. Other processes can observe both committed rows.
                self.assertEqual(
                    "approve",
                    self.one(
                        f"SELECT decision FROM {runtime.REV} WHERE id=%s",
                        body["requestId"],
                    )["decision"],
                )
                second = pool.submit(self.submit, body, None, path)
                entered.get(timeout=5)
                self.assertEqual(
                    run,
                    self.one(
                        f"SELECT run_id FROM {runtime.JOB} WHERE run_id=%s FOR UPDATE NOWAIT",
                        run,
                    )["run_id"],
                )
                self.assertEqual(
                    1,
                    self.one(
                        f"SELECT count(*) n FROM {runtime.OUTBOX} WHERE request_id=%s",
                        body["requestId"],
                    )["n"],
                )
            finally:
                release.set()
            self.assertEqual(
                first.result()["run"]["reviewRequest"],
                second.result()["run"]["reviewRequest"],
            )

    def test_old_api_decision_creates_notification_transactionally_and_rewakes_until_consumed(
        self,
    ):
        run = self.submit()["run"]["id"]
        self.db.execute(
            f"UPDATE {runtime.OUTBOX} SET consumed_at=now() WHERE run_id=%s", (run,)
        )
        request_id = uuid4().hex
        self.db.execute(
            f"INSERT INTO {runtime.REV} (id,run_id,revision,assessment,deadline) VALUES (%s,%s,2,'{{}}',now()+interval '1 day')",
            (request_id, run),
        )
        with self.assertRaisesRegex(RuntimeError, "rollback"), self.db.transaction():
            self.db.execute(
                f"UPDATE {runtime.REV} SET decision='approve' WHERE id=%s",
                (request_id,),
            )
            raise RuntimeError("rollback")
        self.assertIsNone(
            self.one(f"SELECT 1 FROM {runtime.OUTBOX} WHERE request_id=%s", request_id)
        )
        self.db.execute(
            f"UPDATE {runtime.REV} SET decision='approve' WHERE id=%s", (request_id,)
        )
        messages = []
        self.assertTrue(outbox.deliver_one(self.db, messages.append))
        self.assertFalse(outbox.deliver_one(self.db, messages.append))
        self.db.execute(
            f"UPDATE {runtime.OUTBOX} SET available_at=now() WHERE request_id=%s",
            (request_id,),
        )
        self.assertTrue(outbox.deliver_one(self.db, messages.append))
        self.assertEqual(
            ["grants-decision-" + request_id, "grants-decision-" + request_id + "-1"],
            [m["id"] for m in messages],
        )
        for m in messages:
            self.assertEqual("grants/review.decided", m["name"])
            self.assertEqual(
                {
                    "run_id": run,
                    "workspace_id": str(self.org),
                    "revision": 2,
                    "request_id": request_id,
                },
                m["data"],
            )
        self.db.execute(
            f"UPDATE {runtime.OUTBOX} SET consumed_at=now(),available_at=now() WHERE request_id=%s",
            (request_id,),
        )
        self.assertFalse(outbox.deliver_one(self.db, messages.append))

    def test_relay_process_restart_after_ack_lost_reuses_transport_id(self):
        messages = Queue()

        class Gateway(BaseHTTPRequestHandler):
            def do_POST(self):
                messages.put(
                    json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                )
                # The first accepted event loses its acknowledgment on the wire.
                if not self.server.ack:
                    self.connection.shutdown(socket.SHUT_RDWR)
                    return
                self.send_response(200)
                self.end_headers()
                self.wfile.write(b'{"status":200,"ids":["gateway-id"]}')

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Gateway)
        server.ack = False
        self.addCleanup(server.server_close)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.shutdown)
        env = {
            **os.environ,
            "DATABASE_URL": self.dsn,
            "INNGEST_EVENT_KEY": "test",
            "INNGEST_BASE_URL": f"http://127.0.0.1:{server.server_port}",
            "GRANTS_POLL_SECONDS": ".05",
        }

        def spawn():
            proc = subprocess.Popen(
                [sys.executable, "-m", "grants.outbox"],
                env=env,
                cwd=Path(__file__).resolve().parents[1],
            )

            def stop():
                if proc.poll() is None:
                    proc.kill()
                proc.wait(timeout=5)

            self.addCleanup(stop)
            return proc

        run = self.submit()["run"]["id"]
        relay = spawn()
        first = messages.get(timeout=10)
        self.assertEqual(
            {
                "id": "grants-start-" + run,
                "name": "grants/run.requested",
                "data": {
                    "run_id": run,
                    "workspace_id": str(self.org),
                    "revision": "grants-inngest-v1",
                },
            },
            first,
        )
        relay.kill()
        relay.wait(timeout=5)
        server.ack = True
        spawn()
        self.assertEqual(first, messages.get(timeout=10))
        deadline = time.monotonic() + 5
        while not self.one(
            f"SELECT 1 FROM {runtime.OUTBOX} WHERE run_id=%s AND sent_at IS NOT NULL",
            run,
        ):
            self.assertLess(time.monotonic(), deadline)
            time.sleep(0.02)
        self.db.execute(
            f"UPDATE {runtime.OUTBOX} SET consumed_at=now() WHERE run_id=%s", (run,)
        )
