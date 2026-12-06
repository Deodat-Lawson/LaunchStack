"""Stage contracts, including fenced product writes against temporary copies of the real tables.

Set GRANTS_STAGE_TEST_DATABASE_URL to a disposable migrated database for the SQL test.
"""

import os
import uuid

import psycopg
import pytest
from grants import provider, stages, stages_evidence, stages_writes
from grants.platform import PlatformError
from grants.stages_rules import library_proof, section_provenance
from psycopg.rows import dict_row
from psycopg.types.json import Jsonb


class RecordedPlatform:
    def __init__(self):
        self.calls = []
        self.access = {3, 5}
        self.all = False
        self.profile = {
            "summary": "Riverside educates children.",
            "applicantType": "nonprofit",
            "geography": [],
            "markets": [],
            "focusAreas": ["literacy"],
            "facts": [],
            "evidence": [],
            "services": [],
            "projects": [],
            "people": [],
            "sourceDocumentIds": [3],
            "documents": 1,
        }
        self.opportunity = {
            "source": "grants_gov",
            "externalId": "RIV-421",
            "title": "Rural literacy grants",
            "funder": "Reading Fund",
            "url": "https://example.org/grant",
            "summary": "Funding for reading.",
            "opensOn": None,
            "closesOn": "2099-04-01",
            "amountMin": 100,
            "amountMax": 5000,
            "eligibility": "Applicants must run a reading program.",
            "categories": ["Education"],
        }
        self.request = {
            "title": "Literacy program",
            "funder": "Reading Fund",
            "summary": "Expand literacy.",
            "deadline": "2099-04-01",
            "amountMin": 100,
            "amountMax": 5000,
            "eligibility": ["Run a reading program."],
            "sections": [
                {
                    "key": "results",
                    "question": "Describe your literacy results",
                    "guidance": None,
                    "wordLimit": 300,
                    "required": True,
                }
            ],
            "attachments": [],
            "format": [],
        }
        self.draft = {
            "draft": "We helped 45 readers in winter.",
            "cites": [1],
            "gaps": [],
        }
        self.assessment = {
            "summary": "Riverside has a reading program.",
            "findings": [
                {
                    "condition": "Run a reading program.",
                    "status": "met",
                    "reason": "The winter report confirms the program.",
                    "cites": [1],
                }
            ],
        }

    def __call__(self, actor, name, data):
        self.calls.append((name, data))
        if name == "readable":
            return {
                "documentIds": sorted(self.access & set(data["documentIds"])),
                "all": self.all,
            }
        if name == "profile":
            return self.profile
        if name == "retrieve":
            return [
                {
                    "metadata": {
                        "documentId": 5,
                        "documentTitle": "Winter report",
                        "versionId": 23,
                        "page": 2,
                    },
                    "pageContent": "Our reading program helped 45 readers in winter.",
                }
            ]
        if name == "searchGrants":
            return {
                "opportunities": [self.opportunity],
                "sources": [{"id": "grants_gov", "status": "ok", "found": 1}],
            }
        if name == "structured":
            assert not (set(data["documentIds"]) - self.access)
            assert not data["requireAll"] or self.all
            value = {
                "funder_plan": {
                    "keywords": ["literacy"],
                    "applicantType": "nonprofit",
                    "geography": None,
                    "rationale": "Rural education",
                },
                "funder_fit": {
                    "scores": [
                        {
                            "externalId": "RIV-421",
                            "score": 80,
                            "why": ["Literacy"],
                            "concerns": [],
                        }
                    ]
                },
                "grant_request": self.request,
                "section_draft": self.draft,
                "section_rewrite": {**self.draft, "draft": "We taught 45 readers."},
                "application_review": {"summary": "Nearly ready.", "findings": []},
                "grant_assessment": self.assessment,
            }[data["name"]]
            return {"modelId": "test-fixture", "result": value}
        raise AssertionError(name)


@pytest.fixture
def platform(monkeypatch):
    mock = RecordedPlatform()
    for module in (provider, stages, stages_evidence):
        monkeypatch.setattr(module, "call", mock)
    return mock


@pytest.fixture
def actor():
    return {"orgId": "123", "userId": "writer", "runId": "run", "stepId": "step"}


def test_invalid_citations_and_scope_revocation(platform, actor):
    with pytest.raises(ValueError, match="outside the supplied evidence"):
        stages_evidence.citations([2], [{"n": 1}])
    with pytest.raises(PlatformError, match="no longer read"):
        stages.validate_access(actor, {"sourceDocumentIds": [981], "requireAll": False})
    with pytest.raises(PlatformError, match="unknown source"):
        stages.validate_access(actor, {"sourceDocumentIds": [], "requireAll": True})
    assert library_proof([]) == ([], {"kind": "unknown"})
    assert section_provenance(
        {"status": "edited", "draft_meta": {"modelId": "old-model"}}
    ) == {"kind": "unknown"}
    assert section_provenance({"status": "edited", "draft_meta": None}) == {
        "kind": "manual"
    }


def test_assessment_requires_grounded_findings(platform, actor):
    opportunity = {
        **platform.opportunity,
        "closes_on": platform.opportunity["closesOn"],
    }
    assert stages.assess(actor, opportunity, None)["eligible"]
    platform.assessment["findings"][0]["cites"] = []
    result = stages.assess(actor, opportunity, "Check the signatures.")
    assert not result["eligible"] and result["findings"][0]["status"] == "unknown"
    assert (
        "Check the signatures."
        in [p for n, p in platform.calls if n == "structured"][-1]["user"]
    )
    platform.assessment["findings"][0]["cites"] = [1]
    result = stages.assess(actor, {**opportunity, "closes_on": "2020-01-01"}, None)
    assert (
        not result["eligible"]
        and result["findings"][-1]["condition"] == "Application deadline"
    )


def test_model_schemas_inline_existing_keys():
    schema = provider.inline_schema(provider.Extracted)
    assert set(schema["properties"]) == set(schema["required"])
    assert schema["properties"]["title"]["anyOf"][0]["type"] == "string"
    assert (
        schema["properties"]["sections"]["items"]["properties"]["question"]["type"]
        == "string"
    )
    assert "$ref" not in str(schema)


def test_library_matching_and_scoring():
    assert stages_evidence.tokens("industries, services, programs") == {
        "industry",
        "service",
        "program",
    }
    assert (
        stages.compute_readiness(
            [
                {
                    "required": True,
                    "status": "drafted",
                    "word_limit": None,
                    "draft": "hi",
                }
            ],
            [],
        )
        == 60
    )


@pytest.fixture
def db():
    dsn = os.environ.get("GRANTS_STAGE_TEST_DATABASE_URL")
    if not dsn:
        pytest.skip(
            "GRANTS_STAGE_TEST_DATABASE_URL is required for the migrated Postgres stage test"
        )
    with psycopg.connect(dsn, row_factory=dict_row) as conn:
        for name in ("applications", "opportunities", "sections", "library_items"):
            table = "pdr_ai_v2_proposal_" + name
            conn.execute(
                f"CREATE TEMP TABLE {table} (LIKE public.{table} INCLUDING ALL) ON COMMIT DROP"
            )
        yield conn


def test_five_run_types_persist_compatible_results(db, platform, actor):
    app_id = str(uuid.uuid4())
    db.execute(
        """INSERT INTO pdr_ai_v2_proposal_applications
                (id,company_id,title,request_text,created_by_user_id)
                VALUES (%s,123,'Untitled application','Describe how your literacy program helps children throughout the region.','writer')""",
        (app_id,),
    )
    db.execute(
        """INSERT INTO pdr_ai_v2_proposal_library_items
                (id,company_id,question,answer,evidence,created_by_user_id)
                VALUES ('saved',123,'Describe your literacy results','A previously approved answer.',%s,'writer'),
                       ('hidden',123,'Describe your literacy results','Private evidence.',%s,'writer')""",
        (
            Jsonb({"version": 1, "evidence": [], "provenance": {"kind": "manual"}}),
            Jsonb(
                {
                    "version": 1,
                    "evidence": [],
                    "provenance": {"kind": "sources", "sourceDocumentIds": [99]},
                }
            ),
        ),
    )

    def run(kind, item=None, args=None):
        record = {
            "id": "run",
            "kind": kind,
            "input": args or {},
            "application_id": app_id,
        }
        item = {"key": kind, **(item or {})}
        value = stages.compute(db, actor, record, item)
        stages.validate_access(actor, value)
        summary = stages_writes.apply(db, actor, record, item, value)
        return value, summary

    def section():
        return db.execute(
            "SELECT * FROM pdr_ai_v2_proposal_sections WHERE application_id=%s",
            (app_id,),
        ).fetchone()

    found, report = run("funders")
    assert found["plan"]["keywords"] == ["literacy"]
    assert report["counts"] == {"found": 1, "strong": 1}
    assert db.execute("SELECT fit FROM pdr_ai_v2_proposal_opportunities").fetchone()[
        "fit"
    ]["sourceDocumentIds"] == [3]
    run("extract")
    target = {"sectionId": section()["id"]}
    assert section()["status"] == "empty"
    written, report = run("draft", target)
    assert "Private evidence" not in next(
        data["user"]
        for n, data in platform.calls
        if n == "structured" and data["name"] == "section_draft"
    )
    assert report["counts"]["drafted"] == 1
    assert written["meta"]["sourceDocumentIds"] == [3, 5] and written["meta"][
        "cites"
    ] == [1]
    assert written["meta"]["evidence"][0]["page"] == 2
    assert written["meta"]["evidence"][0]["versionId"] == 23
    assert (
        db.execute(
            "SELECT id FROM pdr_ai_v2_proposal_library_items WHERE uses=1"
        ).fetchone()["id"]
        == "saved"
    )
    _, report = run("rewrite", target, {"rewrite": {"preset": "tighten"}})
    assert report["counts"]["after"] < report["counts"]["before"]
    assert section()["status"] == "drafted"
    run("review")
    record = db.execute(
        "SELECT * FROM pdr_ai_v2_proposal_applications WHERE id=%s", (app_id,)
    ).fetchone()
    assert record["title"] == "Literacy program" and record["status"] == "in_review"
    assert record["review"]["summary"] == "Nearly ready." and record["review"][
        "sourceDocumentIds"
    ] == [3, 5]
    db.execute(
        "UPDATE pdr_ai_v2_proposal_sections SET draft='Author edited these results.',status='approved' WHERE id=%s",
        (target["sectionId"],),
    )
    run("extract")
    assert section()["id"] == target["sectionId"] and section()["status"] == "approved"
    assert section()["draft"] == "Author edited these results."
    platform.access.remove(5)
    with pytest.raises(PlatformError):
        run("rewrite", target, {"rewrite": {"preset": "plainer"}})
    assert section()["draft"] == "Author edited these results."
