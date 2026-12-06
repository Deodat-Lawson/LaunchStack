/**
 * Starting a run: how many companies it finds is the member's choice (25,
 * 50 or 100), the credits a live run needs to start scale with it, and the
 * run looks for the segment's kinds (customers, for a segment the old form
 * stored as distributors, retailers and wholesalers). A worldwide segment
 * cannot run on the free place search, which only lists places a segment
 * names, and is refused before any run is created.
 */
import type { NextRequest } from "next/server";

import type {
    ProgramRecord,
    RunOptions,
    RunRecord,
} from "@launchstack/pipelines/distribution/types";

const mockGetProgram = jest.fn();
const mockCreateRun = jest.fn();
jest.mock("@launchstack/pipelines/distribution/db", () => ({
    getProgram: (...args: unknown[]) => mockGetProgram(...args),
    createRun: (...args: unknown[]) => mockCreateRun(...args),
    getRun: jest.fn(async () => null),
    listRuns: jest.fn(async () => []),
    listPartners: jest.fn(async () => []),
}));
jest.mock("~/lib/require-workspace-context", () => ({
    requireWorkspaceContext: jest.fn(async () => ({
        success: true,
        data: { companyId: 1n, authUserId: "u1", userPk: 1 },
    })),
}));
jest.mock("~/server/ai-usage/refusal", () => ({ refuseAtAiAllowance: jest.fn(async () => null) }));
jest.mock("~/lib/rate-limit-middleware", () => ({
    withRateLimit: (_request: unknown, _config: unknown, handler: () => unknown) => handler(),
}));
const mockHasTokens = jest.fn();
jest.mock("~/lib/credits", () => ({ hasTokens: (...args: unknown[]) => mockHasTokens(...args) }));
const mockMetering = jest.fn();
jest.mock("~/server/deployment", () => ({ isMeteringEnforced: () => mockMetering() }));
const mockFixture = jest.fn();
jest.mock("~/server/distribution/fixture-run", () => ({
    runFixtureDistribution: (...args: unknown[]) => mockFixture(...args),
}));
const mockSend = jest.fn();
jest.mock("~/server/inngest/client", () => ({
    inngest: { send: (...args: unknown[]) => mockSend(...args) },
}));
jest.mock("~/server/prospects/keyless-run", () => ({
    readProspectsExecutor: () => "worker",
    runKeylessProspects: jest.fn(),
}));
jest.mock("~/server/workspace-models/scope", () => ({
    loadWorkspaceChatModelsScope: jest.fn(async () => ({ source: "deployment", config: null })),
}));

import { POST } from "~/app/api/prospects/runs/route";

const program = (over: Partial<ProgramRecord> = {}): ProgramRecord => ({
    id: "prog-1",
    companyId: 1n,
    createdByUserId: "u1",
    name: "Shipping lines",
    offering: "Maritime risk intelligence",
    categories: ["shipping lines"],
    hsCodes: [],
    targetTerritories: [{ country: "NL" }],
    // What the New segment form stored until segments looked for customers.
    partnerKinds: ["distributor", "retailer", "wholesaler"],
    constraints: null,
    knownPartnerDomains: [],
    customerDomains: [],
    intent: "partners",
    status: "active",
    createdAt: new Date("2026-11-01T00:00:00Z"),
    updatedAt: null,
    ...over,
});

function post(body: Record<string, unknown>, locale?: string) {
    return POST(
        new Request("http://localhost/api/prospects/runs", {
            method: "POST",
            headers: {
                "content-type": "application/json",
                ...(locale ? { cookie: `ls-locale=${locale}.1` } : {}),
            },
            body: JSON.stringify(body),
        }) as unknown as NextRequest
    );
}

const createdOptions = () => (mockCreateRun.mock.calls[0]![0] as { options: RunOptions }).options;

beforeEach(() => {
    jest.clearAllMocks();
    mockGetProgram.mockResolvedValue(program());
    mockMetering.mockReturnValue(false);
    mockHasTokens.mockResolvedValue(true);
    mockCreateRun.mockImplementation(
        async ({ options }: { options: RunOptions }) =>
            ({
                id: "run-1",
                companyId: 1n,
                programId: "prog-1",
                userId: "u1",
                status: "queued",
                options,
                plan: null,
                summary: null,
                candidateOrgIds: null,
                creditsUsed: 0,
                errorMessage: null,
                createdAt: new Date("2026-11-29T10:00:00Z"),
                startedAt: null,
                completedAt: null,
            }) as RunRecord
    );
});

describe("POST /api/prospects/runs", () => {
    it("runs 25 companies by default, looking for customers", async () => {
        const response = await post({ segmentId: "prog-1", mode: "live" });
        expect(response.status).toBe(202);
        expect(createdOptions()).toEqual({
            mode: "live",
            maxCandidates: 25,
            partnerKinds: ["customer"],
        });
        expect(mockSend).toHaveBeenCalledTimes(1);
    });

    it("runs the size asked for, and a reseller program's own kinds", async () => {
        mockGetProgram.mockResolvedValue(program({ partnerKinds: ["distributor"] }));
        await post({ segmentId: "prog-1", mode: "live", size: 100 });
        expect(createdOptions()).toMatchObject({
            maxCandidates: 100,
            partnerKinds: ["distributor"],
        });
        const body = (await (
            await post({ segmentId: "prog-1", sample: true, size: 50 })
        ).json()) as {
            run: { caps: string };
        };
        expect(mockFixture).toHaveBeenCalledTimes(1);
        expect(body.run.caps).toBe("50 candidates · sample data");
    });

    it("needs credits in proportion to the size before a live run starts", async () => {
        mockMetering.mockReturnValue(true);
        mockHasTokens.mockResolvedValue(false);
        const response = await post({ segmentId: "prog-1", mode: "live", size: 100 });
        expect(response.status).toBe(402);
        expect(await response.json()).toMatchObject({
            code: "insufficient_credits",
            required: 12_000,
        });
        expect(mockHasTokens).toHaveBeenCalledWith(1n, 12_000);
        expect(mockCreateRun).not.toHaveBeenCalled();

        mockHasTokens.mockResolvedValue(true);
        await post({ segmentId: "prog-1", mode: "live", size: 50 });
        expect(mockHasTokens).toHaveBeenLastCalledWith(1n, 6_000);
    });

    it("refuses any other size, saying which sizes there are", async () => {
        for (const size of [30, 0, "50", 1000]) {
            const response = await post({ segmentId: "prog-1", size });
            expect(response.status).toBe(400);
            expect(await response.json()).toEqual({
                error: "Companies per run can be 25, 50 or 100.",
                field: "size",
            });
        }
        expect(mockCreateRun).not.toHaveBeenCalled();
    });

    it("refuses a worldwide segment on the free place search before creating a run", async () => {
        mockGetProgram.mockResolvedValue(program({ targetTerritories: [] }));
        // No model and no search provider here: auto picks keyless.
        for (const body of [{ segmentId: "prog-1" }, { segmentId: "prog-1", mode: "keyless" }]) {
            const response = await post(body);
            expect(response.status).toBe(409);
            expect(await response.json()).toEqual({
                error: "A worldwide segment needs a search provider: without one, a run can only search places you name. Add cities, states or countries under Where, or set up web search.",
                code: "worldwide_needs_search",
            });
        }
        const zh = await post({ segmentId: "prog-1" }, "zh-CN");
        expect(((await zh.json()) as { error: string }).error).toBe(
            "全球范围的细分需要配置搜索服务：未配置时，运行只能在你指定的地点中查找。请在“地点”中填写城市、州或国家，或配置网页搜索。"
        );
        expect(mockCreateRun).not.toHaveBeenCalled();
    });

    it("runs a worldwide segment live, where the planner picks the countries", async () => {
        mockGetProgram.mockResolvedValue(program({ targetTerritories: [] }));
        const response = await post({ segmentId: "prog-1", mode: "live" });
        expect(response.status).toBe(202);
        expect(mockCreateRun).toHaveBeenCalledTimes(1);
    });
});
