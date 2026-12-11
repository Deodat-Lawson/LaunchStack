jest.mock("~/server/vantage/weekly-review-service", () => ({
    weeklyReviewEnabled: () => true,
    weeklyReviewDatabase: { transaction: jest.fn() },
}));
jest.mock("~/server/beta-apps", () => ({ betaAppsOn: jest.fn() }));
jest.mock("~/server/inngest/client", () => ({
    inngest: { createFunction: jest.fn(), send: jest.fn() },
}));
jest.mock("~/server/workspace-models/scope", () => ({ withWorkspaceChatModels: jest.fn() }));
jest.mock("~/server/vantage/document-digest-provider", () => ({
    resolveDocumentDigestProvider: jest.fn(),
}));
import {
    findBackgroundDigestCandidates,
    scanBackgroundDigestCandidates,
} from "~/server/vantage/document-digest-worker";
import { digestWorkMayClaimSql } from "~/server/vantage/document-digest-work";
import { weeklyReviewDatabase } from "~/server/vantage/weekly-review-service";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

test.each([256, 7, 0])(
    "a %s-version page advances independently of ready or exhausted digests",
    async count => {
        const calls: Array<{ sql: string; args: unknown[] }> = [];
        const execute = jest.fn(async (sql: string, args: unknown[] = []) => {
            calls.push({ sql, args });
            if (sql.startsWith("SELECT last_version_id")) return [{ last_version_id: "100" }];
            if (sql.startsWith("SELECT v.id"))
                return Array.from({ length: count }, (_, i) => ({ id: String(101 + i) }));
            return [];
        });
        jest.mocked(weeklyReviewDatabase.transaction).mockImplementation(async work =>
            work(execute as WeeklyReviewQuery)
        );
        expect(await findBackgroundDigestCandidates({ companyId: "1" })).toEqual([]);
        expect(
            calls.find(call => call.sql.startsWith("UPDATE pdr_ai_v2_vantage_digest_scan_cursors"))
                ?.args
        ).toEqual([JSON.stringify(["1", null]), count === 256 ? "356" : "0"]);
        const scan = calls.find(call => call.sql.includes("WITH page AS MATERIALIZED"))!;
        // Durability review V8: a page inspects 256 versions, not the 24 a run digests.
        expect(scan.args).toEqual(["1", null, 24, "100", null, 256]);
        expect(scan.sql.indexOf("LIMIT $6")).toBeLessThan(scan.sql.indexOf("CROSS JOIN LATERAL"));
        expect(scan.sql).toContain("ready.input_title_hash");
        expect(scan.sql).toContain(
            digestWorkMayClaimSql(
                "$5::bigint[] IS NOT NULL OR existing_work.next_attempt_at<=clock_timestamp()-interval '6 hours'"
            )
        );
    }
);

test("a targeted ranking batch can restart exhausted work without advancing the scheduled cursor", async () => {
    const execute = jest.fn(async (sql: string, _args?: unknown[]) =>
        sql.includes("WITH page AS MATERIALIZED")
            ? [
                  {
                      company_id: "1",
                      id: "13",
                      content_hash: "hash",
                      category: "Shared",
                      head_version: "13:13",
                  },
              ]
            : []
    );
    jest.mocked(weeklyReviewDatabase.transaction).mockImplementation(async work =>
        work(execute as WeeklyReviewQuery)
    );
    expect(
        await findBackgroundDigestCandidates({ companyId: "1", versionIds: ["13", "14"] })
    ).toEqual([
        {
            companyId: "1",
            versionId: "13",
            contentHash: "hash",
            category: "Shared",
            headVersion: "13:13",
            restartExhausted: true,
        },
    ]);
    expect(execute).toHaveBeenCalledWith(expect.stringContaining("WITH page AS MATERIALIZED"), [
        "1",
        null,
        24,
        "0",
        ["13", "14"],
        2,
    ]);
    expect(
        execute.mock.calls.some(call =>
            String(call[0]).includes("pdr_ai_v2_vantage_digest_scan_cursors")
        )
    ).toBe(false);
});

test("a full batch of digests resumes the cursor right after its last candidate", async () => {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const execute = jest.fn(async (sql: string, args: unknown[] = []) => {
        calls.push({ sql, args });
        if (sql.startsWith("SELECT last_version_id")) return [{ last_version_id: "100" }];
        if (sql.startsWith("SELECT v.id"))
            return Array.from({ length: 256 }, (_, i) => ({ id: String(101 + i) }));
        if (sql.includes("WITH page AS MATERIALIZED"))
            return Array.from({ length: 24 }, (_, i) => ({
                company_id: "1",
                id: String(101 + i * 2),
                content_hash: "hash",
                category: "Shared",
                head_version: "1:1",
                restart_exhausted: i === 0,
            }));
        return [];
    });
    jest.mocked(weeklyReviewDatabase.transaction).mockImplementation(async work =>
        work(execute as WeeklyReviewQuery)
    );
    const { candidates, wrapped } = await scanBackgroundDigestCandidates({ companyId: "1" });
    expect(wrapped).toBe(false);
    expect(candidates).toHaveLength(24);
    // Exhausted work the backstop picked up after its long cooldown is restarted on claim.
    expect(candidates[0]).toMatchObject({ versionId: "101", restartExhausted: true });
    expect(candidates[1]).not.toHaveProperty("restartExhausted");
    expect(
        calls.find(call => call.sql.startsWith("UPDATE pdr_ai_v2_vantage_digest_scan_cursors"))
            ?.args
    ).toEqual([JSON.stringify(["1", null]), "147"]);
});

test("a later page asks only for the digests the run still has room for", async () => {
    const calls: Array<{ sql: string; args: unknown[] }> = [];
    const execute = jest.fn(async (sql: string, args: unknown[] = []) => {
        calls.push({ sql, args });
        if (sql.startsWith("SELECT last_version_id")) return [{ last_version_id: "0" }];
        return [];
    });
    jest.mocked(weeklyReviewDatabase.transaction).mockImplementation(async work =>
        work(execute as WeeklyReviewQuery)
    );
    expect(await scanBackgroundDigestCandidates({}, 5)).toEqual({ candidates: [], wrapped: true });
    expect(calls.find(call => call.sql.includes("WITH page AS MATERIALIZED"))?.args[2]).toBe(5);
});
