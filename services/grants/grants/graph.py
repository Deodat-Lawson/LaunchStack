"""Within one pinned assessment revision, investigate notice criteria against workspace evidence."""

import hashlib
import operator
import re
import time
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Annotated, TypedDict

from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.graph import END, START, StateGraph
from langgraph.prebuilt import ToolNode
from langgraph.runtime import Runtime
from langgraph.types import Send
from langsmith import tracing_context

from . import prompts
from .graph_tools import CALL_SECONDS, Invocation
from .platform import call
from .stages_evidence import (
    citations,
    dependencies,
    evidence_block,
    passages,
    validate_access,
)

# Bounds per assessment revision. Every model call also has a provider-side completion cap.
MAX_BRANCHES = 4
MAX_CONCURRENCY = 2
MAX_PASSAGES = 4
MAX_NOTICE_BYTES = 10000
MAX_PROMPT_BYTES = 14000
PHASE_SECONDS = 180
PLANNER_TOKENS = 1200
CHECK_TOKENS = 600
VERSION = "grant-evidence/1"


@dataclass(frozen=True)
class Case(Invocation):
    closing_date: str


@dataclass(frozen=True)
class Criterion:
    id: str
    basis: str
    question: str
    query: str
    required: bool


class State(TypedDict, total=False):
    notice: str
    eligibility: str
    feedback: str
    criteria: list[Criterion]
    plan_gap: bool
    proposed: int
    planner_model: str | None
    branches: Annotated[list[dict], operator.add]
    assessment: dict


class BranchInput(TypedDict):
    criterion: Criterion


def normalized(value):
    return " ".join(value.casefold().split())


def words(value):
    return set(re.findall(r"\w+", normalized(value)))


def admit_plan(value, notice, eligibility):
    by_id = {}
    gap = not value["complete"]
    for proposal in value["criteria"]:
        raw_id = proposal["criterionId"]
        basis, question, query = (
            proposal[k].strip() for k in ("noticeQuote", "check", "query")
        )
        if (
            not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", raw_id)
            or not (basis and normalized(basis) in normalized(notice))
            or not (0 < len(question) <= 320 and 0 < len(query) <= 320)
            or len(basis) > 1600
        ):
            gap = True
            continue
        # Only opaque IDs leave the product's protected assessment or enter receipt keys.
        key = hashlib.sha256(raw_id.encode()).hexdigest()[:20]
        optional = bool(
            re.search(r"\b(optional|preferred|not required)\b", basis, re.IGNORECASE)
        )
        criterion = Criterion(
            key, basis, question, query, proposal["required"] or not optional
        )
        if key in by_id and by_id[key] != criterion:
            gap = True
            continue
        by_id[key] = criterion
    criteria = sorted(by_id.values(), key=lambda c: (not c.required, c.id))
    # The planner must account for the actual eligibility field, including a clause it
    # might otherwise omit while returning a plausible and completely cited partial plan.
    covered = words(" ".join(c.basis for c in criteria))
    if words(eligibility) - covered - {"and", "or"}:
        gap = True
    return criteria[:MAX_BRANCHES], gap or len(criteria) > MAX_BRANCHES


def plan(state: State, runtime: Runtime[Case]):
    notice = state["notice"]
    feedback = state["feedback"]
    if (
        not notice
        or len(notice.encode()) > MAX_NOTICE_BYTES
        or len(feedback.encode()) > 1800
    ):
        return {"criteria": [], "plan_gap": True, "proposed": 0, "planner_model": None}
    value, model = runtime.context.model(
        "grant_evidence_plan",
        prompts.EVIDENCE_PLAN_SYSTEM,
        f"GOVERNING NOTICE\n{notice}\n\nREVIEWER FEEDBACK\n{feedback}",
        dependencies(),
        "investigate:plan",
        PLANNER_TOKENS,
        MAX_PROMPT_BYTES,
    )
    criteria, gap = admit_plan(value, notice, state["eligibility"])
    return {
        "criteria": criteria,
        "plan_gap": gap,
        "proposed": len(value["criteria"]),
        "planner_model": model,
    }


def dispatch(state: State):
    return [
        Send("investigate", {"criterion": c}) for c in state["criteria"]
    ] or "synthesize"


def lookup(case, criterion):
    # Bind actor, workspace, receipt key and limits on the host. The model supplies
    # only a short internal query. No external search tool is available in this phase.
    @tool(response_format="content_and_artifact")
    def search_workspace(query: str):
        """Find versioned workspace excerpts for this eligibility check."""
        case.check_time(CALL_SECONDS)
        rows = call(
            case.actor,
            "retrieve",
            {
                "query": query,
                "callKey": "investigate:retrieve:" + criterion.id,
                "timeoutMs": CALL_SECONDS * 1000,
            },
        )
        case.check_time()
        pinned = [
            r
            for r in rows
            if type((r.get("metadata") or {}).get("versionId")) is int
            and r["metadata"]["versionId"] > 0
        ]
        result = passages(pinned, exact=True)[:MAX_PASSAGES]
        for entry in result:
            entry["title"] = entry["title"][:120]
        return str(len(result)), result

    request = AIMessage(
        content="",
        tool_calls=[
            {
                "id": criterion.id,
                "name": "search_workspace",
                "args": {"query": criterion.query},
            }
        ],
    )
    node = ToolNode([search_workspace], handle_tool_errors=False)
    return node.invoke({"messages": [request]})["messages"][0].artifact


def investigate(state: BranchInput, runtime: Runtime[Case]):
    case = runtime.context
    criterion = state["criterion"]
    evidence = lookup(case, criterion)
    deps = dependencies(evidence=evidence)
    validate_access(case.actor, deps)
    observations = []
    model = None
    if evidence:
        value, model = case.model(
            "grant_evidence_check",
            prompts.EVIDENCE_CHECK_SYSTEM,
            f"NOTICE CLAUSE\n{criterion.basis}\n\nCHECK\n{criterion.question}\n\nNUMBERED EVIDENCE\n{evidence_block(evidence)}",
            deps,
            "investigate:check:" + criterion.id,
            CHECK_TOKENS,
            MAX_PROMPT_BYTES,
        )
        for observation in value["observations"]:
            refs = citations(observation["cites"], evidence)
            if not refs and observation["status"] != "unknown":
                observations.append(
                    {
                        "status": "unknown",
                        "reason": "No cited source supports this conclusion.",
                        "cites": [],
                    }
                )
            else:
                observations.append({**observation, "cites": refs})
    if not observations:
        observations.append(
            {
                "status": "unknown",
                "reason": "No versioned workspace evidence established this check.",
                "cites": [],
            }
        )
    return {
        "branches": [
            {
                "id": criterion.id,
                "observations": observations,
                "evidence": evidence,
                "model": model,
            }
        ]
    }


def anchor(source):
    return (
        source["documentId"],
        source["versionId"],
        source["page"] or 0,
        source["quote"],
    )


def synthesize(state: State, runtime: Runtime[Case]):
    case = runtime.context
    case.check_time()
    sources = {}
    observations = {}
    models = set()
    for branch in state["branches"]:
        if branch["model"]:
            models.add(branch["model"])
        local = {}
        for source in branch["evidence"]:
            key = anchor(source)
            local[source["n"]] = key
            # In the event of duplicate hits, choose the title independently of arrival order.
            if key not in sources or source["title"] < sources[key]["title"]:
                sources[key] = source
        entries = observations.setdefault(branch["id"], set())
        for o in branch["observations"]:
            cited = tuple(sorted({local[n] for n in o["cites"]}))
            entries.add((o["status"], o["reason"], cited))

    numbers = {k: n for n, k in enumerate(sorted(sources), 1)}
    evidence = [{**sources[k], "n": n} for k, n in numbers.items()]
    findings, required_statuses = [], []
    conflicts = 0
    for c in state["criteria"]:
        entries = sorted(observations.get(c.id, set()))
        statuses = {entry[0] for entry in entries}
        status = next(iter(statuses)) if len(statuses) == 1 else "unknown"
        if {"met", "unmet"} <= statuses:
            conflicts += 1
        if c.required:
            required_statuses.append(status)
        # Preserve the evidence on both sides of a disagreement in the ordinary review UI.
        reasons = list(
            dict.fromkeys(
                (s + ": " if len(statuses) > 1 else "") + reason
                for s, reason, _ in entries
            )
        )
        findings.append(
            {
                "criterionId": c.id,
                "condition": c.question,
                "required": c.required,
                "noticeQuote": c.basis,
                "status": status,
                "reason": " ".join(reasons)
                or "No finding was returned for this check.",
                "cites": sorted(
                    {numbers[key] for _, _, cited in entries for key in cited}
                ),
                "observations": [
                    {
                        "status": s,
                        "reason": reason,
                        "cites": [numbers[key] for key in cited],
                    }
                    for s, reason, cited in entries
                ],
            }
        )
    if state["plan_gap"] or not required_statuses:
        required_statuses.append("unknown")
        findings.append(
            {
                "condition": "Eligibility requirements",
                "status": "unknown",
                "reason": "The investigation could not establish complete coverage of the eligibility requirements.",
                "cites": [],
            }
        )
    if (
        case.closing_date
        and case.closing_date[:10] < datetime.now(UTC).date().isoformat()
    ):
        required_statuses.append("unmet")
        findings.append(
            {
                "condition": "Application deadline",
                "status": "unmet",
                "reason": "The deadline has passed.",
                "cites": [],
            }
        )
    eligible = all(status == "met" for status in required_statuses)
    summary = (
        "All required eligibility checks are supported by cited evidence."
        if eligible
        else "The available evidence does not establish all required eligibility checks."
    )
    trace = {
        "graph": VERSION,
        "limits": {
            "branches": MAX_BRANCHES,
            "concurrency": MAX_CONCURRENCY,
            "outputTokens": PLANNER_TOKENS + MAX_BRANCHES * CHECK_TOKENS,
            "promptBytesPerCall": MAX_PROMPT_BYTES,
            "seconds": PHASE_SECONDS,
        },
        "nodes": [
            "plan",
            *(["investigate"] if state["criteria"] else []),
            "synthesize",
        ],
        "proposed": state["proposed"],
        "criterionIds": [c.id for c in state["criteria"]],
        "branches": len(state["criteria"]),
        "workspaceSearches": len(state["branches"]),
        "modelChecks": sum(bool(b["model"]) for b in state["branches"]),
        "conflicts": conflicts,
        "unknowns": sum(f["status"] == "unknown" for f in findings),
    }
    return {
        "assessment": {
            **dependencies(evidence=evidence),
            "eligible": eligible,
            "summary": summary,
            "findings": findings,
            "citations": evidence,
            "modelId": next(iter(sorted(models)), state["planner_model"]),
            "promptVersion": VERSION,
            "trace": trace,
        }
    }


GRAPH = (
    StateGraph(State, context_schema=Case)
    .add_node("plan", plan)
    .add_node("investigate", investigate, input_schema=BranchInput)
    .add_node("synthesize", synthesize)
    .add_edge(START, "plan")
    .add_conditional_edges("plan", dispatch, ["investigate", "synthesize"])
    .add_edge("investigate", "synthesize")
    .add_edge("synthesize", END)
    .compile(name="grants-eligibility")
)


def assess_opportunity(actor, opportunity, feedback):
    eligibility = (opportunity.get("eligibility") or "").strip()
    summary = (opportunity.get("summary") or "").strip()
    notice = "\n".join(
        section
        for section in [
            f"Eligibility: {eligibility}" if eligibility else "",
            f"Synopsis: {summary}" if summary else "",
        ]
        if section
    )
    case = Case(
        actor=actor,
        deadline=time.monotonic() + PHASE_SECONDS,
        closing_date=str(opportunity.get("closes_on") or ""),
    )
    # Platform receipts store sensitive prompts/results under scoped authority. Disable
    # network tracing even if the host globally enables LangSmith for other workflows.
    with tracing_context(enabled=False):
        result = GRAPH.invoke(
            {
                "notice": notice,
                "eligibility": eligibility,
                "feedback": feedback or "",
                "branches": [],
            },
            config={"max_concurrency": MAX_CONCURRENCY, "recursion_limit": 5},
            context=case,
        )
    return result["assessment"]
