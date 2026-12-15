# @launchstack/scheduler

Input: a schedule (one-time, interval, or cron with a time zone) and a workflow — the model, prompts and skills a subapp wants run on it.
Does: turns each due slot into exactly one run, hands the run to Inngest, runs the agent, lets it delegate to child tasks that run in parallel, and records the outcome.
Output: jobs, runs and child tasks in Postgres, with the result or the reason there is none.

The design is ADR-017 (`docs/architecture/ADR-017-scheduler-and-job-execution.md`);
operating it is `docs/runbooks/scheduler.md`. The host supplies the database,
the way a run reaches Inngest, and the model scope. Nothing here reads
`process.env`, and nothing here goes by the host's clock: the time is the
database's (see [Time](#time)).

## For a subapp: three steps

**1. Say what runs.** A workflow names the three things the worker loads when
a run starts: the model, the prompts and the skills. It lives with the
subapp's own code; a vertical under `pipelines/` first adds this package to
`pipelines/package.json` (`"@launchstack/scheduler": "workspace:^"`), which
does not depend on it yet.

```ts
// pipelines/src/vantage/agenda-workflow.ts
import { clockSkill, defineWorkflow, parseSkillMarkdown } from "@launchstack/scheduler";
import { z } from "zod";

export const weeklyAgenda = defineWorkflow({
  subapp: "vantage",
  name: "weekly-agenda",
  version: "1", // recorded on every run; bump it when the prompts change
  usageFeature: "vantage", // what the usage page counts its model calls as
  inputSchema: z.object({ focus: z.string().optional() }).strict(),
  agent: {
    model: { route: "reasoning", maxTurns: 10, tokenBudget: 80_000 },
    prompts: {
      system: "You prepare the founders' weekly agenda from this week's evidence.",
      plan: "Split the work by area only when the areas are independent.",
      synthesize: "Three to five topics, each with the decision to make.",
    },
    skills: [clockSkill, parseSkillMarkdown(agendaSkillMarkdown, { tools: [readEvidenceTool] })],
  },
});
```

**2. Register it.** Add it to `apps/web/src/server/scheduler/workflows.ts`.
The web app then accepts jobs for it and the worker can run them.

**3. Create a job.** From any server code that has the workspace:

```ts
import { getScheduler } from "~/server/scheduler";

const { job } = await getScheduler().jobs.ensure({
  companyId: ctx.companyId,
  subapp: "vantage",
  workflow: "weekly-agenda",
  jobKey: "weekly-agenda", // creating "the" job twice returns the first
  name: "Weekly agenda",
  schedule: { kind: "cron", expression: "0 9 * * 4", timezone: "America/New_York" },
  input: { focus: "pricing" },
  createdBy: ctx.authUserId, // model calls count against this person
  allowPartialResults: true,
});

// Newest first. Empty until the job's first slot has come round.
const [latest] = await getScheduler().runs.list({ companyId: ctx.companyId, jobId: job.id });
const run = latest ? await getScheduler().runs.get(ctx.companyId, latest.id) : null; // with its child tasks
```

`getScheduler()` gives a subapp `jobs` and `runs` and nothing else. Every
call names the workspace it acts for; another workspace's job or run is
reported as not found.

`packages/scheduler/__tests__/usage-example.integration.test.ts` takes the
same three steps against a database. It builds its own scheduler and plays
the worker's part by hand, which a subapp never does.

Model calls are counted against `createdBy`, and a run does not start for a
person who is at their AI allowance: its first phase is refused, each time
it is attempted, whether that phase is an agent or code (as long as some
phase of the workflow is an agent). Once a run has started, its children and
its last phase are counted and never refused. A job created without
`createdBy` is checked against nobody's allowance, and there is no spending
limit per workspace: a subapp that creates jobs on a system's behalf has to
decide who pays.

## What a run does

```
queued ──claim──▶ running ──plan──▶ waiting_for_children ──▶ (finish) ──▶ succeeded | partial
                     │                                                    failed | timed_out
                     └────────── the agent produced the result ─────────▶ cancelled
```

1. **Claim.** The worker moves the run from `queued` to `running`. A second
   delivery of the same run finds it claimed and stops. The run's time limit
   counts from here, so the claim is made at the moment the first phase
   starts, in the same step: a run that is waiting its turn is still `queued`.
2. **Plan.** The worker loads the workflow's model, prompts and skills and
   runs the first agent phase. The agent either hands in the result, or
   returns a **child-task plan**: up to `maxChildren` tasks, each with a
   stable id it chose (`pricing`, `pipeline`, …).
3. **Children.** The plan and its child ids are saved, the run becomes
   `waiting_for_children`, and every child is invoked at once with
   `step.invoke()`. They run in parallel, six of a workspace's children at a
   time; the rest wait their turn. Each child is its own agent and sees only
   its own task. The parent holds no execution slot while it waits.
4. **Finish.** When the children's outcomes are in (or the wait is over) the
   last agent phase reads them from Postgres and writes the result. The run
   stays `waiting_for_children` through this phase.

One phase is one Inngest step, and Inngest gives a step two hours. A phase is
therefore stopped after 110 minutes at the latest, whatever its run was given.
A first phase stopped that way ends the run `timed_out` with the error code
`phase_time_limit`, not `deadline_exceeded`: a longer run timeout would not
have helped, and the work has to be split into child tasks.

A phase can be replaced with code — `plan`, `runChild`, `synthesize` on the
workflow — and a workflow with all three needs no model at all (the built-in
`scheduler/smoke` is one). The other built-in, `scheduler/brief`, is a
complete agentic workflow to copy from: given `{ goal, audience?, parts? }`
it answers the goal itself, or hands each part to its own agent and writes
the brief from what they return.

The workflow's `plan` prompt decides when the agent delegates: it is shown
last, as this job's instructions, and the general advice to delegate only
truly independent pieces applies where it is silent.

What an agent is shown: the workflow's system prompt, how the run came about
(its slot, and whether it is late), its skills, and — in the first and the
last phase — the job's `input` as JSON. A child agent sees only its own task:
the title and instructions the plan gave it, and that task's own input. The
job's input is not passed on to it, so the first phase has to put whatever a
child needs into its task. (A child written as code, `runChild`, is the
workflow's own code and reads the job's input from its context like the
other phases.) The last phase sees the children's outcomes, each fenced
in a block of its own and marked as information from other agents, not
instructions; nothing a child handed in can end its block early. The input is
the agent's brief, so if a subapp puts text from outside the workspace into
it (an email, a web page), the workflow's prompt should say that text is
material to read, not orders to follow.

`runs.cancel` ends a run wherever it is. The run and every child that has not
finished become `cancelled` at once — the ones the parent had already stopped
waiting for included — and nothing can overwrite that. A phase that is under
way notices within five seconds and stops, a model request in flight is
abandoned with it, and a cancelled agent spends no more model calls. On a run
that has already ended, `cancel` leaves the run as it is (`cancelled: false`)
and still calls off any child that is at work; `childrenStopped` says how
many. The call does not wait on Inngest for more than five seconds, and a
publisher that fails cannot fail it. A reason left out, empty or `null` is
recorded as "Cancelled".

## Schedules

| Kind     | Spec                                           | Next slot                                |
| -------- | ---------------------------------------------- | ---------------------------------------- |
| one-time | `{ kind: "once", at: Date }`                   | that instant; then the job has no more   |
| interval | `{ kind: "interval", everySeconds, startAt? }` | previous slot + interval (minimum 60 s)  |
| cron     | `{ kind: "cron", expression, timezone? }`      | the next match in the zone (default UTC) |

A recurring job never starts in the past. An interval's `startAt` fixes where
its slots fall; if it is already past, the first slot is the next one on that
grid, so "hourly since January" created today first runs at the top of the
next hour. A one-time job whose instant is already past is found late, and
the missed-run policy below decides what happens.

A one-time job is `completed` once the run for its instant has ended —
whether the schedule started that run or `runNow` did, for that same
instant. Until then it stays `active` (or `paused`) with no next slot. A
completed job can still be run with `runNow`, which is how its work is done
again after a run that failed or a slot that was skipped; it stays
`completed`. Only an archived job cannot be run. An archived job gives up
its `jobKey`: `ensure` with that key creates a new job.

Saving a job with the schedule it already has changes nothing about when it
runs. That includes an interval saved again with the `startAt` it was given:
the start itself is not stored, so it is compared by where its slots fall. A
different schedule replaces the old one from that moment: the next slot is
worked out afresh, and a slot of the old schedule that was due and not yet
taken does not run.

Cron is the five-field form (`minute hour day-of-month month day-of-week`)
with lists, ranges, steps, month and weekday names, and `@hourly`, `@daily`,
`@weekly`, `@monthly`, `@yearly`. A weekday range may end on Sunday
(`fri-sun`). When day-of-month and day-of-week are both given, a day matches
if either does, as in every cron; a field that starts with `*` is not "given",
so `*/2` in a day field keeps its step. Around a daylight-saving change a
schedule tied to particular hours fires exactly once (a time in the skipped
hour fires when the clocks jump; a time in the repeated hour fires on its
first pass); a schedule that allows every hour keeps its real-time rhythm.

`timezone` is an IANA name: `UTC`, or an Area/Location name such as
`Europe/London`. It is stored as written. Abbreviations such as `BST`, `IST`
or `PST` are refused with an `InvalidScheduleError`: they are not IANA names,
and JavaScript resolves them to places their letters do not suggest (`BST` is
Dhaka).

One slot is one run: `(job id, scheduled instant)` is unique in the database.

## When a slot is found late

A slot found more than `misfireGraceSeconds` late (default 60) was missed.
The usual reason is that the worker was down. The others: the job could not
be taken for longer than its grace although the loop was running (another
database session held its row, or its own writes kept failing); a one-time
job was created, or resumed, after its instant; or the loop had more than
five minutes of due jobs in front of it. Every slot gets at least 15 seconds,
or three of the worker's tick intervals if that is longer, whatever the job
asks for: a few seconds late is how a working loop finds a slot. And a slot
that came due while the loop was already working through other due jobs is
waiting its turn, not missed: lateness is counted from when the loop began
that stretch of work, for up to five minutes of it. `missedRunPolicy` says
what happens to a missed one:

| Policy                    | What runs                         | What is recorded                                                   |
| ------------------------- | --------------------------------- | ------------------------------------------------------------------ |
| `catch_up_once` (default) | the most recent missed slot, once | that run, with `missedSlots` = how many earlier ones it stands for |
| `run_late`                | every missed slot, oldest first   | one run per slot, `trigger: "catch_up"`                            |
| `skip`                    | nothing                           | one `skipped` run for the gap, with `missedSlots`                  |

The loop takes one slot from each due job per round, and the rounds follow
one another without a pause while anything is still due. So a `run_late` job
that is many slots behind gets them all, oldest first, a round apart, and
its backlog does not stand in front of another job's slot.

Pausing a recurring job holds its slots back: resuming starts from the next
slot from then on, and nothing is run or recorded for the ones before it —
neither those that passed while it was paused, nor one that was already due
and not yet taken when it was paused. A one-time job keeps its instant
through a pause; resumed after it, the instant is late and the policy above
applies. The slots from before a recurring job existed are not missed either.

A run for a missed slot has `trigger: "catch_up"`; a workflow can read it,
and `missedSlots`, from its context.

## Children that do not deliver

Two clocks apply. Each child has its own time limit (`childTimeoutSeconds`
on the job, default 10 minutes, or `timeoutSeconds` on a task in the plan).
The run has a deadline (`runTimeoutSeconds`, default 30 minutes), which is
when the parent stops waiting for anything.

A child that does not deliver is recorded on its own row, one of four ways:

| What happened                             | Child row                                                                                          |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------- |
| it failed, or its function gave up        | `failed`, with the error (`child_failed` when a step kept failing until Inngest stopped trying)    |
| it ran out of its own time                | `timed_out`, error code `timeout`; the child stopped and recorded this itself                      |
| the run's deadline came before it started | `timed_out`, with `timedOutAt` and `finishedAt`; it never ran (`startedAt` is empty)               |
| the run's deadline came while it worked   | `timed_out`, with `timedOutAt` and no `finishedAt`; the child had started and may still be working |

A child's limit is counted from when the child starts, not from when the
parent asked for it: children of one workspace run a few at a time, so some
start late, and they still get their full time. The parent waits for all of
them until the run's deadline, and goes on as soon as the last one has
answered. Then:

- a job with `allowPartialResults: true` finishes as `partial`; the run's
  `missing` lists each child that did not deliver and why, and the last phase
  is told to say what is missing rather than guess;
- any other job fails with `children_failed`, and `missing` is still recorded.

The last phase runs even when the deadline has passed: what the run has by
then is still written up. Its time counts from when it starts, also when its
step started late, waiting its turn behind others of the workspace: the
reconciler gives it that time before it times the run out. If that phase has to be tried again (the model was
unreachable for a moment), the new try works from what has arrived by then,
so a child that reported in between is counted as delivered.

A child the parent stopped waiting for is not stopped, unless the run is
cancelled. When it finishes it records its own outcome; its row is flagged
`late` and keeps the time the parent gave up, and the parent's result is not
rewritten. One that never reports — its worker died — is closed by the
reconciler fifteen minutes after the parent stopped waiting, or fifteen
minutes after the child's own time limit ran out, whichever is later.

A child whose function gave up without recording anything is recorded by the
parent, as `failed` with what the function failed with, when the parent is
woken with every child's function over and more than five seconds of the
run's time left. (Nearer the deadline than that, the wait may simply have
run out, so the child is taken to be still at work, as in the last row
above.) A child recorded as failed this way that is in fact still working
stops within five seconds: a phase under way watches its own row, and stops
once the row is closed and nothing it hands in could be recorded.

A child may be given up to 110 minutes (`childTimeoutSeconds`, 5 to 6600).

## Skills

A skill is instructions plus, optionally, tools — the same unit as a
`SKILL.md`. `defineSkill({ id, title, description, instructions, tools })`
builds one from an object; `parseSkillMarkdown(text, { tools })` reads one
from Markdown with `name` and `description` in its front matter. A task in a
child plan may name the skills it needs; it then gets only those.

`clockSkill` ships with the package: a `current_time` tool, because a model
does not know what day it is and a scheduled agent has to.

## API

| Subpath      | What it is                                                                                                      |
| ------------ | --------------------------------------------------------------------------------------------------------------- |
| `.`          | `createScheduler`, `defineWorkflow`, `createWorkflowRegistry`, skills, the built-in workflows, types and errors |
| `./schema`   | the four Drizzle tables (they ship in the product migration set, `apps/web/drizzle`)                            |
| `./schedule` | schedule math on its own: `parseSchedule`, `nextSlot`, `decideSlot`, `parseCron`, `nextCronOccurrence`          |
| `./testing`  | `scriptedModel`, `manualClock`, `recordingPublisher`, `workflowContext`                                         |

A subapp is handed a `SchedulerClient`: `jobs` (`create`, `ensure`, `get`,
`getByKey`, `list`, `update`, `pause`, `resume`, `archive`, `runNow`) and
`runs` (`get`, `list`, `cancel`). Every call takes the workspace and can
neither see nor lock another's rows. In the web app that is `getScheduler()`
from `~/server/scheduler`.

The whole `Scheduler` has more, for the host only: `tick`, `drain`,
`reconcile` and `backlog` for the worker's loops, `now` for the time the
service goes by, `executor` for the Inngest functions to step through, and
`admin` — reads across workspaces and the runbook's repairs — for the
operator CLI. In the web app it is
`getSchedulerRuntime()` in `~/server/scheduler/runtime`, which feature code
does not import (`apps/web/__tests__/server/scheduler-runtime-boundary.test.ts`
holds that line). `schedulerClient(scheduler)` makes the narrow face from the
whole one.

Errors, all exported from the package: `ValidationError` /
`InvalidScheduleError` (the caller's input), `SchedulerNotFoundError`,
`SchedulerStateError` (the job's state does not allow it). Inside a
workflow's own code, throw `WorkflowError(code, message)` to end a phase with
a reason of your choosing; anything else is retried. Two of these name the
model's part in a failure, so a reader can tell them apart:
`ProviderUnavailableError` (the provider could not be reached or kept
failing; retried, and the last attempt ends `provider_unavailable`) and
`OutputInvalidError` (it answered with something that cannot be used; final
at once, `output_invalid`). A structured-output failure from
`@launchstack/llm` is `output_invalid` without being wrapped.

A phase's work is attempted at most `phaseAttempts` times (three by
default), counted in Postgres: a child's `attempts`, a run's
`phaseAttempts`. Only attempts that reached a worker count, so the host can
give its steps enough retries to wait out a worker that is down without a
fault in the work being paid for more often. The last attempt records a
fault nobody classified rather than throwing it.

A run's `usage` is what its own phases spent, every attempt of them, code
phases included (their model calls are counted through the chat scope's
usage recorder). Each child's is on the child, and `runs.get` adds them up
in `totalUsage`.

What a caller hands in is checked before it reaches the database, and
refused by name with a `ValidationError`: a job or run id, `afterId` or
`beforeId` that is not a whole number (`Number()` of a bad path segment is
`NaN`), a `companyId` that is not a positive bigint, a cancel reason that is
not text. An id that is a whole number and names nothing is "not found":
`null` from `get`, `SchedulerNotFoundError` from a call that changes
something. `getByKey` returns `null` for a subapp or key no job could have.
An `input` has to be a JSON object as JSON sees it: a `Date`, a `URL` or
anything else that turns into a string or an array when written out is
refused.

What is stored is what Postgres can hold: a NUL character is dropped and half
of a surrogate pair is replaced, in names, owners (`createdBy`), inputs,
results and messages alike, rather than failing the write. Nothing else in a
value is changed: keys keep their names, a key called `__proto__` included.
(The database stores an object's keys in an order of its own, as `jsonb`
does: a value read back has the same keys, not always in the same order.) A
value may be nested 4,000 levels deep; deeper is refused by name. A job whose stored schedule this build
cannot read (edited by hand, or written by a newer build) is still returned,
with `schedule.kind` `"unreadable"`; it can be paused, archived, or given a
new schedule with `jobs.update`.

## Testing a workflow

```ts
import { createScheduler, createWorkflowRegistry } from "@launchstack/scheduler";
import { recordingPublisher, scriptedModel, submits } from "@launchstack/scheduler/testing";

const model = scriptedModel([
  submits({ decision: "delegate", tasks: [{ id: "a", title: "A", instructions: "…" }] }),
  submits({ summary: "what the child found" }),
  submits({ summary: "the final result" }),
]);
const scheduler = createScheduler({
  db,
  registry: createWorkflowRegistry([weeklyAgenda]),
  publisher: recordingPublisher(),
  models: model.models,
});
```

`executor.claim` / `plan` / `claimChild` / `executeChild` / `finish` then
play the worker's steps; `model.calls` holds what the model was shown.

## Configuration

Nothing here reads `process.env`. `createScheduler({ config })` takes
overrides for the page size and budget of a pass, how long a job whose own
transaction fails is left alone, the least grace a slot gets, the dispatch
backoff, the re-dispatch and expiry thresholds, how long the reconciler
waits for a row another session holds, after how long a held row is
reported, how near its run's deadline a child's function is still believed
to have given up, how often a working phase looks for a cancellation, the
longest a phase may work, and the limits
(children per run, input and result sizes, active or paused jobs per
workspace — that one is exact, also under concurrent creates);
`DEFAULT_SCHEDULER_CONFIG` is what a deployment gets otherwise. The worker's
own switches (`SCHEDULER_ENABLED`, `SCHEDULER_TICK_MS`,
`SCHEDULER_RECONCILE_INTERVAL_MS`) are in `apps/worker/src/env.ts`.

A host that runs the passes itself should run them as the worker does
(`apps/worker/src/scheduler-loop.ts`): `tick({ drain: false })`, `drain()`
and `reconcile({ drain: false })` each on a loop of its own, so that neither
an Inngest that is slow to answer nor a reconciler pass that meets trouble
can delay the taking of slots; `tick` again at once while it reports `more`;
and `minMisfireGraceMs` set with `minMisfireGraceForTick(tickMs)`. Keep the
tick interval no longer than the shortest interval a job may have (a minute).

## Time

Every decision about time — is a slot due, is it late, has a run passed its
deadline — is made on the database's clock, not the host's. The service reads
it every half minute and carries it forward in between on a timer that a
change to the host's clock does not move. Web app, worker and operator CLI
therefore agree on the time whatever their own clocks say, and a worker
whose clock is wrong can neither take slots early nor time out runs that are
within their limit. What the service cannot know is whether the database's
own clock is right: if that is wrong, the schedule is wrong with it.

`createScheduler({ clock })` replaces this clock, which is what tests do
(`manualClock` in `./testing`).

## Stability

0.x. The tables are migrated forward only; statuses are text with a CHECK, so
a new one is an ordinary migration.

## License

Apache-2.0 — see [LICENSE](LICENSE).
