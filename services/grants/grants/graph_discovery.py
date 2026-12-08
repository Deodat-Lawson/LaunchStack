"""Native funder discovery. Keep private planning/scoring separate from public search."""

import operator
import time
from typing import Annotated, Literal, TypedDict

from langchain_core.messages import AIMessage
from langchain_core.tools import tool
from langgraph.graph import END, START, StateGraph
from langgraph.prebuilt import ToolNode
from langgraph.runtime import Runtime
from langgraph.types import Send
from langsmith import tracing_context
from pydantic import Field

from . import prompts
from .graph_search_terms import PUBLIC_TERMS, TOPICS, allowed_region
from .graph_tools import CALL_SECONDS, Invocation
from .platform import call
from .provider import Output
from .stages import describe_listings, load_profile, rank_listings
from .stages_evidence import dependencies, profile_block, validate_access

BATCH = 20
PER_SOURCE_LIMIT = 25
MAX_INPUT_BYTES = 96000
PHASE_SECONDS = 210
MAX_CONCURRENCY = 2


class PublicQuery(Output):
    keywords: Annotated[list[str], Field(min_length=1, max_length=8)]
    applicantType: Literal[
        "nonprofit", "small_business", "for_profit", "individual", "any"
    ]
    geography: str | None
    includeWeb: bool


class State(TypedDict, total=False):
    options: dict
    profile: dict | None
    deps: dict
    plan: dict
    opportunities: list[dict]
    sources: list[dict]
    batches: Annotated[list[dict], operator.add]
    result: dict


class BatchInput(TypedDict):
    ordinal: int
    opportunities: list[dict]
    profile_text: str
    deps: dict


def load(state: State, runtime: Runtime[Invocation]):
    ctx = runtime.context
    ctx.check_time()
    profile = load_profile(ctx.actor)
    deps = dependencies(profile)
    validate_access(ctx.actor, deps)
    return {"profile": profile, "deps": deps}


def plan_route(state: State):
    return "manual" if state["options"].get("keywords") else "plan"


def manual(state: State):
    opts, profile = state["options"], state["profile"] or {}
    geo = allowed_region(next(iter(profile.get("geography") or []), None))
    return {
        "plan": {
            "keywords": opts["keywords"],
            "geography": opts.get("geography") or geo,
            "applicantType": opts.get("applicantType")
            or profile.get("applicantType")
            or "any",
            "rationale": "Keywords given by hand.",
        }
    }


def profile_text(profile):
    # One bounded view is used for both planning and scoring; retain provenance of
    # the whole view so shortening text can never relax an access requirement.
    return profile_block(profile).encode()[:12000].decode(errors="ignore")


def plan(state: State, runtime: Runtime[Invocation]):
    profile = state["profile"]
    if not profile:
        raise ValueError(
            "Build the organisation profile first, or give keywords to search for."
        )
    system = prompts.FUNDER_PLAN_SYSTEM + (
        "\nChoose each keyword exactly from this public topic list: "
        + ", ".join(TOPICS)
        + ". For geography choose a US state, broad region, ISO two-letter country code or null. "
        "Keep names, addresses, quotes and internal project descriptions out of search arguments."
    )
    value, _ = runtime.context.model(
        "funder_plan",
        system,
        "ORGANISATION PROFILE\n" + profile_text(profile),
        state["deps"],
        "discovery:plan",
        500,
        MAX_INPUT_BYTES,
    )
    terms = [
        PUBLIC_TERMS[t.strip().casefold()]
        for t in value["keywords"]
        if t.strip().casefold() in PUBLIC_TERMS
    ]
    if not terms:
        raise ValueError(
            "The planner returned no public funding topic. Give keywords to search for."
        )
    opts = state["options"]
    return {
        "plan": {
            **value,
            "keywords": list(dict.fromkeys(terms)),
            "geography": opts.get("geography") or allowed_region(value["geography"]),
            "applicantType": opts.get("applicantType") or value["applicantType"],
        }
    }


def search(state: State, runtime: Runtime[Invocation]):
    ctx = runtime.context
    plan = state["plan"]
    validate_access(ctx.actor, state["deps"])

    @tool(response_format="content_and_artifact")
    def search_listings(query: PublicQuery):
        """Search the enabled public funder listings using only admitted query fields."""
        ctx.check_time(CALL_SECONDS)
        results = call(
            ctx.actor,
            "searchGrants",
            {
                **query.model_dump(exclude_none=True),
                "limit": PER_SOURCE_LIMIT,
                "timeoutMs": CALL_SECONDS * 1000,
            },
        )
        ctx.check_time()
        return str(len(results["opportunities"])), results

    args = PublicQuery(
        keywords=plan["keywords"],
        geography=plan["geography"],
        applicantType=plan["applicantType"],
        includeWeb=state["options"].get("includeWeb", True),
    )
    request = AIMessage(
        content="",
        tool_calls=[
            {
                "id": "search-listings",
                "name": "search_listings",
                "args": {"query": args.model_dump()},
            }
        ],
    )
    node = ToolNode([search_listings], handle_tool_errors=False)
    result = node.invoke({"messages": [request]})["messages"][0].artifact
    opportunities, sources = result["opportunities"], result["sources"]
    if len(opportunities) > 2 * PER_SOURCE_LIMIT:
        raise ValueError("Public search exceeded the opportunity limit.")
    if (
        not opportunities
        and any(s["status"] == "failed" for s in sources)
        and not any(s["status"] == "ok" for s in sources)
    ):
        raise ValueError(
            "Grant search is unavailable. Try again when its sources are online."
        )
    return {"opportunities": opportunities, "sources": sources}


def score_route(state: State):
    if not (state["opportunities"] and state["profile"]):
        return "finish"
    return [
        Send(
            "score",
            {
                "ordinal": i,
                "opportunities": state["opportunities"][i : i + BATCH],
                "profile_text": profile_text(state["profile"]),
                "deps": state["deps"],
            },
        )
        for i in range(0, len(state["opportunities"]), BATCH)
    ]


def score(state: BatchInput, runtime: Runtime[Invocation]):
    batch = state["opportunities"]
    scores, _ = runtime.context.model(
        "funder_fit",
        prompts.FIT_SYSTEM,
        "ORGANISATION PROFILE\n"
        + state["profile_text"]
        + "\n\nOPPORTUNITIES\n"
        + describe_listings(batch),
        state["deps"],
        f"discovery:fit:{state['ordinal']}",
        4096,
        MAX_INPUT_BYTES,
    )
    allowed = {o["externalId"] for o in batch}
    fits = {
        row["externalId"]: {k: row[k] for k in ("score", "why", "concerns")}
        for row in scores["scores"]
        if row["externalId"] in allowed
    }
    return {"batches": [{"ordinal": state["ordinal"], "fits": fits}]}


def finish(state: State, runtime: Runtime[Invocation]):
    runtime.context.check_time()
    fits = {}
    for batch in sorted(state["batches"], key=lambda b: b["ordinal"]):
        fits.update(batch["fits"])
    return {
        "result": {
            **state["deps"],
            "plan": state["plan"],
            "sources": state["sources"],
            "scored": rank_listings(state["opportunities"], fits),
        }
    }


GRAPH = (
    StateGraph(State, context_schema=Invocation)
    .add_node("load", load)
    .add_node("plan", plan)
    .add_node("manual", manual)
    .add_node("search", search)
    .add_node("score", score, input_schema=BatchInput)
    .add_node("finish", finish)
    .add_edge(START, "load")
    .add_conditional_edges("load", plan_route, ["manual", "plan"])
    .add_edge("manual", "search")
    .add_edge("plan", "search")
    .add_conditional_edges("search", score_route, ["score", "finish"])
    .add_edge("score", "finish")
    .add_edge("finish", END)
    .compile(name="grants-funder-discovery")
)


def discover(actor, options):
    with tracing_context(enabled=False):
        state = GRAPH.invoke(
            {"options": options, "batches": []},
            context=Invocation(actor, time.monotonic() + PHASE_SECONDS),
            config={"max_concurrency": MAX_CONCURRENCY, "recursion_limit": 7},
        )
    return state["result"]
