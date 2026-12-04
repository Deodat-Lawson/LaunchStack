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
