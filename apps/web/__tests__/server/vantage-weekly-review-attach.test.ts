/**
 * Durability review V2: a weekly-review request for a week that already has a run
 * follows that run (announcing its id first) instead of reserving and paying for a
 * second one; a dropped stream's retry with the same key does the same.
 */
import { createWeeklyReviewAuthority } from "~/server/vantage/weekly-review-authority";
import { createWeeklyReviewRepository } from "~/server/vantage/weekly-review-repository";
import { generateWeeklyReview } from "~/server/vantage/weekly-review-service";
import { WeeklyReviewConflict } from "~/server/vantage/weekly-review-types";

jest.mock("~/server/engine", () => ({ getEngine: jest.fn() }));
jest.mock("~/server/beta-apps", () => ({ requireBetaAppContext: jest.fn() }));
jest.mock("~/lib/models", () => ({ resolveConfiguredChatModel: jest.fn() }));
jest.mock("~/server/vantage/weekly-review-authority", () => ({
    createWeeklyReviewAuthority: jest.fn(),
}));
jest.mock("~/server/vantage/weekly-review-repository", () => ({
    createWeeklyReviewRepository: jest.fn(),
}));

const actor = { companyId: "1", userId: "owner" };
const args = { weekStart: "2026-11-09", key: "retry-key", expectedActiveId: null };
const accepted = { id: "run-a", report: { topics: [] } };

function setup(overrides: Record<string, unknown> = {}) {
    const collectWeeklyReviewContext = jest.fn(async () => ({
        topicSeed: { manifest: { configuration: { provider: "seeds" } } },
        sources: [],
        authorityEpoch: "1",
    }));
    const repository = {
        findByKey: jest.fn(async () => null),
        liveRun: jest.fn(async () => null),
        reserveTopic: jest.fn(),
        runState: jest.fn(async () => ({ status: "accepted", failure: null })),
        status: jest.fn(async () => ({ failureRecord: null })),
        get: jest.fn(async () => accepted),
        ...overrides,
    };
    jest.mocked(createWeeklyReviewRepository).mockReturnValue(repository as never);
    jest.mocked(createWeeklyReviewAuthority).mockReturnValue({
        collectWeeklyReviewContext,
    } as never);
    return { repository, collectWeeklyReviewContext };
}

let env: jest.ReplaceProperty<NodeJS.ProcessEnv>;
beforeEach(() => {
    jest.clearAllMocks();
    env = jest.replaceProperty(process, "env", {
        ...process.env,
        VANTAGE_WEEKLY_REVIEW_ENABLED: "true",
        VANTAGE_TOPIC_FIRST_PROVIDER: "seeds",
        VANTAGE_WEEKLY_REVIEW_TEST_PROVIDER: "true",
        // The scripted provider only runs against this disposable address.
        DATABASE_URL: "postgres://postgres:vantage_port_disposable@127.0.0.1:55439/vantage_port",
    });
});
afterEach(() => {
    env.restore();
    jest.useRealTimers();
});

it("follows the run its own key reserved after the stream dropped, without gathering again", async () => {
    jest.useFakeTimers({ doNotFake: ["Date"] });
    const { repository, collectWeeklyReviewContext } = setup({
        findByKey: jest.fn(async () => ({ id: "run-a", status: "reserved" })),
        runState: jest
            .fn()
            .mockResolvedValueOnce({ status: "reserved", failure: null })
            .mockResolvedValueOnce({ status: "accepted", failure: null }),
    });
    const events: string[] = [];
    const result = generateWeeklyReview(
        actor,
        args,
        stage => events.push("stage:" + stage),
        undefined,
        runId => events.push("run:" + runId)
    );
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(result).resolves.toBe(accepted);
    expect(events).toEqual(["run:run-a"]);
    expect(repository.runState).toHaveBeenCalledTimes(2);
    expect(collectWeeklyReviewContext).not.toHaveBeenCalled();
    expect(repository.reserveTopic).not.toHaveBeenCalled();
});

it("follows another key's live run for the week instead of reserving a second one", async () => {
    const { repository, collectWeeklyReviewContext } = setup({
        liveRun: jest.fn(async () => "run-a"),
    });
    const onRun = jest.fn();
    await expect(generateWeeklyReview(actor, args, undefined, undefined, onRun)).resolves.toBe(
        accepted
    );
    expect(onRun).toHaveBeenCalledWith("run-a");
    expect(repository.liveRun).toHaveBeenCalledWith(actor, args.weekStart);
    expect(collectWeeklyReviewContext).not.toHaveBeenCalled();
    expect(repository.reserveTopic).not.toHaveBeenCalled();
});

it("follows the winner when another key reserved the week while this request gathered", async () => {
    const { repository } = setup({
        reserveTopic: jest.fn(async () => {
            throw new WeeklyReviewConflict("review_in_progress", 409, "run-a");
        }),
    });
    const onRun = jest.fn();
    await expect(generateWeeklyReview(actor, args, undefined, undefined, onRun)).resolves.toBe(
        accepted
    );
    expect(repository.reserveTopic).toHaveBeenCalledTimes(1);
    expect(onRun).toHaveBeenCalledWith("run-a");
    expect(repository.get).toHaveBeenCalledWith(actor, "run-a");
});

it("reports the followed run's own failure", async () => {
    const failure = { code: "dispatch_uncertain_expired", stage: "prepare" };
    setup({
        findByKey: jest.fn(async () => ({ id: "run-a", status: "failed" })),
        runState: jest.fn(async () => ({ status: "failed", failure })),
        status: jest.fn(async () => ({ failureRecord: failure })),
    });
    const onFailure = jest.fn();
    await expect(generateWeeklyReview(actor, args, undefined, onFailure)).rejects.toMatchObject({
        code: "dispatch_uncertain_expired",
    });
    expect(onFailure).toHaveBeenCalledWith(failure);
});
