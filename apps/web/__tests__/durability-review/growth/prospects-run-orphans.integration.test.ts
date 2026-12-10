/**
 * Growth review — Prospects runs that never finish (G1, G2, G3).
 *
 * The real POST/GET/stop routes against the reviewer's database. Only the
 * edges are faked: auth, the AI allowance, rate limiting, Inngest and the
 * workspace-model loaders. `after()` is captured so the test decides when
 * (and whether) the background work runs — exactly what a restart decides in
 * production.
 */
import type * as NextServer from "next/server";
import { NextRequest } from "next/server";

jest.mock("~/env", () => ({ env: { server: {}, client: {} } }));
let mockDb: unknown = null;
jest.mock("~/server/db", () => ({
    get db() {
        return mockDb;
    },
}));

const mockAfter: Array<() => Promise<void>> = [];
jest.mock("next/server", () => {
    const actual = jest.requireActual<typeof NextServer>("next/server");
    return { ...actual, after: (fn: () => Promise<void>) => void mockAfter.push(fn) };
});

const mockCtx = { companyId: 0n };
jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: async () => ({
        success: true,
        data: { companyId: mockCtx.companyId, authUserId: "user-1", userPk: 7n },
    }),
}));
jest.mock("~/server/ai-usage/refusal", () => ({
    ...jest.requireActual<object>("~/server/ai-usage/refusal"),
    refuseAtAiAllowance: async () => null,
}));
jest.mock("~/lib/rate-limit-middleware", () => ({
    withRateLimit: async (_r: unknown, _c: unknown, handler: () => Promise<unknown>) => handler(),
}));
jest.mock("~/server/workspace-models/scope", () => ({
    loadWorkspaceChatModelsScope: async () => ({ source: "deployment", config: null }),
    withWorkspaceChatModels: (_c: unknown, _u: unknown, fn: () => unknown) => fn(),
}));
// A workspace whose sealed model key cannot be opened (rotated secret, bad row):
// the fit-check loader throws before the pipeline is entered.
const mockFitJudge = jest.fn();
jest.mock("~/server/prospects/matching", () => ({
    prospectEmbedder: async () => null,
    prospectFitJudge: (...args: unknown[]) => mockFitJudge(...args),
}));
const mockSend = jest.fn();
jest.mock("~/server/inngest/client", () => ({
    inngest: { send: (...args: unknown[]) => mockSend(...args) },
}));
jest.mock("~/lib/credits", () => ({ hasTokens: async () => true }));
jest.mock("~/server/deployment", () => ({
    ...jest.requireActual<object>("~/server/deployment"),
    isMeteringEnforced: () => false,
}));
jest.mock("~/lib/storage", () => ({ uploadFile: jest.fn() }));
jest.mock("~/server/services/document-upload", () => ({ processDocumentUpload: jest.fn() }));
jest.mock("~/server/distribution/fixture-run", () => ({ runFixtureDistribution: jest.fn() }));

import {
    createProgram,
    createRun,
    getRun,
    updateRun,
} from "@launchstack/pipelines/distribution/db";

import { GET as GET_RUNS, POST as POST_RUN } from "~/app/api/prospects/runs/route";
import { GET as GET_RUN } from "~/app/api/prospects/runs/[id]/route";
import { POST as POST_STOP } from "~/app/api/prospects/runs/[id]/stop/route";
import { toRunDto } from "~/server/prospects/adapter";

import { describeReviewDb, newCompany, openReviewDb, type ReviewDb } from "./reviewDb";

/** RunSheet.tsx / context.tsx: what the client treats as "still going". */
const runIsLive = (run: { status: string }) => run.status === "running" || run.status === "queued";

describeReviewDb("Growth review: Prospects runs that never finish", () => {
    jest.setTimeout(60_000);
    let h: ReviewDb;
    let companyId: bigint;
    let programId: string;

    beforeAll(async () => {
        h = openReviewDb();
        mockDb = h.db;
        companyId = await newCompany(h.db, "Prospects orphan");
        mockCtx.companyId = companyId;
        const program = await createProgram({
            companyId,
            userId: "user-1",
            input: {
                name: "Cafés in Oslo",
                offering: "Single-origin roasted coffee",
                categories: ["coffee"],
                hsCodes: [],
                targetTerritories: [{ country: "NO", region: "Oslo" }],
                partnerKinds: ["retailer"],
                intent: "partners",
                constraints: null,
                knownPartnerDomains: [],
                customerDomains: [],
            },
        });
        programId = program.id;
    });

    afterAll(async () => {
        await h?.close();
    });

    beforeEach(() => {
        mockAfter.length = 0;
        mockSend.mockReset();
        mockFitJudge.mockReset();
    });

    const post = (body: unknown) =>
        POST_RUN(
            new NextRequest("http://localhost/api/prospects/runs", {
                method: "POST",
                body: JSON.stringify(body),
            })
        );

    it("G1a: an inline keyless run whose setup throws stays `queued` forever and blocks nothing server-side", async () => {
        mockFitJudge.mockRejectedValue(new Error("could not unseal the workspace model key"));
        const res = await post({ segmentId: programId, mode: "keyless" });
        expect(res.status).toBe(202);
        const { run } = (await res.json()) as { run: { id: string; status: string } };
        expect(run.status).toBe("queued");

        // The response is gone; now the work after it runs and fails.
        expect(mockAfter).toHaveLength(1);
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        await mockAfter[0]!();
        expect(mockFitJudge).toHaveBeenCalledTimes(1);
        expect(errors).toHaveBeenCalledWith(
            "[prospects] keyless run failed:",
            expect.objectContaining({ message: "could not unseal the workspace model key" })
        );
        errors.mockRestore();

        // Nobody calls failRun: runDistributionPipeline's own catch was never entered.
        const row = (await getRun(run.id, companyId))!;
        expect(row.status).toBe("queued");
        expect(row.errorMessage).toBeNull();

        // The poll keeps saying "queued", the list hands it to the UI as the live run.
        const one = await GET_RUN(
            new NextRequest(`http://localhost/api/prospects/runs/${run.id}`),
            { params: Promise.resolve({ id: run.id }) }
        );
        expect(((await one.json()) as { run: { status: string } }).run.status).toBe("queued");
        const list = await GET_RUNS(
            new NextRequest(`http://localhost/api/prospects/runs?segmentId=${programId}`)
        );
        const { runs } = (await list.json()) as { runs: Array<{ id: string; status: string }> };
        expect(runs.find(runIsLive)?.id).toBe(run.id);

        // Stop is offered by the sheet for a live run, and always refuses.
        const stop = await POST_STOP(
            new Request(`http://localhost/api/prospects/runs/${run.id}/stop`, { method: "POST" })
        );
        expect(stop.status).toBe(409);

        // No single-flight per segment: a second run is accepted next to the "live" one.
        mockFitJudge.mockRejectedValue(new Error("still broken"));
        const second = await post({ segmentId: programId, mode: "keyless" });
        expect(second.status).toBe(202);
    });

    it("G1b: a run whose process died mid-stage reads as running for days, with no stale signal", async () => {
        const run = await createRun({
            companyId,
            programId,
            userId: "user-1",
            options: { maxCandidates: 25, mode: "keyless" },
        });
        // What prepareRun had written when the web process was replaced.
        const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);
        await updateRun(run.id, companyId, {
            status: "enriching",
            startedAt: threeDaysAgo,
            candidateOrgIds: ["r1", "r2", "r3"],
        });
        const dto = toRunDto((await getRun(run.id, companyId))!);
        expect(dto.status).toBe("running");
        expect(runIsLive(dto)).toBe(true);
        expect(dto.steps.find(s => s.id === "profiles")!.status).toBe("running");
        expect(dto.errorMessage).toBeNull();
        expect(dto.completedAt).toBeNull();
        // Nothing in the DTO lets the UI tell a dead run from a slow one.
        expect(Object.keys(dto)).not.toEqual(expect.arrayContaining(["heartbeatAt", "stale"]));
    });

    it("G2: a live run whose Inngest send fails is answered 500 but its row stays `queued`", async () => {
        mockSend.mockRejectedValueOnce(new Error("connect ECONNREFUSED inngest:8288"));
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const res = await post({ segmentId: programId, mode: "live" });
        errors.mockRestore();
        expect(res.status).toBe(500);

        const list = await GET_RUNS(
            new NextRequest(`http://localhost/api/prospects/runs?segmentId=${programId}`)
        );
        const { runs } = (await list.json()) as {
            runs: Array<{ id: string; status: string; caps: string }>;
        };
        const orphan = runs.find(r => r.status === "queued" && !r.caps.includes("public sources"));
        expect(orphan).toBeDefined();
        const row = (await getRun(orphan!.id, companyId))!;
        expect(row.status).toBe("queued");
        expect(row.options.mode).toBe("live");
    });
});
