"""Grant-specific admission and provenance of profile facts, passages, and saved answers."""

import re

from .platform import PlatformError, call
from .stages_rules import library_proof, positive_id, section_provenance


def profile_for_prompt(view):
    if not view:
        return None
    facts = [
        {
            "key": f["key"][:64],
            "label": f["label"][:120],
            "value": f["value"][:2000],
            "cites": f["cites"],
            "source": f["source"],
        }
        for f in view["facts"]
    ]
    for field, key, label in (
        ("people", "team", "Team"),
        ("services", "products_and_services", "Products and services"),
        ("projects", "projects", "Projects"),
    ):
        entries = view.get(field, [])
        if entries:
            value = "; ".join(
                e["name"] + (" — " + e["detail"] if e.get("detail") else "")
                for e in entries
            )
            facts.append(
                {
                    "key": key,
                    "label": label,
                    "value": value[:2000],
                    "cites": sorted({n for e in entries for n in e["cites"]}),
                    "source": "manual"
                    if all(e["source"] == "manual" for e in entries)
                    else "documents",
                }
            )
    if view.get("markets"):
        facts.append(
            {
                "key": "markets",
                "label": "Markets",
                "value": ", ".join(view["markets"])[:2000],
                "cites": [],
                "source": "documents",
            }
        )
    return {
        "summary": view.get("summary") or "",
        "applicantType": view.get("applicantType") or "any",
        "focusAreas": view["focusAreas"][:10],
        "geography": view["geography"][:8],
        "facts": facts[:40],
        "evidence": [{**e, "url": None} for e in view["evidence"]],
        "sourceDocumentIds": view["sourceDocumentIds"],
        "builtFrom": {
            "documents": view["documents"],
            "snippets": len(view["evidence"]),
        },
        "builtAt": view.get("builtAt"),
        "promptVersion": "profile-reader/2026-10-03.9",
    }


def profile_block(profile):
    if not profile:
        return "(no organisation profile has been built yet)"
    return "\n".join(
        line
        for line in [
            profile["summary"],
            "Applicant type: " + profile["applicantType"],
            "Focus areas: " + ", ".join(profile["focusAreas"])
            if profile["focusAreas"]
            else "",
            "Geography: " + ", ".join(profile["geography"])
            if profile["geography"]
            else "",
            "Facts:\n"
            + "\n".join("- " + f["label"] + ": " + f["value"] for f in profile["facts"])
            if profile["facts"]
            else "",
        ]
        if line
    )


def passages(raw, *, exact=False):
    evidence, seen = [], set()
    for row in raw:
        meta = row.get("metadata") or {}
        document = meta.get("documentId") or row.get("documentId")
        if isinstance(document, str) and document.isascii() and document.isdecimal():
            document = int(document)
        quote = " ".join((row.get("pageContent") or "").split())
        if not quote or not positive_id(document):
            continue
        quote = quote if len(quote) <= 700 else quote[:699] + "…"
        page = meta.get("page") or row.get("pageNumber")
        version = meta.get("versionId")
        key = (document, version, page, quote if exact else quote[:80].lower())
        if key in seen:
            continue
        seen.add(key)
        evidence.append(
            {
                "n": len(evidence) + 1,
                "documentId": document,
                **({"versionId": version} if positive_id(version) else {}),
                "title": meta.get("documentTitle")
                or row.get("title")
                or "Untitled source",
                "page": page if type(page) is int else None,
                "quote": quote,
                "url": None,
            }
        )
        if len(evidence) == 8:
            break
    return evidence


def evidence_block(evidence):
    def line(e):
        page = f" (p. {e['page']})" if e.get("page") else ""
        return f"[{e['n']}] {e['title']}{page}: {e['quote']}"

    return (
        "\n\n".join(map(line, evidence))
        or "(no excerpts were retrieved for this question)"
    )


def citations(cites, evidence):
    allowed = {e["n"] for e in evidence}
    if any(type(n) is not int or n not in allowed for n in cites):
        raise ValueError(
            "The model cited a source outside the supplied evidence. Existing work was preserved."
        )
    return sorted(set(cites))


def validate_access(actor, result):
    ids = result["sourceDocumentIds"]
    allowed = call(actor, "readable", {"documentIds": ids})
    if result.get("requireAll") and not allowed["all"]:
        raise PlatformError(
            403,
            {
                "error": "This draft has unknown source evidence provenance. Redraft from readable sources first."
            },
        )
    if set(ids) - set(allowed["documentIds"]):
        raise PlatformError(
            403,
            {
                "error": "This run uses evidence you can no longer read. Redraft from readable sources first."
            },
        )


def proof_ids(evidence):
    ids = [entry.get("documentId") for entry in evidence]
    if not all(map(positive_id, ids)):
        raise PermissionError("This draft has an unresolvable evidence citation.")
    return set(ids)


def dependencies(profile=None, evidence=(), request_id=None, library=()):
    ids = set(profile["sourceDocumentIds"] if profile else []) | proof_ids(evidence)
    if request_id is not None:
        ids.add(request_id)
    for item in library:
        ids.update(item["source_ids"])
    return {"sourceDocumentIds": sorted(ids), "requireAll": False}


def add_previous(conn, actor, sections, deps):
    ids, legacy_library = set(deps["sourceDocumentIds"]), set()
    for s in sections:
        meta = s.get("draft_meta") or {}
        proof = section_provenance(s)
        ids.update(proof_ids(meta.get("evidence", [])))
        ids.update(proof.get("sourceDocumentIds", []))
        if proof["kind"] == "unknown":
            deps["requireAll"] = True
            legacy_library.update(meta.get("libraryItemIds") or [])
    if legacy_library:
        rows = conn.execute(
            "SELECT id,evidence FROM pdr_ai_v2_proposal_library_items WHERE company_id=%s AND id=ANY(%s)",
            (actor["orgId"], sorted(legacy_library)),
        ).fetchall()
        if {row["id"] for row in rows} != legacy_library:
            raise PermissionError(
                "This draft refers to a saved answer that no longer exists."
            )
        for row in rows:
            evidence, proof = library_proof(row["evidence"])
            ids.update(proof_ids(evidence))
            ids.update(proof.get("sourceDocumentIds", []))
    deps["sourceDocumentIds"] = sorted(ids)
    validate_access(actor, deps)


STOPWORDS = {
    "a",
    "an",
    "and",
    "are",
    "as",
    "at",
    "be",
    "but",
    "by",
    "for",
    "from",
    "how",
    "in",
    "is",
    "it",
    "of",
    "on",
    "or",
    "that",
    "the",
    "this",
    "to",
    "was",
    "what",
    "when",
    "where",
    "which",
    "who",
    "will",
    "with",
    "your",
    "our",
    "you",
    "we",
    "they",
    "their",
    "its",
    "describe",
    "please",
    "provide",
    "explain",
    "include",
}


def tokens(value):
    out = set()
    for word in re.findall(r"[^\W_]+", value.lower()):
        if len(word) <= 2 or word in STOPWORDS:
            continue
        if len(word) > 4 and word.endswith("ies"):
            word = word[:-3] + "y"
        elif len(word) > 3 and word.endswith("s") and not word.endswith("ss"):
            word = word[:-1]
        if len(word) > 5 and word.endswith("ing"):
            word = word[:-3]
        elif len(word) > 5 and word.endswith("ed"):
            word = word[:-2]
        if len(word) > 2:
            out.add(word)
    return out


def matching_answers(conn, actor, question):
    rows = conn.execute(
        """SELECT id, question, answer, tags, uses, evidence FROM pdr_ai_v2_proposal_library_items
                           WHERE company_id=%s ORDER BY updated_at DESC, created_at DESC LIMIT 500""",
        (actor["orgId"],),
    ).fetchall()
    needle = tokens(question)

    def similarity(value):
        other = tokens(value)
        return len(needle & other) / len(needle | other) if needle and other else 0

    candidates = []
    for row in rows:
        evidence, proof = library_proof(row["evidence"])
        if proof["kind"] == "unknown":
            continue
        try:
            ids = proof_ids(evidence) | set(proof.get("sourceDocumentIds", []))
        except PermissionError:
            continue
        score = max(
            similarity(row["question"]),
            0.9 * similarity(" ".join(row.get("tags") or [])),
        )
        if score >= 0.18:
            candidates.append({**row, "score": score, "source_ids": ids})
    if not candidates:
        return []
    ids = sorted({i for c in candidates for i in c["source_ids"]})
    allowed = set(call(actor, "readable", {"documentIds": ids})["documentIds"])
    matches = [c for c in candidates if c["source_ids"] <= allowed]
    return sorted(matches, key=lambda c: (-c["score"], -c["uses"]))[:3]
