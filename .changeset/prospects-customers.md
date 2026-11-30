---
"@launchstack/pipelines": minor
---

The distribution pipeline can look for customers: businesses that would buy
what the seller offers for their own use, not only channel partners that
resell it.

- `PARTNER_KINDS` gains `customer` (`CUSTOMER_KIND`, `looksForCustomers`). A
  run for customers plans with `playbook/plan-customer.md` (the buyer types
  themselves, by sub-type, size and city; never distributors unless a buyer
  type is one), researches with `playbook/research-customer.md` (what it is,
  how to reach it, who decides, size, why it might buy), matches companies
  against a brief that names the buyer types and nothing about channels, and
  scores a customer's role from the fit check's yes after research instead of
  from a distributor role.
- A customer program with no territories is worldwide (`isWorldwide`; a
  reseller program still needs one): the planner
  chooses the countries, no company is left out for where it is, and the
  territory score is full. Keyless runs refuse a worldwide program
  (`WORLDWIDE_NEEDS_SEARCH`).
- The planner asks the model for a looser plan shape (`PlanFromModelSchema`)
  and reads it with `planFromModel`: a territory written as `"SG"`,
  `"Singapore"` or `{ country }`, a missing label or rationale, and a query
  that is still invalid is dropped instead of failing the plan. The provider no
  longer refuses the response format.
- Research reads the company's own site first (the keyless page reader) and
  hands the research agent those pages and facts (`DossierAgentInput.prior`);
  when the agent runs out of budget, fails its grounding check or errors, the
  reader's dossier stands, and when both succeed the reader's contacts,
  certifications, countries and size are added (`researchSiteFirst`,
  `combineResearch`). The default ports use it.
- The page reader records international phone numbers (placeholders
  dropped) and, when no mailbox is printed, the contact page.
- `withWwwFallback` asks again on `www.` when a bare address does not answer;
  `createDomainCheck` / the `domainExists` port leave out companies whose
  domain no longer exists before the fit check.
- A record's stated headquarters (`headquartersIn`) decides its country over
  the country a search was aimed at; 36 trade-hub countries are known by name
  (`NAMED_COUNTRIES`). Company index text loses its markdown heading and
  doubled name, and its industry sentence becomes a category
  (`readCompanyRecord`, subpath `./distribution/company-text`).
- `runDistributionPipeline` researches four candidates at a time.
- `lookUpPlace` tells a place the geocoder knows from one it does not and from
  a geocoder that cannot be reached, and accepts only administrative places
  settlements and islands (an office named "FDA" is not a place).
