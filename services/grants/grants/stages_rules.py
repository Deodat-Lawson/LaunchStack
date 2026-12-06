"""Deterministic Grants rules used by both the worker and the editable records."""

import math
import re
import unicodedata
from datetime import date


def word_count(value):
    return len((value or "").split())


def slug_key(value, max_chars=48):
    text = unicodedata.normalize("NFKD", value.lower())
    words = "".join(c if c.isalnum() or c == "-" else " " for c in text)
    slug = re.sub(r"[\s-]+", "-", words.strip()).strip("-")
    return slug[:max_chars].rstrip("-") or "section"


def over_limit(section):
    limit = section.get("word_limit")
    return bool(limit and word_count(section.get("draft")) > limit * 1.1)


def sync_requirements(requirements, sections):
    statuses = {s["key"]: s["status"] for s in sections}
    return [
        {**r, "done": statuses.get(r["sectionKey"]) == "approved"}
        if r["kind"] == "section" and r.get("sectionKey")
        else r
        for r in requirements or []
    ]


def compute_readiness(sections, requirements):
    credit = {"empty": 0, "drafted": 0.6, "edited": 0.85, "approved": 1}
    required = [s for s in sections if s["required"]]
    checks = [r for r in requirements or [] if r["kind"] != "section"]
    written = sum(
        min(credit[s["status"]], 0.6 if over_limit(s) else 1) for s in required
    )
    left = written / len(required) if required else 0
    right = sum(bool(r["done"]) for r in checks) / len(checks) if checks else 0
    score = 0.7 * left + 0.3 * right if required and checks else left + right
    return math.floor(score * 100 + 0.5)


def positive_id(value):
    return type(value) is int and 0 < value <= 9007199254740991


def library_proof(stored):
    """Old bare evidence arrays cannot attest to all the sources of an answer."""
    unknown = {"kind": "unknown"}
    if not isinstance(stored, dict):
        return (stored if isinstance(stored, list) else [], unknown)
    evidence = stored.get("evidence", [])
    if not isinstance(evidence, list):
        return [], unknown
    proof = stored.get("provenance", {})
    if stored.get("version") != 1 or not isinstance(proof, dict):
        return evidence, unknown
    if proof.get("kind") == "manual":
        return evidence, {"kind": "manual"}
    ids = proof.get("sourceDocumentIds")
    if (
        proof.get("kind") == "sources"
        and isinstance(ids, list)
        and all(map(positive_id, ids))
    ):
        return evidence, {"kind": "sources", "sourceDocumentIds": ids}
    return evidence, unknown


def section_provenance(section):
    meta = section.get("draft_meta") or {}
    ids = meta.get("sourceDocumentIds")
    if ids is None and (
        section.get("status") == "drafted"
        or any(
            meta.get(k)
            for k in ("modelId", "promptVersion", "draftedAt", "libraryItemIds")
        )
    ):
        return {"kind": "unknown"}
    if ids is not None and (
        not isinstance(ids, list) or not all(map(positive_id, ids))
    ):
        return {"kind": "unknown"}
    dependencies = set(ids or [])
    for entry in meta.get("evidence", []):
        if not positive_id(entry.get("documentId")):
            return {"kind": "unknown"}
        dependencies.add(entry["documentId"])
    if ids is not None or dependencies:
        return {"kind": "sources", "sourceDocumentIds": sorted(dependencies)}
    return {"kind": "manual"}


def cleaned_list(values):
    seen, out = set(), []
    for raw in values:
        text = " ".join(raw.split())
        if text and text.lower() not in seen:
            out.append(text[:500])
            seen.add(text.lower())
        if len(out) == 30:
            break
    return out


def sanitize_extracted(raw):
    seen, sections = set(), []
    for section in raw["sections"]:
        question = " ".join(section["question"].split())[:1000]
        if not question:
            continue
        source = section["key"] or question
        key = slug_key(source)
        suffix = 2
        while key in seen:
            key = f"{slug_key(source, 44)}-{suffix}"
            suffix += 1
        seen.add(key)
        sections.append(
            {
                **section,
                "key": key,
                "question": question,
                "guidance": " ".join((section["guidance"] or "").split())[:2000]
                or None,
            }
        )
        if len(sections) == 40:
            break
    out = {**raw, "sections": sections}
    for field in ("eligibility", "attachments", "format"):
        out[field] = cleaned_list(raw[field])
    for field, limit in (("title", 512), ("funder", 256), ("summary", 2000)):
        value = (raw[field] or "").strip()
        out[field] = (" ".join(value.split()) if field == "summary" else value)[
            :limit
        ] or None
    for field in ("amountMin", "amountMax"):
        value = raw[field]
        out[field] = (
            math.floor(value + 0.5)
            if value and math.isfinite(value) and value > 0
            else None
        )
    if out["amountMin"] and out["amountMax"]:
        out["amountMin"] = min(out["amountMin"], out["amountMax"])
    try:
        out["deadline"] = date.fromisoformat(raw["deadline"].strip()).isoformat()
    except (AttributeError, ValueError):
        out["deadline"] = None
    return out


def requirements_from(extracted, previous):
    ticks = {r["id"]: r["done"] for r in previous or []}
    rows = []

    def add(key, kind, text, section=None):
        rows.append(
            {
                "id": key,
                "kind": kind,
                "text": text,
                "done": ticks.get(key, False),
                "sectionKey": section,
            }
        )

    for rule in extracted["eligibility"]:
        add("eligibility:" + slug_key(rule, 40), "eligibility", rule)
    if extracted["deadline"]:
        add("deadline", "deadline", "Submit by " + extracted["deadline"])
    lo, hi = extracted["amountMin"], extracted["amountMax"]
    if lo or hi:
        if lo and hi:
            amount = f"between ${lo:,} and ${hi:,}"
        else:
            amount = f"at most ${hi:,}" if hi else f"at least ${lo:,}"
        add("budget", "budget", "Request " + amount)
    for s in extracted["sections"]:
        prefix = "Answer" if s["required"] else "Optional"
        suffix = f" ({s['wordLimit']} words)" if s["wordLimit"] else ""
        add(
            "section:" + s["key"],
            "section",
            f"{prefix}: {s['question']}{suffix}",
            s["key"],
        )
    for field, kind in (("attachments", "attachment"), ("format", "format")):
        for rule in extracted[field]:
            add(kind + ":" + slug_key(rule, 40), kind, rule)
    return rows


def review_findings(application, sections, requirements, today):
    findings = []

    def add(id_, severity, kind, key, message, suggestion=None):
        findings.append(
            {
                "id": id_,
                "severity": severity,
                "kind": kind,
                "sectionKey": key,
                "message": message,
                "suggestion": suggestion,
            }
        )

    for s in sections:
        key, status = s["key"], s["status"]
        if s["required"] and status == "empty":
            add(
                "missing:" + key,
                "blocker",
                "missing",
                key,
                f'"{s["question"]}" has no answer yet.',
                "Draft it from your sources, or write it by hand.",
            )
        if over_limit(s):
            add(
                "over_limit:" + key,
                "warning",
                "over_limit",
                key,
                f"{word_count(s['draft'])} words against a limit of {s['word_limit']}.",
                "Cut to the limit; funders often truncate or reject over-length answers.",
            )
        if (
            status not in ("empty", "approved")
            and s.get("draft")
            and not (s.get("draft_meta") or {}).get("cites")
        ):
            add(
                "unsupported:" + key,
                "note",
                "unsupported",
                key,
                "This answer cites none of your sources.",
                "Add the document that backs its claims, or approve it as written knowledge.",
            )
    for r in requirements:
        if r["done"]:
            continue
        if r["kind"] == "eligibility":
            add(
                "eligibility:" + r["id"],
                "warning",
                "eligibility",
                None,
                "Eligibility not confirmed: " + r["text"],
                "Tick it once you have checked it, or drop the application if it does not apply.",
            )
        if r["kind"] == "attachment":
            add(
                "attachment:" + r["id"],
                "note",
                "attachment",
                None,
                "Attachment still to gather: " + r["text"],
            )
    if application.get("deadline"):
        days = (date.fromisoformat(str(application["deadline"])[:10]) - today).days
        unit = "day" if abs(days) == 1 else "days"
        if days < 0:
            add(
                "deadline:passed",
                "blocker",
                "deadline",
                None,
                f"The deadline passed {-days} {unit} ago.",
                "Ask the funder about the next cycle, or withdraw the application.",
            )
        elif days <= 3:
            add(
                "deadline:soon",
                "warning",
                "deadline",
                None,
                "The deadline is today."
                if days == 0
                else f"{days} {unit} to the deadline.",
            )
    return findings
