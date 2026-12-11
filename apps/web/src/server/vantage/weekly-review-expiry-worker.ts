import { inngest } from "~/server/inngest/client";
import { weeklyReviewServices } from "./weekly-review-service";

/**
 * A weekly review reserves its run in the web process that streams it. If that
 * process restarts mid-run, nothing in it comes back to fail the reservation, so
 * the worker sweeps: every overdue reservation fails as `dispatch_uncertain_expired`,
 * and model attempts that never settled are metered at an estimate.
 */
export function expireOverdueWeeklyReviews() {
    return weeklyReviewServices().repository.expireOverdueReservations();
}

export const vantageWeeklyReviewExpiryJob = inngest.createFunction(
    {
        id: "vantage-weekly-review-expiry",
        name: "Vantage weekly review expiry",
        retries: 0,
        concurrency: [{ limit: 1 }],
    },
    // Offset from the other Vantage crons (0, 1 and 3 past each five minutes).
    { cron: "2-59/5 * * * *" },
    async ({ step }) => step.run("expire-overdue-reservations", expireOverdueWeeklyReviews)
);
