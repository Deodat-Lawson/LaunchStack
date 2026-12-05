import {
    weeklyReviewFailureRecord,
    safeWeeklyReviewProviderOutcome,
    weeklyReviewProviderAttempt,
} from "~/server/vantage/weekly-review-failure-record";

const secret = "CONFIDENTIAL_SOURCE_MARKER";
it("projects recovery steps and last reasons while dropping arbitrary feedback", () => {
    const step = { generation: 2, revision: 1, stage: "judge", judgeAttempt: 2 };
    const recovery = {
        steps: [{ ...step, codes: ["judge_critical_expectation_missed"] }],
        timedOut: true,
    };
    const failure = weeklyReviewFailureRecord("review_deadline_exceeded", {
        stage: "judge",
        recovery,
    });
    expect(failure.recovery).toEqual(recovery);
    expect(
        weeklyReviewFailureRecord("review_deadline_exceeded", {
            recovery: { ...recovery, rawFeedback: secret },
        })
    ).not.toHaveProperty("recovery");
    const attempt = weeklyReviewProviderAttempt({
        stage: "judge",
        recovery_step: step,
        outcome: {
            statusClass: "success",
            recovery: {
                step,
                codes: ["judge_critical_expectation_missed", secret],
                feedback: secret,
            },
        },
    });
    expect(attempt.recoveryStep).toEqual(step);
    expect(attempt.outcome.recovery).toEqual({
        step,
        codes: ["judge_critical_expectation_missed"],
    });
    expect(JSON.stringify(attempt)).not.toContain(secret);
});
it("persists only bounded compaction classes and numeric report shapes", () => {
    const shape = {
        bytes: 2400,
        topicCount: 1,
        keyFigureCount: 0,
        topics: [
            {
                index: 0,
                facts: 7,
                conflicts: 0,
                factTextLengths: [601],
                conflictTextLengths: [],
                textLengths: { title: 24 },
            },
        ],
        textLengths: { headline: 32 },
    };
    const input = {
        classes: ["schema_size", "citation", "derivation"],
        before: shape,
        after: { ...shape, bytes: 1800 },
        outcome: "succeeded",
    };
    const record = weeklyReviewFailureRecord("judge_admission_failed", {
        stage: "judge",
        compactionRepair: input,
        generationShape: shape,
    });
    expect(record.compactionRepair).toMatchObject({
        classes: ["schema_size", "citation", "derivation"],
        before: { bytes: 2400 },
        after: { bytes: 1800 },
        outcome: "succeeded",
    });
    expect(record.generationShape?.topics[0]?.factTextLengths).toEqual([601]);
    expect(JSON.stringify(record)).not.toContain(secret);
    const attempt = weeklyReviewProviderAttempt({
        stage: "generation",
        outcome: { statusClass: "success", compactionRepair: input, generationShape: shape },
    });
    expect(attempt.outcome.compactionRepair).toEqual(record.compactionRepair);
    expect(attempt.outcome.generationShape).toEqual(record.generationShape);
    expect(
        weeklyReviewFailureRecord("judge_admission_failed", {
            generationShape: { ...shape, sourceText: secret },
            compactionRepair: { ...input, classes: [secret] },
        })
    ).not.toHaveProperty("generationShape");
    expect(
        weeklyReviewFailureRecord("judge_admission_failed", {
            compactionRepair: { ...input, rawCandidate: secret },
        })
    ).not.toHaveProperty("compactionRepair");
});
it("retains only closed failure enums/rules and finite nonnegative integer counts", () => {
    const record = weeklyReviewFailureRecord(secret, {
        stage: secret,
        statusClass: secret,
        message: secret,
        path: secret,
        validatorCodes: ["invalid_source_citation", secret, "invalid_source_citation"],
        judgeCodes: ["judge_evidence_quote_invalid", secret],
        counts: {
            sourceUnits: 0,
            evidenceBytes: -1,
            messageBytes: NaN,
            citationsChecked: 4,
            citationsFailed: 1,
            providerAttempts: 2,
            providerFailures: Infinity,
            sourceIds: [secret],
        },
        provider: {
            statusClass: "rate_limited",
            httpStatus: 429,
            retryAfterMs: 2000,
            body: secret,
            usage: {
                inputTokens: 13,
                cachedInputTokens: 3,
                reasoningTokens: 0,
                outputTokens: -1,
                totalTokens: secret,
            },
        },
    });
    expect(record).toMatchObject({
        code: "candidate_not_admitted",
        stage: "unknown",
        statusClass: "unknown",
        validatorCodes: ["invalid_source_citation"],
        judgeCodes: ["judge_evidence_quote_invalid"],
        counts: {
            sourceUnits: 0,
            evidenceBytes: null,
            messageBytes: null,
            citationsChecked: 4,
            citationsFailed: 1,
            providerAttempts: 2,
            providerFailures: null,
        },
        provider: {
            statusClass: "rate_limited",
            httpStatus: 429,
            usage: {
                inputTokens: 13,
                cachedInputTokens: 3,
                reasoningTokens: 0,
                outputTokens: null,
                totalTokens: null,
            },
        },
    });
    expect(JSON.stringify(record)).not.toContain(secret);
});
it("uses stable unknown/null fallback for legacy failures without diagnostic evidence", () => {
    const first = weeklyReviewFailureRecord(null, null);
    expect(weeklyReviewFailureRecord(undefined, { error: secret })).toEqual(first);
    expect(Object.values(first.counts)).toEqual(Array(7).fill(null));
    expect(weeklyReviewFailureRecord("dispatch_uncertain_expired")).toMatchObject({
        stage: "recovery",
        statusClass: "timeout",
    });
});
it("does not expose unknown provider response fields or invent token totals", () => {
    const outcome = safeWeeklyReviewProviderOutcome({
        statusClass: secret,
        httpStatus: 999,
        retryAfterMs: "100",
        usage: { inputTokens: 2, outputTokens: 3 },
        error: secret,
    });
    expect(outcome).toMatchObject({
        statusClass: "unknown",
        httpStatus: null,
        retryAfterMs: null,
        usage: { inputTokens: 2, outputTokens: 3, totalTokens: null },
    });
    expect(JSON.stringify(outcome)).not.toContain(secret);
});
it("positively selects fields when decoding owner-visible attempt rows", () => {
    const result = weeklyReviewProviderAttempt({
        id: secret,
        stage: secret,
        attempt_ordinal: 1,
        message_bytes: 0,
        started_at: "invalid",
        settled_at: null,
        endpoint: secret,
        outcome: { body: secret },
    });
    expect(result).toMatchObject({
        id: "unavailable",
        stage: "unknown",
        status: "pending",
        startedAt: null,
        messageBytes: 0,
        outcome: { statusClass: "unknown" },
    });
    expect(JSON.stringify(result)).not.toContain(secret);
});

it("retains bounded fit structure on failure and generation receipts without provider text", () => {
    const deterministicFit = {
        dropped: [
            { path: "topics[0].facts[2]", reason: "array_limit", count: 1, text: secret },
            { path: secret, reason: "array_limit", count: 1 },
            { path: "topics[0]", reason: secret, count: 1 },
        ],
        counts: { array_limit: 1, [secret]: 2 },
        totalDropped: 1,
        truncated: false,
        text: secret,
    };
    const safe = {
        dropped: [{ path: "topics[0].facts[2]", reason: "array_limit", count: 1 }],
        counts: { array_limit: 1 },
        totalDropped: 1,
        truncated: false,
    };
    const failure = weeklyReviewFailureRecord("candidate_not_admitted", { deterministicFit });
    expect(failure.deterministicFit).toEqual(safe);
    const attempt = weeklyReviewProviderAttempt({
        stage: "generation",
        outcome: { statusClass: "success", deterministicFit },
    });
    expect(attempt.outcome.deterministicFit).toEqual(safe);
    expect(JSON.stringify({ failure, attempt })).not.toContain(secret);
});
