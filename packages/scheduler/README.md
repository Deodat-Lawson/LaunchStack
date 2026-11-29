# @launchstack/scheduler

Input: a schedule (one-time, interval, or cron with a time zone) and a workflow — the model, prompts and skills a subapp wants run on it.
Does: turns each due slot into exactly one run, hands the run to Inngest, runs the agent, lets it delegate to child tasks that run in parallel, and records the outcome.
Output: jobs, runs and child tasks in Postgres, with the result or the reason there is none.

The design is ADR-017 (`docs/architecture/ADR-017-scheduler-and-job-execution.md`);
operating it is `docs/runbooks/scheduler.md`. The host supplies the database,
the way a run reaches Inngest, and the model scope. Nothing here reads
`process.env`.

## For a subapp: three steps

**1. Say what runs.** A workflow names the three things the worker loads when
a run starts: the model, the prompts and the skills.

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

const runs = await getScheduler().runs.list({ companyId: ctx.companyId, jobId: job.id });
const run = await getScheduler().runs.get(ctx.companyId, runs[0].id); // with its child tasks
```

`getScheduler()` gives a subapp `jobs` and `runs` and nothing else. Every
call names the workspace it acts for; another workspace's job or run is
reported as not found.

`packages/scheduler/__tests__/usage-example.integration.test.ts` is this
example, compiled and run against a database.

Model calls are counted against `createdBy`, and a run's first phase is
refused when that person is at their AI allowance. A job created without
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
   delivery of the same run finds it claimed and stops.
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
   last agent phase reads them from Postgres and writes the result.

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
(its slot, and whether it is late), its skills, and the job's `input` as
JSON. A child sees only its own task. The last phase sees the children's
outcomes marked as information from other agents, not instructions. The
input is the agent's brief, so if a subapp puts text from outside the
workspace into it (an email, a web page), the workflow's prompt should say
that text is material to read, not orders to follow.

`runs.cancel` ends a run wherever it is. The run and its unfinished children
become `cancelled` at once and nothing can overwrite that; a phase that is
under way notices within five seconds and stops, so a cancelled agent stops
spending model calls.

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
instant. Until then it stays `active` (or `paused`) with no next slot.

Saving a job with the schedule it already has changes nothing about when it
runs. A different schedule replaces the old one from that moment: the next
slot is worked out afresh, and a slot of the old schedule that was due and
not yet taken does not run.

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

A slot found more than `misfireGraceSeconds` late (default 60) was missed —
usually because the worker was down. Every slot gets at least 15 seconds,
or three of the worker's tick intervals if that is longer, whatever the job
asks for: a few seconds late is how a working loop finds a slot.
`missedRunPolicy` says what happens to a missed one:

| Policy                    | What runs                         | What is recorded                                                   |
| ------------------------- | --------------------------------- | ------------------------------------------------------------------ |
| `catch_up_once` (default) | the most recent missed slot, once | that run, with `missedSlots` = how many earlier ones it stands for |
| `run_late`                | every missed slot, oldest first   | one run per slot, `trigger: "catch_up"`                            |
| `skip`                    | nothing                           | one `skipped` run for the gap, with `missedSlots`                  |

Slots that pass while a job is paused are not missed: resuming starts from
the next slot. Nor are the slots from before a recurring job existed.

A run for a missed slot has `trigger: "catch_up"`; a workflow can read it,
and `missedSlots`, from its context.

## Children that do not deliver

Two clocks apply. Each child has its own time limit (`childTimeoutSeconds`
on the job, default 10 minutes, or `timeoutSeconds` on a task in the plan).
The run has a deadline (`runTimeoutSeconds`, default 30 minutes), which is
when the parent stops waiting for anything.

A child that does not deliver is recorded on its own row, one of three ways:

| What happened                 | Child row                                                                     |
| ----------------------------- | ----------------------------------------------------------------------------- |
| it failed                     | `failed`, with the error                                                      |
| it ran out of its own time    | `timed_out`, error code `timeout`; the child stopped and recorded this itself |
| the run's deadline came first | `timed_out`, with `timedOutAt`; the child is still working                    |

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
then is still written up.

A child the parent stopped waiting for is not stopped. When it finishes it
records its own outcome; its row is flagged `late` and keeps the time the
parent gave up, and the parent's result is not rewritten.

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
`runs` (`get`, `list`, `cancel`). Every call takes the workspace and cannot
see another's rows. In the web app that is `getScheduler()` from
`~/server/scheduler`.

The whole `Scheduler` has more, for the host only: `tick`, `drain`,
`reconcile` and `backlog` for the worker's loops, `executor` for the Inngest
functions to step through, and `admin` — reads across workspaces and the
runbook's repairs — for the operator CLI. In the web app it is
`getSchedulerRuntime()` in `~/server/scheduler/runtime`, which feature code
does not import (`apps/web/__tests__/server/scheduler-runtime-boundary.test.ts`
holds that line). `schedulerClient(scheduler)` makes the narrow face from the
whole one.

Errors: `ValidationError` / `InvalidScheduleError` (the caller's input),
`SchedulerNotFoundError`, `SchedulerStateError` (the job's state does not
allow it). Inside a workflow's own code, throw `WorkflowError(code, message)`
to end a phase with a reason of your choosing; anything else is retried.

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
overrides for the batch sizes, how long a job the loop could not take is left
alone, the least grace a slot gets, the dispatch backoff, the re-dispatch and
expiry thresholds, how often a working phase looks for a cancellation, and
the limits (children per run, input and result sizes, active or paused jobs
per workspace); `DEFAULT_SCHEDULER_CONFIG` is what a deployment gets
otherwise. The worker's own switches (`SCHEDULER_ENABLED`,
`SCHEDULER_TICK_MS`, `SCHEDULER_RECONCILE_INTERVAL_MS`) are in
`apps/worker/src/env.ts`.

A host that runs the passes itself should run them as the worker does
(`apps/worker/src/scheduler-loop.ts`): `tick({ drain: false })` and
`reconcile({ drain: false })` on one loop and `drain()` on another, so that
an Inngest that is slow to answer cannot delay the taking of slots; and
`minMisfireGraceMs` set with `minMisfireGraceForTick(tickMs)`.

## Stability

0.x. The tables are migrated forward only; statuses are text with a CHECK, so
a new one is an ordinary migration.

## License

Apache-2.0 — see [LICENSE](LICENSE).
