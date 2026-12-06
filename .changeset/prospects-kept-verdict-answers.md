---
"@launchstack/pipelines": minor
---

A Prospects run takes a kept fit verdict as the answer instead of asking the
chat model about the same company again.

- `fillShortlist` takes `known`: verdicts already in hand, by id. Such a
  company is never put to `judge`. Its turn comes where it would have come
  and its verdict is the answer, taken and taught to the learner exactly as
  the judge's would be. So a round is the same companies' turns with or
  without them, and when the judge would have repeated the kept verdicts the
  shortlist is the very one a run that asks about everyone makes (without
  `maxChecks`, which a run does not set: a verdict in hand is not a check).
  The result gains `known` (the ids answered that way, in order); `checked`,
  `rounds` and `verdicts` count only what `judge` was asked.
- `standingVerdict` decides whether a kept verdict still answers for a
  company that was gathered again. The question is matched by the caller: the
  verdict was kept under the run's `segmentKey`. A verdict given on the
  listing answers while the listing reads as it did then, for
  `KEPT_VERDICT_DAYS` (90). A yes from research answers for the same 90 days
  whatever the listing says now. A no from research stands, so a company
  research ruled out is not read, and not researched, a second time for as
  long as the segment asks the same question.
- The resolve step reads the queue's kept verdicts (`listKeptVerdicts`) and
  passes the standing ones to the loop. A no that answered counts in the
  run's "left out" warning with the fit check's own. A fit check that breaks
  off does not hand a place it left open to a company an earlier run turned
  away.
- A company a person has already decided on in the segment (qualified,
  pursued, won or not a fit, as `fitDecision` reads the deal's stage) gets no
  kept verdict from `listKeptVerdicts`, so it is asked about as before: a
  person's decision outranks the fit check's, here as in `listFitExamples`.
  Without this a research no could keep a company a person had qualified off
  the run's list.
- The resolve step keeps only what the fit check said in this run (it passes
  `saveFitVerdicts` those verdicts and no others), so a verdict that answered
  keeps its date and does not outlive its 90 days. In `saveFitVerdicts`, a
  later look at the listing still leaves a research verdict for the same
  question in place, but only while that verdict answers: a yes from research
  older than 90 days is replaced by what the listing says now.
- `FitCheckSummary.known` (optional): how many companies came up and were not
  asked about. `rejected` counts a kept no that answered as well.

A failure to read the kept verdicts never stops a run: every company is
asked about, as on a first run. What is spared is the look at the listings: a
company that makes the list is still researched, and the fit check after
research still asks every time, since it reads what research found, not the
listing. Research may ask a narrower question than the run (one kind of buyer,
one area); its no is then kept under that question (`researchVerdictKey`) and
does not answer a run of the whole segment.
