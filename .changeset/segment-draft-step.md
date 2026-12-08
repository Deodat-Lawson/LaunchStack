---
"@launchstack/pipelines": minor
---

Distribution gains a draft-segments step, at `@launchstack/pipelines/distribution/draft`.
`draftSegments` (and `draftSegmentsWithUsage`, which also returns the model's
token usage) reads a pasted text, such as a Chat answer about who buys, into
draft segments: one per kind of buyer, with the kinds, the places it names,
who is not a fit, who uses the product, and what is sold (from the text, a
context, or the company profile as the last resort). Lines it could not place
come back in `notKept` rather than being dropped. A text about what is sold,
not who buys, makes no segments.

The model's answer is normalized before it is returned: names cut at a word to
`SEGMENT_DRAFT_LIMITS.nameChars` without a dangling "and", segments of the same
name merged, each kind kept once across the draft (lower case, acronyms as
written), a segment with no kinds searching for its own name, places kept only
when the text names them, and every list capped by `SEGMENT_DRAFT_LIMITS`. The
prompt is the new `draft-segments` playbook (`PlaybookName` gains it).
