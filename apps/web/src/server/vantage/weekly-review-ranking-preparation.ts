import { setTimeout as sleep } from "node:timers/promises";
import { TopicRankingDigestsPending } from "./weekly-review-candidate-provider";
import { WeeklyReviewConflict } from "./weekly-review-types";

const POLL_MS = 5_000;
const REQUEUE_MS = 60_000;
const timedOut = () => new WeeklyReviewConflict("topic_digest_failed:timeout", 503);

/** Candidate discovery returns from its read transaction before we enqueue or wait. */
export async function prepareTopicRankingContext<T>(
    collect: (preparationDeadlineAt?: number) => Promise<T>,
    enqueue: (versionIds: readonly string[]) => Promise<void>,
    onMissing: (count: number) => void,
    limitMs: number
) {
    let preparationDeadlineAt: number | undefined;
    let wakeAgainAt = 0;
    let reported = 0;
    for (;;) {
        if (preparationDeadlineAt !== undefined && Date.now() >= preparationDeadlineAt)
            throw timedOut();
        try {
            return { context: await collect(preparationDeadlineAt), preparationDeadlineAt };
        } catch (error) {
            if (!(error instanceof TopicRankingDigestsPending)) throw error;
            preparationDeadlineAt ??= Date.now() + limitMs;
            const remaining = preparationDeadlineAt - Date.now();
            if (remaining <= 0) throw timedOut();
            if (reported !== error.versionIds.length) {
                reported = error.versionIds.length;
                onMissing(reported);
            }
            if (Date.now() >= wakeAgainAt) {
                wakeAgainAt = Date.now() + REQUEUE_MS;
                let timer: ReturnType<typeof setTimeout> | undefined;
                try {
                    await Promise.race([
                        enqueue(error.versionIds),
                        new Promise<never>((_, reject) => {
                            timer = setTimeout(() => reject(timedOut()), remaining);
                        }),
                    ]);
                } finally {
                    if (timer) clearTimeout(timer);
                }
            }
            await sleep(Math.max(0, Math.min(POLL_MS, preparationDeadlineAt - Date.now())));
        }
    }
}
