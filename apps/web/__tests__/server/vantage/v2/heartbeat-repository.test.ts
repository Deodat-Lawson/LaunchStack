jest.mock("~/server/vantage/weekly-review-service", () => ({ weeklyReviewDatabase: {} }));
jest.mock("~/lib/require-workspace-context", () => ({
    resolveMemberContext: jest.fn(async () => ({ can: () => true })),
}));
jest.mock("~/server/beta-apps", () => ({ betaAppsOn: jest.fn(async () => true) }));
jest.mock("~/server/vantage/v2/enabled", () => ({ vantageV2Enabled: () => true }));
jest.mock("~/server/vantage/v2/settings", () => ({
    loadSettings: jest.fn(async () => ({ personaIds: ["agent"] })),
    eligiblePersonas: jest.fn(async () => [{ id: "agent" }]),
}));
jest.mock("~/server/vantage/v2/authority", () => ({
    assertVantageV2Authority: jest.fn(async () => ({})),
}));
jest.mock("~/server/vantage/v2/repository", () => ({ taskAAD: () => "aad" }));
jest.mock("@launchstack/store/crypto", () => ({ decryptSecret: (text: string) => text }));
import { createHeartbeatRepository } from "~/server/vantage/v2/heartbeat-repository";
import { assertVantageV2Authority } from "~/server/vantage/v2/authority";
import { eligiblePersonas, loadSettings } from "~/server/vantage/v2/settings";
import { WeeklyReviewConflict } from "~/server/vantage/weekly-review-types";
const identity = { companyId: "1", ownerId: "owner", personaId: "agent" };
test("ready work scopes owner and persona and sorts priority before age", async () => {
    const query: any = jest.fn(async (sql: string, args: any[]) => {
        if (sql.includes("r.week_start::text AS task_age")) {
            expect(args).toEqual(["1", "owner", "agent"]);
            expect(sql).toContain("t.reason IS NULL");
            expect(sql).toContain("p.approved_hash=p.hash");
            return [
                {
                    id: "low",
                    review_id: "review",
                    task_age: "2026-01-01",
                    ciphertext: JSON.stringify({ title: "Low", priority: "low" }),
                    status: "queued",
                },
                {
                    id: "high-new",
                    review_id: "review",
                    task_age: "2026-11-30",
                    ciphertext: JSON.stringify({ title: "New", priority: "high" }),
                    status: "queued",
                },
                {
                    id: "high-old",
                    review_id: "review",
                    task_age: "2026-11-23",
                    ciphertext: JSON.stringify({ title: "Old", priority: "high" }),
                    status: "queued",
                },
            ];
        }
        return [];
    });
    query.executor = {};
    const repo = createHeartbeatRepository({ transaction: async (fn: any) => fn(query) } as any);
    expect(await repo.readyTaskIds(identity)).toEqual(["high-old", "high-new", "low"]);
});
test("revoked work is withheld before decrypting payload", async () => {
    jest.mocked(assertVantageV2Authority).mockRejectedValueOnce(
        new WeeklyReviewConflict("source_access_denied", 403)
    );
    const query: any = jest.fn(async () => [
        { id: "denied", review_id: "review", ciphertext: "invalid JSON" },
    ]);
    query.executor = {};
    const repo = createHeartbeatRepository({ transaction: async (fn: any) => fn(query) } as any);
    expect(await repo.readyTaskIds(identity)).toEqual([]);
});

test.each([
    "deselected persona",
    "archived persona",
    "expired plan grant",
    "expired carryover grant",
])("the schedule withholds a repeatedly ineligible candidate (%s)", async reason => {
    const query: any = jest.fn(async (sql: string) => {
        if (sql.includes("SELECT DISTINCT")) {
            expect(sql).toContain(
                "t.status='queued' AND t.reason IS NULL AND t.next_dispatch_at<=clock_timestamp()"
            );
            return [{ company_id: "1", owner_id: "owner", assignee_id: "agent" }];
        }
        return [
            {
                id: "denied",
                review_id: "plan",
                origin_review_id: "origin",
                ciphertext: "unreadable",
            },
        ];
    });
    query.executor = {};
    const repo = createHeartbeatRepository({ transaction: async (fn: any) => fn(query) } as any);
    for (let tick = 0; tick < 2; tick++) {
        if (reason === "deselected persona")
            jest.mocked(loadSettings).mockResolvedValueOnce({ personaIds: [] } as any);
        if (reason === "archived persona") jest.mocked(eligiblePersonas).mockResolvedValueOnce([]);
        if (reason === "expired carryover grant")
            jest.mocked(assertVantageV2Authority).mockResolvedValueOnce({} as any);
        if (reason.startsWith("expired"))
            jest.mocked(assertVantageV2Authority).mockRejectedValueOnce(
                new WeeklyReviewConflict("source_access_denied", 403)
            );
        expect(await repo.readyAgents()).toEqual([]);
    }
    if (reason.startsWith("expired"))
        expect(assertVantageV2Authority).toHaveBeenCalledWith(
            query,
            { companyId: "1", userId: "owner" },
            reason === "expired plan grant" ? "plan" : "origin",
            "decision"
        );
});

test("outcomes follow actual completion time across plan weeks, with unknown historical times last", async () => {
    const rows = [
        {
            id: "new-week",
            task_age: "2026-12-01",
            outcome_epoch: "100.000001",
            status: "submitted",
        },
        {
            id: "old-week",
            task_age: "2026-11-01",
            outcome_epoch: "100.000002",
            status: "completed",
        },
        { id: "historical", task_age: "2026-12-02", outcome_epoch: null, status: "blocked" },
        ...["running-1", "running-2"].map(id => ({
            id,
            status: "running",
            lease_until: new Date(Date.now() + 60000),
            task_age: "2026-12-01",
        })),
    ].map(row => ({
        ...row,
        review_id: "review",
        ciphertext: JSON.stringify({ title: row.id, priority: "high" }),
    }));
    const query: any = jest.fn(async (sql: string) => (sql.includes("task_age") ? rows : []));
    query.executor = {};
    const repo = createHeartbeatRepository({ transaction: async (fn: any) => fn(query) } as any);
    const status = await repo.status(identity);
    expect(status.currentTasks.map(task => task.id)).toEqual(["running-1", "running-2"]);
    expect(status.currentTask).toEqual(status.currentTasks[0]);
    expect(status.recentOutcomes.map(task => task.id)).toEqual([
        "old-week",
        "new-week",
        "historical",
    ]);
});
