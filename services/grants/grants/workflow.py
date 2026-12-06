"""The Grants author's workflow. Each product effect and its receipt commit together."""

from psycopg.types.json import Jsonb

from . import platform, stages, stages_writes
from .runtime import (
    APP,
    COST,
    CP,
    JOB,
    OPP,
    REV,
    REVIEWERS,
    RUN,
    SEC,
    RunError,
    find_run,
    fingerprint,
    get_opportunity,
    opportunity_version,
    review_request,
    step,
    uid,
)


class Superseded(Exception):
    """This delivery has lost its lease and must have no further effects."""


def fence(conn, run_id, token):
    owned = conn.execute(
        f"SELECT lease_token, lease_until > clock_timestamp() AS fresh FROM {JOB} WHERE run_id=%s FOR UPDATE",
        (run_id,),
    ).fetchone()
    if not owned or owned["lease_token"] != token or not owned["fresh"]:
        raise Superseded()


def receipt(conn, run_id, key):
    row = conn.execute(
        f"SELECT result FROM {CP} WHERE run_id=%s AND step_key=%s", (run_id, key)
    ).fetchone()
    return row["result"] if row else None


def save(conn, run_id, key, result):
    conn.execute(
        f"INSERT INTO {CP} (run_id,step_key,result) VALUES (%s,%s,%s)",
        (run_id, key, Jsonb(result)),
    )


def progress(conn, run, keys, status, detail=None):
    for entry in run["steps"]:
        if entry["id"] in keys:
            entry.update(status=status, detail=detail)
    conn.execute(
        f"UPDATE {RUN} SET steps=%s, updated_at=clock_timestamp() WHERE id=%s",
        (Jsonb(run["steps"]), run["id"]),
    )


def guard_inputs(conn, run, item):
    args = run["input"]
    org = run["company_id"]
    if run["kind"] == "qualify":
        row = get_opportunity(conn, org, args["opportunityId"], lock=True)
        if opportunity_version(row) != args["opportunityVersion"]:
            raise RunError(409, "The funder has changed since this assessment")
    elif run["application_id"]:
        row = conn.execute(
            f"SELECT * FROM {APP} WHERE company_id=%s AND id=%s FOR UPDATE",
            (org, run["application_id"]),
        ).fetchone()
        if not row or fingerprint(row) != run.get(
            "expectedApplicationVersion", args["applicationVersion"]
        ):
            raise RunError(
                409,
                "The application changed during this run. Your edits were preserved.",
            )
        expected = args["sectionVersions"]
        params = [org, run["application_id"]]
        stmt = f"SELECT * FROM {SEC} WHERE company_id=%s AND application_id=%s"
        if item.get("sectionId"):
            params.append(item["sectionId"])
            stmt += " AND id=%s"
            expected = {item["sectionId"]: expected[item["sectionId"]]}
        actual = conn.execute(stmt + " ORDER BY id FOR UPDATE", params).fetchall()
        if {s["id"]: fingerprint(s) for s in actual} != expected:
            raise RunError(
                409, "The sections changed during this run. Your edits were preserved."
            )


def run_item(conn, actor, run, token, item, keys, *, assessing=False):
    """Check the target before calling providers and again under the effect transaction."""
    key = item["key"]
    run_id = run["id"]
    with conn.transaction():
        fence(conn, run_id, token)
        existing = receipt(conn, run_id, key)
        if existing is not None:
            if "applicationVersionAfter" in existing:
                run["expectedApplicationVersion"] = existing["applicationVersionAfter"]
                return existing["effect"]
            return existing
        guard_inputs(conn, run, item)
        progress(conn, run, keys, "running")
    scoped = {**actor, "stepId": key, "leaseToken": token}
    result = stages.compute(conn, scoped, run, item)
    stages.validate_access(scoped, result)
    with conn.transaction():
        fence(conn, run_id, token)
        guard_inputs(conn, run, item)
        checkpoint = None
        if assessing:
            summary = result
        else:
            summary = stages_writes.apply(conn, scoped, run, item, result)
            if run["application_id"]:
                # The next section may depend on readiness/requirements updated by this
                # step. Capture only this transaction's own new application version.
                app = conn.execute(
                    f"SELECT * FROM {APP} WHERE company_id=%s AND id=%s",
                    (run["company_id"], run["application_id"]),
                ).fetchone()
                run["expectedApplicationVersion"] = fingerprint(app)
                checkpoint = {
                    "effect": summary,
                    "applicationVersionAfter": run["expectedApplicationVersion"],
                }
        save(conn, run_id, key, checkpoint or summary)
        details = summary.get("details", {})
        if details:
            for k in keys:
                progress(conn, run, [k], "done", details.get(k))
        else:
            progress(
                conn,
                run,
                keys,
                "done",
                summary.get("headline") or summary.get("summary"),
            )
        return summary


def debit(conn, org_id, run_id, kind, amount, enforce):
    """Same token account, transaction and UTC daily aggregate as the LaunchStack credit port."""
    if not amount:
        return
    account = "pdr_ai_v2_token_accounts"
    if not enforce:
        conn.execute(
            f"INSERT INTO {account} (company_id) VALUES (%s) ON CONFLICT(company_id) DO NOTHING",
            (org_id,),
        )
    balance = conn.execute(
        f"""UPDATE {account} SET balance_tokens=balance_tokens-%s,
                                lifetime_tokens_used=lifetime_tokens_used+%s,updated_at=now()
                                WHERE company_id=%s AND (NOT %s OR balance_tokens >= %s) RETURNING balance_tokens""",
        (amount, amount, org_id, enforce, amount),
    ).fetchone()
    if not balance:
        raise RunError(402, "Insufficient credits to finalize this run")
    desc = {
        "funders": "funder search",
        "extract": "requirements",
        "draft": "section drafts",
    }.get(kind, kind)
    conn.execute(
        """INSERT INTO pdr_ai_v2_token_transactions (company_id,type,amount,balance_after,service,description,reference_id)
                    VALUES (%s,'debit',%s,%s,'proposal_writing',%s,%s)""",
        (org_id, -amount, balance["balance_tokens"], "Proposals: " + desc, run_id),
    )
    conn.execute(
        """INSERT INTO pdr_ai_v2_token_usage_daily (company_id,date,service,operation_count,tokens_used)
                    VALUES (%s,(now() AT TIME ZONE 'UTC')::date,'proposal_writing',1,%s)
                    ON CONFLICT (company_id,date,service) DO UPDATE
                    SET operation_count=pdr_ai_v2_token_usage_daily.operation_count+1,
                        tokens_used=pdr_ai_v2_token_usage_daily.tokens_used+EXCLUDED.tokens_used""",
        (org_id, amount),
    )


def finish(conn, run, summary, amount):
    """Settle and close a run in the transaction already holding its dispatch fence."""
    debit(
        conn,
        run["company_id"],
        run["id"],
        run["kind"],
        amount,
        run["input"]["meteringEnforced"],
    )
    conn.execute(
        f"""UPDATE {RUN} SET status='completed',completed_at=clock_timestamp(),
                       summary=%s::jsonb || jsonb_build_object('durationMs',floor(extract(epoch FROM (clock_timestamp()-started_at))*1000)),
                       credits_used=%s,updated_at=now() WHERE id=%s""",
        (Jsonb(summary), amount, run["id"]),
    )
    conn.execute(f"DELETE FROM {JOB} WHERE run_id=%s", (run["id"],))


def assessment_to_open(conn, actor, run_id, revision, assessment):
    if conn.execute(
        f"SELECT 1 FROM {REV} WHERE run_id=%s AND revision=%s", (run_id, revision)
    ).fetchone():
        return None
    # Platform calls may outlast a lease period. The heartbeat must be able to
    # update the dispatch row until the worker enters the product transaction.
    stages.validate_access(actor, assessment)
    return assessment


def assessment_review(conn, run, token, item, assessment, *, native=False):
    revision = item["revision"]
    with conn.transaction():
        fence(conn, run["id"], token)
        req = conn.execute(
            f"SELECT * FROM {REV} WHERE run_id=%s AND revision=%s",
            (run["id"], revision),
        ).fetchone()
        if not req:
            if assessment is None:
                raise RunError(409, "The existing review request is missing")
            req = conn.execute(
                f"""INSERT INTO {REV} (id,run_id,revision,assessment,deadline)
                                   VALUES (%s,%s,%s,%s,clock_timestamp()+interval '7 days') RETURNING *""",
                (uid(), run["id"], revision, Jsonb(assessment)),
            ).fetchone()
            run["steps"].append(
                step("review:" + str(revision), "Review assessment " + str(revision))
            )
        if not req["decision"]:
            expired = conn.execute(
                f"""UPDATE {REV} SET decision='expired',decided_at=clock_timestamp()
                                       WHERE id=%s AND deadline<=clock_timestamp() AND decision IS NULL RETURNING *""",
                (req["id"],),
            ).fetchone()
            if expired:
                req = expired
            else:
                progress(conn, run, ["review:" + str(revision)], "waiting")
                conn.execute(
                    f"UPDATE {RUN} SET status='waiting' WHERE id=%s", (run["id"],)
                )
                conn.execute(
                    f"""UPDATE {JOB} SET lease_token=NULL,lease_until=NULL,
                                        available_at=CASE WHEN %s THEN 'infinity'::timestamptz ELSE %s END
                                        WHERE run_id=%s""",
                    (native, req["deadline"], run["id"]),
                )
                return None
        progress(conn, run, ["review:" + str(revision)], "done", req["decision"])
        return req


def authorize_draft(actor, req):
    if (
        req["decided_at"] is None
        or req["decided_at"] >= req["deadline"]
        or not req["assessment"]["eligible"]
    ):
        raise RunError(
            409, "Approval no longer matches the current eligible assessment"
        )
    reviewer = {"orgId": actor["orgId"], "userId": req["reviewer"]}
    if platform.call(reviewer, "member", {})["role"] not in REVIEWERS:
        raise RunError(403, "The reviewer no longer has permission to approve")
    stages.validate_access(reviewer, req["assessment"])
    stages.validate_access(actor, req["assessment"])


def approved_draft(conn, actor, run, req):
    oid = run["input"]["opportunityId"]
    opp = get_opportunity(conn, actor["orgId"], oid, lock=True)
    if opportunity_version(opp) != run["input"]["opportunityVersion"]:
        raise RunError(409, "The funder has changed since this assessment")
    product_id = uid()
    conn.execute(
        f"""INSERT INTO {APP}
                    (id,company_id,opportunity_id,title,funder,deadline,request_text,request_url,created_by_user_id,owner_user_id)
                    VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
        (
            product_id,
            actor["orgId"],
            oid,
            opp["title"],
            opp["funder"],
            opp["closes_on"],
            opp["summary"],
            opp["url"],
            actor["userId"],
            actor["userId"],
        ),
    )
    conn.execute(
        f"UPDATE {OPP} SET status='applied',updated_at=now() WHERE company_id=%s AND id=%s",
        (actor["orgId"], oid),
    )
    conn.execute(
        f"UPDATE {RUN} SET application_id=%s WHERE id=%s", (product_id, run["id"])
    )
    summary = {
        "headline": "Approved draft opened",
        "outcome": "approved",
        "applicationId": product_id,
        "reviewRequestId": req["id"],
        "revision": req["revision"],
    }
    save(conn, run["id"], "start-draft", summary)
    return summary


def finish_assessment(conn, actor, run, token, req):
    if req["decision"] == "approve":
        authorize_draft(actor, req)
    with conn.transaction():
        fence(conn, run["id"], token)
        # HTTP decisions and review creation also take this dispatch lock. The
        # approved contents and the reviewer must still match the checked snapshot.
        if review_request(conn, run["id"]) != req:
            raise RunError(409, "The decision no longer matches the current assessment")
        if req["decision"] == "approve":
            summary = approved_draft(conn, actor, run, req)
        else:
            outcome = req["decision"]
            if outcome == "revise" and req["revision"] == 3:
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
                "revision": req["revision"],
            }
        finish(conn, run, summary, COST["qualify"])
        return summary


def qualify(conn, actor, run, token):
    feedback = None
    for revision in range(1, 4):
        key = f"assess:{revision}"
        if not any(s["id"] == key for s in run["steps"]):
            run["steps"].append(step(key, f"Assess eligibility (revision {revision})"))
        item = {
            "key": key,
            "kind": "qualify",
            "revision": revision,
            "opportunityId": run["input"]["opportunityId"],
            "feedback": feedback,
        }
        assessment = run_item(conn, actor, run, token, item, [key], assessing=True)
        checked = assessment_to_open(conn, actor, run["id"], revision, assessment)
        req = assessment_review(conn, run, token, item, checked)
        if req is None:  # This worker is free until a decision or the deadline.
            return
        if req["decision"] == "revise" and revision < 3:
            feedback = req["feedback"]
            continue
        finish_assessment(conn, actor, run, token, req)
        return


def execute(conn, run_id, org_id, token):
    run = find_run(conn, org_id, run_id)
    if run["input"].get("workflowVersion") != 1:
        raise RunError(409, "This worker cannot execute this workflow version")
    actor = {"orgId": str(org_id), "userId": run["user_id"], "runId": run_id}
    platform.call(actor, "member", {})
    kind = run["kind"]
    if kind == "qualify":
        return qualify(conn, actor, run, token)
    if kind in ("draft", "rewrite"):
        summaries = []
        for sid in run["input"]["sectionIds"]:
            key = kind + ":" + sid
            step_key = key if kind == "draft" else "rewrite"
            item = {"key": key, "kind": kind, "sectionId": sid}
            summaries.append(run_item(conn, actor, run, token, item, [step_key]))
        if kind == "draft":
            n = len(summaries)
            summary = {
                "headline": f"{n} section{'s' if n != 1 else ''} drafted",
                "counts": {"drafted": n},
            }
            amount = COST[kind] * n
        else:
            summary, amount = summaries[0], COST[kind]
    else:
        summary = run_item(
            conn,
            actor,
            run,
            token,
            {"key": kind, "kind": kind},
            [s["id"] for s in run["steps"]],
        )
        amount = COST[kind]
    with conn.transaction():
        fence(conn, run["id"], token)
        finish(conn, run, summary, amount)
