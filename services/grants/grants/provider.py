"""Structured outputs at the Grants/LaunchStack model boundary."""

from typing import Annotated, Literal

from pydantic import BaseModel, ConfigDict, Field, ValidationError

from .platform import call


class Output(BaseModel):
    model_config = ConfigDict(extra="forbid", strict=True, allow_inf_nan=False)


class Plan(Output):
    keywords: Annotated[list[str], Field(min_length=1, max_length=6)]
    applicantType: Literal[
        "nonprofit", "small_business", "for_profit", "individual", "any"
    ]
    geography: str | None
    rationale: str


class Fit(Output):
    externalId: str
    score: Annotated[int, Field(ge=0, le=100)]
    why: Annotated[list[str], Field(max_length=4)]
    concerns: Annotated[list[str], Field(max_length=4)]


class Scores(Output):
    scores: list[Fit]


class Section(Output):
    key: str
    question: str
    guidance: str | None
    wordLimit: Annotated[int, Field(gt=0)] | None
    required: bool


class Extracted(Output):
    title: str | None
    funder: str | None
    summary: str | None
    deadline: str | None
    amountMin: float | None
    amountMax: float | None
    eligibility: list[str]
    sections: list[Section]
    attachments: list[str]
    format: list[str]


class Draft(Output):
    draft: Annotated[str, Field(min_length=1)]
    cites: list[int]
    gaps: list[str]


class Finding(Output):
    severity: Literal["blocker", "warning", "note"]
    kind: Literal[
        "missing",
        "weak",
        "unsupported",
        "over_limit",
        "eligibility",
        "deadline",
        "inconsistent",
        "attachment",
    ]
    sectionKey: str | None
    message: str
    suggestion: str | None


class Review(Output):
    summary: str
    findings: list[Finding]


class Eligibility(Output):
    condition: Annotated[str, Field(min_length=1)]
    status: Literal["met", "unmet", "unknown"]
    reason: Annotated[str, Field(min_length=1)]
    cites: list[int]


class Assessment(Output):
    summary: str
    findings: list[Eligibility]


class EvidenceCriterion(Output):
    criterionId: str
    noticeQuote: str
    check: str
    query: str
    required: bool


class EvidencePlan(Output):
    complete: bool
    criteria: list[EvidenceCriterion]


class Observation(Output):
    status: Literal["met", "unmet", "unknown"]
    reason: Annotated[str, Field(min_length=1, max_length=600)]
    cites: Annotated[list[int], Field(max_length=4)]


class EvidenceCheck(Output):
    observations: Annotated[list[Observation], Field(max_length=6)]


MODELS = {
    "grant_evidence_plan": (EvidencePlan, "fast", 0.1),
    "grant_evidence_check": (EvidenceCheck, "default", 0.1),
    "funder_plan": (Plan, "fast", 0.3),
    "funder_fit": (Scores, "fast", 0.2),
    "grant_request": (Extracted, "fast", 0.1),
    "section_draft": (Draft, "default", 0.4),
    "section_rewrite": (Draft, "default", 0.3),
    "application_review": (Review, "default", 0.2),
    "grant_assessment": (Assessment, "default", 0.2),
}


def inline_schema(model):
    schema = model.model_json_schema()
    definitions = schema.pop("$defs", {})

    def resolve(value):
        if isinstance(value, list):
            return [resolve(v) for v in value]
        if not isinstance(value, dict):
            return value
        if "$ref" in value:
            return resolve(definitions[value["$ref"].split("/")[-1]])
        return {
            k: resolve(v)
            for k, v in value.items()
            if k != "title" or isinstance(v, dict)
        }

    return resolve(schema)


def structured(
    actor,
    name,
    system,
    user,
    dependencies,
    *,
    call_key=None,
    max_tokens=None,
    timeout_ms=None,
):
    model, route, temperature = MODELS[name]
    reply = call(
        actor,
        "structured",
        {
            "route": route,
            "temperature": temperature,
            "name": name,
            "system": system,
            "user": user,
            "schema": inline_schema(model),
            "documentIds": dependencies["sourceDocumentIds"],
            "requireAll": dependencies["requireAll"],
            "callKey": call_key or name,
            **({"maxTokens": max_tokens} if max_tokens else {}),
            **({"timeoutMs": timeout_ms} if timeout_ms else {}),
        },
    )
    try:
        output = model.model_validate(reply["result"]).model_dump()
    except ValidationError:
        # A provider validation exception may contain sensitive source text.
        raise ValueError(
            "The workspace model returned an invalid Grants result."
        ) from None
    return output, reply["modelId"]
