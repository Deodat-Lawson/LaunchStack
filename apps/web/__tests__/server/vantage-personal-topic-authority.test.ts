import { createWeeklyReviewAuthority } from "~/server/vantage/weekly-review-authority";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

const actor = {
    companyId: "5",
    userId: "owner",
    role: "member",
    canRead: true,
    canMutate: true,
    documentScope: { kind: "everything" as const },
};

function setup(found: string[] = ["2", "10"]) {
    const query = jest.fn(async (text: string, _parameters?: unknown[]) => {
        if (text.startsWith("SELECT id FROM")) return found.map(id => ({ id }));
        if (text.includes("SELECT f.document_id"))
            return found.map(document_id => ({ document_id }));
        if (text.includes("SELECT version FROM")) return [{ version: "1" }];
        if (text.includes("SELECT id,title,category"))
            return found.map(id => ({ id, title: "Source", category: "Documents" }));
        return [];
    });
    const loadActor = jest.fn(async () => actor);
    const authority = createWeeklyReviewAuthority(
        { transaction: work => work(query as WeeklyReviewQuery) },
        loadActor
    );
    return { query, loadActor, authority };
}

it("locks unique watched rows numerically inside the tenant before source fences and fresh authority", async () => {
    const { query, authority } = setup();
    const read = jest.fn(async () => "saved");
    await expect(authority.withReadableDocuments(actor, read, ["10", "2", "10"])).resolves.toBe(
        "saved"
    );
    const tuple = query.mock.calls.findIndex(([text]) => text.includes("FOR KEY SHARE"));
    const fence = query.mock.calls.findIndex(
        ([text]) => text.includes("vantage_source_fences") && text.includes("FOR SHARE")
    );
    const epoch = query.mock.calls.findIndex(
        ([text]) => text.includes("weekly_review_epochs") && text.includes("FOR SHARE")
    );
    expect(query.mock.calls[tuple]).toEqual([
        expect.stringContaining("company_id=$1::bigint"),
        ["5", ["2", "10"]],
    ]);
    expect(fence).toBeGreaterThan(tuple);
    expect(epoch).toBeGreaterThan(fence);
    expect(read).toHaveBeenCalledTimes(1);
});

it("accepts the largest PostgreSQL bigint without rounding it", async () => {
    const id = "9223372036854775807";
    const { authority } = setup([id]);
    const read = jest.fn(async () => "saved");
    await expect(authority.withReadableDocuments(actor, read, [id])).resolves.toBe("saved");
});

it.each([["99"], ["invalid"], ["9223372036854775808"], ["99999999999999999999999"]])(
    "returns the not-offered contract for an unavailable or invalid bigint watch ID %s",
    async id => {
        const { query, loadActor, authority } = setup([]);
        const read = jest.fn();
        await expect(authority.withReadableDocuments(actor, read, [id])).rejects.toMatchObject({
            code: "source_not_offered",
            status: 400,
        });
        expect(loadActor).not.toHaveBeenCalled();
        expect(read).not.toHaveBeenCalled();
        if (id !== "99")
            expect(query.mock.calls.some(([text]) => text.includes("FOR KEY SHARE"))).toBe(false);
    }
);
