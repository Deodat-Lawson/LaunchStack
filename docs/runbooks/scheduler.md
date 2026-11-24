# Runbook: Scheduler and Job Execution

The scheduler (ADR-017) turns due jobs into runs and has agents carry them
out. `apps/worker` does all of it: a loop finds due jobs and hands their runs
to Inngest, and two Inngest functions the worker serves (`scheduler-run`,
`scheduler-child-task`) execute them. Postgres is the record throughout.

| Table                             | Holds                                                      |
| --------------------------------- | ---------------------------------------------------------- |
| `pdr_ai_v2_scheduler_jobs`        | a schedule and what to run; `next_run_at` is the next slot |
| `pdr_ai_v2_scheduler_runs`        | one row per slot: status, result, error                    |
| `pdr_ai_v2_scheduler_child_tasks` | the tasks a run delegated, with each child's own outcome   |
| `pdr_ai_v2_scheduler_dispatches`  | the outbox: runs on their way to Inngest                   |

The CLI below needs only `DATABASE_URL`. From a checkout of the repository:

```bash
pnpm --filter @launchstack/web exec tsx scripts/scheduler.ts --help
```

In a deployment, run it in the worker container, which has the source and
`DATABASE_URL` already (the app container is a built Next server and has
neither the scripts nor `tsx`):

```bash
docker compose exec worker sh -c 'cd /app/apps/web && node_modules/.bin/tsx scripts/scheduler.ts --help'
```

The commands below are written as `scheduler.ts <command>`; put either
prefix in front.

Reads print JSON. Anything that changes state needs `--actor <your name>` and
writes one audit line to stderr.

## Health signals

- `GET :8020/readyz` on the worker includes
  `"scheduler": {"enabled": true, "lastTickAgeMs": 812, "lastError": null, "ticks": 5120}`.
  `lastTickAgeMs` should stay near `SCHEDULER_TICK_MS` (5000 by default). A
  value that keeps growing means the loop is stuck; `lastError` says what the
  last pass threw. The probe still answers 200: a stalled scheduler must not
  take ingestion out of rotation.
- `GET :8020/metrics` (bearer `METRICS_SCRAPE_TOKEN`):

  | Metric                                                                                  | Watch for                                                                       |
  | --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
  | `pdr_scheduler_due_jobs`, `pdr_scheduler_oldest_due_lag_seconds`                        | due jobs piling up: the loop is off, stuck, or cannot reach the database        |
  | `pdr_scheduler_pending_dispatches`, `pdr_scheduler_oldest_pending_dispatch_age_seconds` | runs not reaching Inngest                                                       |
  | `pdr_scheduler_dispatches_total{result="failed"}`                                       | sends failing (Inngest down, wrong event key)                                   |
  | `pdr_scheduler_queue_wait_seconds`                                                      | time from run created to claimed; high means Inngest is slow to start functions |
  | `pdr_scheduler_active_runs{status}`                                                     | runs in `queued` / `running` / `waiting_for_children`                           |
  | `pdr_scheduler_runs_finished_total{subapp,status}`                                      | failure and timeout rates per subapp                                            |
  | `pdr_scheduler_reconciled_total{action}`                                                | `redispatched`, `expired`, `timed_out`: each is a run the normal path lost      |
  | `pdr_scheduler_slots_skipped_total`, `pdr_scheduler_jobs_paused_total`                  | slots skipped after a gap; jobs the scheduler paused                            |

- Worker logs are JSON lines. Every run has a `traceId`; filter on it, or on
  `runId`, to follow one run from "scheduler created a run" to "scheduler run
  finished".

## After a deploy: the smoke check

```bash
pnpm --filter @launchstack/web exec tsx scripts/scheduler.ts smoke --company <workspace id> --actor <you>
```

It creates a one-time job on the built-in `scheduler/smoke` workflow (no
model, no cost), lets the running worker pick it up, and waits. It passes
only if the whole path works: the loop created the run, the dispatch reached
Inngest, Inngest called the worker, two children ran through `step.invoke`,
and the result was recorded. It prints the timings of each leg and exits 1
on failure. Use `--children 0` to check the path without delegation.

A new function has to be known to Inngest before it can run. Production's
`inngest start` re-reads the worker every 60 seconds (`--poll-interval=60`);
if the check fails right after a deploy with the run stuck in `queued`, wait a
minute and try again before looking further.

## Looking at what is there

```bash
scheduler.ts summary                              # counts by status, and what is waiting
scheduler.ts workflows                            # what this build can run
scheduler.ts jobs list --status active --limit 50
scheduler.ts jobs show <jobId>
scheduler.ts runs list --status failed --limit 20
scheduler.ts runs show <runId>                    # with child tasks and dispatches
scheduler.ts dispatches list --status pending
```

The same in SQL:

```sql
-- What is overdue right now
SELECT id, company_id, subapp, workflow, name, next_run_at, now() - next_run_at AS late
FROM pdr_ai_v2_scheduler_jobs
WHERE status = 'active' AND next_run_at <= now()
ORDER BY next_run_at;

-- A job's history, newest slot first
SELECT id, scheduled_instant, trigger, status, missed_slots, error_code, started_at, finished_at
FROM pdr_ai_v2_scheduler_runs WHERE job_id = <jobId> ORDER BY scheduled_instant DESC LIMIT 50;

-- A run's children
SELECT child_key, status, late, attempts, error_code, started_at, timed_out_at, finished_at
FROM pdr_ai_v2_scheduler_child_tasks WHERE run_id = <runId> ORDER BY position;

-- Runs on their way to Inngest
SELECT d.id, d.run_id, d.generation, d.attempts, d.next_attempt_at, d.last_error, d.event_id
FROM pdr_ai_v2_scheduler_dispatches d WHERE d.status = 'pending' ORDER BY d.next_attempt_at;
```

## A job did not run

1. `jobs show <jobId>`. Check `status`:
   - `paused` with a `lastError` — the scheduler paused it because it could
     not evaluate the stored schedule (the row was edited by hand, or holds
     a schedule from a newer build). Fix the schedule, then `jobs resume`.
   - `paused` with no `lastError` — someone paused it. `jobs resume`.
   - `completed` — a one-time job that already had its run.
   - `archived` — removed from use. It cannot be resumed; create a new job.
2. `status` is `active`: look at `nextRunAt`. In the future — it is not due.
   In the past — the loop is not running it; see "Health signals".
3. Look at its runs. A `skipped` run with `errorCode: "missed"` means the slot
   was found late and the job's policy is `skip`; `missedSlots` says how many
   more slots that one row stands for.

## The worker was down

Nothing needs doing. When the loop comes back it finds each overdue job and
applies the job's `missed_run_policy` to slots more than
`misfire_grace_seconds` late:

| Policy                    | What you will see                                                                                        |
| ------------------------- | -------------------------------------------------------------------------------------------------------- |
| `catch_up_once` (default) | one run, `trigger = 'catch_up'`, for the most recent missed slot; `missed_slots` counts the earlier ones |
| `run_late`                | one `catch_up` run per missed slot, oldest first, one slot per pass                                      |
| `skip`                    | one `skipped` run at the first missed slot; `missed_slots` counts the rest                               |

To make a specific job run now regardless: `jobs run-now <jobId> --actor <you>`.

## A run stays `queued`

`runs show <runId>` and read its `dispatches`:

- **A dispatch is `pending` with a `lastError`.** The send to Inngest is
  failing; it is retried with the same event id after a backoff (5 s doubling
  to 5 min). Fix what `lastError` names — Inngest unreachable
  (`INNGEST_BASE_URL`), wrong `INNGEST_EVENT_KEY` — then either wait or
  `dispatches retry <dispatchId> --actor <you>` to send on the next pass.
- **The dispatch is `sent`, and the run is still queued.** Inngest has the
  event and has not started the function, or started it and could not reach
  the worker. Check that the worker is registered: the Inngest dashboard (or
  `{ apps { url connected functionCount } }` on `/v0/gql`) must list
  `scheduler-run` and `scheduler-child-task`. Also check the function's
  queue: `scheduler-run` runs at most 4 runs per workspace and 16 in all at
  once, so a burst waits its turn.
- The reconciler sends a queued run again, under a new event id, 10 minutes
  after its last dispatch was sent — up to 5 times. To do it now:
  `runs redispatch <runId> --actor <you>`. This cannot run the job twice:
  whichever event arrives first claims the run, the others find it claimed.
- A run still queued 24 hours after it was created fails with
  `never_started`.

## A run stays `running` or `waiting_for_children`

- `waiting_for_children` is normal while children work. The parent stops
  waiting at `deadline_at` (claim time plus the job's `run_timeout_seconds`)
  or when every child has ended, whichever is first.
- If the worker died mid-run, Inngest retries the step when the worker is
  back; every step re-reads where the run is, so nothing is done twice.
- If nothing finishes it, the reconciler marks it `timed_out`
  (`deadline_exceeded`) 15 minutes after the deadline.
- To stop a run now: `runs cancel <runId> --actor <you> --reason "<why>"`.
  The run and its unfinished children become `cancelled` in the database at
  once, and nothing can overwrite that. Work that is under way stops within
  five seconds: each phase looks at its own row that often, and the worker
  logs "scheduler stopped a child: its run was cancelled". The CLI does not
  talk to Inngest; a subapp cancelling through the service (`runs.cancel`)
  also tells Inngest, which stops the functions between steps.

## A run failed

`runs show <runId>` gives `errorCode` and `errorMessage`.

| `errorCode`                                                          | Meaning                                                                                                                                 | What to do                                                                                                  |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `never_started`                                                      | no worker claimed it within 24 hours                                                                                                    | worker not running, or not registered with Inngest                                                          |
| `workflow_not_registered`                                            | the worker has no such workflow                                                                                                         | a job from a newer build reached an older worker, or the workflow was removed; deploy the build that has it |
| `invalid_input`                                                      | the job's input fails the workflow's schema                                                                                             | fix the job's input (the subapp owns it)                                                                    |
| `model_unavailable`                                                  | no usable model: none configured for the route, the workspace's own endpoint is unusable, or the job's creator is at their AI allowance | the message says which                                                                                      |
| `agent_step_limit` / `agent_token_budget`                            | the agent did not finish within the workflow's turn or token cap                                                                        | a workflow problem: its prompts or its caps                                                                 |
| `deadline_exceeded`                                                  | the run passed its deadline                                                                                                             | raise the job's `run_timeout_seconds`, or look at why it was slow                                           |
| `children_failed`                                                    | children did not deliver and the job does not allow partial results                                                                     | `missing` on the run names them; each child row has its own error                                           |
| `invalid_plan` / `invalid_workflow` / `result_too_large` / `no_plan` | the workflow produced something the service refuses                                                                                     | a workflow bug; the message says what                                                                       |
| `run_failed`                                                         | a step kept failing until Inngest gave up                                                                                               | `errorMessage` is the last error; the worker log has the stack under the run's `traceId`                    |
| anything else                                                        | the workflow's own code ended the run with that code                                                                                    | ask the subapp's owner                                                                                      |

A failed run is not retried by the scheduler: the next slot runs as usual.
To run it again now: `jobs run-now <jobId> --actor <you>`.

## Children that did not deliver

A run that ended `partial` finished without some children; its `missing`
lists them with the reason. A job that does not allow partial results fails
with `children_failed` instead, and `missing` is recorded just the same.

Each child row says how it ended:

| Child row                                                   | What happened                                                                                                                     | What to do                                                                                    |
| ----------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------- |
| `failed`, with its own `error_code`                         | the child's agent or code failed (`child_failed`: a step kept failing until Inngest gave up)                                      | read `error_message`; the codes are the same as a run's                                       |
| `timed_out`, `error_code = 'timeout'`, `timed_out_at` empty | the child ran out of its own time (`timeout_seconds`) and stopped                                                                 | the task is too big for its limit: raise the job's `child_timeout_seconds`, or split the task |
| `timed_out`, `timed_out_at` set, `finished_at` empty        | the run reached its deadline first; the child is still working                                                                    | wait: it will record its own outcome                                                          |
| any status with `late = true`                               | the child finished after the parent stopped waiting; the row holds what it really did, and `timed_out_at` when the parent gave up | if it happens often, the job's `run_timeout_seconds` is too short for its children            |
| `cancelled`                                                 | the run was cancelled (`run_cancelled`), or had already ended when the child was due to start (`run_ended`)                       | nothing                                                                                       |

A child's limit is counted from when the child starts. The parent waits for
its children until the run's deadline, so a child that had to queue behind
others of its workspace (six run at a time) is not given up on early. The
parent's result is not rewritten when a late child comes in.

## Turning things off

| To stop        | Do                                                                                                                                                                                                                                |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| one job        | `jobs pause <jobId> --actor <you>` (runs already created carry on)                                                                                                                                                                |
| one run        | `runs cancel <runId> --actor <you>`                                                                                                                                                                                               |
| all scheduling | set `SCHEDULER_ENABLED=false` on the worker and restart it. Runs already handed to Inngest still execute; no new ones are created. Slots that pass meanwhile are handled by each job's missed-run policy when you turn it back on |
| everything     | stop the worker. Nothing is lost: due jobs stay due and pending dispatches stay pending                                                                                                                                           |

## Tuning

Worker environment (validated at startup, `apps/worker/src/env.ts`):

| Variable                          | Default | What it does                                                                     |
| --------------------------------- | ------- | -------------------------------------------------------------------------------- |
| `SCHEDULER_ENABLED`               | on      | `false`, `0`, `off` or `no` turns the loop off                                   |
| `SCHEDULER_TICK_MS`               | 5000    | how often due jobs are looked for; a job starts at most this long after its slot |
| `SCHEDULER_RECONCILE_INTERVAL_MS` | 60000   | how often stuck runs are rescued and the backlog gauges refreshed                |

The rest is code (`DEFAULT_SCHEDULER_CONFIG` in `packages/scheduler/src/config.ts`):
25 due jobs per pass (a full batch is followed by the next pass at once),
dispatch backoff 5 s doubling to 5 min, re-dispatch after 10 min up to 5
times, queued expiry 24 h, finish allowance 15 min, a look for cancellation
every 5 s while a phase works, at most 12 children per run, inputs up to
64 KB, results up to 512 KB, 1000 jobs per workspace.
Per-job settings (`missed_run_policy`, `misfire_grace_seconds`,
`allow_partial_results`, `run_timeout_seconds`, `child_timeout_seconds`) are
set by the subapp that creates the job.

Several workers can run the loop at once: a job row is locked while its slot
is taken, and a slot can only ever have one run.

## Pruning history

The service never deletes runs. To remove finished runs older than 90 days
(their child tasks and dispatches go with them):

```sql
DELETE FROM pdr_ai_v2_scheduler_runs
WHERE status IN ('succeeded', 'partial', 'failed', 'timed_out', 'cancelled', 'skipped')
  AND finished_at < now() - interval '90 days';
```

## Checking a change end to end

```bash
pnpm --filter @launchstack/web exec tsx scripts/run-scheduler-e2e.ts
```

This proves the service through the real parts and touches nothing that
exists: it creates a throwaway database (both migration sets), starts an
Inngest dev server in Docker and the real worker process on free ports, runs
every scenario, and removes all of it. It needs Docker and a Postgres it may
create a database in (`SCHEDULER_E2E_ADMIN_DATABASE_URL`; by default the
local test container on port 5434). It exits 0 only if every scenario passed
and the worker stopped cleanly. About ten minutes.

The scenarios: children in parallel through `step.invoke`; a run that needs
no children; a recurring job across two slots; two workers on one database;
Inngest stopped and started again; a failed child and a slow one on a job
that allows partial results; a child that runs out of its own time; a strict
job; a cancel; the worker killed mid-run; `/readyz` and `/metrics`.
`--only parallel,cancel` runs some of them. `--real-model` adds two runs of
the `scheduler/brief` agent against the chat model in `CHAT_BASE_URL` /
`CHAT_API_KEY`: one given three parts, which it delegates to three child
agents, and one plain question (about ten model calls in all). `--keep`
leaves the database, the container and the logs (`apps/web/scripts/out/`)
for a look afterwards.

## Changing a workflow

Bump the workflow's `version` whenever its prompts or behaviour change: every
run records the version and a fingerprint of the model, prompts and skills it
was loaded with (`definition_version`, `definition_hash`), which is how you
tell which runs came from which prompts. Web and worker ship as one build, so
a job is never accepted for a workflow the worker cannot run; a worker rolled
back behind the web app fails such runs with `workflow_not_registered`.
