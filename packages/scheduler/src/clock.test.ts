import { describe, expect, it, vi } from "vitest";

import { createDatabaseClock } from "./clock";
import { silentLogger } from "./ports";

const HOUR = 3_600_000;

/** A database clock, a host wall clock and a monotonic timer, each moved by hand. */
function world(start: { database: string; host: string }) {
    const state = {
        database: Date.parse(start.database),
        host: Date.parse(start.host),
        monotonic: 1_000,
        reads: 0,
        failing: false,
        /** How long a reading's request takes to get to the database, and its answer to get back. */
        outboundMs: 0,
        inboundMs: 0,
    };
    /** Time passes everywhere at once. */
    const pass = (ms: number) => {
        state.database += ms;
        state.host += ms;
        state.monotonic += ms;
    };
    return {
        state,
        pass,
        /**
         * The host is suspended for `ms`: the database's clock goes on, and so
         * does the host's (it is set right on waking), but the timer stood still.
         */
        suspend(ms: number) {
            state.database += ms;
            state.host += ms;
        },
        options: {
            readDatabaseTime: async () => {
                state.reads += 1;
                if (state.failing) throw new Error("connection refused");
                // The request is on its way (or waits for a free connection),
                // the database reads its clock, and the answer comes back.
                pass(state.outboundMs);
                const answer = state.database;
                pass(state.inboundMs);
                return answer;
            },
            monotonicMs: () => state.monotonic,
            wallClockMs: () => state.host,
        },
    };
}

describe("createDatabaseClock", () => {
    it("goes by the database's clock, whatever the host's says", async () => {
        // The host is eight hours ahead.
        const w = world({ database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T14:00:00.000Z" });
        const clock = createDatabaseClock(w.options);
        await clock.ready();
        expect(clock.now().toISOString()).toBe("2026-06-01T06:00:00.000Z");
        expect(clock.hostOffsetMs()).toBe(8 * 3_600_000);
        w.pass(90_000);
        expect(clock.now().toISOString()).toBe("2026-06-01T06:01:30.000Z");
    });

    it("is not moved by a change to the host's clock between readings", async () => {
        const w = world({ database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T06:00:00.000Z" });
        const clock = createDatabaseClock(w.options);
        await clock.ready();
        w.pass(10_000);
        // Someone sets the host's clock back an hour, then forward a day.
        w.state.host -= 3_600_000;
        expect(clock.now().toISOString()).toBe("2026-06-01T06:00:10.000Z");
        w.state.host += 86_400_000;
        expect(clock.now().toISOString()).toBe("2026-06-01T06:00:10.000Z");
    });

    it("reads the database again once its reading is old, and follows the database when it was corrected", async () => {
        const w = world({ database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T06:00:00.000Z" });
        const clock = createDatabaseClock({ ...w.options, maxAgeMs: 30_000 });
        await clock.ready();
        w.pass(20_000);
        await clock.ready();
        expect(w.state.reads).toBe(1);
        // The database's own clock is put back five seconds.
        w.state.database -= 5_000;
        w.pass(11_000);
        await clock.ready();
        expect(w.state.reads).toBe(2);
        expect(clock.now().toISOString()).toBe("2026-06-01T06:00:26.000Z");
    });

    it("shares one reading between callers that ask at once", async () => {
        const w = world({ database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T06:00:00.000Z" });
        const clock = createDatabaseClock(w.options);
        await Promise.all([clock.ready(), clock.ready(), clock.ready()]);
        expect(w.state.reads).toBe(1);
    });

    it("carries on from its last reading when the database cannot be asked, and fails when it never had one", async () => {
        const w = world({ database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T09:00:00.000Z" });
        const never = createDatabaseClock(w.options);
        w.state.failing = true;
        await expect(never.ready()).rejects.toThrow("connection refused");
        // Before any reading there is only the host's clock to answer with.
        expect(never.now().toISOString()).toBe("2026-06-01T09:00:00.000Z");

        w.state.failing = false;
        const clock = createDatabaseClock({ ...w.options, maxAgeMs: 30_000 });
        await clock.ready();
        w.state.failing = true;
        w.pass(60_000);
        await expect(clock.ready()).resolves.toBeUndefined();
        expect(clock.now().toISOString()).toBe("2026-06-01T06:01:00.000Z");
    });

    it("says once that the host's clock is off, and again only after it had been right", async () => {
        const w = world({ database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T06:20:00.000Z" });
        const warn = vi.fn();
        const clock = createDatabaseClock({
            ...w.options,
            maxAgeMs: 1_000,
            logger: { ...silentLogger, warn },
        });
        await clock.ready();
        w.pass(2_000);
        await clock.ready();
        expect(warn).toHaveBeenCalledTimes(1);
        expect(warn.mock.calls[0]![0]).toEqual({ hostAheadMs: 20 * 60_000 });
        // Put right, then wrong again.
        w.state.host = w.state.database;
        w.pass(2_000);
        await clock.ready();
        w.state.host += 5 * 60_000;
        w.pass(2_000);
        await clock.ready();
        expect(warn).toHaveBeenCalledTimes(2);
    });
});

describe("a reading whose answer was long in coming", () => {
    // The database read its clock somewhere between the request leaving and
    // the answer arriving, and the service cannot know where. Wherever it
    // was, the service's clock must not end up ahead of the database's: a
    // clock that is ahead takes slots before their time. The reading used to
    // be put at the middle of the wait, which is ahead by half of it whenever
    // the wait was on the way out, as when the request queued for a free
    // connection.
    it.each([
        ["at the very end, the request having waited for a free connection", 1_500, 0],
        ["at the very start, the answer being slow to come back", 0, 1_500],
        ["half way through", 750, 750],
        ["ten minutes after it was asked, the pool being stalled", 600_000, 5],
    ])(
        "is not ahead of the database, which read its clock %s",
        async (_when, outboundMs, inboundMs) => {
            const w = world({
                database: "2026-06-01T06:00:00.000Z",
                host: "2026-06-01T06:00:00.000Z",
            });
            Object.assign(w.state, { outboundMs, inboundMs });
            const clock = createDatabaseClock(w.options);
            await clock.ready();
            const behindTheDatabaseBy = () => w.state.database - clock.now().getTime();
            // Behind by no more than the answer took to come back, and never ahead.
            expect(behindTheDatabaseBy()).toBeGreaterThanOrEqual(0);
            expect(behindTheDatabaseBy()).toBeLessThanOrEqual(inboundMs);
            // And so it stays for as long as that reading is carried forward.
            w.pass(29_000);
            expect(behindTheDatabaseBy()).toBeGreaterThanOrEqual(0);
            expect(behindTheDatabaseBy()).toBeLessThanOrEqual(inboundMs);
        }
    );

    it("is not put ahead by a later reading that waited, either", async () => {
        const w = world({ database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T06:00:00.000Z" });
        const clock = createDatabaseClock({ ...w.options, maxAgeMs: 30_000 });
        await clock.ready();
        expect(clock.now().getTime()).toBe(w.state.database);
        // Half a minute on, the next reading queues three seconds for a connection.
        w.pass(31_000);
        w.state.outboundMs = 3_000;
        await clock.ready();
        expect(w.state.reads).toBe(2);
        expect(clock.now().getTime()).toBe(w.state.database);
    });
});

describe("when the host's clock and the timer disagree about how long it has been", () => {
    // Between readings the clock is carried forward on the timer. A timer
    // that stood still while the host was suspended carries it forward by
    // nothing, and the reading's age, judged on that same timer, says it is
    // fresh. The host's clock is what gives the suspension away.
    const start = { database: "2026-06-01T06:00:00.000Z", host: "2026-06-01T06:00:00.000Z" };

    it("reads the database again after the host was suspended: its clock went on an hour, the timer did not", async () => {
        const w = world(start);
        const clock = createDatabaseClock(w.options);
        await clock.ready();
        w.pass(5_000);
        w.suspend(HOUR);
        // Carried forward on the timer alone, the clock is the hour behind...
        expect(clock.now().toISOString()).toBe("2026-06-01T06:00:05.000Z");
        // ...until the next thing the service does, each of which begins with `ready`.
        await clock.ready();
        expect(w.state.reads).toBe(2);
        expect(clock.now().toISOString()).toBe("2026-06-01T07:00:05.000Z");
        // That reading settles it: from there the two agree again.
        w.pass(5_000);
        await clock.ready();
        expect(w.state.reads).toBe(2);
    });

    it("reads the database again when it is the timer that went on an hour and the host's clock that did not", async () => {
        const w = world(start);
        // A reading is good for two hours here, so that its age alone asks for nothing.
        const clock = createDatabaseClock({ ...w.options, maxAgeMs: 2 * HOUR });
        await clock.ready();
        w.state.database += HOUR;
        w.state.monotonic += HOUR;
        await clock.ready();
        expect(w.state.reads).toBe(2);
        expect(clock.now().toISOString()).toBe("2026-06-01T07:00:00.000Z");
    });

    it.each([
        ["back an hour", -HOUR],
        ["forward a day", 24 * HOUR],
    ])(
        "reads the database again when the host's clock is set %s, and goes on telling the database's time",
        async (_how, byMs) => {
            const w = world(start);
            const clock = createDatabaseClock(w.options);
            await clock.ready();
            w.pass(10_000);
            w.state.host += byMs;
            await clock.ready();
            expect(w.state.reads).toBe(2);
            expect(clock.now().toISOString()).toBe("2026-06-01T06:00:10.000Z");
            expect(clock.hostOffsetMs()).toBe(byMs);
        }
    );

    it("takes no new reading while the two agree to within a second, whichever is the faster, and takes one once they do not", async () => {
        for (const direction of [1, -1]) {
            const w = world(start);
            const clock = createDatabaseClock(w.options);
            await clock.ready();
            w.pass(20_000);
            await clock.ready();
            expect(w.state.reads).toBe(1);
            // The host's clock gains (or loses) a second over those twenty: near enough.
            w.state.host += direction * 1_000;
            await clock.ready();
            expect(w.state.reads).toBe(1);
            // One millisecond more is a disagreement.
            w.state.host += direction;
            await clock.ready();
            expect(w.state.reads).toBe(2);
        }
    });

    it("allows the disagreement it is told to allow", async () => {
        const w = world(start);
        const clock = createDatabaseClock({ ...w.options, maxDisagreementMs: 250 });
        await clock.ready();
        w.pass(20_000);
        w.state.host += 250;
        await clock.ready();
        expect(w.state.reads).toBe(1);
        w.state.host += 1;
        await clock.ready();
        expect(w.state.reads).toBe(2);
    });

    it("does not carry forward a reading the host's clock says is wrong when the new one fails: it fails, says why, and asks again the next time", async () => {
        const w = world(start);
        const warn = vi.fn();
        const clock = createDatabaseClock({ ...w.options, logger: { ...silentLogger, warn } });
        await clock.ready();
        w.pass(5_000);
        w.suspend(HOUR);
        w.state.failing = true;
        // Carried forward on the timer, the old reading would be an hour
        // behind the database: a deadline stamped by it would be an hour
        // early, and another worker would end the run at once.
        await expect(clock.ready()).rejects.toThrow(
            /the last reading cannot be carried forward: this host's clock and its timer disagree by 3600000 ms .*connection refused/
        );
        expect(w.state.reads).toBe(2);
        expect(warn).not.toHaveBeenCalled();

        // The two still disagree, so the next entry asks again, and is answered.
        w.state.failing = false;
        await clock.ready();
        expect(w.state.reads).toBe(3);
        expect(clock.now().toISOString()).toBe("2026-06-01T07:00:05.000Z");
    });

    it("carries on from an old reading the host's clock agrees with when the new one fails, and says so once in a while, not on every call", async () => {
        const w = world(start);
        const warn = vi.fn();
        const clock = createDatabaseClock({ ...w.options, logger: { ...silentLogger, warn } });
        await clock.ready();
        // Forty seconds on, host and timer agreeing: the reading is only old.
        w.pass(40_000);
        w.state.failing = true;
        for (let call = 0; call < 10; call++) {
            await expect(clock.ready()).resolves.toBeUndefined();
            w.pass(500);
        }
        expect(w.state.reads).toBe(11);
        // Once, not ten times: the database being away is said once a half minute.
        expect(warn.mock.calls).toEqual([
            [
                { error: "connection refused" },
                "scheduler could not read the database's clock; carrying on from its last reading",
            ],
        ]);
        w.pass(30_000);
        await clock.ready();
        expect(warn).toHaveBeenCalledTimes(2);
        // The old reading, carried forward on the timer.
        expect(clock.now().toISOString()).toBe("2026-06-01T06:01:15.000Z");
    });

    it("does not wait for ever for a reading that gets no answer: it goes by the reading it has, which the answer brings up to date when it comes", async () => {
        vi.useFakeTimers();
        try {
            const w = world(start);
            let answer: (databaseMs: number) => void = () => undefined;
            let reads = 0;
            const clock = createDatabaseClock({
                ...w.options,
                readTimeoutMs: 2_000,
                readDatabaseTime: () => {
                    reads += 1;
                    if (reads === 1) return Promise.resolve(w.state.database);
                    return new Promise<number>(resolve => {
                        answer = resolve;
                    });
                },
            });
            await clock.ready();
            w.pass(31_000);
            const waiting = clock.ready();
            await vi.advanceTimersByTimeAsync(2_000);
            // Not held up past its two seconds: it carried on from the old reading.
            await expect(waiting).resolves.toBeUndefined();
            expect(reads).toBe(2);
            // A second entry does not ask again while the first question is open.
            const again = clock.ready();
            await vi.advanceTimersByTimeAsync(2_000);
            await expect(again).resolves.toBeUndefined();
            expect(reads).toBe(2);
            // The late answer lands, and the clock goes by it.
            answer(w.state.database);
            await vi.advanceTimersByTimeAsync(0);
            await clock.ready();
            expect(reads).toBe(2);
        } finally {
            vi.useRealTimers();
        }
    });

    it("with no reading at all, a question that gets no answer fails after its time, and says so", async () => {
        vi.useFakeTimers();
        try {
            const w = world(start);
            const clock = createDatabaseClock({
                ...w.options,
                readTimeoutMs: 1_000,
                readDatabaseTime: () => new Promise<number>(() => undefined),
            });
            const first = clock.ready();
            const failed = expect(first).rejects.toThrow(
                "The database did not answer for its time within 1000 ms"
            );
            await vi.advanceTimersByTimeAsync(1_000);
            await failed;
        } finally {
            vi.useRealTimers();
        }
    });

    it("shares one reading between everything that enters while its answer is on the way", async () => {
        const w = world(start);
        // The database's answer is held back until the test lets it go.
        let reads = 0;
        let answer: (databaseMs: number) => void = () => undefined;
        const clock = createDatabaseClock({
            ...w.options,
            readDatabaseTime: () => {
                reads += 1;
                return new Promise<number>(resolve => {
                    answer = resolve;
                });
            },
        });
        const atStartup = [clock.ready(), clock.ready(), clock.ready()];
        expect(reads).toBe(1);
        answer(w.state.database);
        await Promise.all(atStartup);

        // The host is suspended, and on waking three things enter at once.
        w.pass(5_000);
        w.suspend(HOUR);
        const onWaking = [clock.ready(), clock.ready(), clock.ready()];
        expect(reads).toBe(2);
        // A fourth comes while the answer is still on its way.
        onWaking.push(clock.ready());
        expect(reads).toBe(2);
        answer(w.state.database);
        await Promise.all(onWaking);
        expect(clock.now().toISOString()).toBe("2026-06-01T07:00:05.000Z");
        // With the answer in, nothing asks again.
        await clock.ready();
        expect(reads).toBe(2);
    });
});
