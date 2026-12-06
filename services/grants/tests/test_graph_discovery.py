"""Exercise native discovery through the same stages.compute entry as Inngest."""

import json

import pytest
from test_stages import RecordedPlatform

from grants import graph_discovery, provider, stages, stages_evidence

ACTOR = {
    "orgId": "123",
    "userId": "test-writer",
    "runId": "run-test",
    "stepId": "funders",
    "leaseToken": "lease",
}
SECRET = "Confidential clinical site 6491 Avenue"


class PublicFixture(RecordedPlatform):
    def __init__(self):
        super().__init__()
        self.profile["summary"] = SECRET
        self.profile["geography"] = [SECRET]
        self.plan = {
            "keywords": ["literacy", SECRET],
            "rationale": SECRET,
            "applicantType": "nonprofit",
            "geography": SECRET,
        }
        self.opportunities = [self.opportunity]
        self.source_status = "ok"

    def __call__(self, actor, operation, payload):
        assert actor == ACTOR
        value = super().__call__(actor, operation, payload)
        if operation == "structured" and payload["name"] == "funder_plan":
            return {**value, "result": self.plan}
        if operation == "searchGrants":
            return {
                "opportunities": self.opportunities,
                "sources": [
                    {
                        "id": "grants_gov",
                        "status": self.source_status,
                        "found": len(self.opportunities),
                        "detail": None,
                    }
                ],
            }
        return value


@pytest.fixture
def fixture(monkeypatch):
    fixture = PublicFixture()
    for mod in (graph_discovery, provider, stages_evidence, stages):
        monkeypatch.setattr(mod, "call", fixture)
    return fixture


def discover(options=None, executor="inngest"):
    return stages.compute(
        None,
        ACTOR,
        {"executor": executor, "kind": "funders", "input": {"funders": options or {}}},
        {"key": "funders"},
    )


def test_planned_public_search_has_no_private_text(fixture):
    result = discover()
    assert (
        result["plan"]["keywords"] == ["literacy"]
        and result["plan"]["geography"] is None
    )
    assert result["scored"][0]["fit"]["score"] == 80
    assert result["sourceDocumentIds"] == [3]
    (outbound,) = [p for name, p in fixture.calls if name == "searchGrants"]
    assert SECRET not in json.dumps(outbound)
    assert outbound == {
        "keywords": ["literacy"],
        "applicantType": "nonprofit",
        "includeWeb": True,
        "limit": 25,
        "timeoutMs": 30000,
    }
    models = [p for name, p in fixture.calls if name == "structured"]
    assert [(p["callKey"], p["route"]) for p in models] == [
        ("discovery:plan", "fast"),
        ("discovery:fit:0", "fast"),
    ]
    assert all(p["documentIds"] == [3] and p["maxTokens"] <= 4096 for p in models)


def test_manual_keywords_and_source_selection_work_without_profile(fixture):
    fixture.profile = None
    opts = {
        "keywords": ["Writer entered focus"],
        "geography": "Writer entered locality",
        "includeWeb": False,
    }
    result = discover(opts)
    assert result["scored"][0]["fit"] is None and not result["sourceDocumentIds"]
    assert not any(op == "structured" for op, _ in fixture.calls)
    (query,) = [p for op, p in fixture.calls if op == "searchGrants"]
    assert (
        query["keywords"] == opts["keywords"]
        and query["geography"] == opts["geography"]
        and not query["includeWeb"]
    )


def test_discovery_preserves_government_search_partial_failure_semantics(fixture):
    fixture.opportunities = []
    assert discover()["scored"] == []
    assert sum(op == "structured" for op, _ in fixture.calls) == 1
    fixture.source_status = "failed"
    with pytest.raises(ValueError, match="search is unavailable"):
        discover()


def test_outbound_validator_and_bounded_batch_receipts(fixture):
    fixture.plan["keywords"] = [SECRET]
    with pytest.raises(ValueError, match="no public funding topic"):
        discover()
    assert not any(op == "searchGrants" for op, _ in fixture.calls)
    fixture.opportunities = [
        {**fixture.opportunity, "externalId": str(i)} for i in range(50)
    ]
    fixture.profile["geography"] = ["Oregon"]
    result = discover({"keywords": ["manual"]})
    (query,) = [p for op, p in fixture.calls if op == "searchGrants"]
    assert query["geography"] == "Oregon"
    assert len(result["scored"]) == 50
    keys = [
        p["callKey"]
        for op, p in fixture.calls
        if op == "structured" and p["name"] == "funder_fit"
    ]
    assert sorted(keys) == ["discovery:fit:0", "discovery:fit:20", "discovery:fit:40"]


def test_legacy_poller_keeps_original_planner_and_receipts(fixture):
    fixture.plan["keywords"] = ["literacy"]
    discover(executor="poller")
    keys = [p["callKey"] for op, p in fixture.calls if op == "structured"]
    assert keys == ["funder_plan", "funder_fit:0"]
