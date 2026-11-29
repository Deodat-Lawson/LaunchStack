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
 * reading is in, the host's own wall clock decides nothing.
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
    /** A host clock further than this from the database's is logged, once per change. */
    warnAboveMs?: number;
}

export interface DatabaseClock extends ClockPort {
    /**
     * Make sure a recent reading of the database's clock is in hand. Every
     * entry point of the service awaits this before it looks at the time.
     * It fails only when there has never been a reading and the database
     * cannot be asked; with an older reading in hand it carries on with that.
     */
    ready(): Promise<void>;
    /** Host wall clock minus database clock, in milliseconds; null before the first reading. */
    hostOffsetMs(): number | null;
}

const DEFAULT_MAX_AGE_MS = 30_000;
const DEFAULT_WARN_ABOVE_MS = 30_000;

export function createDatabaseClock(options: DatabaseClockOptions): DatabaseClock {
    const monotonic = options.monotonicMs ?? (() => performance.now());
    const wall = options.wallClockMs ?? (() => Date.now());
    const maxAgeMs = options.maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    const warnAboveMs = options.warnAboveMs ?? DEFAULT_WARN_ABOVE_MS;

    let anchor: { databaseMs: number; at: number } | null = null;
    let offsetMs: number | null = null;
    let warned = false;
    let reading: Promise<void> | null = null;

    const current = (): number =>
        anchor === null ? wall() : anchor.databaseMs + (monotonic() - anchor.at);

    async function read(): Promise<void> {
        const before = monotonic();
        const databaseMs = await options.readDatabaseTime();
        const after = monotonic();
        if (!Number.isFinite(databaseMs)) {
            throw new Error("The database did not return its time");
        }
        // The reading was taken somewhere between the two; the middle is the
        // best guess, and it is never off by more than half the round trip.
        anchor = { databaseMs, at: before + (after - before) / 2 };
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

    return {
        now: () => new Date(Math.round(current())),
        async ready() {
            if (anchor !== null && monotonic() - anchor.at <= maxAgeMs) return;
            reading ??= read().finally(() => {
                reading = null;
            });
            try {
                await reading;
            } catch (error) {
                // An older reading, carried forward, is still the database's
                // time to within the timer's drift. Without one there is
                // nothing to go by.
                if (anchor === null) throw error;
                options.logger?.warn(
                    { error: error instanceof Error ? error.message : String(error) },
                    "scheduler could not read the database's clock; carrying on from its last reading"
                );
            }
        },
        hostOffsetMs: () => offsetMs,
    };
}
