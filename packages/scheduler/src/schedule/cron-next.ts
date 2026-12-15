/**
 * The next instant a cron expression fires in a time zone.
 *
 * Input:  parsed cron fields, an IANA zone, an instant.
 * Does:   finds the first instant strictly after it whose wall-clock time in
 *         that zone matches.
 * Output: epoch milliseconds, or null when the expression does not fire
 *         within the search horizon (CRON_HORIZON_MS), which is longer than
 *         the longest gap an expression that fires at all can have.
 *
 * Daylight-saving rules (the ones Vixie cron documents, made exact):
 *
 * - A schedule that allows every hour ("*\/15 * * * *", "0 * * * *") follows
 *   elapsed time. When clocks go forward the skipped wall-clock times simply
 *   do not occur; when they go back the repeated hour fires again, so the
 *   job keeps its real-time rhythm.
 * - A schedule tied to particular hours ("30 2 * * *") fires exactly once
 *   around a change. A time that falls in the skipped hour fires at the
 *   instant the clocks jump (02:30 becomes 03:00 that day, not "never"); a
 *   time in the repeated hour fires on its first occurrence only.
 *
 * The search walks the zone one constant-offset segment at a time. Inside a
 * segment, wall-clock time is the instant plus the offset, so matching is
 * plain arithmetic; the two rules above are applied at each boundary.
 */
import { CRON_HORIZON_MS, nextLocalMatch, type CronFields } from "./cron";
import { isFixedUtc, nextOffsetChange, offsetMs } from "./timezone";

/**
 * How far back a repeated wall-clock window can reach. Most changes are an
 * hour; a few are larger (Casey station moved three hours in 2020), and a
 * zone that crosses the date line moves a whole day. 26 hours covers them.
 */
const REPEAT_LOOKBACK_MS = 26 * 3_600_000;

export function nextCronOccurrence(
    fields: CronFields,
    timeZone: string,
    afterMs: number
): number | null {
    const horizon = afterMs + CRON_HORIZON_MS;
    if (isFixedUtc(timeZone)) {
        const match = nextLocalMatch(fields, afterMs);
        return match !== null && match <= horizon ? match : null;
    }

    const fireOnce = !fields.everyHour;
    /** Start of the segment being searched. */
    let base = afterMs;
    let offset = offsetMs(timeZone, base);
    /** Wall-clock times at or before this are excluded in the current segment. */
    let localFloor = afterMs + offset;

    if (fireOnce) {
        // `afterMs` may already sit in the second pass of a repeated hour.
        // Those wall-clock times fired on their first pass, so exclude them.
        const recent = nextOffsetChange(timeZone, afterMs - REPEAT_LOOKBACK_MS, afterMs);
        if (recent && recent.after < recent.before) {
            const repeatEnds = recent.at + recent.before;
            if (localFloor < repeatEnds - 1) localFloor = repeatEnds - 1;
        }
    }

    // Each pass either returns or crosses one offset change. The cap is far
    // above the number of changes any zone has within the horizon (two a
    // year at most, so under a hundred).
    for (let segment = 0; segment < 512; segment++) {
        const local = nextLocalMatch(fields, localFloor);
        if (local === null) return null;
        const candidate = local - offset;
        if (candidate > horizon) return null;

        const change = nextOffsetChange(timeZone, base, candidate);
        if (!change) return candidate;

        // The offset changes at or before the candidate, so the candidate was
        // computed with the wrong offset. Resolve the boundary, then search on.
        if (fireOnce && change.after > change.before) {
            // Clocks jump forward: [at + before, at + after) does not exist.
            // A match inside it fires at the jump.
            if (local < change.at + change.after) return change.at;
            localFloor = change.at + change.after - 1;
        } else if (fireOnce) {
            // Clocks fall back: [at + after, at + before) happens twice. The
            // first pass was searched above; skip the second.
            localFloor = change.at + change.before - 1;
        } else {
            // Follow elapsed time: whatever the wall clock reads from here on counts.
            localFloor = change.at + change.after - 1;
        }
        base = change.at;
        offset = change.after;
    }
    return null;
}
