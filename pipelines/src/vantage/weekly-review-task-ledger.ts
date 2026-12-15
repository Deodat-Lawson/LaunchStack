import { z } from "zod";

export const TASK_LEDGER_MAX_ENTRIES = 20;
export const TASK_LEDGER_MAX_BYTES = 2500;

export const WeeklyReviewTaskStatus = z.enum([
    "done",
    "accepted",
    "submitted",
    "in_progress",
    "blocked",
    "failed",
    "to_do",
]);

export const WeeklyReviewTaskLedger = z
    .object({
        asOf: z.string().datetime(),
        entries: z
            .array(
                z
                    .object({
                        taskId: z.string().uuid(),
                        briefId: z.string().uuid(),
                        status: WeeklyReviewTaskStatus,
                    })
                    .strict()
            )
            .max(TASK_LEDGER_MAX_ENTRIES),
        truncated: z.boolean(),
    })
    .strict();

export type WeeklyReviewTaskLedger = z.infer<typeof WeeklyReviewTaskLedger>;
