jest.mock("@launchstack/store/document-digests", () => ({
    ...jest.requireActual("@launchstack/store/document-digests"),
    DOCUMENT_DIGEST_FORMAT_VERSION: "doc-digest/2",
    getDigestsForVersions: jest.fn(),
}));
jest.mock("~/server/vantage/weekly-review-service", () => ({
    weeklyReviewEnabled: () => true,
    weeklyReviewDatabase: { transaction: jest.fn() },
}));
jest.mock("~/server/beta-apps", () => ({ betaAppsOn: async () => true }));
jest.mock("~/server/inngest/client", () => ({
    inngest: { createFunction: jest.fn(), send: jest.fn() },
}));
jest.mock("~/server/workspace-models/scope", () => ({
    withWorkspaceChatModels: async (_company: string, _feature: string, work: () => unknown) =>
        work(),
}));
jest.mock("~/server/vantage/document-digest-provider", () => ({
    resolveDocumentDigestProvider: () => jest.fn(),
}));
import { getDigestsForVersions } from "@launchstack/store/document-digests";
import {
    findBackgroundDigestCandidates,
    generateBackgroundDigest,
} from "~/server/vantage/document-digest-worker";
import { weeklyReviewDatabase } from "~/server/vantage/weekly-review-service";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

test("a format upgrade automatically discovers a legacy digest and generates the current format", async () => {
    const execute = jest.fn(async (sql: string, args: unknown[] = []) => {
        if (sql.startsWith("SELECT last_version_id")) return [{ last_version_id: "0" }];
        if (sql.startsWith("SELECT v.id")) return [{ id: "14" }];
        if (sql.includes("WITH page AS MATERIALIZED")) {
            // The legacy cache has format /1 and an exhausted body-only work row.
            expect(sql).toContain("ready.format_version='doc-digest/2'");
            expect(sql).toContain("jsonb_build_array");
            expect(sql).toContain("ready.input_title_hash");
            expect(sql).toContain("verified.content_hash=body.content_hash");
            return [
                {
                    company_id: "1",
                    id: "14",
                    content_hash: "a".repeat(64),
                    category: "Shared",
                    head_version: "14:14",
                },
            ];
        }
        if (sql.startsWith("INSERT INTO pdr_ai_v2_vantage_digest_work")) {
            expect(sql).toContain("d.title,d.category");
            expect(args[1]).toBe("a".repeat(64));
            return [{ lease_token: "token" }];
        }
        return [];
    });
    jest.mocked(weeklyReviewDatabase.transaction).mockImplementation(async work =>
        work(execute as WeeklyReviewQuery)
    );
    jest.mocked(getDigestsForVersions).mockResolvedValue(new Map([["14", {} as never]]));
    const candidates = await findBackgroundDigestCandidates({ companyId: "1" });
    expect(candidates).toHaveLength(1);
    expect(await generateBackgroundDigest(candidates[0]!)).toBe("ready");
    expect(getDigestsForVersions).toHaveBeenCalledWith(
        expect.objectContaining({
            versionIds: ["14"],
            expectedContentHash: "a".repeat(64),
            expectedCategory: "Shared",
            requireWorkspaceBeta: true,
        })
    );
});
