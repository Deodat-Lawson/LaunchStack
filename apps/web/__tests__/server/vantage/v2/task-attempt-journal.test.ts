import { randomUUID } from "node:crypto";
import { createWeeklyReviewRepository } from "~/server/vantage/weekly-review-repository";
import { weeklyReviewProviderAttempt } from "~/server/vantage/weekly-review-failure-record";
import type { WeeklyReviewQuery } from "~/server/vantage/weekly-review-types";

it("binds every accepted task call to its task, claim, execution attempt and turn", async () => {
    const query = jest.fn(async () => []) as unknown as jest.MockedFunction<WeeklyReviewQuery>;
    const repository = createWeeklyReviewRepository(
        { transaction: async work => work(query) },
        async () => {}
    );
    const taskExecution = {
        taskId: randomUUID(),
        claimToken: randomUUID(),
        attemptId: randomUUID(),
        turn: 2,
    };
    await repository.journalAcceptedAttempt(
        query,
        { companyId: "1", userId: "owner" },
        randomUUID(),
        {
            stage: "task_execution",
            attempt: 1,
            messageBytes: 2000,
            taskExecution,
        }
    );
    expect(query.mock.calls[0]?.[0]).toContain(
        "task_id,task_claim_token,task_attempt_id,task_turn"
    );
    expect(query.mock.calls[0]?.[1]?.slice(8)).toEqual([
        taskExecution.taskId,
        taskExecution.claimToken,
        taskExecution.attemptId,
        2,
    ]);
    await expect(
        repository.journalAcceptedAttempt(
            query,
            { companyId: "1", userId: "owner" },
            randomUUID(),
            {
                stage: "task_execution",
                attempt: 1,
                messageBytes: 2000,
            }
        )
    ).rejects.toThrow("invalid_provider_attempt");
    await expect(
        repository.journalAcceptedAttempt(
            query,
            { companyId: "1", userId: "owner" },
            randomUUID(),
            {
                stage: "task_execution",
                attempt: 1,
                messageBytes: 2000,
                taskExecution: { ...taskExecution, turn: 7 },
            }
        )
    ).rejects.toThrow("invalid_provider_attempt");
});

it("projects execution identity without disclosing the private claim token", () => {
    const taskId = randomUUID(),
        attemptId = randomUUID(),
        claimToken = randomUUID();
    const attempt = weeklyReviewProviderAttempt({
        id: randomUUID(),
        stage: "task_execution",
        attempt_ordinal: 1,
        task_id: taskId,
        task_claim_token: claimToken,
        task_attempt_id: attemptId,
        task_turn: 3,
    });
    expect(attempt.taskExecution).toEqual({ taskId, attemptId, turn: 3 });
    expect(JSON.stringify(attempt)).not.toContain(claimToken);
    expect(
        weeklyReviewProviderAttempt({ id: randomUUID(), stage: "task_execution" }).taskExecution
    ).toBeUndefined();
});
