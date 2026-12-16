# @launchstack/scheduler

## 0.2.0

### Minor Changes

- 5921f28: Workflows can declare `spendsModel` for code phases that call a model
  themselves. The scheduler then resolves a model on the run's behalf before
  planning, so a person at their AI allowance is refused there instead of
  spending in child phases that run unenforced.
- 2edb3a3: Accelerators fit scoring holds up against bad model output and scraped
  catalogue text.
  - `@launchstack/pipelines`: `settleEligibility` decides eligibility by a fixed
    rule, so a bare "ineligible" with no evidence no longer hides a Program.
    Each Program's catalogue text is fenced in the grading prompt with source
    ids scoped to that Program, and `sanitizeCatalogueProgram` cleans catalogue
    records at import.
  - `@launchstack/scheduler`: a workflow can set `queuedExpiryMs`, a queued
    expiry shorter than the service's own, so a run someone is waiting on fails
    as never started within minutes instead of holding its job for a day.

- db5199e: Scheduler runs ride out worker outages without paying for faults more than once (durability review X5), and their records say what happened (X4).
  - The scheduler's Inngest functions get 8 retries, so a worker that is down for a restart is waited for. Real work is still capped at 3 attempts per phase, counted in Postgres: a run's new `phase_attempts` column and a child's `attempts`, which now go up on every attempt that reached a worker.
  - New end states: `attempts_exhausted` (a phase was started more often than allowed), `output_invalid` (the model's answer could not be used; final at once, also `OutputInvalidError`), `provider_unavailable` (the provider could not be reached on the last attempt; also `ProviderUnavailableError`) and `worker_unreachable` (Inngest gave up because it could not reach the worker).
  - Usage is counted for every model call, code phases and failed attempts included, and `runs.get` reports `totalUsage` with the children's usage added in.

- 48a00a6: New package: scheduled jobs and agent runs (ADR-017). A subapp registers a
  workflow — the model, prompts and skills to run — and creates jobs on a
  one-time, interval or cron schedule (with a time zone). The service turns
  each due slot into exactly one run, hands it to Inngest through a dispatch
  outbox that retries with the same event id, lets the agent delegate to child
  tasks that run in parallel, and records the outcome, including what was
  missing when a job allows partial results. Missed slots follow the job's
  policy: run late, catch up once, or skip.

### Patch Changes

- Updated dependencies [862fabc]
- Updated dependencies [fafd939]
- Updated dependencies [c8750e4]
- Updated dependencies [1237451]
- Updated dependencies [2c09443]
- Updated dependencies [bb64f34]
- Updated dependencies [ee41d64]
- Updated dependencies [ba11446]
- Updated dependencies [fc83cb5]
- Updated dependencies [48a00a6]
- Updated dependencies [b08dc2a]
- Updated dependencies [20b85c7]
- Updated dependencies [47f1803]
- Updated dependencies [bbb6f8b]
- Updated dependencies [52bab9f]
  - @launchstack/llm@0.2.0
  - @launchstack/store@0.2.0
  - @launchstack/runtime@0.2.0
