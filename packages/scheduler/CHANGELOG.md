# @launchstack/scheduler

## 0.2.0

### Minor Changes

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
- Updated dependencies [52bab9f]
  - @launchstack/llm@0.2.0
  - @launchstack/store@0.2.0
  - @launchstack/runtime@0.2.0
