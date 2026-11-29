/**
 * The scheduler's clock: the database's.
 *
 * Every decision here compares a time on a row with "now": is this slot due,
 * is it late, has this run passed its deadline, may this dispatch be tried
 * again. The rows are shared by every process, so "now" has to be shared too.
 * A worker whose own clock ran ahead would otherwise take slots that have not
 * come round, skip them as missed, and time out runs still inside their
 * limit — all committed, and none of it undone when its clock was put right.
 * The database is the one clock every process can see, so that is the one
 * the service uses.
 *
 * Reading it on every use would cost a round trip each time. It is read now
 * and then (`ready`), and carried forward in between by a monotonic timer,
 * which a change to the host's wall clock does not move. Once the first
 * reading is in, the host's own wall clock decides nothing. It is still
 * watched for one thing: when it and the timer disagree about how long it has
 * been since the last reading (the host was suspended, or its clock was set),
 * the next `ready` reads the database again instead of trusting either.
 *
 * A reading is never ahead of the database. It is pinned to the moment its
 * answer arrived, so the service's clock can run behind the database's by the
 * time the answer took to come back, and never before it: nothing is taken
 * before its time, and no row is stamped in the database's future.
 */
import type { ClockPort, LoggerPort } from "@launchstack/runtime";

export interface DatabaseClockOptions {
    /** The database's current time, in epoch milliseconds. */
    readDatabaseTime: () => Promise<number>;
    /** A timer that only moves forward. Default: `performance.now`. */
    monotonicMs?: () => number;
    /** The host's wall clock, used before the first reading and to report how far off it is. */
    wallClockMs?: () => number;
    /** A reading older than this is taken again by `ready`. */
    maxAgeMs?: number;
    logger?: LoggerPort;
    /**
     * A host clock further than this from the database's is logged when a
     * reading first finds it so, and again only after the two have agreed.
     */
    warnAboveMs?: number;
    /**
     * When the host's clock and the timer disagree by more than this about
     * the time since the last reading, `ready` takes a new one, and does not
     * carry on from the old one if it cannot.
     */
    maxDisagreementMs?: number;
    /** How long `ready` waits for the database to answer before it goes by what it has. */
    readTimeoutMs?: number;
}

export interface DatabaseClock extends ClockPort {
    /**
     * Make sure a recent reading of the database's clock is in hand. Every
     * entry point of the service awaits this before it looks at the time.
     * When the database cannot be asked, or does not answer within
     * `readTimeoutMs`, it carries on with the reading it has — unless there
     * is none, or the one there is cannot be trusted (the host was suspended
     * or its clock set since): then it fails.
     */
    ready(): Promise<void>;
    /** Host wall clock minus database clock, in milliseconds; null before the first reading. */
    hostOffsetMs(): number | null;
}

const DEFAULT_MAX_AGE_MS = 30_000;
const DEFAULT_WARN_ABOVE_MS = 30_000;
const DEFAULT_MAX_DISAGREEMENT_MS = 1_000;
const DEFAULT_READ_TIMEOUT_MS = 5_000;

export function createDatabaseClock(options: DatabaseClockOptions): DatabaseClock {
    const monotonic = options.monotonicMs ?? (() => performance.now());
    const wall = options.wallClockMs ?? (() => Date.now());
    const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    const warnAboveMs = options.warnAboveMs ?? DEFAULT_WARN_ABOVE_MS;
    const maxDisagreementMs = options.maxDisagreementMs ?? DEFAULT_MAX_DISAGREEMENT_MS;
    const readTimeoutMs = options.readTimeoutMs ?? DEFAULT_READ_TIMEOUT_MS;

    /** The database's time, and the timer's and the host clock's readings when it arrived. */
    let anchor: { databaseMs: number; at: number; wallAt: number } | null = null;
    let offsetMs: number | null = null;
    let warned = false;
    let reading: Promise<void> | null = null;
    /** When "carrying on from its last reading" was last logged, on the timer. */
    let carriedOnLoggedAt: number | null = null;

    const current = (): number =>
        anchor === null ? wall() : anchor.databaseMs + (monotonic() - anchor.at);

    async function read(): Promise<void> {
        const databaseMs = await options.readDatabaseTime();
        const after = monotonic();
        if (!Number.isFinite(databaseMs)) {
            throw new Error("The database did not return its time");
        }
        // The database took its time somewhere before the answer arrived, so
        // pinning it to the arrival can only put this clock behind. Guessing
        // the middle of the round trip would put it ahead whenever most of
        // the wait was on the way out, as when the request queued for a free
        // connection.
        anchor = { databaseMs, at: after, wallAt: wall() };
        offsetMs = Math.round(wall() - current());
        const off = Math.abs(offsetMs) > warnAboveMs;
        if (off && !warned) {
            options.logger?.warn(
                { hostAheadMs: offsetMs },
                "this host's clock differs from the database's; the scheduler goes by the database's"
            );
        }
        warned = off;
    }

    /**
     * How far the host's clock and the timer disagree about the time since
     * the last reading. More than a moment, and the host was suspended (the
     * timer stood still) or its clock was set: the reading is not to be
     * carried forward.
     */
    const disagreement = (): number =>
        anchor === null ? 0 : Math.abs(wall() - anchor.wallAt - (monotonic() - anchor.at));
    const fresh = (): boolean =>
        anchor !== null &&
        monotonic() - anchor.at <= maxAgeMs &&
        disagreement() <= maxDisagreementMs;

    /** The reading under way, given at most `readTimeoutMs`; it goes on to land if it is late. */
    async function awaitReading(under: Promise<void>): Promise<void> {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
            await Promise.race([
                under,
                new Promise<never>((_, reject) => {
                    timer = setTimeout(
                        () =>
                            reject(
                                new Error(
                                    `The database did not answer for its time within ${readTimeoutMs} ms`
                                )
                            ),
                        readTimeoutMs
                    );
                }),
            ]);
        } finally {
            clearTimeout(timer);
        }
    }

    return {
        now: () => new Date(Math.round(current())),
        async ready() {
            if (fresh()) return;
            reading ??= read().finally(() => {
                reading = null;
            });
            try {
                await awaitReading(reading);
            } catch (error) {
                // A reading may have landed meanwhile.
                if (fresh()) return;
                const why = error instanceof Error ? error.message : String(error);
                // Without a reading there is nothing to go by.
                if (anchor === null) throw error;
                // Nor with one the host's own clock says is wrong by the time
                // it was away: carried forward, it would be behind by that.
                const off = disagreement();
                if (off > maxDisagreementMs) {
                    throw new Error(
                        `The database's clock could not be read, and the last reading cannot be carried forward: this host's clock and its timer disagree by ${Math.round(off)} ms about the time since it was taken (the host was suspended, or its clock was set). ${why}`,
                        { cause: error }
                    );
                }
                // An older reading, carried forward, is still the database's
                // time to within the timer's drift. Said once in a while, not
                // on every call while the database is away.
                const at = monotonic();
                if (carriedOnLoggedAt === null || at - carriedOnLoggedAt >= maxAgeMs) {
                    carriedOnLoggedAt = at;
                    options.logger?.warn(
                        { error: why },
                        "scheduler could not read the database's clock; carrying on from its last reading"
                    );
                }
            }
        },
        hostOffsetMs: () => offsetMs,
    };
}
