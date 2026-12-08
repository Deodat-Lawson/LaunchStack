"""JSON and Markdown projections shared by the Grants API."""

import re
from datetime import UTC, date, datetime

OPEN = {"draft", "in_progress", "in_review", "ready"}


def iso(value):
    if value is None:
        return None
    if isinstance(value, datetime):
        return (
            value.astimezone(UTC)
            .isoformat(timespec="milliseconds")
            .replace("+00:00", "Z")
        )
    return value.isoformat() if isinstance(value, date) else str(value)


def days_left(value):
    return (
        (date.fromisoformat(iso(value)) - datetime.now(UTC).date()).days
        if value
        else None
    )


def source_href(document_id):
    return (
        f"/employer/documents?source=d{document_id}"
        if document_id is not None
        else None
    )


def evidence(item):
    document = item.get("documentId")
    version = item.get("versionId")
    href = source_href(document)
    if href and type(version) is int and version > 0:
        href = f"/api/documents/{document}/versions/{version}/content"
    return {**item, "href": None if item.get("url") else href}


def funder(row):
    fit = row.get("fit") or {}
    return {
        **{
            k: row[k]
            for k in (
                "id",
                "source",
                "title",
                "funder",
                "url",
                "summary",
                "status",
                "eligibility",
            )
        },
        "closesOn": iso(row["closes_on"]),
        "daysLeft": days_left(row["closes_on"]),
        "amountMin": row["amount_min"],
        "amountMax": row["amount_max"],
        "fit": fit.get("score"),
        "why": fit.get("why") or [],
        "concerns": fit.get("concerns") or [],
        "applicationId": row.get("application_id"),
        "foundAt": iso(row["updated_at"] or row["created_at"]),
    }


def section(row):
    meta = row["draft_meta"] or {}
    return {
        **{
            k: row[k]
            for k in (
                "id",
                "key",
                "question",
                "guidance",
                "required",
                "status",
                "draft",
            )
        },
        "wordLimit": row["word_limit"],
        "words": len((row["draft"] or "").split()),
        "cites": meta.get("cites") or [],
        "gaps": meta.get("gaps") or [],
        "evidence": [evidence(e) for e in meta.get("evidence", [])],
        "libraryItemIds": meta.get("libraryItemIds") or [],
        "draftedAt": meta.get("draftedAt"),
    }


def application(row, sections, detail=False):
    review = row["review"]
    result = {
        **{k: row[k] for k in ("id", "title", "funder", "status", "readiness")},
        "deadline": iso(row["deadline"]),
        "daysLeft": days_left(row["deadline"]),
        "sections": {
            "total": len(sections),
            "written": sum(s["status"] != "empty" for s in sections),
            "approved": sum(s["status"] == "approved" for s in sections),
        },
        "blockers": sum(
            f.get("severity") == "blocker" for f in (review or {}).get("findings", [])
        ),
        "updatedAt": iso(row["updated_at"] or row["created_at"]),
    }
    if detail:
        extracted = row["extracted"] or {}
        result.update(
            opportunityId=row["opportunity_id"],
            requestText=row["request_text"],
            requestUrl=row["request_url"],
            requestDocumentId=row["request_document_id"],
            requestSummary=extracted.get("summary"),
            amountMin=extracted.get("amountMin"),
            amountMax=extracted.get("amountMax"),
            requirements=row["requirements"] or [],
            sectionList=[section(s) for s in sections],
            review=(
                {
                    k: review.get(k)
                    for k in ("readiness", "summary", "findings", "reviewedAt")
                }
                if review
                else None
            ),
            notes=row["notes"],
            exportedDocumentId=row["exported_document_id"],
            exportedHref=source_href(row["exported_document_id"]),
        )
    return result


def library(row):
    stored = row["evidence"]
    items = stored if isinstance(stored, list) else stored.get("evidence", [])
    return {
        **{k: row[k] for k in ("id", "question", "answer", "tags", "uses")},
        "evidence": [evidence(e) for e in items],
        "sourceApplicationId": row["source_application_id"],
        "sourceApplicationTitle": row.get("source_application_title"),
        "updatedAt": iso(row["updated_at"] or row["created_at"]),
    }


def markdown(app, sections, day):
    details = [
        f"**Funder:** {app['funder']}" if app["funder"] else "",
        f"**Deadline:** {iso(app['deadline'])}" if app["deadline"] else "",
        f"**Status:** {app['status'].replace('_', ' ')}",
        f"**Readiness:** {app['readiness']}/100",
    ]
    lines = [f"# {app['title']}", "", " · ".join(filter(None, details)), ""]
    if summary := (app["extracted"] or {}).get("summary"):
        lines.extend([f"> {summary}", ""])
    cited = {}
    for s in sections:
        draft = (s["draft"] or "").strip()
        lines.append(f"## {s['question']}")
        if s["word_limit"]:
            lines.append(
                f"*Limit {s['word_limit']} words · draft {len(draft.split())} words*"
            )
        lines.extend(["", draft or "_Not written yet._"])
        meta = s["draft_meta"] or {}
        if draft:
            by_number = {e["n"]: e for e in meta.get("evidence", [])}
            references = []
            for n in meta.get("cites", []):
                if e := by_number.get(n):
                    key = (e.get("documentId"), e.get("page"), e["quote"][:60])
                    if key not in cited:
                        cited[key] = (len(cited) + 1, e)
                    references.append(f"[E{cited[key][0]}]")
            if references:
                lines.extend(["", "Sources: " + " ".join(references)])
            if gaps := meta.get("gaps"):
                lines.extend(["", "Still needed: " + "; ".join(gaps)])
        lines.append("")
    checklist = [r for r in app["requirements"] if r["kind"] != "section"]
    if checklist:
        lines.extend(["## Checklist", ""])
        lines.extend(f"- [{'x' if r['done'] else ' '}] {r['text']}" for r in checklist)
        lines.append("")
    if cited:
        lines.extend(["## Evidence", ""])
        for n, e in cited.values():
            page = f", p. {e['page']}" if e.get("page") else ""
            lines.append(f"- [E{n}] {e['title']}{page}: “{e['quote']}”")
        lines.append("")
    lines.extend(["---", f"Exported from LaunchStack Grants on {day}."])
    base = re.sub(r"\s+", "-", re.sub(r"[^a-zA-Z0-9\s_-]", "", app["title"]))[:80]
    return {
        "markdown": "\n".join(lines),
        "filename": (base or "grant-application") + ".md",
    }


def home(profile, sources, apps, funders, library_count, last_run):
    active = [a for a in apps if a["status"] in OPEN]
    deadlines = sorted(
        (a for a in active if a["deadline"]), key=lambda a: a["deadline"]
    )
    candidates = [f for f in funders if f["status"] == "candidate"]
    strong = [f for f in candidates if (f["fit"] or 0) >= 70]
    todo = []

    def add(item_id, title, detail, action, path, **copy):
        todo.append(
            {
                "id": item_id,
                "title": title,
                "detail": detail,
                "action": {"label": action, "href": "/employer/tools/proposals" + path},
                "copy": copy,
            }
        )

    if profile["status"] != "ready":
        detail = (
            f"Reads your {sources} sources once; every draft starts from it."
            if sources
            else "Add a few sources first — past proposals, reports, your website — then build it."
        )
        add(
            "profile",
            "Build your organisation profile",
            detail,
            "Profile",
            "/profile",
            key="profile",
            sources=sources,
        )

    for app in deadlines:
        days = app["daysLeft"]
        if days > 7 or app["readiness"] >= 100:
            continue
        title = app["title"]
        when = (
            "is past its deadline"
            if days < 0
            else (
                "is due today"
                if not days
                else f"is due in {days} day{'s' if days != 1 else ''}"
            )
        )
        written, total = app["sections"]["written"], app["sections"]["total"]
        blockers = app["blockers"]
        detail = f"{app['readiness']}% ready · {written} of {total} sections written"
        if blockers:
            detail += f" · {blockers} blocker{'s' if blockers != 1 else ''}"
        add(
            f"deadline:{app['id']}",
            f"{title} {when}",
            detail,
            "Open",
            f"/write/{app['id']}",
            key="deadline",
            application=title,
            daysLeft=days,
            readiness=app["readiness"],
            written=written,
            total=total,
            blockers=blockers,
        )

    if strong:
        count = len(strong)
        add(
            "funders",
            f"{count} strong-fit funder{'s' if count != 1 else ''} to decide on",
            ", ".join(f["funder"] for f in strong[:3]),
            "Funders",
            "/funders",
            key="funders",
            count=count,
        )
    urgent = {t["id"] for t in todo}
    for app in active:
        count = app["sections"]["total"] - app["sections"]["written"]
        if (
            app["status"] == "in_progress"
            and count
            and f"deadline:{app['id']}" not in urgent
        ):
            add(
                f"sections:{app['id']}",
                f"{count} section{'s' if count != 1 else ''} to write for {app['title']}",
                app["funder"] or "Funder not set",
                "Draft",
                f"/write/{app['id']}",
                key="sections",
                application=app["title"],
                count=count,
                funder=app["funder"],
            )
    in_progress = [a for a in active if a["daysLeft"] is None or a["daysLeft"] > 7]
    return {
        "profile": profile,
        "todo": todo[:6],
        "deadlines": deadlines[:6],
        "inProgress": sorted(in_progress, key=lambda a: a["updatedAt"], reverse=True)[
            :6
        ],
        "funders": {
            "candidates": len(candidates),
            "saved": sum(f["status"] == "saved" for f in funders),
            "strong": len(strong),
            "top": candidates[:5],
        },
        "library": library_count,
        "lastRunAt": iso(last_run),
    }
