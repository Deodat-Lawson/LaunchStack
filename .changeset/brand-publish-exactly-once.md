---
"@launchstack/tools": patch
"@launchstack/pipelines": patch
---

Brand posts publish at most once.

- `@launchstack/tools`: the X and Reddit adapters no longer retry a create
  that may have gone out (a 5xx, a dropped connection, an unreadable
  success). They fail without `retryable`, with the "did not confirm the
  post, so it may have gone out" wording LinkedIn and Bluesky already use.
  Only a 429, and a Reddit sign-in that failed before anything was
  submitted, are retried.
- `@launchstack/pipelines`: `sweepStaleBrandClaims` moves a post stuck in
  `publishing` for `STALE_CLAIM_MINUTES` (15) to `failed`, never back to
  scheduled. Updates and deletes apply only to the status they read, so an
  edit can no longer undo a publish claim.
