---
"@launchstack/pipelines": patch
---

Weekly-review validation checks numbers against the sources a claim cites.
`weeklyReviewUngroundedNumbers` compares each number in a fact, conflict or
key figure with the numbers its cited sources state, by magnitude ($9.9M =
9,900,000). An unstated number fails with the new recoverable rule code
`ungrounded_number`, and the deterministic fit drops those items. A fact or
conflict citing an unknown source is dropped (`claim_citation_invalid`)
instead of being kept on its remaining refs.
