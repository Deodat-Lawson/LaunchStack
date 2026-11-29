import { describe, expect, it, vi } from "vitest";

import { createDatabaseClock } from "./clock";
import { silentLogger } from "./ports";

/** A database clock, a host wall clock and a monotonic timer, each moved by hand. */
function world(start: { database: string; host: string }) {
    const state = {
        database: Date.parse(start.database),
        host: Date.parse(start.host),
        monotonic: 1_000,
        reads: 0,
        failing: false,
    };
    return {
        state,
        /** Time passes everywhere at once. */
        pass(ms: number) {
            state.database += ms;
            state.host += ms;
            state.monotonic += ms;
        },
        options: {
            readDatabaseTime: async () => {
                state.reads += 1;
                if (state.failing) throw new Error("connection refused");
                return state.database;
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
