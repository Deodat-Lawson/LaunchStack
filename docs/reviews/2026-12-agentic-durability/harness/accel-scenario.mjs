#!/usr/bin/env node
/**
 * One Accelerators chaos scenario against the live stack.
 *   node accel-scenario.mjs <name> '<rules-json>' [programs=10] [timeoutSec=120] [--kill-after=<sec>] [--restart-after=<sec>]
 * Seeds a fresh company, sets the fake model's rules, clicks Score, polls the run,
 * optionally SIGKILLs the worker mid-run and restarts it, then reports the run,
 * its children, dispatches, the paid model calls and the AI usage recorded.
 */
import { execFileSync, execSync } from "node:child_process";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

// HARNESS_DIR: this folder (fake model, stack.sh, run/ state). WORKTREE: a checkout of
// accelerators/integration with accel-seed.ts copied into apps/worker/e2e-scratch/.
const H = process.env.HARNESS_DIR ?? dirname(fileURLToPath(import.meta.url));
const WT = process.env.WORKTREE ?? process.cwd();
const [name, rulesJson = "[]", programsArg = "10", timeoutArg = "120", ...flags] =
    process.argv.slice(2);
const killAfter = Number(flags.find(f => f.startsWith("--kill-after="))?.split("=")[1] ?? NaN);
const restartAfter = Number(
    flags.find(f => f.startsWith("--restart-after="))?.split("=")[1] ?? NaN
);
const secondClick = flags.includes("--second-click");
const DB = process.env.E2E_DB ?? "ls_e2e_accel";

const sh = cmd =>
    execSync(cmd, { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], shell: "/bin/bash" });
const tsx = args =>
    sh(
        `cd ${WT}/apps/worker && source ${H}/run/worker.env && npx tsx e2e-scratch/accel-seed.ts ${args} 2>/dev/null | grep -v '^\\[' | tail -1`
    ).trim();
const psql = q =>
    execFileSync(
        "psql",
        ["-U", "postgres", "-h", "127.0.0.1", "-d", DB, "-At", "-F", "\t", "-c", q],
        {
            encoding: "utf8",
        }
    ).trim();
const fake = async (path, body) =>
    (
        await fetch(`http://127.0.0.1:8091${path}`, {
            method: body === undefined ? "GET" : "POST",
            headers: { "Content-Type": "application/json" },
            body: body === undefined ? undefined : JSON.stringify(body),
        })
    )
        .json()
        .catch(() => null);

const t0 = Date.now();
const elapsed = () => ((Date.now() - t0) / 1000).toFixed(1) + "s";

const marker = `E2E-${name}-${Date.now()}`;
await fake("/__rules", {
    rules: JSON.parse(rulesJson).map(rule => ({
        ...rule,
        match: { ...(rule.match ?? {}), text: marker },
    })),
});
const seed = JSON.parse(tsx(`seed ${marker}`));
let started;
let secondResult = null;
try {
    started = JSON.parse(tsx(`match ${seed.companyId} ${seed.userId} ${programsArg}`));
} catch (e) {
    console.log(JSON.stringify({ name, error: "match failed", detail: String(e).slice(0, 400) }));
    process.exit(1);
}
const runId = started.id;
let killed = false;
let restarted = false;
let view = started;
const timeline = [[elapsed(), view.status, `${view.progress.done}/${view.progress.total}`]];
while ((Date.now() - t0) / 1000 < Number(timeoutArg)) {
    await new Promise(r => setTimeout(r, Number(process.env.POLL_MS ?? 5000)));
    if (!killed && Number.isFinite(killAfter) && (Date.now() - t0) / 1000 >= killAfter) {
        sh(`${H}/stack.sh worker-kill`);
        killed = true;
        timeline.push([elapsed(), "WORKER KILLED"]);
    }
    if (
        killed &&
        !restarted &&
        Number.isFinite(restartAfter) &&
        (Date.now() - t0) / 1000 >= restartAfter
    ) {
        sh(
            `${H}/stack.sh worker-start ${WT} ${DB} CHAT_MODELS_CONFIG=${WT}/apps/web/config/chat-models.yaml`
        );
        restarted = true;
        timeline.push([elapsed(), "WORKER RESTARTED"]);
    }
    if (secondClick && !secondResult && (Date.now() - t0) / 1000 >= 2) {
        try {
            secondResult = tsx(`match ${seed.companyId} ${seed.userId} ${programsArg} rescore`);
        } catch (e) {
            secondResult = String(e.stderr ?? e).slice(0, 300);
        }
    }
    const [st, done, total] = psql(
        `select r.status, (select count(*) from pdr_ai_v2_scheduler_child_tasks c where c.run_id=r.id and c.status not in ('pending','running')), (select count(*) from pdr_ai_v2_scheduler_child_tasks c where c.run_id=r.id) from pdr_ai_v2_scheduler_runs r where r.id=${runId}`
    ).split("\t");
    view = { ...view, status: st, progress: { done: Number(done), total: Number(total) } };
    const last = timeline[timeline.length - 1];
    const stamp = `${view.status} ${done}/${total}`;
    if (last[1] + " " + last[2] !== stamp)
        timeline.push([elapsed(), view.status, `${done}/${total}`]);
    if (
        [
            "succeeded",
            "failed",
            "partial",
            "cancelled",
            "timed_out",
            "partially_succeeded",
        ].includes(view.status)
    )
        break;
}
try {
    view = JSON.parse(tsx(`run ${seed.companyId} ${seed.userId} ${runId}`));
} catch {}
const calls = (await fake("/__log")) ?? [];
const chat = calls.filter(c => c.kind === "chat" && c.marker === marker);
const runRow = psql(
    `select status, error_code, coalesce(left(error_message,160),''), usage::text from pdr_ai_v2_scheduler_runs where id=${runId}`
);
const children = psql(
    `select child_key, status, attempts, coalesce(error_code,''), coalesce(left(error_message,140),''), timeout_seconds, late from pdr_ai_v2_scheduler_child_tasks where run_id=${runId} order by position`
);
const dispatches = psql(
    `select generation, status, attempts, coalesce(left(last_error,120),'') from pdr_ai_v2_scheduler_dispatches where run_id=${runId} order by id`
);
const job = psql(
    `select j.status, coalesce(left(j.last_error,120),'') from pdr_ai_v2_scheduler_jobs j join pdr_ai_v2_scheduler_runs r on r.job_id=j.id where r.id=${runId}`
);
const matches = psql(
    `select count(*) from pdr_ai_v2_accelerator_company_matches where company_id=${seed.companyId}`
);
const usage = psql(
    `select coalesce(sum(calls),0) || ' calls / ' || coalesce(sum(input_tokens+output_tokens),0) || ' tok' from pdr_ai_v2_ai_usage_daily where company_id=${seed.companyId}`
).trim();
console.log(
    JSON.stringify(
        {
            name,
            runId,
            final: {
                status: view.status,
                summary: view.summary,
                errorCode: view.errorCode,
                progress: view.progress,
            },
            timeline,
            modelCalls: chat.length,
            modelCallModes: chat.reduce(
                (acc, c) => ((acc[c.mode] = (acc[c.mode] ?? 0) + 1), acc),
                {}
            ),
            runRow,
            children: children.split("\n"),
            dispatches: dispatches.split("\n"),
            job,
            savedMatches: Number(matches),
            aiUsageRecorded: usage,
            secondClick: secondResult,
        },
        null,
        1
    )
);
