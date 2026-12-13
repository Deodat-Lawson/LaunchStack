/**
 * Growth review — Prospects runs that never finish (G1, G2, G13, G14).
 *
 * Regression tests for the durability review's findings: each case once
 * asserted the bug and now asserts the fix. The real POST/GET/stop routes run
 * against the reviewer's database. Only the edges are faked: auth, the AI
 * allowance, rate limiting, Inngest and the workspace-model loaders. `after()`
 * is captured so the test decides when (and whether) the background work runs —
 * exactly what a restart decides in production.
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
    workspaceHasChatModel: async () => false,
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

import { RUN_ERRORS } from "@launchstack/pipelines/distribution/types";
import {
    createProgram,
    createRun,
    getRun,
    updateRun,
} from "@launchstack/pipelines/distribution/db";
import { distributionRuns } from "@launchstack/pipelines/schema";
import { eq } from "drizzle-orm";

import { GET as GET_RUNS, POST as POST_RUN } from "~/app/api/prospects/runs/route";
import { GET as GET_RUN } from "~/app/api/prospects/runs/[id]/route";
import { POST as POST_STOP } from "~/app/api/prospects/runs/[id]/stop/route";
import { runKeylessProspects } from "~/server/prospects/keyless-run";

import { describeReviewDb, newCompany, openReviewDb, type ReviewDb } from "./reviewDb";

/** RunSheet.tsx / context.tsx: what the client treats as "still going". */
const runIsLive = (run: { status: string }) => run.status === "running" || run.status === "queued";

describeReviewDb("Growth review: Prospects runs always end", () => {
    jest.setTimeout(60_000);
    let h: ReviewDb;

    beforeAll(() => {
        h = openReviewDb();
        mockDb = h.db;
    });

    afterAll(async () => {
        await h?.close();
    });

    beforeEach(() => {
        mockAfter.length = 0;
        mockSend.mockReset();
        mockFitJudge.mockReset();
    });

    /** A fresh workspace and segment per test: the stale check is once a minute per workspace. */
    async function setUp(label: string) {
        const companyId = await newCompany(h.db, label);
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
        return { companyId, programId: program.id };
    }

    const post = (body: unknown) =>
        POST_RUN(
            new NextRequest("http://localhost/api/prospects/runs", {
                method: "POST",
                body: JSON.stringify(body),
            })
        );
    const getOne = async (id: string) =>
        (
            (await (
                await GET_RUN(new NextRequest(`http://localhost/api/prospects/runs/${id}`), {
                    params: Promise.resolve({ id }),
                })
            ).json()) as {
                run: { status: string; errorMessage: string | null; errorCopy?: unknown };
            }
        ).run;
    const listRuns = async (programId: string) =>
        (
            (await (
                await GET_RUNS(
                    new NextRequest(`http://localhost/api/prospects/runs?segmentId=${programId}`)
                )
            ).json()) as { runs: Array<{ id: string; status: string }> }
        ).runs;
    const stop = (id: string) =>
        POST_STOP(
            new NextRequest(`http://localhost/api/prospects/runs/${id}/stop`, { method: "POST" }),
            { params: Promise.resolve({ id }) }
        );

    it("G1: an inline keyless run whose setup throws ends as failed, and frees the segment", async () => {
        const { companyId, programId } = await setUp("Prospects setup throws");
        mockFitJudge.mockRejectedValue(new Error("could not unseal the workspace model key"));
        const res = await post({ segmentId: programId, mode: "keyless" });
        expect(res.status).toBe(202);
        const { run } = (await res.json()) as { run: { id: string; status: string } };
        expect(run.status).toBe("queued");

        // The response is gone; now the work after it runs and fails.
        expect(mockAfter).toHaveLength(1);
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        await mockAfter[0]!();
        errors.mockRestore();
        expect(mockFitJudge).toHaveBeenCalledTimes(1);

        const row = (await getRun(run.id, companyId))!;
        expect(row.status).toBe("failed");
        expect(row.errorMessage).toBe("could not unseal the workspace model key");
        expect(row.completedAt).not.toBeNull();
        expect(row.options.executor).toBe("inline");

        // The poll and the list both say it ended: the UI stops polling it.
        expect((await getOne(run.id)).status).toBe("failed");
        expect((await listRuns(programId)).find(runIsLive)).toBeUndefined();

        // The segment is free again: the next run is accepted.
        mockFitJudge.mockResolvedValue(null);
        const again = await post({ segmentId: programId, mode: "keyless" });
        expect(again.status).toBe(202);
    });

    it("G1: an inline run whose process died (no heartbeat) is ended within minutes", async () => {
        const { companyId, programId } = await setUp("Prospects inline died");
        const run = await createRun({
            companyId,
            programId,
            userId: "user-1",
            options: { maxCandidates: 25, mode: "keyless", executor: "inline" },
        });
        // What prepareRun had written when the web process was replaced, and
        // its last heartbeat four minutes ago.
        await updateRun(run.id, companyId, { status: "gathering", startedAt: new Date() });
        await h.db
            .update(distributionRuns)
            .set({ updatedAt: new Date(Date.now() - 4 * 60_000) })
            .where(eq(distributionRuns.id, run.id));

        const polled = await getOne(run.id);
        expect(polled.status).toBe("failed");
        expect(polled.errorMessage).toBe(RUN_ERRORS.stoppedResponding);
        expect(polled.errorCopy).toEqual(
            expect.objectContaining({ key: "growth.server.runs.errorStoppedResponding" })
        );
    });

    it("G1: a run whose process died mid-stage is ended, not shown as running for days", async () => {
        const { companyId, programId } = await setUp("Prospects worker died");
        const run = await createRun({
            companyId,
            programId,
            userId: "user-1",
            options: { maxCandidates: 25, mode: "keyless" },
        });
        const threeDaysAgo = new Date(Date.now() - 3 * 86_400_000);
        await updateRun(run.id, companyId, {
            status: "enriching",
            startedAt: threeDaysAgo,
            candidateOrgIds: ["r1", "r2", "r3"],
        });
        await h.db
            .update(distributionRuns)
            .set({ updatedAt: threeDaysAgo })
            .where(eq(distributionRuns.id, run.id));

        const listed = (await listRuns(programId)).find(r => r.id === run.id)!;
        expect(listed.status).toBe("failed");
        expect(runIsLive(listed)).toBe(false);
    });

    it("G1: a live inline run beats its row, and one that outlives its deadline is ended", async () => {
        const { companyId, programId } = await setUp("Prospects inline hangs");
        const run = await createRun({
            companyId,
            programId,
            userId: "user-1",
            options: { maxCandidates: 25, mode: "keyless", executor: "inline" },
        });
        // The fit-check loader hangs: the run never gets past setup.
        let release!: () => void;
        mockFitJudge.mockReturnValue(new Promise<null>(resolve => (release = () => resolve(null))));
        const job = {
            runId: run.id,
            companyId,
            programId,
            userId: "user-1",
            requestUrl: "http://localhost/api/prospects/runs",
            skipPublish: true,
        };
        const work = runKeylessProspects(job, {
            heartbeatMs: 50,
            deadlineMs: 400,
            stopPollMs: 50,
        }).catch(() => undefined);

        await new Promise(resolve => setTimeout(resolve, 200));
        const [beating] = await h.db
            .select({ updatedAt: distributionRuns.updatedAt })
            .from(distributionRuns)
            .where(eq(distributionRuns.id, run.id));
        expect(beating!.updatedAt).not.toBeNull();
        expect(Date.now() - beating!.updatedAt!.getTime()).toBeLessThan(1_000);
        expect((await getRun(run.id, companyId))!.status).toBe("queued");

        await new Promise(resolve => setTimeout(resolve, 500));
        const ended = (await getRun(run.id, companyId))!;
        expect(ended.status).toBe("failed");
        expect(ended.errorMessage).toBe(RUN_ERRORS.tooLong);

        // Whatever the hung work does once it wakes, the row stays as it ended.
        const warn = jest.spyOn(console, "warn").mockImplementation(() => undefined);
        release();
        await work;
        warn.mockRestore();
        expect((await getRun(run.id, companyId))!.status).toBe("failed");
    });

    it("G13: Stop ends a live run; stopping it again says it already finished", async () => {
        const { companyId, programId } = await setUp("Prospects stop");
        const run = await createRun({
            companyId,
            programId,
            userId: "user-1",
            options: { maxCandidates: 25, mode: "live" },
        });
        mockSend.mockResolvedValue(undefined);
        const res = await stop(run.id);
        expect(res.status).toBe(200);
        expect(((await res.json()) as { run: { status: string } }).run.status).toBe("stopped");
        expect((await getRun(run.id, companyId))!.status).toBe("stopped");
        // The worker's job is cancelled by event.
        expect(mockSend).toHaveBeenCalledWith({
            name: "distribution/run.cancel",
            data: { runId: run.id },
        });
        expect((await stop(run.id)).status).toBe(409);
    });

    it("G14: one live run per segment — a second start is refused with the run that is going", async () => {
        const { programId } = await setUp("Prospects single flight");
        mockFitJudge.mockResolvedValue(null);
        mockSend.mockResolvedValue(undefined);
        const first = await post({ segmentId: programId, mode: "keyless" });
        expect(first.status).toBe(202);
        const { run } = (await first.json()) as { run: { id: string } };

        const second = await post({ segmentId: programId, mode: "keyless" });
        expect(second.status).toBe(409);
        expect(await second.json()).toEqual(
            expect.objectContaining({ code: "run_in_progress", runId: run.id })
        );
        // Two at once race to the same answer: the database allows one.
        const raced = await Promise.all([
            post({ segmentId: programId, mode: "keyless" }),
            post({ segmentId: programId, mode: "keyless" }),
        ]);
        expect(raced.map(r => r.status)).toEqual([409, 409]);

        // Once it is stopped, the segment takes a new run.
        expect((await stop(run.id)).status).toBe(200);
        expect((await post({ segmentId: programId, mode: "keyless" })).status).toBe(202);
    });

    it("G2: a live run whose Inngest send fails is answered 500 and its row ends as failed", async () => {
        const { companyId, programId } = await setUp("Prospects send fails");
        mockSend.mockRejectedValueOnce(new Error("connect ECONNREFUSED inngest:8288"));
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const res = await post({ segmentId: programId, mode: "live" });
        errors.mockRestore();
        expect(res.status).toBe(500);

        const runs = await listRuns(programId);
        expect(runs).toHaveLength(1);
        const row = (await getRun(runs[0]!.id, companyId))!;
        expect(row.status).toBe("failed");
        expect(row.errorMessage).toBe(RUN_ERRORS.notQueued);
        expect(row.options.mode).toBe("live");

        // Nothing holds the segment: the retry goes through.
        mockSend.mockResolvedValueOnce(undefined);
        expect((await post({ segmentId: programId, mode: "live" })).status).toBe(202);
    });
});
