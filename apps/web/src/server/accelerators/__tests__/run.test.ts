import { readFile } from "node:fs/promises";
import { join } from "node:path";

import {
    CatalogueProgramSchema,
    FIT_DIMENSION_KEYS,
    FIT_RUBRIC_VERSION,
    fitInputHash,
    hashProfile,
    hashValue,
    MAX_PROGRAMS_PER_RUN,
    type CatalogueProgram,
    type PortfolioEvidenceLookup,
} from "@launchstack/pipelines/accelerators";
import type { OrgProfile, ProposalPorts } from "@launchstack/pipelines/proposals";

/** The whole stored catalogue and dossiers; the by-id readers return only what was asked for. */
const mockCatalogue = jest.fn();
const mockDossiers = jest.fn();
const mockSave = jest.fn();
/** Program id → fingerprint of its embedded past companies. */
const mockPortfolioFingerprints = jest.fn();
const mockCatalogueByIds = jest.fn(async (ids: readonly string[]) =>
    ((await mockCatalogue()) as { program: { id: string } }[]).filter(entry =>
        ids.includes(entry.program.id)
    )
);
jest.mock("@launchstack/pipelines/accelerators/db", () => ({
    listCatalogueByIds: (ids: readonly string[]) => mockCatalogueByIds(ids),
    listProgramIntelligenceByIds: async (ids: readonly string[]) =>
        ((await mockDossiers()) as { dossier: { programId: string } }[]).filter(entry =>
            ids.includes(entry.dossier.programId)
        ),
    listPortfolioFingerprints: (ids: readonly string[]) => mockPortfolioFingerprints(ids),
    saveCompanyMatches: (...args: unknown[]) => mockSave(...args),
}));
const mockProfile = jest.fn();
jest.mock("@launchstack/pipelines/proposals/db", () => ({
    loadOrgProfile: (...args: unknown[]) => mockProfile(...args),
}));
const SHARED_SCOPE = { kind: "everything" } as const;
jest.mock("~/server/accelerators/access", () => ({
    companySharedScope: jest.fn(async () => SHARED_SCOPE),
}));
jest.mock("~/server/accelerators/portfolio-evidence", () => ({
    portfolioEvidenceFor: () => () => Promise.resolve({ supported: false }),
}));

import {
    scoreProgramBatch,
    scoringBatches,
    SCORING_BATCH_SIZE,
    type ScoreBatchDeps,
} from "~/server/accelerators/run";

const profile: OrgProfile = {
    summary: "Builds document AI for HR teams.",
    applicantType: "for_profit",
    focusAreas: [],
    geography: [],
    facts: [
        { key: "product", label: "Product", value: "Document AI", cites: [3], source: "documents" },
    ],
    evidence: [
        {
            n: 3,
            documentId: 1,
            title: "Deck",
            page: 1,
            quote: "We sell AI document review.",
            url: null,
        },
    ],
    builtFrom: { documents: 1, snippets: 1 },
    builtAt: "2026-11-09T00:00:00Z",
    promptVersion: "fixture",
};
const COMPANY = 9n;
const unsupported: () => PortfolioEvidenceLookup = () => () =>
    Promise.resolve({ supported: false });
let program: CatalogueProgram;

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
    mockCatalogue.mockResolvedValue([{ program, contentHash: hashValue(program) }]);
    mockDossiers.mockResolvedValue([]);
    mockPortfolioFingerprints.mockResolvedValue(new Map());
    mockProfile.mockResolvedValue(profile);
    // Every row is written unless a test fences some out.
    mockSave.mockImplementation(async (_company, _hash, results: { programId: string }[]) =>
        results.map(result => result.programId)
    );
});

/**
 * A batch outcome with nothing unavailable or removed. Each scored Program carries
 * the overall score of `goodAnswer` unless the test says otherwise.
 */
const batch = (
    scored: string[],
    notAssessed: string[] = [],
    scores: Record<string, number | null> = Object.fromEntries(scored.map(id => [id, GOOD_SCORE]))
) => ({
    scored,
    scores,
    notAssessed,
    unavailable: [],
    removed: [],
});

/** A model answer: sector rated with evidence, everything else unknown. */
function modelAnswer(sector: { sourceIds: string[]; companyEvidenceIds: string[] }) {
    return {
        eligibility: {
            note: "Incorporation is not stated.",
            sourceIds: [],
            companyEvidenceIds: [],
            status: "unknown",
        },
        dimensions: Object.fromEntries(
            FIT_DIMENSION_KEYS.filter(key => key !== "portfolio").map(key => [
                key,
                key === "sector"
                    ? { score: 75, note: "Close focus match.", ...sector }
                    : {
                          score: null,
                          note: "The profile does not say.",
                          sourceIds: [],
                          companyEvidenceIds: [],
                      },
            ])
        ),
    };
}
const goodAnswer = () =>
    modelAnswer({ sourceIds: [program.sources[0]!.id], companyEvidenceIds: ["3"] });
/** Sector 75 with five graded areas missing: 75 less 25 percent. */
const GOOD_SCORE = 56;

type Answer = (programId: string) => unknown;

/**
 * The model sees evidence IDs scoped to their Program ("<programId>:<id>"); tests write
 * the catalogue's own IDs and this scopes every `sourceIds` entry as the model would.
 */
function scoped(programId: string, value: unknown): unknown {
    if (Array.isArray(value)) return value.map(item => scoped(programId, item));
    if (!value || typeof value !== "object") return value;
    return Object.fromEntries(
        Object.entries(value).map(([key, child]) => [
            key,
            key === "sourceIds" && Array.isArray(child)
                ? child.map(id => `${programId}:${String(id)}`)
                : scoped(programId, child),
        ])
    );
}

/** Answers every Program the payload names; the schema check is the real one. */
function answering(answer: Answer = goodAnswer, overrides: Partial<ScoreBatchDeps> = {}) {
    const structured = jest.fn(
        async (
            _stage: unknown,
            schema: { parse(v: unknown): unknown },
            _system: string,
            user: string
        ) => {
            const { programs } = JSON.parse(user) as { programs: { id: string }[] };
            return {
                result: schema.parse({
                    assessments: Object.fromEntries(
                        programs.map(({ id }) => [id, scoped(id, answer(id))])
                    ),
                }),
                modelId: "fixture",
            };
        }
    );
    const assertAccess = jest.fn(async () => undefined);
    const deps: ScoreBatchDeps = {
        ports: { structured } as unknown as Pick<ProposalPorts, "structured">,
        assertAccess,
        portfolioFor: unsupported,
        ...overrides,
    };
    return { deps, structured, assertAccess };
}
const payloadIds = (call: unknown[]) =>
    (JSON.parse(call[3] as string) as { programs: { id: string }[] }).programs.map(({ id }) => id);

it("splits a selection into sorted batches, so the same choice repeats its batches", () => {
    const ids = Array.from(
        { length: 23 },
        (_, index) => `program-${String(index).padStart(2, "0")}`
    );
    const batches = scoringBatches([...ids].reverse());
    expect(batches.map(batch => batch.length)).toEqual([SCORING_BATCH_SIZE, SCORING_BATCH_SIZE, 3]);
    expect(batches.flat()).toEqual(ids);
});

it("asks the accelerator stage for every dimension except portfolio", async () => {
    const { deps, structured } = answering();
    await scoreProgramBatch(COMPANY, [program.id], deps);
    expect(structured.mock.calls[0]![0]).toBe("acceleratorScore");
    const schema = structured.mock.calls[0]![1] as { parse(v: unknown): unknown };
    const withPortfolio = goodAnswer() as { dimensions: Record<string, unknown> };
    withPortfolio.dimensions.portfolio = withPortfolio.dimensions.stage;
    // One Program's invalid answer reads as no answer, not a failed batch.
    expect(schema.parse({ assessments: { [program.id]: withPortfolio } })).toEqual({
        assessments: { [program.id]: null },
    });
});

it("completes the assessment by rubric rule and saves the batch under the current rubric", async () => {
    const sourceId = program.sources[0]!.id;
    const asked: string[] = [];
    const { deps } = answering(goodAnswer, {
        portfolioFor: () => id => {
            asked.push(id);
            return Promise.resolve({ supported: false });
        },
    });
    expect(await scoreProgramBatch(COMPANY, [program.id], deps)).toEqual(batch([program.id]));
    expect(asked).toEqual([program.id]);
    expect(mockProfile).toHaveBeenCalledWith(COMPANY, SHARED_SCOPE);
    expect(mockSave).toHaveBeenCalledTimes(1);
    const [companyId, profileHash, results] = mockSave.mock.calls[0]!;
    expect(companyId).toBe(COMPANY);
    expect(profileHash).toBe(hashProfile(profile));
    expect(results).toEqual([
        {
            programId: program.id,
            programHash: fitInputHash(hashValue(program), undefined),
            assessment: expect.objectContaining({
                rubricVersion: FIT_RUBRIC_VERSION,
                eligibility: {
                    status: "unknown",
                    note: "Incorporation is not stated.",
                    evidence: { sourceIds: [], companyEvidenceIds: [] },
                },
            }),
        },
    ]);
    const { dimensions } = results[0].assessment;
    expect(dimensions.sector).toEqual({
        score: 75,
        applicable: true,
        note: "Close focus match.",
        evidence: { sourceIds: [sourceId], companyEvidenceIds: [3] },
    });
    expect(dimensions.deal).toMatchObject({ score: null, applicable: true });
    expect(dimensions.portfolio).toMatchObject({ score: null, applicable: false });
});

it("grades portfolio for a Supported Program from its nearest past companies", async () => {
    const { deps } = answering(goodAnswer, {
        portfolioFor: () => () =>
            Promise.resolve({
                supported: true,
                companyEvidenceIds: [3],
                matches: [
                    {
                        companyId: "yc:a",
                        name: "A",
                        batch: "W21",
                        similarity: 0.62,
                        sharedTerms: [],
                    },
                    {
                        companyId: "yc:b",
                        name: "B",
                        batch: "S22",
                        similarity: 0.6,
                        sharedTerms: [],
                    },
                ],
            }),
    });
    await scoreProgramBatch(COMPANY, [program.id], deps);
    const [, , results] = mockSave.mock.calls[0]!;
    expect(results[0].assessment.dimensions.portfolio).toMatchObject({
        score: 75,
        applicable: true,
        evidence: { sourceIds: [], companyEvidenceIds: [3] },
    });
    expect(results[0].assessment.dimensions.portfolio.evidence.portfolioCompanies).toHaveLength(2);
});

it("saves each result under the hash of its catalogue row and the portfolio it was graded from", async () => {
    const [a, b] = catalogueOf(["program-a", "program-b"]);
    mockCatalogue.mockResolvedValue([a, b]);
    mockPortfolioFingerprints.mockResolvedValue(new Map([["program-b", "portfolio-b"]]));
    const { deps } = answering();
    await scoreProgramBatch(COMPANY, ["program-a", "program-b"], deps);
    expect(mockPortfolioFingerprints).toHaveBeenCalledWith(["program-a", "program-b"]);
    const [, , results] = mockSave.mock.calls[0]!;
    expect(
        (results as { programId: string; programHash: string }[]).map(
            ({ programId, programHash }) => [programId, programHash]
        )
    ).toEqual([
        ["program-a", fitInputHash(a!.contentHash, undefined)],
        [
            "program-b",
            fitInputHash(b!.contentHash, { dossierHash: null, portfolioHash: "portfolio-b" }),
        ],
    ]);
    expect(fitInputHash(b!.contentHash, undefined)).not.toBe(results[1].programHash);
});

it("looks up past companies before any model call, so an embedding outage costs nothing", async () => {
    const { deps, structured } = answering(goodAnswer, {
        portfolioFor: () => () => Promise.reject(new Error("embedding endpoint down")),
    });
    await expect(scoreProgramBatch(COMPANY, [program.id], deps)).rejects.toThrow(
        "embedding endpoint down"
    );
    expect(structured).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
});

it("grades the batch in one call and saves only its own Programs", async () => {
    mockCatalogue.mockResolvedValue(catalogueOf(["alpha", "beta", "gamma"]));
    const { deps, structured } = answering();
    expect(await scoreProgramBatch(COMPANY, ["gamma", "alpha"], deps)).toEqual(
        batch(["alpha", "gamma"])
    );
    expect(mockCatalogueByIds).toHaveBeenCalledWith(["alpha", "gamma"]);
    expect(structured).toHaveBeenCalledTimes(1);
    expect(payloadIds(structured.mock.calls[0] as unknown[])).toEqual(["alpha", "gamma"]);
    expect(structured.mock.calls[0]![3]).not.toContain('"beta"');
    const [, , results] = mockSave.mock.calls[0]!;
    expect(results.map((result: { programId: string }) => result.programId)).toEqual([
        "alpha",
        "gamma",
    ]);
});

it("leaves a Program graded without evidence out, keeping its previous result and the rest of the batch", async () => {
    mockCatalogue.mockResolvedValue(catalogueOf(["alpha", "beta", "gamma"]));
    const { deps, structured } = answering(id =>
        id === "beta"
            ? modelAnswer({ sourceIds: [program.sources[0]!.id], companyEvidenceIds: [] })
            : goodAnswer()
    );
    expect(await scoreProgramBatch(COMPANY, ["alpha", "beta", "gamma"], deps)).toEqual(
        batch(["alpha", "gamma"], ["beta"])
    );
    // Citations are checked in code: the uncited grade is unknown, and the answer
    // is left with no grade at all. No Program is asked again.
    expect(structured.mock.calls.map(call => payloadIds(call as unknown[]))).toEqual([
        ["alpha", "beta", "gamma"],
    ]);
    const [, , results] = mockSave.mock.calls[0]!;
    expect(results.map((result: { programId: string }) => result.programId)).toEqual([
        "alpha",
        "gamma",
    ]);
});

it.each([
    [
        "an evidence ID the Program or profile does not have",
        () => modelAnswer({ sourceIds: ["not-a-source"], companyEvidenceIds: ["99"] }),
    ],
    [
        "a score off the anchored scale",
        () => {
            const answer = goodAnswer();
            (answer.dimensions.sector as { score: number }).score = 60;
            return answer;
        },
    ],
])("saves nothing for a Program answered with %s", async (_label, answer) => {
    const { deps } = answering(answer);
    expect(await scoreProgramBatch(COMPANY, [program.id], deps)).toEqual(batch([], [program.id]));
    expect(mockSave).not.toHaveBeenCalled();
});

it("fails the batch on an error that is not a validation failure", async () => {
    const structured = jest.fn().mockRejectedValue(new Error("model endpoint down"));
    const { deps } = answering(goodAnswer, {
        ports: { structured } as unknown as Pick<ProposalPorts, "structured">,
    });
    await expect(scoreProgramBatch(COMPANY, [program.id], deps)).rejects.toThrow(
        "model endpoint down"
    );
    expect(structured).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
});

it("checks access before grading and again before saving", async () => {
    const lost = new Error("access revoked");
    const { deps, structured, assertAccess } = answering();
    assertAccess.mockResolvedValueOnce(undefined).mockRejectedValueOnce(lost);
    await expect(scoreProgramBatch(COMPANY, [program.id], deps)).rejects.toBe(lost);
    expect(structured).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();

    jest.clearAllMocks();
    assertAccess.mockRejectedValueOnce(lost);
    await expect(scoreProgramBatch(COMPANY, [program.id], deps)).rejects.toBe(lost);
    expect(mockProfile).not.toHaveBeenCalled();
    expect(structured).not.toHaveBeenCalled();
});

const stopped = new Error("step cancelled");

it("stops before any model call once the step is cancelled or out of time, saving nothing", async () => {
    const controller = new AbortController();
    controller.abort(stopped);
    const { deps, structured } = answering(goodAnswer, { signal: controller.signal });
    await expect(scoreProgramBatch(COMPANY, [program.id], deps)).rejects.toBe(stopped);
    expect(structured).not.toHaveBeenCalled();
    expect(mockSave).not.toHaveBeenCalled();
});

it("makes no one-Program retry and saves nothing when stopped during the batch call", async () => {
    mockCatalogue.mockResolvedValue(catalogueOf(["alpha", "beta"]));
    const controller = new AbortController();
    const { deps, structured } = answering(
        id =>
            id === "beta"
                ? modelAnswer({ sourceIds: [program.sources[0]!.id], companyEvidenceIds: [] })
                : goodAnswer(),
        { signal: controller.signal }
    );
    // The batch answer fails validation, which would otherwise retry each Program.
    const ask = structured.getMockImplementation()!;
    structured.mockImplementation(async (...args) => {
        controller.abort(stopped);
        return ask(...args);
    });
    await expect(scoreProgramBatch(COMPANY, ["alpha", "beta"], deps)).rejects.toBe(stopped);
    expect(structured).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
});

it("saves nothing when stopped after grading", async () => {
    const controller = new AbortController();
    const { deps, structured, assertAccess } = answering(goodAnswer, {
        signal: controller.signal,
    });
    assertAccess.mockResolvedValueOnce(undefined).mockImplementationOnce(async () => {
        controller.abort(stopped);
    });
    await expect(scoreProgramBatch(COMPANY, [program.id], deps)).rejects.toBe(stopped);
    expect(structured).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
});

it("counts as scored only the Programs actually written, not those a newer run kept", async () => {
    mockCatalogue.mockResolvedValue(catalogueOf(["alpha", "beta", "gamma"]));
    mockSave.mockResolvedValueOnce(["alpha", "gamma"]);
    const { deps } = answering();
    // beta is in no list: a newer run's result is kept, like a Program not reached.
    expect(await scoreProgramBatch(COMPANY, ["alpha", "beta", "gamma"], deps)).toEqual(
        batch(["alpha", "gamma"])
    );
    const [, , results] = mockSave.mock.calls[0]!;
    expect(results).toHaveLength(3);
});

it.each([null, { ...profile, evidence: [] }])(
    "refuses a profile with nothing to cite before asking the model",
    async missing => {
        mockProfile.mockResolvedValue(missing);
        const { deps, structured } = answering();
        await expect(scoreProgramBatch(COMPANY, [program.id], deps)).rejects.toMatchObject({
            status: 409,
            code: "profile_required",
        });
        expect(structured).not.toHaveBeenCalled();
    }
);

it.each([
    ["no selection", undefined],
    ["an empty selection", []],
    ["a duplicate", ["abovea-startup-accelerator", "abovea-startup-accelerator"]],
    ["too many Programs", Array.from({ length: MAX_PROGRAMS_PER_RUN + 1 }, (_, i) => `p-${i}`)],
])("rejects %s before asking the model", async (_label, programIds) => {
    const { deps, structured } = answering();
    await expect(scoreProgramBatch(COMPANY, programIds, deps)).rejects.toMatchObject({
        status: 400,
        code: "invalid_programs",
    });
    expect(structured).not.toHaveBeenCalled();
});

it("sends structured dossier facts and lets the model cite their evidence", async () => {
    const slot = (value: unknown, evidenceIds: string[]) => ({
        state: "available",
        detail: null,
        evidenceIds,
        claim: "fact",
        value,
    });
    const unchecked = {
        state: "not_checked",
        detail: "Not checked",
        evidenceIds: [],
        claim: null,
        value: null,
    };
    mockDossiers.mockResolvedValue([
        {
            contentHash: "x",
            dossier: {
                programId: program.id,
                evidence: [
                    {
                        id: "check-deal-1",
                        url: "https://example.com/terms",
                        title: "Terms",
                        excerpt: "$150,000 for 5% equity.",
                        checkedAt: "2026-11-01T00:00:00Z",
                        kind: "fact",
                        origin: "official",
                        page: "terms",
                    },
                ],
                identity: {
                    location: slot("Berlin", []),
                    operatingStatus: unchecked,
                    applicationsOpen: unchecked,
                },
                audience: {
                    stages: slot(["Pre-seed"], []),
                    sectors: slot(["AI"], []),
                    technologies: unchecked,
                    businessModels: unchecked,
                    customerTypes: unchecked,
                    geography: unchecked,
                    constraints: unchecked,
                },
                deal: {
                    state: "available",
                    summary: slot("$150k for 5%", ["check-deal-1"]),
                    components: [],
                },
                batches: {
                    cycles: [],
                    nextDeadline: unchecked,
                    historicalCadence: unchecked,
                    announcedStarts: unchecked,
                },
                tags: [{ id: "sector-ai", facet: "sector", label: "AI", evidenceIds: [] }],
            },
        },
    ]);
    const { deps, structured } = answering(() =>
        modelAnswer({ sourceIds: ["check-deal-1"], companyEvidenceIds: ["3"] })
    );
    await scoreProgramBatch(COMPANY, [program.id], deps);
    const sent = JSON.parse(structured.mock.calls[0]![3]) as {
        programs: { facts: Record<string, unknown>; evidence: { id: string }[] }[];
    };
    expect(sent.programs[0]!.facts).toMatchObject({
        location: { value: "Berlin" },
        sectors: { value: ["AI"] },
        deal: {
            summary: { value: "$150k for 5%", evidenceIds: [`${program.id}:check-deal-1`] },
        },
        tags: [{ facet: "sector", label: "AI" }],
    });
    // Scoped to the Program in the prompt, stored under the catalogue's own ID.
    expect(sent.programs[0]!.evidence.map(item => item.id)).toEqual([`${program.id}:check-deal-1`]);
    const [, , results] = mockSave.mock.calls[0]!;
    expect(results[0].assessment.dimensions.sector.evidence.sourceIds).toEqual(["check-deal-1"]);
    // The dossier it was graded from is part of the saved hash.
    expect(results[0].programHash).toBe(
        fitInputHash(hashValue(program), { dossierHash: "x", portfolioHash: null })
    );
});
