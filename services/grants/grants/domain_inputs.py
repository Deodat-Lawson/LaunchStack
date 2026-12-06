"""Wire contracts for the existing Grants editing screens."""

from datetime import date
from typing import Annotated, Literal
from urllib.parse import urlsplit

from pydantic import (
    AfterValidator,
    BaseModel,
    ConfigDict,
    Field,
    StrictInt,
    StringConstraints,
)

FunderStatus = Literal["candidate", "saved", "dismissed", "applied"]
ApplicationStatus = Literal[
    "draft",
    "in_progress",
    "in_review",
    "ready",
    "submitted",
    "awarded",
    "declined",
    "withdrawn",
]
SectionStatus = Literal["empty", "drafted", "edited", "approved"]


def valid_day(value: str) -> str:
    date.fromisoformat(value)
    return value


def valid_url(value: str) -> str:
    url = urlsplit(value)
    if not url.scheme or not url.netloc or any(c.isspace() for c in url.netloc):
        raise ValueError("Expected an absolute URL")
    return value


Day = Annotated[
    str,
    StringConstraints(pattern=r"^[0-9]{4}-[0-9]{2}-[0-9]{2}$"),
    AfterValidator(valid_day),
]
URL = Annotated[str, StringConstraints(max_length=2000), AfterValidator(valid_url)]
Title = Annotated[str, StringConstraints(min_length=1, max_length=512)]
Funder = Annotated[str, StringConstraints(max_length=256)]
Question = Annotated[str, StringConstraints(min_length=1, max_length=1000)]
Answer = Annotated[str, StringConstraints(min_length=1, max_length=100_000)]
Tags = Annotated[
    list[Annotated[str, StringConstraints(min_length=1, max_length=40)]],
    Field(max_length=10),
]
WordLimit = Annotated[StrictInt, Field(gt=0, le=100_000)]
Amount = Annotated[StrictInt, Field(ge=0, le=2**53 - 1)]


class Input(BaseModel):
    # Match z.object's treatment of extra fields. Tenant and actor always
    # come from the authenticated bridge, never a field in a request.
    model_config = ConfigDict(strict=True, extra="ignore")


class NewFunder(Input):
    title: Title
    funder: Annotated[Funder, StringConstraints(min_length=1)]
    url: URL | None = None
    summary: Annotated[str, StringConstraints(max_length=4000)] | None = None
    closesOn: Day | None = None
    amountMin: Amount | None = None
    amountMax: Amount | None = None


class EditFunder(Input):
    status: FunderStatus


class NewApplication(Input):
    title: Annotated[str, StringConstraints(max_length=512)] = ""
    funder: Funder | None = None
    deadline: Day | None = None
    opportunityId: Annotated[str, StringConstraints(max_length=64)] | None = None
    requestText: Annotated[str, StringConstraints(max_length=200_000)] | None = None
    requestUrl: URL | None = None
    requestDocumentId: Annotated[StrictInt, Field(gt=0, le=2**53 - 1)] | None = None


class RequirementChange(Input):
    id: Annotated[str, StringConstraints(min_length=1, max_length=200)]
    done: bool


class EditApplication(Input):
    title: Title = ""
    funder: Funder | None = None
    status: ApplicationStatus = "draft"
    deadline: Day | None = None
    notes: Annotated[str, StringConstraints(max_length=20_000)] | None = None
    requestText: Annotated[str, StringConstraints(max_length=200_000)] | None = None
    requestUrl: URL | None = None
    requirement: RequirementChange = Field(default=None)


class NewSection(Input):
    question: Question
    guidance: Annotated[str, StringConstraints(max_length=2000)] | None = None
    wordLimit: WordLimit | None = None


class EditSection(Input):
    draft: Annotated[str, StringConstraints(max_length=100_000)] | None = None
    status: SectionStatus = "empty"
    question: Question = ""
    guidance: Annotated[str, StringConstraints(max_length=2000)] | None = None
    wordLimit: WordLimit | None = None


class SaveSection(Input):
    tags: Tags = Field(default_factory=list)


class NewItem(SaveSection):
    question: Question
    answer: Answer


class EditItem(SaveSection):
    question: Question = ""
    answer: Answer = ""
