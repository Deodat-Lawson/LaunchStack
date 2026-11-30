/**
 * The scheduler's Prometheus metrics: every event the service emits lands in
 * the metric the runbook tells an operator to watch, and nothing else.
 */
import type { SchedulerEvent } from "@launchstack/scheduler";

import { metricsRegistry } from "~/server/metrics/registry";
import { recordSchedulerEvent } from "~/server/metrics/scheduler";

/** A histogram's series carry their own name (`…_count`, `…_sum`, `…_bucket`); prom-client's types leave it out. */
const seriesName = (entry: object): string | undefined =>
    (entry as { metricName?: string }).metricName;

/** A metric's current value for a set of labels; null when it has none yet. */
async function valueOf(name: string, labels: Record<string, string> = {}): Promise<number | null> {
    const metric = metricsRegistry.getSingleMetric(name);
    if (!metric) throw new Error(`no metric named ${name}`);
    const { values } = await metric.get();
    const found = values.find(
        entry =>
            // A histogram's own series (_bucket, _sum, _count) are not what is asked for here.
            (seriesName(entry) === undefined || seriesName(entry) === name) &&
            Object.entries(labels).every(([key, value]) => entry.labels[key] === value)
    );
    return found?.value ?? null;
}

async function countOf(name: string, labels: Record<string, string> = {}): Promise<number> {
    const metric = metricsRegistry.getSingleMetric(name)!;
    const { values } = await metric.get();
    const found = values.find(
        entry =>
            seriesName(entry) === `${name}_count` &&
            Object.entries(labels).every(([key, value]) => entry.labels[key] === value)
    );
    return found?.value ?? 0;
}

const reconciled = (parts: Partial<Extract<SchedulerEvent, { type: "reconcile" }>>) =>
    recordSchedulerEvent({
        type: "reconcile",
        expired: 0,
        redispatched: 0,
        timedOut: 0,
        childrenClosed: 0,
        failed: 0,
        held: 0,
        ...parts,
    });

describe("scheduler metrics", () => {
    it("counts what the reconciler did by action, and nothing for what it did not do", async () => {
        const before = {
            expired: (await valueOf("pdr_scheduler_reconciled_total", { action: "expired" })) ?? 0,
            failed: (await valueOf("pdr_scheduler_reconciled_total", { action: "failed" })) ?? 0,
            closed:
                (await valueOf("pdr_scheduler_reconciled_total", { action: "child_closed" })) ?? 0,
        };
        reconciled({ expired: 2, childrenClosed: 1, failed: 3 });
        reconciled({});
        expect(await valueOf("pdr_scheduler_reconciled_total", { action: "expired" })).toBe(
            before.expired + 2
        );
        expect(await valueOf("pdr_scheduler_reconciled_total", { action: "child_closed" })).toBe(
            before.closed + 1
        );
        expect(await valueOf("pdr_scheduler_reconciled_total", { action: "failed" })).toBe(
            before.failed + 3
        );
    });

    it("shows the runs and the jobs a worker keeps finding held, and clears them when they are free", async () => {
        reconciled({ held: 3 });
        expect(await valueOf("pdr_scheduler_held_rows", { kind: "run" })).toBe(3);
        recordSchedulerEvent({ type: "jobs.held", count: 2 });
        expect(await valueOf("pdr_scheduler_held_rows", { kind: "job" })).toBe(2);
        // One kind does not touch the other.
        expect(await valueOf("pdr_scheduler_held_rows", { kind: "run" })).toBe(3);

        reconciled({ held: 0 });
        recordSchedulerEvent({ type: "jobs.held", count: 0 });
        expect(await valueOf("pdr_scheduler_held_rows", { kind: "run" })).toBe(0);
        expect(await valueOf("pdr_scheduler_held_rows", { kind: "job" })).toBe(0);
    });

    it("puts every other event where the runbook says to look for it", async () => {
        const labels = { subapp: "metrics-test" };
        const ticksBefore = (await valueOf("pdr_scheduler_ticks_total")) ?? 0;
        const waitsBefore = await countOf("pdr_scheduler_queue_wait_seconds");

        recordSchedulerEvent({
            type: "tick",
            due: 4,
            runsCreated: 3,
            slotsSkipped: 1,
            durationMs: 12,
        });
        recordSchedulerEvent({ type: "run.created", ...labels, trigger: "schedule", lagMs: 800 });
        recordSchedulerEvent({ type: "slot.skipped", ...labels, missedSlots: 2 });
        recordSchedulerEvent({ type: "job.paused", ...labels, reason: "invalid_schedule" });
        recordSchedulerEvent({ type: "dispatch", result: "abandoned", attempts: 1 });
        recordSchedulerEvent({ type: "run.claimed", ...labels, queuedMs: 1500 });
        recordSchedulerEvent({
            type: "run.finished",
            ...labels,
            status: "partial",
            durationMs: 9000,
        });
        recordSchedulerEvent({
            type: "run.finished",
            ...labels,
            status: "failed",
            durationMs: null,
        });
        recordSchedulerEvent({
            type: "child.finished",
            ...labels,
            status: "timed_out",
            late: true,
        });

        expect(await valueOf("pdr_scheduler_ticks_total")).toBe(ticksBefore + 1);
        expect(
            await valueOf("pdr_scheduler_runs_created_total", { ...labels, trigger: "schedule" })
        ).toBe(1);
        expect(await valueOf("pdr_scheduler_slots_skipped_total", labels)).toBe(1);
        expect(
            await valueOf("pdr_scheduler_jobs_paused_total", { reason: "invalid_schedule" })
        ).toBeGreaterThanOrEqual(1);
        expect(
            await valueOf("pdr_scheduler_dispatches_total", { result: "abandoned" })
        ).toBeGreaterThanOrEqual(1);
        expect(await countOf("pdr_scheduler_queue_wait_seconds")).toBe(waitsBefore + 1);
        expect(
            await valueOf("pdr_scheduler_runs_finished_total", { ...labels, status: "partial" })
        ).toBe(1);
        expect(
            await valueOf("pdr_scheduler_runs_finished_total", { ...labels, status: "failed" })
        ).toBe(1);
        // A run that never started has no duration to observe.
        expect(await countOf("pdr_scheduler_run_duration_seconds", { status: "partial" })).toBe(1);
        expect(await countOf("pdr_scheduler_run_duration_seconds", { status: "failed" })).toBe(0);
        expect(
            await valueOf("pdr_scheduler_child_tasks_finished_total", {
                status: "timed_out",
                late: "true",
            })
        ).toBeGreaterThanOrEqual(1);
    });
});
