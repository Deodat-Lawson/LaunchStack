---
"@launchstack/pipelines": patch
---

The Prospects fit checks fail closed.

- The listing check asks once more about candidates missing from an answer.
  Any still unjudged are not kept: they are reported in `unanswered` and the
  round stops with `UnansweredFitCheckError`, which the run shows as
  incomplete. Candidates go to the model as JSON, without email addresses or
  phone numbers.
- The check after research also asks once more. A company still without a
  verdict carries the risk flag "fit not checked after research"
  (`FIT_NOT_CHECKED_FLAG`), and the run summary counts it in
  `fitUncheckedAfterResearch` and is marked degraded.
