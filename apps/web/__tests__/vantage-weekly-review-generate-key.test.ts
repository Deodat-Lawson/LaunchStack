/**
 * Durability review V2: Generate keeps one idempotency key per week in session
 * storage until the run ends, so pressing Generate again after a dropped stream
 * follows the same run instead of paying for another. The stream names the run first.
 */
import { weeklyReviewApi, readWeeklyReviewStream } from "~/app/employer/tools/vantage/api";

const week = "2026-11-09";
const ndjson = (...lines: unknown[]) =>
    new Response(lines.map(line => JSON.stringify(line) + "\n").join(""), {
        headers: { "Content-Type": "application/x-ndjson" },
    });
const runId = "0b6c1f7e-4a7b-4c55-9d8e-2a3f8f6c9e01";
const sentKeys = (fetchMock: jest.Mock) =>
    fetchMock.mock.calls.map(
        ([, init]) =>
            (init as RequestInit & { headers: Record<string, string> }).headers["Idempotency-Key"]
    );

// Node has fetch's Response and streams; the tab's session storage is a plain map here.
const stored = new Map<string, string>();
Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
        getItem: (key: string) => stored.get(key) ?? null,
        setItem: (key: string, value: string) => void stored.set(key, value),
        removeItem: (key: string) => void stored.delete(key),
    },
});

let fetchMock: jest.Mock;
beforeEach(() => {
    stored.clear();
    fetchMock = jest.fn();
    global.fetch = fetchMock;
});

test("the stream names its run before any stage", async () => {
    const seen: string[] = [];
    await readWeeklyReviewStream(
        ndjson(
            { type: "run", runId },
            { type: "stage", stage: "exploring" },
            { type: "result", result: { id: runId } }
        ),
        stage => seen.push("stage:" + stage),
        id => seen.push("run:" + id)
    );
    expect(seen).toEqual(["run:" + runId, "stage:exploring"]);
});

test("a dropped stream keeps the key, so Generate again follows the same run", async () => {
    // First press: the run is reserved, then the connection drops before any result.
    fetchMock.mockResolvedValueOnce(ndjson({ type: "run", runId }));
    await expect(
        weeklyReviewApi.generate({ weekStart: week, expectedActiveId: null })
    ).rejects.toThrow("review_unavailable");
    // Second press: same key, the server follows the run to its result.
    fetchMock.mockResolvedValueOnce(
        ndjson({ type: "run", runId }, { type: "result", result: { id: runId } })
    );
    await expect(
        weeklyReviewApi.generate({ weekStart: week, expectedActiveId: null })
    ).resolves.toEqual({ id: runId });
    const [first, second] = sentKeys(fetchMock);
    expect(first).toBeTruthy();
    expect(second).toBe(first);

    // The run ended, so the next Generate is a new request.
    fetchMock.mockResolvedValueOnce(ndjson({ type: "result", result: { id: "next" } }));
    await weeklyReviewApi.generate({ weekStart: week, expectedActiveId: null });
    expect(sentKeys(fetchMock)[2]).not.toBe(first);
});

test("a run that failed releases the key", async () => {
    fetchMock.mockResolvedValueOnce(
        ndjson(
            { type: "run", runId },
            { type: "error", error: "candidate_not_admitted", status: 409 }
        )
    );
    await expect(
        weeklyReviewApi.generate({ weekStart: week, expectedActiveId: null })
    ).rejects.toThrow("candidate_not_admitted");
    fetchMock.mockResolvedValueOnce(ndjson({ type: "result", result: { id: "next" } }));
    await weeklyReviewApi.generate({ weekStart: week, expectedActiveId: null });
    const [first, second] = sentKeys(fetchMock);
    expect(second).not.toBe(first);
});
