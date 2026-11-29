# Runbook: Scheduler and Job Execution

The scheduler (ADR-017) turns due jobs into runs and has agents carry them
out. `apps/worker` does all of it: one loop finds due jobs and creates their
runs, a second sends those runs to Inngest, a third (the reconciler) rescues
or ends whatever got stuck, and two Inngest functions the worker serves
(`scheduler-run`, `scheduler-child-task`) execute the runs. Postgres is the
record throughout, and its clock is the one the scheduler goes by (see
"Clocks").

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
  `"scheduler": {"enabled": true, "lastTickAgeMs": 812, "lastError": null, "ticks": 5120, "heldJobs": 0, "lastDrainAgeMs": 2104, "lastDrainError": null, "lastReconcileAgeMs": 31440, "lastReconcileError": null, "reconciles": 427, "heldRuns": 0}`.
  `lastTickAgeMs` is the loop that takes due slots, `lastDrainAgeMs` the loop
  that sends runs to Inngest, `lastReconcileAgeMs` the reconciler. The first
  two should stay near `SCHEDULER_TICK_MS` (5000 by default), the third near
  `SCHEDULER_RECONCILE_INTERVAL_MS` (60000). A value that keeps growing means
  that loop is stuck. `lastError` and `lastDrainError` say what that loop's
  last pass threw, and `lastError` also says when the database refused every
  job a pass tried (read-only, unreachable, a schema this build does not
  expect), with the reason; `lastReconcileError` says what the
  reconciler's last pass could not do (a run it could not end, a step that
  failed), and is cleared by the next pass that does everything. `heldJobs`
  and `heldRuns` count due jobs and overdue runs this worker has been unable
  to get at for a minute or more because another database session holds one
  of their rows; see "A row is held". The three do not wait for each
  other: while Inngest is not answering, a sending pass can take minutes
  (each send waits up to 15 seconds), and whatever the reconciler meets,
  slots are still taken on time. A worker started with
  `SCHEDULER_ENABLED=false` reports `{"enabled": false}`. The probe still
  answers 200: a stalled scheduler must not take ingestion out of rotation.
- `GET :8020/metrics` (bearer `METRICS_SCRAPE_TOKEN`):

  | Metric                                                                                  | Watch for                                                                                                                                                                                                                          |
  | --------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
  | `pdr_scheduler_due_jobs`, `pdr_scheduler_oldest_due_lag_seconds`                        | due jobs piling up: the loop is switched off, stuck, or failing                                                                                                                                                                    |
  | `pdr_scheduler_pending_dispatches`, `pdr_scheduler_oldest_pending_dispatch_age_seconds` | runs not reaching Inngest                                                                                                                                                                                                          |
  | `pdr_scheduler_dispatches_total{result="failed"}`                                       | sends failing (Inngest down, wrong event key)                                                                                                                                                                                      |
  | `pdr_scheduler_queue_wait_seconds`                                                      | time from run created to claimed; high means Inngest is slow to start functions, or runs are waiting their turn for a place (4 phases a workspace, 16 in all)                                                                      |
  | `pdr_scheduler_active_runs{status}`                                                     | runs in `queued` / `running` / `waiting_for_children`                                                                                                                                                                              |
  | `pdr_scheduler_runs_finished_total{subapp,status}`                                      | failure and timeout rates per subapp                                                                                                                                                                                               |
  | `pdr_scheduler_reconciled_total{action}`                                                | `redispatched`, `expired`, `timed_out`: each is a run the normal path lost, or (`redispatched`) one that waited over ten minutes for a place. `child_closed`: a child that never reported. `failed`: something a pass could not do |
  | `pdr_scheduler_held_rows{kind}`                                                         | above 0: due jobs (`kind="job"`) or overdue runs (`kind="run"`) this worker cannot get at because another session holds a row; see "A row is held"                                                                                 |
  | `pdr_scheduler_slots_skipped_total`, `pdr_scheduler_jobs_paused_total`                  | slots skipped after a gap; jobs the scheduler paused                                                                                                                                                                               |

  The gauges in the first, second and fifth rows are read from Postgres
  every 15 seconds on a timer of their own, on every worker, whether or not
  it runs the loops — so they keep reporting when a loop is the thing that
  stopped. If the worker cannot reach the database they keep their last
  values and it logs "scheduler backlog metrics refresh failed".

- Worker logs are JSON lines. Every run has a `traceId`; filter on it, or on
  `runId`, to follow one run from "scheduler created a run" to "scheduler run
  finished". A step that failed with something unexpected is there too, as
  "scheduler phase failed; the step will be tried again if it has attempts
  left", with the phase, the error in words and where it was thrown. That
  covers everything a step does, a database that is away included. The
  line carries the `traceId` once the step has read the run; a step that
  could not even do that logs the `runId` (or the child's `taskId`) alone.
- The first time a worker finds its own clock more than half a minute from
  the database's (at startup, if it already is) it logs "this host's clock
  differs from the database's; the scheduler goes by the database's", with
  the difference. It says so again only if the two agree for a while and
  then part again. Nothing goes wrong because of it; fix the host's time
  sync all the same.

## After a deploy: the smoke check

```bash
pnpm --filter @launchstack/web exec tsx scripts/scheduler.ts smoke --company <workspace id> --actor <you>
```

It creates a one-time job on the built-in `scheduler/smoke` workflow (no
model, no cost), lets the running worker pick it up, and waits. It passes
only if the whole path works: the loop created the run, the dispatch reached
Inngest, Inngest called the worker, two children ran through `step.invoke`,
and the result was recorded. It prints the timings of each leg and exits 1
on failure. Use `--children 0` to check the path without delegation. The job
is archived when the check ends, pass or fail; its run stays as the record.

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

A dispatch is `pending` (still to send), `sent`, or `abandoned`. Abandoned
means the run no longer needed sending when its turn came: it was cancelled
or had expired, a newer dispatch replaced it, or an earlier send that the
worker gave up waiting on had reached Inngest after all and the run was
already claimed. An `abandoned` dispatch on a run that finished is that last
case, and nothing is wrong.

## A job did not run

1. `jobs show <jobId>`. Check `status`:
   - `paused` with a `lastError` — the scheduler paused it because it could
     not evaluate the stored schedule (the row was edited by hand, or holds
     a schedule from a newer build). When the row cannot be read at all the
     job is shown with `"schedule": {"kind": "unreadable", …}`. Fix the
     schedule — the subapp can save a new one with `jobs.update`, or correct
     the row in SQL — then `jobs resume`.
   - `paused` with no `lastError` — someone paused it. `jobs resume`.
   - `completed` — a one-time job that already had its run, or whose slot
     was skipped as missed (step 3).
   - `archived` — removed from use. It cannot be resumed; create a new job.
2. `status` is `active`: look at `nextRunAt`. In the future — it is not due.
   In the past — the loop is not running it; see "Health signals". If the
   worker log has "scheduler tick failed for a job" for it, the loop cannot
   write its run. When the fault is that job's own, the loop leaves it alone
   for 5 seconds, then 10, doubling to 5 minutes, and takes every other job
   as usual meanwhile; the count is kept in the worker's memory, so
   restarting the worker tries the job again at once. When the fault is the
   database's (unreachable, read-only, shutting down, or its schema not the
   one this build expects, as in the middle of a deploy) nothing is held
   against the job: it is tried again after 5 seconds, never later, and the
   pass goes on to the jobs behind it as usual. A pass logs the first three
   jobs that fail one by one and the rest in one line, "scheduler tick
   failed for more jobs; they stay due", with their ids.
   If the log has "scheduler cannot take a due job" for it, another session
   holds its row; see "A row is held". Empty, on a one-time job —
   its run is under way; the job becomes `completed` when that run ends.
3. Look at its runs. A `skipped` run with `errorCode: "missed"` means the slot
   was found late and the job's policy is `skip`; `missedSlots` says how many
   more slots that one row stands for.

## The worker was down

Nothing needs doing. When the loop comes back it finds each overdue job and
applies the job's `missed_run_policy` to slots more than
`misfire_grace_seconds` late (and never less than 15 seconds late, or three
tick intervals if that is longer: finding a slot a few seconds after its time
is how a working loop finds it):

| Policy                    | What you will see                                                                                                                                                                                                    |
| ------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `catch_up_once` (default) | one run, `trigger = 'catch_up'`, for the most recent missed slot; `missed_slots` counts the earlier ones                                                                                                             |
| `run_late`                | one `catch_up` run per missed slot, oldest first. A round over the due jobs takes one slot from each job, and the rounds follow one straight after another, so one job's backlog does not hold up another job's slot |
| `skip`                    | one `skipped` run at the first missed slot; `missed_slots` counts the rest                                                                                                                                           |

Three things do not follow that table:

- A run that was already created and still `queued` when the worker went
  down is sent when the worker is back — unless it was created more than 24
  hours ago. Then it is failed as `never_started` instead of being started
  that late. Run it again with `jobs run-now`.
- A recurring job that somebody paused and resumed during the outage starts
  from its next slot, with no run and no row for the slots before: a pause
  holds slots back, including one that was due and not yet taken. A
  one-time job keeps its instant through a pause; resumed after it, the
  slot is late and goes by the job's policy.
- A slot that came due after the worker was back is not "missed" for having
  waited behind the backlog: lateness counts from when the loop began
  working, for up to five minutes of it.

To make a specific job run now regardless: `jobs run-now <jobId> --actor <you>`.
That works for a one-time job that has completed, too; it stays `completed`.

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
  queue: `scheduler-run` runs at most 4 phases per workspace and 16 in all
  at once, so a burst waits its turn. A run waiting like that is `queued`,
  and its time limit has not started: a run is claimed in the step that
  starts its work.
- The reconciler sends a queued run again, under a new event id, 10 minutes
  after its last dispatch was sent — up to 5 times. To do it now:
  `runs redispatch <runId> --actor <you>`. This cannot run the job twice:
  whichever event arrives first claims the run, the others find it claimed.
- A run still queued 24 hours after it was created fails with
  `never_started`. From the 24 hours on it is not sent any more either,
  whether or not the reconciler has been able to end it yet.

## A run stays `running` or `waiting_for_children`

- `waiting_for_children` is normal while children work, and through the
  last phase after them: a run does not go back to `running`. The parent
  stops waiting at `deadline_at` (claim time plus the job's
  `run_timeout_seconds`) or when every child has ended, whichever is first;
  the last phase may then take up to 14 minutes.
- If the worker died mid-run — a deploy does this to whatever is under way —
  Inngest retries the step when the worker is back. Every step re-reads where
  the run is, so nothing is recorded twice; a phase that was interrupted
  starts again, so its model calls are made again. A step is tried three
  times in all; after that the run fails as `run_failed`, or the child as
  `child_failed` and the parent carries on without it. If that failure
  cannot be recorded either (the database is still away), Inngest runs the
  recording once more; failing that, the reconciler ends the run at its
  deadline.
- If nothing finishes it, the reconciler marks it `timed_out`
  (`deadline_exceeded`) 15 minutes after the deadline, or 15 minutes after
  its last phase began if that was later (the step that runs it may have
  waited its turn behind others of the workspace). A run it cannot get
  at because another session holds one of its rows is stepped over until
  the row is free; see "A row is held".
- To stop a run now: `runs cancel <runId> --actor <you> --reason "<why>"`.
  The run and every child that has not finished become `cancelled` in the
  database at once, and nothing can overwrite that. That includes children
  the parent had already stopped waiting for. Work that is under way stops
  within five seconds: each phase looks at its own row that often, a model
  request in flight is dropped, and the worker logs "scheduler stopped a
  child: its outcome was no longer wanted". The CLI does not talk to Inngest; a subapp
  cancelling through the service (`runs.cancel`) also tells Inngest, which
  stops the functions between steps, and does not wait for Inngest longer
  than five seconds.
- To stop children that are still working after their run has ended (a run
  that finished `partial` or `timed_out` leaves such children to finish on
  their own): the same `runs cancel <runId>`. It prints `cancelled: false`,
  because the run is over, and `childrenStopped` with how many it called off.

## A row is held

Every row the loops need is taken without waiting: a job's row and its
workspace's when a slot is taken; a run's row, its job's, its children's and
its unsent dispatch's when the reconciler ends it. A row another database
session holds — a transaction someone left open in a SQL console, a client
that died mid-transaction on another host — is stepped over, and everything
else carries on. The job or run behind it waits until the row is let go. (A
table something has locked whole, as a migration does while it alters it,
is waited for, like by every other query.)

Two workers ending runs of the same job at the same moment each find the
job's row taken now and then. That is not counted: a run is only reported
as held when no run of its job could be ended in the same pass.

When the same due slot, or the same overdue run, has been stepped over for a
minute, the worker says so: `heldJobs` / `heldRuns` in `/readyz`,
`pdr_scheduler_held_rows`, and a warning in the log naming it, "scheduler
cannot take a due job: another session has held its row, or its
workspace's, for some time" (`jobId`) or "scheduler reconciler cannot get at
runs: another session has held a row of theirs for some time" (`runIds`).

Find the session: one whose transaction has been open for over a minute,
whether it is idle or busy with another statement.

```sql
SELECT pid, state, now() - xact_start AS open_for, application_name, client_addr, left(query, 120) AS last_query
FROM pg_stat_activity
WHERE xact_start < now() - interval '1 minute' AND pid <> pg_backend_pid()
ORDER BY xact_start;
```

Ending it (`SELECT pg_terminate_backend(<pid>)`) rolls back what it had
open; whether that is safe depends on whose session it is. Once the row is
free the next pass takes the job or ends the run with nothing else to do.
A slot that waited longer than the job's grace counts as missed and goes by
the job's missed-run policy, like a slot the worker was down for.

## A run failed

`runs show <runId>` gives `errorCode` and `errorMessage`.

| `errorCode`                                                          | Meaning                                                                                                                                 | What to do                                                                                                                                                                                                                                                                                                                                      |
| -------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `never_started`                                                      | no worker claimed it within 24 hours                                                                                                    | worker not running, or not registered with Inngest                                                                                                                                                                                                                                                                                              |
| `workflow_not_registered`                                            | the worker has no such workflow                                                                                                         | a job from a newer build reached an older worker, or the workflow was removed; deploy the build that has it                                                                                                                                                                                                                                     |
| `invalid_input`                                                      | the job's input fails the workflow's schema                                                                                             | fix the job's input (the subapp owns it)                                                                                                                                                                                                                                                                                                        |
| `model_unavailable`                                                  | no usable model: none configured for the route, the workspace's own endpoint is unusable, or the job's creator is at their AI allowance | the message says which                                                                                                                                                                                                                                                                                                                          |
| `agent_step_limit` / `agent_token_budget`                            | the agent did not finish within the workflow's turn or token cap                                                                        | a workflow problem: its prompts or its caps                                                                                                                                                                                                                                                                                                     |
| `deadline_exceeded`                                                  | the run passed its deadline, or its last phase ran out of the time it has                                                               | raise the job's `run_timeout_seconds`, or look at why it was slow                                                                                                                                                                                                                                                                               |
| `phase_time_limit`                                                   | the first phase worked for 110 minutes, the longest one phase may, with the run's own limit still ahead                                 | raising the run's timeout does not help: the workflow has to split the work into child tasks                                                                                                                                                                                                                                                    |
| `children_failed`                                                    | children did not deliver and the job does not allow partial results                                                                     | `missing` on the run names them; each child row has its own error                                                                                                                                                                                                                                                                               |
| `invalid_plan` / `invalid_workflow` / `result_too_large` / `no_plan` | the workflow produced something the service refuses                                                                                     | a workflow bug; the message says what                                                                                                                                                                                                                                                                                                           |
| `run_failed`                                                         | a step kept failing until Inngest gave up                                                                                               | `errorMessage` is the last error, in words. The worker log has each attempt under the run's `traceId` or `runId` ("scheduler phase failed"). An attempt cut off by a restart, or one that failed before the scheduler's own code ran (loading the workspace's model settings), leaves no such line; Inngest's record of the function run has it |
| anything else                                                        | the workflow's own code ended the run with that code                                                                                    | ask the subapp's owner                                                                                                                                                                                                                                                                                                                          |

A failed run is not retried by the scheduler: the next slot runs as usual.
To run it again now: `jobs run-now <jobId> --actor <you>`. A one-time job
has no next slot, and is `completed` once its run has ended, failed or not:
`run-now` is how its work is done again, and it works on a completed job.

A `model_unavailable` whose message is about the workspace's own model
endpoint has already been tried three times, with Inngest's usual wait
between the tries.

## Children that did not deliver

A run that ended `partial` finished without some children; its `missing`
lists them with the reason. A job that does not allow partial results fails
with `children_failed` instead, and `missing` is recorded just the same.

Each child row says how it ended:

| Child row                                                             | What happened                                                                                                                                                                                                                                                                                                                                                                             | What to do                                                                                                                                                                                                                               |
| --------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `failed`, with its own `error_code`                                   | the child's agent or code failed. `child_failed` means its function gave up: a step kept failing until Inngest stopped trying, and either the function recorded that itself or the parent did when it was woken with the child's function over (more than five seconds before the run's deadline). A child recorded that way that is in fact still working is stopped within five seconds | read `error_message`; the codes are the same as a run's                                                                                                                                                                                  |
| `timed_out`, `error_code = 'timeout'`, `timed_out_at` empty           | the child ran out of its own time (`timeout_seconds`) and stopped                                                                                                                                                                                                                                                                                                                         | the task is too big for its limit: raise the job's `child_timeout_seconds`, or split the task                                                                                                                                            |
| `timed_out`, `timed_out_at` set, `finished_at` empty                  | the run reached its deadline first; the child had started and may still be working                                                                                                                                                                                                                                                                                                        | wait: it records its own outcome when it ends. If it never does (its worker died), the reconciler closes the row 15 minutes after the parent stopped waiting, or 15 minutes after the child's own time limit ran out, whichever is later |
| `timed_out`, `timed_out_at` and `finished_at` set, `started_at` empty | the run reached its deadline, or ended, before this child had started                                                                                                                                                                                                                                                                                                                     | nothing: it never ran. More children than run at once (six per workspace), or a run timeout too short for them                                                                                                                           |
| any status with `late = true`                                         | the child finished after the parent stopped waiting; the row holds what it really did, and `timed_out_at` when the parent gave up                                                                                                                                                                                                                                                         | if it happens often, the job's `run_timeout_seconds` is too short for its children                                                                                                                                                       |
| `cancelled`                                                           | the run was cancelled (`run_cancelled`), also after it had ended                                                                                                                                                                                                                                                                                                                          | nothing                                                                                                                                                                                                                                  |

A child's limit is counted from when the child starts work — it is claimed
in the step that does the work, so time spent waiting for one of the six
places a workspace's children have does not count. The parent waits for its
children until the run's deadline, so a child that had to queue is not given
up on early. The parent's result is not rewritten when a late child comes
in. A child may be given at most 110 minutes: one phase is one Inngest step,
and Inngest gives a step two hours.

## Turning things off

| To stop        | Do                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| one job        | `jobs pause <jobId> --actor <you>` (runs already created carry on)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| one run        | `runs cancel <runId> --actor <you>`                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                       |
| all scheduling | set `SCHEDULER_ENABLED=false` on every worker and restart them. All three loops stop: no slot is taken, no pending dispatch is sent, and nothing re-sends, expires or times out runs. Runs Inngest already has still execute and record their results. A run a subapp starts by hand is still sent once by the web app; `jobs run-now` from the CLI stays `queued` until a loop is back. Slots that pass meanwhile are handled by each job's missed-run policy then. The value has to be a plain yes or no: a worker given anything else refuses to start |
| everything     | stop the worker. Due jobs stay due and pending dispatches stay pending. One thing is lost by a long stop: a run that was `queued` for more than 24 hours by the time the worker is back is failed as `never_started` rather than started that late (`jobs run-now` runs it again)                                                                                                                                                                                                                                                                         |

## Tuning

Worker environment (validated at startup, `apps/worker/src/env.ts`):

| Variable                          | Default | What it does                                                                                                                                                         |
| --------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `SCHEDULER_ENABLED`               | on      | `false`, `0`, `off` or `no` switches this worker's loops off; `true`, `1`, `on`, `yes` or nothing leaves them on; anything else stops the worker from starting       |
| `SCHEDULER_TICK_MS`               | 5000    | how often due jobs are looked for, 250 to 60000: a job starts about this long after its slot at most. Not longer than a minute, the shortest interval a job may have |
| `SCHEDULER_RECONCILE_INTERVAL_MS` | 60000   | how often runs that nothing is driving are rescued                                                                                                                   |

All three are passed through by both Compose files. A worker started from a
checkout reads them from the root `.env` as well.

The rest is code (`DEFAULT_SCHEDULER_CONFIG` in `packages/scheduler/src/config.ts`):
a pass walks the due jobs 25 at a time, each one once, for at most 2 seconds
or 2000 jobs, and is followed by the next at once while there is more it can
do (it stopped at that budget, or a job it dealt with has another slot due);
otherwise it waits out the interval. A job whose own transaction fails is
left alone for 5 s doubling to 5 min, and one the database refused for 5 s,
never longer; a pass logs three failed jobs one by one and the rest in one
line; at least 15 s of grace for every slot
(three tick intervals if that is longer); up to 5 minutes of waiting behind
other due jobs not counted as lateness; 50 dispatches per sending pass,
dispatch backoff 5 s doubling to 5 min, re-dispatch after 10 min up to 5
times, queued expiry 24 h, finish allowance 15 min, the reconciler waiting
at most a quarter of a second for a row, a held row reported after a minute,
a child's function believed to have given up only more than 5 s before its
run's deadline, a look for cancellation every 5 s while a phase works, a
phase stopped after 110 min at the latest,
at most 12 children per run, inputs up to 64 KB, results up to 512 KB, 1000
active or paused jobs per workspace.
Per-job settings (`missed_run_policy`, `misfire_grace_seconds`,
`allow_partial_results`, `run_timeout_seconds`, `child_timeout_seconds`) are
set by the subapp that creates the job.

Several workers can run the loops at once: a job row is locked while its
slot is taken, a slot can only ever have one run, and a dispatch is claimed
by one sender for a minute at a time. No single send waits longer than 15
seconds, but a sending pass of fifty rows, four at a time, can outlast the
minute when Inngest is slow; rows it has not reached by then can be claimed
and sent by another worker as well, under the same event id. Inngest starts
nothing for an id it has seen, and a second function would find the run
claimed.

How much one worker takes on: on a laptop the loop took about 470 slots a
second. Jobs that share an instant are taken one after another, so a very
large number of them takes that long to get through; the ones at the back
are not counted as missed for the first five minutes of that.

## Clocks

The scheduler goes by the database's clock, not the clock of the machine a
worker, the web app or this CLI runs on: each reads the database's time and
keeps it between readings on a timer that changing the machine's clock does
not move. So a worker with a wrong clock does no harm, and the CLI can be
run from any machine. A process's reading is never ahead of the database
(it can be behind by the time the answer took to arrive), and a machine
that was suspended, or whose clock was set, reads the database again at its
next pass or step.

What it cannot guard against is the database server's own clock being wrong
— which, on a single machine, is every container's clock at once. If jobs
ran early, or a stretch of slots was skipped that should not have been,
look at the `created_at` of those runs against when they really happened:
rows are stamped with the time the scheduler believed it was. Once the
clock is right the schedule carries on from where the wrong clock left each
job, which for a clock that ran ahead means jobs waiting for slots they have
"already had". `jobs run-now` does a job's work in the meantime. To put a
recurring job back on its schedule, set its `next_run_at` to the next slot
it should have (the loop takes it from there):

```sql
UPDATE pdr_ai_v2_scheduler_jobs SET next_run_at = '<the next slot, with its zone>'
WHERE id = <jobId> AND status = 'active';
```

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
and the worker stopped cleanly. About twelve minutes.

The scenarios, by the name `--only` takes: `parallel` (children in parallel
through `step.invoke`), `direct` (a run that needs no children), `recurring`
(a recurring job across two slots), `two-workers` (two workers on one
database), `inngest-outage` (Inngest stopped and started again),
`inngest-hang` (Inngest accepting connections and never answering: slots are
still taken on time), `partial` (a failed child and a slow one on a job that
allows partial results), `child-timeout` (a child that runs out of its own
time), `queued-children` (more children than run at once: the ones that
start late still get their full time), `no-partial` (a strict job),
`run-again` (a one-time job whose run failed, run again by hand), `cancel`
(a cancel in the database), `cancel-inngest` (a cancel through the service:
Inngest stops the functions too), `cancel-after-end` (a child still working
after its run ended, stopped by cancelling the run), `held-row` (rows held
by another session for over a minute: the reconciler and the loop step over
them, other slots are still taken on time, and the worker reports what it
is being kept from), `worker-killed` (the worker killed mid-run), `kill-switch` (a
worker started with `SCHEDULER_ENABLED=false`), `observability` (`/readyz`
and `/metrics`) and `operator-cli` (this runbook's commands against the
running stack).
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
