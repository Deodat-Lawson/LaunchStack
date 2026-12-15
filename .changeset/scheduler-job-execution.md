---
"@launchstack/scheduler": minor
---

New package: scheduled jobs and agent runs (ADR-017). A subapp registers a
workflow — the model, prompts and skills to run — and creates jobs on a
one-time, interval or cron schedule (with a time zone). The service turns
each due slot into exactly one run, hands it to Inngest through a dispatch
outbox that retries with the same event id, lets the agent delegate to child
tasks that run in parallel, and records the outcome, including what was
missing when a job allows partial results. Missed slots follow the job's
policy: run late, catch up once, or skip.
