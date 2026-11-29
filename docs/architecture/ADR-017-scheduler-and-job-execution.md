# ADR-017: Scheduler and job execution

- Status: Accepted
- Date: 2026-11-24
- Related: ADR-003 (transactional outbox and the worker), ADR-013 (agent harness)

## Context

Subapps want work to happen on a schedule and to be done by an agent: draft
the weekly agenda on Thursday, re-run a prospect search every morning, write
an investor brief once at a given time. Until now every recurring thing in the
repository was a global Inngest cron in UTC that either fanned out one event
per workspace or swept a table of due rows. There was no per-workspace
schedule, no `next_run_at`, no cron library, no time zone on a schedule, and
no shared way for an agent to hand part of its work to other agents and wait
for them.

Each subapp building that for itself would mean a dozen subtly different
answers to the same questions: what happens to a slot the worker was down
for, how a run is handed to Inngest without losing it, what stops a slot from
running twice, what the parent does when a child never comes back.

## Decision

**LaunchStack's scheduler finds due work. Postgres stores schedules, run
state and results. Inngest dispatches work and resumes a parent run when its
child tasks finish.** One service does this for every subapp:
`@launchstack/scheduler`, wired into the worker.

### Schedule and dispatch

1. **Four tables** (product migration set): `scheduler_jobs` (a schedule and
   what to run), `scheduler_runs` (one row per slot), `scheduler_child_tasks`
   (what a run delegated) and `scheduler_dispatches` (the outbox).
2. **The tick is a loop in the worker**, not an Inngest cron. Each tick looks
   for active jobs whose `next_run_at` is at or before now. For each, in its
   own transaction, it locks the job row (`FOR UPDATE SKIP LOCKED`), creates
   the run for that scheduled instant, records the pending dispatch, and
   moves the schedule on: a recurring job to its next occurrence, a one-time
   job to disarmed (`next_run_at` null). The transaction commits all of it or
   none of it. A job whose transaction fails stays due, and that worker
   leaves it alone for 5 seconds, then 10, doubling to 5 minutes, so one bad
   row is neither hammered nor allowed to keep the jobs behind it from being
   looked at. A pass is followed at once by the next only while it is
   getting somewhere; a full batch it could do nothing with waits out the
   interval like any other.
3. **One slot, one run.** `(job_id, scheduled_instant)` is unique. Two ticks
   that reach the same slot — two workers, or a retry — produce one run.
4. **Dispatch after commit, with a fixed event id.** After commit the
   dispatcher claims the pending row, sends the run id to Inngest under the
   row's `event_id`, and marks it sent. A failed send goes back to pending
   with a backoff (5 s doubling to 5 min) and is retried **with the same
   event id**; Inngest starts no function for an event id it has already
   seen, so a send whose first attempt did arrive is still one function run
   (and if a copy did start one, its claim would fail). A process that dies
   between commit and send leaves a pending row the next drain delivers. The
   id is `scheduler.run.<runId>.<generation>.<uuid>`, written once with the
   row; the random part keeps ids unique across a restored or rebuilt
   database, where run ids repeat. Sending is a loop of its own in the
   worker, beside the one that takes slots: a send can wait on Inngest for
   seconds, and an Inngest that is slow or down must not delay the creation
   of runs, which needs only Postgres.
5. **Schedules** are a one-time instant, a fixed interval, or a five-field
   cron expression read in an IANA time zone. The schedule math is in the
   package and has no dependency. Around a daylight-saving change a schedule
   tied to particular hours fires exactly once; one that allows every hour
   follows elapsed time. A zone must be an IANA name: abbreviations that
   `Intl` would resolve (`BST` as Dhaka) are refused. A recurring job never
   starts in the past: an interval's start only fixes where its slots fall.

### Run the job and delegate work

6. **Claim.** The worker (the Inngest function `scheduler-run`) claims the
   run by moving it from `queued` to `running` and recording its own Inngest
   run id as the claim token. Every later write is fenced on that token and
   on a non-terminal status. A duplicate delivery cannot claim, and a step
   Inngest executes twice re-reads where the run is and continues from there.
7. **Load.** It then loads the model, prompts and skills for the subapp: a
   **workflow** the subapp registered in code, keyed by subapp id and name. A
   skill is instructions plus optional tools. What was loaded is fingerprinted
   and recorded on the run with the workflow's version and the model id.
8. **Plan.** The first agent phase either produces the result or returns a
   **child-task plan**. The worker saves the plan and its stable child ids
   and marks the parent `waiting_for_children`, in one transaction. Each child
   belongs to that run. Replaying the step returns the saved plan — never a
   second, different one.
9. **Children in parallel.** The parent invokes every child with
   `step.invoke()` (function `scheduler-child-task`), all at once. Inngest
   waits for their completion events and queues the parent's next step when
   the outcomes are in; the parent holds no execution slot while it waits.
   Each child is its own agent and records its own outcome.
10. **Finish.** The next agent phase reads the child outcomes **from
    Postgres** and produces the result. What `step.invoke` returned is only
    the signal to go and read.

### Record the outcome

11. The worker saves the final status and result. **A one-time job is marked
    complete after a terminal outcome**, and its run history stays. The rule
    has two halves — the job's slot has been taken (it is disarmed), and the
    run in that slot has ended — and whichever comes second completes the
    job, in its own transaction: the end of the run when the tick took the
    slot first, or the tick when it finds the slot already holds a finished
    run. The run in the slot need not be the tick's: a run started by hand
    for the job's own instant counts. It holds when the job was paused while
    its run was under way; a job given a new instant meanwhile is armed again
    and completes after that one instead. Both paths take the job row's lock
    before the run row's, so they cannot deadlock or miss each other. **A
    recurring job keeps its previously calculated next run**: recording an
    outcome never touches the schedule.
12. **Missed-run policy.** A slot found more than the job's grace late
    (default 60 s) — typically after the worker was down — is handled by the
    job's policy: `run_late` runs every overdue slot, in order;
    `catch_up_once` (the default) runs the most recent one once and counts
    the others on it; `skip` records one skipped run for the gap and runs
    nothing. Whatever a job asks for, a slot gets at least 15 seconds of
    grace, or three tick intervals if that is longer: a grace shorter than
    the loop's own rhythm would call every slot missed.
13. **Children that do not deliver.** A child failure or timeout is recorded
    on the child. For a job that allows partial results the parent finishes
    as `partial` and names what is missing (`missing` on the run, and in what
    the last phase is told); otherwise the run fails with `children_failed`.
    There are two clocks. A child has its own time limit, counted from when
    it starts; when it runs out, the child stops and records `timed_out`
    itself. The run's deadline is when the parent stops waiting: every
    `step.invoke` waits until then. It does not wait for "the child's limit":
    children of one workspace run a few at a time, so a child may start long
    after the parent asked for it, and a wait measured from the asking would
    give up on children that were still inside both their own limit and the
    run's deadline. The last phase runs after the deadline if need be, inside
    the finish allowance of item 15.
14. **A late child keeps its history.** A child that finishes after the
    parent stopped waiting still writes its own outcome; the row is flagged
    `late` and keeps the time the parent gave up. The parent's result is not
    rewritten.

### Nothing stays stuck

15. A reconciler pass in the same loop covers what the outbox cannot: a run
    still `queued` ten minutes after its dispatch was sent is dispatched
    again under a new event id (at most five times); a run still queued after
    24 hours fails as `never_started`; a run past its deadline plus a
    15-minute finish allowance is timed out. All of it is safe from several
    workers at once.
16. A job whose stored schedule cannot be evaluated is paused with the reason
    on the row; the rest of the batch carries on.
17. **Cancelling stops the work, not only the record.** A cancel writes the
    terminal state first, in one transaction with the run's unfinished
    children. Every phase that is under way looks at its own row every five
    seconds and stops when it has been called off, so an agent stops spending
    model calls whether or not Inngest was told. When the cancel comes
    through the service, Inngest is told too and stops the functions between
    steps. A child whose parent merely stopped waiting is not called off.

### Boundaries

18. **The package is a brick** beside orchestration: it may import `runtime`,
    `store` and `llm`, reads no environment, and is handed the database, the
    clock, the publisher and (through the chat scope) the model. Inngest
    functions stay in `apps/web/src/server/inngest/functions` and are served
    by the worker, like every other function (ADR-003).
19. **Tenancy.** Every subapp-facing call takes the workspace and filters on
    it. A subapp is handed only `jobs` and `runs` (`getScheduler()`); the
    passes, the executor and `admin` — the reads across workspaces, for the
    operator CLI — are a separate object that only the worker and the
    scheduler's own Inngest functions import, and a test fails if anything
    else in the web app does.
20. **Model calls** happen only inside Inngest steps that have entered the
    workspace's model scope, so a workspace's own endpoint is used when it
    has one and usage is counted under the workflow's feature (or "Scheduled
    jobs") against the job's creator. A run's first phase is refused when
    the creator is at their AI allowance; a run that has started is never
    stopped for it.

## Alternatives considered

- **An Inngest cron as the tick.** Rejected: an Inngest outage would then
  stop slot creation as well as dispatch, and the missed-run policy would
  have to reason about two kinds of gap.
- **Per-job Inngest crons or `step.sleepUntil` chains.** Rejected: the
  schedule would live in Inngest, where it cannot be listed, edited or
  inspected with SQL, and a lost function run would silently end a schedule.
- **The generic event outbox (ADR-003) for dispatch.** Rejected: that outbox
  executes handlers in the worker's own loop with its own retry budget; here
  the row only has to reach Inngest, and Inngest owns execution and retries.
- **Children as rows of the runs table.** Rejected: the one-run-per-slot key
  would need a partial index, and nothing in the design asks for a child to
  have children.
- **A cron library.** Rejected: the brick adds no dependency to the
  repository (it uses `drizzle-orm` and `zod`, which its neighbours already
  bring); the logic is about 1,000 lines and is tested against a
  minute-by-minute oracle across time zones, by tests written independently
  of it.

## Consequences

- A subapp gets a schedule, exactly-once slots, durable dispatch, parallel
  child agents and a recorded outcome by registering a workflow and creating
  a job. No subapp uses it yet.
- The worker runs two more loops, one taking slots and one sending: two
  small indexed queries per interval (5 s by default) when nothing is due,
  one for due jobs and one for due dispatches. `SCHEDULER_ENABLED=false`
  switches both off in a worker that should only host functions. With them
  off everywhere nothing is sent, re-sent, expired or timed out either,
  until a loop is back.
- A deploy stops whatever step is under way. Inngest runs the step again
  (three attempts in all), which repeats that phase's model calls; nothing
  is recorded twice.
- A job with no creator is checked against nobody's AI allowance, and there
  is no spending limit per workspace.
- A deployment whose worker is not registered with Inngest creates runs that
  stay queued, are re-dispatched, and fail as `never_started` after a day.
  The runbook's smoke check finds this in seconds.
- Delegation is one level deep and one round: plan, children, result.
- Run history is never pruned by the service; the runbook has the query.
- `scheduled_instant` is the slot, not the start time. A run started late
  after a gap carries the slot it stands for, and `missed_slots`.
