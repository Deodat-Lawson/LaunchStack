import { collectTopicSeed } from "~/server/vantage/weekly-review-topic-seed";
import type { WeeklyReviewAuthorityActor } from "~/server/vantage/weekly-review-authority";
import type { TopicProvider } from "~/server/vantage/weekly-review-topic-types";
import type { WeeklyReviewContext, WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";
const actor = {
    companyId: "1",
    userId: "owner",
    canMutate: true,
    documentScope: { kind: "everything" },
} as WeeklyReviewAuthorityActor;
it("offers an old explicit watch before the denied recent pool and pins its version", async () => {
    const guidance = {
        openQuestions: [],
        decisionChangers: [],
        keywords: [],
        people: [],
        metrics: [],
    };
    const query: WeeklyReviewQuery = jest.fn(async (sql, args = []) => {
        if (sql.includes("AS cutoff_version"))
            return [
                {
                    document_id: "7",
                    head_version: "71:71",
                    metadata_hash: "a".repeat(64),
                    cutoff_version: "70",
                },
            ];
        if (sql.includes("SELECT DISTINCT document_id")) return [{ id: "7" }];
        if (sql.startsWith("SELECT id,title,guidance"))
            return [{ id: "topic", title: "Readiness", guidance, status: "active", revision: 3 }];
        if (sql.startsWith("SELECT w.topic_id")) return [{ topic_id: "topic", document_id: "7" }];
        if (sql.includes("AND d.id=ANY")) {
            expect(args[2]).toEqual(["7"]);
            return [
                {
                    id: "7",
                    title: "Old watch",
                    category: "Product",
                    version: "70",
                    version_date: "2026-10-01T00:00:00.000Z",
                },
            ];
        }
        if (sql.includes("ORDER BY v.created_at")) return [];
        if (sql.includes("SELECT v.id::text AS version, body.text"))
            return [{ version: "70", text: "Old watched source ".repeat(20) }];
        if (sql.includes("AS cutoff_version")) return [];
        throw Error(sql);
    });
    const context: WeeklyReviewContext = {
        actor,
        week: "2026-11-09",
        sources: [],
        role: "owner",
        preferenceVersion: 1,
        authorityEpoch: "9",
        mandatoryCoverage: { required: 0, included: 0 },
    };
    const seed = await collectTopicSeed(query, actor, context, {
        cutoff: "2026-11-15T00:00:00.000Z",
        asOf: "2026-11-15T00:00:00.000Z",
        policyRevision: 1,
        roleRevision: null,
        expectedActiveId: null,
        configuration: { provider: "seeds", scoped: false },
        carryover: "unavailable",
    });
    expect(seed.documents.map(document => [document.ref, document.reason])).toEqual([
        ["doc:7@70", "watch"],
    ]);
    expect(seed.manifest.topics[0]?.revision).toBe(3);
    expect(seed.manifest.offered[0]).not.toHaveProperty("text");
    expect(seed.manifest.offered[0]?.headVersion).toBe("71:71");
    expect(seed.manifest.offered[0]).toMatchObject({
        selectionCutoff: "2026-11-15T00:00:00.000Z",
        cutoffVersion: "70",
        metadataHash: "a".repeat(64),
    });
    expect(seed.documents[0]?.headVersion).toBe("71:71");
    const candidateCalls = (query as jest.Mock).mock.calls.filter(
        call =>
            String(call[0]).includes("FROM pdr_ai_v2_document d") &&
            !String(call[0]).includes("AS cutoff_version")
    );
    expect(
        candidateCalls.every(
            call => String(call[0]).includes("NOT EXISTS") && String(call[0]).includes("restricted")
        )
    ).toBe(true);
});

async function lexicalFixture(
    options: {
        question?: string;
        goals?: string[];
        watched?: string[];
        carryover?: string[];
        changed?: string[];
        textBytes?: number;
        denied?: number[];
        count?: number;
        fixed?: string;
        digests?: Record<string, { headline: string; summary?: string }>;
        texts?: Record<string, string>;
        provider?: TopicProvider;
        requireReadyDigests?: boolean;
        inspected?: string[];
        requested?: string[];
    } = {}
) {
    const rows = Array.from({ length: options.count ?? 71 }, (_, index) => ({
        id: String(index + 1),
        version: String(index + 1),
        category: "Corpus",
        title: `Document ${index + 1}`,
        lexical_key: `corpus/${String(index + 1).padStart(3, "0")}`,
        version_date: options.changed?.includes(String(index + 1))
            ? "2026-11-12T00:00:00Z"
            : "2026-11-08T00:00:00Z",
    })).reverse();
    const texts = new Map(
        rows.map(row => [
            row.version,
            (
                options.texts?.[row.id] ??
                (row.id === "11" ? "Gearbox spindle release. " : "Office scheduling. ")
            ).padEnd(options.textBytes ?? 500, "x"),
        ])
    );
    const requested = options.requested ?? [];
    let loadedBytes = 0;
    const query: WeeklyReviewQuery = jest.fn(async (sql, args = []) => {
        if (sql.includes("SELECT DISTINCT document_id"))
            return (options.watched ?? []).map(id => ({ id }));
        if (sql.startsWith("SELECT id,title,guidance"))
            return [
                {
                    id: "topic",
                    title: "Review",
                    status: "active",
                    revision: 1,
                    guidance: {
                        openQuestions: options.question ? [options.question] : [],
                        decisionChangers: [],
                        keywords: [],
                        people: [],
                        metrics: [],
                    },
                },
            ];
        if (sql.startsWith("SELECT w.topic_id"))
            return (options.watched ?? []).map(id => ({ topic_id: "topic", document_id: id }));
        if (sql.includes("AND d.id=ANY"))
            return rows.filter(row => (args[2] as string[]).includes(row.id));
        if (sql.includes("ORDER BY v.created_at")) return rows;
        if (sql.includes("SELECT cached.version_id::text AS version")) {
            expect(args[0]).toBe(current.companyId);
            for (const denied of options.denied ?? [])
                expect(args[1]).not.toContain(String(denied));
            return Object.entries(options.digests ?? {})
                .filter(([version]) => (args[1] as string[]).includes(version))
                .map(([version, digest]) => ({ version, ...digest }));
        }
        if (sql.includes("AS pending_digest_version")) {
            const versions = args[0] as string[];
            options.inspected?.push(...versions);
            return versions
                .filter(version => {
                    const text = texts.get(version)!;
                    return (
                        text.trim() &&
                        text.length >= 200 &&
                        Buffer.byteLength(text) <= Number(args[1])
                    );
                })
                .map(version => ({ pending_digest_version: version }));
        }
        if (sql.includes("SELECT v.id::text AS version, body.text")) {
            const versions = args[0] as string[];
            requested.push(...versions);
            return versions.flatMap(version => {
                const text = texts.get(version)!;
                if (Buffer.byteLength(text) > Number(args[1])) return [];
                loadedBytes += Buffer.byteLength(text);
                return [{ version, text }];
            });
        }
        if (sql.includes("AS cutoff_version")) return [];
        throw Error(sql);
    });
    const current = {
        ...actor,
        documentScope: options.denied
            ? {
                  kind: "except" as const,
                  deniedCategories: [],
                  allowedDocumentIds: [],
                  deniedDocumentIds: options.denied,
              }
            : actor.documentScope,
    };
    const context: WeeklyReviewContext = {
        actor: current,
        week: "2026-11-09",
        sources: options.fixed
            ? [
                  {
                      kind: "document",
                      id: options.fixed,
                      version: options.fixed,
                      hash: "a".repeat(64),
                      ref: "unit:approved-fixed",
                      title: "Approved fixed scope",
                      text: "Only approved fixed text.",
                      audience: "company",
                      purpose: "workspace-required",
                  },
              ]
            : [],
        role: "owner",
        preferenceVersion: 1,
        authorityEpoch: "9",
        mandatoryCoverage: { required: 0, included: 0 },
    };
    const seed = await collectTopicSeed(query, current, context, {
        cutoff: "2026-11-16T00:00:00Z",
        asOf: "2026-11-16T00:00:00Z",
        policyRevision: 1,
        roleRevision: null,
        expectedActiveId: null,
        configuration: { provider: options.provider ?? "seeds", scoped: false },
        requireReadyDigests: options.requireReadyDigests,
        goals: options.goals,
        carryover: options.carryover
            ? { priorRunId: "prior", reviewVersion: 1, seedIds: options.carryover }
            : "unavailable",
    });
    return { seed, requested, loadedBytes, query };
}

it("offers the question match at recency rank 61 while retaining watches, carryover and lane", async () => {
    const { seed, requested } = await lexicalFixture({
        question: "Which gearbox spindle release?",
        watched: ["1"],
        carryover: ["2"],
        changed: ["71", "70", "69"],
    });
    expect(seed.documents.slice(0, 3).map(document => [document.id, document.reason])).toEqual([
        ["1", "watch"],
        ["2", "carryover"],
        ["11", "question"],
    ]);
    expect(seed.documents).toHaveLength(50);
    expect(seed.documents.slice(-3).map(document => document.id)).toEqual(["71", "70", "69"]);
    expect(seed.manifest.lane).toHaveLength(3);
    expect(requested).toHaveLength(71);
});

it("uses owner goals to rank an otherwise excluded seed without changing the independent lane", async () => {
    const changed = ["71", "70", "69"];
    const baseline = await lexicalFixture({ changed });
    const guided = await lexicalFixture({ changed, goals: ["Decide the gearbox spindle release"] });
    expect(baseline.seed.documents.some(document => document.id === "11")).toBe(false);
    expect(guided.seed.documents[0]).toMatchObject({ id: "11", reason: "question" });
    expect(guided.seed.manifest.lane).toEqual(baseline.seed.manifest.lane);
    expect(guided.seed.documents).toHaveLength(baseline.seed.documents.length);
    expect(JSON.stringify(guided.seed.manifest)).not.toContain("Decide the gearbox spindle");
});

it("filters denied metadata before lexical body reads and keeps no-match recency", async () => {
    const denied = await lexicalFixture({ question: "Gearbox spindle", denied: [11] });
    expect(denied.requested).not.toContain("11");
    expect(denied.seed.documents.some(document => document.id === "11")).toBe(false);
    const irrelevant = await lexicalFixture({ question: "Zebrafish quantum" });
    expect(irrelevant.seed.documents.map(document => document.id)).toEqual(
        Array.from({ length: 50 }, (_, index) => String(71 - index))
    );
    expect(irrelevant.seed.documents.every(document => document.reason === "recency")).toBe(true);
});

it("keeps original fifty parents when the 2 MB lexical probe cap is exhausted", async () => {
    const result = await lexicalFixture({ question: "Gearbox spindle", textBytes: 40000 });
    expect(result.loadedBytes).toBe(2000000);
    expect(result.seed.documents.map(document => document.id)).toEqual(
        Array.from({ length: 50 }, (_, index) => String(71 - index))
    );
});

it("bounds the pre-offer candidate pool to 256 canonical parents", async () => {
    const result = await lexicalFixture({ question: "Gearbox spindle", count: 300 });
    expect(result.requested).toHaveLength(256);
    expect(new Set(result.requested).size).toBe(256);
    expect(result.loadedBytes).toBeLessThanOrEqual(2000000);
    expect(result.seed.documents).toHaveLength(50);
});

it("does not read a fixed parent's raw body while using question guidance", async () => {
    const { seed, requested } = await lexicalFixture({ question: "Gearbox spindle", fixed: "11" });
    expect(requested).not.toContain("11");
    expect(seed.documents.some(document => document.id === "11")).toBe(false);
    expect(seed.manifest.fixed.map(source => source.ref)).toEqual(["unit:approved-fixed"]);
});

it("uses only the original fifty recency bodies when topic guidance is empty", async () => {
    const { seed, requested } = await lexicalFixture();
    expect(requested).toHaveLength(50);
    expect(seed.documents.every(document => document.reason === "recency")).toBe(true);
    expect(seed.documents.some(document => document.id === "11")).toBe(false);
});

it("loads the five old Northstar historical source versions before the body budget fills", async () => {
    const historical = {
        "13": "Aster recovery exercise restored the departure ledger in all 24 interruptions and requires a qualified responder every night.",
        "14": "Aster roster assigned a certified responder and checked the pager for all three scheduled nights.",
        "18": "Harbor Gate technical acceptance verified both independent alarm paths and requires separate commercial permission.",
        "19": "Harbor Gate commercial permission authorizes high value arrivals without escort during the rider window.",
        "23": "Elm corridor signed amendment replaces the before lunch customer collection promise with 14:30.",
    };
    const common = {
        count: 142,
        textBytes: 30000,
        question:
            "Can Aster remove the night dispatcher with qualified responders, can Harbor Gate receive high value arrivals without escort, and what is Elm corridor's customer collection promise?",
        changed: ["142", "141", "140"],
        texts: historical,
    };
    const old = await lexicalFixture(common);
    expect(old.seed.documents.filter(document => document.id in historical)).toHaveLength(0);
    const next = await lexicalFixture({
        ...common,
        digests: Object.fromEntries(
            Array.from({ length: 142 }, (_, index) => {
                const id = String(index + 1);
                return [
                    id,
                    {
                        headline: "Internal working record",
                        summary:
                            historical[id as keyof typeof historical] ??
                            "Office scheduling and procurement.",
                    },
                ];
            })
        ),
    });
    expect(next.seed.documents.filter(document => document.id in historical)).toHaveLength(5);
    expect(next.seed.documents).toHaveLength(50);
    expect(next.loadedBytes).toBeLessThanOrEqual(2000000);
    expect(next.requested.slice(0, 3)).toEqual(["142", "141", "140"]);
    expect(next.seed.manifest.lane).toEqual(old.seed.manifest.lane);
    expect(next.requested).toHaveLength(50);
    expect(next.loadedBytes).toBe(1500000);
});

it("reserves acquisition and offers for watched documents and the changed lane ahead of relevance", async () => {
    const { seed, requested, loadedBytes } = await lexicalFixture({
        question: "Gearbox spindle release",
        count: 100,
        textBytes: 40000,
        watched: ["1", "2"],
        changed: ["100", "99", "98"],
        fixed: "3",
        digests: Object.fromEntries(
            Array.from({ length: 100 }, (_, i) => [
                String(i + 1),
                { headline: "Gearbox spindle release" },
            ])
        ),
    });
    expect(requested.slice(0, 5)).toEqual(["100", "99", "98", "1", "2"]);
    expect(
        seed.documents.filter(document => document.reason === "watch").map(document => document.id)
    ).toEqual(["1", "2"]);
    expect(seed.manifest.lane).toEqual(["doc:100@100", "doc:99@99", "doc:98@98"]);
    expect(seed.manifest.fixed.map(source => source.id)).toEqual(["3"]);
    expect(requested).not.toContain("3");
    expect(loadedBytes).toBe(2000000);
});

it("keeps cache misses in their fallback acquisition positions", async () => {
    const options = { question: "Gearbox spindle release", count: 100, textBytes: 40000 };
    const old = await lexicalFixture(options);
    const next = await lexicalFixture({
        ...options,
        digests: {
            "100": { headline: "General notes" },
            "11": { headline: "Gearbox spindle release" },
        },
    });
    expect(next.requested[0]).toBe("11");
    expect(next.requested.slice(1, 49)).toEqual(old.requested.slice(1, 49));
    expect(next.seed.documents.some(document => document.id === "11")).toBe(true);
});

it("waits for only authorized and usable ranking misses before acquiring candidate bodies", async () => {
    const inspected: string[] = [];
    const requested: string[] = [];
    await expect(
        lexicalFixture({
            count: 9,
            provider: "configured",
            requireReadyDigests: true,
            inspected,
            requested,
            watched: ["8"],
            carryover: ["7"],
            changed: ["9"],
            fixed: "6",
            denied: [5],
            digests: { "4": { headline: "Ready document" } },
            textBytes: 0,
            texts: { "1": "x".repeat(500), "3": "x".repeat(40001) },
        })
    ).rejects.toMatchObject({ name: "TopicRankingDigestsPending", versionIds: ["1"] });
    expect(inspected).toEqual(["3", "2", "1"]);
    expect(requested).toEqual([]);
});

it.each(["seeds", "scripted"] as const)(
    "does not require cached ranking digests in %s mode",
    async provider => {
        const inspected: string[] = [];
        const { seed } = await lexicalFixture({
            provider,
            requireReadyDigests: true,
            inspected,
            count: 5,
        });
        expect(inspected).toEqual([]);
        expect(seed.documents).toHaveLength(5);
    }
);

it("uses goal relevance for a complete warm shortlist without oversampling lower ranked bodies", async () => {
    const { seed, requested } = await lexicalFixture({
        goals: ["Gearbox spindle release"],
        count: 100,
        digests: Object.fromEntries(
            Array.from({ length: 100 }, (_, index) => [
                String(index + 1),
                { headline: index === 10 ? "Gearbox spindle release" : "Office scheduling" },
            ])
        ),
    });
    expect(requested).toHaveLength(50);
    expect(requested[0]).toBe("11");
    expect(seed.documents).toHaveLength(50);
    expect(seed.documents[0]).toMatchObject({ id: "11", reason: "question" });
});

it("keeps the original order and body limit when ready digests have no relevance signal", async () => {
    const old = await lexicalFixture();
    const next = await lexicalFixture({
        digests: Object.fromEntries(
            Array.from({ length: 71 }, (_, index) => [
                String(index + 1),
                { headline: "Procurement notebook", summary: "Office scheduling" },
            ])
        ),
    });
    expect(next.requested).toEqual(old.requested);
    expect(next.loadedBytes).toBe(old.loadedBytes);
    expect(next.seed.manifest.offered).toEqual(old.seed.manifest.offered);
});

it("reports a watched source that cannot fit a canonical parent instead of silently omitting it", async () => {
    await expect(lexicalFixture({ watched: ["1"], textBytes: 40001 })).rejects.toThrow(
        "watched_candidate_unavailable"
    );
});

it("reports protected offer overflow and does not count an already-fixed watch twice", async () => {
    const watched = Array.from({ length: 48 }, (_, index) => String(index + 1));
    await expect(lexicalFixture({ watched, changed: ["71", "70", "69"] })).rejects.toThrow(
        "watched_candidate_capacity"
    );
    const result = await lexicalFixture({
        watched,
        fixed: "1",
        changed: ["71", "70", "69"],
        textBytes: 40000,
    });
    expect(result.seed.documents.filter(document => document.reason === "watch")).toHaveLength(47);
    expect(result.seed.manifest.fixed.map(source => source.id)).toEqual(["1"]);
    expect(result.seed.manifest.lane).toHaveLength(3);
    expect(result.loadedBytes).toBe(2000000);
});
