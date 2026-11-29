import { retryVantageContention } from "~/server/vantage/weekly-review-contention";
import { WeeklyReviewConflict } from "~/server/vantage/weekly-review-types";
import postgres from "postgres";

const timeout = () => Object.assign(new Error("statement timeout"), { code: "57014" });

test.each(["read_review", "act_task"] as const)(
    "%s starts a fresh transaction after a rolled-back statement timeout",
    async operation => {
        const transaction = jest.fn().mockRejectedValueOnce(timeout()).mockResolvedValue("committed");
        await expect(retryVantageContention(operation, transaction)).resolves.toBe("committed");
        expect(transaction).toHaveBeenCalledTimes(2);
    }
);

test("exhausts one scoped acquisition retry and signals a transient failure", async () => {
    const transaction = jest
        .fn()
        .mockRejectedValue(new WeeklyReviewConflict("retrieval_acquisition_timeout", 503));
    await expect(retryVantageContention("read_review", transaction)).rejects.toMatchObject({
        code: "review_temporarily_unavailable",
        status: 503,
    });
    expect(transaction).toHaveBeenCalledTimes(2);
});

test.each([
    new WeeklyReviewConflict("source_authority_changed", 403),
    new WeeklyReviewConflict("task_version_conflict", 409),
    Object.assign(new Error("commit outcome unknown"), { code: "ECONNRESET" }),
])("leaves a non-contention failure untouched without repeating the action", async error => {
    const transaction = jest.fn().mockRejectedValue(error);
    await expect(retryVantageContention("act_task", transaction)).rejects.toBe(error);
    expect(transaction).toHaveBeenCalledTimes(1);
});

const fixture = process.env.VANTAGE_ATTEMPT_PG_URL;
(fixture ? test : test.skip)("retries an aborted statement in disposable PostgreSQL", async () => {
    const { protocol, hostname, port, pathname, search } = new URL(fixture!);
    if (
        protocol !== "postgres:" ||
        hostname !== "127.0.0.1" ||
        port !== "55439" ||
        pathname !== "/vantage_followup_concurrency" ||
        search !== ""
    )
        throw new Error("Expected the dedicated disposable Vantage fixture");
    const sql = postgres(fixture!, { max: 1 });
    try {
        const attempt = jest
            .fn()
            .mockImplementationOnce(() =>
                sql.begin(async tx => {
                    await tx`SET LOCAL statement_timeout='20ms'`;
                    await tx`SELECT pg_sleep(0.1)`;
                })
            )
            .mockImplementation(() => sql.begin(async tx => (await tx`SELECT 1 AS result`)[0]));
        await expect(retryVantageContention("read_review", attempt)).resolves.toEqual({ result: 1 });
        expect(attempt).toHaveBeenCalledTimes(2);
    } finally {
        await sql.end();
    }
});
