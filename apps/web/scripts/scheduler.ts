/**
 * Operator CLI for the scheduler (ADR-017; docs/runbooks/scheduler.md).
 *
 * Needs only DATABASE_URL: it builds the scheduler straight on a database
 * connection, with no engine boot, chat endpoint or Inngest credentials, so
 * it works in the middle of an incident. It never sends anything to Inngest
 * itself — what it queues, the running worker delivers on its next pass.
 *
 * Reads print JSON to stdout. Anything that changes state needs --actor and
 * writes one audit line to stderr.
 */
import { config } from "dotenv";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createDb } from "@launchstack/store/client";
import {
    JOB_STATUSES,
    RUN_STATUSES,
    builtinWorkflows,
    createScheduler,
    createWorkflowRegistry,
    type JobStatus,
    type RunStatus,
    type Scheduler,
} from "@launchstack/scheduler";

import { subappWorkflows } from "../src/server/scheduler/workflows";

process.env.DOTENV_CONFIG_QUIET = "true";
config({ path: fileURLToPath(new URL("../../../.env", import.meta.url)), quiet: true });

const usage = `Usage: pnpm --filter @launchstack/web exec tsx scripts/scheduler.ts <command>

Read-only:
  summary                                   job and run counts, and what is waiting
  workflows                                 the workflows this build can run
  jobs list [--company <id>] [--subapp <s>] [--status <s>] [--limit <N>]
  jobs show <jobId>
  runs list [--company <id>] [--job <id>] [--status <s>] [--limit <N>]
  runs show <runId>                         a run with its child tasks and dispatches
  dispatches list [--status pending|sent|abandoned] [--run <id>] [--limit <N>]

Changes state (each needs --actor <name>):
  jobs pause <jobId>
  jobs resume <jobId>
  jobs archive <jobId>
  jobs run-now <jobId>                      queue one run now, outside the schedule
  runs cancel <runId> [--reason <text>]
  runs redispatch <runId>                   hand a queued run to Inngest again
  dispatches retry <dispatchId>             make a pending dispatch due now
  smoke --company <id> [--children <N>] [--wait <seconds>]
                                            run the built-in no-model check end to end
                                            through the running worker; exits 1 if it fails

Statuses: jobs ${JOB_STATUSES.join("|")}
          runs ${RUN_STATUSES.join("|")}`;

class UsageError extends Error {}

function positiveInt(raw: string | undefined, name: string): number {
    if (!raw || !/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) <= 0) {
        throw new UsageError(`${name} must be a positive whole number`);
    }
    return Number(raw);
}

function companyOf(raw: string | undefined, required: boolean): bigint | undefined {
    if (raw === undefined) {
        if (required) throw new UsageError("--company is required");
        return undefined;
    }
    if (!/^\d+$/.test(raw) || BigInt(raw) <= 0n) {
        throw new UsageError("--company must be a positive whole number");
    }
    return BigInt(raw);
}

function oneOf<T extends string>(
    raw: string | undefined,
    allowed: readonly T[],
    name: string
): T | undefined {
    if (raw === undefined) return undefined;
    if (!(allowed as readonly string[]).includes(raw)) {
        throw new UsageError(`${name} must be one of ${allowed.join(", ")}`);
    }
    return raw as T;
}

const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));

/** Queue a smoke run and wait for the worker to carry it through. */
async function smoke(
    scheduler: Scheduler,
    companyId: bigint,
    options: { children: number; waitSeconds: number; actor: string }
): Promise<{ ok: boolean; report: unknown }> {
    // The scheduler's own time, which is the database's: this machine's clock
    // may differ from the worker's, and a job set for "now" by a fast clock
    // would not be due yet as far as the worker is concerned.
    const startedAt = await scheduler.now();
    const job = await scheduler.jobs.create({
        companyId,
        subapp: "scheduler",
        workflow: "smoke",
        name: `Smoke check by ${options.actor}`,
        schedule: { kind: "once", at: startedAt },
        input: { children: options.children, note: `smoke by ${options.actor}` },
        runTimeoutSeconds: Math.max(30, options.waitSeconds),
        childTimeoutSeconds: Math.max(10, options.waitSeconds),
    });
    const deadline = Date.now() + options.waitSeconds * 1000;
    let run = (await scheduler.runs.list({ companyId, jobId: job.id }))[0];
    while (Date.now() < deadline) {
        run = (await scheduler.runs.list({ companyId, jobId: job.id }))[0];
        if (run && !["queued", "running", "waiting_for_children"].includes(run.status)) break;
        await sleep(250);
    }
    const full = run ? await scheduler.runs.get(companyId, run.id) : null;
    // The check's job has served its purpose: take it out of use, so that it
    // can neither fire later (when no run was created) nor sit in the
    // workspace's list of jobs. Its run stays, as the record of the check.
    await scheduler.jobs.archive(companyId, job.id).catch(() => undefined);
    const ms = (from: Date | null | undefined, to: Date | null | undefined) =>
        from && to ? to.getTime() - from.getTime() : null;
    const ok = full?.status === "succeeded";
    return {
        ok,
        report: {
            ok,
            jobId: job.id,
            runId: full?.id ?? null,
            status: full?.status ?? "no run was created — is the worker's scheduler loop running?",
            errorCode: full?.errorCode ?? null,
            errorMessage: full?.errorMessage ?? null,
            children: full?.children.map(child => ({
                childKey: child.childKey,
                status: child.status,
                startedAt: child.startedAt,
                finishedAt: child.finishedAt,
            })),
            timingsMs: {
                slotToRunCreated: ms(startedAt, full?.createdAt),
                createdToClaimed: ms(full?.createdAt, full?.startedAt),
                claimedToFinished: ms(full?.startedAt, full?.finishedAt),
                total: ms(startedAt, full?.finishedAt),
            },
            result: full?.result ?? null,
            hint: ok
                ? undefined
                : "See docs/runbooks/scheduler.md, 'A run stays queued'. A run that never leaves queued usually means the worker is not registered with Inngest.",
        },
    };
}

async function main(): Promise<number> {
    const { values, positionals } = parseArgs({
        allowPositionals: true,
        options: {
            company: { type: "string" },
            subapp: { type: "string" },
            status: { type: "string" },
            job: { type: "string" },
            run: { type: "string" },
            limit: { type: "string" },
            actor: { type: "string" },
            reason: { type: "string" },
            children: { type: "string" },
            wait: { type: "string" },
            help: { type: "boolean", short: "h" },
        },
    });
    if (values.help || positionals.length === 0) {
        console.log(usage);
        return 0;
    }
    const [group, action, rawId, ...extra] = positionals;
    const command = [group, action].filter(Boolean).join(" ");
    if (extra.length > 0) throw new UsageError(usage);

    const limit = values.limit === undefined ? undefined : positiveInt(values.limit, "--limit");
    const actor = values.actor?.trim();
    const needsActor = () => {
        if (!actor || actor.length > 256) {
            throw new UsageError(
                "--actor is required (who is doing this) and at most 256 characters"
            );
        }
        return actor;
    };
    const audit = (what: string, detail: Record<string, unknown>) =>
        console.error(
            JSON.stringify({
                audit: "scheduler",
                at: new Date().toISOString(),
                actor,
                what,
                ...detail,
            })
        );

    const url = process.env.DATABASE_URL;
    if (!url) throw new UsageError("DATABASE_URL is required");
    const handle = createDb({ url, maxConnections: 2 });
    try {
        const scheduler = createScheduler({
            db: handle.db,
            registry: createWorkflowRegistry([...builtinWorkflows, ...subappWorkflows]),
            // The CLI never talks to Inngest; the running worker delivers.
            publisher: {
                publish: () =>
                    Promise.reject(new Error("the operator CLI does not deliver to Inngest")),
            },
        });
        const { admin } = scheduler;
        let result: unknown;
        let exitCode = 0;

        switch (command) {
            case "summary": {
                result = { ...(await admin.summary()), waiting: await scheduler.backlog() };
                break;
            }
            case "workflows": {
                result = scheduler.registry.list().map(workflow => ({
                    subapp: workflow.subapp,
                    name: workflow.name,
                    version: workflow.version,
                    description: workflow.description ?? null,
                    usesModel: workflow.agent !== undefined,
                }));
                break;
            }
            case "jobs list": {
                if (rawId) throw new UsageError(usage);
                result = await admin.listJobs({
                    companyId: companyOf(values.company, false),
                    subapp: values.subapp,
                    status: oneOf<JobStatus>(values.status, JOB_STATUSES, "--status"),
                    limit,
                });
                break;
            }
            case "jobs show": {
                result = await admin.findJob(positiveInt(rawId, "jobId"));
                if (!result) throw new UsageError(`No job ${rawId}`);
                break;
            }
            case "jobs pause":
            case "jobs resume":
            case "jobs archive":
            case "jobs run-now": {
                needsActor();
                const job = await admin.findJob(positiveInt(rawId, "jobId"));
                if (!job) throw new UsageError(`No job ${rawId}`);
                if (action === "pause") result = await scheduler.jobs.pause(job.companyId, job.id);
                else if (action === "resume") {
                    result = await scheduler.jobs.resume(job.companyId, job.id);
                } else if (action === "archive") {
                    result = await scheduler.jobs.archive(job.companyId, job.id);
                } else {
                    result = await scheduler.jobs.runNow(job.companyId, job.id, { deliver: false });
                }
                audit(command, { jobId: job.id, companyId: job.companyId.toString() });
                break;
            }
            case "runs list": {
                if (rawId) throw new UsageError(usage);
                result = await admin.listRuns({
                    companyId: companyOf(values.company, false),
                    jobId: values.job === undefined ? undefined : positiveInt(values.job, "--job"),
                    status: oneOf<RunStatus>(values.status, RUN_STATUSES, "--status"),
                    limit,
                });
                break;
            }
            case "runs show": {
                const runId = positiveInt(rawId, "runId");
                const run = await admin.findRun(runId);
                if (!run) throw new UsageError(`No run ${rawId}`);
                result = { ...run, dispatches: await admin.listDispatches({ runId }) };
                break;
            }
            case "runs cancel": {
                needsActor();
                const run = await admin.findRun(positiveInt(rawId, "runId"));
                if (!run) throw new UsageError(`No run ${rawId}`);
                result = await scheduler.runs.cancel(
                    run.companyId,
                    run.id,
                    values.reason?.trim() ?? `Cancelled by ${actor}`
                );
                audit(command, { runId: run.id, companyId: run.companyId.toString() });
                break;
            }
            case "runs redispatch": {
                needsActor();
                const runId = positiveInt(rawId, "runId");
                result = await admin.redispatchRun(runId);
                audit(command, { runId });
                break;
            }
            case "dispatches list": {
                if (rawId) throw new UsageError(usage);
                result = await admin.listDispatches({
                    status: oneOf(
                        values.status,
                        ["pending", "sent", "abandoned"] as const,
                        "--status"
                    ),
                    runId: values.run === undefined ? undefined : positiveInt(values.run, "--run"),
                    limit,
                });
                break;
            }
            case "dispatches retry": {
                needsActor();
                const dispatchId = positiveInt(rawId, "dispatchId");
                const retried = await admin.retryDispatchNow(dispatchId);
                result = { dispatchId, retried };
                if (!retried) exitCode = 1;
                audit(command, { dispatchId, retried });
                break;
            }
            case "smoke": {
                if (action) throw new UsageError(usage);
                const who = needsActor();
                const companyId = companyOf(values.company, true)!;
                const children =
                    values.children === undefined ? 2 : Number.parseInt(values.children, 10);
                if (!Number.isInteger(children) || children < 0 || children > 8) {
                    throw new UsageError("--children must be between 0 and 8");
                }
                const waitSeconds =
                    values.wait === undefined ? 120 : positiveInt(values.wait, "--wait");
                audit(command, { companyId: companyId.toString(), children });
                const outcome = await smoke(scheduler, companyId, {
                    children,
                    waitSeconds,
                    actor: who,
                });
                result = outcome.report;
                if (!outcome.ok) exitCode = 1;
                break;
            }
            default:
                throw new UsageError(usage);
        }

        console.log(
            JSON.stringify(
                result,
                (_key, value: unknown) => (typeof value === "bigint" ? value.toString() : value),
                2
            )
        );
        return exitCode;
    } finally {
        await handle.close();
    }
}

try {
    process.exitCode = await main();
} catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = error instanceof UsageError ? 2 : 1;
}
