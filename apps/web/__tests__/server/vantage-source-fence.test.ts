import { lockVantageSourceFences } from "~/server/vantage/weekly-review-source-fence";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

test("initializes historical fences and locks numeric IDs in writer order within the company", async () => {
    const query = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ document_id: "2" }, { document_id: "10" }]);
    await lockVantageSourceFences(query as WeeklyReviewQuery, ["10", "2", "10"], "7");
    expect(query.mock.calls[0]![1]).toEqual([["2", "10"], "7"]);
    expect(query.mock.calls[0]![0]).toContain("d.company_id=$2::bigint");
    expect(query.mock.calls[1]![0]).toContain("d.company_id=$2::bigint");
    expect(query.mock.calls[1]![0]).toContain("ORDER BY f.document_id FOR SHARE OF f");
});
test("a missing or foreign document cannot receive a usable read fence", async () => {
    const query = jest.fn().mockResolvedValue([]);
    await expect(
        lockVantageSourceFences(query as WeeklyReviewQuery, ["2"], "7")
    ).rejects.toMatchObject({ code: "source_access_denied", status: 403 });
});

test("folder writers take exclusive fences in the same numeric order before ACL writes", async () => {
    const query = jest
        .fn()
        .mockResolvedValueOnce([])
        .mockResolvedValueOnce([{ document_id: "2" }, { document_id: "10" }]);
    await lockVantageSourceFences(query as WeeklyReviewQuery, ["10", "2", "10"], "7", "update");
    expect(query.mock.calls[0]![1]).toEqual([["2", "10"], "7"]);
    expect(query.mock.calls[1]![0]).toContain("ORDER BY f.document_id FOR UPDATE OF f");
});
test("invalid document identifiers fail before queries", async () => {
    const query = jest.fn();
    await expect(
        lockVantageSourceFences(query as WeeklyReviewQuery, ["0"], "7")
    ).rejects.toMatchObject({ code: "source_access_denied" });
    expect(query).not.toHaveBeenCalled();
});
