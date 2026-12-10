/**
 * Growth review — the post writer on the worker (MARKETING_EXECUTOR=worker) (G3).
 *
 * The real `marketingRunJob` handler, `attemptMarketingRun`, the run store and
 * the POST route against the reviewer's database. Inngest is faked at the
 * client: `createFunction` hands back the handler, `send` is a jest.fn.
 */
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
const mockSend = jest.fn();
jest.mock("~/server/inngest/client", () => ({
    inngest: {
        createFunction: (options: unknown, _trigger: unknown, handler: unknown) => ({
            options,
            handler,
        }),
        send: (...args: unknown[]) => mockSend(...args),
    },
}));
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: (_c: unknown, _u: unknown, fn: () => unknown) => fn(),
}));
const mockCtx = { companyId: 0n };
jest.mock("~/server/beta-apps", () => ({
    requireBetaAppContext: async () => ({
        success: true,
        data: { companyId: mockCtx.companyId, authUserId: "writer-1" },
    }),
}));
jest.mock("~/server/ai-usage/refusal", () => ({
    ...jest.requireActual<object>("~/server/ai-usage/refusal"),
    refuseAtAiAllowance: async () => null,
}));

import type * as NextServer from "next/server";
import {
    claimMarketingRun,
    createMarketingRun,
    getMarketingRun,
    listActiveMarketingRuns,
} from "@launchstack/pipelines/marketing/runs";

import { POST as POST_RUN } from "~/app/api/marketing-pipeline/runs/route";
import { marketingRunJob } from "~/server/inngest/functions/marketingRun";
import { STALE_MS, isStalled, resumeIfStalled } from "~/server/marketing/executor";

import { describeReviewDb, newCompany, openReviewDb, type ReviewDb } from "./reviewDb";

type Handler = (ctx: {
    event: { data: { runId: string; companyId: string } };
    step: { run: (id: string, fn: () => Promise<unknown>) => Promise<unknown> };
    attempt: number;
}) => Promise<{ runId: string; outcome: string }>;
const job = marketingRunJob as unknown as { options: { retries: number }; handler: Handler };

const input = { platform: "linkedin" as const, prompt: "Announce the new roast" };

describeReviewDb("Growth review: post writer on the worker", () => {
    jest.setTimeout(60_000);
    let h: ReviewDb;
    let companyId: bigint;
    const prevExecutor = process.env.MARKETING_EXECUTOR;

    beforeAll(async () => {
        h = openReviewDb();
        mockDb = h.db;
        companyId = await newCompany(h.db, "Post writer worker");
        mockCtx.companyId = companyId;
        process.env.MARKETING_EXECUTOR = "worker";
    });
    afterAll(async () => {
        if (prevExecutor === undefined) delete process.env.MARKETING_EXECUTOR;
        else process.env.MARKETING_EXECUTOR = prevExecutor;
        await h?.close();
    });
    beforeEach(() => {
        mockAfter.length = 0;
        mockSend.mockReset();
    });

    it("G3a: the retry of an attempt whose worker died is 'skipped', the job completes, the run is `running` forever", async () => {
        const run = await createMarketingRun({ companyId, userId: "writer-1", input });
        const event = { data: { runId: run.id, companyId: companyId.toString() } };

        // Attempt 0: the step claims the run (attemptMarketingRun's first
        // statement) and the worker is then replaced mid-pipeline.
        const t0 = new Date();
        expect(
            await claimMarketingRun(run.id, companyId, t0, new Date(t0.getTime() - STALE_MS))
        ).not.toBeNull();

        // Inngest retries the step a few seconds later (well inside STALE_MS).
        const ran: string[] = [];
        const step = {
            run: async (id: string, fn: () => Promise<unknown>) => {
                ran.push(id);
                return fn();
            },
        };
        const out = await job.handler({ event, step, attempt: 1 });
        expect(ran).toEqual(["attempt-1"]);
        // No throw: Inngest records the function as completed; onFailure never runs.
        expect(out).toEqual({ runId: run.id, outcome: "skipped" });

        const stored = (await getMarketingRun(run.id, companyId))!;
        expect(stored.status).toBe("running");
        expect(stored.attempts).toBe(1);

        // An hour later the row is plainly abandoned, and nothing picks it up:
        // the poll's resume is inline-only, and the worker job has finished.
        const anHourOn = new Date(Date.now() + 3_600_000);
        expect(isStalled(stored, anHourOn)).toBe(true);
        expect(resumeIfStalled(stored, anHourOn)).toBe(false);
        expect(mockAfter).toHaveLength(0);
        const active = await listActiveMarketingRuns(companyId, "writer-1");
        expect(active.map(r => r.id)).toContain(run.id);
    });

    it("G3b: POST answers 500 when the worker event cannot be sent, and leaves a queued run nothing will run", async () => {
        mockSend.mockRejectedValueOnce(new Error("connect ECONNREFUSED inngest:8288"));
        const before = (await listActiveMarketingRuns(companyId, "writer-1")).length;
        const errors = jest.spyOn(console, "error").mockImplementation(() => undefined);
        const res = await POST_RUN(
            new Request("http://localhost/api/marketing-pipeline/runs", {
                method: "POST",
                body: JSON.stringify(input),
                headers: { "content-type": "application/json" },
            })
        );
        errors.mockRestore();
        expect(res.status).toBe(500);
        expect(mockSend).toHaveBeenCalledTimes(1);

        const active = await listActiveMarketingRuns(companyId, "writer-1");
        expect(active).toHaveLength(before + 1);
        const orphan = active.find(r => r.status === "queued")!;
        expect(orphan).toBeDefined();
        expect(resumeIfStalled(orphan, new Date(Date.now() + 3_600_000))).toBe(false);
    });
});
