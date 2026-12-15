/**
 * Operations landing on a job while its run is under way: every placement,
 * not a chosen few.
 *
 * A job has few states and a run has few stages, but what a subapp or an
 * operator can do to them — pause, resume, save the schedule again, save a new
 * one, save one of another kind, save the input, archive, run now for the
 * job's slot, run now for this moment, cancel — can arrive at any stage and in
 * any order. The rules that must hold afterwards are short:
 *
 * - nothing is left alive: no run queued, running or waiting, no child task
 *   pending or running, no dispatch still to send;
 * - a slot has one run;
 * - a one-time job is never left active or paused with no next slot (it is
 *   completed once the run in its slot has ended), nor active with a slot
 *   long overdue;
 * - a completed job has no next slot, and a finished run in the slot it was
 *   for;
 * - a recurring job is never completed, never active with no next slot, and
 *   never active with a slot long overdue.
 *
 * So this suite does not pick cases. It places operations on the five stages
 * of a run (armed, queued, running, waiting for children, ended) in every
 * way, carries every run to its end, lets five days of scheduler and
 * reconciler passes go by, and checks the end state against the rules.
 *
 * How much it tries is set by `SCHEDULER_SWEEP`, because the whole of it
 * takes about a quarter of an hour:
 *
 * - unset (every test run): each single operation at each stage, on a
 *   one-time and on an hourly job, and on the one-time job every two of the
 *   six operations that arm, disarm, start or stop something. 640 sequences,
 *   about half a minute.
 * - `pairs`: also every two of all ten operations, on both jobs. 3,000 more.
 * - `full`: also the pairs without a scheduler pass between stages, both
 *   jobs under the `skip` policy, and every three of the six operations on
 *   the one-time job, with and without passes. About 24,000 more.
 *
 * Run `pairs` or `full` after changing anything in jobs.ts, runs.ts or
 * tick.ts that decides when a job is armed, disarmed or completed.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { builtinWorkflows } from "../src/builtin";
import type { ScheduleSpec } from "../src/schedule";
import type { MissedRunPolicy } from "../src/schema";
import { createScheduler, type Scheduler } from "../src/service";
import { recordingPublisher } from "../src/testing";
import { createWorkflowRegistry } from "../src/workflow";

import { TEST_DATABASE_URL, openTestContext, type TestContext } from "./helpers";

const STAGES = ["armed", "queued", "running", "waiting", "ended"] as const;
const OPS = [
    "pause",
    "resume",
    "save the same schedule",
    "save a new schedule",
    "save the input",
    "save another kind of schedule",
    "archive",
    "run now for the slot",
    "run now",
    "cancel",
] as const;
/** The six that change whether a job is armed or a run alive, for the triples. */
const CORE_OPS = [
    "pause",
    "resume",
    "save the same schedule",
    "save a new schedule",
    "run now for the slot",
    "cancel",
] as const satisfies readonly Op[];

type Op = (typeof OPS)[number];
interface Placement {
    stage: number;
    op: Op;
}

const START = "2026-06-01T12:00:00.000Z";
/** The job's first slot, one minute after it is created. */
const SLOT = new Date("2026-06-01T12:01:00.000Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const LIVE = ["queued", "running", "waiting_for_children"];

interface Variant {
    label: string;
    schedule: ScheduleSpec;
    /** A different schedule of the same kind. */
    different(now: Date): ScheduleSpec;
    /** A schedule of the other kind: a one-time job made recurring, or the reverse. */
    otherKind(now: Date): ScheduleSpec;
    missedRunPolicy?: MissedRunPolicy;
}

const ONE_TIME: Variant = {
    label: "a one-time job",
    schedule: { kind: "once", at: SLOT },
    different: now => ({ kind: "once", at: new Date(now.getTime() + HOUR) }),
    otherKind: () => ({ kind: "interval", everySeconds: 3600 }),
};
const HOURLY: Variant = {
    label: "an hourly job",
    schedule: { kind: "interval", everySeconds: 3600, startAt: SLOT },
    different: () => ({ kind: "cron", expression: "*/30 * * * *", timezone: "Europe/London" }),
    otherKind: now => ({ kind: "once", at: new Date(now.getTime() + HOUR / 2) }),
};

/** Every way to place `count` operations on the stages, in stage order; order within a stage matters. */
function* placements(ops: readonly Op[], count: number): Generator<Placement[]> {
    const places: Placement[] = [];
    for (let stage = 0; stage < STAGES.length; stage++) {
        for (const op of ops) places.push({ stage, op });
    }
    function* extend(prefix: Placement[]): Generator<Placement[]> {
        if (prefix.length === count) {
            yield prefix;
            return;
        }
        const last = prefix[prefix.length - 1];
        for (const place of places) {
            if (last && place.stage < last.stage) continue;
            yield* extend([...prefix, place]);
        }
    }
    yield* extend([]);
}

const describeSequence = (sequence: Placement[]) =>
    sequence.map(place => `${place.op} (${STAGES[place.stage]})`).join(" → ");

describe.skipIf(!TEST_DATABASE_URL)(
    "operations during a run, every placement (integration)",
    () => {
        let ctx: TestContext;
        let token = 0;
        /** Sequences played by every test of this run, for the line printed at the end. */
        let playedInAll = 0;

        beforeAll(async () => {
            ctx = await openTestContext("lifecycle-sweep", { now: START });
        });
        afterAll(async () => {
            await ctx?.close();
            // Evidence of how much was tried: the number is quoted elsewhere.
            console.log(
                `lifecycle sweep (${process.env.SCHEDULER_SWEEP ?? "default"}): ${playedInAll} sequences played`
            );
        });

        /** Carry one run from queued to its end, as the Inngest functions would. */
        async function carryOut(scheduler: Scheduler, runId: number): Promise<void> {
            const claimToken = `sweep-${++token}`;
            const claim = await scheduler.executor.claim({ runId, claimToken });
            if (claim.state !== "claimed") return;
            const plan = await scheduler.executor.plan({ runId, claimToken });
            if (plan.state !== "delegated") return;
            await runChildren(scheduler, plan.children, claimToken);
            await scheduler.executor.finish({ runId, claimToken });
        }

        async function runChildren(
            scheduler: Scheduler,
            children: Array<{ taskId: number }>,
            claimToken: string
        ): Promise<void> {
            for (const child of children) {
                const childToken = `${claimToken}-child-${child.taskId}`;
                const claimed = await scheduler.executor.claimChild({
                    taskId: child.taskId,
                    claimToken: childToken,
                });
                if (claimed.state === "claimed") {
                    await scheduler.executor.executeChild({
                        taskId: child.taskId,
                        claimToken: childToken,
                    });
                }
            }
        }

        interface Manner {
            /**
             * Run a scheduler pass after each stage's operations, as a live loop
             * would between any two things that happen to a job.
             */
            passBetweenStages: boolean;
            /**
             * Sit out all five days even when nothing is left that could change
             * (a job that is not active, with no run, child task or dispatch
             * alive). The impatient sweeps stop there to save time; the patient
             * ones are what shows that stopping there is sound.
             */
            patient: boolean;
        }

        /** Play one sequence and return the rules its end state breaks. */
        async function play(
            variant: Variant,
            sequence: Placement[],
            { passBetweenStages, patient }: Manner
        ): Promise<string[]> {
            const { clock, companyId } = ctx;
            clock.set(START);
            const scheduler = createScheduler({
                db: ctx.handle.db,
                clock,
                registry: createWorkflowRegistry([...builtinWorkflows]),
                publisher: recordingPublisher(),
            });
            const job = await scheduler.jobs.create({
                companyId,
                subapp: "scheduler",
                workflow: "smoke",
                name: "sweep",
                schedule: variant.schedule,
                input: { children: 2 },
                missedRunPolicy: variant.missedRunPolicy,
            });
            /** The run the stages follow, once there is one. */
            const main: { runId?: number } = {};
            const runsNow = () => scheduler.runs.list({ companyId, jobId: job.id, limit: 200 });

            const perform = async (op: Op) => {
                switch (op) {
                    case "pause":
                        await scheduler.jobs.pause(companyId, job.id);
                        break;
                    case "resume":
                        await scheduler.jobs.resume(companyId, job.id);
                        break;
                    case "save the same schedule":
                        await scheduler.jobs.update(companyId, job.id, {
                            schedule: variant.schedule,
                        });
                        break;
                    case "save a new schedule":
                        await scheduler.jobs.update(companyId, job.id, {
                            schedule: variant.different(clock.now()),
                        });
                        break;
                    case "save the input":
                        await scheduler.jobs.update(companyId, job.id, {
                            input: { children: 2, note: "edited" },
                        });
                        break;
                    case "save another kind of schedule":
                        await scheduler.jobs.update(companyId, job.id, {
                            schedule: variant.otherKind(clock.now()),
                        });
                        break;
                    case "archive":
                        await scheduler.jobs.archive(companyId, job.id);
                        break;
                    case "run now for the slot":
                        await scheduler.jobs.runNow(companyId, job.id, {
                            at: SLOT,
                            deliver: false,
                        });
                        break;
                    case "run now":
                        await scheduler.jobs.runNow(companyId, job.id, { deliver: false });
                        break;
                    case "cancel": {
                        // The run the stages are about, or failing that whichever
                        // run of the job is alive.
                        const target =
                            main.runId ??
                            (await runsNow()).find(run => LIVE.includes(run.status))?.id;
                        if (target !== undefined) await scheduler.runs.cancel(companyId, target);
                        break;
                    }
                }
            };
            const apply = async (stage: number) => {
                for (const place of sequence) {
                    if (place.stage !== stage) continue;
                    clock.advance(100);
                    // An operation the job's state does not allow is refused, and
                    // that is an outcome like any other: the rules are about what
                    // is left afterwards.
                    await perform(place.op).catch(() => undefined);
                }
                if (passBetweenStages && stage > 0) {
                    clock.advance(5000);
                    await scheduler.tick();
                }
            };
            const carryOutQueued = async () => {
                for (const run of await scheduler.runs.list({
                    companyId,
                    jobId: job.id,
                    status: "queued",
                    limit: 200,
                })) {
                    await carryOut(scheduler, run.id);
                }
            };

            // Armed: the slot has not come round.
            await apply(0);
            clock.set(new Date(SLOT.getTime() + 1000));
            await scheduler.tick();
            // Queued. The run the stages follow is the one in the job's slot,
            // whoever created it, or failing that any queued run.
            const queued = (await runsNow()).filter(run => run.status === "queued");
            main.runId = (
                queued.find(run => run.scheduledInstant.getTime() === SLOT.getTime()) ?? queued[0]
            )?.id;
            await apply(1);
            if (main.runId === undefined) {
                await apply(2);
                await apply(3);
            } else {
                const claimToken = `sweep-main-${++token}`;
                const claim = await scheduler.executor.claim({ runId: main.runId, claimToken });
                // Running.
                await apply(2);
                const plan =
                    claim.state === "claimed"
                        ? await scheduler.executor.plan({ runId: main.runId, claimToken })
                        : null;
                // Waiting for children.
                await apply(3);
                if (plan?.state === "delegated") {
                    await runChildren(scheduler, plan.children, claimToken);
                    await scheduler.executor.finish({ runId: main.runId, claimToken });
                }
            }
            // Ended.
            await apply(4);

            /** Nothing is left that a pass or the passing of time could change. */
            const settled = async () => {
                const jobNow = await scheduler.jobs.get(companyId, job.id);
                if (!jobNow || jobNow.status === "active") return false;
                const [left] = await ctx.handle.client`
                SELECT
                    (SELECT count(*)::int FROM pdr_ai_v2_scheduler_runs
                      WHERE job_id = ${job.id} AND status IN ${ctx.handle.client(LIVE)}) AS runs,
                    (SELECT count(*)::int FROM pdr_ai_v2_scheduler_child_tasks c
                       JOIN pdr_ai_v2_scheduler_runs r ON r.id = c.run_id
                      WHERE r.job_id = ${job.id} AND c.status IN ('pending', 'running')) AS children,
                    (SELECT count(*)::int FROM pdr_ai_v2_scheduler_dispatches d
                       JOIN pdr_ai_v2_scheduler_runs r ON r.id = d.run_id
                      WHERE r.job_id = ${job.id} AND d.status = 'pending') AS dispatches`;
                return Number(left!.runs) + Number(left!.children) + Number(left!.dispatches) === 0;
            };

            // Five days go by. The loop keeps passing, the reconciler keeps
            // rescuing, and whatever is queued is carried out.
            for (const step of [5000, 600_000, HOUR, HOUR, DAY, DAY, 2 * DAY, 60_000]) {
                clock.advance(step);
                await scheduler.tick();
                await scheduler.reconcile();
                await carryOutQueued();
                if (!patient && (await settled())) break;
            }

            const now = clock.now().getTime();
            const end = (await scheduler.jobs.get(companyId, job.id))!;
            const runs = await runsNow();
            const broken: string[] = [];

            const alive = runs.filter(run => LIVE.includes(run.status));
            if (alive.length > 0) {
                broken.push(`a run is still ${alive.map(run => run.status).join(", ")}`);
            }
            const [children] = await ctx.handle.client`
            SELECT count(*)::int AS n
            FROM pdr_ai_v2_scheduler_child_tasks c
            JOIN pdr_ai_v2_scheduler_runs r ON r.id = c.run_id
            WHERE r.job_id = ${job.id} AND c.status IN ('pending', 'running')`;
            if (Number(children!.n) > 0) broken.push("a child task is still pending or running");
            const [dispatches] = await ctx.handle.client`
            SELECT count(*)::int AS n
            FROM pdr_ai_v2_scheduler_dispatches d
            JOIN pdr_ai_v2_scheduler_runs r ON r.id = d.run_id
            WHERE r.job_id = ${job.id} AND d.status = 'pending'`;
            if (Number(dispatches!.n) > 0) broken.push("a dispatch is still pending");

            const slots = runs.map(run => run.scheduledInstant.getTime());
            if (new Set(slots).size !== slots.length) broken.push("a slot has two runs");

            if (end.status === "completed" && end.nextRunAt !== null) {
                broken.push("a completed job still has a next slot");
            }
            if (end.schedule.kind === "once") {
                const at = end.schedule.at.getTime();
                if (
                    (end.status === "active" || end.status === "paused") &&
                    end.nextRunAt === null
                ) {
                    broken.push(`a one-time job is left ${end.status} with no next slot`);
                }
                if (
                    end.status === "active" &&
                    end.nextRunAt !== null &&
                    end.nextRunAt.getTime() < now - HOUR
                ) {
                    broken.push("a one-time job is left active with its slot long overdue");
                }
                if (
                    end.status === "completed" &&
                    !runs.some(
                        run => run.scheduledInstant.getTime() === at && !LIVE.includes(run.status)
                    )
                ) {
                    broken.push("a one-time job is completed with no finished run in its slot");
                }
            } else {
                if (end.status === "completed") broken.push("a recurring job is completed");
                if (end.status === "active" && end.nextRunAt === null) {
                    broken.push("a recurring job is left active with no next slot");
                }
                if (
                    end.status === "active" &&
                    end.nextRunAt !== null &&
                    end.nextRunAt.getTime() < now - 60_000
                ) {
                    broken.push("a recurring job is left active with its slot overdue");
                }
            }

            await ctx.handle.client`
            DELETE FROM pdr_ai_v2_scheduler_jobs WHERE company_id = ${companyId.toString()}`;
            return broken;
        }

        /** Play every sequence; return what broke, each rule with the sequences that broke it. */
        async function sweep(
            variant: Variant,
            sequences: Iterable<Placement[]>,
            manner: Manner
        ): Promise<{ played: number; report: string[] }> {
            const byRule = new Map<string, string[]>();
            let played = 0;
            for (const sequence of sequences) {
                played += 1;
                playedInAll += 1;
                for (const rule of await play(variant, sequence, manner)) {
                    const list = byRule.get(rule) ?? [];
                    list.push(describeSequence(sequence));
                    byRule.set(rule, list);
                }
            }
            const report = [...byRule].map(
                ([rule, list]) =>
                    `${rule}: ${list.length} sequence(s), e.g. ${list.slice(0, 8).join(" | ")}`
            );
            return { played, report };
        }

        const MODE = process.env.SCHEDULER_SWEEP ?? "";
        const PAIRS = MODE === "pairs" || MODE === "full";
        const FULL = MODE === "full";
        const MINUTES = 60_000;
        const SKIPPING = (variant: Variant): Variant => ({ ...variant, missedRunPolicy: "skip" });

        // ── Every test run ──────────────────────────────────────────────────────

        for (const variant of [ONE_TIME, HOURLY]) {
            it(
                `${variant.label}: each operation at each stage, sitting out all five days`,
                async () => {
                    const singles = await sweep(variant, placements(OPS, 1), {
                        passBetweenStages: true,
                        patient: true,
                    });
                    expect(singles.report).toEqual([]);
                    expect(singles.played).toBe(OPS.length * STAGES.length);
                },
                5 * MINUTES
            );
        }

        it(
            "a one-time job: every two of the six operations that arm, disarm, start or stop",
            async () => {
                const pairs = await sweep(ONE_TIME, placements(CORE_OPS, 2), {
                    passBetweenStages: true,
                    patient: false,
                });
                expect(pairs.report).toEqual([]);
                // 30 places, in stage order: 6² × C(5+2−1, 2) = 36 × 15.
                expect(pairs.played).toBe(540);
            },
            10 * MINUTES
        );

        // ── SCHEDULER_SWEEP=pairs ───────────────────────────────────────────────

        describe.skipIf(!PAIRS)("every two operations (SCHEDULER_SWEEP=pairs)", () => {
            for (const variant of [ONE_TIME, HOURLY]) {
                it(
                    `${variant.label}: every two of all ten operations`,
                    async () => {
                        const pairs = await sweep(variant, placements(OPS, 2), {
                            passBetweenStages: true,
                            patient: FULL,
                        });
                        expect(pairs.report).toEqual([]);
                        // 50 places, in stage order: 10² × C(5+2−1, 2) = 100 × 15.
                        expect(pairs.played).toBe(1500);
                    },
                    20 * MINUTES
                );
            }
        });

        // ── SCHEDULER_SWEEP=full ────────────────────────────────────────────────

        describe.skipIf(!FULL)("the full sweep (SCHEDULER_SWEEP=full)", () => {
            for (const variant of [ONE_TIME, HOURLY]) {
                it(
                    `${variant.label}: every one and every two operations, with no pass between stages`,
                    async () => {
                        const manner = { passBetweenStages: false, patient: false };
                        const singles = await sweep(variant, placements(OPS, 1), manner);
                        expect(singles.report).toEqual([]);
                        const pairs = await sweep(variant, placements(OPS, 2), manner);
                        expect(pairs.report).toEqual([]);
                        expect(singles.played + pairs.played).toBe(1550);
                    },
                    20 * MINUTES
                );
            }

            for (const variant of [ONE_TIME, HOURLY]) {
                it(
                    `${variant.label} that skips missed slots: every one and every two operations`,
                    async () => {
                        const manner = { passBetweenStages: true, patient: false };
                        const singles = await sweep(SKIPPING(variant), placements(OPS, 1), manner);
                        expect(singles.report).toEqual([]);
                        const pairs = await sweep(SKIPPING(variant), placements(OPS, 2), manner);
                        expect(pairs.report).toEqual([]);
                        expect(singles.played + pairs.played).toBe(1550);
                    },
                    20 * MINUTES
                );
            }

            for (const passBetweenStages of [true, false]) {
                it(
                    `a one-time job: every three of the six operations, ${passBetweenStages ? "with a pass after each stage" : "with no pass between stages"}`,
                    async () => {
                        const triples = await sweep(ONE_TIME, placements(CORE_OPS, 3), {
                            passBetweenStages,
                            patient: false,
                        });
                        expect(triples.report).toEqual([]);
                        // 30 places, in stage order: 6³ × C(5+3−1, 3) = 216 × 35.
                        expect(triples.played).toBe(7560);
                    },
                    40 * MINUTES
                );
            }
        });
    }
);
