"""Model and retrieval steps of Grants. Product effects run in the worker's fenced transaction."""

from datetime import UTC, datetime

from . import prompts
from .platform import call
from .provider import structured
from .stages_evidence import (
    add_previous,
    citations,
    dependencies,
    evidence_block,
    matching_answers,
    passages,
    profile_block,
    profile_for_prompt,
    validate_access,
)
from .stages_rules import (
    compute_readiness,
    requirements_from,
    review_findings,
    sanitize_extracted,
    sync_requirements,
    word_count,
)


def now():
    return datetime.now(UTC)


def lines(*values):
    return "\n".join(str(v) for v in values if v)


def load_profile(actor):
    return profile_for_prompt(call(actor, "profile", {}))


def find_funders(actor, overrides):
    profile = load_profile(actor)
    deps = dependencies(profile)
    validate_access(actor, deps)
    if overrides.get("keywords"):
        plan = {
            "keywords": overrides["keywords"],
            "applicantType": overrides.get("applicantType")
            or (profile or {}).get("applicantType", "any"),
            "geography": overrides.get("geography")
            or next(iter((profile or {}).get("geography", [])), None),
            "rationale": "Keywords given by hand.",
        }
    elif profile:
        plan, _ = structured(
            actor,
            "funder_plan",
            prompts.FUNDER_PLAN_SYSTEM,
            "ORGANISATION PROFILE\n" + profile_block(profile),
            deps,
        )
        for field in ("applicantType", "geography"):
            if field in overrides:
                plan[field] = overrides[field]
    else:
        raise ValueError(
            "Build the organisation profile first, or give keywords to search for."
        )
    query = {
        k: plan[k]
        for k in ("keywords", "applicantType", "geography")
        if plan[k] is not None
    }
    if "includeWeb" in overrides:
        query["includeWeb"] = overrides["includeWeb"]
    result = call(actor, "searchGrants", {**query, "limit": 25})
    opportunities = result["opportunities"]
    sources = result["sources"]
    if (
        not opportunities
        and any(s["status"] == "failed" for s in sources)
        and not any(s["status"] == "ok" for s in sources)
    ):
        raise ValueError(
            "Grant search is unavailable. Try again when its sources are online."
        )
    fits = {}
    if profile:
        for start in range(0, len(opportunities), 20):
            batch = opportunities[start : start + 20]
            listing = describe_listings(batch)
            scores, _ = structured(
                actor,
                "funder_fit",
                prompts.FIT_SYSTEM,
                "ORGANISATION PROFILE\n"
                + profile_block(profile)
                + "\n\nOPPORTUNITIES\n"
                + listing,
                deps,
                call_key=f"funder_fit:{start}",
            )
            for score in scores["scores"]:
                fits[score["externalId"]] = {
                    k: score[k] for k in ("score", "why", "concerns")
                }
    return {
        **deps,
        "plan": plan,
        "sources": sources,
        "scored": rank_listings(opportunities, fits),
    }


def describe_listings(batch):
    return "\n\n".join(
        lines(
            "externalId: " + o["externalId"],
            "Title: " + o["title"],
            "Funder: " + o["funder"],
            o.get("closesOn") and "Closes: " + o["closesOn"],
            o.get("amountMax") and f"Award up to: {o['amountMax']}",
            o.get("eligibility") and "Eligibility: " + o["eligibility"][:600],
            o.get("summary") and "Summary: " + o["summary"][:900],
        )
        for o in batch
    )


def rank_listings(opportunities, fits):
    scored = [
        {"opportunity": o, "fit": fits.get(o["externalId"])} for o in opportunities
    ]
    scored.sort(key=lambda s: (s["fit"] or {}).get("score", -1), reverse=True)
    return scored


def extract(actor, app):
    deps = dependencies(request_id=app["request_document_id"])
    validate_access(actor, deps)
    text = (app["request_text"] or "").strip()
    fetched, label = None, None
    if not text and app["request_url"]:
        page = call(actor, "fetchPage", {"url": app["request_url"]})
        text = page["text"]
        fetched = text[:60000]
        label = (
            f"{page['title']} ({app['request_url']})"
            if page.get("title")
            else app["request_url"]
        )
    if not text.strip():
        raise ValueError(
            "There is no request text to read. Paste the call or give its URL."
        )
    if len(text.strip()) < 40:
        raise ValueError("The request is too short to read anything from.")
    text = text.replace("\r\n", "\n").strip()
    clipped = text[:60000] + ("\n\n[truncated]" if len(text) > 60000 else "")
    value, _ = structured(
        actor,
        "grant_request",
        prompts.EXTRACT_SYSTEM,
        lines(label and f"SOURCE: {label}\n", "FUNDER'S REQUEST", clipped),
        deps,
    )
    extracted = sanitize_extracted(value)
    return {
        **deps,
        "extracted": extracted,
        "requirements": requirements_from(extracted, app["requirements"]),
        "requestText": fetched,
        "readChars": len(text),
    }


def rewrite_instruction(preset, custom, limit):
    instructions = {
        "tighten": f"Tighten it to at most {limit} words without losing any fact."
        if limit
        else "Tighten it: cut a third of the words without losing any fact.",
        "specific": "Make it more specific: replace general claims with the numbers, names, dates and places the evidence gives.",
        "plainer": "Make it plainer: shorter sentences, everyday words, no jargon, same facts.",
        "stronger": "Make it stronger: lead with the result, cut hedging and throat-clearing, keep every claim supported.",
        "custom": (custom or "").strip()
        or "Improve it without changing what it claims.",
    }
    return instructions[preset]


def write_section(conn, actor, app, section, rewrite):
    profile = load_profile(actor)
    request = app["extracted"] or {}
    request_id = app["request_document_id"]
    base = dependencies(profile, request_id=request_id)
    validate_access(actor, base)
    intro = lines(
        "FUNDER: " + (app["funder"] or request.get("funder") or "unknown"),
        "APPLICATION: " + app["title"],
    )
    question = lines(
        "QUESTION: " + section["question"],
        section["guidance"] and "GUIDANCE: " + section["guidance"],
    )
    limit = section["word_limit"]
    previous = section["draft_meta"] or {}
    if rewrite is not None:
        draft = (section["draft"] or "").strip()
        if not draft:
            raise ValueError("There is no draft to rewrite yet.")
        add_previous(conn, actor, [section], base)
        evidence = previous.get("evidence", [])
        prompt = lines(
            intro,
            question,
            limit and f"WORD LIMIT: {limit}",
            "INSTRUCTION: "
            + rewrite_instruction(
                rewrite.get("preset", "custom"), rewrite.get("instruction"), limit
            ),
            f"CURRENT DRAFT ({word_count(draft)} words)",
            draft,
            "ORGANISATION PROFILE",
            profile_block(profile),
            "NUMBERED EVIDENCE",
            evidence_block(evidence),
        )
        result, model = structured(
            actor, "section_rewrite", prompts.REWRITE_SYSTEM, prompt, base
        )
        gaps = list(previous.get("gaps", []))
        library_ids = previous.get("libraryItemIds", [])
    else:
        focus = " ".join((profile or {}).get("focusAreas", [])[:3])
        query = " ".join(
            filter(None, (section["question"], section["guidance"], focus))
        )
        evidence = passages(call(actor, "retrieve", {"query": query}))
        library = matching_answers(conn, actor, section["question"])
        base = dependencies(profile, evidence, request_id, library)
        validate_access(actor, base)
        saved = "\n\n".join(
            f'Saved answer {i} — to "{s["question"]}":\n{s["answer"][:2500]}'
            for i, s in enumerate(library, 1)
        )
        prompt = lines(
            intro,
            request.get("summary") and "ABOUT THE CALL: " + request["summary"],
            request.get("eligibility")
            and "ELIGIBILITY: " + "; ".join(request["eligibility"]),
            question,
            f"WORD LIMIT: {limit}"
            if limit
            else "WORD LIMIT: none stated; keep it under 400 words",
            "ORGANISATION PROFILE",
            profile_block(profile),
            "NUMBERED EVIDENCE",
            evidence_block(evidence),
            "SAVED ANSWERS",
            saved or "(no saved answers match this question)",
        )
        result, model = structured(
            actor, "section_draft", prompts.DRAFT_SYSTEM, prompt, base
        )
        gaps, library_ids = [], [s["id"] for s in library]
    if not result["draft"].strip():
        raise ValueError(
            "The model returned an empty draft. Existing work was preserved."
        )
    gaps = list(dict.fromkeys(gaps + [g.strip() for g in result["gaps"] if g.strip()]))[
        :8
    ]
    meta = {
        "cites": citations(result["cites"], evidence),
        "gaps": gaps,
        "evidence": evidence,
        "libraryItemIds": library_ids,
        "modelId": model,
        "promptVersion": prompts.PROPOSALS_PROMPT_VERSION,
        "draftedAt": now().isoformat(),
    }
    if not base["requireAll"]:
        meta["sourceDocumentIds"] = base["sourceDocumentIds"]
    return {
        **base,
        "draft": result["draft"].strip(),
        "meta": meta,
        "beforeWords": word_count(section["draft"]),
    }


def review(conn, actor, app, sections):
    profile = load_profile(actor)
    deps = dependencies(profile, request_id=app["request_document_id"])
    written = [s for s in sections if (s["draft"] or "").strip()]
    add_previous(conn, actor, written, deps)
    requirements = sync_requirements(app["requirements"], sections)
    time = now()
    base = review_findings(app, sections, requirements, time.date())
    summary, model = "Nothing has been written yet.", None
    if any(s["status"] != "empty" for s in written):
        rules = "\n".join(
            f"- [{'x' if r['done'] else ' '}] ({r['kind']}) {r['text']}"
            for r in requirements
        )
        drafts = []
        for s in sections:
            limit = (
                f" (limit {s['word_limit']} words; draft has {word_count(s['draft'])})"
                if s["word_limit"]
                else ""
            )
            drafts.append(
                f"## {s['key']} — {s['question']}{limit}\n{(s['draft'] or '').strip() or '(empty)'}"
            )
        prompt = lines(
            f"APPLICATION: {app['title']} — {app['funder'] or 'funder unknown'}",
            app["deadline"] and f"DEADLINE: {app['deadline']}",
            (app["extracted"] or {}).get("summary")
            and "ABOUT THE CALL: " + app["extracted"]["summary"],
            "REQUIREMENTS",
            rules,
            "SECTIONS",
            "\n\n".join(drafts),
            "ORGANISATION PROFILE",
            profile_block(profile),
        )
        value, model = structured(
            actor, "application_review", prompts.REVIEW_SYSTEM, prompt, deps
        )
        keys = {s["key"] for s in sections}
        seen = {(f["kind"], f["sectionKey"]) for f in base}
        summary = value["summary"].strip()
        for i, finding in enumerate(value["findings"][:12]):
            key = finding["sectionKey"] if finding["sectionKey"] in keys else None
            pair = (finding["kind"], key)
            if pair not in seen:
                base.append(
                    {
                        **finding,
                        "sectionKey": key,
                        "id": f"model:{finding['kind']}:{key or 'all'}:{i}",
                        "message": finding["message"].strip(),
                        "suggestion": (finding["suggestion"] or "").strip() or None,
                    }
                )
                seen.add(pair)
    rank = {"blocker": 0, "warning": 1, "note": 2}
    result = dict(
        summary=summary,
        readiness=compute_readiness(sections, requirements),
        findings=sorted(base, key=lambda f: rank[f["severity"]]),
        reviewedAt=time.isoformat(),
        promptVersion=prompts.PROPOSALS_PROMPT_VERSION,
        **deps,
    )
    if model:
        result["modelId"] = model
    return {**deps, "requirements": requirements, "review": result}


def assess(actor, opportunity, feedback):
    profile = load_profile(actor)
    question = lines(
        opportunity["title"],
        opportunity["funder"],
        opportunity["eligibility"],
        opportunity["summary"],
    )
    query = lines("Eligibility evidence for", question, feedback)[:4000]
    evidence = passages(call(actor, "retrieve", {"query": query}))
    deps = dependencies(profile, evidence)
    validate_access(actor, deps)
    prompt = lines(
        "OPPORTUNITY AND ELIGIBILITY",
        question,
        "Use each condition's exact wording from the listing summary."
        if not opportunity.get("eligibility")
        else "",
        "ORGANISATION PROFILE",
        profile_block(profile),
        "NUMBERED EVIDENCE",
        evidence_block(evidence),
        feedback and "REVIEWER FEEDBACK",
        feedback,
    )
    value, model = structured(
        actor, "grant_assessment", prompts.ASSESS_SYSTEM, prompt, deps
    )
    findings = []
    summary_text = " ".join((opportunity.get("summary") or "").casefold().split())
    for finding in value["findings"]:
        cited = citations(finding["cites"], evidence)
        status = finding["status"]
        condition = " ".join(finding["condition"].casefold().split())
        declared = bool(opportunity.get("eligibility")) or bool(
            condition and condition in summary_text
        )
        if status == "met" and (not cited or not declared):
            status = "unknown"
        findings.append({**finding, "status": status, "cites": cited})
    eligible = bool(findings and all(f["status"] == "met" for f in findings))
    if (
        opportunity["closes_on"]
        and str(opportunity["closes_on"])[:10] < now().date().isoformat()
    ):
        eligible = False
        findings.append(
            {
                "condition": "Application deadline",
                "status": "unmet",
                "reason": "The deadline has passed.",
                "cites": [],
            }
        )
    return {
        **deps,
        "eligible": eligible,
        "summary": value["summary"],
        "findings": findings,
        "citations": evidence,
        "modelId": model,
        "promptVersion": "grant-assessment/1",
    }


def compute(conn, actor, run, item):
    kind, args = run["kind"], run["input"] or {}
    validate_access(actor, dependencies())
    if kind == "funders":
        if run.get("executor") == "inngest":
            from .graph_discovery import discover

            return discover(actor, args.get("funders", {}))
        return find_funders(actor, args.get("funders", {}))
    if kind == "qualify":
        row = conn.execute(
            """SELECT * FROM pdr_ai_v2_proposal_opportunities WHERE company_id=%s AND id=%s""",
            (actor["orgId"], item["opportunityId"]),
        ).fetchone()
        if row is None:
            raise ValueError("Funder not found")
        if run.get("executor") == "inngest":
            from .graph import assess_opportunity

            return assess_opportunity(actor, row, item.get("feedback"))
        return assess(actor, row, item.get("feedback"))
    app = conn.execute(
        """SELECT * FROM pdr_ai_v2_proposal_applications WHERE company_id=%s AND id=%s""",
        (actor["orgId"], run["application_id"]),
    ).fetchone()
    if app is None:
        raise ValueError("Application not found")
    if kind == "extract":
        return extract(actor, app)
    sections = conn.execute(
        """SELECT * FROM pdr_ai_v2_proposal_sections
        WHERE company_id=%s AND application_id=%s ORDER BY position,id""",
        (actor["orgId"], app["id"]),
    ).fetchall()
    if kind == "review":
        return review(conn, actor, app, sections)
    if kind in ("draft", "rewrite"):
        target = next((s for s in sections if s["id"] == item["sectionId"]), None)
        if target is None:
            raise ValueError("Section not found")
        return write_section(
            conn,
            actor,
            app,
            target,
            args.get("rewrite", {}) if kind == "rewrite" else None,
        )
    raise ValueError("Unknown run kind")
