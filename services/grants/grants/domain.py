"""Workspace-scoped Grants reads and edits. The API owns the outer transaction."""

from collections import defaultdict
from datetime import UTC, datetime
from uuid import uuid4

from psycopg import sql
from psycopg.types.json import Jsonb
from pydantic import ValidationError

from . import domain_inputs as inputs
from . import domain_views as view
from . import platform
from .stages_rules import (
    compute_readiness,
    library_proof,
    positive_id,
    section_provenance,
    slug_key,
    sync_requirements,
)

APP = "pdr_ai_v2_proposal_applications"
SECTION = "pdr_ai_v2_proposal_sections"
FUNDER = "pdr_ai_v2_proposal_opportunities"
LIBRARY = "pdr_ai_v2_proposal_library_items"
RUN = "pdr_ai_v2_proposal_runs"

ERRORS = {
    "funderNotFound": "Funder not found",
    "applicationNotFound": "Application not found",
    "sourceNotReadable": "That source has no readable text yet; wait for it to finish processing",
    "unknownStatus": "Unknown status",
    "sectionNotFound": "Section not found",
    "nothingWritten": "Nothing has been written yet",
    "approveEmpty": "Write the answer before approving it",
    "saveEmpty": "Write the answer before saving it",
    "libraryItemNotFound": "Library item not found",
    "checkChange": "Check the change and try again",
    "checkTags": "Check the tags and try again",
    "sectionNeedsQuestion": "A section needs a question",
    "checkApplication": "Check the application and try again",
    "titleOrRequest": "Give the application a title, or paste the funder's request",
    "funderNeedsName": "A funder needs a title and a name",
    "answerNeedsBoth": "A saved answer needs a question and an answer",
}


class DomainError(Exception):
    def __init__(self, status, reason, **extra):
        message = ERRORS.get(reason, reason)
        super().__init__(message)
        self.status = status
        self.body = {"error": message, **extra}
        if reason in ERRORS:
            self.body["errorKey"] = reason


def parse(model, body, error_key):
    try:
        parsed = model.model_validate(body)
    except ValidationError as error:
        raise DomainError(400, error_key) from error
    return parsed.model_dump(exclude_unset=True)


def db_update(conn, table, org, row_id, fields):
    """Identifiers come from the domain's explicit column mappings below."""
    if not fields:
        return conn.execute(
            f"SELECT * FROM {table} WHERE company_id=%s AND id=%s", (org, row_id)
        ).fetchone()
    setters = [sql.SQL("{}=%s").format(sql.Identifier(k)) for k in fields]
    query = sql.SQL(
        "UPDATE {} SET {}, updated_at=clock_timestamp() WHERE company_id=%s AND id=%s RETURNING *"
    ).format(sql.Identifier(table), sql.SQL(", ").join(setters))
    return conn.execute(query, (*fields.values(), org, row_id)).fetchone()


def insert(conn, table, **fields):
    keys = list(map(sql.Identifier, fields))
    query = sql.SQL("INSERT INTO {} ({}) VALUES ({}) RETURNING *").format(
        sql.Identifier(table),
        sql.SQL(", ").join(keys),
        sql.SQL(", ").join(sql.Placeholder() for _ in fields),
    )
    return conn.execute(query, tuple(fields.values())).fetchone()


def remove(conn, table, org, row_id, error_key):
    row = conn.execute(
        f"DELETE FROM {table} WHERE company_id=%s AND id=%s RETURNING id", (org, row_id)
    ).fetchone()
    if not row:
        raise DomainError(404, error_key)
    return 200, {"ok": True}


def source_needs(proof, evidence):
    """Known source IDs still need checking when older metadata omits full provenance."""
    ids = {e["documentId"] for e in evidence if positive_id(e.get("documentId"))}
    ids.update(proof.get("sourceDocumentIds", ()))
    return ids, proof["kind"] == "unknown"


def application_needs(row, sections):
    ids = set()
    if row["request_document_id"] is not None:
        ids.add(row["request_document_id"])
    unknown = False
    for s in sections:
        section_ids, missing = source_needs(
            section_provenance(s), (s["draft_meta"] or {}).get("evidence", [])
        )
        ids.update(section_ids)
        ids.update(
            i
            for i in ((s["draft_meta"] or {}).get("sourceDocumentIds") or [])
            if positive_id(i)
        )
        unknown |= missing
    review = row.get("review") or {}
    ids.update(review.get("sourceDocumentIds") or [])
    unknown |= bool(review.get("requireAll"))
    return ids, unknown


def library_needs(row):
    evidence, proof = library_proof(row["evidence"])
    return source_needs(proof, evidence)


def readable_records(actor, needs):
    ids = set().union(*(ids for ids, _ in needs.values()))
    unknown = any(missing for _, missing in needs.values())
    if not ids and not unknown:
        return set(needs)
    scope = platform.call(actor, "readable", {"documentIds": sorted(ids)})
    allowed = set(scope["documentIds"])
    return {
        key
        for key, (deps, missing) in needs.items()
        if deps <= allowed and (not missing or scope.get("all") is True)
    }


EXPORT_DENIED = "Check source access and destination sharing, or redraft answers with unknown sources, before exporting"


def published_sections(sections):
    """The Markdown renderer omits uncited quotes and all evidence on empty answers."""
    result = []
    for section in sections:
        meta = section["draft_meta"]
        if meta and (section["draft"] or "").strip():
            cited = set(meta.get("cites", []))
            meta = {
                **meta,
                "evidence": [e for e in meta.get("evidence", []) if e["n"] in cited],
            }
        else:
            meta = None
        result.append({**section, "draft_meta": meta})
    return result


def require_application(conn, actor, application_id, *, lock=False, publication=None):
    org = actor["orgId"]
    suffix = " FOR UPDATE" if lock else ""
    app = conn.execute(
        f"SELECT * FROM {APP} WHERE company_id=%s AND id=%s" + suffix,
        (org, application_id),
    ).fetchone()
    if not app:
        raise DomainError(404, "applicationNotFound")
    sections = conn.execute(
        f"SELECT * FROM {SECTION} WHERE company_id=%s AND application_id=%s ORDER BY position,id"
        + suffix,
        (org, application_id),
    ).fetchall()
    if application_id in readable_records(
        actor, {application_id: application_needs(app, sections)}
    ):
        return app, sections
    if publication in {"markdown", "export"}:
        # Unreadable ancillary snippets can never be returned in the export DTO.
        rendered = published_sections(sections)
        if application_id in readable_records(
            actor, {application_id: application_needs(app, rendered)}
        ):
            return app, rendered
        if publication == "export":
            raise DomainError(403, EXPORT_DENIED, code="export_audience_denied")
    raise DomainError(404, "applicationNotFound")


def applications(conn, actor):
    org = actor["orgId"]
    apps = conn.execute(
        f"SELECT * FROM {APP} WHERE company_id=%s ORDER BY updated_at DESC, created_at DESC, id LIMIT 200",
        (org,),
    ).fetchall()
    sections = defaultdict(list)
    if apps:
        for s in conn.execute(
            f"SELECT * FROM {SECTION} WHERE company_id=%s AND application_id=ANY(%s) ORDER BY position,id",
            (org, [a["id"] for a in apps]),
        ):
            sections[s["application_id"]].append(s)
    visible = readable_records(
        actor, {a["id"]: application_needs(a, sections[a["id"]]) for a in apps}
    )
    return [view.application(a, sections[a["id"]]) for a in apps if a["id"] in visible]


def application_references(conn, org, ids):
    """Batch the title and access proof for links from other workspace records."""
    if not ids:
        return {}, {}
    sections = defaultdict(list)
    for row in conn.execute(
        f"SELECT application_id,status,draft_meta FROM {SECTION} WHERE company_id=%s AND application_id=ANY(%s)",
        (org, list(ids)),
    ):
        sections[row["application_id"]].append(row)
    titles, needs = {}, {}
    for app in conn.execute(
        f"SELECT id,title,request_document_id,review FROM {APP} WHERE company_id=%s AND id=ANY(%s)",
        (org, list(ids)),
    ):
        titles[app["id"]] = app["title"]
        needs[app["id"]] = application_needs(app, sections[app["id"]])
    return titles, needs


def funders(conn, actor, status=None, *, funder_id=None):
    # Return the application the web route previously chose (newest first).
    args = [actor["orgId"]]
    filters = ["f.company_id=%s"]
    if status in {"candidate", "saved", "dismissed", "applied"}:
        filters.append("f.status=%s")
        args.append(status)
    if funder_id:
        filters.append("f.id=%s")
        args.append(funder_id)
    rows = conn.execute(
        f"""
        SELECT f.*, (
            SELECT a.id FROM {APP} a WHERE a.company_id=f.company_id AND a.opportunity_id=f.id
            ORDER BY a.updated_at DESC, a.created_at DESC, a.id LIMIT 1
        ) AS application_id
        FROM {FUNDER} f WHERE {" AND ".join(filters)}
        ORDER BY f.updated_at DESC,f.created_at DESC,f.id LIMIT 200""",
        args,
    ).fetchall()
    # Rankings can name private profile details even for a public listing.
    fits = {
        r["id"]: (
            set(r["fit"].get("sourceDocumentIds") or []),
            "sourceDocumentIds" not in r["fit"],
        )
        for r in rows
        if r["fit"]
    }
    _, linked = application_references(
        conn, actor["orgId"], {r["application_id"] for r in rows if r["application_id"]}
    )
    allowed = readable_records(
        actor, {**fits, **{("app", key): proof for key, proof in linked.items()}}
    )
    for row in rows:
        if ("app", row["application_id"]) not in allowed:
            row["application_id"] = None
        if row["id"] not in allowed:
            row["fit"] = None
    items = [view.funder(r) for r in rows]
    return sorted(
        items,
        key=lambda r: (r["fit"] if r["fit"] is not None else -1, r["foundAt"]),
        reverse=True,
    )


def library_rows(conn, actor, item_id=None, *, lock=False):
    org = actor["orgId"]
    restrict = " AND l.id=%s" if item_id else ""
    rows = conn.execute(
        f"""
        SELECT l.* FROM {LIBRARY} l
        WHERE l.company_id=%s {restrict}
        ORDER BY l.updated_at DESC,l.created_at DESC,l.id LIMIT 500
        {"FOR UPDATE OF l" if lock else ""}""",
        (org, item_id) if item_id else (org,),
    ).fetchall()
    titles, linked = application_references(
        conn,
        org,
        {r["source_application_id"] for r in rows if r["source_application_id"]},
    )
    proofs = {r["id"]: library_needs(r) for r in rows}
    proofs.update({("app", key): proof for key, proof in linked.items()})
    allowed = readable_records(actor, proofs)
    for r in rows:
        key = r["source_application_id"]
        r["source_application_title"] = (
            titles.get(key) if ("app", key) in allowed else None
        )
        if ("app", key) not in allowed:
            r["source_application_id"] = None
    return [r for r in rows if r["id"] in allowed]


def create_application(conn, actor, body):
    values = parse(inputs.NewApplication, body, "checkApplication")
    org, user = actor["orgId"], actor["userId"]
    title = values.get("title", "").strip()
    text = (values.get("requestText") or "").strip() or None
    url, doc = values.get("requestUrl"), values.get("requestDocumentId")
    opportunity, funder, deadline = (
        values.get("opportunityId"),
        values.get("funder"),
        values.get("deadline"),
    )
    if not any((title, text, opportunity, url, doc)):
        raise DomainError(400, "titleOrRequest")
    if opportunity:
        f = conn.execute(
            f"SELECT * FROM {FUNDER} WHERE company_id=%s AND id=%s FOR UPDATE",
            (org, opportunity),
        ).fetchone()
        if not f:
            raise DomainError(404, "funderNotFound")
        title = title or f["title"]
        if funder is None:
            funder = f["funder"]
        deadline, url = deadline or f["closes_on"], url or f["url"]
        if not text and f["summary"]:
            parts = [f["title"], f["funder"]]
            if f["eligibility"]:
                parts.append("Eligibility: " + f["eligibility"])
            if f["amount_max"]:
                parts.append(f"Award up to ${f['amount_max']:,}")
            if f["closes_on"]:
                parts.append(f"Closes {f['closes_on']}")
            text = "\n".join([*parts, f["summary"]])
        db_update(conn, FUNDER, org, opportunity, {"status": "applied"})
    if doc is not None:
        text = platform.call(actor, "read_source", {"documentId": doc}).get("text")
        if not text:
            raise DomainError(409, "sourceNotReadable")
    app = insert(
        conn,
        APP,
        id=str(uuid4()),
        company_id=org,
        created_by_user_id=user,
        owner_user_id=user,
        title=title or "Untitled application",
        opportunity_id=opportunity,
        funder=funder,
        deadline=deadline,
        request_text=text,
        request_url=url,
        request_document_id=doc,
    )
    run = None
    if text or url:
        from .runtime import enqueue

        run = enqueue(conn, actor, "extract", application_id=app["id"])
    return 201, {"application": view.application(app, [], detail=True), "run": run}


def patch_application(conn, actor, app, sections, body):
    values = parse(inputs.EditApplication, body, "checkChange")
    fields = {
        k: values[k] for k in ("funder", "status", "deadline", "notes") if k in values
    }
    title = (values.get("title") or "").strip()
    if title:
        fields["title"] = title
    for source, column in (
        ("requestText", "request_text"),
        ("requestUrl", "request_url"),
    ):
        if source in values:
            fields[column] = values[source]
    if fields.get("status") == "submitted" and app["submitted_at"] is None:
        fields["submitted_at"] = datetime.now(UTC)
    requirements = sync_requirements(app["requirements"], sections)
    if change := values.get("requirement"):
        for r in requirements:
            if r["kind"] != "section" and r["id"] == change["id"]:
                r["done"] = change["done"]
    fields.update(
        requirements=Jsonb(requirements),
        readiness=compute_readiness(sections, requirements),
    )
    saved = db_update(conn, APP, actor["orgId"], app["id"], fields)
    return 200, {"application": view.application(saved, sections, detail=True)}


def refresh(conn, app, sections, requirements):
    requirements = sync_requirements(requirements, sections)
    fields = {
        "requirements": Jsonb(requirements),
        "readiness": compute_readiness(sections, requirements),
    }
    if app["status"] == "draft" and any(s["status"] != "empty" for s in sections):
        fields["status"] = "in_progress"
    db_update(conn, APP, app["company_id"], app["id"], fields)


def new_section(conn, app, sections, body):
    values = parse(inputs.NewSection, body, "sectionNeedsQuestion")
    question = values["question"].strip()
    if not question:
        raise DomainError(400, "sectionNeedsQuestion")
    limit = values.get("wordLimit")
    used = {s["key"] for s in sections}
    key = slug_key(question)
    suffix = 2
    while key in used:
        key = f"{slug_key(question, 44)}-{suffix}"
        suffix += 1
    row = insert(
        conn,
        SECTION,
        id=str(uuid4()),
        company_id=app["company_id"],
        application_id=app["id"],
        position=max((s["position"] for s in sections), default=-1) + 1,
        key=key,
        question=question,
        guidance=(values.get("guidance") or "").strip() or None,
        word_limit=limit,
    )
    question_text = f"Answer: {question}" + (f" ({limit} words)" if limit else "")
    requirements = [
        *app["requirements"],
        {
            "id": f"section:{key}",
            "kind": "section",
            "text": question_text,
            "done": False,
            "sectionKey": key,
        },
    ]
    refresh(conn, app, [*sections, row], requirements)
    return 201, {"section": view.section(row)}


def patch_section(conn, app, sections, current, body):
    values = parse(inputs.EditSection, body, "checkChange")
    if (
        values.get("status") == "approved"
        and not (values.get("draft", current["draft"]) or "").strip()
    ):
        raise DomainError(409, "approveEmpty")
    fields = {k: values[k] for k in ("draft", "status", "guidance") if k in values}
    if question := (values.get("question") or "").strip():
        fields["question"] = question
    if "wordLimit" in values:
        fields["word_limit"] = values["wordLimit"]
    if "draft" in values:
        has_text = bool((values["draft"] or "").strip())
        if "status" not in values:
            same_approval = (
                current["status"] == "approved" and values["draft"] == current["draft"]
            )
            fields["status"] = (
                ("approved" if same_approval else "edited") if has_text else "empty"
            )
        if not has_text and current["draft_meta"]:
            fields["draft_meta"] = Jsonb(
                {**current["draft_meta"], "cites": [], "gaps": []}
            )
    saved = db_update(conn, SECTION, app["company_id"], current["id"], fields)
    sections = [saved if s["id"] == current["id"] else s for s in sections]
    refresh(conn, app, sections, app["requirements"])
    return 200, {"section": view.section(saved)}


def tags(values):
    return [s.strip() for s in values if s.strip()]


def save_item(
    conn,
    actor,
    question,
    answer,
    tag_list,
    evidence,
    provenance,
    *,
    app=None,
    section=None,
):
    record = insert(
        conn,
        LIBRARY,
        id=str(uuid4()),
        company_id=actor["orgId"],
        created_by_user_id=actor["userId"],
        question=question.strip(),
        answer=answer.strip(),
        tags=Jsonb(tags(tag_list)),
        evidence=Jsonb({"version": 1, "evidence": evidence, "provenance": provenance}),
        source_application_id=app["id"] if app else None,
        source_section_key=section["key"] if section else None,
    )
    record["source_application_title"] = app["title"] if app else None
    return 201, {"item": view.library(record)}


def save_section(conn, actor, app, section, body):
    values = parse(inputs.SaveSection, body, "checkTags")
    if not (section["draft"] or "").strip():
        raise DomainError(409, "saveEmpty")
    meta = section["draft_meta"] or {}
    proof = section_provenance(section)
    if proof["kind"] != "unknown" and app["request_document_id"] is not None:
        proof = {
            "kind": "sources",
            "sourceDocumentIds": sorted(
                {*proof.get("sourceDocumentIds", []), app["request_document_id"]}
            ),
        }
    evidence = [e for e in meta.get("evidence", []) if e["n"] in meta.get("cites", [])]
    return save_item(
        conn,
        actor,
        section["question"],
        section["draft"],
        values.get("tags", []),
        evidence,
        proof,
        app=app,
        section=section,
    )


def publication(conn, actor, app, sections, export):
    day = datetime.now(UTC).date().isoformat()
    rendered = view.markdown(app, sections, day)
    if not export:
        return 200, rendered
    if all(not (s["draft"] or "").strip() for s in sections):
        raise DomainError(409, "nothingWritten", code="nothing_written")
    # Legacy model prose can be edited by its reader, but publishing it
    # requires an auditable source list for the destination-audience check.
    source_ids = {app["request_document_id"]} if app["request_document_id"] else set()
    for section in published_sections(sections):
        if not (section["draft"] or "").strip():
            continue
        proof = section_provenance(section)
        if proof["kind"] == "unknown":
            raise DomainError(403, EXPORT_DENIED, code="export_audience_denied")
        source_ids.update(proof.get("sourceDocumentIds", []))
    result = platform.call(
        actor,
        "export",
        {
            **rendered,
            "applicationId": app["id"],
            "title": app["title"],
            "creationKey": f"grant-application:{app['id']}:{day}",
            "category": "Proposals",
            "sourceDocumentIds": sorted(source_ids),
        },
    )
    saved = db_update(
        conn,
        APP,
        actor["orgId"],
        app["id"],
        {"exported_document_id": result["documentId"]},
    )
    return 200, {"application": view.application(saved, sections, detail=True)}


def funder_request(conn, actor, method, parts, body, query):
    org = actor["orgId"]
    if not parts and method == "GET":
        return 200, {
            "funders": funders(conn, actor, query.get("status")),
            "sources": platform.call(actor, "grant_sources", {}),
        }
    if not parts and method == "POST":
        data = parse(inputs.NewFunder, body, "funderNeedsName")
        f = insert(
            conn,
            FUNDER,
            id=str(uuid4()),
            company_id=org,
            source="manual",
            external_id=f"manual:{uuid4()}",
            title=data["title"],
            funder=data["funder"],
            url=data.get("url"),
            summary=data.get("summary"),
            closes_on=data.get("closesOn"),
            amount_min=data.get("amountMin"),
            amount_max=data.get("amountMax"),
            status="saved",
            created_by_user_id=actor["userId"],
        )
        return 201, {"funder": view.funder(f)}
    if len(parts) == 1:
        if method == "PATCH":
            data = parse(inputs.EditFunder, body, "unknownStatus")
            if not db_update(conn, FUNDER, org, parts[0], data):
                raise DomainError(404, "funderNotFound")
            return 200, {"funder": funders(conn, actor, funder_id=parts[0])[0]}
        if method == "DELETE":
            return remove(conn, FUNDER, org, parts[0], "funderNotFound")
    raise DomainError(404, "Route not found")


def application_request(conn, actor, method, parts, body):
    org = actor["orgId"]
    if not parts and method == "GET":
        return 200, {"applications": applications(conn, actor)}
    if not parts and method == "POST":
        return create_application(conn, actor, body)
    if not parts:
        raise DomainError(405, "Method not allowed")
    app_id, *tail = parts
    rendering = (
        tail[0] if len(tail) == 1 and tail[0] in {"markdown", "export"} else None
    )
    app, sections = require_application(
        conn, actor, app_id, lock=method != "GET", publication=rendering
    )
    if not tail:
        if method == "GET":
            return 200, {"application": view.application(app, sections, detail=True)}
        if method == "PATCH":
            return patch_application(conn, actor, app, sections, body)
        if method == "DELETE":
            return remove(conn, APP, org, app_id, "applicationNotFound")
    if tail == ["markdown"] and method == "GET":
        return publication(conn, actor, app, sections, False)
    if tail == ["export"] and method == "POST":
        return publication(conn, actor, app, sections, True)
    if tail == ["sections"] and method == "POST":
        return new_section(conn, app, sections, body)
    if len(tail) >= 2 and tail[0] == "sections":
        target = next((s for s in sections if s["id"] == tail[1]), None)
        if not target:
            raise DomainError(404, "sectionNotFound")
        if len(tail) == 2 and method == "PATCH":
            return patch_section(conn, app, sections, target, body)
        if len(tail) == 2 and method == "DELETE":
            result = remove(conn, SECTION, org, target["id"], "sectionNotFound")
            refresh(
                conn,
                app,
                [s for s in sections if s["id"] != target["id"]],
                [
                    r
                    for r in app["requirements"]
                    if r.get("sectionKey") != target["key"]
                ],
            )
            return result
        if tail[2:] == ["library"] and method == "POST":
            return save_section(conn, actor, app, target, body)
    raise DomainError(404, "Route not found")


def library_request(conn, actor, method, parts, body):
    if not parts and method == "GET":
        return 200, {"items": [view.library(r) for r in library_rows(conn, actor)]}
    if not parts and method == "POST":
        data = parse(inputs.NewItem, body, "answerNeedsBoth")
        if not data["question"].strip() or not data["answer"].strip():
            raise DomainError(400, "answerNeedsBoth")
        return save_item(
            conn,
            actor,
            data["question"],
            data["answer"],
            data.get("tags", []),
            [],
            {"kind": "manual"},
        )
    if len(parts) == 1 and method in {"PATCH", "DELETE"}:
        items = library_rows(conn, actor, parts[0], lock=True)
        if not items:
            raise DomainError(404, "libraryItemNotFound")
        if method == "DELETE":
            return remove(
                conn, LIBRARY, actor["orgId"], parts[0], "libraryItemNotFound"
            )
        data = parse(inputs.EditItem, body, "checkChange")
        fields = {
            key: data[key].strip()
            for key in ("question", "answer")
            if key in data and data[key].strip()
        }
        if "tags" in data:
            fields["tags"] = Jsonb(tags(data["tags"]))
        saved = db_update(conn, LIBRARY, actor["orgId"], parts[0], fields)
        saved["source_application_title"] = items[0]["source_application_title"]
        saved["source_application_id"] = items[0]["source_application_id"]
        return 200, {"item": view.library(saved)}
    raise DomainError(404, "Route not found")


def handle(conn, actor, method, path, body, query):
    parts = path.strip("/").split("/")
    resource, tail = parts[0], parts[1:]
    if resource == "history":
        from . import domain_history

        return domain_history.handle(conn, actor, method, tail, query)
    if resource == "funders":
        return funder_request(conn, actor, method, tail, body, query)
    if resource == "applications":
        return application_request(conn, actor, method, tail, body)
    if resource == "library":
        return library_request(conn, actor, method, tail, body)
    if not tail and method == "GET":
        if resource == "sources":
            result = platform.call(
                actor, "sources", {"q": (query.get("q") or "")[:120]}
            )
            return 200, {"sources": result["sources"]}
        if resource in {"home", "counts"}:
            profile = platform.call(actor, "profile_status", {})
            apps = applications(conn, actor)
            items = library_rows(conn, actor)
            if resource == "counts":
                decided = conn.execute(
                    f"SELECT LEAST(count(*),200) AS n FROM {FUNDER} WHERE company_id=%s AND status IN ('saved','applied')",
                    (actor["orgId"],),
                ).fetchone()["n"]
                return 200, {
                    "profileReady": profile["status"] == "ready",
                    "applications": sum(a["status"] in view.OPEN for a in apps),
                    "funders": decided,
                    "library": len(items),
                }
            found = funders(conn, actor)
            source_count = platform.call(actor, "sources", {})["count"]
            from . import domain_history

            recent = domain_history.records(conn, actor, 50, prefer_active=True)
            return 200, view.home(
                profile,
                source_count,
                apps,
                found,
                len(items),
                recent[0]["createdAt"] if recent else None,
            )
    raise DomainError(404, "Route not found")
