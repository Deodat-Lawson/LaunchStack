"""Admission and authenticated HTTP operations on durable Grants runs."""

import hashlib
import json
import os
import re
from datetime import UTC, datetime
from uuid import uuid4

from psycopg.types.json import Jsonb

from . import platform

P = "pdr_ai_v2_proposal_"
RUN = P + "runs"
JOB = P + "dispatch"
CP = P + "checkpoints"
REV = P + "review_requests"
OUTBOX = P + "outbox"
SUBMISSIONS = P + "submissions"
REVISIONS = {"inngest": "grants-inngest-v1", "poller": "grants-poller-v1"}
APP = P + "applications"
SEC = P + "sections"
OPP = P + "opportunities"

COST = {
    "funders": 2000,
    "extract": 1000,
    "draft": 1500,
    "rewrite": 1000,
    "review": 2000,
    "qualify": 2000,
}
REVIEWERS = {"grants_reviewer", "admin", "owner"}
LABELS = {
    "funders": [
        ("plan", "Planning the search"),
        ("search", "Searching Grants.gov and the web"),
        ("score", "Scoring fit"),
        ("save", "Saving funders"),
    ],
    "extract": [
        ("read", "Reading the request"),
        ("extract", "Extracting requirements"),
        ("checklist", "Building the checklist"),
    ],
    "review": [("check", "Checking the checklist"), ("review", "Reviewing the drafts")],
    "qualify": [("assess:1", "Assess eligibility")],
}


class RunError(Exception):
    def __init__(self, status, message, **extra):
        super().__init__(message)
        self.status = status
        self.extra = extra


def uid():
    return uuid4().hex


def iso(value):
    return (
        value.astimezone(UTC).isoformat(timespec="milliseconds").replace("+00:00", "Z")
        if value
        else None
    )


def fingerprint(value):
    return hashlib.sha256(
        json.dumps(value, default=str, sort_keys=True, separators=(",", ":")).encode()
    ).hexdigest()


def step(key, label):
    return {"id": key, "label": label, "status": "waiting", "detail": None}


def run_dto(row):
    return {
        "id": row["id"],
        "kind": row["kind"],
        "status": row["status"],
        "applicationId": row["application_id"],
        "startedAt": iso(row["started_at"] or row["created_at"]),
        "completedAt": iso(row["completed_at"]),
        "steps": [
            {k: s.get(k) for k in ("id", "label", "status", "detail")}
            for s in row["steps"]
        ],
        "headline": (row["summary"] or {}).get("headline"),
        "error": row["error"],
        "credits": row["credits_used"],
    }


def get_opportunity(conn, org_id, oid, *, lock=False):
    row = conn.execute(
        f"SELECT * FROM {OPP} WHERE company_id=%s AND id=%s"
        + (" FOR UPDATE" if lock else ""),
        (org_id, oid),
    ).fetchone()
    if not row:
        raise RunError(404, "Funder not found")
    return row


def opportunity_version(row):
    # Status and discovery timestamps may change independently of the assessed material.
    return fingerprint(
        {
            k: v
            for k, v in row.items()
            if k not in ("status", "updated_at", "created_at", "run_id")
        }
    )


def find_run(conn, org_id, run_id):
    row = conn.execute(
        f"SELECT * FROM {RUN} WHERE company_id=%s AND id=%s", (org_id, run_id)
    ).fetchone()
    if not row:
        raise RunError(404, "Run not found")
    return row


def review_request(conn, run_id, *, lock=False):
    return conn.execute(
        f"SELECT * FROM {REV} WHERE run_id=%s ORDER BY revision DESC LIMIT 1"
        + (" FOR UPDATE" if lock else ""),
        (run_id,),
    ).fetchone()


def authorize_review(actor, assessment):
    from . import stages

    try:
        stages.validate_access(actor, assessment)
    except PermissionError as exc:
        raise RunError(403, str(exc)) from exc


def detailed_runs(conn, actor, rows, *, single=False):
    """One source-scope lookup for an entire history page, including protected search terms."""
    from .domain import application_references, readable_records

    org_id = actor["orgId"]
    _, applications = application_references(
        conn, org_id, {r["application_id"] for r in rows if r["application_id"]}
    )
    qualification_ids = [r["id"] for r in rows if r["kind"] == "qualify"]
    requests = {}
    if qualification_ids:
        requests = {
            req["run_id"]: req
            for req in conn.execute(
                f"""SELECT DISTINCT ON (run_id) * FROM {REV} WHERE run_id=ANY(%s)
                    ORDER BY run_id, revision DESC""",
                (qualification_ids,),
            ).fetchall()
        }
    # Prefix the keys: a funder's generated terms may be concealed even when
    # the run itself is visible. Older generated terms have no source proof.
    needs = {("app", key): value for key, value in applications.items()}
    for run_id, req in requests.items():
        assessment = req["assessment"]
        needs[("review", run_id)] = (
            set(assessment["sourceDocumentIds"]),
            assessment.get("requireAll", False),
        )
    for row in rows:
        if row["kind"] == "funders" and not (row["input"].get("funders") or {}).get(
            "keywords"
        ):
            proof = (row["summary"] or {}).get("sourceDocumentIds")
            needs[("plan", row["id"])] = (set(proof or []), proof is None)
    visible = readable_records(actor, needs)
    result = []
    for row in rows:
        run_id = row["id"]
        if row["application_id"] and ("app", row["application_id"]) not in visible:
            if single:
                raise RunError(404, "Application not found")
            continue
        req = requests.get(run_id)
        if req and ("review", run_id) not in visible:
            if single:
                raise RunError(403, "This assessment uses evidence you cannot read")
            continue
        dto = run_dto(row)
        if ("plan", run_id) in needs and ("plan", run_id) not in visible:
            for entry in dto["steps"]:
                if entry["id"] == "plan":
                    entry["detail"] = None
        if req:
            dto["reviewRequest"] = {
                "id": req["id"],
                "revision": req["revision"],
                "assessment": req["assessment"],
                "choices": choices(req["assessment"]),
                "deadline": iso(req["deadline"]),
                "decision": req["decision"],
                "canDecide": actor.get("role") in REVIEWERS
                and not req["decision"]
                and req["deadline"] > datetime.now(UTC)
                and row["status"] == "waiting",
            }
        result.append(dto)
    return result


def detail(conn, actor, row):
    return detailed_runs(conn, actor, [row], single=True)[0]


def choices(assessment):
    return (
        ["revise", "decline", "approve"]
        if assessment["eligible"]
        else ["revise", "decline"]
    )


def funder_options(body):
    words = body.get("keywords", [])
    geography = body.get("geography", "")
    if (
        not isinstance(words, list)
        or len(words) > 8
        or any(not isinstance(v, str) or not 1 <= len(v) <= 80 for v in words)
        or not isinstance(geography, str)
        or len(geography) > 120
        or (
            "applicantType" in body
            and body["applicantType"]
            not in ("nonprofit", "small_business", "for_profit", "individual", "any")
        )
        or ("includeWeb" in body and type(body["includeWeb"]) is not bool)
    ):
        raise RunError(400, "Check the search and try again")
    result = {k: body[k] for k in ("includeWeb", "applicantType") if k in body}
    if words:
        result["keywords"] = words
    if geography.strip():
        result["geography"] = geography.strip()
    return result


def enqueue(
    conn,
    actor,
    kind,
    application_id=None,
    *,
    body=None,
    section_id=None,
    opportunity_id=None,
):
    """Caller owns the transaction: a committed run is always visible to a worker."""
    from .domain import require_application

    body = body or {}
    org_id = actor["orgId"]
    executor = os.environ.get("GRANTS_EXECUTOR", "inngest")
    if executor not in REVISIONS:
        raise RunError(503, "Grants executor is unavailable")
    args = {}
    labels = LABELS.get(kind, [])
    if application_id:
        app, sections = require_application(conn, actor, application_id, lock=True)
        args.update(applicationId=application_id, applicationVersion=fingerprint(app))
        if kind == "extract" and not (
            (app["request_text"] or "").strip() or app["request_url"]
        ):
            raise RunError(
                409,
                "Paste the funder's request or give its URL first",
                code="request_required",
            )
        if kind == "draft":
            ids = body.get("sectionIds", [])
            if (
                not isinstance(ids, list)
                or len(ids) > 40
                or any(not isinstance(v, str) or not 1 <= len(v) <= 64 for v in ids)
            ):
                raise RunError(400, "Check the sections and try again")
            targets = [
                s
                for s in sections
                if (s["id"] in ids if ids else s["status"] == "empty")
            ]
            if not targets:
                raise RunError(
                    409,
                    "Section not found"
                    if ids
                    else "Every section already has a draft; redraft one from its own menu",
                    code="nothing_to_draft",
                )
            labels = [("draft:" + s["id"], s["question"][:80]) for s in targets]
            args["sectionIds"] = [s["id"] for s in targets]
        elif kind == "rewrite":
            preset = body.get("preset")
            instruction = body.get("instruction", "")
            if (
                preset not in ("tighten", "specific", "plainer", "stronger", "custom")
                or not isinstance(instruction, str)
                or len(instruction) > 600
            ):
                raise RunError(400, "Pick a rewrite or say what to change")
            targets = [s for s in sections if s["id"] == section_id]
            if not targets:
                raise RunError(404, "Section not found")
            if not (targets[0]["draft"] or "").strip():
                raise RunError(
                    409,
                    "Write or draft the answer first, then rewrite it",
                    code="nothing_to_rewrite",
                )
            labels = [("rewrite", "Rewriting: " + targets[0]["question"][:60])]
            args["rewrite"] = {"preset": preset}
            if instruction.strip():
                args["rewrite"]["instruction"] = instruction.strip()
            args["sectionIds"] = [section_id]
        else:
            targets = sections
        args["sectionVersions"] = {s["id"]: fingerprint(s) for s in targets}
    elif kind == "funders":
        opts = funder_options(body)
        if opts.get("keywords"):
            labels = [("plan", "Using your keywords"), *labels[1:]]
        elif not conn.execute(
            """SELECT 1 FROM pdr_ai_v2_company_metadata WHERE company_id=%s
                                  AND built_at IS NOT NULL AND metadata IS NOT NULL""",
            (org_id,),
        ).fetchone():
            raise RunError(
                409,
                "Build your organisation profile first, or give keywords to search for",
                code="profile_required",
            )
        args["funders"] = opts
    elif kind == "qualify":
        opp = get_opportunity(conn, org_id, opportunity_id, lock=True)
        args.update(
            opportunityId=opportunity_id, opportunityVersion=opportunity_version(opp)
        )
    else:
        raise RunError(400, "Application required")
    credits = COST[kind] * (len(args["sectionIds"]) if kind == "draft" else 1)
    preflight = platform.call(actor, "preflight", {"credits": credits})
    args.update(workflowVersion=1, meteringEnforced=preflight["meteringEnforced"])
    row = conn.execute(
        f"""INSERT INTO {RUN} (id, company_id, user_id, kind, application_id, input, steps, executor, workflow_revision)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s) RETURNING *""",
        (
            uid(),
            org_id,
            actor["userId"],
            kind,
            application_id,
            Jsonb(args),
            Jsonb([step(*l) for l in labels]),
            executor,
            REVISIONS[executor],
        ),
    ).fetchone()
    if executor == "inngest":
        conn.execute(
            f"INSERT INTO {JOB} (run_id,available_at) VALUES (%s,'infinity')",
            (row["id"],),
        )
        conn.execute(
            f"INSERT INTO {OUTBOX} (id,run_id) VALUES (%s,%s)",
            ("grants-start-" + row["id"], row["id"]),
        )
    else:
        conn.execute(f"INSERT INTO {JOB} (run_id) VALUES (%s)", (row["id"],))
    return run_dto(row)


def decide(conn, actor, run_id, body):
    if actor.get("role") not in REVIEWERS:
        raise RunError(403, "A Grants reviewer is required")
    initial = find_run(conn, actor["orgId"], run_id)
    req = review_request(conn, run_id)
    if (
        not req
        or body.get("requestId") != req["id"]
        or type(body.get("revision")) is not int
        or body["revision"] != req["revision"]
    ):
        raise RunError(409, "That assessment revision is no longer current")
    authorize_review(actor, req["assessment"])
    verdict = body.get("decision")
    feedback = body.get("feedback", "")
    if (
        verdict not in choices(req["assessment"])
        or not isinstance(feedback, str)
        or len(feedback) > 4000
    ):
        raise RunError(400, "Select a decision available for this assessment")
    # A remote access check may outlast the worker's lease. Lock only after it
    # returns, then match the authorized assessment and target to the current rows.
    authorized = req
    conn.execute(f"SELECT 1 FROM {JOB} WHERE run_id=%s FOR UPDATE", (run_id,))
    row = find_run(conn, actor["orgId"], run_id)
    req = review_request(conn, run_id, lock=True)
    if (
        not req
        or any(req[k] != authorized[k] for k in ("id", "revision", "assessment"))
        or row["input"] != initial["input"]
    ):
        raise RunError(409, "That assessment revision is no longer current")
    if req["decision"]:
        if (verdict, actor["userId"], feedback.strip()) == (
            req["decision"],
            req["reviewer"],
            req["feedback"] or "",
        ):
            return
        raise RunError(409, "This review already has a decision")
    if row["status"] != "waiting":
        raise RunError(409, "This run is no longer waiting for a decision")
    opp = get_opportunity(
        conn, actor["orgId"], row["input"]["opportunityId"], lock=True
    )
    if opportunity_version(opp) != row["input"]["opportunityVersion"]:
        raise RunError(409, "The funder has changed since this assessment")
    changed = conn.execute(
        f"""UPDATE {REV} SET decision=%s,reviewer=%s,feedback=%s,decided_at=clock_timestamp()
                                WHERE id=%s AND deadline > clock_timestamp() AND decision IS NULL RETURNING id""",
        (verdict, actor["userId"], feedback.strip(), req["id"]),
    ).fetchone()
    if not changed:
        raise RunError(409, "The review deadline has passed")
    # The review table's trigger writes the native decision notification here,
    # including decisions accepted by the previous API during a rolling upgrade.
    if row["executor"] == "poller":
        conn.execute(
            f"UPDATE {JOB} SET available_at=clock_timestamp() WHERE run_id=%s",
            (run_id,),
        )


def handle(conn, actor, method, path, body, query):

    if method == "GET":
        if path == "/runs":
            app_id = query.get("applicationId")
            sql = f"SELECT * FROM {RUN} WHERE company_id=%s"
            params = [actor["orgId"]]
            if app_id:
                sql += " AND application_id=%s"
                params.append(app_id)
            rows = conn.execute(
                sql + " ORDER BY created_at DESC LIMIT 50", params
            ).fetchall()
            return 200, {"runs": detailed_runs(conn, actor, rows)}
        match = re.fullmatch(r"/runs/([^/]+)", path)
        if match:
            return 200, {
                "run": detail(conn, actor, find_run(conn, actor["orgId"], match[1]))
            }
    if method != "POST":
        return None
    match = re.fullmatch(r"/runs/([^/]+)/decisions", path)
    if match:
        run_id = match[1]
        decide(conn, actor, run_id, body)
        # Both the authorized decision and its outbox entry are durable before
        # rendering a fresh response, which can call the remote evidence service.
        conn.commit()
        return 200, {"run": detail(conn, actor, find_run(conn, actor["orgId"], run_id))}
    return admit_submission(conn, actor, path, body)


def start(conn, actor, path, body):
    if path == "/applications":
        from .domain import create_application

        return create_application(conn, actor, body)
    if path == "/funders/search":
        return 202, {"run": enqueue(conn, actor, "funders", body=body)}
    match = re.fullmatch(r"/applications/([^/]+)/(extract|draft|review)", path)
    if match:
        return 202, {"run": enqueue(conn, actor, match[2], match[1], body=body)}
    match = re.fullmatch(r"/applications/([^/]+)/sections/([^/]+)/rewrite", path)
    if match:
        return 202, {
            "run": enqueue(
                conn, actor, "rewrite", match[1], body=body, section_id=match[2]
            )
        }
    match = re.fullmatch(r"/funders/([^/]+)/qualify", path)
    if match:
        return 202, {"run": enqueue(conn, actor, "qualify", opportunity_id=match[1])}
    return None


def admit_submission(conn, actor, path, body):
    """Bind a caller's retry key to the original targets, including compound creates."""
    header_key = actor.get("submissionKey")
    body_key = body.get("submissionKey")
    # Other Grants writes have their own ordinary CRUD semantics.
    if header_key is None and body_key is None:
        return start(conn, actor, path, body)
    if path != "/applications" and not re.fullmatch(
        r"/funders/(search|[^/]+/qualify)|/applications/[^/]+/(extract|draft|review|sections/[^/]+/rewrite)",
        path,
    ):
        return None
    if header_key is not None and body_key is not None and header_key != body_key:
        raise RunError(400, "The submission keys do not match")
    key = header_key if header_key is not None else body_key
    if (
        not isinstance(key, str)
        or not re.fullmatch(r"[!-~][ -~]{0,199}", key)
        or key.endswith(" ")
    ):
        raise RunError(400, "Supply a submission key of 1 to 200 printable characters")
    actor = {k: v for k, v in actor.items() if k != "submissionKey"}
    body = {k: v for k, v in body.items() if k != "submissionKey"}
    scope = (actor["orgId"], actor["userId"], key)
    digest = fingerprint({"path": path, "body": body})
    # A concurrent INSERT waits for the first transaction. Failures roll the
    # empty receipt back together with any partial product writes.
    reserved = conn.execute(
        f"""INSERT INTO {SUBMISSIONS} (company_id,user_id,key,digest)
            VALUES (%s,%s,%s,%s) ON CONFLICT DO NOTHING RETURNING key""",
        (*scope, digest),
    ).fetchone()
    if reserved:
        status, result = start(conn, actor, path, body)
        conn.execute(
            f"""UPDATE {SUBMISSIONS} SET run_id=%s,application_id=%s
                WHERE company_id=%s AND user_id=%s AND key=%s""",
            (
                (result.get("run") or {}).get("id"),
                (result.get("application") or {}).get("id"),
                *scope,
            ),
        )
        return status, result

    receipt = conn.execute(
        f"SELECT * FROM {SUBMISSIONS} WHERE company_id=%s AND user_id=%s AND key=%s",
        scope,
    ).fetchone()
    if receipt["digest"] != digest:
        raise RunError(409, "This submission key was used for a different request")
    run = None
    if receipt["run_id"]:
        run = detail(conn, actor, find_run(conn, actor["orgId"], receipt["run_id"]))
    if path == "/applications" and receipt["application_id"]:
        from .domain import handle as domain_request

        _, result = domain_request(
            conn, actor, "GET", "/applications/" + receipt["application_id"], {}, {}
        )
        return 201, {**result, "run": run}
    if path != "/applications" and run:
        return 202, {"run": run}
    raise RunError(410, "The original submission has been deleted")
