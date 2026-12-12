---
"@launchstack/pipelines": minor
"@launchstack/tools": minor
---

Make Prospects runs durable (agentic durability review, Growth).

- Runs always end (G1): an inline keyless run fails its row on any error,
  beats its row every 30 seconds and ends after 45 minutes; `failStaleRuns`
  ends an inline run whose row is silent for 3 minutes. Stop works (G13).
- A run whose job could not be queued is failed instead of left queued (G2).
- Research is billed once per run and company (G4): a repeated step reuses
  this run's research, debits are unique per reference, and a run's credits
  come from the ledger (`DistributionPorts.creditsForRun`).
- A refused debit ends the run as out of credits and counts only accepted
  debits (G5): `debitCredits` reports `"charged" | "already_charged" |
"refused"`, `hasCredits` is checked before research, and runs record an
  `endReason`.
- A company whose research keeps failing is that company's result
  (`couldNotResearch`, `RunSummary.unresearched`); the run completes (G12).
- One live run per segment (G14): `createRunIfIdle` throws
  `RunInProgressError` while one is going.
- Run lifecycle from `growth/prospects-run-lifecycle`: frozen run input,
  per-run results, rerun, clarifying questions. In `@launchstack/tools`,
  `publicHttpsUrl` keeps page pictures to public https URLs.
