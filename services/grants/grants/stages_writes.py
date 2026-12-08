"""Grants product effects. The caller holds the job fence and expected row versions."""

from uuid import uuid4

from psycopg.types.json import Jsonb

from .stages_rules import compute_readiness, sync_requirements, word_count


def save_funders(conn, actor, run, result):
    for entry in result["scored"]:
        o, fit = entry["opportunity"], entry["fit"]
        if fit is not None:
            fit = {**fit, "sourceDocumentIds": result["sourceDocumentIds"]}
        conn.execute(
            """
            INSERT INTO pdr_ai_v2_proposal_opportunities
              (id,company_id,source,external_id,title,funder,url,summary,opens_on,closes_on,
               amount_min,amount_max,eligibility,categories,fit,run_id,created_by_user_id)
            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s,%s)
            ON CONFLICT (company_id,source,external_id) DO UPDATE SET
              title=excluded.title, funder=excluded.funder, url=excluded.url, summary=excluded.summary,
              opens_on=excluded.opens_on, closes_on=excluded.closes_on, amount_min=excluded.amount_min,
              amount_max=excluded.amount_max, eligibility=excluded.eligibility, categories=excluded.categories,
              fit=excluded.fit, run_id=excluded.run_id, updated_at=now()
        """,
            (
                str(uuid4()),
                actor["orgId"],
                o["source"],
                o["externalId"][:1024],
                o["title"][:512],
                o["funder"][:256],
                o["url"],
                o["summary"],
                o["opensOn"],
                o["closesOn"],
                o["amountMin"],
                o["amountMax"],
                o["eligibility"],
                Jsonb(o["categories"]),
                Jsonb(fit) if fit is not None else None,
                run["id"],
                actor["userId"],
            ),
        )
    found = len(result["scored"])
    strong = sum(
        (entry["fit"] or {}).get("score", 0) >= 70 for entry in result["scored"]
    )
    reports = " · ".join(
        f"{'Grants.gov' if s['id'] == 'grants_gov' else 'Web'}: {s['found'] if s['status'] == 'ok' else s['status']}"
        for s in result["sources"]
    )
    return {
        "headline": f"{found} funders found, {strong} strong fits",
        "sourceDocumentIds": result["sourceDocumentIds"],
        "counts": {"found": found, "strong": strong},
        "details": {
            "plan": ", ".join(result["plan"]["keywords"]),
            "search": reports,
            "score": f"{sum(e['fit'] is not None for e in result['scored'])} scored",
            "save": f"{found} funders",
        },
    }


def sections_for(conn, org_id, app_id):
    return conn.execute(
        """SELECT * FROM pdr_ai_v2_proposal_sections WHERE company_id=%s AND application_id=%s
                           ORDER BY position,id""",
        (org_id, app_id),
    ).fetchall()


def save_extract(conn, org_id, app_id, result):
    extracted = result["extracted"]
    existing = {s["key"]: s["id"] for s in sections_for(conn, org_id, app_id)}
    for position, s in enumerate(extracted["sections"]):
        fields = (position, s["question"], s["guidance"], s["wordLimit"], s["required"])
        section_id = existing.pop(s["key"], None)
        if section_id:
            conn.execute(
                """UPDATE pdr_ai_v2_proposal_sections SET
                            position=%s,question=%s,guidance=%s,word_limit=%s,required=%s,updated_at=now()
                            WHERE company_id=%s AND application_id=%s AND id=%s""",
                (*fields, org_id, app_id, section_id),
            )
        else:
            conn.execute(
                """INSERT INTO pdr_ai_v2_proposal_sections
                            (position,question,guidance,word_limit,required,company_id,application_id,id,key)
                            VALUES (%s,%s,%s,%s,%s,%s,%s,%s,%s)""",
                (*fields, org_id, app_id, str(uuid4()), s["key"]),
            )
    if existing:
        conn.execute(
            "DELETE FROM pdr_ai_v2_proposal_sections WHERE company_id=%s AND application_id=%s AND id=ANY(%s)",
            (org_id, app_id, list(existing.values())),
        )
    sections = sections_for(conn, org_id, app_id)
    requirements = sync_requirements(result["requirements"], sections)
    conn.execute(
        """UPDATE pdr_ai_v2_proposal_applications SET
        extracted=%s, requirements=%s, readiness=%s, request_text=coalesce(%s,request_text),
        title=CASE WHEN left(title,8)='Untitled' THEN coalesce(%s,title) ELSE title END,
        funder=coalesce(funder,%s),deadline=coalesce(deadline,%s::date),updated_at=now()
        WHERE company_id=%s AND id=%s""",
        (
            Jsonb(extracted),
            Jsonb(requirements),
            compute_readiness(sections, requirements),
            result["requestText"],
            extracted["title"],
            extracted["funder"],
            extracted["deadline"],
            org_id,
            app_id,
        ),
    )
    n, r = len(sections), len(requirements)
    return {
        "headline": f"{n} sections, {r} checklist items",
        "counts": {"sections": n, "requirements": r},
        "details": {
            "read": f"{result['readChars']:,} characters",
            "extract": f"{n} sections",
            "checklist": f"{r} items",
        },
    }


def save_section(conn, org_id, app_id, kind, item, result):
    changed = conn.execute(
        """UPDATE pdr_ai_v2_proposal_sections SET draft=%s,draft_meta=%s,status='drafted',updated_at=now()
                             WHERE company_id=%s AND application_id=%s AND id=%s RETURNING id""",
        (result["draft"], Jsonb(result["meta"]), org_id, app_id, item["sectionId"]),
    ).fetchone()
    if not changed:
        raise ValueError("Section changed before the draft could be saved.")
    if kind == "draft" and result["meta"]["libraryItemIds"]:
        conn.execute(
            """UPDATE pdr_ai_v2_proposal_library_items SET uses=uses+1,updated_at=now()
                        WHERE company_id=%s AND id=ANY(%s)""",
            (org_id, result["meta"]["libraryItemIds"]),
        )
    app = conn.execute(
        "SELECT requirements FROM pdr_ai_v2_proposal_applications WHERE company_id=%s AND id=%s FOR UPDATE",
        (org_id, app_id),
    ).fetchone()
    sections = sections_for(conn, org_id, app_id)
    requirements = sync_requirements(app["requirements"], sections)
    conn.execute(
        """UPDATE pdr_ai_v2_proposal_applications SET requirements=%s,readiness=%s,
                    status=CASE WHEN status='draft' AND %s THEN 'in_progress' ELSE status END, updated_at=now()
                    WHERE company_id=%s AND id=%s""",
        (
            Jsonb(requirements),
            compute_readiness(sections, requirements),
            kind == "draft",
            org_id,
            app_id,
        ),
    )
    if kind == "rewrite":
        before, after = result["beforeWords"], word_count(result["draft"])
        return {
            "headline": f"Rewritten: {before} → {after} words",
            "counts": {"before": before, "after": after},
            "details": {"rewrite": f"{before} → {after} words"},
        }
    c, g = len(result["meta"]["cites"]), len(result["meta"]["gaps"])
    detail = f"{c} citation{'s' if c != 1 else ''}" + (
        f" · {g} gap{'s' if g != 1 else ''}" if g else ""
    )
    return {
        "headline": "1 section drafted",
        "counts": {"drafted": 1},
        "details": {item["key"]: detail},
    }


def save_review(conn, org_id, app_id, result):
    review = result["review"]
    conn.execute(
        """UPDATE pdr_ai_v2_proposal_applications SET review=%s,readiness=%s,requirements=%s,
                    status=CASE WHEN status IN ('draft','in_progress') THEN 'in_review' ELSE status END, updated_at=now()
                    WHERE company_id=%s AND id=%s""",
        (
            Jsonb(review),
            review["readiness"],
            Jsonb(result["requirements"]),
            org_id,
            app_id,
        ),
    )
    f = len(review["findings"])
    b = sum(row["severity"] == "blocker" for row in review["findings"])
    headline = f"Readiness {review['readiness']}/100 · {f} findings" + (
        f" · {b} blocker{'s' if b != 1 else ''}" if b else ""
    )
    req = result["requirements"]
    return {
        "headline": headline,
        "counts": {"findings": f, "blockers": b, "readiness": review["readiness"]},
        "details": {
            "check": f"{sum(r['done'] for r in req)} of {len(req)} done",
            "review": f"{f} findings",
        },
    }


def apply(conn, actor, run, item, result):
    kind = run["kind"]
    org_id, app_id = actor["orgId"], run["application_id"]
    if kind == "funders":
        return save_funders(conn, actor, run, result)
    if kind == "extract":
        return save_extract(conn, org_id, app_id, result)
    if kind in ("draft", "rewrite"):
        return save_section(conn, org_id, app_id, kind, item, result)
    if kind == "review":
        return save_review(conn, org_id, app_id, result)
    raise ValueError("Unknown product effect")
