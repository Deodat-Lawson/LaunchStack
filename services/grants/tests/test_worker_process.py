"""Process/HTTP fault tests. Set GRANTS_TEST_DATABASE_URL to an isolated migrated PostgreSQL database."""

import json
import os
import signal
import socket
import subprocess
import sys
import threading
import time
import unittest
from collections import Counter
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.error import HTTPError
from urllib.request import Request, urlopen
from uuid import uuid4

import psycopg
from psycopg.rows import dict_row

from grants.runtime import APP, CP, JOB, OPP, REV, RUN, SEC
from grants.workflow import Superseded, fence

ROOT = Path(__file__).resolve().parents[1]


def until(fn, timeout=15):
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        result = fn()
        if result:
            return result
        time.sleep(0.04)
    raise AssertionError(f"Condition timed out after {timeout}s")


class PlatformFixture:
    """In-process HTTP provider fixture. Block a selected response after recording fixture model usage."""

    def __init__(self):
        self.pause = None
        self.blocked = threading.Event()
        self.release = threading.Event()
        self.calls = Counter()
        self.responses = {}
        self.lock = threading.Lock()
        self.reviewers = {"reviewer"}
        self.denied_readers = set()

    def respond(self, actor, operation, payload):
        if operation == "member":
            return {"role": "admin" if actor["userId"] in self.reviewers else "member"}
        if operation == "preflight":
            return {"meteringEnforced": False}
        if operation == "readable":
            allowed = actor["userId"] not in self.denied_readers
            return {
                "all": allowed,
                "documentIds": payload["documentIds"] if allowed else [],
            }
        if operation == "profile":
            return None
        if operation == "retrieve":
            return [
                {
                    "documentId": 42,
                    "pageContent": "The board approved the signed fiscal sponsor agreement.",
                    "metadata": {"documentTitle": "Board memo", "page": 2},
                }
            ]
        if operation != "structured":
            raise AssertionError(operation)
        key = (actor["runId"], actor["stepId"], payload["callKey"])
        with self.lock:
            first = key not in self.responses
            self.calls[key] += 1
            if first:
                if payload["name"] == "grant_assessment":
                    result = {
                        "summary": "Sponsor verified",
                        "findings": [
                            {
                                "condition": "Signed agreement",
                                "status": "met",
                                "reason": "Board acknowledged the signed agreement.",
                                "cites": [1],
                            }
                        ],
                    }
                else:
                    result = {
                        "draft": "The signed sponsor agreement is in force [1].",
                        "cites": [1],
                        "gaps": [],
                    }
                self.responses[key] = {"modelId": "fixture-grants", "result": result}
        if self.pause == key[1] and first:
            self.blocked.set()
            self.release.wait(25)
        return self.responses[key]


class Handler(BaseHTTPRequestHandler):
    def log_message(self, *args):
        pass

    def do_POST(self):
        data = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
        response = self.server.fixture.respond(
            data["actor"], data["operation"], data["payload"]
        )
        encoded = json.dumps(response).encode()
        self.send_response(200)
        self.send_header("content-length", str(len(encoded)))
        self.end_headers()
        try:
            self.wfile.write(encoded)
        except (BrokenPipeError, ConnectionResetError):
            pass  # The killed client will recover the receipt on redelivery.


@unittest.skipUnless(
    os.getenv("GRANTS_TEST_DATABASE_URL"),
    "set GRANTS_TEST_DATABASE_URL for isolated process tests",
)
class ProcessTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.db = psycopg.connect(
            os.environ["GRANTS_TEST_DATABASE_URL"],
            autocommit=True,
            row_factory=dict_row,
        )
        cls.platform = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.platform.daemon_threads = True
        threading.Thread(target=cls.platform.serve_forever, daemon=True).start()
        with socket.socket() as s:
            s.bind(("127.0.0.1", 0))
            api_port = s.getsockname()[1]
        cls.api_url = f"http://127.0.0.1:{api_port}"
        cls.service_token = uuid4().hex
        cls.env = {
            **os.environ,
            "GRANTS_EXECUTOR": "poller",
            "DATABASE_URL": os.environ["GRANTS_TEST_DATABASE_URL"],
            "GRANTS_PLATFORM_URL": f"http://127.0.0.1:{cls.platform.server_port}",
            "GRANTS_SERVICE_TOKEN": cls.service_token,
            "GRANTS_LEASE_SECONDS": "1",
            "GRANTS_POLL_SECONDS": ".05",
        }
        cls.api = subprocess.Popen(
            [
                sys.executable,
                "-m",
                "uvicorn",
                "grants.api:app",
                "--host",
                "127.0.0.1",
                "--port",
                str(api_port),
            ],
            env=cls.env,
            cwd=ROOT,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.DEVNULL,
        )

        def ready():
            try:
                return urlopen(cls.api_url + "/healthz", timeout=0.5).status == 200
            except OSError:
                return False

        until(ready)

    @classmethod
    def tearDownClass(cls):
        cls.api.terminate()
        cls.api.wait(timeout=8)
        cls.platform.shutdown()
        cls.platform.server_close()
        cls.db.close()

    def setUp(self):
        self.platform.fixture = self.fx = PlatformFixture()
        self.workers = []
        self.org = self.db.execute(
            """INSERT INTO pdr_ai_v2_company (name,"numberOfEmployees") VALUES (%s,'1-10')
                                    RETURNING id""",
            ("Worker process test " + uuid4().hex,),
        ).fetchone()["id"]
        self.actor = {"orgId": str(self.org), "userId": "writer", "role": "member"}
        self.reviewer = {"orgId": str(self.org), "userId": "reviewer", "role": "admin"}

    def tearDown(self):
        self.fx.release.set()
        for p in self.workers:
            if p.poll() is None:
                p.kill()
            p.wait(timeout=5)
        self.db.execute("DELETE FROM pdr_ai_v2_company WHERE id=%s", (self.org,))

    def worker(self):
        p = subprocess.Popen(
            [sys.executable, "-m", "grants.worker"], env=self.env, cwd=ROOT
        )
        self.workers.append(p)
        return p

    def request(self, path, body=None, actor=None, *, status=200):
        req = Request(
            self.api_url + "/v1/request",
            data=json.dumps(
                {
                    "actor": actor or self.actor,
                    "method": "GET" if body is None else "POST",
                    "path": path,
                    "body": body or {},
                }
            ).encode(),
            headers={
                "Authorization": "Bearer " + self.service_token,
                "Content-Type": "application/json",
            },
        )
        try:
            with urlopen(req, timeout=12) as res:
                result, got = json.load(res), res.status
        except HTTPError as e:
            result, got = json.load(e), e.code
        self.assertEqual(got, status, result)
        return result

    def state(self, run, status):
        return until(
            lambda: self.db.execute(
                f"SELECT * FROM {RUN} WHERE id=%s AND status=%s", (run, status)
            ).fetchone()
        )

    def scalar(self, query, *params):
        return next(iter(self.db.execute(query, params).fetchone().values()))

    def draft(self, n=2, *, enqueue=True):
        app = uuid4().hex
        self.db.execute(
            f"INSERT INTO {APP} (id,company_id,title,created_by_user_id) VALUES (%s,%s,'Sponsor support','writer')",
            (app, self.org),
        )
        ids = []
        for i in range(n):
            sid = uuid4().hex
            self.db.execute(
                f"""INSERT INTO {SEC} (id,company_id,application_id,position,key,question)
                              VALUES (%s,%s,%s,%s,%s,'Describe the fiscal sponsor')""",
                (sid, self.org, app, i, str(i)),
            )
            ids.append(sid)
        if not enqueue:
            return app, ids
        row = self.request("/applications/" + app + "/draft", {}, status=202)["run"]
        return row["id"], ids

    def qualify(self, eligibility="Signed sponsor agreement"):
        oid = uuid4().hex
        self.db.execute(
            f"""INSERT INTO {OPP} (id,company_id,source,external_id,title,funder,eligibility,created_by_user_id)
                            VALUES (%s,%s,'manual',%s,'Sponsor grant','City fund',%s,'writer')""",
            (oid, self.org, oid, eligibility),
        )
        row = self.request(f"/funders/{oid}/qualify", {}, status=202)["run"]
        return row["id"]

    def pending(self, run, rev):
        until(
            lambda: self.scalar(
                f"""SELECT count(*) FROM {REV} q JOIN {RUN} r ON r.id=q.run_id WHERE q.run_id=%s
                                      AND q.revision=%s AND q.decision IS NULL AND r.status='waiting'""",
                run,
                rev,
            )
        )
        return self.request("/runs/" + run, actor=self.reviewer)["run"]["reviewRequest"]

    def decide(self, run, req, decision, **kwargs):
        data = {
            "requestId": req["id"],
            "revision": req["revision"],
            "decision": decision,
        }
        if decision == "revise":
            data["feedback"] = "Recheck the signed sponsorship agreement."
        return self.request(
            f"/runs/{run}/decisions", data, kwargs.pop("actor", self.reviewer), **kwargs
        )

    def debit(self, run, amount):
        self.assertEqual(
            self.scalar(
                "SELECT count(*) FROM pdr_ai_v2_token_transactions WHERE reference_id=%s AND amount=%s",
                run,
                -amount,
            ),
            1,
        )
        self.assertEqual(
            self.scalar(f"SELECT credits_used FROM {RUN} WHERE id=%s", run), amount
        )
        self.assertEqual(
            self.scalar(
                "SELECT sum(operation_count) FROM pdr_ai_v2_token_usage_daily WHERE company_id=%s",
                self.org,
            ),
            1,
        )
        self.assertEqual(
            self.scalar(
                "SELECT sum(tokens_used) FROM pdr_ai_v2_token_usage_daily WHERE company_id=%s",
                self.org,
            ),
            amount,
        )

    def test_atomic_dispatch_rollback(self):
        # A connection-local trigger is unavailable on a persistent table. Use a
        # uniquely named trigger restricted to this test's tenant; always remove it.
        app, _ = self.draft(1, enqueue=False)
        name = "fault_" + uuid4().hex
        self.db.execute(f"""
          CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql AS $$
          BEGIN
            IF EXISTS (SELECT 1 FROM {RUN} WHERE id=NEW.run_id AND company_id={int(self.org)}) THEN
              RAISE EXCEPTION 'injected dispatch insertion failure';
            END IF;
            RETURN NEW;
          END; $$""")
        try:
            self.db.execute(
                f"CREATE TRIGGER {name} BEFORE INSERT ON {JOB} FOR EACH ROW EXECUTE FUNCTION {name}()"
            )
            self.request("/applications/" + app + "/draft", {}, status=500)
            self.assertEqual(
                self.scalar(
                    f"SELECT count(*) FROM {RUN} WHERE company_id=%s", self.org
                ),
                0,
            )
        finally:
            self.db.execute(f"DROP FUNCTION {name}() CASCADE")
        run = self.request("/applications/" + app + "/draft", {}, status=202)["run"][
            "id"
        ]
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {JOB} WHERE run_id=%s", run), 1
        )
        self.worker()
        self.state(run, "completed")
        print(
            f"run {run}: injected dispatch INSERT failure rolled back the run; retry accepted with one durable dispatch; worker started after response and completed.",
            flush=True,
        )

    def test_ack_lost_after_product_commit(self):
        run, ids = self.draft(1)
        self.db.execute(
            "INSERT INTO pdr_ai_v2_token_accounts (company_id) VALUES (%s)", (self.org,)
        )
        with self.db.transaction():
            # Keep finalization blocked *after* the separate product/receipt transaction commits.
            self.db.execute(
                "SELECT id FROM pdr_ai_v2_token_accounts WHERE company_id=%s FOR UPDATE",
                (self.org,),
            )
            old = self.worker()
            until(
                lambda: self.scalar(f"SELECT count(*) FROM {CP} WHERE run_id=%s", run)
            )
            self.assertEqual(
                self.scalar(f"SELECT status FROM {RUN} WHERE id=%s", run), "running"
            )
            self.assertEqual(
                self.scalar(f"SELECT status FROM {SEC} WHERE id=%s", ids[0]), "drafted"
            )
            old.kill()
            old.wait(timeout=3)
        self.worker()
        self.state(run, "completed")
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {CP} WHERE run_id=%s", run), 1
        )
        self.assertEqual(list(self.fx.calls.values()), [1])
        self.debit(run, 1500)
        print(
            f"run {run}: killed after persisted draft + checkpoint, before settlement acknowledgement. Replay skipped the model and product write; one section, one 1500 debit and one daily operation.",
            flush=True,
        )

    def test_killed_mid_section_and_duplicate_workers(self):
        run, ids = self.draft()
        accepted_input = self.scalar(f"SELECT input FROM {RUN} WHERE id=%s", run)
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {JOB} WHERE run_id=%s", run), 1
        )
        self.fx.pause = "draft:" + ids[1]
        first = self.worker()
        self.assertTrue(self.fx.blocked.wait(10))
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {CP} WHERE run_id=%s", run), 1
        )
        token = self.scalar(f"SELECT lease_token FROM {JOB} WHERE run_id=%s", run)
        first.kill()
        first.wait(timeout=3)
        self.worker()
        self.worker()
        self.state(run, "completed")
        self.fx.release.set()
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {CP} WHERE run_id=%s", run), 2
        )
        self.assertEqual(
            self.scalar(
                f"SELECT count(*) FROM {SEC} WHERE id=ANY(%s) AND status='drafted'", ids
            ),
            2,
        )
        self.assertEqual(len(self.fx.responses), 2)
        self.assertEqual(sorted(self.fx.calls.values()), [1, 2])
        self.assertEqual(
            self.scalar(f"SELECT input FROM {RUN} WHERE id=%s", run), accepted_input
        )
        self.debit(run, 3000)
        with self.db.transaction(), self.assertRaises(Superseded):
            fence(self.db, run, token)
        print(
            f"run {run}: client closed at acceptance; first of 2 sections checkpointed, SIGKILL during 2nd provider response; "
            "2 replacement workers, 2 drafts, 2 checkpoints, 2 fixture model receipts, 1 debit/daily usage of 3000.",
            flush=True,
        )

    def test_obsolete_worker_and_user_edit(self):
        run, ids = self.draft(1)
        self.fx.pause = "draft:" + ids[0]
        old = self.worker()
        self.assertTrue(self.fx.blocked.wait(10))
        os.kill(old.pid, signal.SIGSTOP)
        self.db.execute(
            f"UPDATE {SEC} SET draft='Keep this user edit',status='edited',updated_at=now() WHERE id=%s",
            (ids[0],),
        )
        self.worker()
        self.assertIn("changed", self.state(run, "failed")["error"])
        os.kill(old.pid, signal.SIGCONT)
        self.fx.release.set()
        old.terminate()
        old.wait(timeout=4)
        self.assertEqual(
            self.scalar(f"SELECT draft FROM {SEC} WHERE id=%s", ids[0]),
            "Keep this user edit",
        )
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {CP} WHERE run_id=%s", run), 0
        )
        self.assertEqual(
            self.scalar(
                "SELECT count(*) FROM pdr_ai_v2_token_transactions WHERE reference_id=%s",
                run,
            ),
            0,
        )
        print(
            f"run {run}: SIGSTOP old generation; user edited target; replacement refused obsolete input; "
            "SIGCONT old generation; manual edit retained, 0 checkpoints/debits.",
            flush=True,
        )

    def test_dispatch_survives_platform_startup(self):
        run, ids = self.draft(1)
        original = Handler.do_POST

        def starting(handler):
            handler.rfile.read(int(handler.headers["Content-Length"]))
            body = b'{"error":"Platform is starting"}'
            handler.send_response(503)
            handler.send_header("Content-Length", str(len(body)))
            handler.end_headers()
            handler.wfile.write(body)

        # Start at the old retry cutoff. Recovery must also survive a new
        # worker process while the unavailable job is sleeping.
        self.db.execute(f"UPDATE {JOB} SET attempts=4 WHERE run_id=%s", (run,))
        Handler.do_POST = starting
        try:
            worker = self.worker()
            until(
                lambda: (
                    self.scalar(f"SELECT attempts FROM {JOB} WHERE run_id=%s", run) == 5
                )
            )
            worker.terminate()
            worker.wait(timeout=4)
        finally:
            Handler.do_POST = original
        self.assertEqual(sum(self.fx.calls.values()), 0)
        self.db.execute(f"UPDATE {JOB} SET available_at=now() WHERE run_id=%s", (run,))
        self.worker()
        self.state(run, "completed")
        self.debit(run, 1500)
        self.assertEqual(
            self.scalar(f"SELECT status FROM {SEC} WHERE id=%s", ids[0]), "drafted"
        )
        print(
            f"run {run}: platform unavailable at retry five, dispatch retained; "
            "new process resumed on recovery and charged once.",
            flush=True,
        )

    def test_superseded_worker_cannot_start_model_after_retrieval(self):
        run, ids = self.draft(1)
        original = self.fx.respond

        def block_retrieval(actor, operation, payload):
            if operation == "retrieve":
                self.fx.blocked.set()
                self.fx.release.wait(15)
            return original(actor, operation, payload)

        self.fx.respond = block_retrieval
        old = self.worker()
        self.assertTrue(self.fx.blocked.wait(12))
        os.kill(old.pid, signal.SIGSTOP)
        self.db.execute(
            f"UPDATE {SEC} SET draft='Keep this edit',status='edited',updated_at=now() WHERE id=%s",
            (ids[0],),
        )
        self.worker()
        self.assertIn("changed", self.state(run, "failed")["error"])
        self.fx.release.set()
        os.kill(old.pid, signal.SIGCONT)
        # SIGTERM requests exit after the in-progress delivery has finished.
        old.terminate()
        old.wait(timeout=6)
        self.assertEqual(sum(self.fx.calls.values()), 0)
        self.assertEqual(
            self.scalar(f"SELECT draft FROM {SEC} WHERE id=%s", ids[0]),
            "Keep this edit",
        )
        print(
            f"run {run}: paused during retrieval, successor rejected writer edit, "
            "resumed worker started zero model calls.",
            flush=True,
        )

    def test_slow_approval_renews_and_successor_alone_opens_draft(self):
        run = self.qualify()
        original = self.worker()
        request = self.pending(run, 1)
        original.kill()
        original.wait(timeout=3)
        self.decide(run, request, "approve")
        attempts = []
        respond = self.fx.respond

        def slow_role(actor, operation, payload):
            if operation == "member" and actor["userId"] == self.reviewer["userId"]:
                attempts.append(actor["userId"])
                if len(attempts) == 1:
                    self.fx.blocked.set()
                    self.fx.release.wait(15)
                else:
                    time.sleep(1.5)  # The replacement must renew the one-second lease.
            return respond(actor, operation, payload)

        self.fx.respond = slow_role
        interrupted = self.worker()
        self.assertTrue(self.fx.blocked.wait(8))
        first = self.db.execute(
            f"SELECT lease_token,lease_until FROM {JOB} WHERE run_id=%s", (run,)
        ).fetchone()
        time.sleep(1.25)
        next_lease = self.db.execute(
            f"SELECT lease_token,lease_until,lease_until>clock_timestamp() AS fresh FROM {JOB} WHERE run_id=%s",
            (run,),
        ).fetchone()
        self.assertTrue(next_lease["fresh"])
        self.assertGreater(next_lease["lease_until"], first["lease_until"])
        self.assertEqual(next_lease["lease_token"], first["lease_token"])
        interrupted.kill()
        interrupted.wait(timeout=3)
        self.fx.release.set()
        successor = self.worker()
        self.assertNotEqual(interrupted.pid, successor.pid)
        row = self.state(run, "completed")
        self.assertEqual(row["summary"]["outcome"], "approved")
        self.assertEqual(len(attempts), 2)
        self.assertEqual(
            self.scalar(
                f"SELECT count(*) FROM {APP} WHERE opportunity_id=%s",
                row["input"]["opportunityId"],
            ),
            1,
        )
        self.debit(run, 2000)
        print(
            f"run {run}: slow reviewer lookup renewed its one-second lease; killed PID {interrupted.pid}, replacement {successor.pid} approved one draft and debit.",
            flush=True,
        )

    def test_reviewer_restart_early_decision_and_lost_ack(self):
        run = self.qualify()
        self.fx.pause = "assess:1"
        first = self.worker()
        self.assertTrue(self.fx.blocked.wait(8))
        first.kill()
        first.wait(timeout=3)
        self.fx.release.set()
        second = self.worker()
        q1 = self.pending(run, 1)
        self.assertTrue(q1["assessment"]["eligible"])
        self.assertEqual(q1["assessment"]["citations"][0]["documentId"], 42)
        self.decide(run, q1, "approve", actor=self.actor, status=403)
        self.fx.denied_readers.add(self.reviewer["userId"])
        self.request("/runs/" + run, actor=self.reviewer, status=403)
        self.decide(run, q1, "approve", status=403)
        self.fx.denied_readers.clear()
        second.kill()
        second.wait(timeout=3)
        self.decide(run, q1, "revise")
        third = self.worker()
        q2 = self.pending(run, 2)
        self.decide(run, q1, "approve", status=409)
        third.kill()
        third.wait(timeout=3)
        self.decide(run, q2, "approve")
        self.worker()
        self.worker()
        done = self.state(run, "completed")
        self.decide(run, q2, "approve")  # replay after caller lost the acknowledgement
        self.decide(run, q1, "approve", status=409)
        self.assertTrue(done["application_id"])
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {APP} WHERE company_id=%s", self.org), 1
        )
        self.assertEqual(
            self.scalar(
                f"SELECT count(*) FROM {CP} WHERE run_id=%s AND step_key='start-draft'",
                run,
            ),
            1,
        )
        self.assertEqual(sorted(self.fx.calls.values()), [1, 2])
        self.debit(run, 2000)
        print(
            f"run {run}: killed during assessment and wait; revision 1 accepted with worker offline, "
            f"stale/unauthorized approval denied; revision 2 approved offline and redelivered; one linked draft {done['application_id']}, 1 debit of 2000.",
            flush=True,
        )

    def test_historical_funder_plan_hides_unreadable_profile_terms(self):
        from psycopg.types.json import Jsonb

        for summary in (
            {"headline": "2 found"},
            {"headline": "2 found", "sourceDocumentIds": [42]},
        ):
            run = uuid4().hex
            steps = [
                {
                    "id": "plan",
                    "label": "Planning the search",
                    "status": "done",
                    "detail": "Confidential initiative",
                }
            ]
            self.db.execute(
                f"""INSERT INTO {RUN} (id,kind,user_id,status,company_id,steps,summary)
                               VALUES (%s,'funders','writer','completed',%s,%s,%s)""",
                (run, self.org, Jsonb(steps), Jsonb(summary)),
            )
            self.fx.denied_readers.add("reviewer")
            narrow = self.request("/runs/" + run, actor=self.reviewer)["run"]
            self.assertIsNone(narrow["steps"][0]["detail"])
            self.assertEqual(narrow["headline"], "2 found")
            self.fx.denied_readers.clear()
            self.assertEqual(
                self.request("/runs/" + run, actor=self.actor)["run"]["steps"][0][
                    "detail"
                ],
                "Confidential initiative",
            )
        print(
            "Legacy and current funder plans redacted unreadable profile keywords while retaining counts.",
            flush=True,
        )

    def test_decision_and_approved_effect_recheck_current_authority(self):
        running = self.worker()
        ineligible = self.qualify(eligibility=None)
        denied = self.pending(ineligible, 1)
        self.assertFalse(denied["assessment"]["eligible"])
        self.assertNotIn("approve", denied["choices"])
        self.decide(ineligible, denied, "approve", status=400)
        self.decide(ineligible, denied, "decline")
        self.state(ineligible, "completed")
        run = self.qualify()
        req = self.pending(run, 1)
        running.kill()
        running.wait(timeout=3)
        self.decide(run, req, "approve")
        self.fx.reviewers.clear()
        self.worker()
        self.assertIn("permission", self.state(run, "failed")["error"])
        self.assertEqual(
            self.scalar(f"SELECT count(*) FROM {APP} WHERE company_id=%s", self.org), 0
        )
        print(
            f"run {ineligible}: no eligibility criteria, approval refused. Run {run}: approver lost role after decision, draft gate rechecked and produced 0 drafts.",
            flush=True,
        )

    def test_decline_expiry_and_revision_limit(self):
        self.worker()
        for outcome in ("decline", "expired", "revision_limit"):
            run = self.qualify()
            req = self.pending(run, 1)
            if outcome == "expired":
                with self.db.transaction():
                    self.db.execute(
                        f"UPDATE {JOB} SET available_at=now()-interval '1 second' WHERE run_id=%s",
                        (run,),
                    )
                    self.db.execute(
                        f"UPDATE {REV} SET deadline=now()-interval '1 second' WHERE id=%s",
                        (req["id"],),
                    )
                self.decide(run, req, "approve", status=409)
            elif outcome == "revision_limit":
                for rev in range(1, 4):
                    self.decide(run, self.pending(run, rev), "revise")
            else:
                self.decide(run, req, "decline")
            row = self.state(run, "completed")
            self.assertEqual(row["summary"]["outcome"], outcome)
            self.assertIsNone(row["application_id"])
            self.assertEqual(
                self.scalar(
                    f"SELECT count(*) FROM {CP} WHERE run_id=%s AND step_key='start-draft'",
                    run,
                ),
                0,
            )
            print(f"run {run}: {outcome} terminal; 0 approved drafts.", flush=True)


if __name__ == "__main__":
    unittest.main(verbosity=2)
