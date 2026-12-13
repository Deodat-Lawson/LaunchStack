---
"@launchstack/scheduler": minor
---

Scheduler runs ride out worker outages without paying for faults more than once (durability review X5), and their records say what happened (X4).

- The scheduler's Inngest functions get 8 retries, so a worker that is down for a restart is waited for. Real work is still capped at 3 attempts per phase, counted in Postgres: a run's new `phase_attempts` column and a child's `attempts`, which now go up on every attempt that reached a worker.
- New end states: `attempts_exhausted` (a phase was started more often than allowed), `output_invalid` (the model's answer could not be used; final at once, also `OutputInvalidError`), `provider_unavailable` (the provider could not be reached on the last attempt; also `ProviderUnavailableError`) and `worker_unreachable` (Inngest gave up because it could not reach the worker).
- Usage is counted for every model call, code phases and failed attempts included, and `runs.get` reports `totalUsage` with the children's usage added in.
