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
import { findBackgroundDigestCandidates } from "~/server/vantage/document-digest-worker";
import { weeklyReviewDatabase } from "~/server/vantage/weekly-review-service";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

test.each([24, 7, 0])(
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
        ).toEqual([JSON.stringify(["1", null]), count === 24 ? "124" : "0"]);
        const scan = calls.find(call => call.sql.includes("WITH page AS MATERIALIZED"))!;
        expect(scan.args).toEqual(["1", null, 24, "100"]);
        expect(scan.sql.indexOf("LIMIT $3")).toBeLessThan(scan.sql.indexOf("CROSS JOIN LATERAL"));
        expect(scan.sql).toContain("ready.input_title_hash");
    }
);
