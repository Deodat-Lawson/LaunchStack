/**
 * End-to-end proof of the scheduler (ADR-017) through the real parts: a real
 * Postgres, a real Inngest dev server, and the real worker process.
 *
 *   pnpm --filter @launchstack/web exec tsx scripts/run-scheduler-e2e.ts
 *
 * It builds everything it uses and removes it afterwards: a throwaway
 * database (migrated with both sets), an Inngest dev server in Docker, and one
 * or two worker processes on ports it picks. Nothing existing is touched.
 *
 * Needs: Docker, a Postgres it may create a database in
 * (SCHEDULER_E2E_ADMIN_DATABASE_URL, default the local test container on 5434),
 * and the `inngest/inngest` image (SCHEDULER_E2E_INNGEST_IMAGE).
 *
 * Options:
 *   --only <ids>     run only these scenarios, e.g. --only parallel,partial
 *   --real-model     also run the agentic `scheduler/brief` workflow against the
 *                    chat model in CHAT_BASE_URL / CHAT_API_KEY, twice: once
 *                    with parts to delegate, once with one plain question
 *                    (about ten model calls in all)
 *   --keep           leave the database, container and logs in place afterwards
 *
 * Exit code 0 only if every scenario passed.
 */
import { spawn, spawnSync, type ChildProcess } from "node:child_process";
import { createWriteStream, mkdirSync, readFileSync } from "node:fs";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { createDb, type Db } from "@launchstack/store/client";
import {
    builtinWorkflows,
    createScheduler,
    createWorkflowRegistry,
    type JsonObject,
    type Scheduler,
    type SchedulerRunWithChildren,
} from "@launchstack/scheduler";

import { SCHEDULER_RUN_CANCELLED_EVENT, SCHEDULER_RUN_EVENT } from "../src/server/scheduler/events";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const ADMIN_URL =
    process.env.SCHEDULER_E2E_ADMIN_DATABASE_URL ??
    "postgresql://postgres:postgres@localhost:5434/postgres";
const INNGEST_IMAGE = process.env.SCHEDULER_E2E_INNGEST_IMAGE ?? "inngest/inngest:v1.46.0";
const STAMP = new Date().toISOString().replace(/\D/g, "").slice(0, 14);
const DB_NAME = `ls_sched_e2e_${STAMP}`;
const CONTAINER = `ls-sched-e2e-inngest-${STAMP}`;
const LOG_DIR = process.env.SCHEDULER_E2E_LOG_DIR ?? path.join(ROOT, "apps/web/scripts/out");

const { values: flags } = parseArgs({
    options: {
        only: { type: "string" },
        "real-model": { type: "boolean", default: false },
        keep: { type: "boolean", default: false },
    },
});
const only = flags.only ? new Set(flags.only.split(",").map(id => id.trim())) : null;

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const iso = (date: Date | null | undefined) => (date ? date.toISOString() : null);
const log = (line: string) => console.log(line);

async function waitUntil<T>(
    label: string,
    probe: () => Promise<T | null | undefined | false>,
    timeoutMs: number,
    everyMs = 250
): Promise<T> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
        const value = await probe().catch(() => null);
        if (value) return value;
        if (Date.now() > deadline) throw new Error(`timed out after ${timeoutMs} ms: ${label}`);
        await sleep(everyMs);
    }
}

async function freePort(): Promise<number> {
    const server = net.createServer();
    await new Promise<void>((resolve, reject) => {
        server.once("error", reject);
        server.listen({ host: "127.0.0.1", port: 0 }, resolve);
    });
    const address = server.address();
    await new Promise<void>(resolve => server.close(() => resolve()));
    if (!address || typeof address === "string") throw new Error("could not allocate a port");
    return address.port;
}

function run(command: string, args: string[], env: Record<string, string> = {}): string {
    const result = spawnSync(command, args, {
        cwd: ROOT,
        env: { ...process.env, ...env },
        encoding: "utf8",
    });
    if (result.status !== 0) {
        throw new Error(
            `${command} ${args.join(" ")} failed (${result.status}):\n${result.stdout}\n${result.stderr}`
        );
    }
    return result.stdout;
}

// ── The parts ────────────────────────────────────────────────────────────────

interface Worker {
    name: string;
    port: number;
    process: ChildProcess;
    exit: Promise<number | null>;
}

function startWorker(
    name: string,
    port: number,
    databaseUrl: string,
    inngestPort: number,
    extraEnv: Record<string, string> = {}
): Worker {
    const out = createWriteStream(path.join(LOG_DIR, `scheduler-e2e-${STAMP}-${name}.log`), {
        flags: "a",
    });
    // The container's own command (apps/worker/Dockerfile): tsx on the entry
    // point, from the worker's directory.
    const child = spawn(path.join(ROOT, "apps/worker/node_modules/.bin/tsx"), ["src/main.ts"], {
        cwd: path.join(ROOT, "apps/worker"),
        // Its own process group, so the whole tree can be signalled by pid —
        // never by port, which could match something that is not ours.
        detached: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
            ...process.env,
            WORKER_PORT: String(port),
            DATABASE_URL: databaseUrl,
            BETTER_AUTH_SECRET: "scheduler-e2e-not-a-secret-xxxxxxxxxxxxxxxxxxxx",
            BETTER_AUTH_URL: "http://localhost:3999",
            SKIP_ENV_VALIDATION: "1",
            NODE_ENV: "development",
            INNGEST_DEV: `http://127.0.0.1:${inngestPort}`,
            INNGEST_EVENT_KEY: "local",
            INNGEST_SERVE_HOST: `http://host.docker.internal:${port}`,
            SCHEDULER_TICK_MS: "1000",
            SCHEDULER_RECONCILE_INTERVAL_MS: "5000",
            LOG_LEVEL: "info",
            ...extraEnv,
        },
    });
    child.stdout?.pipe(out);
    child.stderr?.pipe(out);
    const exit = new Promise<number | null>(resolve => child.once("exit", code => resolve(code)));
    return { name, port, process: child, exit };
}

/**
 * SIGTERM goes to the worker's own process, which shuts down in order and
 * reports its exit code. SIGKILL goes to its whole process group, so nothing
 * of a killed worker survives.
 */
function signalWorker(worker: Worker, signal: "SIGTERM" | "SIGKILL"): void {
    const pid = worker.process.pid;
    if (pid === undefined) return;
    try {
        if (signal === "SIGKILL") process.kill(-pid, "SIGKILL");
        else worker.process.kill("SIGTERM");
    } catch {
        // already gone
    }
}

async function workerReady(worker: Worker): Promise<void> {
    await waitUntil(
        `${worker.name} to answer /healthz`,
        async () => (await fetch(`http://127.0.0.1:${worker.port}/healthz`)).ok,
        90_000
    );
}

async function inngestSynced(inngestPort: number, workerPort: number): Promise<number> {
    return waitUntil(
        "Inngest to register the worker's functions",
        async () => {
            const response = await fetch(`http://127.0.0.1:${inngestPort}/v0/gql`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify({ query: "{ apps { url connected functionCount } }" }),
            });
            const body = (await response.json()) as {
                data?: { apps?: Array<{ url: string; connected: boolean; functionCount: number }> };
            };
            const app = body.data?.apps?.find(a => a.url.includes(`:${workerPort}/`));
            return app?.connected && app.functionCount > 0 ? app.functionCount : null;
        },
        90_000,
        1000
    );
}

/** Everything the Inngest container has logged. It writes its log to stderr. */
function inngestLog(): string[] {
    const result = spawnSync("docker", ["logs", CONTAINER], {
        encoding: "utf8",
        maxBuffer: 256 * 1024 * 1024,
    });
    return `${result.stdout}\n${result.stderr}`.split("\n");
}

/** Lines of a worker's log that match, read from the file it writes. */
function linesInWorkerLog(worker: Worker, match: (line: string) => boolean): string[] {
    const file = path.join(LOG_DIR, `scheduler-e2e-${STAMP}-${worker.name}.log`);
    return readFileSync(file, "utf8").split("\n").filter(match);
}

/**
 * How many function runs Inngest started for an event, by the id Inngest gave
 * it when it accepted it. Null when the server would not say.
 */
async function functionRunsFor(inngestPort: number, eventId: string): Promise<number | null> {
    try {
        const response = await fetch(`http://127.0.0.1:${inngestPort}/v1/events/${eventId}/runs`);
        if (!response.ok) return null;
        const body = (await response.json()) as { data?: unknown[] };
        return Array.isArray(body.data) ? body.data.length : null;
    } catch {
        return null;
    }
}

/**
 * How Inngest itself says a run's function stands: "Running", "Completed",
 * "Cancelled" or "Failed". A run's claim token is the id of the Inngest
 * function run that claimed it, so Inngest can be asked about that run by id.
 * (Its list of runs per event is not used for this: in the dev server that
 * list calls a function that is still waiting "Completed".) Null when the
 * run was never claimed or Inngest would not say.
 */
async function functionStatusOf(stage: Stage, runId: number): Promise<string | null> {
    const [row] = await stage.handle.client`
        SELECT claim_token FROM pdr_ai_v2_scheduler_runs WHERE id = ${runId}`;
    const inngestRunId = row?.claim_token as string | null | undefined;
    if (!inngestRunId) return null;
    try {
        const response = await fetch(
            `http://127.0.0.1:${stage.inngestPort}/v1/runs/${inngestRunId}`
        );
        if (!response.ok) return null;
        const body = (await response.json()) as { data?: { status?: string } };
        return body.data?.status ?? null;
    } catch {
        return null;
    }
}

/** Stop a worker the way a deploy does, and say how it exited (-1: it had to be killed). */
async function stopWorker(worker: Worker): Promise<number | null> {
    signalWorker(worker, "SIGTERM");
    const code = await Promise.race([worker.exit, sleep(45_000).then(() => -1)]);
    if (code === -1) signalWorker(worker, "SIGKILL");
    return code;
}

// ── Scenarios ────────────────────────────────────────────────────────────────

interface Stage {
    /**
     * Creates jobs and reads rows, and cannot reach Inngest: like the operator
     * CLI. Runs are created and sent by the worker's own loops.
     */
    scheduler: Scheduler;
    /**
     * The same service with a line to Inngest, as the web app has: a run it
     * starts by hand is sent at once, and Inngest is told of a cancel.
     */
    online: Scheduler;
    handle: Db;
    companyId: bigint;
    databaseUrl: string;
    inngestPort: number;
    workerA: Worker;
    /** Start the worker again, on the port Inngest knows, with extra environment. */
    restartWorkerA(extraEnv?: Record<string, string>): Promise<void>;
}

interface Verdict {
    id: string;
    title: string;
    ok: boolean;
    facts: string[];
    error?: string;
    seconds: number;
}

class Check {
    readonly facts: string[] = [];
    fact(line: string): void {
        this.facts.push(line);
    }
    expect(condition: unknown, message: string): asserts condition {
        if (!condition) throw new Error(`expected ${message}`);
        this.facts.push(`✓ ${message}`);
    }
}

async function oneTimeJob(
    stage: Stage,
    name: string,
    input: JsonObject,
    overrides: Partial<Parameters<Scheduler["jobs"]["create"]>[0]> = {}
) {
    return stage.scheduler.jobs.create({
        companyId: stage.companyId,
        subapp: "scheduler",
        workflow: "smoke",
        name,
        // The scheduler's own time, which is the database's: the worker goes
        // by that clock, not by this machine's.
        schedule: { kind: "once", at: await stage.scheduler.now() },
        input,
        ...overrides,
    });
}

async function finishedRun(
    stage: Stage,
    jobId: number,
    timeoutMs: number
): Promise<SchedulerRunWithChildren> {
    return waitUntil(
        `job ${jobId}'s run to finish`,
        async () => {
            const [latest] = await stage.scheduler.runs.list({
                companyId: stage.companyId,
                jobId,
            });
            if (!latest || ["queued", "running", "waiting_for_children"].includes(latest.status)) {
                return null;
            }
            return stage.scheduler.runs.get(stage.companyId, latest.id);
        },
        timeoutMs
    );
}

interface Brief {
    title?: string;
    summary?: string;
    keyPoints?: string[];
    openQuestions?: string[];
}

/** What a model-driven run recorded about itself. */
function reportModelRun(run: SchedulerRunWithChildren, check: Check): void {
    check.fact(
        `status ${run.status}; model ${run.modelId}; workflow version ${run.definitionVersion}; definition ${run.definitionHash?.slice(0, 12)}…`
    );
    const childCalls = run.children.reduce((sum, child) => sum + (child.usage?.modelCalls ?? 0), 0);
    const childTokens = run.children.reduce(
        (sum, child) => sum + (child.usage?.totalTokens ?? 0),
        0
    );
    check.fact(
        `model calls: ${run.usage?.modelCalls ?? 0} by the parent (${run.usage?.totalTokens ?? 0} tokens), ${childCalls} by children (${childTokens} tokens)`
    );
    for (const child of run.children) {
        check.fact(
            `child ${child.childKey} "${child.title}": ${child.status}, ${child.usage?.modelCalls ?? 0} call(s), ${child.startedAt && child.finishedAt ? `${child.finishedAt.getTime() - child.startedAt.getTime()} ms` : "not finished"}`
        );
    }
    if (run.errorMessage) check.fact(`error: ${run.errorCode}: ${run.errorMessage}`);
    check.expect(
        run.modelId !== null && run.definitionHash !== null && run.definitionVersion !== null,
        "the run records the model, the workflow version and a fingerprint of what was loaded"
    );
}

/** The brief a `scheduler/brief` run wrote. */
function reportBrief(run: SchedulerRunWithChildren, check: Check): void {
    const result = run.result as Brief | null;
    check.expect(
        typeof result?.title === "string" &&
            typeof result.summary === "string" &&
            Array.isArray(result.keyPoints) &&
            Array.isArray(result.openQuestions),
        "the result has the workflow's shape (title, summary, keyPoints, openQuestions)"
    );
    check.fact(`title: ${result.title}`);
    check.fact(`key points:\n${result.keyPoints.map(point => `      - ${point}`).join("\n")}`);
    check.fact(`summary (first 600 chars): ${result.summary.slice(0, 600).replace(/\n+/g, " ")}`);
}

const scenarios: Array<{
    id: string;
    title: string;
    run(stage: Stage, check: Check): Promise<void>;
}> = [
    {
        id: "parallel",
        title: "A due job runs once; its children run in parallel through step.invoke; the parent resumes and records the result",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(stage, "E2E parallel", {
                children: 3,
                childDelayMs: 2000,
            });
            const run = await finishedRun(stage, job.id, 120_000);
            check.expect(run.status === "succeeded", `run ${run.id} succeeded (was ${run.status})`);
            check.expect(run.children.length === 3, "three child tasks were saved");
            check.expect(
                run.children.every(child => child.status === "succeeded"),
                "every child succeeded"
            );
            const starts = run.children.map(child => child.startedAt!.getTime());
            const ends = run.children.map(child => child.finishedAt!.getTime());
            const overlap = Math.min(...ends) - Math.max(...starts);
            check.expect(
                overlap > 1000,
                `all three children were running at the same time (overlap ${overlap} ms; each waits 2000 ms)`
            );
            const wall = Math.max(...ends) - Math.min(...starts);
            check.expect(
                wall < 4500,
                `three 2 s children took ${wall} ms together, not 6 s one after another`
            );
            check.expect(
                run.waitingSince !== null && run.finishedAt! > run.waitingSince,
                "the parent waited for its children, then finished"
            );
            const after = await stage.scheduler.jobs.get(stage.companyId, job.id);
            check.expect(
                after?.status === "completed" && after.nextRunAt === null,
                "the one-time job is disarmed and marked complete"
            );
            const [dispatch] = await stage.scheduler.admin.listDispatches({ runId: run.id });
            check.expect(
                dispatch?.status === "sent" && dispatch.attempts === 1,
                `its dispatch was sent once (event id ${dispatch?.eventId})`
            );
            check.fact(
                `timings: slot→run created ${run.createdAt.getTime() - run.scheduledInstant.getTime()} ms, created→claimed ${run.startedAt!.getTime() - run.createdAt.getTime()} ms, claimed→finished ${run.finishedAt!.getTime() - run.startedAt!.getTime()} ms`
            );
        },
    },
    {
        id: "direct",
        title: "A run whose agent needs no other work finishes without delegating",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(stage, "E2E direct", { children: 0, note: "no children" });
            const run = await finishedRun(stage, job.id, 60_000);
            check.expect(run.status === "succeeded", `run ${run.id} succeeded`);
            check.expect(run.children.length === 0, "no child tasks");
            check.expect(run.waitingSince === null, "it never waited for children");
        },
    },
    {
        id: "recurring",
        title: "A recurring job advances to its next occurrence and fires once per slot",
        async run(stage: Stage, check: Check) {
            const job = await stage.scheduler.jobs.create({
                companyId: stage.companyId,
                subapp: "scheduler",
                workflow: "smoke",
                name: "E2E every minute",
                schedule: { kind: "cron", expression: "* * * * *", timezone: "UTC" },
                input: { children: 1 },
            });
            check.fact(`created ${iso(job.createdAt)}; first slot ${iso(job.nextRunAt)}`);
            const runs = await waitUntil(
                "two consecutive slots to have finished runs",
                async () => {
                    const list = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId: job.id,
                    });
                    const done = list.filter(r => r.status === "succeeded");
                    return done.length >= 2 ? list : null;
                },
                170_000,
                1000
            );
            const slots = runs.map(r => r.scheduledInstant.getTime()).sort((a, b) => a - b);
            check.expect(
                slots.every(slot => slot % 60_000 === 0),
                `every run is for a whole minute (${runs
                    .map(r => iso(r.scheduledInstant))
                    .reverse()
                    .join(", ")})`
            );
            const [earlier = 0, later = 0] = slots;
            check.expect(later - earlier === 60_000, "consecutive slots are 60 s apart");
            check.expect(new Set(slots).size === slots.length, "no slot ran twice");
            const after = await stage.scheduler.jobs.get(stage.companyId, job.id);
            check.expect(
                after?.status === "active" &&
                    after.nextRunAt !== null &&
                    after.nextRunAt.getTime() > slots[slots.length - 1]!,
                `the job is still active, armed for ${iso(after?.nextRunAt)}`
            );
            await stage.scheduler.jobs.pause(stage.companyId, job.id);
        },
    },
    {
        id: "two-workers",
        title: "Two workers ticking the same database both create runs, and still exactly one per slot",
        async run(stage: Stage, check: Check) {
            const second = startWorker(
                "worker-b",
                await freePort(),
                stage.databaseUrl,
                stage.inngestPort
            );
            try {
                await workerReady(second);
                check.fact(`second worker up on :${second.port}, scheduler loop on, same database`);
                // Each worker's log says which runs its own loop created.
                const createdBy = (worker: Worker, among: ReadonlySet<number>) =>
                    linesInWorkerLog(worker, line =>
                        line.includes('"msg":"scheduler created a run"')
                    ).filter(line => among.has((JSON.parse(line) as { jobId: number }).jobId))
                        .length;
                // Waves of 20 jobs due at one instant, a random part of a second
                // ahead so the two workers' rhythms cannot line up against it. At
                // least three waves, and more until each loop has created some of
                // the runs: if one worker took them all, nothing was contested.
                const jobIds: number[] = [];
                let waves = 0;
                let byFirst = 0;
                let bySecond = 0;
                while (waves < 12 && (waves < 3 || byFirst === 0 || bySecond === 0)) {
                    const at = new Date(
                        (await stage.scheduler.now()).getTime() +
                            800 +
                            Math.floor(Math.random() * 1000)
                    );
                    const created = await Promise.all(
                        Array.from({ length: 20 }, (_, index) =>
                            stage.scheduler.jobs.create({
                                companyId: stage.companyId,
                                subapp: "scheduler",
                                workflow: "smoke",
                                name: `E2E race ${waves}-${index}`,
                                schedule: { kind: "once", at },
                                input: { children: 0 },
                            })
                        )
                    );
                    jobIds.push(...created.map(job => job.id));
                    waves += 1;
                    await sleep(3000);
                    const among = new Set(jobIds);
                    byFirst = createdBy(stage.workerA, among);
                    bySecond = createdBy(second, among);
                }
                const total = jobIds.length;
                await waitUntil(
                    `all ${total} racing jobs to complete`,
                    async () => {
                        const rows = await stage.handle.client`
                            SELECT count(*)::int AS done FROM pdr_ai_v2_scheduler_jobs
                            WHERE id IN ${stage.handle.client(jobIds)} AND status = 'completed'`;
                        return Number(rows[0]!.done) === total;
                    },
                    180_000,
                    500
                );
                const among = new Set(jobIds);
                byFirst = createdBy(stage.workerA, among);
                bySecond = createdBy(second, among);
                check.expect(
                    byFirst > 0 && bySecond > 0,
                    `both workers' loops created runs: ${byFirst} by the first, ${bySecond} by the second, of ${total} jobs due in ${waves} waves`
                );
                check.expect(
                    byFirst + bySecond === total,
                    "between them they created one run per job, no more"
                );
                const perJob = await stage.handle.client`
                    SELECT job_id, count(*)::int AS runs FROM pdr_ai_v2_scheduler_runs
                    WHERE job_id IN ${stage.handle.client(jobIds)} GROUP BY job_id`;
                check.expect(perJob.length === total, `all ${total} jobs have a run`);
                check.expect(
                    perJob.every(row => Number(row.runs) === 1),
                    "every job has exactly one run"
                );
                const duplicates = await stage.handle.client`
                    SELECT job_id, scheduled_instant, count(*) FROM pdr_ai_v2_scheduler_runs
                    WHERE company_id = ${stage.companyId.toString()}
                    GROUP BY job_id, scheduled_instant HAVING count(*) > 1`;
                check.expect(duplicates.length === 0, "no (job, slot) pair has two runs");
                const statuses = await stage.handle.client`
                    SELECT status, count(*)::int AS n FROM pdr_ai_v2_scheduler_runs
                    WHERE job_id IN ${stage.handle.client(jobIds)} GROUP BY status`;
                check.expect(
                    statuses.length === 1 && statuses[0]!.status === "succeeded",
                    `all ${total} runs succeeded`
                );
            } finally {
                const code = await stopWorker(second);
                check.fact(`second worker stopped on SIGTERM with exit code ${code}`);
            }
        },
    },
    {
        id: "inngest-outage",
        title: "While Inngest is down the run waits and the send is retried with the same event id; the run then executes once, and a second copy of the event changes nothing",
        async run(stage: Stage, check: Check) {
            // A real outage: the server is stopped, so every send is refused.
            run("docker", ["stop", "-t", "2", CONTAINER]);
            try {
                const job = await oneTimeJob(stage, "E2E outage", { children: 1 });
                // The backoff doubles: sends fail at about 0, 5, 15 and 35 s, and
                // the fifth is due 40 s after the fourth. Inngest comes back in
                // that gap, so the send that succeeds is a retry and nothing else.
                // The worker's log is the witness: it writes a line per failed
                // send, after it has put the row back with its next time.
                const failures = await waitUntil(
                    "four sends to have failed",
                    async () => {
                        const lines = linesInWorkerLog(stage.workerA, line =>
                            line.includes('"msg":"scheduler dispatch failed;')
                        ).map(
                            line =>
                                JSON.parse(line) as {
                                    time: string;
                                    runId: number;
                                    eventId: string;
                                    attempts: number;
                                    retryAt: string;
                                    error: string;
                                }
                        );
                        const [latest] = await stage.scheduler.runs.list({
                            companyId: stage.companyId,
                            jobId: job.id,
                        });
                        if (!latest) return null;
                        const mine = lines.filter(entry => entry.runId === latest.id);
                        return mine.length >= 4 ? mine : null;
                    },
                    120_000
                );
                const runId = failures[0]!.runId;
                const [pendingDispatch] = await stage.scheduler.admin.listDispatches({ runId });
                const queued = await stage.scheduler.runs.get(stage.companyId, runId);
                check.expect(
                    queued?.status === "queued" &&
                        pendingDispatch?.status === "pending" &&
                        pendingDispatch.attempts === failures.length,
                    `while Inngest is down the run stays queued and its dispatch pending (${failures.length} sends failed: "${failures[0]!.error}")`
                );
                const gaps = failures
                    .slice(1)
                    .map((entry, index) =>
                        Math.round(
                            (Date.parse(entry.time) - Date.parse(failures[index]!.time)) / 1000
                        )
                    );
                check.expect(
                    gaps.every((gap, index) => gap >= 5 * 2 ** index - 1),
                    `each retry waited longer than the one before: ${gaps.join(" s, ")} s between sends`
                );
                check.expect(
                    new Set(failures.map(entry => entry.eventId)).size === 1,
                    "all four failed sends carried one event id"
                );
                const eventId = pendingDispatch.eventId;
                const nextAttemptAt = pendingDispatch.nextAttemptAt.getTime();
                check.fact(
                    `the next send is due ${Math.round((nextAttemptAt - (await stage.scheduler.now()).getTime()) / 1000)} s from now (${iso(pendingDispatch.nextAttemptAt)})`
                );

                run("docker", ["start", CONTAINER]);
                await inngestSynced(stage.inngestPort, stage.workerA.port);
                const margin = nextAttemptAt - (await stage.scheduler.now()).getTime();
                if (margin <= 0) {
                    throw new Error(
                        "the harness was too slow: Inngest was not back before the next send was due, so this run proves nothing about retries"
                    );
                }
                check.fact(
                    `Inngest is back and has the worker's functions again, ${Math.round(margin / 1000)} s before that send`
                );

                const finished = await finishedRun(stage, job.id, 180_000);
                check.expect(
                    finished.status === "succeeded",
                    `run ${finished.id} succeeded once Inngest was back`
                );
                const [dispatch] = await stage.scheduler.admin.listDispatches({
                    runId: finished.id,
                });
                check.expect(
                    dispatch?.eventId === eventId,
                    `every send used the same event id (${eventId})`
                );
                check.expect(
                    dispatch?.status === "sent" && dispatch.attempts === failures.length + 1,
                    `the dispatch ended sent on attempt ${dispatch?.attempts}, the first one after Inngest came back`
                );
                check.expect(
                    dispatch.sentAt!.getTime() >= nextAttemptAt - 1500,
                    `it was sent when the backoff said, not before (${iso(dispatch.sentAt)})`
                );
                const [{ n: generations }] = (await stage.handle.client`
                    SELECT count(*)::int AS n FROM pdr_ai_v2_scheduler_dispatches
                    WHERE run_id = ${finished.id}`) as unknown as [{ n: number }];
                check.expect(
                    Number(generations) === 1,
                    "one dispatch row: retried, not re-created"
                );

                // The same event a second time, as a retry would send it if its
                // first attempt had arrived after all.
                const response = await fetch(`http://127.0.0.1:${stage.inngestPort}/e/local`, {
                    method: "POST",
                    headers: { "content-type": "application/json" },
                    body: JSON.stringify({
                        id: eventId,
                        name: "scheduler/run.requested",
                        data: {
                            runId: finished.id,
                            companyId: stage.companyId.toString(),
                            generation: dispatch.generation,
                        },
                    }),
                });
                const accepted = (await response.json()) as { ids?: string[] };
                check.expect(
                    response.ok && accepted.ids?.length === 1,
                    "Inngest accepted a second copy of that event"
                );
                await sleep(8000);
                // Inngest's own account of the two copies. The first copy's id is
                // in its log; asking about it too shows the question can be answered.
                const firstCopy = /"internal_id":"([0-9A-Z]{26})"/.exec(
                    inngestLog().find(
                        line =>
                            line.includes('"msg":"received event"') &&
                            line.includes(`"event_id":"${eventId}"`)
                    ) ?? ""
                )?.[1];
                const startedByFirst = firstCopy
                    ? await functionRunsFor(stage.inngestPort, firstCopy)
                    : null;
                const startedByCopy = await functionRunsFor(stage.inngestPort, accepted.ids[0]!);
                check.expect(
                    startedByFirst === 1,
                    `Inngest lists one function run for the first copy (${firstCopy})`
                );
                check.fact(
                    startedByCopy === 0
                        ? `Inngest lists no function run for the second copy (${accepted.ids[0]}): it had seen the event id`
                        : `Inngest lists ${startedByCopy ?? "an unknown number of"} function run(s) for the second copy (${accepted.ids[0]})`
                );
                const after = await stage.scheduler.runs.get(stage.companyId, finished.id);
                check.expect(
                    after?.status === "succeeded" &&
                        after.finishedAt?.getTime() === finished.finishedAt?.getTime() &&
                        after.updatedAt.getTime() === finished.updatedAt.getTime() &&
                        after.children.length === 1 &&
                        after.children[0]!.attempts === 1,
                    "the run is exactly as it was: finished once, one child, started once"
                );
                const claims = linesInWorkerLog(
                    stage.workerA,
                    line =>
                        line.includes('"msg":"scheduler run claimed"') &&
                        line.includes(`"runId":${finished.id},`)
                );
                check.expect(
                    claims.length === 1,
                    `the worker claimed run ${finished.id} once in all (${claims.length} claim in its log)`
                );
            } finally {
                // Never leave the server down for the scenarios that follow.
                spawnSync("docker", ["start", CONTAINER]);
            }
        },
    },
    {
        id: "inngest-hang",
        title: "While Inngest accepts connections and never answers, a send hangs and slots are still taken on time; every run executes once when it answers again",
        async run(stage: Stage, check: Check) {
            // Frozen, not stopped: connections are still accepted and nothing
            // answers, so a send neither fails nor succeeds until the sender
            // gives up on it, fifteen seconds later.
            run("docker", ["pause", CONTAINER]);
            try {
                const base = (await stage.scheduler.now()).getTime();
                // The first job gets a send stuck. The other four come due
                // while it is.
                const offsets = [1500, 5000, 8000, 11_000, 14_000];
                const jobs: Array<Awaited<ReturnType<typeof oneTimeJob>>> = [];
                for (const [index, offset] of offsets.entries()) {
                    jobs.push(
                        await oneTimeJob(
                            stage,
                            `E2E hang ${index + 1}`,
                            { children: 0 },
                            { schedule: { kind: "once", at: new Date(base + offset) } }
                        )
                    );
                }
                const runOf = async (jobId: number) => {
                    const [latest] = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId,
                    });
                    return latest ?? null;
                };
                const first = await waitUntil(
                    "the first job's run to exist",
                    () => runOf(jobs[0]!.id),
                    30_000
                );
                const stuck = await waitUntil(
                    "the worker to give up on the hanging send",
                    async () => {
                        const [line] = linesInWorkerLog(
                            stage.workerA,
                            entry =>
                                entry.includes('"msg":"scheduler dispatch failed;') &&
                                entry.includes(`"runId":${first.id},`)
                        );
                        return line ? (JSON.parse(line) as { time: string; error: string }) : null;
                    },
                    60_000
                );
                const gaveUpAt = Date.parse(stuck.time);
                const hung = gaveUpAt - first.createdAt.getTime();
                check.expect(
                    stuck.error.includes("timed out") && hung > 14_000,
                    `the first run's send hung for ${hung} ms and was given up on ("${stuck.error}")`
                );
                const during: Array<NonNullable<Awaited<ReturnType<typeof runOf>>>> = [];
                for (const job of jobs.slice(1)) {
                    const created = await runOf(job.id);
                    check.expect(created !== null, `job ${job.id}'s slot was taken`);
                    during.push(created);
                }
                check.expect(
                    during.every(created => created.createdAt.getTime() < gaveUpAt),
                    "the other four runs were all created while that send was still hanging"
                );
                const lateness = during.map(
                    created => created.createdAt.getTime() - created.scheduledInstant.getTime()
                );
                check.expect(
                    lateness.every(late => late < 3500),
                    `they were created ${lateness.join(", ")} ms after their slots (the loop looks every second; a hanging send lasts fifteen)`
                );
                const ready = (await (
                    await fetch(`http://127.0.0.1:${stage.workerA.port}/readyz`)
                ).json()) as {
                    scheduler?: { lastTickAgeMs: number | null; lastDrainAgeMs: number | null };
                };
                check.expect(
                    (ready.scheduler?.lastTickAgeMs ?? Infinity) < 3500,
                    `/readyz shows the loops apart: last slot pass ${ready.scheduler?.lastTickAgeMs} ms ago, last sending pass ${ready.scheduler?.lastDrainAgeMs} ms ago`
                );
                check.expect(
                    (await Promise.all(jobs.map(job => runOf(job.id)))).every(
                        created => created?.status === "queued"
                    ),
                    "all five runs are queued: none has reached a worker"
                );

                run("docker", ["unpause", CONTAINER]);
                await inngestSynced(stage.inngestPort, stage.workerA.port);
                check.fact("Inngest is answering again");
                const finished: SchedulerRunWithChildren[] = [];
                for (const job of jobs) finished.push(await finishedRun(stage, job.id, 180_000));
                check.expect(
                    finished.every(done => done.status === "succeeded"),
                    "all five runs succeeded"
                );
                const claims = finished.map(
                    done =>
                        linesInWorkerLog(
                            stage.workerA,
                            line =>
                                line.includes('"msg":"scheduler run claimed"') &&
                                line.includes(`"runId":${done.id},`)
                        ).length
                );
                check.expect(
                    claims.every(count => count === 1),
                    `each was claimed by the worker once (${claims.join(", ")})`
                );
                const dispatches: Array<Awaited<ReturnType<Scheduler["admin"]["listDispatches"]>>> =
                    [];
                for (const done of finished) {
                    dispatches.push(await stage.scheduler.admin.listDispatches({ runId: done.id }));
                }
                check.expect(
                    dispatches.every(rows => rows.length === 1),
                    "one dispatch row per run: nothing was dispatched a second time"
                );
                // A send given up on may have arrived all the same. Its retry
                // then finds the run already taken and has nothing to deliver.
                check.fact(
                    `the dispatches ended ${dispatches.map(rows => `${rows[0]!.status} after ${rows[0]!.attempts} attempt(s)`).join("; ")}`
                );
            } finally {
                // Never leave the server frozen for the scenarios that follow.
                spawnSync("docker", ["unpause", CONTAINER]);
            }
        },
    },
    {
        id: "partial",
        title: "A child that fails and a child still working at the parent's deadline are recorded; a job that allows partial results finishes and names what is missing; the slow child still records its own outcome afterwards",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(
                stage,
                "E2E partial",
                {
                    children: 3,
                    failChildren: ["part-2"],
                    slowChildren: { "part-3": 25_000 },
                },
                // The parent has 10 s in all; each child may take up to 2 minutes.
                { allowPartialResults: true, runTimeoutSeconds: 10, childTimeoutSeconds: 120 }
            );
            const run = await finishedRun(stage, job.id, 120_000);
            check.expect(
                run.status === "partial",
                `run ${run.id} finished partial (was ${run.status})`
            );
            const pastDeadline = run.finishedAt!.getTime() - run.deadlineAt!.getTime();
            check.expect(
                pastDeadline > -1500 && pastDeadline < 15_000,
                `the parent waited until its deadline and then wrote up what it had (it finished ${Math.abs(pastDeadline)} ms ${pastDeadline < 0 ? "before" : "after"} the deadline; Inngest counts the wait in whole seconds)`
            );
            const at = Object.fromEntries(run.children.map(child => [child.childKey, child]));
            check.expect(at["part-1"]?.status === "succeeded", "part-1 succeeded");
            check.expect(
                at["part-2"]?.status === "failed" &&
                    at["part-2"].errorCode === "smoke_child_failed",
                `part-2's failure is recorded on the child ("${at["part-2"]?.errorMessage}")`
            );
            check.expect(
                at["part-3"]?.status === "timed_out" &&
                    at["part-3"].timedOutAt !== null &&
                    at["part-3"].finishedAt === null,
                `part-3 is recorded as timed out, and as still working ("${at["part-3"]?.errorMessage}")`
            );
            check.expect(
                JSON.stringify(run.missing?.map(item => [item.childKey, item.status])) ===
                    JSON.stringify([
                        ["part-2", "failed"],
                        ["part-3", "timed_out"],
                    ]),
                `the parent names what is missing: ${JSON.stringify(run.missing?.map(item => `${item.childKey} (${item.status})`))}`
            );
            const result = run.result as { delivered?: string[] } | null;
            check.expect(
                JSON.stringify(result?.delivered) === JSON.stringify(["part-1"]),
                "the result was written from the one child that delivered"
            );
            // part-3 keeps running in its own function and finishes ~15 s later.
            const late = await waitUntil(
                "part-3 to record its own outcome",
                async () => {
                    const again = await stage.scheduler.runs.get(stage.companyId, run.id);
                    const child = again?.children.find(c => c.childKey === "part-3");
                    return child?.finishedAt ? { again: again!, child } : null;
                },
                90_000
            );
            check.expect(
                late.child.status === "succeeded" && late.child.late,
                "part-3 finished after the parent and updated its own history (status succeeded, late = true)"
            );
            check.expect(
                late.child.timedOutAt?.getTime() === at["part-3"].timedOutAt.getTime(),
                "its history still says when the parent stopped waiting for it"
            );
            check.expect(
                late.child.finishedAt!.getTime() > run.finishedAt!.getTime(),
                `part-3 finished ${late.child.finishedAt!.getTime() - run.finishedAt!.getTime()} ms after the parent did`
            );
            check.expect(
                late.again.status === "partial" &&
                    late.again.finishedAt?.getTime() === run.finishedAt?.getTime() &&
                    JSON.stringify(late.again.missing) === JSON.stringify(run.missing) &&
                    JSON.stringify(late.again.result) === JSON.stringify(run.result),
                "the parent's status, result and list of what was missing were not rewritten"
            );
        },
    },
    {
        id: "child-timeout",
        title: "A child that runs out of its own time records that itself; a job that does not allow partial results then fails and names it",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(stage, "E2E child timeout", {
                children: 2,
                slowChildren: { "part-2": 60_000 },
                childTimeoutSeconds: 5,
            });
            const run = await finishedRun(stage, job.id, 120_000);
            const at = Object.fromEntries(run.children.map(child => [child.childKey, child]));
            check.expect(at["part-1"]?.status === "succeeded", "part-1 succeeded");
            const stuck = at["part-2"];
            check.expect(
                stuck?.status === "timed_out" && stuck.errorCode === "timeout",
                `part-2 is recorded as timed out ("${stuck?.errorMessage}")`
            );
            const worked = stuck.finishedAt!.getTime() - stuck.startedAt!.getTime();
            check.expect(
                worked >= 4500 && worked < 9000,
                `it was stopped at its own limit: ${worked} ms after it started, limit 5 s`
            );
            check.expect(
                stuck.timedOutAt === null && !stuck.late,
                "that is the child's own verdict: the parent was still waiting, and it is not late"
            );
            check.expect(
                run.status === "failed" && run.errorCode === "children_failed",
                `run ${run.id} failed with children_failed ("${run.errorMessage}")`
            );
            check.expect(
                run.missing?.length === 1 &&
                    run.missing[0]!.childKey === "part-2" &&
                    run.missing[0]!.status === "timed_out",
                `missing names part-2 (${run.missing?.[0]?.reason})`
            );
            // The parent's own wait runs to the run's deadline, half an hour away.
            const resumed = run.finishedAt!.getTime() - stuck.finishedAt!.getTime();
            check.expect(
                resumed < 5000,
                `the parent went on when the child reported (${resumed} ms later), not at its own deadline`
            );
            check.expect(run.result === null, "no result was recorded");
        },
    },
    {
        id: "queued-children",
        title: "Children that have to queue behind others of their workspace are still waited for, and each gets its own full time",
        async run(stage: Stage, check: Check) {
            // Six child tasks of one workspace run at a time. Eight are asked
            // for, each working 6.5 s under a 7 s limit of its own, so the last
            // two cannot start until a place frees up, some 6.5 s in.
            const job = await oneTimeJob(
                stage,
                "E2E queued children",
                { children: 8, childDelayMs: 6500, childTimeoutSeconds: 7 },
                { runTimeoutSeconds: 120 }
            );
            const run = await finishedRun(stage, job.id, 180_000);
            check.expect(run.status === "succeeded", `run ${run.id} succeeded (was ${run.status})`);
            check.expect(
                run.children.length === 8 &&
                    run.children.every(
                        child =>
                            child.status === "succeeded" && !child.late && child.timedOutAt === null
                    ),
                "all eight children delivered: none timed out, none was given up on"
            );
            const starts = run.children
                .map(child => child.startedAt!.getTime())
                .sort((one, other) => one - other);
            const offsets = starts.map(start => start - starts[0]!);
            check.fact(
                `children started ${offsets.map(offset => (offset / 1000).toFixed(1)).join(", ")} s after the first`
            );
            const queued = offsets.filter(offset => offset > 3000).length;
            check.expect(
                queued === 2,
                `${queued} of the eight had to wait for a place: six run at a time`
            );
            const lastFinished =
                Math.max(...run.children.map(child => child.finishedAt!.getTime())) -
                run.waitingSince!.getTime();
            check.expect(
                lastFinished > 7000,
                `the last child finished ${lastFinished} ms after the parent began to wait, which is longer than any one child's 7 s limit: the parent waits until the run's deadline, and a child's limit is counted from its own start`
            );
        },
    },
    {
        id: "no-partial",
        title: "The same failure on a job that does not allow partial results fails the run, and still records what was missing",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(stage, "E2E strict", {
                children: 2,
                failChildren: ["part-1"],
            });
            const run = await finishedRun(stage, job.id, 120_000);
            check.expect(
                run.status === "failed" && run.errorCode === "children_failed",
                `run ${run.id} failed with children_failed`
            );
            check.expect(
                run.missing?.length === 1 && run.missing[0]!.childKey === "part-1",
                "missing names part-1"
            );
            check.expect(run.result === null, "no result was recorded");
            const after = await stage.scheduler.jobs.get(stage.companyId, job.id);
            check.expect(
                after?.status === "completed",
                "a failed outcome still completes the one-time job"
            );
        },
    },
    {
        id: "run-again",
        title: "A one-time job whose run failed is completed, and can still be run again by hand: the new run is carried out and the job stays completed",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(stage, "E2E run again", {
                children: 2,
                failChildren: ["part-1"],
            });
            const first = await finishedRun(stage, job.id, 120_000);
            const completed = await stage.scheduler.jobs.get(stage.companyId, job.id);
            check.expect(
                first.status === "failed" && completed?.status === "completed",
                `run ${first.id} failed (${first.errorCode}) and the one-time job is completed, with no next slot`
            );
            // The runbook's remedy for a failed run, here with an input that
            // will not fail: run it now.
            const again = await stage.online.jobs.runNow(stage.companyId, job.id, {
                input: { children: 2 },
            });
            check.expect(
                again.created && again.run.trigger === "manual" && again.run.id !== first.id,
                `run-now on the completed job started run ${again.run.id} (trigger ${again.run.trigger})`
            );
            const second = await waitUntil(
                `run ${again.run.id} to finish`,
                async () => {
                    const full = await stage.scheduler.runs.get(stage.companyId, again.run.id);
                    return full?.finishedAt ? full : null;
                },
                120_000
            );
            check.expect(
                second.status === "succeeded" &&
                    second.children.length === 2 &&
                    second.children.every(child => child.status === "succeeded"),
                `it was carried out: ${second.status}, both children succeeded`
            );
            const after = await stage.scheduler.jobs.get(stage.companyId, job.id);
            const runs = await stage.scheduler.runs.list({
                companyId: stage.companyId,
                jobId: job.id,
            });
            check.expect(
                after?.status === "completed" && after.nextRunAt === null && runs.length === 2,
                "the job is still completed, with the failed run and the one that replaced it in its history"
            );
        },
    },
    {
        id: "cancel",
        title: "Cancelling a run that is waiting for children ends it and them, stops the work under way within seconds, and nothing overwrites that later",
        async run(stage: Stage, check: Check) {
            // Each child would work for a minute if nothing stopped it.
            const job = await oneTimeJob(stage, "E2E cancel", {
                children: 2,
                childDelayMs: 60_000,
            });
            const waiting = await waitUntil(
                "both children to be working",
                async () => {
                    const [latest] = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId: job.id,
                    });
                    if (latest?.status !== "waiting_for_children") return null;
                    const full = await stage.scheduler.runs.get(stage.companyId, latest.id);
                    return full?.children.every(child => child.status === "running") ? full : null;
                },
                60_000
            );
            // A child is claimed in the step that does its work. Three seconds
            // on, both are well into their minute.
            await sleep(3000);
            // This process has no line to Inngest, like the operator CLI: the
            // cancellation is written to the database and nothing else.
            const cancelledAt = Date.now();
            const cancelled = await stage.scheduler.runs.cancel(
                stage.companyId,
                waiting.id,
                "cancelled by the end-to-end check"
            );
            check.expect(
                cancelled.cancelled && cancelled.run.status === "cancelled",
                "the run is cancelled at once"
            );
            const stopped = await waitUntil(
                "the worker to stop both children's work",
                async () => {
                    const lines = linesInWorkerLog(
                        stage.workerA,
                        line =>
                            line.includes(
                                '"msg":"scheduler stopped a child: its outcome was no longer wanted"'
                            ) && line.includes(`"runId":${waiting.id},`)
                    );
                    return lines.length >= 2 ? lines : null;
                },
                30_000
            );
            const stoppedAfter =
                Math.max(
                    ...stopped.map(line => Date.parse((JSON.parse(line) as { time: string }).time))
                ) - cancelledAt;
            check.expect(
                stoppedAfter < 10_000,
                `the worker stopped both children's work ${stoppedAfter} ms after the cancel (it looks every 5 s), not when their minute was up`
            );
            // Give the functions time to wind down and try to write anything.
            await sleep(6000);
            const after = await stage.scheduler.runs.get(stage.companyId, waiting.id);
            check.expect(after?.status === "cancelled", "it is still cancelled afterwards");
            check.expect(
                after?.children.every(
                    child => child.status === "cancelled" && child.errorCode === "run_cancelled"
                ),
                "both children are cancelled, and nothing they did overwrote that"
            );
            check.expect(after?.result === null, "no result was recorded");
            const jobAfter = await stage.scheduler.jobs.get(stage.companyId, job.id);
            check.expect(
                jobAfter?.status === "completed",
                "a cancelled outcome completes the one-time job, like any terminal outcome"
            );
            check.fact(
                `Inngest was told nothing: it lists the run's function as ${await functionStatusOf(stage, waiting.id)}. What stopped the work was the database`
            );
        },
    },
    {
        id: "cancel-inngest",
        title: "A cancel through the service tells Inngest too: the parent function is cancelled where it waits, and the children's work stops",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(stage, "E2E cancel through the service", {
                children: 2,
                childDelayMs: 60_000,
            });
            const waiting = await waitUntil(
                "both children to be working",
                async () => {
                    const [latest] = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId: job.id,
                    });
                    if (latest?.status !== "waiting_for_children") return null;
                    const full = await stage.scheduler.runs.get(stage.companyId, latest.id);
                    return full?.children.every(child => child.status === "running") ? full : null;
                },
                60_000
            );
            await sleep(3000);
            const before = await functionStatusOf(stage, waiting.id);
            check.expect(
                before === "Running",
                `before the cancel Inngest lists the run's function as ${before}`
            );
            // As a subapp cancels: through the service, which writes the
            // cancellation and then sends Inngest `scheduler/run.cancelled`.
            const cancelledAt = Date.now();
            const cancelled = await stage.online.runs.cancel(
                stage.companyId,
                waiting.id,
                "cancelled through the service by the end-to-end check"
            );
            check.expect(
                cancelled.cancelled && cancelled.run.status === "cancelled",
                "the run is cancelled at once"
            );
            const after = await waitUntil(
                "Inngest to cancel the parent function",
                async () => {
                    const status = await functionStatusOf(stage, waiting.id);
                    return status === "Cancelled" ? status : null;
                },
                30_000
            );
            check.expect(
                after === "Cancelled",
                `Inngest now lists that function as ${after}, within ${Date.now() - cancelledAt} ms of the cancel: it stopped the function where it was waiting on its children`
            );
            const stopped = await waitUntil(
                "the worker to stop both children's work",
                async () => {
                    const lines = linesInWorkerLog(
                        stage.workerA,
                        line =>
                            line.includes(
                                '"msg":"scheduler stopped a child: its outcome was no longer wanted"'
                            ) && line.includes(`"runId":${waiting.id},`)
                    );
                    return lines.length >= 2 ? lines : null;
                },
                30_000
            );
            const stoppedAfter =
                Math.max(
                    ...stopped.map(line => Date.parse((JSON.parse(line) as { time: string }).time))
                ) - cancelledAt;
            check.expect(
                stoppedAfter < 10_000,
                `both children's work stopped ${stoppedAfter} ms after the cancel`
            );
            await sleep(6000);
            const settled = await stage.scheduler.runs.get(stage.companyId, waiting.id);
            check.expect(
                settled?.status === "cancelled" &&
                    settled.result === null &&
                    settled.children.every(
                        child => child.status === "cancelled" && child.errorCode === "run_cancelled"
                    ),
                "the run and both children are still cancelled, with no result"
            );
            const later = await functionStatusOf(stage, waiting.id);
            check.expect(
                later === "Cancelled",
                "Inngest still lists the function as Cancelled once the children have gone: it never went on to its last step"
            );
        },
    },
    {
        id: "cancel-after-end",
        title: "A child still working after its run has ended is stopped by cancelling that run: its work stops within seconds and its row stays cancelled",
        async run(stage: Stage, check: Check) {
            // The parent has 10 s, the least a run may be given; part-2 would
            // work for a minute and a half.
            const job = await oneTimeJob(
                stage,
                "E2E cancel after end",
                { children: 2, slowChildren: { "part-2": 90_000 } },
                { allowPartialResults: true, runTimeoutSeconds: 10, childTimeoutSeconds: 300 }
            );
            const run = await finishedRun(stage, job.id, 120_000);
            const straggler = run.children.find(child => child.childKey === "part-2");
            check.expect(
                run.status === "partial" &&
                    straggler?.status === "timed_out" &&
                    straggler.finishedAt === null,
                `run ${run.id} finished partial without part-2, which is still working`
            );
            await sleep(1000);
            const cancelledAt = Date.now();
            const result = await stage.online.runs.cancel(
                stage.companyId,
                run.id,
                "stop what is still running"
            );
            check.expect(
                !result.cancelled &&
                    result.run.status === "partial" &&
                    result.childrenStopped === 1,
                `the run is over and stays ${result.run.status} (cancelled: ${result.cancelled}); the call stopped ${result.childrenStopped} child`
            );
            const stopped = await waitUntil(
                "the worker to stop part-2's work",
                async () => {
                    const lines = linesInWorkerLog(
                        stage.workerA,
                        line =>
                            line.includes(
                                '"msg":"scheduler stopped a child: its outcome was no longer wanted"'
                            ) && line.includes(`"runId":${run.id},`)
                    );
                    return lines.length >= 1 ? lines : null;
                },
                30_000
            );
            const stoppedAfter =
                Date.parse((JSON.parse(stopped[0]!) as { time: string }).time) - cancelledAt;
            check.expect(
                stoppedAfter < 10_000,
                `the worker stopped part-2's work ${stoppedAfter} ms after the cancel (it looks every 5 s), not when its minute and a half was up`
            );
            await sleep(6000);
            const after = await stage.scheduler.runs.get(stage.companyId, run.id);
            const child = after?.children.find(item => item.childKey === "part-2");
            check.expect(
                child?.status === "cancelled" && child.errorCode === "run_cancelled" && !child.late,
                "part-2 is cancelled, and nothing it did afterwards overwrote that"
            );
            check.expect(
                after?.status === "partial" &&
                    JSON.stringify(after.result) === JSON.stringify(run.result) &&
                    JSON.stringify(after.missing) === JSON.stringify(run.missing),
                "the run's own outcome, result and list of what was missing are as they were"
            );
        },
    },
    {
        id: "held-row",
        title: "A row held by another session holds up nothing else: the reconciler steps over the run it cannot end, the loop over the job it cannot take, other slots are still taken on time, the worker says what it is being kept from, and both are dealt with once the rows are let go",
        async run(stage: Stage, check: Check) {
            // A run waiting for a child that works for four minutes, which is
            // longer than this scenario lasts.
            const job = await oneTimeJob(
                stage,
                "E2E held row",
                { children: 1, childDelayMs: 240_000 },
                { runTimeoutSeconds: 600, childTimeoutSeconds: 300 }
            );
            const waiting = await waitUntil(
                "the run to be waiting for its child",
                async () => {
                    const [latest] = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId: job.id,
                    });
                    return latest?.status === "waiting_for_children" ? latest : null;
                },
                60_000
            );
            const jobsDue: Array<Awaited<ReturnType<typeof oneTimeJob>>> = [];
            let whileHeld: {
                status: string | undefined;
                ready: Record<string, unknown>;
                heldSlotRuns: number;
                heldRows: { job: number | null; run: number | null };
                heldForMs: number;
            } | null = null;
            const heldRowsMetric = async (kind: "job" | "run"): Promise<number | null> => {
                const text = await (
                    await fetch(`http://127.0.0.1:${stage.workerA.port}/metrics`)
                ).text();
                const name = `pdr_scheduler_held_rows{kind="${kind}"}`;
                const line = text.split("\n").find(entry => entry.startsWith(`${name} `));
                return line ? Number(line.slice(name.length + 1)) : null;
            };
            // A second job, whose slot comes due while its own row is held.
            // Ten minutes of grace, so that the wait does not make it "missed".
            const heldSlot = await oneTimeJob(
                stage,
                "E2E a due slot whose row is held",
                { children: 0 },
                {
                    schedule: {
                        kind: "once",
                        at: new Date((await stage.scheduler.now()).getTime() + 4000),
                    },
                    misfireGraceSeconds: 600,
                }
            );
            // Another session takes both jobs' rows and keeps them: an
            // operator's open transaction, say.
            await stage.handle.client.begin(async held => {
                const heldSince = Date.now();
                await held`
                    SELECT id FROM pdr_ai_v2_scheduler_jobs
                    WHERE id IN (${job.id}, ${heldSlot.id}) FOR UPDATE`;
                // To the reconciler the run now looks like one whose worker
                // died: twenty minutes past its deadline, and nothing written
                // to it since. (A run written to after its deadline is one
                // whose last phase began late, and is given its allowance
                // from then.) It has to end it, and for that it needs the row
                // that is held.
                await stage.handle.client`
                    UPDATE pdr_ai_v2_scheduler_runs
                    SET deadline_at = now() - interval '20 minutes',
                        updated_at = now() - interval '20 minutes'
                    WHERE id = ${waiting.id}`;
                const base = (await stage.scheduler.now()).getTime();
                for (const [index, offset] of [1500, 3500, 5500, 7500, 9500].entries()) {
                    jobsDue.push(
                        await oneTimeJob(
                            stage,
                            `E2E behind a held row ${index + 1}`,
                            { children: 0 },
                            { schedule: { kind: "once", at: new Date(base + offset) } }
                        )
                    );
                }
                // Until the worker has said so of both: a row found held
                // for a minute is reported, the job by the loop that takes
                // slots (every second here) and the run by the reconciler
                // (every five). Nothing waits on either meanwhile.
                const ready = await waitUntil(
                    "the worker to report the held job and the held run",
                    async () => {
                        const body = (await (
                            await fetch(`http://127.0.0.1:${stage.workerA.port}/readyz`)
                        ).json()) as { scheduler?: Record<string, unknown> };
                        const state = body.scheduler ?? {};
                        return Number(state.heldJobs) >= 1 && Number(state.heldRuns) >= 1
                            ? state
                            : null;
                    },
                    120_000,
                    1000
                );
                const [stuck] = await stage.scheduler.runs.list({
                    companyId: stage.companyId,
                    jobId: job.id,
                });
                whileHeld = {
                    status: stuck?.status,
                    ready,
                    heldSlotRuns: (
                        await stage.scheduler.runs.list({
                            companyId: stage.companyId,
                            jobId: heldSlot.id,
                        })
                    ).length,
                    heldRows: {
                        job: await heldRowsMetric("job"),
                        run: await heldRowsMetric("run"),
                    },
                    heldForMs: Date.now() - heldSince,
                };
            });
            const during = whileHeld as unknown as {
                status: string | undefined;
                ready: {
                    lastTickAgeMs?: number;
                    lastError?: string | null;
                    heldJobs?: number;
                    lastReconcileAgeMs?: number;
                    lastReconcileError?: string | null;
                    heldRuns?: number;
                };
                heldSlotRuns: number;
                heldRows: { job: number | null; run: number | null };
                heldForMs: number;
            };
            check.expect(
                during.status === "waiting_for_children",
                "while its job's row was held the reconciler left the overdue run alone (it could not end it)"
            );
            check.expect(
                during.heldSlotRuns === 0,
                "and the loop left the due job alone: its slot has no run while its row is held"
            );
            check.expect(
                during.ready.heldJobs === 1 && during.ready.heldRuns === 1,
                `after ${Math.round(during.heldForMs / 1000)} s of that, /readyz says what the worker is being kept from: heldJobs ${during.ready.heldJobs}, heldRuns ${during.ready.heldRuns}`
            );
            check.expect(
                during.heldRows.job === 1 && during.heldRows.run === 1,
                `and so does /metrics: pdr_scheduler_held_rows is ${during.heldRows.job} for kind="job" and ${during.heldRows.run} for kind="run"`
            );
            const warnings = {
                job: linesInWorkerLog(
                    stage.workerA,
                    line =>
                        line.includes('"msg":"scheduler cannot take a due job: another session') &&
                        line.includes(`"jobId":${heldSlot.id},`)
                ),
                run: linesInWorkerLog(
                    stage.workerA,
                    line =>
                        line.includes(
                            '"msg":"scheduler reconciler cannot get at runs: another session'
                        ) && line.includes(`"runIds":[${waiting.id}]`)
                ),
            };
            check.expect(
                warnings.job.length === 1 && warnings.run.length >= 1,
                `the worker's log names both: one warning for job ${heldSlot.id}, and the reconciler's for run ${waiting.id} (${warnings.run.length}, one per pass while it lasts)`
            );
            const created = await Promise.all(
                jobsDue.map(async due => {
                    const [latest] = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId: due.id,
                    });
                    return latest ?? null;
                })
            );
            check.expect(
                created.every(item => item !== null),
                "all five jobs that came due meanwhile got their run"
            );
            const lateness = created.map(
                item => item.createdAt.getTime() - item.scheduledInstant.getTime()
            );
            check.expect(
                lateness.every(late => late < 3500),
                `and on time: created ${lateness.join(", ")} ms after their slots (the loop looks every second)`
            );
            check.expect(
                (during.ready.lastTickAgeMs ?? Infinity) < 3500 &&
                    (during.ready.lastReconcileAgeMs ?? Infinity) < 8000 &&
                    during.ready.lastError === null &&
                    during.ready.lastReconcileError === null,
                `/readyz during the hold: last slot pass ${during.ready.lastTickAgeMs} ms ago, last reconciler pass ${during.ready.lastReconcileAgeMs} ms ago, nothing reported as failed (a held row is not a failure)`
            );
            // The rows are let go: the next pass takes the slot, and the
            // next reconciler pass ends the run.
            const taken = await waitUntil(
                "the held job's slot to be taken once its row is free",
                async () => {
                    const [latest] = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId: heldSlot.id,
                    });
                    return latest ?? null;
                },
                30_000
            );
            check.expect(
                taken.trigger === "schedule" &&
                    taken.scheduledInstant.getTime() ===
                        (heldSlot.schedule.kind === "once" ? heldSlot.schedule.at.getTime() : -1),
                `once its row was free the due job got its run, for its own slot (${Math.round((taken.createdAt.getTime() - taken.scheduledInstant.getTime()) / 1000)} s after it; inside the ten minutes of grace this job has)`
            );
            const ended = await waitUntil(
                "the reconciler to end the run once the row is free",
                async () => {
                    const full = await stage.scheduler.runs.get(stage.companyId, waiting.id);
                    return full?.finishedAt ? full : null;
                },
                30_000
            );
            check.expect(
                ended.status === "timed_out" && ended.errorCode === "deadline_exceeded",
                `once the row was free the reconciler ended run ${ended.id}: ${ended.status} (${ended.errorCode})`
            );
            const cleared = await waitUntil(
                "the worker to stop reporting held rows",
                async () => {
                    const body = (await (
                        await fetch(`http://127.0.0.1:${stage.workerA.port}/readyz`)
                    ).json()) as { scheduler?: { heldJobs?: number; heldRuns?: number } };
                    return body.scheduler?.heldJobs === 0 && body.scheduler.heldRuns === 0
                        ? body.scheduler
                        : null;
                },
                30_000
            );
            check.expect(
                cleared.heldJobs === 0 &&
                    cleared.heldRuns === 0 &&
                    (await heldRowsMetric("job")) === 0 &&
                    (await heldRowsMetric("run")) === 0,
                "and the worker reports nothing held any more, on /readyz and in /metrics"
            );
            // Its child is still at its two minutes; call it off.
            const cleanedUp = await stage.online.runs.cancel(stage.companyId, waiting.id);
            check.fact(
                `the child still working under it was called off (${cleanedUp.childrenStopped} child stopped)`
            );
        },
    },
    {
        id: "worker-killed",
        title: "A worker killed mid-run loses nothing: the run finishes after the worker is back",
        async run(stage: Stage, check: Check) {
            const job = await oneTimeJob(
                stage,
                "E2E kill",
                { children: 2, childDelayMs: 8000 },
                { runTimeoutSeconds: 600, childTimeoutSeconds: 600 }
            );
            const waiting = await waitUntil(
                "the children to be running",
                async () => {
                    const [latest] = await stage.scheduler.runs.list({
                        companyId: stage.companyId,
                        jobId: job.id,
                    });
                    if (!latest || latest.status !== "waiting_for_children") return null;
                    const full = await stage.scheduler.runs.get(stage.companyId, latest.id);
                    return full?.children.every(child => child.status === "running") ? full : null;
                },
                60_000
            );
            const killedAt = Date.now();
            signalWorker(stage.workerA, "SIGKILL");
            await stage.workerA.exit;
            check.fact(
                `worker killed with SIGKILL while run ${waiting.id} was waiting on 2 running children`
            );
            const during = await stage.scheduler.runs.get(stage.companyId, waiting.id);
            check.expect(
                during?.status === "waiting_for_children",
                "with no worker the run is exactly where it was: waiting_for_children"
            );
            await sleep(3000);
            await stage.restartWorkerA();
            check.fact(`worker restarted ${Date.now() - killedAt} ms after the kill`);
            const run = await finishedRun(stage, job.id, 420_000);
            check.expect(run.status === "succeeded", `run ${run.id} succeeded after the restart`);
            check.expect(
                run.children.every(child => child.status === "succeeded" && child.attempts === 1),
                "both children succeeded, each claimed once (their interrupted step was retried, not their claim)"
            );
            check.fact(
                `recovered ${Math.round((run.finishedAt!.getTime() - killedAt) / 1000)} s after the kill`
            );
        },
    },
    {
        id: "kill-switch",
        title: "A worker started with SCHEDULER_ENABLED=false takes no slots and sends nothing, still reports the backlog and still executes runs Inngest hands it; with the switch back on, what waited runs",
        async run(stage: Stage, check: Check) {
            const farOff = new Date((await stage.scheduler.now()).getTime() + 365 * 86_400_000);
            const metric = async (name: string): Promise<number | null> => {
                const text = await (
                    await fetch(`http://127.0.0.1:${stage.workerA.port}/metrics`)
                ).text();
                const line = text.split("\n").find(entry => entry.startsWith(`${name} `));
                return line ? Number(line.slice(name.length + 1)) : null;
            };
            const runsOf = (jobId: number) =>
                stage.scheduler.runs.list({ companyId: stage.companyId, jobId });

            const code = await stopWorker(stage.workerA);
            check.expect(code === 0, `the scheduling worker stopped cleanly (exit code ${code})`);
            let due: Awaited<ReturnType<typeof oneTimeJob>>;
            let parked: Awaited<ReturnType<typeof oneTimeJob>>;
            let parkedRunId: number;
            try {
                await stage.restartWorkerA({ SCHEDULER_ENABLED: "false" });
                const announced = linesInWorkerLog(stage.workerA, line =>
                    line.includes('"msg":"scheduler loop disabled (SCHEDULER_ENABLED)')
                );
                check.expect(
                    announced.length === 1,
                    "the only worker is back with SCHEDULER_ENABLED=false, and says so in its log"
                );
                const ready = (await (
                    await fetch(`http://127.0.0.1:${stage.workerA.port}/readyz`)
                ).json()) as { status: string; scheduler?: Record<string, unknown> };
                check.expect(
                    ready.status === "ready" &&
                        JSON.stringify(ready.scheduler) === JSON.stringify({ enabled: false }),
                    `/readyz says ${JSON.stringify(ready.scheduler)}`
                );

                // 1. A job that comes due is not taken.
                due = await oneTimeJob(stage, "E2E switch: due while off", { children: 0 });
                // 2. A run queued the way the operator CLI queues one is not sent.
                parked = await oneTimeJob(
                    stage,
                    "E2E switch: queued by hand",
                    { children: 0 },
                    { schedule: { kind: "once", at: farOff } }
                );
                const queued = await stage.scheduler.jobs.runNow(stage.companyId, parked.id, {
                    deliver: false,
                });
                parkedRunId = queued.run.id;
                // The gauges are read every 15 s on a timer of their own.
                const dueJobs = await waitUntil(
                    "the backlog gauges to show the due job",
                    async () => {
                        const value = await metric("pdr_scheduler_due_jobs");
                        return value !== null && value >= 1 ? value : null;
                    },
                    40_000,
                    1000
                );
                const lag = await metric("pdr_scheduler_oldest_due_lag_seconds");
                const pending = await metric("pdr_scheduler_pending_dispatches");
                check.expect(
                    dueJobs >= 1 && (lag ?? 0) > 0 && (pending ?? 0) >= 1,
                    `/metrics still reports the backlog with no loop running: ${dueJobs} due job(s), the oldest ${lag} s overdue, ${pending} dispatch(es) pending`
                );
                const untouched = await stage.scheduler.jobs.get(stage.companyId, due.id);
                const overdueMs =
                    (await stage.scheduler.now()).getTime() - due.nextRunAt!.getTime();
                check.expect(
                    (await runsOf(due.id)).length === 0 &&
                        untouched?.status === "active" &&
                        untouched.nextRunAt?.getTime() === due.nextRunAt!.getTime(),
                    `${Math.round(overdueMs / 1000)} s after its slot the due job has no run and is still armed for that slot`
                );
                const [parkedDispatch] = await stage.scheduler.admin.listDispatches({
                    runId: parkedRunId,
                });
                const parkedRun = await stage.scheduler.runs.get(stage.companyId, parkedRunId);
                check.expect(
                    parkedRun?.status === "queued" &&
                        parkedDispatch?.status === "pending" &&
                        parkedDispatch.attempts === 0,
                    "the run queued by hand is still queued, and its dispatch has never been tried"
                );

                // 3. What Inngest is handed still executes on this worker.
                const direct = await oneTimeJob(
                    stage,
                    "E2E switch: sent by the web app",
                    { children: 2 },
                    { schedule: { kind: "once", at: farOff } }
                );
                const started = await stage.online.jobs.runNow(stage.companyId, direct.id);
                check.expect(
                    started.created,
                    "a run started by hand is sent by whoever started it"
                );
                const done = await waitUntil(
                    "the run sent straight to Inngest to finish",
                    async () => {
                        const row = await stage.scheduler.runs.get(stage.companyId, started.run.id);
                        return row?.finishedAt ? row : null;
                    },
                    120_000
                );
                check.expect(
                    done.status === "succeeded" &&
                        done.children.length === 2 &&
                        done.children.every(child => child.status === "succeeded"),
                    `this worker executed it, children included (run ${done.id} ${done.status}): the switch stops the loops, not the functions`
                );
            } finally {
                // Whatever happened, the scenarios that follow get a worker
                // that schedules.
                await stopWorker(stage.workerA);
                await stage.restartWorkerA();
            }

            // The switch is back on.
            const caughtUp = await finishedRun(stage, due.id, 120_000);
            check.expect(
                caughtUp.status === "succeeded" &&
                    caughtUp.scheduledInstant.getTime() === due.nextRunAt!.getTime(),
                `with the loop back, the job that came due meanwhile ran for its own slot (run ${caughtUp.id}, ${caughtUp.trigger}, created ${Math.round((caughtUp.createdAt.getTime() - caughtUp.scheduledInstant.getTime()) / 1000)} s after the slot)`
            );
            const sent = await waitUntil(
                "the run queued by hand to finish",
                async () => {
                    const row = await stage.scheduler.runs.get(stage.companyId, parkedRunId);
                    return row?.finishedAt ? row : null;
                },
                120_000
            );
            const [sentDispatch] = await stage.scheduler.admin.listDispatches({ runId: sent.id });
            check.expect(
                sent.status === "succeeded" &&
                    sentDispatch?.status === "sent" &&
                    sentDispatch.attempts === 1,
                "and the run queued by hand was sent on the first try and succeeded"
            );
        },
    },
    {
        id: "observability",
        title: "The worker reports the scheduler in /readyz and /metrics",
        async run(stage: Stage, check: Check) {
            const ready = (await (
                await fetch(`http://127.0.0.1:${stage.workerA.port}/readyz`)
            ).json()) as {
                status: string;
                scheduler?: {
                    enabled: boolean;
                    lastTickAgeMs: number | null;
                    lastError: string | null;
                    lastDrainAgeMs: number | null;
                    lastDrainError: string | null;
                    lastReconcileAgeMs: number | null;
                    lastReconcileError: string | null;
                    reconciles: number;
                };
            };
            check.expect(ready.status === "ready", "/readyz says ready");
            check.expect(
                ready.scheduler?.enabled === true &&
                    ready.scheduler.lastError === null &&
                    (ready.scheduler.lastTickAgeMs ?? Infinity) < 5000,
                `/readyz reports the loop that takes slots: last pass ${ready.scheduler?.lastTickAgeMs} ms ago, no error`
            );
            check.expect(
                ready.scheduler.lastDrainError === null &&
                    (ready.scheduler.lastDrainAgeMs ?? Infinity) < 5000,
                `and the loop that sends: last pass ${ready.scheduler.lastDrainAgeMs} ms ago, no error`
            );
            check.expect(
                ready.scheduler.lastReconcileError === null &&
                    ready.scheduler.reconciles > 0 &&
                    (ready.scheduler.lastReconcileAgeMs ?? Infinity) < 12_000,
                `and the reconciler, on a loop of its own: ${ready.scheduler.reconciles} passes, the last ${ready.scheduler.lastReconcileAgeMs} ms ago (it runs every 5 s here), nothing it could not do`
            );
            const metrics = await (
                await fetch(`http://127.0.0.1:${stage.workerA.port}/metrics`)
            ).text();
            for (const name of [
                "pdr_scheduler_ticks_total",
                "pdr_scheduler_runs_created_total",
                "pdr_scheduler_dispatches_total",
                "pdr_scheduler_runs_finished_total",
                "pdr_scheduler_child_tasks_finished_total",
                "pdr_scheduler_queue_wait_seconds_count",
                "pdr_scheduler_pending_dispatches",
                "pdr_scheduler_due_jobs",
            ]) {
                check.expect(metrics.includes(name), `/metrics has ${name}`);
            }
            const finished = metrics
                .split("\n")
                .filter(line => line.startsWith("pdr_scheduler_runs_finished_total{"));
            check.fact(`runs finished, as this worker counted them: ${finished.join(" | ")}`);
        },
    },
    {
        id: "operator-cli",
        title: "The operator CLI works against the running stack: the smoke check passes through the real worker, reads print what is there, and a change without --actor is refused",
        async run(stage: Stage, check: Check) {
            const cli = (...args: string[]) => {
                const result = spawnSync(
                    path.join(ROOT, "apps/web/node_modules/.bin/tsx"),
                    ["scripts/scheduler.ts", ...args],
                    {
                        cwd: path.join(ROOT, "apps/web"),
                        env: { ...process.env, DATABASE_URL: stage.databaseUrl },
                        encoding: "utf8",
                    }
                );
                const shown = [result.stdout.trim(), result.stderr.trim()]
                    .filter(Boolean)
                    .join("\n")
                    .split("\n")
                    .map(line => `      ${line}`)
                    .join("\n");
                check.fact(`$ scheduler.ts ${args.join(" ")}   (exit ${result.status})\n${shown}`);
                return result;
            };
            const company = stage.companyId.toString();

            const smoke = cli("smoke", "--company", company, "--actor", "e2e-operator");
            check.expect(smoke.status === 0, "the smoke check exits 0");
            const report = JSON.parse(smoke.stdout) as {
                ok: boolean;
                runId: number;
                status: string;
                children: Array<{ childKey: string; status: string }>;
                timingsMs: { total: number | null };
            };
            check.expect(
                report.ok &&
                    report.status === "succeeded" &&
                    report.children.length === 2 &&
                    report.children.every(child => child.status === "succeeded"),
                `it carried a run through the worker and two children (run ${report.runId}, ${report.timingsMs.total} ms in all)`
            );
            const audit = smoke.stderr
                .split("\n")
                .find(line => line.includes('"audit":"scheduler"'));
            check.expect(
                audit?.includes('"actor":"e2e-operator"') && audit.includes('"what":"smoke"'),
                "it wrote an audit line naming who ran it"
            );

            const shown = cli("runs", "show", String(report.runId));
            const detail = JSON.parse(shown.stdout) as {
                status: string;
                children: unknown[];
                dispatches: Array<{ status: string; attempts: number }>;
            };
            check.expect(
                shown.status === 0 &&
                    detail.status === "succeeded" &&
                    detail.children.length === 2 &&
                    detail.dispatches.length === 1 &&
                    detail.dispatches[0]!.status === "sent",
                "runs show prints the run with its two child tasks and its one dispatch, sent"
            );

            const refused = cli("jobs", "pause", "1");
            check.expect(
                refused.status === 2 && refused.stderr.includes("--actor is required"),
                "a change without --actor is refused (exit 2) and nothing is changed"
            );
            const untouched = await stage.scheduler.admin.findJob(1);
            check.expect(untouched?.status !== "paused", "job 1 was not paused");

            const unknown = cli("runs", "list", "--status", "stuck");
            check.expect(
                unknown.status === 2 && unknown.stderr.includes("--status must be one of"),
                "an unknown status is refused with the list of real ones"
            );
        },
    },
    {
        id: "real-model",
        title: "An agentic run with a real model: the agent plans, delegates to child agents that work in parallel, and writes the result from what they return",
        async run(stage: Stage, check: Check) {
            const parts = [
                "Per-seat pricing: how it would work for us, its strengths and its weaknesses",
                "Usage-based pricing (per invoice): how it would work for us, its strengths and its weaknesses",
                "Flat tiers: how they would work for us, their strengths and their weaknesses",
            ];
            const job = await stage.scheduler.jobs.create({
                companyId: stage.companyId,
                subapp: "scheduler",
                workflow: "brief",
                name: "E2E real-model brief",
                schedule: { kind: "once", at: await stage.scheduler.now() },
                input: {
                    goal: "We are a 10-person startup selling invoicing software to mid-market finance teams. Decide how to price it, and recommend one model.",
                    audience: "the two founders",
                    parts,
                },
                allowPartialResults: true,
                runTimeoutSeconds: 900,
                childTimeoutSeconds: 300,
            });
            const run = await finishedRun(stage, job.id, 900_000);
            reportModelRun(run, check);
            check.expect(
                run.children.length === parts.length,
                `the agent's plan was saved as ${run.children.length} child tasks, one per part (${run.children.map(child => child.childKey).join(", ")})`
            );
            const delivered = run.children.filter(child => child.status === "succeeded");
            check.expect(
                delivered.length >= 2,
                `${delivered.length} of ${run.children.length} child agents delivered`
            );
            check.expect(
                delivered.every(child => (child.usage?.modelCalls ?? 0) >= 1 && child.modelId),
                "each of them called the model itself and recorded its own usage"
            );
            const starts = run.children.map(child => child.startedAt!.getTime());
            const ends = run.children.map(child => (child.finishedAt ?? run.finishedAt!).getTime());
            const overlap = Math.min(...ends) - Math.max(...starts);
            check.expect(
                overlap > 0,
                `the child agents worked at the same time (all ${run.children.length} were running together for ${overlap} ms)`
            );
            check.expect(
                run.waitingSince !== null && run.finishedAt! > run.waitingSince,
                "the parent waited for them, then ran its last phase"
            );
            check.expect(
                (run.usage?.modelCalls ?? 0) >= 2,
                `the parent called the model for the plan and again for the result (${run.usage?.modelCalls} calls)`
            );
            check.expect(
                run.status === (delivered.length === run.children.length ? "succeeded" : "partial"),
                `the run ended ${run.status}`
            );
            reportBrief(run, check);
        },
    },
    {
        id: "real-model-direct",
        title: "An agentic run with a real model on one plain question: the agent may answer it without delegating",
        async run(stage: Stage, check: Check) {
            const job = await stage.scheduler.jobs.create({
                companyId: stage.companyId,
                subapp: "scheduler",
                workflow: "brief",
                name: "E2E real-model question",
                schedule: { kind: "once", at: await stage.scheduler.now() },
                input: {
                    goal: "In two or three sentences: what is the difference between annual recurring revenue and annual contract value?",
                    audience: "a new sales hire",
                },
                runTimeoutSeconds: 600,
                childTimeoutSeconds: 300,
            });
            const run = await finishedRun(stage, job.id, 600_000);
            reportModelRun(run, check);
            check.expect(run.status === "succeeded", `the run succeeded (status ${run.status})`);
            check.fact(
                run.children.length === 0
                    ? "the agent answered directly: no child tasks"
                    : `the agent chose to delegate to ${run.children.length} child task(s)`
            );
            reportBrief(run, check);
        },
    },
];

// ── Main ─────────────────────────────────────────────────────────────────────

async function main(): Promise<number> {
    mkdirSync(LOG_DIR, { recursive: true });
    const selected = scenarios.filter(scenario => {
        if (only) return only.has(scenario.id);
        return !scenario.id.startsWith("real-model") || flags["real-model"];
    });
    if (selected.length === 0) throw new Error(`no scenario matches --only ${flags.only}`);

    log(`# Scheduler end-to-end — ${new Date().toISOString()}`);
    const dirty = run("git", ["status", "--porcelain"]).trim().length > 0;
    log(
        `git ${run("git", ["rev-parse", "--short", "HEAD"]).trim()} on ${run("git", ["rev-parse", "--abbrev-ref", "HEAD"]).trim()}${dirty ? ", with uncommitted changes on top" : ", nothing uncommitted"}`
    );

    const admin = createDb({ url: ADMIN_URL, maxConnections: 1 });
    let handle: Db | undefined;
    let workerA: Worker | undefined;
    let containerStarted = false;
    const verdicts: Verdict[] = [];
    try {
        await admin.client.unsafe(`CREATE DATABASE ${DB_NAME}`);
        const databaseUrl = ADMIN_URL.replace(/\/[^/?]+(\?|$)/, `/${DB_NAME}$1`);
        run("node", ["packages/store/scripts/migrate.mjs"], { MIGRATE_DATABASE_URL: databaseUrl });
        run("node", ["packages/store/scripts/migrate.mjs", "--set=product"], {
            MIGRATE_DATABASE_URL: databaseUrl,
        });
        log(`database ${DB_NAME}: created, both migration sets applied`);

        const inngestPort = await freePort();
        const workerPort = await freePort();
        run("docker", [
            "run",
            "-d",
            "--name",
            CONTAINER,
            "-p",
            `127.0.0.1:${inngestPort}:8288`,
            "--add-host=host.docker.internal:host-gateway",
            "-e",
            "DO_NOT_TRACK=1",
            INNGEST_IMAGE,
            "inngest",
            "dev",
            "-u",
            `http://host.docker.internal:${workerPort}/api/inngest`,
            "--no-discovery",
        ]);
        containerStarted = true;
        log(`inngest: ${INNGEST_IMAGE} dev server on :${inngestPort} (container ${CONTAINER})`);

        // The worker inherits this process's environment, so CHAT_BASE_URL and
        // CHAT_API_KEY reach it when the real-model scenario is asked for.
        const start = (extraEnv: Record<string, string> = {}) =>
            startWorker("worker-a", workerPort, databaseUrl, inngestPort, extraEnv);
        workerA = start();
        await workerReady(workerA);
        const functions = await inngestSynced(inngestPort, workerPort);
        log(
            `worker: real apps/worker process on :${workerPort}, registered ${functions} functions with Inngest`
        );

        handle = createDb({ url: databaseUrl, maxConnections: 4 });
        const rows = await handle.client`
            INSERT INTO pdr_ai_v2_company (name, "numberOfEmployees")
            VALUES ('scheduler-e2e', '1') RETURNING id`;
        // What the web app's publisher sends (~/server/scheduler/publisher,
        // pinned by __tests__/server/scheduler-publisher.test.ts), posted to
        // Inngest's event endpoint.
        const sendToInngest = async (event: {
            id?: string;
            name: string;
            data: Record<string, unknown>;
        }) => {
            const response = await fetch(`http://127.0.0.1:${inngestPort}/e/local`, {
                method: "POST",
                headers: { "content-type": "application/json" },
                body: JSON.stringify(event),
            });
            if (!response.ok) throw new Error(`Inngest refused the event (${response.status})`);
        };
        const registry = createWorkflowRegistry([...builtinWorkflows]);
        const stage: Stage = {
            handle,
            companyId: BigInt(rows[0]!.id as string | number),
            databaseUrl,
            inngestPort,
            workerA,
            scheduler: createScheduler({
                db: handle.db,
                registry,
                // This process only creates jobs and reads rows. Runs are
                // created and sent to Inngest by the worker's own loops.
                publisher: {
                    publish: () => Promise.reject(new Error("the harness does not publish")),
                },
            }),
            online: createScheduler({
                db: handle.db,
                registry,
                publisher: {
                    publish: message =>
                        sendToInngest({
                            id: message.eventId,
                            name: SCHEDULER_RUN_EVENT,
                            data: {
                                runId: message.runId,
                                companyId: message.companyId.toString(),
                                generation: message.generation,
                            },
                        }),
                    cancel: cancelled =>
                        sendToInngest({
                            name: SCHEDULER_RUN_CANCELLED_EVENT,
                            data: {
                                runId: cancelled.runId,
                                companyId: cancelled.companyId.toString(),
                            },
                        }),
                },
            }),
            async restartWorkerA(extraEnv = {}) {
                stage.workerA = start(extraEnv);
                workerA = stage.workerA;
                await workerReady(stage.workerA);
                await inngestSynced(inngestPort, workerPort);
            },
        };
        log("");

        for (const scenario of selected) {
            const check = new Check();
            const startedAt = Date.now();
            let error: string | undefined;
            try {
                await scenario.run(stage, check);
            } catch (caught) {
                error = caught instanceof Error ? caught.message : String(caught);
            }
            const verdict: Verdict = {
                id: scenario.id,
                title: scenario.title,
                ok: error === undefined,
                facts: check.facts,
                error,
                seconds: Math.round((Date.now() - startedAt) / 100) / 10,
            };
            verdicts.push(verdict);
            log(
                `[${verdict.ok ? "PASS" : "FAIL"}] ${scenario.id} — ${scenario.title} (${verdict.seconds} s)`
            );
            for (const fact of verdict.facts) log(`    ${fact}`);
            if (error) log(`    ✗ ${error}`);
            log("");
        }

        // A clean stop is part of the contract.
        signalWorker(stage.workerA, "SIGTERM");
        const code = await Promise.race([stage.workerA.exit, sleep(45_000).then(() => -1)]);
        log(`worker stopped on SIGTERM with exit code ${code}`);
        if (code !== 0) {
            verdicts.push({
                id: "shutdown",
                title: "The worker stops cleanly on SIGTERM",
                ok: false,
                facts: [],
                error: `exit code ${code}`,
                seconds: 0,
            });
        }
        workerA = undefined;
    } finally {
        if (workerA) signalWorker(workerA, "SIGKILL");
        await handle?.close().catch(() => undefined);
        if (flags.keep) {
            log(`kept: database ${DB_NAME}, container ${CONTAINER}`);
        } else {
            if (containerStarted) spawnSync("docker", ["rm", "-f", CONTAINER]);
            await admin.client
                .unsafe(`DROP DATABASE IF EXISTS ${DB_NAME} WITH (FORCE)`)
                .catch(() => undefined);
        }
        await admin.close().catch(() => undefined);
    }

    const failed = verdicts.filter(verdict => !verdict.ok);
    log(
        `# ${verdicts.length - failed.length} of ${verdicts.length} passed${failed.length ? `; failed: ${failed.map(v => v.id).join(", ")}` : ""}`
    );
    log(`worker logs: ${path.join(LOG_DIR, `scheduler-e2e-${STAMP}-worker-a.log`)}`);
    return failed.length === 0 ? 0 : 1;
}

main().then(
    code => {
        process.exitCode = code;
    },
    error => {
        console.error(error instanceof Error ? (error.stack ?? error.message) : error);
        process.exitCode = 1;
    }
);
