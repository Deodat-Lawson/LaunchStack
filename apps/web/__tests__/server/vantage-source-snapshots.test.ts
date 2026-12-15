import { assertBatchedSourceSnapshots, sourceHash } from "~/server/vantage/weekly-review-authority";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

const actor = {
    companyId: "1",
    userId: "owner",
    role: "OWNER",
    canRead: true,
    canMutate: true,
    documentScope: { kind: "everything" as const },
};
const source = {
    id: "12",
    version: "24",
    hash: sourceHash("original"),
    audience: "company",
    headVersion: "25:25",
    metadataHash: sourceHash("title and folder"),
    selectionCutoff: "2026-11-30T00:00:00.000Z",
    cutoffVersion: "24",
};
function queryWith(changes: Record<string, unknown> = {}) {
    return jest.fn(async (_text: string, _parameters?: unknown[]) => [
        {
            id: "12",
            version: "24",
            category: "",
            content_hash: source.hash,
            head_version: "25:25",
            metadata_hash: source.metadataHash,
            cutoff_version: source.cutoffVersion,
            company_readable: true,
            ...changes,
        },
    ]) as jest.MockedFunction<WeeklyReviewQuery>;
}

test("a historical selection retains its frozen current head and uses one query", async () => {
    const query = queryWith();
    await assertBatchedSourceSnapshots(query, actor, [source]);
    expect(query).toHaveBeenCalledTimes(1);
});
test.each([
    ["frozen audience change", { company_readable: false }],
    ["new document head after freeze", { head_version: "26:26" }],
    ["source edit after digest checkpoint", { content_hash: sourceHash("edited") }],
    ["title or category change", { metadata_hash: sourceHash("updated title or folder") }],
    ["new historical cutoff winner", { cutoff_version: "23" }],
])("blocks %s", async (_label, change) => {
    await expect(
        assertBatchedSourceSnapshots(queryWith(change), actor, [source])
    ).rejects.toMatchObject({ code: "topic_authority_revoked" });
});
test("an edit between digest checkpoint and provider checkpoint is rechecked", async () => {
    const query = queryWith();
    await assertBatchedSourceSnapshots(query, actor, [source]);
    query.mockImplementationOnce(queryWith({ content_hash: sourceHash("edited after digest") }));
    await expect(assertBatchedSourceSnapshots(query, actor, [source])).rejects.toMatchObject({
        code: "topic_authority_revoked",
    });
});

test("legacy snapshots fail closed and require regeneration", async () => {
    const legacy = { id: source.id, version: source.version, hash: source.hash };
    await expect(
        assertBatchedSourceSnapshots(
            queryWith({
                head_version: "26:26",
                company_readable: false,
            }),
            actor,
            [legacy]
        )
    ).rejects.toMatchObject({ code: "source_snapshot_regeneration_required", status: 409 });
});

test.each(["read", "decision", "dispatch", "activation", "recovery"] as const)(
    "legacy %s operations reject before acquiring permission or source data",
    async phase => {
        const { createWeeklyReviewAuthority } = await import(
            "~/server/vantage/weekly-review-authority"
        );
        const query: WeeklyReviewQuery = jest.fn(async () => []);
        const authority = createWeeklyReviewAuthority(
            { transaction: async work => work(query) },
            async () => actor
        );
        await expect(
            authority.assertCurrentWeeklyReviewAuthority(
                query,
                actor,
                [
                    {
                        kind: "document",
                        id: "12",
                        version: "24",
                        hash: source.hash,
                        purpose: "personal-star",
                    },
                ],
                phase
            )
        ).rejects.toMatchObject({ code: "source_snapshot_regeneration_required" });
        expect(query).not.toHaveBeenCalled();
    }
);
