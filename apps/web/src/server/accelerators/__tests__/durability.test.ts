/**
 * Regression tests from the December 2026 agentic durability review (A2, A3,
 * A7, A9, A10): what one batch costs, what it saves, and when it stops. No
 * database and no live model: the grading model is an injected
 * `ports.structured` that validates with the real schema, as the production
 * port does, and saved rows live in an in-memory table with the conditional
 * upsert's rule.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";

import { zodToJsonSchema } from "zod-to-json-schema";

import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    hashValue,
    type CatalogueProgram,
} from "@launchstack/pipelines/accelerators";
import type { OrgProfile } from "@launchstack/pipelines/proposals";

type Row = { profileHash: string; programHash: string; checkedAt: string; assessment: unknown };
const mockRows = new Map<string, Row>();
const mockCatalogue = jest.fn();
const mockSave = jest.fn(
    async (
        _company: bigint,
        profileHash: string,
        results: { programId: string; programHash: string; assessment: unknown }[],
        options: { notBefore?: Date } = {}
    ) => {
        const checkedAt = new Date().toISOString();
        const written: string[] = [];
        for (const result of results) {
            const existing = mockRows.get(result.programId);
            if (
                existing &&
                options.notBefore &&
                new Date(existing.checkedAt).getTime() >= options.notBefore.getTime()
            ) {
                continue;
            }
            mockRows.set(result.programId, {
                profileHash,
                programHash: result.programHash,
                checkedAt,
                assessment: result.assessment,
            });
            written.push(result.programId);
        }
        return written;
    }
);
jest.mock("@launchstack/pipelines/accelerators/db", () => ({
    listCatalogue: (...args: unknown[]) => mockCatalogue(...args),
    listProgramIntelligence: async () => [],
    listCompanyMatches: async () => Object.fromEntries(mockRows),
    saveCompanyMatches: (...args: Parameters<typeof mockSave>) => mockSave(...args),
}));
const mockProfile = jest.fn();
jest.mock("@launchstack/pipelines/proposals/db", () => ({
    loadOrgProfile: (...args: unknown[]) => mockProfile(...args),
}));
jest.mock("~/server/accelerators/access", () => {
    class AcceleratorAccessError extends Error {
        readonly status = 403;
        readonly code = "accelerators_access_denied";
    }
    return {
        AcceleratorAccessError,
        companySharedScope: jest.fn(async () => ({ kind: "everything" })),
        resolveAcceleratorMember: jest.fn(async () => ({})),
    };
});
jest.mock("~/server/accelerators/portfolio-evidence", () => ({
    portfolioEvidenceFor: () => () => Promise.resolve({ supported: false }),
}));
const mockRunGet = jest.fn();
jest.mock("~/server/scheduler", () => ({
    getScheduler: () => ({ runs: { get: (...args: unknown[]) => mockRunGet(...args) } }),
}));
const mockStructured = jest.fn();
jest.mock("~/server/proposals/ports", () => ({
    createProposalPorts: () => ({ structured: mockStructured }),
}));

import { workflowContext } from "@launchstack/scheduler/testing";

import { fitScoreWorkflow } from "~/server/accelerators/fit-workflow";
import {
    MAX_CALLS_PER_BATCH,
    scoreProgramBatch,
    type ScoreBatchDeps,
} from "~/server/accelerators/run";

const COMPANY = 9n;
let program: CatalogueProgram;

function profileWith(evidenceCount: number): OrgProfile {
    return {
        summary: "Builds document AI for HR teams.",
        applicantType: "for_profit",
        focusAreas: [],
        geography: [],
        facts: [
            {
                key: "product",
                label: "Product",
                value: "Document AI",
                cites: [1],
                source: "documents",
            },
        ],
        evidence: Array.from({ length: evidenceCount }, (_, i) => ({
            n: i + 1,
            documentId: i + 1,
            title: `Doc ${i + 1}`,
            page: 1,
            quote: `Evidence excerpt ${i + 1}.`,
            url: null,
        })),
        builtFrom: { documents: evidenceCount, snippets: evidenceCount },
        builtAt: "2026-11-09T00:00:00Z",
        promptVersion: "fixture",
    };
}

const TEN = Array.from({ length: 10 }, (_, i) => `p${String(i).padStart(2, "0")}`);

function catalogueOf(ids: string[]) {
    return ids.map(id => {
        const entry = { ...program, id };
        return { program: entry, contentHash: hashValue(entry) };
    });
}

beforeAll(async () => {
    program = CatalogueProgramSchema.parse(
        JSON.parse(
            await readFile(
                join(
                    __dirname,
                    "../../../../../../fixtures/accelerators/programs/abovea-startup-accelerator.json"
                ),
                "utf8"
            )
        )
    );
});

beforeEach(() => {
    jest.clearAllMocks();
    mockRows.clear();
    mockCatalogue.mockResolvedValue(catalogueOf(TEN));
    mockProfile.mockResolvedValue(profileWith(1));
});

type Dim = {
    score: number | null;
    note: string;
    sourceIds: string[];
    companyEvidenceIds: string[];
};

function answer(dim: (key: string) => Dim) {
    return {
        eligibility: {
            status: "unknown",
            note: "Not verified.",
            sourceIds: [],
            companyEvidenceIds: [],
        },
        dimensions: Object.fromEntries(
            FIT_DIMENSION_KEYS.filter(key => key !== "portfolio").map(key => [key, dim(key)])
        ),
    };
}
const cited = (score: number, sourceIds = [program.sources[1]!.id], evidence = ["1"]): Dim => ({
    score,
    note: "Graded from the cited evidence.",
    sourceIds,
    companyEvidenceIds: evidence,
});
const unknown: Dim = {
    score: null,
    note: "The profile does not say.",
    sourceIds: [],
    companyEvidenceIds: [],
};
const good = () => answer(() => cited(75));
/** Off the 0/25/50/75/100 anchors: fails the schema. */
const offAnchor = () => answer(key => (key === "sector" ? cited(60) : unknown));

/** Program evidence IDs as the prompt scopes them: "<programId>:<source>". */
function forProgram(id: string, raw: unknown): unknown {
    const value = raw as { dimensions: Record<string, Dim> };
    return {
        ...value,
        dimensions: Object.fromEntries(
            Object.entries(value.dimensions).map(([key, dim]) => [
                key,
                { ...dim, sourceIds: dim.sourceIds.map(ref => `${id}:${ref}`) },
            ])
        ),
    };
}

const programsIn = (call: unknown[]) =>
    (JSON.parse(call[3] as string) as { programs: { id: string }[] }).programs.map(({ id }) => id);

/** A model that validates like the production port: the schema it is handed parses the answer. */
function model(answerFor: (id: string, batchSize: number) => unknown) {
    mockStructured.mockImplementation(
        async (
            _stage: unknown,
            schema: { parse(v: unknown): unknown },
            _s: string,
            user: string
        ) => {
            const { programs } = JSON.parse(user) as { programs: { id: string }[] };
            const raw = Object.fromEntries(
                programs.map(({ id }) => [id, forProgram(id, answerFor(id, programs.length))])
            );
            return { result: schema.parse({ assessments: raw }), modelId: "fixture" };
        }
    );
}

const rateLimited = () =>
    Object.assign(new Error("429 Rate limit reached"), { status: 429, name: "RateLimitError" });

const deps = (overrides: Partial<ScoreBatchDeps> = {}): ScoreBatchDeps => ({
    ports: { structured: mockStructured },
    assertAccess: jest.fn(async () => undefined),
    ...overrides,
});

describe("A3: what one batch costs", () => {
    it("asks only the Program that answered off the anchors again; the other nine are saved from the batch answer", async () => {
        model(id => (id === "p03" ? offAnchor() : good()));

        const score = await scoreProgramBatch(COMPANY, TEN, deps());

        expect(mockStructured.mock.calls.map(call => programsIn(call as unknown[]))).toEqual([
            TEN,
            ["p03"],
        ]);
        expect(score).toEqual({
            scored: TEN.filter(id => id !== "p03"),
            notAssessed: ["p03"],
            unavailable: [],
            removed: [],
        });
        // Saved as soon as the batch answered, before the one retry.
        expect(mockSave.mock.calls[0]![2].map(result => result.programId)).toEqual(
            TEN.filter(id => id !== "p03")
        );
    });

    it.each([
        ["an invented evidence reference", () => answer(() => cited(75, ["made-up-source"]))],
        ["an invented company evidence number", () => answer(() => cited(75, undefined, ["42"]))],
        ["keys for Programs it was not asked about", null],
    ])("costs no extra call for %s", async (_label, bad) => {
        if (bad) {
            model(id => (id === "p03" ? bad() : good()));
        } else {
            mockStructured.mockImplementation(
                async (
                    _st: unknown,
                    schema: { parse(v: unknown): unknown },
                    _s: string,
                    user: string
                ) => {
                    const { programs } = JSON.parse(user) as { programs: { id: string }[] };
                    const raw = Object.fromEntries(
                        programs.map(({ id }) => [id, forProgram(id, good())])
                    );
                    return {
                        result: schema.parse({
                            assessments: { ...raw, "not-asked": forProgram("not-asked", good()) },
                        }),
                        modelId: "fixture",
                    };
                }
            );
        }

        const score = await scoreProgramBatch(COMPANY, TEN, deps());

        expect(mockStructured).toHaveBeenCalledTimes(1);
        expect(score.scored).toEqual(bad ? TEN.filter(id => id !== "p03") : TEN);
        expect(score.notAssessed).toEqual(bad ? ["p03"] : []);
    });

    it("keeps the answers it bought when one single-Program retry hits a provider error, and does not throw", async () => {
        model(id => (id === "p01" ? offAnchor() : good()));
        mockStructured.mockImplementationOnce(
            async (
                _st: unknown,
                schema: { parse(v: unknown): unknown },
                _s: string,
                user: string
            ) => {
                const { programs } = JSON.parse(user) as { programs: { id: string }[] };
                const raw = Object.fromEntries(
                    programs.map(({ id }) => [
                        id,
                        forProgram(id, id === "p01" || id === "p02" ? offAnchor() : good()),
                    ])
                );
                return { result: schema.parse({ assessments: raw }), modelId: "fixture" };
            }
        );
        const singles = mockStructured.getMockImplementation()!;
        mockStructured.mockImplementation(async (...args: unknown[]) => {
            if (programsIn(args).join() === "p01") throw rateLimited();
            return singles(...args);
        });

        const score = await scoreProgramBatch(COMPANY, TEN, deps());

        expect(score).toEqual({
            scored: TEN.filter(id => id !== "p01"),
            notAssessed: [],
            unavailable: ["p01"],
            removed: [],
        });
        expect(mockStructured).toHaveBeenCalledTimes(3);
        expect([...mockRows.keys()].sort()).toEqual(TEN.filter(id => id !== "p01"));
    });

    it("a retried attempt of the same run asks only what is still missing", async () => {
        const startedAt = new Date(Date.now() - 1000);
        model((id, size) => (size > 1 && (id === "p04" || id === "p07") ? offAnchor() : good()));
        const singles = mockStructured.getMockImplementation()!;
        // An unexpected fault in one retry fails the step after the rest were saved.
        mockStructured.mockImplementation(async (...args: unknown[]) => {
            if (programsIn(args).join() === "p07") throw new Error("unexpected fault");
            return singles(...args);
        });
        await expect(scoreProgramBatch(COMPANY, TEN, deps({ startedAt }))).rejects.toThrow(
            "unexpected fault"
        );
        expect(mockStructured).toHaveBeenCalledTimes(3);
        expect(mockRows.size).toBe(9);

        // Inngest retries the step: only p07 is asked, and the batch counts all ten.
        mockStructured.mockClear();
        model(() => good());
        const score = await scoreProgramBatch(COMPANY, TEN, deps({ startedAt }));
        expect(mockStructured.mock.calls.map(call => programsIn(call as unknown[]))).toEqual([
            ["p07"],
        ]);
        expect(score.scored).toEqual(TEN);
    });

    it("stops calling once the provider fails: an outage costs one call", async () => {
        mockStructured.mockRejectedValue(rateLimited());

        const score = await scoreProgramBatch(COMPANY, TEN, deps());

        expect(mockStructured).toHaveBeenCalledTimes(1);
        expect(score).toEqual({ scored: [], notAssessed: [], unavailable: TEN, removed: [] });
        expect(mockSave).not.toHaveBeenCalled();
    });

    it("stops the single-Program retries once one of them meets a provider error", async () => {
        model(() => offAnchor());
        const invalid = mockStructured.getMockImplementation()!;
        mockStructured.mockImplementation(async (...args: unknown[]) => {
            if (programsIn(args).length === 1) {
                await new Promise(resolve => setTimeout(resolve, 5));
                throw rateLimited();
            }
            return invalid(...args);
        });

        const score = await scoreProgramBatch(COMPANY, TEN, deps());

        // The batch call, then at most the retries already in flight.
        expect(mockStructured.mock.calls.length).toBeLessThanOrEqual(4);
        expect(score.unavailable).toEqual(TEN);
        expect(score.scored).toEqual([]);
    });

    it.each([
        ["broken JSON", () => new SyntaxError("Unexpected end of JSON input")],
        [
            "an answer cut off at the output limit",
            () =>
                Object.assign(
                    new Error("Could not parse response content as the length limit was reached"),
                    {
                        name: "LengthFinishReasonError",
                    }
                ),
        ],
        [
            "a structured-output failure",
            () => Object.assign(new Error("schema mismatch"), { name: "StructuredOutputError" }),
        ],
    ])(
        "treats %s as an answer to retry per Program, never more than the call cap",
        async (_l, fault) => {
            model(() => good());
            const valid = mockStructured.getMockImplementation()!;
            mockStructured.mockImplementation(async (...args: unknown[]) => {
                if (programsIn(args).length > 1) throw fault();
                return valid(...args);
            });

            const score = await scoreProgramBatch(COMPANY, TEN, deps());

            expect(mockStructured).toHaveBeenCalledTimes(MAX_CALLS_PER_BATCH);
            expect(score.scored).toEqual(TEN);
        }
    );
});

describe("A9: an answer with no grade", () => {
    it("counts an all-unknown answer as not assessed and saves nothing, so a later Score asks again", async () => {
        mockCatalogue.mockResolvedValue(catalogueOf(["p00"]));
        model(() => answer(() => unknown));

        const score = await scoreProgramBatch(COMPANY, ["p00"], deps());

        expect(score).toEqual({ scored: [], notAssessed: ["p00"], unavailable: [], removed: [] });
        expect(mockSave).not.toHaveBeenCalled();
    });

    it("treats grades that cite nothing it was given as unknown", async () => {
        mockCatalogue.mockResolvedValue(catalogueOf(["p00"]));
        model(() => answer(key => (key === "sector" ? cited(100, ["invented"]) : cited(75))));

        await scoreProgramBatch(COMPANY, ["p00"], deps());

        const [, , results] = mockSave.mock.calls[0]!;
        const sector = (
            results[0]!.assessment as {
                dimensions: Record<string, { score: number | null; note: string }>;
            }
        ).dimensions.sector!;
        expect(sector.score).toBeNull();
        expect(sector.note).toMatch(/No valid evidence/);
    });
});

describe("A10: a Program that leaves the catalogue mid-run", () => {
    it("is dropped and reported; the rest of the batch is saved", async () => {
        mockCatalogue.mockResolvedValue(catalogueOf(TEN.filter(id => id !== "p05")));
        model(() => good());

        const score = await scoreProgramBatch(COMPANY, TEN, deps());

        expect(score).toEqual({
            scored: TEN.filter(id => id !== "p05"),
            notAssessed: [],
            unavailable: [],
            removed: ["p05"],
        });
        expect(programsIn(mockStructured.mock.calls[0] as unknown[])).not.toContain("p05");
    });

    it("asks nothing when every Program left", async () => {
        mockCatalogue.mockResolvedValue([]);
        const score = await scoreProgramBatch(COMPANY, ["p00", "p01"], deps());
        expect(score.removed).toEqual(["p00", "p01"]);
        expect(mockStructured).not.toHaveBeenCalled();
    });
});

describe("A2: a child its run no longer waits for", () => {
    function childContext(signal: AbortSignal) {
        return workflowContext({
            companyId: COMPANY,
            runId: 1,
            subapp: "accelerators",
            workflow: "fit-score",
            input: { programIds: ["p00"] },
            trigger: "manual",
            createdBy: "user-a",
            scheduledInstant: new Date(Date.now() - 1000),
            signal,
        });
    }
    const task = {
        id: "batch-1",
        title: "Programs 1 of 1",
        instructions: "Grade",
        input: { programIds: ["p00"] },
        skills: null,
    };

    beforeEach(() => {
        mockCatalogue.mockResolvedValue(catalogueOf(["p00"]));
        mockRunGet.mockResolvedValue({ status: "waiting_for_children" });
    });

    it("an aborted child makes no model call and saves nothing", async () => {
        model(() => good());
        const controller = new AbortController();
        controller.abort();

        await expect(
            fitScoreWorkflow.runChild!(childContext(controller.signal), task)
        ).rejects.toThrow();

        expect(mockStructured).not.toHaveBeenCalled();
        expect(mockSave).not.toHaveBeenCalled();
    });

    it("a child aborted while the model answers saves nothing, and hands the call the signal", async () => {
        const controller = new AbortController();
        model(() => good());
        const valid = mockStructured.getMockImplementation()!;
        mockStructured.mockImplementation(async (...args: unknown[]) => {
            controller.abort();
            return valid(...args);
        });

        await expect(
            fitScoreWorkflow.runChild!(childContext(controller.signal), task)
        ).rejects.toThrow();

        expect(mockStructured.mock.calls[0]![5]).toEqual({ signal: controller.signal });
        expect(mockSave).not.toHaveBeenCalled();
    });

    it("a child whose run has ended saves nothing when its slow answer arrives", async () => {
        model(() => good());
        mockRunGet.mockResolvedValue({ status: "failed" });

        const result = await fitScoreWorkflow.runChild!(
            childContext(new AbortController().signal),
            task
        );

        expect(mockStructured).toHaveBeenCalledTimes(1);
        expect(mockSave).not.toHaveBeenCalled();
        expect(result).toMatchObject({ scored: [] });
    });

    it("never overwrites a result saved after its run started", async () => {
        model(() => good());
        const startedAt = new Date(Date.now() - 60_000);
        mockRows.set("p00", {
            profileHash: "newer-profile",
            programHash: "x",
            checkedAt: new Date().toISOString(),
            assessment: { from: "run B" },
        });

        const score = await scoreProgramBatch(COMPANY, ["p00"], deps({ startedAt }));

        expect(mockSave.mock.calls[0]![3]).toEqual({ notBefore: startedAt });
        expect(mockRows.get("p00")!.assessment).toEqual({ from: "run B" });
        expect(score.scored).toEqual([]);
    });
});

describe("A7: size of the per-batch output schema", () => {
    function countEnumValues(node: unknown): number {
        if (Array.isArray(node)) return node.reduce((n: number, v) => n + countEnumValues(v), 0);
        if (!node || typeof node !== "object") return 0;
        let total = 0;
        for (const [key, value] of Object.entries(node)) {
            if (key === "enum" && Array.isArray(value)) total += value.length;
            else total += countEnumValues(value);
        }
        return total;
    }

    async function batchSchema(evidence: number) {
        mockStructured.mockClear();
        mockProfile.mockResolvedValue(profileWith(evidence));
        model(() => good());
        await scoreProgramBatch(COMPANY, TEN, deps());
        const schema = mockStructured.mock.calls[0]![1] as Parameters<typeof zodToJsonSchema>[0];
        return zodToJsonSchema(schema, { $refStrategy: "none" });
    }

    it.each([1, 10, 30])(
        "stays within OpenAI's strict-mode enum limit for ten Programs with %i profile excerpts",
        async evidence => {
            const strict = await batchSchema(evidence);
            // Strict mode allows at most 1,000 enum values across the schema
            // (the review measured 1,530 with ten excerpts before the fix).
            expect(countEnumValues(strict)).toBeLessThanOrEqual(1000);
            // Evidence IDs are checked in code, never listed in the schema.
            expect(JSON.stringify(strict)).not.toContain(program.sources[1]!.id);
        }
    );

    it("does not grow with the profile's evidence", async () => {
        const small = JSON.stringify(await batchSchema(1)).length;
        const large = JSON.stringify(await batchSchema(30));
        expect(large.length).toBe(small);
        // The review measured 48 KB with ten excerpts, growing with each one.
        expect(large.length).toBeLessThan(32_000);
    });
});
