import { TopicRankingDigestsPending } from "~/server/vantage/weekly-review-candidate-provider";
import { prepareTopicRankingContext } from "~/server/vantage/weekly-review-ranking-preparation";

jest.mock("node:timers/promises", () => ({
    setTimeout: (ms: number) => new Promise(resolve => setTimeout(resolve, ms)),
}));

const collect = jest.fn();
const enqueue = jest.fn();
const onMissing = jest.fn();

beforeEach(() => {
    jest.useFakeTimers({ now: 100_000 });
    collect.mockReset();
    enqueue.mockReset().mockResolvedValue(undefined);
    onMissing.mockReset();
});

afterEach(() => jest.useRealTimers());

test("waits outside discovery for missing ranking digests and reports the remaining count", async () => {
    const ready = { topicSeed: { documents: ["one"] } };
    collect
        .mockRejectedValueOnce(new TopicRankingDigestsPending(["1", "2"]))
        .mockRejectedValueOnce(new TopicRankingDigestsPending(["2"]))
        .mockResolvedValueOnce(ready);
    const pending = prepareTopicRankingContext(collect, enqueue, onMissing, 30_000);
    await jest.advanceTimersByTimeAsync(0);
    expect(onMissing.mock.calls).toEqual([[2]]);
    expect(enqueue.mock.calls).toEqual([[["1", "2"]]]);
    await jest.advanceTimersByTimeAsync(10_000);
    await expect(pending).resolves.toEqual({ context: ready, preparationDeadlineAt: 130_000 });
    expect(onMissing.mock.calls).toEqual([[2], [1]]);
    expect(collect.mock.calls).toEqual([[undefined], [130_000], [130_000]]);
    expect(enqueue).toHaveBeenCalledTimes(1);
});

test("at the cutoff ranks a cold pool with what is ready instead of failing", async () => {
    const ready = { topicSeed: { documents: [] } };
    collect.mockImplementation(
        async (_deadline?: number, options?: { allowPendingDigests?: true }) => {
            if (options?.allowPendingDigests) return ready;
            throw new TopicRankingDigestsPending(["1"]);
        }
    );
    enqueue.mockImplementation(() => new Promise(() => {}));
    const pending = prepareTopicRankingContext(collect, enqueue, onMissing, 10_000);
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(pending).resolves.toEqual({ context: ready, preparationDeadlineAt: 110_000 });
    // Half of the budget stays for the seed digests that share the same deadline.
    expect(collect.mock.calls).toEqual([[undefined], [110_000, { allowPendingDigests: true }]]);
    expect(onMissing).toHaveBeenCalledWith(1);
});

test("still fails when even the ready-only pass reports pending digests", async () => {
    collect.mockRejectedValue(new TopicRankingDigestsPending(["1"]));
    const pending = prepareTopicRankingContext(collect, enqueue, onMissing, 10_000, 2_000);
    const rejected = expect(pending).rejects.toThrow("topic_digest_failed:timeout");
    await jest.advanceTimersByTimeAsync(10_000);
    await rejected;
    expect(collect).toHaveBeenLastCalledWith(110_000, { allowPendingDigests: true });
});
