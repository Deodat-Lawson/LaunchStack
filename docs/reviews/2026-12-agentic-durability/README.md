# Agentic durability review, December 2026

A review of the agentic and durable paths in three verticals: Accelerators
(fit scoring), Vantage (weekly reviews and the v2 task agent) and Growth
(Prospects research, the post writer, brand publishing and outreach). It
covered durability (crashes, retries, idempotency, concurrency, stuck runs,
cost amplification) and how the code handles bad model output (malformed,
truncated, refused, injected or invented replies, provider errors and hangs).

The full report, with every finding, its evidence and the fix plan, is the
document "Agentic durability review: Accelerators, Vantage, Growth". Finding
ids used below: `A` Accelerators, `V` Vantage, `G` Growth, `X` shared code.

## What is in this folder and branch

| Path                                                               | Covers                             | Runs on                                                        |
| ------------------------------------------------------------------ | ---------------------------------- | -------------------------------------------------------------- |
| `apps/web/__tests__/durability-review/vantage/`                    | V1, V2, V3, V5, V7                 | `main`, Postgres for 3 files                                   |
| `apps/web/__tests__/durability-review/growth/`                     | G1 to G12                          | `main`, Postgres                                               |
| `pipelines/src/vantage/__review__/`                                | V6                                 | `main`, no database                                            |
| `pipelines/src/distribution/__review__/`                           | G11                                | `main`, no database                                            |
| `docs/reviews/2026-12-agentic-durability/accelerators-tests.patch` | A1 to A6, A8, A9                   | `accelerators/integration` (the backend is not on `main` yet)  |
| `docs/reviews/2026-12-agentic-durability/harness/`                 | X1 to X5 and the end-to-end tables | Any checkout, with a local Postgres and the Inngest dev server |

**These tests assert today's behaviour.** Each one documents a defect, so it
fails once that defect is fixed. When you fix one, invert its assertions and
move it next to the code as a regression test.

## Running the tests

The Postgres tests skip unless `DATABASE_URL` names their own review database
(`ls_vantage_review`, `ls_growth_review` or `ls_accel_review`). This keeps them
off shared databases: some create temporary tables or triggers, and they leave
test companies behind. Create each database once, with the `vector` extension
available, and migrate it:

```bash
createdb -h 127.0.0.1 -U postgres ls_growth_review
DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_growth_review pnpm db:migrate
```

Common environment for every run (placeholders only; no real keys are used):

```bash
export SKIP_ENV_VALIDATION=1 CHAT_BASE_URL=https://ci.invalid/v1 CHAT_API_KEY=placeholder OPENAI_API_KEY=placeholder BETTER_AUTH_SECRET=placeholder-secret-for-tests INNGEST_EVENT_KEY=placeholder
```

Vantage:

```bash
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_vantage_review TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_vantage_review LS_VANTAGE_REVIEW_PG_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_vantage_review
```

```bash
cd apps/web && pnpm exec jest --runInBand --testPathPatterns durability-review/vantage/
```

Growth:

```bash
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_growth_review TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_growth_review
```

```bash
cd apps/web && pnpm exec jest --runInBand --testPathPatterns durability-review/growth/
```

Pipelines (no database):

```bash
cd pipelines && npx vitest run src/vantage/__review__/ src/distribution/__review__/
```

Accelerators, on a checkout of `accelerators/integration`:

```bash
git apply docs/reviews/2026-12-agentic-durability/accelerators-tests.patch
```

```bash
export DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_accel_review TEST_DATABASE_URL=postgresql://postgres:postgres@127.0.0.1:5432/ls_accel_review
```

```bash
cd apps/web && pnpm exec jest --runInBand --testPathPatterns durability-review/accelerators/
```

Last results: Vantage 11 jest + 4 vitest, Growth 15 jest + 4 vitest,
Accelerators 14 jest. All pass.

## The fault-injection harness

The end-to-end tables in the report came from these scripts. They run the real
worker, the Inngest dev server and Postgres against a fake OpenAI-compatible
model that injects faults.

- `fake-llm.mjs`: the fake model (chat with tool calls, structured output,
  embeddings). Fault modes: `http429`, `http500`, `http400`, `hang`,
  `malformed`, `truncated`, `empty`, `refusal`, `inject`, `badrefs`,
  `wrongkeys`, `nulls`, `offanchor`, `huge`, `askowner`, plus `delayMs`.
  `POST /__rules` adds rules scoped by text in the prompt (each scenario puts
  a unique `E2E-…` marker in its data), `GET /__log` lists calls, and
  `POST /__reset` clears both.
- `stack.sh`: `up <repo> <db>`, `worker-start`, `worker-kill` (SIGKILL, to
  simulate a crashed container) and `down`. It writes `run/worker.env`, which
  points the worker's model, embedding and Inngest URLs at the local fakes.
- `accel-scenario.mjs` with `accel-seed.ts`: seed a company, add fault rules,
  click Score, and poll the run. It reports model calls, tokens metered,
  children, dispatches and saved matches. Options: `--kill-after`,
  `--restart-after`, `--second-click`.
- `vantage-agent.ts`: runs the real v2 task agent loop (tool calls, provider
  retry, result validation) against the fake, with in-memory database ports.
- `structured-retry-probe.ts`: counts provider calls made by the shared
  `invokeStructured` for one fault mode.
- `slow-proxy.mjs`: adds latency in front of the Inngest dev server.

To run the TypeScript scripts, copy them into `apps/worker/e2e-scratch/` and
run them with `npx tsx` from `apps/worker`, after sourcing `run/worker.env`.
Run `accel-scenario.mjs` from the root of an `accelerators/integration`
checkout (or set `WORKTREE`), after `stack.sh up <that checkout> <database>`.
For example, one Accelerators scenario where every model reply is malformed:

```bash
node docs/reviews/2026-12-agentic-durability/harness/accel-scenario.mjs malformed-always '[{"mode":"malformed"}]' 10 900
```

A worker crash in the middle of a 20-second model call. `valid` is the fake's
normal answer, here delayed. The kill and restart times count from the
script's start, and seeding takes about 12 s, so the kill lands about 5 s into
the call. With `--restart-after=167` instead, the worker stays down for about
2.5 minutes: that is the X5 outage, where the run fails.

```bash
node docs/reviews/2026-12-agentic-durability/harness/accel-scenario.mjs crash-mid-call '[{"mode":"valid","delayMs":20000}]' 10 180 --kill-after=17 --restart-after=24
```
