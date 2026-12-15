jest.mock("~/lib/models", () => ({ resolveConfiguredChatModel: jest.fn() }));
jest.mock("~/server/workspace-models/scope", () => ({ withWorkspaceChatModels: jest.fn() }));
jest.mock("~/server/vantage/weekly-review-service", () => ({
    weeklyReviewDatabase: { transaction: jest.fn() },
}));
jest.mock("~/server/vantage/v2/authority", () => ({ vantageV2BriefRepository: jest.fn() }));

import { randomUUID } from "node:crypto";
import { weeklyReviewDatabase } from "~/server/vantage/weekly-review-service";
import { vantageV2BriefRepository } from "~/server/vantage/v2/authority";
import { vantageV2RetryPolicy } from "~/server/vantage/v2/model-journal";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

it("forwards the execution context for each physical retry before settlement", async () => {
    const query = jest.fn(async () => []) as unknown as WeeklyReviewQuery;
    jest.mocked(weeklyReviewDatabase.transaction).mockImplementation(async work => work(query));
    const repository = {
        journalAcceptedAttempt: jest.fn(async () => "journal-id"),
        completeProviderAttempt: jest.fn(async () => {}),
    };
    jest.mocked(vantageV2BriefRepository).mockReturnValue(repository as never);
    const execution = {
        taskId: randomUUID(),
        claimToken: randomUUID(),
        attemptId: randomUUID(),
        turn: 2,
    };
    const authority = jest.fn(async () => {});
    const policy = vantageV2RetryPolicy({
        actor: { companyId: "1", userId: "owner" },
        reviewId: "review",
        stage: "task_execution",
        deadlineAt: Date.now() + 10000,
        assertAuthority: authority,
        execution,
    });
    for (const attempt of [1, 2]) {
        const settle = await policy.beforeAttempt({
            attempt,
            messageBytes: 100,
            reservedMaximumUsd: 0.05,
        });
        await settle({ statusClass: "success", httpStatus: 200 });
        expect(repository.journalAcceptedAttempt).toHaveBeenLastCalledWith(
            query,
            { companyId: "1", userId: "owner" },
            "review",
            {
                stage: "task_execution",
                attempt,
                messageBytes: 100,
                reservedMaximumUsd: 0.05,
                taskExecution: execution,
            }
        );
    }
    expect(authority).toHaveBeenCalledTimes(2);
    expect(repository.completeProviderAttempt).toHaveBeenCalledTimes(2);
});
