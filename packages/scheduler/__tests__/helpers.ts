/**
 * Shared setup for the real-Postgres suites.
 *
 * They run against the database named by TEST_DATABASE_URL (the CI `check`
 * job provides one with both migration sets applied) and skip without it.
 * Locally:
 *
 *   docker start retrieval-test-pg
 *   MIGRATE_DATABASE_URL=postgresql://postgres:postgres@localhost:5434/<db> \
 *     pnpm --filter @launchstack/web db:migrate
 *   TEST_DATABASE_URL=postgresql://postgres:postgres@localhost:5434/<db> \
 *     pnpm --filter @launchstack/scheduler test
 *
 * Each suite owns one company row and deletes it at the end; the scheduler's
 * tables cascade from it. The tick is global — it scans every due job in the
 * database — so suites only ever assert on rows of their own company, and
 * this package's vitest config runs test files one at a time.
 */
import { createDb, type Db } from "@launchstack/store/client";

import { resolveSchedulerConfig, type SchedulerConfigOverrides } from "../src/config";
import { silentLogger, type SchedulerDeps, type SchedulerEvent } from "../src/ports";
import { manualClock } from "../src/testing";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL;

export const COMPANY_PREFIX = "scheduler-test-";

export interface TestContext {
    handle: Db;
    companyId: bigint;
    clock: ReturnType<typeof manualClock>;
    events: SchedulerEvent[];
    deps: SchedulerDeps;
    /** Deps over a second connection pool: another worker process, as far as Postgres can tell. */
    otherWorker(): Promise<{ deps: SchedulerDeps; close(): Promise<void> }>;
    close(): Promise<void>;
}

export async function createCompany(handle: Db, label: string): Promise<bigint> {
    const rows = await handle.client`
        INSERT INTO pdr_ai_v2_company (name, "numberOfEmployees")
        VALUES (${COMPANY_PREFIX + label}, '1')
        RETURNING id
    `;
    return BigInt(rows[0]!.id as string | number);
}

export async function openTestContext(
    label: string,
    options: { now?: string; config?: SchedulerConfigOverrides } = {}
): Promise<TestContext> {
    const handle = createDb({ url: TEST_DATABASE_URL!, maxConnections: 12 });
    // A crashed earlier run can leave due jobs behind; they would be picked up
    // by this suite's ticks and crowd its own jobs out of a batch.
    await handle.client`
        DELETE FROM pdr_ai_v2_company WHERE name = ${COMPANY_PREFIX + label}
    `;
    const companyId = await createCompany(handle, label);
    const clock = manualClock(options.now ?? "2026-06-01T12:00:00.000Z");
    const events: SchedulerEvent[] = [];
    const config = resolveSchedulerConfig(options.config);
    const deps: SchedulerDeps = {
        db: handle.db,
        clock,
        logger: silentLogger,
        config,
        emit: event => void events.push(event),
    };
    return {
        handle,
        companyId,
        clock,
        events,
        deps,
        async otherWorker() {
            const other = createDb({ url: TEST_DATABASE_URL!, maxConnections: 6 });
            return {
                deps: { ...deps, db: other.db },
                close: () => other.close(),
            };
        },
        async close() {
            await handle.client`DELETE FROM pdr_ai_v2_company WHERE id = ${companyId.toString()}`;
            await handle.close();
        },
    };
}

export interface RunRowView {
    id: number;
    job_id: number;
    status: string;
    trigger: string;
    scheduled_instant: Date;
    missed_slots: number;
    error_code: string | null;
}

/** A job's runs, oldest slot first, straight from the table. */
export async function runsOfJob(ctx: TestContext, jobId: number): Promise<RunRowView[]> {
    const rows = await ctx.handle.client`
        SELECT id, job_id, status, trigger, scheduled_instant, missed_slots, error_code
        FROM pdr_ai_v2_scheduler_runs
        WHERE job_id = ${jobId}
        ORDER BY scheduled_instant ASC, id ASC
    `;
    return rows.map(row => ({
        id: Number(row.id),
        job_id: Number(row.job_id),
        status: String(row.status),
        trigger: String(row.trigger),
        scheduled_instant: new Date(row.scheduled_instant as string),
        missed_slots: Number(row.missed_slots),
        error_code: (row.error_code as string | null) ?? null,
    }));
}

export interface DispatchRowView {
    id: number;
    run_id: number;
    generation: number;
    event_id: string;
    status: string;
    attempts: number;
    next_attempt_at: Date;
    last_error: string | null;
}

export async function dispatchesOfRun(ctx: TestContext, runId: number): Promise<DispatchRowView[]> {
    const rows = await ctx.handle.client`
        SELECT id, run_id, generation, event_id, status, attempts, next_attempt_at, last_error
        FROM pdr_ai_v2_scheduler_dispatches
        WHERE run_id = ${runId}
        ORDER BY generation ASC
    `;
    return rows.map(row => ({
        id: Number(row.id),
        run_id: Number(row.run_id),
        generation: Number(row.generation),
        event_id: String(row.event_id),
        status: String(row.status),
        attempts: Number(row.attempts),
        next_attempt_at: new Date(row.next_attempt_at as string),
        last_error: (row.last_error as string | null) ?? null,
    }));
}

export async function dispatchesOfCompany(ctx: TestContext): Promise<DispatchRowView[]> {
    const rows = await ctx.handle.client`
        SELECT id, run_id, generation, event_id, status, attempts, next_attempt_at, last_error
        FROM pdr_ai_v2_scheduler_dispatches
        WHERE company_id = ${ctx.companyId.toString()}
        ORDER BY id ASC
    `;
    return rows.map(row => ({
        id: Number(row.id),
        run_id: Number(row.run_id),
        generation: Number(row.generation),
        event_id: String(row.event_id),
        status: String(row.status),
        attempts: Number(row.attempts),
        next_attempt_at: new Date(row.next_attempt_at as string),
        last_error: (row.last_error as string | null) ?? null,
    }));
}

/** Only this company's messages: other suites' leftovers may share the database. */
export function ofCompany<T extends { companyId: bigint }>(ctx: TestContext, messages: T[]): T[] {
    return messages.filter(message => message.companyId === ctx.companyId);
}

export const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
