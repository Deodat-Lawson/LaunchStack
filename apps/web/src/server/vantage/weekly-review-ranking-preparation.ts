import { setTimeout as sleep } from "node:timers/promises";
import { TopicRankingDigestsPending } from "./weekly-review-candidate-provider";
import { TOPIC_FIRST_LIMITS } from "./weekly-review-topic-types";
import { WeeklyReviewConflict } from "./weekly-review-types";

const POLL_MS = 5_000;
const REQUEUE_MS = 60_000;
const timedOut = () => new WeeklyReviewConflict("topic_digest_failed:timeout", 503);

export type TopicRankingCollectOptions = {
    /** Rank with the digests that are ready; missing ones keep their fallback positions. */
    allowPendingDigests?: true;
};

/**
 * Candidate discovery returns from its read transaction before we enqueue or wait.
 *
 * Waiting for ranking digests is best effort: it stops early enough to leave the
 * rest of the preparation budget (seed digests share the same deadline), and the
 * review then ranks with whatever is ready instead of failing.
 */
export async function prepareTopicRankingContext<T>(
    collect: (preparationDeadlineAt?: number, options?: TopicRankingCollectOptions) => Promise<T>,
    enqueue: (versionIds: readonly string[]) => Promise<void>,
    onMissing: (count: number) => void,
    limitMs: number,
    reserveMs = Math.min(TOPIC_FIRST_LIMITS.digestMs, Math.floor(limitMs / 2))
) {
    let preparationDeadlineAt: number | undefined;
    let waitUntil = Number.POSITIVE_INFINITY;
    let wakeAgainAt = 0;
    let reported = 0;
    const proceedWithReady = async (deadlineAt: number) => {
        if (Date.now() >= deadlineAt) throw timedOut();
        const context = await collect(deadlineAt, { allowPendingDigests: true }).catch(error => {
            if (error instanceof TopicRankingDigestsPending) throw timedOut();
            throw error;
        });
        return { context, preparationDeadlineAt: deadlineAt };
    };
    for (;;) {
        if (preparationDeadlineAt !== undefined && Date.now() >= waitUntil)
            return proceedWithReady(preparationDeadlineAt);
        try {
            return { context: await collect(preparationDeadlineAt), preparationDeadlineAt };
        } catch (error) {
            if (!(error instanceof TopicRankingDigestsPending)) throw error;
            if (preparationDeadlineAt === undefined) {
                preparationDeadlineAt = Date.now() + limitMs;
                waitUntil = preparationDeadlineAt - reserveMs;
            }
            const remaining = waitUntil - Date.now();
            if (remaining <= 0) return proceedWithReady(preparationDeadlineAt);
            if (reported !== error.versionIds.length) {
                reported = error.versionIds.length;
                onMissing(reported);
            }
            if (Date.now() >= wakeAgainAt) {
                wakeAgainAt = Date.now() + REQUEUE_MS;
                let timer: ReturnType<typeof setTimeout> | undefined;
                const enqueued = await Promise.race([
                    enqueue(error.versionIds).then(() => true),
                    new Promise<false>(resolve => {
                        timer = setTimeout(() => resolve(false), remaining);
                    }),
                ]).finally(() => {
                    if (timer) clearTimeout(timer);
                });
                if (!enqueued) return proceedWithReady(preparationDeadlineAt);
            }
            await sleep(Math.max(0, Math.min(POLL_MS, waitUntil - Date.now())));
        }
    }
}
