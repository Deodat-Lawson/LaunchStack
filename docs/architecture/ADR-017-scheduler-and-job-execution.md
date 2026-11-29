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
2. **The tick is a loop in the worker**, not an Inngest cron. A pass walks
   the active jobs whose `next_run_at` is at or before now, in slot order,
   each one once. For each, in its own transaction, it locks the job row
   (`FOR UPDATE SKIP LOCKED`), creates the run for that scheduled instant,
   records the pending dispatch, and moves the schedule on: a recurring job
   to its next occurrence, a one-time job to disarmed (`next_run_at` null).
   The transaction commits all of it or none of it.

   Nothing a pass meets may keep it from the jobs behind. It does not wait
   on any lock: a job row something else holds is stepped over, and so is a
   job whose workspace row is held — that row is locked first (with
   `FOR KEY SHARE SKIP LOCKED`), which is the order a delete of the
   workspace takes its locks in, so the two cannot deadlock. A job whose
   transaction fails stays due and the pass carries on. The walk is by key,
   from where the last page ended, and a pass that stops at its budget (two
   seconds, or 2,000 jobs) hands the next one its place; so however many
   jobs cannot be dealt with, every due job is looked at once per round.

   A round takes one slot from each job. A job several slots behind is due
   again the moment it is moved on, and its new place lies ahead in the
   walk; the round steps over it, and the next round, which follows at
   once, takes its next slot. So one job's backlog is never taken whole in
   front of another job's slot that has only just come due.

   A job whose own transaction keeps failing is left alone by that worker
   for 5 seconds, then 10, doubling to 5 minutes, so a bad row is not
   hammered; the count is dropped the first time the job is tried and does
   not fail. A fault of the database as a whole (unreachable, read-only,
   shutting down, or a schema that is not the one the code expects, as in
   the middle of a deploy) is not counted against any job: the job is tried
   again after the shortest wait (5 seconds), never later. A pass never
   stops for what the jobs it meets fail with, which may be one workspace's
   alone; it logs the first three and one line for the rest. A pass is
   followed at once by the next only while there is more it can do — it
   stopped at its budget, a job it advanced has another slot due, or the
   round it ended took a slot from jobs that are due again — and otherwise
   waits out the interval, so a fault can never become a spin.

   A row that stays held does not stay silent. The same due slot found
   held for a minute is logged and counted (`heldJobs` on the worker's
   `/readyz`, `pdr_scheduler_held_rows`); it is taken when the row is let
   go, and counts as missed if that was longer than its grace.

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
5. **The clock is the database's.** Every comparison of a time on a row
   with "now" — is the slot due, is it late, is the run past its deadline —
   uses the database's clock, read every half minute and carried forward in
   between on a monotonic timer. The rows are shared by every process, so
   the clock they are judged by has to be shared as well: a worker whose own
   clock ran ahead would otherwise take or skip slots that have not come
   round and time out runs inside their limit, and nothing would undo it. A
   host's wall clock decides nothing; the web app, the workers and the
   operator CLI agree whatever theirs say. A reading is pinned to the moment
   its answer arrived, so a process can be behind the database by the time
   the answer took and is never ahead of it: nothing is taken before its
   time. The host's clock is watched for one thing only — when it and the
   timer disagree about how long ago the last reading was (the host was
   suspended, or its clock was set), the database is read again.
6. **Schedules** are a one-time instant, a fixed interval, or a five-field
   cron expression read in an IANA time zone. The schedule math is in the
   package and has no dependency. Around a daylight-saving change a schedule
   tied to particular hours fires exactly once; one that allows every hour
   follows elapsed time. A zone must be an IANA name: abbreviations that
   `Intl` would resolve (`BST` as Dhaka) are refused. A recurring job never
   starts in the past: an interval's start only fixes where its slots fall.

### Run the job and delegate work

7. **Claim.** The worker (the Inngest function `scheduler-run`) claims the
   run by moving it from `queued` to `running` and recording its own Inngest
   run id as the claim token. Every later write is fenced on that token and
   on a non-terminal status. A duplicate delivery cannot claim, and a step
   Inngest executes twice re-reads where the run is and continues from there.
   The claim is made in the step that runs the first phase, and a child's in
   the step that does its work, not in steps of their own: Inngest runs a
   limited number of steps at once and queues the rest, and a time limit
   that counts from the claim must not run down while the work is still
   waiting for a place.
8. **Load.** It then loads the model, prompts and skills for the subapp: a
   **workflow** the subapp registered in code, keyed by subapp id and name. A
   skill is instructions plus optional tools. What was loaded is fingerprinted
   and recorded on the run with the workflow's version and the model id.
9. **Plan.** The first agent phase either produces the result or returns a
   **child-task plan**. The worker saves the plan and its stable child ids
   and marks the parent `waiting_for_children`, in one transaction. Each child
   belongs to that run. Replaying the step returns the saved plan — never a
   second, different one.
10. **Children in parallel.** The parent invokes every child with
    `step.invoke()` (function `scheduler-child-task`), all at once. Inngest
    waits for their completion events and queues the parent's next step when
    the outcomes are in; the parent holds no execution slot while it waits.
    Each child is its own agent, is shown only its own task (not the job's
    input), and records its own outcome. One phase is one Inngest step, and
    Inngest gives up on a step after two hours and runs it again, so a phase
    is stopped after 110 minutes at the latest and a child may be given no
    more than that.
11. **Finish.** The next agent phase reads the child outcomes **from
    Postgres** and produces the result. What `step.invoke` returned is only
    the signal to go and read.

### Record the outcome

12. The worker saves the final status and result. **A one-time job is marked
    complete after a terminal outcome**, and its run history stays. The rule
    has two halves — the job's slot has been taken (it is disarmed), and the
    run in that slot has ended — and whichever comes second completes the
    job, in its own transaction: the end of the run when the tick took the
    slot first, or the tick when it finds the slot already holds a finished
    run. The run in the slot need not be the tick's: a run started by hand
    for the job's own instant counts. It holds when the job was paused while
    its run was under way; a job given a new instant meanwhile is armed again
    and completes after that one instead. Both paths take the job row's lock
    before the run row's, so they cannot deadlock or miss each other. A
    completed job can still be run by hand, which is how its work is done
    again after a failure; it stays completed. **A recurring job keeps its
    previously calculated next run**: recording an outcome never touches the
    schedule.
13. **Missed-run policy.** A slot found more than the job's grace late
    (default 60 s) — typically after the worker was down — is handled by the
    job's policy: `run_late` runs every overdue slot, in order;
    `catch_up_once` (the default) runs the most recent one once and counts
    the others on it; `skip` records one skipped run for the gap and runs
    nothing. Whatever a job asks for, a slot gets at least 15 seconds of
    grace, or three tick intervals if that is longer: a grace shorter than
    the loop's own rhythm would call every slot missed. "Late" is counted
    from when the loop began working through what is due, for up to five
    minutes: a slot that came due behind a queue of other due jobs was
    waiting its turn, not missed. What is missed is a slot the scheduler
    was not there for, and also one it was there for and could not take
    within its grace: another session held the job's row, or the job's own
    writes kept failing. After a skipped stretch the first slot that is not missed is
    taken in the same transaction, and a job with further slots due is come
    back to at once, so a job cannot fall behind for good; for the same
    reason the loop may not look less often than once a minute, the shortest
    interval a job may have.
14. **Children that do not deliver.** A child failure or timeout is recorded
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
    the finish allowance of item 16. When the parent stops waiting, a child
    that never started is closed there and then (it never will start); one
    that started is left open to record what it does; and one whose function
    gave up — the parent is then woken before its deadline, which only
    happens once every child's function has ended — is recorded as failed.
    "Before its deadline" is read off a clock, so the last five seconds
    before it count as after: there a child with no outcome is taken to be
    still at work. And a child recorded as failed that is in fact still
    working does not go on spending: a phase under way watches its own row
    and stops once the row no longer owes an outcome.
15. **A late child keeps its history.** A child that finishes after the
    parent stopped waiting still writes its own outcome; the row is flagged
    `late` and keeps the time the parent gave up. The parent's result is not
    rewritten. A child that never reports is closed by the reconciler.

### Nothing stays stuck

16. A reconciler pass, on a loop of its own, covers what the outbox cannot:
    a run still `queued` ten minutes after its dispatch was sent is
    dispatched again under a new event id (at most five times); a run still
    queued 24 hours after it was created fails as `never_started`, and is
    not sent from then on, whether or not the pass could end it yet; a run
    past its deadline plus a 15-minute finish allowance is timed out (the
    allowance counts from when its last phase began, when that was after
    the deadline); a
    child its parent stopped waiting for is closed once that allowance has
    passed since the parent gave up and since the child's own limit ran out,
    whichever is later. The pass does not wait for rows: the rows it needs
    (a run's, its job's, its workspace's, its children's, its unsent
    dispatch's) are taken at once or the run is left for the next pass, and
    anything else is waited for a quarter of a second at most. A run it
    cannot end does not stop the rest; each walk over runs carries on, next
    pass, from where this one ran out of its budget, so runs that cannot be
    dealt with never hide the ones behind them; and it reports what it could
    not do, including a run it keeps finding held (`heldRuns`; two workers
    meeting on the rows of one job are not counted). All of it is safe from
    several workers at once.
17. A job whose stored schedule cannot be evaluated is paused with the reason
    on the row; the rest of the batch carries on.
18. **Cancelling stops the work, not only the record.** A cancel writes the
    terminal state first, in one transaction with every child that has not
    finished — those the parent had stopped waiting for among them. Every
    phase that is under way looks at its own row every five seconds and
    stops when it has been called off, the model request in flight with it,
    so an agent stops spending model calls whether or not Inngest was told.
    When the cancel comes through the service, Inngest is told too (the
    caller waits at most five seconds for that) and stops the functions
    between steps. A child whose parent merely stopped waiting is not called
    off — but a cancel of that run, even after it has ended, calls it off.

### Boundaries

19. **The package is a brick** beside orchestration: it may import `runtime`,
    `store` and `llm`, reads no environment, and is handed the database, the
    publisher and (through the chat scope) the model; its clock is the
    database's unless a test hands it one. Inngest
    functions stay in `apps/web/src/server/inngest/functions` and are served
    by the worker, like every other function (ADR-003).
20. **Tenancy.** Every subapp-facing call takes the workspace and filters on
    it before it reads or locks anything, so a call naming another
    workspace's job or run neither sees it nor holds any of its rows. A
    subapp is handed only `jobs` and `runs` (`getScheduler()`); the
    passes, the executor and `admin` — the reads across workspaces, for the
    operator CLI — are a separate object that only the worker and the
    scheduler's own Inngest functions import, and a test fails if anything
    else in the web app or the pipelines does: by any spelling of the
    module's path, by building a scheduler of its own, or by taking the
    runtime from the slot it is kept in.
21. **Model calls** happen only inside Inngest steps that have entered the
    workspace's model scope, so a workspace's own endpoint is used when it
    has one and usage is counted under the workflow's feature (or "Scheduled
    jobs") against the job's creator. A run does not start for a creator
    who is at their AI allowance: its first phase is refused, whether that
    phase is an agent or code, each time it is attempted. Once the first
    phase is done, the children and the last phase are never refused.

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
- The worker runs three more loops — taking slots, sending, reconciling —
  none of which can hold up another. When nothing is due that is two small
  indexed queries per interval (5 s by default), one for due jobs and one
  for due dispatches, a reconciler pass a minute (four queries), a reading
  of the database's clock every half minute, and one query every 15 seconds
  for the backlog gauges. `SCHEDULER_ENABLED=false` switches all
  three off in a worker that should only host functions. With them off
  everywhere nothing is sent, re-sent, expired or timed out either, until a
  loop is back.
- The schedule is as right as the database server's clock. A host with a
  wrong clock does no harm; a database with one runs everything by it, and
  on a single machine that is every container at once.
- A delete of a workspace row cannot deadlock with the tick, but it can with
  the other writers that insert under a row they hold (run-now, a plan step
  saving children, a re-dispatch). Postgres breaks such a deadlock within a
  second and one side fails; a step is retried, a delete may need to be.
  Nothing in the application deletes a workspace today.
- Jobs that share an instant are taken one after another (about 470 a second
  on a laptop). The ones at the back are not counted as missed for the first
  five minutes of waiting; beyond that they are.
- A row another database session holds is never waited for, so it cannot
  stop the loops; the job or run behind it waits until the row is free, and
  the worker names it after a minute. Nothing ends such a session for the
  operator.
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
