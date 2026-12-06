"""The Grants projection consumed by the shared workspace History feed."""

from . import domain
from .domain_views import iso


def records(conn, actor, limit, run_id=None, *, prefer_active=False):
    org = actor["orgId"]
    # History asks for a bounded window. Resolve permission for the window in
    # one call, including dependencies behind a review's private findings.
    rows = conn.execute(
        f"""
        SELECT r.id, r.kind, r.status, r.created_at, r.application_id, r.summary->>'headline' AS headline,
               COALESCE(r.completed_at,r.updated_at,r.created_at) AS at, q.assessment
        FROM {domain.RUN} r
        LEFT JOIN LATERAL (
            SELECT assessment FROM pdr_ai_v2_proposal_review_requests
            WHERE run_id=r.id ORDER BY revision DESC LIMIT 1
        ) q ON r.kind='qualify'
        WHERE r.company_id=%s {"AND r.id=%s" if run_id else ""}
        ORDER BY {"(r.status IN ('queued','running','waiting')) DESC," if prefer_active else ""} r.created_at DESC LIMIT %s
        {"FOR UPDATE OF r" if run_id else ""}""",
        (org, run_id, limit) if run_id else (org, limit),
    ).fetchall()
    app_ids = {row["application_id"] for row in rows if row["application_id"]}
    apps, needs_by_app = domain.application_references(conn, org, app_ids)
    needs = {}
    for r in rows:
        deps, missing = needs_by_app.get(r["application_id"], (set(), False))
        assessment = r["assessment"] or {}
        needs[r["id"]] = (
            deps.union(assessment.get("sourceDocumentIds") or []),
            missing or assessment.get("requireAll", False),
        )
    visible = domain.readable_records(actor, needs)
    return [
        {
            "id": r["id"],
            "kind": r["kind"],
            "status": r["status"],
            "applicationId": r["application_id"],
            "applicationTitle": apps.get(r["application_id"]),
            "headline": r["headline"],
            "at": iso(r["at"]),
            "createdAt": iso(r["created_at"]),
        }
        for r in rows
        if r["id"] in visible
    ]


def handle(conn, actor, method, tail, query):
    if method == "GET" and not tail:
        try:
            limit = min(max(int(query.get("limit", 60)), 1), 200)
        except (TypeError, ValueError, OverflowError):
            raise domain.DomainError(400, "Invalid history limit") from None
        return 200, {"rows": records(conn, actor, limit)}
    if method == "DELETE" and len(tail) == 1:
        rows = records(conn, actor, 1, tail[0])
        if not rows:
            raise domain.DomainError(404, "Run not found")
        if rows[0]["status"] not in {"completed", "failed"}:
            raise domain.DomainError(
                409, "An active Grants run cannot be removed", code="run_active"
            )
        return domain.remove(conn, domain.RUN, actor["orgId"], tail[0], "Run not found")
    raise domain.DomainError(404, "Route not found")
