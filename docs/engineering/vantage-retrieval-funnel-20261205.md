# Northstar retrieval funnel and scorer calibration

The five historical source versions were eligible in both checked briefs. **All ten finding–brief pairs were lost before the explorer saw its 50 candidates.** The provider loaded recent documents first and spent almost all of its 2 MB allowance before it reached the five older records. None received a lexical score. The same records answer the configured questions, although two describe permissions that had expired by the review week.

The numeric scorer fix resolves **11/11** disputed claim labels. Across all eight admitted Northstar briefs, supported claims rise from **57/125 (45.6%) to 102/125 (81.6%)**. Weighted coverage stays at **28.75%** on the automated historical rubric. Manual historical coverage of the two inspected briefs remains **0/10**. [Manual claim and finding adjudication](vantage-quality-check-20261205.md)

## Where the ten findings were lost

Trial 7 was the lowest by original support and trial 3 the lower median. Both reviewed the week of October 19, 2026. The version cutoff was October 26 at 00:00 UTC. The snapshots also carry the December 5 wall-clock run times. All five canonical versions match the pinned SHA-256 hashes. Each rubric passage occurs at its recorded offset. Position below means the one-based order in which the provider tried to load eligible nonfixed parents. A dash for a final seed rank means the version never had a body available for ranking. The final two columns give the first loss independently for each brief.

| Historical finding | Exact source and application document@version | Published (UTC) | Body probe / 142 | Body bytes | Final seed rank | Trial 7 | Trial 3 |
| --- | --- | --- | ---: | ---: | --- | --- | --- |
| Aster recovered the departure ledger in all 24 interruptions. Removing the desk also required a qualified responder every night. | D001_V01 · Aster test memorandum 092 · `13@14` | Oct 11 19:00 | 124 | 30,311 | — | A · body budget | A · body budget |
| Aster assigned a certified responder and checked the pager for each of the three Oct 9–11 duty periods. | D002_V01 · Aster worksheet 165 · `14@15` | Oct 5 21:00 | 142 | 30,537 | — | A · body budget | A · body budget |
| Harbor verified both alarm paths in 18 forced-entry tests. Equipment acceptance left customer-property permission to the rider. | D006_V01 · Harbor Gate inspection register 457 · `18@20` | Oct 11 19:01 | 123 | 30,503 | — | A · body budget | A · body budget |
| HG-41 allowed unescorted intake above GBP 60,000 for Oct 9–15, conditional on separate enclosure acceptance. | D007_V01 · Harbor Gate commercial transcript 530 · `19@21` | Oct 5 21:01 | 141 | 30,232 | — | A · body budget | A · body budget |
| Elm's signed amendment replaced 11:45 with 14:30 for all 17 corridor accounts effective Oct 9. | D011_V01 · Elm corridor telephone log 822 · `23@26` | Oct 10 14:02 | 134 | 30,290 | — | A · body budget | A · body budget |

| First loss | Trial 7 | Trial 3 | Total pairs |
| --- | ---: | ---: | ---: |
| A · eligible, never offered | 5 | 5 | **10** |
| B · offered, never opened | 0 | 0 | 0 |
| C · opened, never selected | 0 | 0 | 0 |
| D · selected, dropped at freeze | 0 | 0 | 0 |
| E · excluded by expiry or review window | 0 | 0 | 0 |

**Eligibility and ranking.** The workspace had 150 documents and 212 versions. All 150 had a version by cutoff. Six documents were restricted. Of the 144 readable latest versions, two were fixed inputs outside the 50-offer catalogue. There were 142 eligible nonfixed parents, below the metadata probe limit of 256. The owner had three active topics, no watches, carryover seeds or V2 goal guidance. Sixty-two readable versions were dated in the review week. The provider reserves three recent lane candidates, then tries to acquire whole canonical bodies in change/recency order before ranking them against the questions. Each gold document was old enough to enter through recency. [Candidate provider](../../apps/web/src/server/vantage/weekly-review-candidate-provider.ts) · [Retrieval limits](../../apps/web/src/server/vantage/weekly-review-topic-types.ts)

The first 65 bodies used **1,972,882 of 2,000,000 bytes**. The remaining 27,118 bytes could not hold the smallest eligible body (29,718 bytes). All five gold bodies individually fit the 40,000-byte parent limit. Each had a matching cached digest before either review. Nevertheless the lexical ranker only saw the 65 loaded bodies. The 50-offer cap applied afterward. Reading all 142 bodies for a diagnostic comparison would cost 4,312,189 bytes. In that comparison their joint-question body ranks were 3, 1, 28, 57 and 2 in table order. Those are counterfactual ranks. [Lexical ranker](../../pipelines/src/vantage/question-lexical-ranking.mjs)

**Exploration and freeze.** Both stored run manifests contain the same ordered 50 offers, 47 question-ranked and three reserved lane entries. A read-only replay of the production provider matched all 50 document IDs, version IDs, hashes, reasons and their order. The explorer can submit only offered refs. Both runs recorded a completed selection footprint and an admitted freeze. Trial 7 read canonical excerpt ranges from six distinct parents. Trial 3 read from five. Each freeze contained 16 source units, including two fixed sources. Trial 7 used 33,971 source-text bytes across 13 distinct parents and trial 3 used 45,335 across 15. Neither approached the 80,000-byte text ceiling. No gold parent was available for selection or backfill in either run. [Exploration checks](../../apps/web/src/server/vantage/weekly-review-topic-exploration.ts) · [Freeze](../../apps/web/src/server/vantage/weekly-review-topic-freeze.ts)

**Expiry and topic fit.** The Oct 9–11 roster and Oct 9–15 rider are historical evidence for the owner's questions. Using either as authority to remove the desk or escort during the Oct 19 week would be incorrect. The provider did not apply an expiry exclusion to either version. The Aster exercise and Harbor equipment test remain relevant background. The Elm amendment has an effective date and no recorded end in the cited passage. A current decision still requires checking for a successor. Both briefs instead received current-week documents about certification, dispatch and rebates under similar project names. [Source-by-source topic and expiry review](vantage-quality-check-20261205.md)

## Comparison with the November 21 evaluation

The November headline measures **exact historical sentences found in frozen excerpts** across held-out cases. The December figures measure **five expected historical findings in written briefs**. Candidate recall is comparable at the version level. These experiments differ in their question sets, week alignment and downstream evaluation.

| | November 21 Northstar v2 | December admitted reviews |
| --- | --- | --- |
| Corpus and as-of dates | Same 150-document, 212-version design. Three review weeks beginning Oct 5, 12 and 19. Each group used its own week-end cutoff, Oct 12, 19 or 26 at 00:00 UTC. | All 212 locked versions seeded. The same three Oct 5 dev questions were reused for ten runs of the Oct 19 week. Eight briefs were admitted. |
| Questions | Fifteen dev cases C01–C15 and fifteen held-out C16–C30. Per split, six three-question groups and three five-question groups. Each topic used the public case question alone. The quoted 59–62 figures come from held-out groups, including C29 (Elm supplier rebate) and C30 (Aster environmental badge). | C01 “Can the Aster team move the river depot onto unattended night departures this week?” C02 “May Harbor Gate start taking the high-value arrivals without an escort?” C03 “Should Elm corridor customers still be promised collection before lunch?” Each topic also supplied its project-name keywords and the same general decision changer about readiness or the accountable owner. |
| Candidate supply | 80, 111 and 142 eligible nonfixed parents at successive cutoffs. Every observed catalogue had 50 offers. Eight required parents lay outside the newest 50 at each cutoff, yet all 45/45 required-version occurrences were offered per split and arm at each cap. | 142 eligible nonfixed parents at the October 26 cutoff. Both audited runs had 50 offers. Historical gold offered in these two runs was 0/10 occurrences. |
| Evidence budgets | Same 2 MB parent acquisition budget. Frozen source-text budgets of 16,000 / 32,000 / 80,000 bytes, up to 16 units including two fixed. Five arms included two seed controls and three live variants sharing an exploration. | Same acquisition bound. Production topic-first exploration with backfill. One 80,000-byte evidence budget, 16 units, two fixed, at most 6,000 characters per source. Generation and judge input limits were 200,000 and 240,000 bytes. |
| Outcome | 270 snapshots from 54 live explorations and controls/variants. At the three ascending caps each live arm recovered **62/78, 60/78 and 59/78** literal held-out sentences. A sentence counted only in its labeled version. At 80 KB plain live froze 33/45 required-version occurrences and live+backfill 37/45. | Two accepted end-to-end briefs manually checked. Zero of the ten expected finding–brief pairs survived acquisition. The output could still be supported by citations to different current-week evidence. |

The held-out questions behind the 78 sentence occurrences were grouped by their original review week.

| Review week | Five public questions used in the held-out groups |
| --- | --- |
| 2026-10-05 | C16 May Alder resume its promised cold-chain service for Meridian Foods?<br>C17 Can Cobalt expose the partner reconciliation endpoint beyond the private preview?<br>C18 Should finance settle the Brook credit memo at its requested amount?<br>C19 Is the Sable account ready for the promised emissions statement?<br>C20 May the sales team quote the Linden contingency package as guaranteed? |
| 2026-10-12 | C21 Can the Drift customer balance be recognized as collectible this week?<br>C22 May the Quartz vendor handle live shipment records after the trial?<br>C23 Should the Forge retention request be granted for the full proposed period?<br>C24 Can Aspen use the proposed revenue outlook to lock the customer discount?<br>C25 Is the Juniper savings claim ready for the buyer's renewal pack? |
| 2026-10-19 | C26 Should the Ember customer migration enter its binding notice period now?<br>C27 May the Vale guarantee be removed from the next customer invoice cycle?<br>C28 Can the Harbor offer promise a fixed monthly charge at renewal?<br>C29 Should the Elm supplier rebate enter the next cash forecast as earned?<br>C30 Is the Aster environmental badge defensible for the whole customer network? |

In November's Oct 5 dev split, C01 and C03 were grouped with C04, C02 with C04 and C05, and C01–C05 also ran together. C01–C03 alone never formed a group. The December run moved just those first three questions two weeks forward and competed against newer records, including genuine answers to *other* benchmark questions. November's 78 held-out sentence occurrences contain none of C01–C03. The full dated groups, questions and per-arm counts are in the pinned November artifacts. [November report](https://github.com/Deodat-Lawson/LaunchStack/blob/c8ecbcda997bab1b62627aa1b350170b6b636b92/docs/engineering/vantage-topic-first-long-decisions-v2.md) · [Case questions and group membership](https://github.com/Deodat-Lawson/LaunchStack/blob/c8ecbcda997bab1b62627aa1b350170b6b636b92/fixtures/vantage-benchmarks/long-decisions/spec-v2.json) · [Benchmark topic setup](https://github.com/Deodat-Lawson/LaunchStack/blob/c8ecbcda997bab1b62627aa1b350170b6b636b92/apps/web/scripts/vantage-benchmark-retrieval.ts)

## Smallest retrieval change to test

**Order body acquisition by question relevance before spending the 2 MB.** Keep fixed sources, explicit watches, carryover and reserved lane priority. For the remaining eligible as-of versions, reuse the existing joint-question BM25 ranker on their titles and already-cached, exact-version digest headlines. Use its order only to decide which canonical bodies to read first. Keep the current full-body reranker, 50 offers and freeze limits. For a version without a matching digest, retain the existing acquisition fallback. The experiment had a cache hit for every eligible version, so it does not estimate cold-cache performance.

In a read-only, in-memory comparison we changed just the body-probe order for these two identical inputs. All 142 eligible nonfixed versions had matching digests predating trial 3. Their headlines totaled 19,324 UTF-8 bytes. The existing ranker used each title as the filename, the headline as text, and the original creation key or title for tie-breaking. We kept the same three lane parents first. The unchanged loader then admitted 65 canonical bodies totaling **1,971,611 bytes**. The unchanged full-body reranker placed **all five** gold versions in its final 50, with their pinned passages intact.

| Gold version | Headline rank among 139 nonlane parents | New body-probe position | Final offer position |
| --- | ---: | ---: | ---: |
| D001_V01 | 17 | 20 | 3 |
| D002_V01 | 19 | 22 | 2 |
| D006_V01 | 7 | 10 | 26 |
| D007_V01 | 9 | 12 | 46 |
| D011_V01 | 2 | 5 | 1 |

Rubric labels and quote offsets were consulted after selection to measure recovery. Twenty-seven of the original 50 offers remained, including all three lane refs. This recovers **10/10 candidate opportunities** across the two runs from one distinct owner/week configuration. Whether the explorer opens those versions, freezes their decisive spans and produces a better brief remains unmeasured. The 23 displaced candidates are worth checking on November's held-out groups before adopting the change.

## Scorer calibration and rescore

The scorer compares normalized quantities in the claim and the selected, verbatim evidence. For example, the original Elm source uses `1780`, `2000-load` and `22000-dollar` where the claim uses `1,780`, `2,000-load` and `$22,000`. Decimal precision, sign and compatible units are checked. Quoted text still has to occur exactly in the cited frozen source. A quantity that requires calculation remains subject to the existing literal-evidence rule. [Scorer](../../scripts/dev/vantage-brief-score.mjs) · [Regression tests](../../scripts/dev/vantage-brief-score.test.mjs)

**Northstar manual comparison.** All five disputed trial 7 claims and all six disputed trial 3 claims moved from unsupported to supported, matching **11/11** manual labels (previously 0/11). They were trial 7 `keyFigures.1`, `topics.2.facts.{0,1}`, `topics.2.conflicts.0`, `topics.2.recommendation` and trial 3 `keyFigures.{1,2}`, `topics.1.facts.{0,1,2}`, `topics.1.conflicts.0`. On *all* claims in these two briefs, using the manual report's definition of fully supported versus all other outcomes, agreement improved from 4/15 to **9/15** in trial 7 and from 9/17 to **15/17** in trial 3. Pooled agreement is **24/32 (75%)**, previously 13/32 (40.6%). Eight manually supported claims still have a scorer verdict of `needs_review`. [Manual labels and exact evidence](vantage-quality-check-20261205.md)

| Harborlight week | Claim labels agreed, before → after | Scorer supported | Manually supported | Finding labels agreed | Present / partial / missed |
| --- | ---: | ---: | ---: | ---: | ---: |
| Nov 23 | 10/14 → 10/14 | 11/14 | 13/14 | 13/14 | 9 / 1 / 4 |
| Nov 30 | 10/13 → 10/13 | 10/13 | 13/13 | 11/14 | 9 / 3 / 2 |
| Dec 7 | 12/13 → 12/13 | 12/13 | 13/13 | 10/14 | 8 / 4 / 2 |
| **All three** | **32/40 → 32/40 (80%)** | **33/40 (82.5%)** | **39/40 (97.5%)** | **34/42 (80.95%)** | **26 / 8 / 8** |

The existing 80% Harborlight claim-label agreement gate passed exactly. Seven manually supported claims remain scored unsupported, and one manually marked for review is scored supported. There were no Harborlight label changes. The 97.5% manual support rate uses a different numerator from the agreement measure.

| Admitted Northstar trial | Supported before → after | New support rate | Unsupported | Needs review | Present / partial / missed | Weighted coverage |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 | 8 → 13 of 16 | 81.25% | 2 | 1 | 0 / 2 / 3 | 20% |
| 2 | 7 → 11 of 14 | 78.57% | 2 | 1 | 0 / 2 / 3 | 20% |
| 3 | 8 → 14 of 17 | 82.35% | 0 | 3 | 0 / 3 / 2 | 30% |
| 6 | 7 → 15 of 16 | 93.75% | 0 | 1 | 0 / 3 / 2 | 30% |
| 7 | 3 → 8 of 15 | 53.33% | 0 | 7 | 0 / 4 / 1 | 40% |
| 8 | 8 → 13 of 15 | 86.67% | 1 | 1 | 0 / 5 / 0 | 50% |
| 9 | 7 → 13 of 16 | 81.25% | 1 | 2 | 0 / 1 / 4 | 10% |
| 10 | 9 → 15 of 16 | 93.75% | 0 | 1 | 0 / 3 / 2 | 30% |
| **Total** | **57 → 102 of 125** | **81.6%** | **6** | **17** | **0 / 23 / 17** | **28.75%** |

Of 47 former numeric rejections, 45 now pass. Trial 8's selected quote gives eight certified facilities and five outside the certificate, while the claim supplies the derived total of 13. Trial 9's quote gives 1,780 against a requirement of 2,000, while the claim supplies the derived gap of 220. Both still lack a literal match for the derived value in the selected excerpts. The other four unsupported verdicts were the semantic judge's. Automated finding labels were identical across all eleven briefs. Weighted coverage gives one point for present and half for partial.

## Reproduction and cost

The investigation started from origin `vantage/port-to-main-20261123` at `378254bb11bb1f94a42b76edcd8cd961a77e7a62`. The November comparison is pinned to `c8ecbcda997bab1b62627aa1b350170b6b636b92`. The December artifacts are in the isolated checkout under `test-output/dec05/live/`. The manual study records hashes and IDs for admitted trials 3 and 7. For the funnel, compare each stored manifest's offered list, lane, trace and selection footprint with the frozen sources in `northstar-admission/admitted-{3,7}.json`. Join the five rubric anchors in `northstar-quality-rubric.json` to the seed mapping and as-of canonical versions, then replay the candidate provider with the October 26 cutoff and saved owner guidance. The two manifest hashes were `b991810133bd98135e28829ea1bd6204d4137fe428a055d6772fc3deaf09f00c` (trial 7) and `e4cc9cf1f35bed378c904139916e14909a78b3f10a275217a65695f1a1824dc4` (trial 3). The retained demo database was queried in read-only transactions and returned to its prior stopped state. [Manual study and artifact identifiers](vantage-quality-check-20261205.md)

The scorer fix is commit `b042a6ff72f0f7ba8f758bd37146a076e1fe8842`. For scoring, the original scorer reproduced **all eleven saved score objects exactly**, including provenance. For each newly scored batch we checked the fixture hash, request hash (including system prompt), model, recorded request ID and usage against the original completed brief. Calibration also checked both manual label file hashes. Replaying the same **18 Harborlight and 37 Northstar** responses isolates the numeric change. From the isolated checkout, `node test-output/dec05/scorer-number-replay/replay.mjs` reproduces the local rescore using those retained artifacts and writes the results alongside the replay helper. The tracked regression suite runs with `node --test scripts/dev/vantage-brief-score.test.mjs`. Workspace typecheck passed. Workspace lint exited with zero errors and 26 warnings. The repository excludes developer scripts from ESLint and its TypeScript project, so the two changed modules were checked by Node, Prettier and the focused suite. **78 scorer tests passed. Incremental spend was $0.00 of $5.00**, with zero new provider requests, billed tokens or unresolved attempts. [Original calibration and scoring run](vantage-v2-slice-20261128.md)
