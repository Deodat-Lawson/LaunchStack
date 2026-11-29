/**
 * Tests for ./misfire.ts, written against its header comment: a slot found
 * within the grace runs on time; a slot found later is missed and the job's
 * policy decides what happens.
 *
 * Instants are written in UTC ("2026-06-01 09:00"). Every decision is
 * compared whole: action, scheduled instant, trigger, missed slots, next run.
 */
import { describe, expect, it } from "vitest";

import type { MissedRunPolicy } from "../schema";
import { decideSlot, type SlotDecision } from "./misfire";
import { SLOT_COUNT_CAP, parseSchedule, type Schedule } from "./spec";

const MINUTE = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const FIVE_MINUTES = 5 * MINUTE;

const POLICIES: MissedRunPolicy[] = ["run_late", "catch_up_once", "skip"];

/** An instant written in UTC. Seconds are optional. */
function at(text: string): Date {
    const ms = Date.parse(`${text.replace(" ", "T")}Z`);
    if (Number.isNaN(ms)) throw new Error(`Bad instant literal "${text}"`);
    return new Date(ms);
}

function plus(date: Date, ms: number): Date {
    return new Date(date.getTime() + ms);
}

const hourly = parseSchedule({ kind: "interval", everySeconds: 3600 });
const dailyNine = parseSchedule({ kind: "cron", expression: "0 9 * * *" });
const onceAtNine = parseSchedule({ kind: "once", at: at("2026-06-01 09:00") });

interface Kind {
    kind: string;
    schedule: Schedule;
    slot: Date;
    /** The slot after `slot`. */
    following: Date | null;
}

const KINDS: Kind[] = [
    {
        kind: "an hourly interval",
        schedule: hourly,
        slot: at("2026-06-01 00:00"),
        following: at("2026-06-01 01:00"),
    },
    {
        kind: "a daily cron schedule",
        schedule: dailyNine,
        slot: at("2026-06-01 09:00"),
        following: at("2026-06-02 09:00"),
    },
    {
        kind: "a one-time job",
        schedule: onceAtNine,
        slot: at("2026-06-01 09:00"),
        following: null,
    },
];

describe("a slot found within the grace runs on time, whatever the policy", () => {
    const LATENESS: [label: string, lateBy: number][] = [
        ["exactly on the slot", 0],
        ["thirty seconds late", 30_000],
        ["one millisecond inside the grace", FIVE_MINUTES - 1],
        ["exactly at the end of the grace", FIVE_MINUTES],
    ];

    for (const { kind, schedule, slot, following } of KINDS) {
        for (const policy of POLICIES) {
            it.each(LATENESS)(`${kind}, ${policy}: found %s`, (_label, lateBy) => {
                const decision = decideSlot({
                    schedule,
                    slot,
                    now: plus(slot, lateBy),
                    policy,
                    graceMs: FIVE_MINUTES,
                });
                expect(decision).toStrictEqual({
                    action: "run",
                    scheduledInstant: slot,
                    trigger: "schedule",
                    missedSlots: 0,
                    nextRunAt: following,
                });
            });
        }
    }

    it("treats a grace of zero as 'exactly on the slot only'", () => {
        const slot = at("2026-06-01 00:00");
        for (const policy of POLICIES) {
            expect(
                decideSlot({ schedule: hourly, slot, now: slot, policy, graceMs: 0 })
            ).toStrictEqual({
                action: "run",
                scheduledInstant: slot,
                trigger: "schedule",
                missedSlots: 0,
                nextRunAt: at("2026-06-01 01:00"),
            });
        }
        expect(
            decideSlot({
                schedule: hourly,
                slot,
                now: plus(slot, 1),
                policy: "run_late",
                graceMs: 0,
            })
        ).toMatchObject({ action: "run", trigger: "catch_up" });
    });
});

describe("a slot found one millisecond past the grace is missed", () => {
    for (const { kind, schedule, slot, following } of KINDS) {
        const now = plus(slot, FIVE_MINUTES + 1);
        const input = { schedule, slot, now, graceMs: FIVE_MINUTES };

        it(`${kind}, run_late: runs it as a catch-up`, () => {
            expect(decideSlot({ ...input, policy: "run_late" })).toStrictEqual({
                action: "run",
                scheduledInstant: slot,
                trigger: "catch_up",
                missedSlots: 0,
                nextRunAt: following,
            });
        });

        it(`${kind}, catch_up_once: runs it as a catch-up that stands for nothing else`, () => {
            expect(decideSlot({ ...input, policy: "catch_up_once" })).toStrictEqual({
                action: "run",
                scheduledInstant: slot,
                trigger: "catch_up",
                missedSlots: 0,
                nextRunAt: following,
            });
        });

        it(`${kind}, skip: records it skipped, alone`, () => {
            expect(decideSlot({ ...input, policy: "skip" })).toStrictEqual({
                action: "skip",
                scheduledInstant: slot,
                missedSlots: 0,
                nextRunAt: following,
            });
        });
    }
});

describe("an hourly interval found 5 h 30 min late", () => {
    const slot = at("2026-06-01 00:00");
    const now = at("2026-06-01 05:30");
    const input = { schedule: hourly, slot, now, graceMs: FIVE_MINUTES };

    it("run_late runs the oldest slot; the next is the following slot, still in the past", () => {
        const decision = decideSlot({ ...input, policy: "run_late" });
        expect(decision).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-06-01 00:00"),
            trigger: "catch_up",
            missedSlots: 0,
            nextRunAt: at("2026-06-01 01:00"),
        });
        expect(decision.nextRunAt?.getTime()).toBeLessThan(now.getTime());
    });

    it("catch_up_once runs the slot five hours later, standing for the five before it", () => {
        const decision = decideSlot({ ...input, policy: "catch_up_once" });
        expect(decision).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-06-01 05:00"),
            trigger: "catch_up",
            missedSlots: 5,
            nextRunAt: at("2026-06-01 06:00"),
        });
        expect(decision.nextRunAt?.getTime()).toBeGreaterThan(now.getTime());
    });

    it("skip records the oldest slot for the stretch and resumes at the first slot not missed", () => {
        // Missed: 00:00 to 05:00, six slots. One entry at 00:00 records the other five.
        const decision = decideSlot({ ...input, policy: "skip" });
        expect(decision).toStrictEqual({
            action: "skip",
            scheduledInstant: at("2026-06-01 00:00"),
            missedSlots: 5,
            nextRunAt: at("2026-06-01 06:00"),
        });
        expect(decision.nextRunAt?.getTime()).toBeGreaterThanOrEqual(now.getTime() - FIVE_MINUTES);
    });
});

describe("a daily cron schedule found three days late", () => {
    const slot = at("2026-06-01 09:00");
    const now = at("2026-06-04 10:00");
    const input = { schedule: dailyNine, slot, now, graceMs: MINUTE };

    it("run_late runs the oldest slot and moves one slot on", () => {
        expect(decideSlot({ ...input, policy: "run_late" })).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-06-01 09:00"),
            trigger: "catch_up",
            missedSlots: 0,
            nextRunAt: at("2026-06-02 09:00"),
        });
    });

    it("catch_up_once runs the latest slot that has passed, standing for the three before", () => {
        expect(decideSlot({ ...input, policy: "catch_up_once" })).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-06-04 09:00"),
            trigger: "catch_up",
            missedSlots: 3,
            nextRunAt: at("2026-06-05 09:00"),
        });
    });

    it("skip records the oldest slot for all four and resumes tomorrow", () => {
        expect(decideSlot({ ...input, policy: "skip" })).toStrictEqual({
            action: "skip",
            scheduledInstant: at("2026-06-01 09:00"),
            missedSlots: 3,
            nextRunAt: at("2026-06-05 09:00"),
        });
    });
});

describe("a one-time job found two hours late", () => {
    const slot = at("2026-06-01 09:00");
    const now = at("2026-06-01 11:00");
    const input = { schedule: onceAtNine, slot, now, graceMs: FIVE_MINUTES };

    it.each(["run_late", "catch_up_once"] as const)(
        "%s runs it as a catch-up, with nothing after it",
        policy => {
            expect(decideSlot({ ...input, policy })).toStrictEqual({
                action: "run",
                scheduledInstant: at("2026-06-01 09:00"),
                trigger: "catch_up",
                missedSlots: 0,
                nextRunAt: null,
            });
        }
    );

    it("skip records it skipped, with nothing after it", () => {
        expect(decideSlot({ ...input, policy: "skip" })).toStrictEqual({
            action: "skip",
            scheduledInstant: at("2026-06-01 09:00"),
            missedSlots: 0,
            nextRunAt: null,
        });
    });
});

describe("run_late", () => {
    it("drains a backlog one run per slot, in order", () => {
        const now = at("2026-06-01 05:30");
        const ran: string[] = [];
        let slot: Date | null = at("2026-06-01 00:00");
        while (slot !== null && slot.getTime() <= now.getTime()) {
            const decision: SlotDecision = decideSlot({
                schedule: hourly,
                slot,
                now,
                policy: "run_late",
                graceMs: FIVE_MINUTES,
            });
            expect(decision).toMatchObject({ action: "run", trigger: "catch_up", missedSlots: 0 });
            ran.push(decision.scheduledInstant.toISOString());
            slot = decision.nextRunAt;
        }
        expect(ran).toEqual([
            "2026-06-01T00:00:00.000Z",
            "2026-06-01T01:00:00.000Z",
            "2026-06-01T02:00:00.000Z",
            "2026-06-01T03:00:00.000Z",
            "2026-06-01T04:00:00.000Z",
            "2026-06-01T05:00:00.000Z",
        ]);
        expect(slot).toEqual(at("2026-06-01 06:00"));
    });

    it("runs the last slot of a backlog on time once it is within the grace", () => {
        // 05:00 is two minutes old at 05:02: on time again.
        expect(
            decideSlot({
                schedule: hourly,
                slot: at("2026-06-01 05:00"),
                now: at("2026-06-01 05:02"),
                policy: "run_late",
                graceMs: FIVE_MINUTES,
            })
        ).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-06-01 05:00"),
            trigger: "schedule",
            missedSlots: 0,
            nextRunAt: at("2026-06-01 06:00"),
        });
    });
});

describe("catch_up_once", () => {
    it("runs the due slot itself when no later slot has passed", () => {
        expect(
            decideSlot({
                schedule: hourly,
                slot: at("2026-06-01 00:00"),
                now: at("2026-06-01 00:59:59.999"),
                policy: "catch_up_once",
                graceMs: FIVE_MINUTES,
            })
        ).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-06-01 00:00"),
            trigger: "catch_up",
            missedSlots: 0,
            nextRunAt: at("2026-06-01 01:00"),
        });
    });

    it("runs the most recent slot that has passed, even one still within the grace", () => {
        // At 05:02 the 05:00 slot is two minutes old: it has passed, and stands for 00:00-04:00.
        expect(
            decideSlot({
                schedule: hourly,
                slot: at("2026-06-01 00:00"),
                now: at("2026-06-01 05:02"),
                policy: "catch_up_once",
                graceMs: FIVE_MINUTES,
            })
        ).toMatchObject({
            action: "run",
            scheduledInstant: at("2026-06-01 05:00"),
            missedSlots: 5,
            nextRunAt: at("2026-06-01 06:00"),
        });
    });

    it("counts the earlier slots across a clock change as the schedule fires them", () => {
        // 30 2 * * * in New York: 7 March 07:30, 8 March 07:00 (the jump), 9 March 06:30 UTC.
        const night = parseSchedule({
            kind: "cron",
            expression: "30 2 * * *",
            timezone: "America/New_York",
        });
        expect(
            decideSlot({
                schedule: night,
                slot: at("2026-03-07 07:30"),
                now: at("2026-03-09 12:00"),
                policy: "catch_up_once",
                graceMs: MINUTE,
            })
        ).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-03-09 06:30"),
            trigger: "catch_up",
            missedSlots: 2,
            nextRunAt: at("2026-03-10 06:30"),
        });
    });

    it("reports a very long stretch of earlier slots as the counting cap", () => {
        const everyMinute = parseSchedule({ kind: "interval", everySeconds: 60 });
        const slot = at("2026-06-01 00:00");
        expect(30 * 24 * 60).toBeGreaterThan(SLOT_COUNT_CAP);
        expect(
            decideSlot({
                schedule: everyMinute,
                slot,
                now: plus(slot, 30 * DAY + 20_000),
                policy: "catch_up_once",
                graceMs: 5_000,
            })
        ).toStrictEqual({
            action: "run",
            scheduledInstant: plus(slot, 30 * DAY),
            trigger: "catch_up",
            missedSlots: SLOT_COUNT_CAP,
            nextRunAt: plus(slot, 30 * DAY + MINUTE),
        });
    });
});

describe("skip", () => {
    const slot = at("2026-06-01 00:00");

    it("resumes at an overdue slot that is still within the grace", () => {
        // At 05:02 the 05:00 slot is two minutes old: not missed. Missed: 00:00 to 04:00.
        const now = at("2026-06-01 05:02");
        const decision = decideSlot({
            schedule: hourly,
            slot,
            now,
            policy: "skip",
            graceMs: FIVE_MINUTES,
        });
        expect(decision).toStrictEqual({
            action: "skip",
            scheduledInstant: at("2026-06-01 00:00"),
            missedSlots: 4,
            nextRunAt: at("2026-06-01 05:00"),
        });

        // The slot it resumes at then runs on time.
        if (decision.nextRunAt === null) throw new Error("Expected a slot to resume at");
        expect(
            decideSlot({
                schedule: hourly,
                slot: decision.nextRunAt,
                now,
                policy: "skip",
                graceMs: FIVE_MINUTES,
            })
        ).toStrictEqual({
            action: "run",
            scheduledInstant: at("2026-06-01 05:00"),
            trigger: "schedule",
            missedSlots: 0,
            nextRunAt: at("2026-06-01 06:00"),
        });
    });

    it("resumes at a slot that is exactly the grace old", () => {
        expect(
            decideSlot({
                schedule: hourly,
                slot,
                now: at("2026-06-01 05:05"),
                policy: "skip",
                graceMs: FIVE_MINUTES,
            })
        ).toStrictEqual({
            action: "skip",
            scheduledInstant: at("2026-06-01 00:00"),
            missedSlots: 4,
            nextRunAt: at("2026-06-01 05:00"),
        });
    });

    it("counts a slot one millisecond older than the grace as missed too", () => {
        expect(
            decideSlot({
                schedule: hourly,
                slot,
                now: at("2026-06-01 05:05:00.001"),
                policy: "skip",
                graceMs: FIVE_MINUTES,
            })
        ).toStrictEqual({
            action: "skip",
            scheduledInstant: at("2026-06-01 00:00"),
            missedSlots: 5,
            nextRunAt: at("2026-06-01 06:00"),
        });
    });

    it("counts the missed slots across a clock change as the schedule fires them", () => {
        // 30 2 * * * in New York: 7 March 07:30, 8 March 07:00 (the jump), 9 March 06:30 UTC.
        const night = parseSchedule({
            kind: "cron",
            expression: "30 2 * * *",
            timezone: "America/New_York",
        });
        expect(
            decideSlot({
                schedule: night,
                slot: at("2026-03-07 07:30"),
                now: at("2026-03-09 12:00"),
                policy: "skip",
                graceMs: MINUTE,
            })
        ).toStrictEqual({
            action: "skip",
            scheduledInstant: at("2026-03-07 07:30"),
            missedSlots: 2,
            nextRunAt: at("2026-03-10 06:30"),
        });
    });

    it("never runs anything", () => {
        for (const { schedule, slot: due } of KINDS) {
            for (const lateBy of [FIVE_MINUTES + 1, HOUR, DAY, 40 * DAY]) {
                const decision = decideSlot({
                    schedule,
                    slot: due,
                    now: plus(due, lateBy),
                    policy: "skip",
                    graceMs: FIVE_MINUTES,
                });
                expect(decision.action).toBe("skip");
                expect(decision.scheduledInstant).toEqual(due);
            }
        }
    });
});

describe("a slot that is not due", () => {
    for (const { kind, schedule, slot } of KINDS) {
        it.each(POLICIES)(`${kind}, %s: throws RangeError`, policy => {
            expect(() =>
                decideSlot({
                    schedule,
                    slot,
                    now: plus(slot, -1),
                    policy,
                    graceMs: FIVE_MINUTES,
                })
            ).toThrow(RangeError);
            expect(() =>
                decideSlot({
                    schedule,
                    slot,
                    now: plus(slot, -DAY),
                    policy,
                    graceMs: FIVE_MINUTES,
                })
            ).toThrow(RangeError);
        });
    }
});

describe("purity", () => {
    it("leaves its input alone and answers the same every time", () => {
        for (const { schedule, slot } of KINDS) {
            for (const policy of POLICIES) {
                const now = plus(slot, 3 * DAY + 90 * MINUTE);
                const slotBefore = slot.getTime();
                const nowBefore = now.getTime();
                const input = { schedule, slot, now, policy, graceMs: FIVE_MINUTES };
                const first = decideSlot(input);
                const second = decideSlot(input);
                expect(second).toStrictEqual(first);
                expect(slot.getTime()).toBe(slotBefore);
                expect(now.getTime()).toBe(nowBefore);
            }
        }
    });
});

describe("lateness is judged at the moment the loop began working, when one is given", () => {
    const slot = at("2026-06-01 09:00");
    // Found ten minutes after its time, against a grace of five.
    const now = plus(slot, 10 * MINUTE);

    it("a slot that came due after the loop began working is on time, however long it waited", () => {
        for (const policy of POLICIES) {
            expect(
                decideSlot({
                    schedule: hourly,
                    slot,
                    now,
                    // The loop has been at work since two minutes before the slot.
                    lateAsOf: plus(slot, -2 * MINUTE),
                    policy,
                    graceMs: FIVE_MINUTES,
                })
            ).toEqual({
                action: "run",
                scheduledInstant: slot,
                trigger: "schedule",
                missedSlots: 0,
                nextRunAt: at("2026-06-01 10:00"),
            });
        }
    });

    it("a slot within the grace of that moment is on time; one past it is missed", () => {
        const within = decideSlot({
            schedule: hourly,
            slot,
            now,
            lateAsOf: plus(slot, FIVE_MINUTES),
            policy: "skip",
            graceMs: FIVE_MINUTES,
        });
        expect(within).toMatchObject({ action: "run", trigger: "schedule" });
        const past = decideSlot({
            schedule: hourly,
            slot,
            now,
            lateAsOf: plus(slot, FIVE_MINUTES + 1),
            policy: "skip",
            graceMs: FIVE_MINUTES,
        });
        expect(past).toMatchObject({ action: "skip", scheduledInstant: slot });
    });

    it("never judges later than now, and without the moment judges at now", () => {
        const base = {
            schedule: hourly,
            slot,
            now,
            policy: "skip" as const,
            graceMs: FIVE_MINUTES,
        };
        const plain = decideSlot(base);
        expect(plain).toMatchObject({ action: "skip" });
        expect(decideSlot({ ...base, lateAsOf: plus(now, HOUR) })).toEqual(plain);
        expect(decideSlot({ ...base, lateAsOf: now })).toEqual(plain);
    });

    it("skip resumes at the first slot not missed as of that moment, which may already be due", () => {
        // Every minute, found twelve minutes late; the loop began working
        // two minutes ago. Grace three minutes.
        const everyMinute = parseSchedule({ kind: "interval", everySeconds: 60 });
        const first = at("2026-06-01 09:00");
        const found = plus(first, 12 * MINUTE);
        const decision = decideSlot({
            schedule: everyMinute,
            slot: first,
            now: found,
            lateAsOf: plus(found, -2 * MINUTE),
            policy: "skip",
            graceMs: 3 * MINUTE,
        });
        // Judged at 09:10: slots before 09:07 are missed, 09:07 is not.
        expect(decision).toEqual({
            action: "skip",
            scheduledInstant: first,
            missedSlots: 6,
            nextRunAt: at("2026-06-01 09:07"),
        });
    });

    it("catch_up_once still runs the most recent slot that has passed by now", () => {
        const decision = decideSlot({
            schedule: hourly,
            slot,
            now: plus(slot, 3 * HOUR + 10 * MINUTE),
            lateAsOf: plus(slot, HOUR),
            policy: "catch_up_once",
            graceMs: FIVE_MINUTES,
        });
        expect(decision).toEqual({
            action: "run",
            scheduledInstant: at("2026-06-01 12:00"),
            trigger: "catch_up",
            missedSlots: 3,
            nextRunAt: at("2026-06-01 13:00"),
        });
    });

    it("still refuses a slot that is not due yet", () => {
        expect(() =>
            decideSlot({
                schedule: hourly,
                slot,
                now: plus(slot, -1),
                lateAsOf: plus(slot, -HOUR),
                policy: "skip",
                graceMs: FIVE_MINUTES,
            })
        ).toThrow(RangeError);
    });
});
