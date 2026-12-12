import { WorkflowError, type ChildOutcomeView } from "@launchstack/scheduler";
import { workflowContext } from "@launchstack/scheduler/testing";
import type { OrgProfile } from "@launchstack/pipelines/proposals";

const SHARED_SCOPE = { kind: "everything" } as const;
const mockResolveMember = jest.fn();
jest.mock("~/server/accelerators/access", () => ({
    ...jest.requireActual("~/server/accelerators/access"),
    resolveAcceleratorMember: (...args: unknown[]) => mockResolveMember(...args),
    companySharedScope: jest.fn(async () => SHARED_SCOPE),
}));
const mockProfile = jest.fn();
jest.mock("@launchstack/pipelines/proposals/db", () => ({
    loadOrgProfile: (...args: unknown[]) => mockProfile(...args),
}));
const mockCatalogue = jest.fn();
jest.mock("@launchstack/pipelines/accelerators/db", () => ({
    listCatalogue: (...args: unknown[]) => mockCatalogue(...args),
}));
const mockScoreBatch = jest.fn();
jest.mock("~/server/accelerators/run", () => ({
    ...jest.requireActual("~/server/accelerators/run"),
    scoreProgramBatch: (...args: unknown[]) => mockScoreBatch(...args),
}));
const mockRunGet = jest.fn();
jest.mock("~/server/scheduler", () => ({
    getScheduler: () => ({ runs: { get: (...args: unknown[]) => mockRunGet(...args) } }),
}));
const mockWarm = jest.fn();
jest.mock("~/server/accelerators/portfolio-evidence", () => ({
    warmProfileVector: (...args: unknown[]) => mockWarm(...args),
}));
const mockStructured = jest.fn();
jest.mock("~/server/proposals/ports", () => ({
    createProposalPorts: () => ({ structured: mockStructured }),
}));

import { AcceleratorAccessError } from "~/server/accelerators/access";
import { fitScoreWorkflow } from "~/server/accelerators/fit-workflow";

const profile = {
    evidence: [
        { n: 1, documentId: null, title: "What it does", page: null, quote: "x", url: null },
    ],
} as unknown as OrgProfile;
const ids = Array.from({ length: 23 }, (_, index) => `program-${String(index).padStart(2, "0")}`);

function context(programIds: string[] = ids) {
    return workflowContext({
        companyId: 9n,
        subapp: "accelerators",
        workflow: "fit-score",
        createdBy: "u1",
        input: { programIds },
    });
}
const task = (programIds: string[]) => ({
    id: "batch-1",
    title: "Programs 1 of 1",
    instructions: "Grade these Programs and save their fit results.",
    input: { programIds },
    skills: null,
});
function outcome(id: string, status: ChildOutcomeView["status"], result: unknown = null) {
    return { id, title: id, status, result, error: null } as ChildOutcomeView;
}

beforeEach(() => {
    jest.clearAllMocks();
    mockResolveMember.mockResolvedValue({});
    mockProfile.mockResolvedValue(profile);
    mockCatalogue.mockResolvedValue(ids.map(id => ({ program: { id }, contentHash: "h" })));
});

describe("plan", () => {
    it("gives each batch of up to ten sorted Programs its own child", async () => {
        const decision = await fitScoreWorkflow.plan!(context([...ids].reverse()));
        expect(decision.kind).toBe("delegate");
        if (decision.kind !== "delegate") return;
        expect(decision.tasks.map(item => item.id)).toEqual(["batch-1", "batch-2", "batch-3"]);
        expect(decision.tasks.map(item => item.input!.programIds)).toEqual([
            ids.slice(0, 10),
            ids.slice(10, 20),
            ids.slice(20),
        ]);
        expect(mockResolveMember).toHaveBeenCalledWith("u1", 9n, "documents.edit");
        expect(mockProfile).toHaveBeenCalledWith(9n, SHARED_SCOPE);
    });

    it("embeds the profile once for a run of several batches, before they start (A11)", async () => {
        await fitScoreWorkflow.plan!(context());
        expect(mockWarm).toHaveBeenCalledTimes(1);
        expect(mockWarm).toHaveBeenCalledWith(9n, profile, ids);
    });

    it("leaves a single batch to embed for itself", async () => {
        await fitScoreWorkflow.plan!(context(ids.slice(0, 10)));
        expect(mockWarm).not.toHaveBeenCalled();
    });

    it("declares a short queued expiry (A6)", () => {
        expect(fitScoreWorkflow.queuedExpiryMs).toBeLessThanOrEqual(30 * 60_000);
    });

    it("stops the run when its creator lost access, before reading anything", async () => {
        mockResolveMember.mockRejectedValue(new AcceleratorAccessError());
        await expect(fitScoreWorkflow.plan!(context())).rejects.toMatchObject({
            name: "WorkflowError",
            code: "access_revoked",
        });
        expect(mockProfile).not.toHaveBeenCalled();
    });

    it.each([null, { evidence: [] }])("stops the run without a citable profile", async missing => {
        mockProfile.mockResolvedValue(missing);
        await expect(fitScoreWorkflow.plan!(context())).rejects.toMatchObject({
            code: "profile_required",
        });
    });

    it("stops the run when a chosen Program left the catalogue", async () => {
        await expect(fitScoreWorkflow.plan!(context(["program-00", "gone"]))).rejects.toMatchObject(
            { code: "invalid_programs" }
        );
    });
});

describe("runChild", () => {
    it("grades and saves its own batch, re-checking the creator's access", async () => {
        mockScoreBatch.mockResolvedValue({ scored: ["program-00"], notAssessed: ["program-01"] });
        const result = await fitScoreWorkflow.runChild!(
            context(),
            task(["program-00", "program-01"])
        );
        expect(result).toEqual({ scored: ["program-00"], notAssessed: ["program-01"] });
        const [companyId, programIds, deps] = mockScoreBatch.mock.calls[0]!;
        expect([companyId, programIds]).toEqual([9n, ["program-00", "program-01"]]);
        expect(deps.ports.structured).toBe(mockStructured);
        await deps.assertAccess();
        expect(mockResolveMember).toHaveBeenCalledWith("u1", 9n, "documents.edit");
    });

    it("hands the batch the phase's signal, the run's start and a check that the run still waits", async () => {
        mockScoreBatch.mockResolvedValue({ scored: [], notAssessed: [] });
        const controller = new AbortController();
        const scheduledInstant = new Date("2026-12-01T10:00:00Z");
        await fitScoreWorkflow.runChild!(
            { ...context(), runId: 41, signal: controller.signal, scheduledInstant },
            task(["program-00"])
        );
        const [, , deps] = mockScoreBatch.mock.calls[0]!;
        expect(deps.signal).toBe(controller.signal);
        expect(deps.startedAt).toBe(scheduledInstant);

        mockRunGet.mockResolvedValueOnce({ status: "waiting_for_children" });
        await expect(deps.isLive()).resolves.toBe(true);
        expect(mockRunGet).toHaveBeenCalledWith(9n, 41);
        for (const ended of ["failed", "succeeded", "partial", "cancelled", "timed_out"]) {
            mockRunGet.mockResolvedValueOnce({ status: ended });
            await expect(deps.isLive()).resolves.toBe(false);
        }
        mockRunGet.mockResolvedValueOnce(null);
        await expect(deps.isLive()).resolves.toBe(false);
    });

    it("ends the child for good when access is lost mid-run", async () => {
        mockScoreBatch.mockRejectedValue(new AcceleratorAccessError());
        const failure = await fitScoreWorkflow.runChild!(context(), task(["program-00"])).catch(
            (error: unknown) => error
        );
        expect(failure).toBeInstanceOf(WorkflowError);
        expect(failure).toMatchObject({ code: "access_revoked", retryable: false });
    });

    it("lets an unexpected failure through, so the step is retried", async () => {
        const down = new Error("model endpoint down");
        mockScoreBatch.mockRejectedValue(down);
        await expect(fitScoreWorkflow.runChild!(context(), task(["program-00"]))).rejects.toBe(
            down
        );
    });
});

describe("synthesize", () => {
    it("counts scored, unassessed and unscored Programs across batches", async () => {
        const result = await fitScoreWorkflow.synthesize!(context(), [
            outcome("batch-1", "succeeded", { scored: ids.slice(0, 9), notAssessed: [ids[9]] }),
            outcome("batch-2", "succeeded", { scored: ids.slice(10, 20), notAssessed: [] }),
            outcome("batch-3", "failed"),
        ]);
        expect(result).toEqual({ scored: 19, notAssessed: 1, unscored: 3 });
    });

    it("fails the run when nothing was scored", async () => {
        await expect(
            fitScoreWorkflow.synthesize!(context(), [
                outcome("batch-1", "succeeded", { scored: [], notAssessed: ids.slice(0, 10) }),
                outcome("batch-2", "timed_out"),
            ])
        ).rejects.toMatchObject({ code: "nothing_scored" });
    });

    it("reads batches recorded before unavailable and removed were reported", async () => {
        const result = await fitScoreWorkflow.synthesize!(context(ids.slice(0, 10)), [
            outcome("batch-1", "succeeded", { scored: ids.slice(0, 10), notAssessed: [] }),
        ]);
        expect(result).toEqual({ scored: 10, notAssessed: 0, unscored: 0 });
    });

    it("counts Programs the provider could not answer, or that left the catalogue, as unscored", async () => {
        const result = await fitScoreWorkflow.synthesize!(context(ids.slice(0, 10)), [
            outcome("batch-1", "succeeded", {
                scored: ids.slice(0, 7),
                notAssessed: [ids[7]],
                unavailable: [ids[8]],
                removed: [ids[9]],
            }),
        ]);
        expect(result).toEqual({ scored: 7, notAssessed: 1, unscored: 2 });
    });

    it("ends a run the provider never answered as provider_unavailable, not nothing_scored", async () => {
        await expect(
            fitScoreWorkflow.synthesize!(context(), [
                outcome("batch-1", "succeeded", {
                    scored: [],
                    notAssessed: [],
                    unavailable: ids.slice(0, 10),
                    removed: [],
                }),
                outcome("batch-2", "succeeded", {
                    scored: [],
                    notAssessed: [],
                    unavailable: ids.slice(10, 20),
                    removed: [],
                }),
                outcome("batch-3", "failed"),
            ])
        ).rejects.toMatchObject({ code: "provider_unavailable", retryable: false });
    });

    it("keeps nothing_scored when the model answered but no answer was usable", async () => {
        await expect(
            fitScoreWorkflow.synthesize!(context(), [
                outcome("batch-1", "succeeded", {
                    scored: [],
                    notAssessed: ids.slice(0, 5),
                    unavailable: ids.slice(5, 10),
                    removed: [],
                }),
            ])
        ).rejects.toMatchObject({ code: "nothing_scored" });
    });

    it("fails the run when its creator lost access", async () => {
        mockResolveMember.mockRejectedValue(new AcceleratorAccessError());
        await expect(
            fitScoreWorkflow.synthesize!(context(), [
                outcome("batch-1", "succeeded", { scored: ids.slice(0, 10), notAssessed: [] }),
            ])
        ).rejects.toMatchObject({ code: "access_revoked" });
    });
});
