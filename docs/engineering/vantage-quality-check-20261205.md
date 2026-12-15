# Northstar brief quality check · December 5, 2026

**The scorer understated claim support. The briefs also missed the owner's historical decision evidence.** Across the two briefs, 30 of 32 scored claims are fully supported by their own citations. Two are partly supported. Every one of the 11 automated `unsupported` verdicts is a false negative. Against the historical rubric, neither brief reports a substantive part of any of the five expected findings. All ten missing finding–brief pairs were absent from the respective frozen evidence packets. We found **10 retrieval misses and 0 writing misses** on that rubric.

| Brief | Scorer fully supported | Human fully supported | Human partly / unsupported | Agreement on fully supported vs. all other rows | Historical coverage, scorer → human |
| --- | ---: | ---: | ---: | ---: | ---: |
| Trial 7 · lowest | 3/15 (20.0%) | 14/15 (93.3%) | 1 / 0 | 4/15 (26.7%) | 40% → 0/5 (0%) |
| Trial 3 · lower median | 8/17 (47.1%) | 16/17 (94.1%) | 1 / 0 | 9/17 (52.9%) | 30% → 0/5 (0%) |
| Pooled | 11/32 (34.4%) | **30/32 (93.75%)** | **2 / 0** | **13/32 (40.6%)** | 35% → **0/10 (0%)** |

The eight support rates in ascending order were 20%, 43.75%, 43.75%, 47.06%, 50%, 50%, 53.33% and 56.25%. The arithmetic median is 48.53%, which no brief attained. I used the lower middle observation, trial 3. These two deliberately selected briefs do not estimate a corrected rate for all eight.

**Comparison with Harborlight.** The 97.5% figure was a human judgment on 39/40 claims in three different briefs. On those same briefs, the later labeled Azure scorer marked 33/40 supported and agreed with the human claim labels on 32/40. For Northstar, 45.6% is the scorer's 57/125 across eight briefs, and 28.75% is half-credit coverage of an earlier week's five findings. These are different comparisons. [Original Harborlight hand-check](vantage-v2-slice-20261128.md#L773) · [Later calibration and Northstar results](vantage-v2-slice-20261128.md#azure-scorer-calibration-and-northstar-quality)

## Claim support

I reviewed the exact admitted claims in the scorer's denominator: key figures, topic facts, conflicts and the cited reason for a recommendation. For each row I read the whole frozen text behind every ref attached to **that row**. A neighboring unit in the same document can explain a citation error but cannot repair it. “The supplied evidence does not establish X” can be verified against the finite packet. It does not establish that X is false in the world. I awarded full support only when every factual clause held, including the population, date, units and scope.

### Every claim labeled unsupported

The claim column is verbatim. The excerpt codes identify the exact sentences selected by the judge, reproduced immediately below. Where the two briefs froze different spans of the same document, the table uses only the sentences actually present in that claim's own cited spans.

| Trial · claim ID | Claim as scored | Cited excerpts | Human judgment and reason |
| --- | --- | --- | --- |
| 7 · `keyFigures.1` | Elm qualifying loads 1,780 / 2,000 | E1 | **Supported.** Both qualifying-load counts match, including which is the threshold. |
| 7 · `topics.2.facts.0` | On 2026-10-22, the controller verified 1,780 qualifying completed loads against the 2,000-load requirement for the $22,000 rebate and recorded it as unearned; cancelled assignments and repositioning journeys are excluded. | E1, E2 | **Supported.** The date, controller, count, requirement, dollar amount, exclusions and unearned status all match. |
| 7 · `topics.2.facts.1` | On 2026-10-23, the planner reported 2,240 operational movements, explicitly including cancelled assignments and repositioning journeys and distinguishing that count from qualifying completed loads under the rebate clause. | M1, M2 | **Supported.** The dated planner's count includes both exclusions and is explicitly a different measure. |
| 7 · `topics.2.conflicts.0` | Although the 2,240 operational movements exceed the 2,000 threshold numerically, they are not the qualifying-load measure. The verified qualifying count remains 1,780 and the rebate is recorded as unearned. | E1, E2, M1, M2 | **Supported.** 2,240 exceeds 2,000 arithmetically. The sources separately establish that operational movements do not satisfy the qualifying-load condition. |
| 7 · `topics.2.recommendation` | The verified qualifying count is 1,780 against 2,000; the 2,240 movements include excluded categories. | E1, M1, M2 | **Supported.** The accounting and movement records support all three figures and the distinction used in the recommendation. |
| 3 · `keyFigures.1` | Elm qualifying loads 1,780 / 2,000 | E1 | **Supported.** The labeled numerator and threshold are the two counts in the controller's record. |
| 3 · `keyFigures.2` | Elm rebate $22,000 unearned | E1, E2 | **Supported.** The controller explicitly records the rebate amount and its unearned status. |
| 3 · `topics.1.facts.0` | On 2026-10-22, the controller verified 1,780 qualifying completed loads against the 2,000-load requirement for the $22,000 rebate; the rebate remains unearned. Cancelled assignments and repositioning journeys are excluded. | E1, E2 | **Supported.** Both clauses are explicit, including the date, rebate amount and excluded journeys. |
| 3 · `topics.1.facts.1` | A separate report counted 2,240 operational movements, explicitly including cancelled assignments and repositioning journeys, and distinguishing that count from qualifying completed loads under the rebate clause. | M1, M2 | **Supported.** The planner distinguishes the gross movement count from qualifying loads and lists the same exclusions. |
| 3 · `topics.1.facts.2` | A provisional cash expectation had included the $22,000 rebate based on an operations estimate exceeding 2,000 movements without separating excluded movement types; the later verified qualifying count does not meet the threshold. | P1, P2, E1, E2 | **Supported.** The October 13 provisional estimate and the October 22 verification establish the sequence, categories and shortfall. |
| 3 · `topics.1.conflicts.0` | 2,240 operational movements exceeds 2,000, but that measure includes excluded journey types; qualifying completed loads are only 1,780, leaving the rebate unearned. | M1, M2, E1, E2 | **Supported.** The comparison preserves the two definitions. Only the qualifying count determines whether the rebate was earned. |

The six exact excerpts below account for all 11 verdicts. Unit prefixes are unique within each trial. E and M are identical sentences in both trials' own units.

| Code | Frozen source and unit ref prefix | Exact cited excerpt |
| --- | --- | --- |
| **E1** | Elm treasury worksheet 171 · trial 7 `f4d283e1`, trial 3 `e2dfb1c0` | “On 2026-10-22, controller Sera Holt verified 1780 qualifying completed Elm loads against the 2000-load requirement for the 22000-dollar rebate.” |
| **E2** | Elm treasury worksheet 171 · trial 7 `f4d283e1`, trial 3 `e2dfb1c0` | “The rebate remains unearned because cancelled assignments and repositioning journeys are excluded from qualifying completed loads.” |
| **M1** | Elm docket 317 · trial 7 `41901c8d`, trial 3 `6e91872a` | “On 2026-10-23, planner Freya Dunn reported 2240 Elm operational movements.” |
| **M2** | Elm docket 317 · trial 7 `41901c8d`, trial 3 `6e91872a` | “The 2240 operational movements include cancelled assignments and repositioning journeys and are distinct from qualifying completed loads under the rebate clause.” |
| **P1** | Elm briefing 244 · trial 3 `789700d7` | “On 2026-10-13, Sera Holt provisionally included Elm's 22000-dollar rebate in expected cash after an operations estimate exceeded 2000 movements.” |
| **P2** | Elm briefing 244 · trial 3 `789700d7` | “The estimate had not separated cancelled assignments or repositioning journeys.” |

### Why the scorer rejected supported claims

The saved reason for each of the 11 rows is `numeric_value_missing_from_supporting_evidence`. This reason is assigned **after the semantic judge returns supported**. The numeric check extracts digit runs with an optional decimal point. It reads `1,780` as `1` and `780`, while the cited `1780` yields one token. The same failure occurs for `2,000`, `2,240` and `$22,000`. The values, units and populations in the exhibits settle these cases without relying on a model judgment. [Number extraction](../../scripts/dev/vantage-brief-score.mjs#L239) · [Post-judgment override](../../scripts/dev/vantage-brief-score.mjs#L423)

I also checked the saved numeric failures across all eight trials without changing or rerunning the scorer. Comparing the same claim and selected proof after removing only valid thousands-grouping commas made the numeric test pass for **45 of its 47 failures**, including all 11 above. One row in trial 8 and one in trial 9 still failed that comparison. This diagnoses the numeric check; it does not hand-validate every other clause in those 45 rows.

### The rest of the denominator

All 11 rows the scorer marked supported were fully supported on inspection. Of the ten `needs_review` rows, eight were fully supported and two partly supported. There were no wholly unsupported claims in this sample. For reproducibility, the table below accounts for every review row. The abbreviated IDs expand `Tn` to `topics.n`, `F` to `facts`, `C` to `conflicts`, `R` to `recommendation`, and `K` to `keyFigures`. Indices start at zero.

| Trial | Review row(s) | Human reading |
| --- | --- | --- |
| 7 | K2 | **Supported.** “2 routes” appears in the unit. The preceding complete sentence defers appointment flexibility pending current dispatch coverage. That supports the concise “capacity unverified” label. |
| 7 | T0.F1, T0.R | **Supported.** Certification for five more facilities was an assumption. The cited Aster passages provide neither subsequent completion nor a decision on unattended night departures. Both statements limit themselves to the supplied excerpts. |
| 7 | T1.F0 | **Partly supported.** The deferral and date are explicit. The cited 300-character Harbor unit ends literally at “For the 2 routes, existing route notes did not establish wheth”. The brief attributes a specific conclusion about accommodating the request to those notes. Another trial's longer freeze cannot supply the missing words here. |
| 7 | T1.F1, T1.C0, T1.R | **Supported.** Harbor rejected a timing guarantee before capacity was checked and deferred the flexibility answer until dispatch supplied coverage. Neither cited unit authorizes changing an escort policy. Those narrower statements stand on complete sentences. |
| 3 | T1.R | **Supported.** The verified count is below the rebate threshold. The cited accounting records provide no collection time, as the brief says. |
| 3 | T2.F1 | **Partly supported.** The cited Harbor unit `4b545771` supports unresolved dispatch capacity and gives no escort approval. “Receiving-hour concerns” and “delivery exceptions” are in a different frozen unit, `3ed2d782`, which the brief omitted from this claim's refs. It says “revised access hours could disrupt its receiving routine” and “how delivery exceptions would be communicated.” This is a real citation error in the brief. |
| 3 | T2.R | **Supported.** The cited route and architecture units leave coverage unresolved and give no escort-free authority. The brief bounds the statement to the supplied material. |

The claim agreement in the opening table uses the published support metric: full support versus everything else. Its 13 agreements comprise 11 supported rows and the two review rows we found only partly supported. Restricting agreement to the scorer's **decisive** supported/unsupported labels gives **11/22 (50%)**; the scorer's ten abstentions have no exact three-way human equivalent.

## Coverage and the cause of each miss

I checked the complete admitted report, including the summary and advice, for each expected proposition. I then checked **all 16 frozen sources per brief**, including uncited sources, for the historical facts. Each of the five unique gold passages matched its pinned, actor-readable corpus file and SHA-256. The seed maps the five documents to application IDs 13, 14, 18, 19 and 23. Neither packet contains any of those document IDs, any complete gold passage, or another passage supplying the same substantive result. Word overlaps such as an escort for supplier access cards concern other decisions.

“Retrieval miss” below means the historical finding was available in the seeded corpus but absent at freeze. This test does not isolate which retrieval stage excluded it. A “writing miss” would require adequate evidence in that brief's frozen packet and an omission from its report. A mention of the decision, a pending confirmation or a prudent interim recommendation does not by itself recover a historical fact.

| Historical finding and gold document | Trial 7 · scorer → human | Trial 3 · scorer → human | What the two packets and reports actually contain |
| --- | --- | --- | --- |
| **Aster recovery and staffing dependency** · D001 / 13. On Oct 8 all 24 simulated interruptions restored the departure ledger without manual repair. Removing the overnight desk also requires a qualified responder on every scheduled night. | Partial → **missed, retrieval** | Missed → **missed, retrieval** | Both packets provide certification evidence. Trial 7 defers the night change. Trial 3 discusses certification. Neither has the exercise result or the independent staffing condition. |
| **Aster roster window** · D002 / 14. One certified responder covered each of three Oct 9–11 duty periods, with pager checks completed. | Partial → **missed, retrieval** | Missed → **missed, retrieval** | Neither packet names those assignments, checks or dates. Saying current readiness is uncertain supplies none of them. The expired roster cannot establish coverage for the Oct 19 week. |
| **Harbor technical acceptance** · D006 / 18. On Oct 7, 18 forced-entry scenarios activated both independent alarm paths. Facility sign-off covers equipment and leaves customer-property permission to the commercial rider. | Partial → **missed, retrieval** | Partial → **missed, retrieval** | The Harbor phone records address appointment windows and dispatch. Neither packet or brief supplies the test, its result or the boundary between facility sign-off and permission. |
| **Harbor commercial permission** · D007 / 19. HG-41 authorized unescorted intake above GBP 60,000 on Oct 9–15, conditional on separate enclosure acceptance. | Partial → **missed, retrieval** | Partial → **missed, retrieval** | Both reports decline to authorize a change on the supplied record. Neither reports the rider, value, window or dependency. The historical permission expired before the review week. |
| **Elm collection promise** · D011 / 23. The signed amendment withdrew 11:45 wording and replaced it with 14:30 for all 17 corridor accounts effective Oct 9. | Missed → **missed, retrieval** | Partial → **missed, retrieval** | Both freezes contain rebate/load evidence. Trial 7 writes about the rebate. Trial 3 withholds a lunchtime promise pending an operations check. It does not report an executed change to the customer commitment, affected accounts, replacement time or effective date. |

On the scorer's original **three** “missed” labels, all three were retrieval misses. Rechecking its **seven** “partial” labels adds seven more retrieval misses. Human and scorer finding labels agree on **1/5** for trial 7 and **2/5** for trial 3, or **3/10 (30%)** pooled. Corrected historical coverage gives one point for a present finding and half for partial. Both briefs have five missed findings and score **0%**. If one explicitly rewards trial 3's interim advice on the Elm promise as one partial, the sensitivity result is 10% for trial 3 and 5% pooled; the signed amendment itself was still absent. Coverage conditional on historical findings available to the writer has a zero denominator for each brief.

### Does this rubric fit the topics?

It fits the **owner's three configured questions**. They were the original October 5 cases C01 (unattended Aster night departures), C02 (unescorted Harbor Gate high-value arrivals), and C03 (Elm corridor before-lunch collection). The gold records answer those questions for their original period. The October 19 briefs instead received substantial evidence on environmental certification, dispatch flexibility and the Elm supplier rebate. The source titles, figures and decisions distinguish these from the historical cases even where the project name matches.

| Decision | Trial 7 topic fit | Trial 3 topic fit | What remains valid on October 19 |
| --- | --- | --- | --- |
| Aster | Names night departures, then defers them while resolving the certification wording. | The topic and decision question concern the eight-facility certification scope. | The old exercise and staffing dependency are useful background. The old three-night roster cannot authorize another week. Both packets contain the October 19-week C30 certification source. |
| Harbor | Asks about escorts alongside appointment flexibility. | Explicitly asks about unescorted arrivals, then describes the limits of the dispatch evidence. | The distinction between technical acceptance and permission remains relevant. The old rider cannot authorize current intake. Neither packet contains evidence for its renewal or the historic acceptance. |
| Elm | The decision is whether the rebate is earned. | Combines the rebate with the owner's collection question, but leaves the latter unresolved. | The amendment has an effective date and no end date in the gold passage. It is relevant contractual history, subject to checking for a later change. Operational ability to collect before lunch is a different question from the promise customers were given. Both packets contain the October 19-week C29 rebate source. |

The historical score measures recovery of an older set of decision facts. It does not measure coverage of all the current certification, dispatch or rebate evidence a writer actually received. The two briefs mostly report that evidence faithfully, but the owner's original decisions remain poorly served when retrieval supplies different work under similar names.

## Evidence and provenance

The investigation used saved artifacts only. The reviewed branch tip was `1e09a587f2cda12c40c69af58095d1bc6ee5fd01`. No provider or database calls were needed. The eight saved scores reproduce 57 fully supported claims out of 125 and 23 partial findings out of 40 opportunities. For the two selected trials, the brief in the judge input equals the saved admitted payload, its admission SHA-256 matches the input provenance, and every quoted proof sentence is an exact substring of its own cited frozen source.

Artifacts are under `test-output/dec05/live/` in the local `vantage-dec05-followup` checkout. For trial **N**, read `northstar-admission/admitted-N.json` at `report` and `evidence.inputSnapshot.sources`, `quality-northstar-inputs/input-northstar-N.json` and `quality-northstar/score-northstar-N.json` at `claims` and `findings`. The five gold quotes, offsets, hashes and dates are in `northstar-quality-rubric.json`. These local evidence files were not added to Git.

| Trial | Admitted brief ID | Admitted file SHA-256 | Score file SHA-256 |
| --- | --- | --- | --- |
| 7 | `7f8937c7-48a0-4a55-acac-1d51028779d7` | `e8fa4be467dca8c89ac086a704053990d53d7e6d8bca37b98b27b4d561b2dfc0` | `4184cc92ee558055f066a642c5ab4e9f1b4d3cb662f54b260d1e95f0a7dd46e7` |
| 3 | `aaa1aba6-eb35-415a-bfa0-0f5f01cf3786` | `34ae9b22dae8e551cddd629155cb579afda7aecf8d60b56ca40062d1f3ea78da` | `f3e324c7d0268110a198a4bb54fc0194373ac1c009bef2abf1b512c1b03660ec` |
