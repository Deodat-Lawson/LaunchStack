"""Run the compiled qualification graph with an actor-bound workspace/model fixture."""

import json
import threading
import time

import pytest

from grants import graph, provider, stages_evidence
from grants.platform import PlatformError

ACTOR = {
    "orgId": 1,
    "userId": "writer",
    "runId": "test-run",
    "stepId": "assess:2",
    "leaseToken": "fence",
}
NOTICE = "Fiscal sponsorship required"
OPPORTUNITY = {"eligibility": NOTICE, "summary": "Literacy.", "closes_on": "2099-12-31"}


def criterion(key):
    return {
        "criterionId": key,
        "noticeQuote": NOTICE,
        "check": f"Check {key}",
        "query": f"Internal {key}",
        "required": True,
    }


def hit(document, version, passage):
    return {
        "pageContent": passage,
        "metadata": {"documentId": document, "versionId": version, "page": 1},
    }


class Fixture:
    def __init__(self):
        self.plan = {
            "complete": True,
            "criteria": [criterion("coverage"), criterion("signed")],
        }
        self.proofs = [
            hit(11, 27, "The signed sponsorship covers this project."),
            hit(11, 28, "The sponsorship was withdrawn."),
        ]
        self.observations = [
            {"status": "met", "reason": "The agreement is signed.", "cites": [1]}
        ]
        self.calls = []
        self.readable = True
        self.active = self.peak = 0
        self.lock = threading.Lock()

    def __call__(self, actor, operation, payload):
        assert actor == ACTOR
        self.calls.append((operation, payload))
        if operation == "structured":
            if payload["name"] == "grant_evidence_plan":
                assert payload["route"] == "fast"
                assert payload["documentIds"] == []
                return {"modelId": "fast-fixture", "result": self.plan}
            assert payload["route"] == "default"
            assert payload["name"] == "grant_evidence_check"
            assert payload["documentIds"] == [11]
            return {
                "modelId": "default-fixture",
                "result": {"observations": self.observations},
            }
        if operation == "retrieve":
            with self.lock:
                self.active += 1
                self.peak = max(self.active, self.peak)
            try:
                time.sleep(0.015)
                return self.proofs
            finally:
                with self.lock:
                    self.active -= 1
        if operation == "readable":
            return {
                "documentIds": payload["documentIds"] if self.readable else [],
                "all": False,
            }
        raise AssertionError(operation)


@pytest.fixture
def platform(monkeypatch):
    fixture = Fixture()
    for module in (provider, stages_evidence, graph):
        monkeypatch.setattr(module, "call", fixture)
    return fixture


def assess():
    return graph.assess_opportunity(
        ACTOR, OPPORTUNITY, "Check the private board resolution."
    )


def test_compiled_fanout_scope_receipt_keys_and_budget(platform):
    platform.plan["criteria"].append(criterion("coverage"))
    first = assess()
    assert first["eligible"] and first["modelId"] == "default-fixture"
    assert first["trace"]["nodes"] == ["plan", "investigate", "synthesize"]
    assert first["trace"]["branches"] == first["trace"]["modelChecks"] == 2
    assert platform.peak == 2
    assert len(first["citations"]) == 2
    assert sorted(c["versionId"] for c in first["citations"]) == [27, 28]
    assert "private" not in json.dumps(first["trace"]) and "signed" not in json.dumps(
        first["trace"]
    )
    keys = sorted(p["callKey"] for _, p in platform.calls if "callKey" in p)
    assert len(keys) == len(set(keys)) == 5
    assert all(
        p["timeoutMs"] == graph.CALL_SECONDS * 1000
        for _, p in platform.calls
        if "callKey" in p
    )
    assert (
        sum(p["maxTokens"] for op, p in platform.calls if op == "structured")
        == graph.PLANNER_TOKENS + 2 * graph.CHECK_TOKENS
    )
    for op, p in platform.calls:
        if op == "retrieve":
            assert set(p) == {"callKey", "query", "timeoutMs"}
        if op == "structured" and p["name"] == "grant_evidence_check":
            assert "private board" not in p["user"]
    platform.calls = []
    platform.plan["criteria"].reverse()
    second = assess()
    assert first == second
    assert keys == sorted(p["callKey"] for _, p in platform.calls if "callKey" in p)


def test_contradictory_and_duplicate_findings_remain_reviewable(platform):
    positive = platform.observations[0]
    platform.observations.extend(
        [
            positive,
            {
                "status": "unmet",
                "reason": "The later agreement revokes coverage.",
                "cites": [2],
            },
        ]
    )
    result = assess()
    assert not result["eligible"] and result["trace"]["conflicts"] == 2
    for finding in result["findings"]:
        assert finding["status"] == "unknown" and finding["cites"] == [1, 2]
        assert len(finding["observations"]) == 2
        assert "met: " in finding["reason"] and "unmet: " in finding["reason"]
        assert finding["observations"][1]["cites"] == [2]


@pytest.mark.parametrize(
    "proofs", [[], [hit(11, None, "unversioned")], [hit(11, 27, "")]]
)
def test_missing_versioned_evidence_is_explicit_unknown(platform, proofs):
    platform.proofs = proofs
    result = assess()
    assert not result["eligible"] and result["trace"]["modelChecks"] == 0
    assert result["trace"]["unknowns"] == 2 and result["citations"] == []


def test_empty_plan_reaches_synthesis(platform):
    platform.plan["criteria"] = []
    result = assess()
    assert result["trace"]["nodes"] == ["plan", "synthesize"]
    assert not result["eligible"] and result["findings"][0]["status"] == "unknown"
    assert len(platform.calls) == 1


@pytest.mark.parametrize(
    "fault",
    [
        "over-budget",
        "contradictory-id",
        "unsupported-basis",
        "undeclared-plan",
        "uncovered-clause",
    ],
)
def test_incomplete_plans_fail_closed(platform, fault):
    notice = OPPORTUNITY.copy()
    if fault == "over-budget":
        platform.plan["criteria"] = [
            criterion(key) for key in ("one", "two", "three", "four", "five")
        ]
    elif fault == "contradictory-id":
        platform.plan["criteria"].append(
            {**criterion("signed"), "query": "A different check"}
        )
    elif fault == "unsupported-basis":
        platform.plan["criteria"].append(
            {**criterion("extra"), "noticeQuote": "Private assertions"}
        )
    elif fault == "undeclared-plan":
        platform.plan["complete"] = False
    else:
        notice["eligibility"] += ". Active in Texas."
    result = graph.assess_opportunity(ACTOR, notice, None)
    assert not result["eligible"] and result["trace"]["unknowns"] >= 1
    assert result["trace"]["branches"] <= graph.MAX_BRANCHES
    assert platform.peak <= graph.MAX_CONCURRENCY


def test_revoked_access_blocks_branch_before_model(platform):
    platform.readable = False
    with pytest.raises(PlatformError, match="no longer read"):
        assess()
    assert all(
        p["name"] == "grant_evidence_plan"
        for op, p in platform.calls
        if op == "structured"
    )


def test_deadline_prevents_new_calls(platform, monkeypatch):
    monkeypatch.setattr(graph, "PHASE_SECONDS", graph.CALL_SECONDS - 1)
    with pytest.raises(TimeoutError):
        assess()
    assert not platform.calls
