---
"@launchstack/pipelines": patch
"@launchstack/scheduler": minor
---

Accelerators fit scoring holds up against bad model output and scraped
catalogue text.

- `@launchstack/pipelines`: `settleEligibility` decides eligibility by a fixed
  rule, so a bare "ineligible" with no evidence no longer hides a Program.
  Each Program's catalogue text is fenced in the grading prompt with source
  ids scoped to that Program, and `sanitizeCatalogueProgram` cleans catalogue
  records at import.
- `@launchstack/scheduler`: a workflow can set `queuedExpiryMs`, a queued
  expiry shorter than the service's own, so a run someone is waiting on fails
  as never started within minutes instead of holding its job for a day.
