---
"@launchstack/tools": minor
"@launchstack/pipelines": patch
---

The campaign claim check treats the workspace's own company profile as a
source. `checkClaimSources` now judges every claim against the profile
(`getCompanyProfileLines`: the company's description, industry, headcount and
its profile facts) as well as its documents, so a draft that restates the
company's description of itself is no longer "unsupported". A profile-backed
claim carries `match.source: "company-profile"`; a claim the profile
contradicts is "contradicted" even when a document states it; a profile that
cannot be read or judged leaves claims "unchecked", never "supported".
