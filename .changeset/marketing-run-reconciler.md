---
"@launchstack/pipelines": patch
---

Post-writer runs can always be brought to a final state. New run helpers:
`requeueMarketingRun` stamps the heartbeat when a run is re-sent,
`listAbandonedMarketingRuns` and `failAbandonedMarketingRun` let a reconciler
find runs with no sign of life and end those out of attempts, and
`failUnclaimedMarketingRun` fails a queued run whose start event could not be
sent.
