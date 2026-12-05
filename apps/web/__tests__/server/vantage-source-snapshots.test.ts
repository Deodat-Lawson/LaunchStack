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
    headVersion: "25",
};
function queryWith(changes: Record<string, unknown> = {}) {
    return jest.fn(async (_text: string, _parameters?: unknown[]) => [
        {
            id: "12",
            version: "24",
            category: "",
            content_hash: source.hash,
            head_version: "25",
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
    ["new document head after freeze", { head_version: "26" }],
    ["source edit after digest checkpoint", { content_hash: sourceHash("edited") }],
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

test("legacy snapshots cannot independently detect head or personal-source audience changes", async () => {
    const legacy = { id: source.id, version: source.version, hash: source.hash };
    await expect(
        assertBatchedSourceSnapshots(
            queryWith({
                head_version: "26",
                company_readable: false,
            }),
            actor,
            [legacy]
        )
    ).resolves.toBeUndefined();
    // Legacy dispatches therefore retain the company epoch guard and its triggers.
});
