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

// ── Scenarios ────────────────────────────────────────────────────────────────

interface Stage {
    scheduler: Scheduler;
    handle: Db;
    companyId: bigint;
    databaseUrl: string;
    inngestPort: number;
    workerA: Worker;
    restartWorkerA(): Promise<void>;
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
        schedule: { kind: "once", at: new Date() },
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
                // ahead so the two loops' rhythms cannot line up against it. At
                // least three waves, and more until each loop has created some of
                // the runs: if one worker took them all, nothing was contested.
                const jobIds: number[] = [];
                let waves = 0;
                let byFirst = 0;
                let bySecond = 0;
                while (waves < 12 && (waves < 3 || byFirst === 0 || bySecond === 0)) {
                    const at = new Date(Date.now() + 800 + Math.floor(Math.random() * 1000));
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
                signalWorker(second, "SIGTERM");
                const code = await Promise.race([second.exit, sleep(45_000).then(() => -1)]);
                check.fact(`second worker stopped on SIGTERM with exit code ${code}`);
                if (code === -1) signalWorker(second, "SIGKILL");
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
                    `the next send is due ${Math.round((nextAttemptAt - Date.now()) / 1000)} s from now (${iso(pendingDispatch.nextAttemptAt)})`
                );

                run("docker", ["start", CONTAINER]);
                await inngestSynced(stage.inngestPort, stage.workerA.port);
                const margin = nextAttemptAt - Date.now();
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
            // "running" is set when a child is claimed; its work starts with
            // the step after that. Three seconds on, both are well into their
            // minute (cancelled any sooner, a child may simply never start).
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
                                '"msg":"scheduler stopped a child: its run was cancelled"'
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
                };
            };
            check.expect(ready.status === "ready", "/readyz says ready");
            check.expect(
                ready.scheduler?.enabled === true &&
                    ready.scheduler.lastError === null &&
                    (ready.scheduler.lastTickAgeMs ?? Infinity) < 5000,
                `/readyz reports the loop: last pass ${ready.scheduler?.lastTickAgeMs} ms ago, no error`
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
                schedule: { kind: "once", at: new Date() },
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
                schedule: { kind: "once", at: new Date() },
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
        const start = () => startWorker("worker-a", workerPort, databaseUrl, inngestPort);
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
        const stage: Stage = {
            handle,
            companyId: BigInt(rows[0]!.id as string | number),
            databaseUrl,
            inngestPort,
            workerA,
            scheduler: createScheduler({
                db: handle.db,
                registry: createWorkflowRegistry([...builtinWorkflows]),
                // This process only creates jobs and reads rows. Runs are
                // created and sent to Inngest by the worker's own loop.
                publisher: {
                    publish: () => Promise.reject(new Error("the harness does not publish")),
                },
            }),
            async restartWorkerA() {
                stage.workerA = start();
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
