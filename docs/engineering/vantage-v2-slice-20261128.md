# Vantage V2 slice

Started from the verified `origin/vantage/port-to-main-20261123` head `1ed145010ab1c1792fa7399fb027240b8ddb1492`. The new V2 workflow is off by default. Enable `VANTAGE_V2_ENABLED=true` in the web and worker processes. The workspace Beta switch and the current member's document capabilities still apply.

## Workflow

- Each member can save up to ten goals of 600 characters and select up to twelve active company personas. Settings are owner-scoped. Goals rank eligible topic seeds and lexical backfill windows. The independent exploration lane retains its capacity and ordering.
- The workspace identity row contains name, URL handle, description, industry, team size and color. Active members can read these fields in Workspace General. Positioning and stage have no fields in that projection. The separate company profile can contain document-derived summaries, facts, people, services and projects with source restrictions. V2 freezes only Workspace General's description and industry, with a 2,000-byte UTF-8 JSON cap. The projection is encrypted with the accepted evidence envelope, stays outside the source registry and is passed to the brief models as uncitable background. Empty fields yield a documents-only run. [Workspace reader](../../apps/web/src/app/api/workspace/details/route.ts) · [Snapshot](../../apps/web/src/server/vantage/v2/company-background.ts)
- Provider failure, timeout or absence of successful excerpt reads can fall back to lexical windows from the original eligible seeds. The brief marks the run degraded and displays a localized reason. Revocation still refuses the run, and the existing 80 KB evidence limit applies. [Freeze](../../apps/web/src/server/vantage/weekly-review-topic-freeze.ts)
- The owner requests a plan from the accepted brief. The brief is the root, its decision topics are sections, and each topic can have up to four task leaves. The full tree has at most 15 nodes and two edges from root to task. Decomposition checks exact frozen refs, selected active assignees and the task limits. Uncited tasks carry a proposal label. Validation can trigger one repair. Invalid tasks remaining after repair are discarded with reason codes. No Judge runs for decomposition.
- Plan edits or deletion change the version and hash and invalidate approval. The owner approves the exact new version and hash. Approval and manual Run queue eligible persona work through the worker entry point. Each task stores the latest attempt identity, ordinal, lease, safe status and encrypted result. The atomic claim holds a three-minute lease. Stale, cancelled or superseded work cannot submit. [Repository](../../apps/web/src/server/vantage/v2/repository.ts) · [Worker](../../apps/web/src/server/vantage/v2/worker.ts)
- The worker uses the accepted brief's current owner and V1 frozen-source guard. It renews authority at claim, before tools and every physical model send, and before recording a result. Its tool set reads the brief or exact frozen excerpts and submits a typed result. Limits are six turns, ten tool calls, three minutes, and up to two transient pre-generation retries per call. Model calls use the existing attempt journal and workspace usage meter. The owner can accept, rework or cancel agent tasks and complete their own tasks with a note.
- The API is under `/api/vantage/planning`. The digit-free path preserves the repository's route bucketing convention. All new controls and status labels have English and Simplified Chinese copy.

## Migration and scope

`apps/web/drizzle/20261128051438_vantage_v2.sql` creates settings, plans and tasks and extends the existing provider-attempt journal with decomposition and task execution stages. The task row holds the latest lease and result. The product migration has one snapshot and one journal entry. The migration was applied to disposable PostgreSQL for both end-to-end runs.

Deferred work includes other human assignees, scheduled and approval-resolution wakes, weekly carryover, Meetings, per-task grants, detailed profile provenance and new spend controls. If event delivery fails, the owner can use manual Run to send the wake again. Plan creation coalesces requests within one web process. Across processes, the database admits only one plan, but two simultaneous requests can both call the decomposition model. The port's authority-trigger contention item remains separate.

## Verification

- Workspace typecheck, monolithic lint at the 10,240 MB heap limit and `pnpm build` passed. Lint reported no errors and 26 warnings. Build generated all 212 static pages and reported the existing file-conversion dependency warning.
- The full package run passed 2,179 tests with one skip across 18 workspaces with test scripts. The final full rerun had 2,178 passes, one skip and one failure in the Scenario worker convergence test in `pipelines/src/scenarios/v2/store.integration.test.ts`. The isolated 12-test Scenario store suite passed with the same Scenario source.
- The final full web run passed 10,081 tests in 810 suites, with 18 skipped tests and six skipped suites. One skip is the environment-template assertion under the no-file-read rule. The opt-in PostgreSQL attempt suite passed 8/8 separately.
- Injected Harborlight run `afaf5cad-92b0-4522-8cc6-5cc91312ccf4` admitted a four-document brief. It saved owner settings, proposed one task, edited and approved it, invalidated consent on another edit, reapproved the new version and accepted the submitted result. Two concurrent worker entry calls returned one submission and one skipped claim against disposable PostgreSQL. The decomposition and execution stages recorded one settled synthetic provider attempt each.
- A separate PostgreSQL test raced plan approval with editing. The edit committed and the stale approval was rejected. Unit tests also exercise both orderings, unknown citations, bounded submission correction, task limits, one decomposition repair, mid-task revocation, the closed tool catalog and all three lexical fallback reasons.

The original end-to-end runs invoked the registered worker service directly on disposable PostgreSQL. The follow-up below verifies local event delivery separately.

## Live Harborlight run

Review `72c69cc1-2474-4e2b-ae4a-3ded3e3d3d7f` was admitted after two digest calls, three exploration turns, Generation, and the independent Judge. Exploration froze four evidence units with 4,774 excerpt bytes. The local Azure profile used `gpt-6-luna` for digest, exploration, Generation, decomposition and execution, and `callnotes-summary` for Judge at low reasoning effort.

Decomposition accepted one high-priority task, **Secure and document an accepted Atlas rollback decision owner**, with two supporting refs and an acceptance criterion requiring a named person's explicit acceptance. It assigned the task to the owner. The harness reassigned it to the selected persona, edited it through the API and approved exact version 3. Execution attempt 1 received an HTTP 400 with no reported usage. The Luna preset requires explicit `reasoning_effort: none` on Azure tool calls, which the transport test now checks. Attempt 2 reached tool execution and failed `task_result_refs_invalid`. Authorized read tools now return the exact ref IDs and the runner feeds invalid submissions back within its original turn and tool limits.

The owner then used manual Run on the same task and approval. Attempt 3 submitted a result with four findings citing two frozen refs and two open questions. The draft found that no named person had accepted rollback decision ownership, that the runbook operator entry did not establish acceptance, and that Atlas should remain at the current three-organization scope. The owner accepted the result and the task was completed. The brief and decomposition ran once.

| Stage          | HTTP sends | Provider seconds | Input tokens (cached) | Output tokens |  Estimated USD |
| -------------- | ---------: | ---------------: | --------------------: | ------------: | -------------: |
| Digest         |          2 |           15.134 |               774 (0) |         1,543 |     0.00084890 |
| Exploration    |          3 |            5.985 |         9,867 (4,777) |           375 |     0.00074427 |
| Generation     |          1 |           13.217 |             4,856 (0) |         1,832 |     0.00140160 |
| Judge          |          1 |           16.060 |             7,732 (0) |         2,399 |     0.00673100 |
| Decomposition  |          1 |            4.713 |             5,995 (0) |           414 |     0.00080650 |
| Task execution |          7 |           13.454 |        13,318 (5,260) |         1,157 |     0.00143690 |
| **Total**      |     **15** |       **68.563** |   **42,542 (10,037)** |     **7,720** | **0.01196917** |

Provider seconds sum request latency. The 15 sends all settled, with 14 HTTP 200 responses and one HTTP 400. The execution sends span three owner task attempts. The post-tracked estimate uses USD per million tokens for uncached input, cached input and output, respectively. Luna uses 0.10, 0.01 and 0.50. The gpt-5-mini Judge uses 0.25, 0.025 and 2.00. The conservative comparison was USD 0.02465530, below the USD 5 cap. Azure invoice charges were not verified.

## Follow-up from `1dd8e41c832d`

### Real local event delivery

The local web app sent `vantage/task.requested` to Inngest CLI `1.53.0-d7720d230`, which invoked the registered handler on `apps/worker/src/main.ts`. The SDK app is `pdr-ai`, the function ID is `vantage-task`, the full slug is `pdr-ai-vantage-task` and the scheduler UUID is `a7f2e7ac-0fd2-5bcb-ba0f-b63247935b64`. The web and worker used disposable PostgreSQL and an injected provider.

| Action       | Inngest event ID             | Function run ID              | Observed outcome                                                                                    |
| ------------ | ---------------------------- | ---------------------------- | --------------------------------------------------------------------------------------------------- |
| Approve plan | `01M8GCFXWC14EB3N9QZX6RAN17` | `01M8GCFY3DK8R4MNFE5HQFWPAP` | Worker claimed the task and its `execute` step submitted attempt 1. The result appeared in the app. |
| Manual Run   | `01M8GCH8NC3TWBPCYYFYW6SZ1M` | `01M8GCH8WD0RKY7W1BNHW2F68J` | Run completed, worker submitted attempt 2, and the owner accepted it.                               |

The first local configuration used four Inngest executor workers and events stayed scheduled. Fresh events ran with the default worker count. The harness deliberately stopped the worker after observing submission on approval. The scheduler's final continuation then failed to connect. After the restart, manual Run used the same registered function and reached a completed scheduler run. The local browser also needed one canonical web hostname for both the session cookie and Next redirects.

The Chromium approvals also completed the entire function. English event `01M8GCQWTNMA4TKZYQ8RBS9B6G` ran as `01M8GCQWV0WTSZ869VAGHQ3XHV`. Simplified Chinese event `01M8GD4V2102BP1HM9X912YHVQ` ran as `01M8GD4V3EGKXT6QFZR426EJVD`. Both runs submitted attempt 1, and the browser owners accepted the results.

### Capability and live decomposition breadth

Decomposition receives the selected active personas' names and roles. It can assign them to analyze or compare the brief and frozen excerpts or draft a typed result. Contacting people, taking external action, approving and deciding belong to the owner. The validator requires persona proposals to declare a read-only work type and routes declared human actions to the owner. Role suitability and free-text classification use the model's judgment. The worker enforces its closed tool set independently. The prompt sets the existing tree limits and leaves task count to the model.

The original four-document live brief had two decision topics, the expansion gate and pilot metrics. The first decomposition proposed one rollback-ownership task, and the stored plan shows zero discarded tasks. The model left the metrics topic empty. The four-task per-topic cap did not limit that output.

The fixture databases available for this follow-up contained no larger admitted live brief. The one 12-document Harborlight attempt `0b1d7fa2-d5d0-43b4-9cb5-bba2aaacd229` froze 12 evidence units and reached Judge after successful Generation. `callnotes-summary` returned `rate_limit_exceeded` on all three HTTP 429 sends with a 30-second Retry-After. The run recorded `judge_admission_failed`, `provider-error`, `judge_status_unavailable` and `judge_verdict_needs_review`. I used the largest admitted brief for decomposition alone. The original plan and brief stayed intact.

| Brief                                         |   Decision topics | Proposed | Dropped and codes | Persona / owner |
| --------------------------------------------- | ----------------: | -------: | ----------------- | --------------: |
| Original 4 documents, original plan           |                 2 |        1 | 0                 |           0 / 1 |
| Original 4 documents, follow-up decomposition |                 2 |        2 | 0, no repair      |           1 / 1 |
| 12 documents, Judge rate-limited              | No admitted brief |  Not run | —                 |               — |

The persona task was **Summarize the rollback ownership gap and acceptance evidence**, assigned to the selected read-only evidence analyst. The owner task was **Obtain and record rollback decision-owner acceptance**. Both used two frozen refs and belonged to the expansion-gate topic. No task was proposed for pilot metrics.

Follow-up Azure spend was USD 0.00873747 for the 12-document attempt and USD 0.00106540 for decomposition, totaling **USD 0.00980287** at the rates above. All 19 requests settled, including the three Judge responses with no reported usage. The conservative estimate was USD 0.02854830.

### Browser regression

Chromium exposed a mismatch between the stored plan and its editor. Decomposition saves each proposal as a task with no parent task. The panel treated those tasks as headings and only rendered editors for their nonexistent children. The panel now groups task editors by the accepted brief's decision topic. The component regression uses the API's actual task shape and failed before the fix. [Panel](../../apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx) · [Regression test](../../apps/web/__tests__/components/vantage-v2-plan.test.tsx)

Both locales used the local app, real event delivery and an injected provider. Each owner saved settings, generated a brief, created a two-task plan, edited one task, removed the other, approved the plan, saw the worker result and accepted it. The controls are localized. The injected brief, tasks and result use the same English fixture content in both runs. Acceptance now leaves the result visible and clears the pending-review copy. The English acceptance initially hit SQLSTATE `53300` as local development connections approached the disposable database's 100-connection limit. Restarting the task-local processes released those connections. Acceptance then returned HTTP 200.

| Screen                  | English                                                        | Simplified Chinese                                             |
| ----------------------- | -------------------------------------------------------------- | -------------------------------------------------------------- |
| Saved goals and persona | [Screenshot](assets/vantage-v2-slice-20261128/en-settings.png) | [Screenshot](assets/vantage-v2-slice-20261128/zh-settings.png) |
| Accepted brief          | [Screenshot](assets/vantage-v2-slice-20261128/en-brief.png)    | [Screenshot](assets/vantage-v2-slice-20261128/zh-brief.png)    |
| Created plan            | [Screenshot](assets/vantage-v2-slice-20261128/en-plan.png)     | [Screenshot](assets/vantage-v2-slice-20261128/zh-plan.png)     |
| Edited task             | [Screenshot](assets/vantage-v2-slice-20261128/en-edit.png)     | [Screenshot](assets/vantage-v2-slice-20261128/zh-edit.png)     |
| Removed second task     | [Screenshot](assets/vantage-v2-slice-20261128/en-delete.png)   | [Screenshot](assets/vantage-v2-slice-20261128/zh-delete.png)   |
| Approved exact plan     | [Screenshot](assets/vantage-v2-slice-20261128/en-approved.png) | [Screenshot](assets/vantage-v2-slice-20261128/zh-approved.png) |
| Agent result detail     | [Screenshot](assets/vantage-v2-slice-20261128/en-result.png)   | [Screenshot](assets/vantage-v2-slice-20261128/zh-result.png)   |
| Owner accepted result   | [Screenshot](assets/vantage-v2-slice-20261128/en-accepted.png) | [Screenshot](assets/vantage-v2-slice-20261128/zh-accepted.png) |

The English plan screenshot uses a second injected review in the next fixture week to show both tasks at full height. The English result detail shows the retained result panel. The approval and completion shots show the states before and after acceptance.

A disposable session value surfaced in local error diagnostics during verification. All 12 sessions for this round's eight synthetic fixture users were revoked, and the task-owned diagnostic logs and auth artifacts were removed.

### Follow-up verification

- Workspace typecheck, monolithic lint at a 10,240 MB heap limit, and `pnpm build` passed. Lint reported no errors and 26 warnings. The build generated all 212 static pages. The final focused run passed all 96 tests across 12 Vantage suites.
- The full web run spanned the browser fix. It had 10,079 passes, 18 skips and seven failures, all in the task panel under its old rendering. After the fix all ten panel tests passed, including the plan-shape and accepted-result regressions. One full web skip was the environment-template assertion.
- The full package run had 2,178 passes, one skip and one failure in the unchanged Scenario worker convergence test. The isolated rerun had 11 passes and the same failure.

### Run locally

1. Use a disposable local PostgreSQL with the vector extension, for example `docker compose up -d db`. From the repository root, run `pnpm install --frozen-lockfile` and `pnpm db:migrate` against it. If you will import documents, start the normal local storage and indexing services for your setup.
2. Give the web and worker processes the same local `DATABASE_URL`, `MIGRATE_DATABASE_URL`, `EMBEDDING_SECRETS_KEY`, chat provider settings and Inngest configuration. Set the following non-secret local switches in both terminals. Supply `BETTER_AUTH_SECRET` and provider credentials through your usual environment setup.

   ```powershell
   $env:VANTAGE_WEEKLY_REVIEW_ENABLED = 'true'
   $env:VANTAGE_V2_ENABLED = 'true'
   $env:INNGEST_DEV = 'http://127.0.0.1:8293'
   $env:INNGEST_BASE_URL = 'http://127.0.0.1:8293'
   $env:BETTER_AUTH_URL = 'http://localhost:3393'
   ```

3. Start each process in a separate terminal. Use the local Inngest SDK endpoint served by the worker. The verification used Inngest CLI 1.53.0.

   ```powershell
   # Worker terminal
   $env:WORKER_PORT = '8033'
   pnpm --filter @launchstack/worker start

   # Inngest terminal
   inngest dev --host 127.0.0.1 --port 8293 --no-discovery --sdk-url http://127.0.0.1:8033/api/inngest

   # Web terminal
   pnpm --filter @launchstack/web dev --hostname localhost --port 3393
   ```

4. For Azure, set `CHAT_BASE_URL` and `CHAT_API_KEY` through the environment and `CHAT_MODELS_CONFIG` to the absolute path of your Azure profile, based on `apps/web/config/chat-models.azure.yaml`. For the profile used here, map `default`, `reasoning` and `vision` to `gpt-6-luna`, and `fast` to `callnotes-summary` at low reasoning effort. Set the route switches before starting the processes. Keep Generation and Judge on distinct deployments.

   ```powershell
   $env:VANTAGE_TOPIC_FIRST_DIGEST_ROUTE = 'default'
   $env:VANTAGE_TOPIC_FIRST_EXPLORATION_ROUTE = 'reasoning'
   $env:VANTAGE_WEEKLY_REVIEW_GENERATION_ROUTE = 'vision'
   $env:VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE = 'fast'
   ```

5. Open the web app at `http://localhost:3393`, using the same hostname as `BETTER_AUTH_URL` for redirects and cookies. Sign in as a local member with document read and edit capability, turn on Beta apps for that workspace and add eligible documents and an active persona. In Vantage, save goals and the persona, generate a brief, create a plan and approve it with a persona task. Follow `vantage/task.requested` in the local Inngest dashboard at `http://127.0.0.1:8293`, then review the task result in Vantage.

## Follow-up from `2f50ff235fe8`

The starting worktree and `origin/vantage/port-to-main-20261123` both resolved to `2f50ff235fe87cd8df9cce5c42227a1563979097`.

### Scenario comparison

Ran the isolated Scenario store suite three times at each revision, alternating baseline and HEAD. Both frozen source snapshots used Node 24.19.0, the same installed dependencies and PostgreSQL 17.11 on loopback. Each run used a new disposable database and applied the engine and product migrations for its own revision.

| Revision       |   Round 1 |   Round 2 |             Round 3 |
| -------------- | --------: | --------: | ------------------: |
| `1ed145010ab1` | 12 passed | 12 passed | 11 passed, 1 failed |
| `2f50ff235fe8` | 12 passed | 12 passed | 11 passed, 1 failed |

Both failures came from `lets competing workers converge` at [the assertion that every worker reached `done`](../../pipelines/src/scenarios/v2/store.integration.test.ts#L330). The test, Scenario implementation and shared package sources are identical across the two pins. The baseline reproduced the failure, so Scenario code was left unchanged.

### Session artifact check

Scanned both commits in `1ed145010ab1..2f50ff235fe8`, covering 80 changed paths and 87 unique blobs, including the report and every version of the pushed screenshots. The checks covered the installed Better Auth session format, cookie assignments, serialized tokens, credential headers, browser-state and log paths, and PNG metadata. The 15 strings that matched the bare 32-character shape were TypeScript identifiers. There were no other hits. All 16 screenshots matched their Git blob hashes. Visual inspection and local OCR of each screenshot showed synthetic UI data and plan hashes, with no visible cookies or session tokens. The check used token structure and syntax classification, with the revoked value kept out of the scan.

### Shared Judge testing

`VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT=true` enables the testing exception. With the switch unset or false, identical deployment IDs still produce `independent_judge_required`. The admission checks and Judge evaluation still run with the testing exception.

The run stores the selected deployment IDs, independence flag and override state in its manifest. Owner status exposes the record under `judgeDeployment` and retains it after terminal failure cleanup. Accepted evidence includes `judgeIndependent`. A shared-deployment run carries `qualityEvidence: shared-judge-test` and a localized notice in the brief.

### Live 12-document Harborlight result

Run `37a38d54-52c7-43d9-9dcd-6138590056d6` was admitted in 81.352 seconds with 12 evidence units and 13,406 excerpt bytes. The local Azure profile used `gpt-6-luna` for Generation and Judge, with low reasoning effort on Judge. The saved manifest and owner status both reported `independent: false` and `sharedDeploymentAllowed: true`. Accepted evidence reported `judgeIndependent: false` and `qualityEvidence: shared-judge-test`.

| Admitted decision topic                                              | Proposed tasks | Persona | Owner |
| -------------------------------------------------------------------- | -------------: | ------: | ----: |
| Pilot continuation and open expansion gates                          |              0 |       0 |     0 |
| Rollback decision accountability and unverified production readiness |              3 |       2 |     1 |
| Usage across different populations and separate reporting            |              0 |       0 |     0 |
| **Total**                                                            |          **3** |   **2** | **1** |

The first decomposition pass proposed three tasks and kept all three. There were zero drops, no drop reason codes and no repair call. The read-only evidence analyst received **Analyze rollback decision-accountability evidence** and **Draft a rollback decision-owner acceptance record**. The owner received **Obtain and record accepted rollback decision ownership**. Each task used two frozen refs.

| Stage         | Azure requests |  Estimated USD |
| ------------- | -------------: | -------------: |
| Digest        |             10 |     0.00445490 |
| Exploration   |              4 |     0.00219427 |
| Generation    |              1 |     0.00267970 |
| Judge         |              1 |     0.00247630 |
| Decomposition |              1 |     0.00276750 |
| **Total**     |         **17** | **0.01457267** |

All 17 requests returned HTTP 200 and settled in both the relay and the application journal. The estimate applies Luna's configured rates of USD 0.10 per million uncached input tokens, USD 0.01 per million cached input tokens, and USD 0.50 per million output tokens. The conservative comparison was USD 0.04073700, below the USD 5 cap. The session created for this live fixture was revoked after verification.

### Follow-up checks

- Workspace typecheck, monolithic lint with a 10,240 MB heap, and `pnpm build` passed. Lint reported 26 warnings and no errors. Build generated all 212 static pages.
- The full package run passed 2,182 tests across 18 workspaces, with one skip. The Scenario suite passed in that run and remained unchanged after the isolated comparison above.
- The full web run passed 10,098 tests across 812 suites, with 18 skipped tests and six skipped suites. The environment-template assertion was among the skips because it requires opening the template.

## Four P3 fixes from the review of `902e396657e8`

The worktree and remote branch both started at `902e396657e8f9baa15861848a0ef97b1dce8eb1`. Verification used synthetic inputs and disposable loopback PostgreSQL. The live Harborlight runs above are historical.

| Finding | Change | Regression evidence |
| --- | --- | --- |
| Stale claim refusal | The worker captures the queued task version and plan approval before checking authority. After a refusal it locks the matching plan and blocks the task only if both observations still match. | The old code blocked all four superseded tasks. The [PostgreSQL replay](../../apps/web/__tests__/server/vantage/v2/claim-refusal.postgres.test.ts) now preserves the queued state and attempt count after edit/reapproval, replacement of approval alone, requeue alone or withdrawal of approval. An unchanged refusal records one blocked attempt. |
| Work type lost on edit | The encrypted task and plan hash retain `analysis`, `comparison`, `draft` or `human_action`. To assign a human action to a persona, the owner must explicitly change its work type. Changing a persona recipient or its acceptance criterion requires reconfirming a read-only work type in the same edit. This invalidates the prior approval. | [Decomposition](../../apps/web/__tests__/server/vantage/v2/decompose.test.ts), [repository](../../apps/web/__tests__/server/vantage/v2/repository.test.ts) and [editor](../../apps/web/__tests__/components/vantage-v2-plan.test.tsx) tests cover persistence, classification, conversion, approval and editing. Legacy tasks keep their recorded hash. An unclassified persona task needs owner classification before a new approval or manual retry. |
| Partial plan approval | Product migration 60 permits either two null approval fields or two non-null fields matching the current version and hash. Journal entry 59, its SQL and its snapshot remain intact. | [PostgreSQL matrix](../../apps/web/__tests__/db/vantage-v2-approval.postgres.test.ts) checks all nine combinations of null, matching and stale values. An upgrade containing a partial approval rolls back with SQLSTATE `23514`, preserving the old guard and data. |
| Shared Judge mislabelled | Topic-first admission compares the evidence's Generation ID, Judge ID and explicit boolean to the pre-dispatch deployment record and checks independence against the two IDs. Equal IDs require the recorded shared-deployment opt-in. | [Admission tests](../../apps/web/__tests__/server/vantage-topic-admission.test.ts) reject eight invalid receipts before report storage or activation and preserve the classification on authorized readback for both shared and independent Judges. |

**Migration preflight.** Check for rows in `pdr_ai_v2_vantage_v2_plans` where `(approved_version IS NULL) <> (approved_hash IS NULL)`. If any exist, an authorized operator should clear both approval fields on those rows, retry the migration and request fresh owner approval. The migration does not infer consent. On an empty disposable database the official runner applied the engine and product migrations, and its product checksum check reported all 61 entries current.

### Offline verification

- Nine focused suites passed 79/79, including the PostgreSQL claim-refusal and approval-constraint cases. The initial full web run exposed two stale test fixtures. The provider-attempt concurrency fixture now records the Judge deployments before dispatch, and the schema parity test resolves the latest snapshot from the product migration journal. The corrected concurrency suite passed 8/8.
- Workspace typecheck passed after correcting a strict-null diagnostic in the migration test. Monolithic lint with a 10,240 MB heap passed with zero errors and 26 warnings. The production build generated 212/212 static pages and emitted the previously recorded file-conversion dependency warning.
- The final package run across all 18 workspaces passed 2,182 tests with one skip. The first full run passed 2,181, skipped one and failed the [Scenario worker convergence assertion](../../pipelines/src/scenarios/v2/store.integration.test.ts#L330). The isolated rerun reproduced that failure (11/12 passed). The final full run passed all 12 Scenario cases. Its implementation and test are unchanged from the starting SHA.
- The final unfiltered web run matched the complete Jest discovery list of 820 suites. It passed 10,136 tests across 815 suites, with nine tests and five suites skipped and zero failures. It included the opt-in PostgreSQL tests and the committed environment-template assertion.

## Owner diagnostics and bounded citation repair

The November 23 demo reviews `40750584` and `e75533c7` passed Judge evidence-address validation with 24 and 23 references respectively. Both failed the critical expectation for the configured Atlas weekly priorities source and the resulting weighted coverage score. Coverage measures the required-source expectations. The absence of business metrics has no effect on that threshold. Generation now explicitly asks for the material findings and qualifications from every required source while using goals to prioritize. The Judge and its thresholds remain intact. This week renders localized guidance from allowlisted failure codes on initial failure and after reload.

The next review, `0d304389`, failed Generation validation with two invalid references among 34. For topic-first reviews, the Generation pipeline now checks the other deterministic conditions before offering one repair. The request contains the candidate, the affected claim and invalid reference IDs, and the frozen source registry and content. The model returns structured edits. The server keeps valid citations and untouched fields and permits removing only an affected claim. It applies all deterministic checks to the repaired candidate before sending it to Judge.

Migration 61 adds `citation_repair` to the attempt journal and a partial unique index allowing one repair attempt per run. The service uses the Generation deployment, caps the repair at 30 seconds within the existing run deadline and revalidates the snapshot, active pointer and source authority before dispatch. The failure record retains the original citation and repair codes on a failed repair, and retains successful repair status if a subsequent gate refuses the candidate.

### Verification

- The focused pipeline suite passed 73 tests, including supported substitution, bounded removal, a still-invalid repair, another deterministic failure preventing repair, and a successful repair followed by Judge refusal.
- The integrated web run passed 98 tests across eight suites. This included nine opt-in PostgreSQL concurrency checks, the current migration snapshot, journal accounting and the stream failure projection. The PostgreSQL fixture raced two simultaneous repair starts and checked that the unique index also refused a duplicate insert. Pipeline and web type checks passed. The official product migration runner applied entry 61 to the disposable demo and verified all 62 journal entries.

### Five sequential live demo reviews

The same Harborlight owner ran the November 23 review five times, with the existing Context, goals and personas. The local Azure profile used Luna for Generation and the shared Judge. All requests in the relay reconciled with the application journal.

| Run | Outcome and stage | Failure codes | Repair | Estimated USD |
| --- | --- | --- | --- | ---: |
| `76fc1a65-06bf-4d1f-8cc9-4c6e7e4481aa` | Failed in Generation | `generation_output_schema_invalid` | Skipped | 0.00534676 |
| `c6ecf325-f4bc-48d6-8fa0-e41334b282b1` | Failed in Generation | `generation_output_schema_invalid` | Skipped | 0.00569935 |
| `b8b10c8f-c5eb-45e1-bdb6-b708014c3b4e` | Failed in Judge | `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | Skipped | 0.00872614 |
| `139a7876-0fd3-4fb1-8a34-1bc5c70c095b` | Failed in Generation | `candidate_not_admitted` | Skipped | 0.00669845 |
| `c751be9d-1fe1-44e2-a5c6-12060fd140c6` | Failed in Generation | `candidate_not_admitted` | Skipped | 0.00567950 |

Admission was **0/5**. None failed exclusively on unknown citations, so none attempted repair. The repair branch is verified offline. Live repair effectiveness was unmeasured in this series. The two generic Generation failures reported HTTP 200 and exactly 3,600 output tokens, the configured limit. The retained records do not establish the provider finish reason. The stream reported `candidate_not_admitted` for all five errors.

The 35 live requests cost an estimated **USD 0.03215020**. The demo meter advanced from USD 0.02622107 to USD 0.05837127 of its USD 5 post-tracking cap. All requests settled. The demo remained running.

## Generation output headroom and Judge attribution

Generation now requests up to 8,000 output tokens. The advertised report allowance is the smaller of the existing 32,000-byte parser ceiling and the allowance derived from the Judge payload budget. The service still checks exact serialized sizes. The structured transport handles a provider `length` finish before decoding JSON, including the strict JSON SDK error path. Generation records this as `generation_output_truncated`.

The attempt journal records the allowlisted finish reason for every physical Generation and Judge attempt, or null when unavailable. Failed reviews retain those attempts' stage, ordinal, finish reason and output tokens. The two earlier schema failures `76fc1a65` and `c6ecf325` reported 2,915 and 3,582 output tokens. Their finish reasons were absent from both historical journals, so truncation cannot be confirmed.

Judge attribution identifies a critical partial or missed expectation using its frozen expectation ID and source reference. The failure record retains the verdict but excludes source text, report text and Judge prose. The owner sees the reference in localized guidance after current source authority is checked. Rubric weights and admission thresholds remain intact.

Focused verification passed 58 transport tests, 131 pipeline tests, and 76 web tests across six suites, including the opt-in PostgreSQL attempt concurrency suite. Type checks for llm, pipelines and web passed.

### Five live reviews with the higher Generation output limit

The same owner ran five sequential November 23 reviews on the existing setup and shared Azure Luna Judge. The role, topics, goals, personas and required context stayed as configured by the owner.

| Run | Outcome and stage | Failure code | Generation finish and tokens | Judge finish and tokens | Citation repair |
| --- | --- | --- | --- | --- | --- |
| `a52ba9a9-a344-4a0c-b729-994842b7e377` | Admitted | None | `stop`, 3,078 | `stop`, 1,952 | Skipped |
| `a0f57ad3-ad74-4f6b-9d9a-9bfeb0c05ea4` | Failed in Generation | `generation_output_schema_invalid` | `stop`, 2,768 | Uncalled | Skipped |
| `e0d4d398-2bee-4369-a036-5966b16762af` | Failed in Generation | `generation_output_schema_invalid` | `stop`, 3,711 | Uncalled | Skipped |
| `4c391026-268a-4c30-9766-c60f1fa1d4fe` | Failed in Generation | `generation_output_schema_invalid` | `stop`, 3,583 | Uncalled | Skipped |
| `a72a86d0-f711-4500-b86f-e84492fde414` | Admitted and active | None | `stop`, 3,544 | `stop`, 1,495 | Skipped |

Admission was **2/5 (40%)**. Each of the three schema failures had a normal provider finish, including the response that exceeded the previous 3,600-token cap. Both admitted responses were below that cap. The trial required no fallback configuration or plan creation. The active brief is available for the owner to plan from in the running demo.

The 34 requests reconciled against the attempt journal and cost an estimated **USD 0.03025351**. The demo meter moved from USD 0.05837127 to USD 0.08862478 of the USD 5 post-tracking cap, with no unsettled requests.

## Overnight phase 1 · Intermittent 503s

The overnight run started at verified local and origin HEAD `8a5a1fefebedfcc7b0d6c63a1bb1344bd0f408aa`. The demo logged a 7,836 ms review GET and a 14,192 ms task action POST that returned 503 during cold route compilation. Both later succeeded. The log did not retain the failure reason from either response. The PostgreSQL log had historical pool exhaustion and no matching evidence of exhaustion for these requests. A later diagnostic SQL statement timed out. It was separate from the application calls.

Scoped frozen-source checks set a shrinking transaction-local statement timeout. On success the last setting could carry into the later plan queries. The authority check now restores the caller's transaction settings after success, with the same deadlines and authorization checks during acquisition. A read or task mutation retries one transaction after classified contention or timeout. The retry starts after rollback and task wake-up happens after the committed transaction. Unknown commit outcomes, access failures and version conflicts propagate directly. On a task-action 503 the UI asks the owner to refresh the plan before making another change. Report 503s offer retry for the requested report.

Focused verification covered 77 tests across the two UI suites, three authority suites, V2 repository and contention helper. The disposable PostgreSQL test forced SQLSTATE 57014 and completed from a fresh transaction. The scoped-authority fixtures cover exact restoration after success and no extra SQL after an aborted transaction. Web typecheck passed.

## Overnight phase 2 · Brief admission and schema diagnostics

Successful provider responses that fail strict report parsing now retain allowlisted schema paths and Zod rule names on the physical Generation attempt and terminal failure. Unknown keys are redacted. The draft, rule messages and source text stay out of those records. [Parser](../../packages/llm/src/structured-attempt.ts) · [Journal](../../apps/web/src/server/vantage/weekly-review-repository.ts)

One bounded format repair may run on the original Generation deployment after another authority and deadline check. Its result must match a lossless structural projection of the draft. The projection can restore missing nullable or empty fields, wrap exact values in arrays and correct exact scalar encodings. Overlong claims or arrays cannot be shortened or dropped. A candidate with another deterministic failure is ineligible. The repaired report goes through all validators and the existing Judge. Migration 62 journals the physical repair and enforces uniqueness. Generation now asks for explicit, cited coverage of material findings and qualifications in each required source, alongside the exact report field sizes. [Format repair](../../pipelines/src/vantage/weekly-review-format-repair.ts) · [Generation prompt and admission](../../pipelines/src/vantage/weekly-review-v21.ts)

Run 7 exposed a persistent list 503 after a Judge failure had an attributed critical expectation. The history read-only snapshot attempted an epoch INSERT and row lock during source authorization. Disposable PostgreSQL reproduced SQLSTATE 25006 and then 25P02 on the next statement. The history reads now release the snapshot before a separate short authority transaction checks each matching set of references. An authority failure redacts the references and rolls back its own transaction. Authenticated history and This week returned 200 after the fix. The remaining trials resumed from numbered terminal receipts with no duplicate paid request. [History repository](../../apps/web/src/server/vantage/weekly-review-repository.ts) · [PostgreSQL regression](../../apps/web/__tests__/server/vantage-provider-attempt-concurrency.postgres.test.ts)

Focused verification passed 60 transport tests, 112 pipeline tests, 54 integrated web tests and 35 web tests in the follow-up history run. The web groups overlap. The TypeScript checks for llm, pipelines and web passed. Focused web lint passed. The official product migration runner applied the new journal migration to the disposable demo and verified all 63 entries.

### Ten sequential live reviews

Admission was **1/10 (10%)**, below the target of 8/10. All runs used the existing owner's November 23 setup and Azure Luna for Generation and the shared Judge. The runner made no configuration, plan or task changes. Tokens below are input/output, in provider journal order. The stream carried the generic `candidate_not_admitted` envelope for each failed run. The table retains the underlying stage and codes.

| Run | Outcome and underlying codes | Finish reason and tokens | Repair |
| --- | --- | --- | --- |
| 1 · `dcdd22ed-fd69-4b13-9752-47a16d968d95` | Generation · `generation_output_schema_invalid` | Generation `stop` 12,783/3,352 | None |
| 2 · `8e966eba-ff30-4728-9e51-364fba29a98f` | Generation · `generation_output_schema_invalid` | Generation `stop` 12,767/3,364 | None |
| 3 · `06f0a445-027b-4d67-8a0a-6f44416c7ac4` | Admitted | Generation `stop` 12,749/3,104 · Judge `stop` 17,064/1,513 | None |
| 4 · `c1967ac3-a212-47e3-859d-d39d1d08683d` | Generation · `generation_output_schema_invalid` | Generation `stop` 12,822/3,458 | None |
| 5 · `f3948755-3c0b-4e23-8a87-eefc2dc43133` | Deterministic validation · `unsupported_derivation_input` | Generation `stop` 12,688/2,978 | None |
| 6 · `f83fa2bd-49bc-44a8-95c9-0c0f4aadff09` | Judge · `judge_admission_failed`, `judge_evidence_quote_invalid`, `invalid-judgment`, `judge_status_unavailable`, `judge_verdict_needs_review` | Generation `stop` 12,802/3,406 · Citation repair `stop` 8,116/24 · Judge `stop` 17,139/1,870 | Citation succeeded |
| 7 · `e771edd9-6043-4025-a27a-4a4fbc53659e` | Judge · `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | Generation `stop` 12,726/2,911 · Judge `stop` 16,851/1,682 | None |
| 8 · `b8b7dc62-6f6b-47c0-b68d-7f001245bb8d` | Generation · `generation_output_schema_invalid` | Generation `stop` 12,615/3,966 | None |
| 9 · `861946d7-cce8-44bb-89ae-31339e0f1acb` | Deterministic validation · `unsupported_derivation_input` | Generation `stop` 12,776/2,966 | None |
| 10 · `e961110f-d3b5-4b3d-ab01-6cf5c191c5df` | Generation · `generation_output_schema_invalid` | Generation `stop` 12,696/3,571 | None |

Every Generation response finished with `stop`. The exact schema violations were:

- Run 1 · `$.topics[0].facts too_big`, `$.topics[0].facts[3].text too_big`.
- Run 2 · `$.topics[0].facts too_big`, `$.topics[0].facts[4].text too_big`.
- Run 4 · `$.topics[0].facts[3].text too_big`, `$.topics[2].facts[2].text too_big`.
- Run 8 · `$.topics[0].unknowns[4] too_big`.
- Run 10 · `$.topics[0].facts too_big`, `$.topics[0].facts[5].text too_big`.

All five schema failures would require deleting, regrouping or rewriting content. No format repair was sent. Run 6 passed citation validation after its repair and then failed Judge's evidence quote check. Run 7 recorded `required-0` / `doc:1@1` as partial despite the stronger prompt. The two derivation failures are separate from schema and Judge. These results support investigating contract-constrained draft construction and exact numeric inputs before increasing live trials. They do not measure independent-Judge quality.

The **78** live requests reconciled with the app's journal and cost an estimated **USD 0.06793556**. The demo meter moved from USD 0.09746178 to USD 0.16539734 of the USD 5 post-tracking cap. All requests settled. An admitted brief remains active for the owner.

## Overnight phase 3 · Owner task progress

Approving the exact plan version moves proposed owner work to **To do** in the same transaction that records approval. The task advances its version. Editing the plan returns unfinished owner work to proposed until the new version is approved. The owner can mark a To do task done with a nonblank completion note or cancel it. The note remains visible after reload. The worker still receives only persona tasks that are queued.

Migration 63 allows the new status only for owner-assigned rows. It preserves old task versions and ciphertext. Reads project earlier owner proposals as To do only when the stored plan has an exact current approval and the assignee is the owner. The first action persists the new terminal task state with the existing optimistic version check. [Repository](../../apps/web/src/server/vantage/v2/repository.ts) · [Status constraint](../../apps/web/drizzle/20261206000011_vantage_v2_owner_todo.sql) · [Progress UI](../../apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx)

Focused verification passed 47 backend tests, including the additive constraint on disposable PostgreSQL, and 21 UI and catalogue tests. Web TypeScript and targeted lint passed. The demo migration runner verified all 64 entries. An authenticated smoke check reopened the active brief and the original saved six-task plan. All three legacy owner proposals displayed as To do. The smoke check made no changes to the plan or its tasks and signed out its temporary session.

## Overnight phase 4 · Context and Settings

Company documents now say what is required before generation. Context opens Company documents when the architecture document is missing and keeps role, stars and personal topics collapsed by default. Each section has one heading. A saved, readable company setup unlocks This week even if the optional role is unset. The source scope controls remain available.

Goals and available agents moved into a separate Settings disclosure in Context. Owners can open it before they have a brief. It shows each agent's role, confirms saves in the selected language and keeps existing edit permissions. Plan and progress still uses the saved agent list for task assignment. [Context](../../apps/web/src/app/employer/tools/vantage/_screens/ContextScreen.tsx) · [Settings](../../apps/web/src/app/employer/tools/vantage/_components/V2SettingsPanel.tsx)

All 43 focused tests passed, along with web TypeScript and targeted lint. Chromium passed seven checks each in English and Simplified Chinese. Both runs saved and reloaded Settings, generated an accepted injected brief, edited and approved a two-task plan, accepted a result delivered by the local worker, and verified an owner's completion note after reload. The fixtures used disposable workspaces, real HTTP and Inngest, and injected model responses. They issued no paid calls. The scratch stack stopped and left zero fixture sessions.

The first partial pass exposed a stale screenshot selector and a separate `53300` in the scratch server. The harness now selects the localized completion heading and uses a six-second PostgreSQL idle timeout. The complete receipts and eight PNGs per locale are under `test-output/overnight-vantage-browser/screenshots/{en,zh-CN}/6d047313-e680-4aed-af7b-683667baa5af/` in the local worktree. The owner's existing demo database was separate.

## Overnight phase 5 · Authority-trigger contention

Two fresh, disposable PostgreSQL 17.11 databases ran the same benchmark after the official engine and product migrations. Each ran 48 arms and 9,216 measured transactions. The matrix used four or eight document writers, same-company and different-company placement, 50 context chunks plus 100 retrieval children per ingestion transaction, and mixed load with two or four simultaneous calls to the real Vantage authority checker on separate frozen documents. The checker used a synthetic actor. Each workload alternated enabled and disabled trigger arms with warmup and repeats. The control disabled only the matched authority-change triggers in its disposable database. Both matrices recorded zero lock timeouts, statement timeouts, or deadlocks. No model calls ran.

The initial same-company writer increase exceeded the predefined material threshold of 20 ms and twice the matching control p95 at eight writers. Different-company writer and authority paths did not show the same lock queue. The read and write timings below include the return trip and commit. Each tuple is p50 / p95 / p99 in milliseconds.

| Eight-writer workload | Original on | Original off | Batched on | Batched off |
| --- | ---: | ---: | ---: | ---: |
| Same company, create document | 11.53 / 82.75 / 128.36 | 9.48 / 11.77 / 13.47 | 12.76 / 94.15 / 168.18 | 9.83 / 12.89 / 15.25 |
| Same company, document version | 10.35 / 70.00 / 132.07 | 6.62 / 8.14 / 8.60 | 10.78 / 78.52 / 162.01 | 7.68 / 10.58 / 13.20 |
| Different companies, create document | 9.04 / 11.23 / 12.27 | 10.09 / 14.52 / 15.89 | 9.02 / 11.87 / 12.93 | 9.22 / 12.79 / 14.24 |
| Different companies, document version | 7.27 / 10.50 / 11.80 | 7.74 / 10.97 / 12.21 | 7.16 / 8.94 / 9.69 | 7.67 / 9.82 / 10.28 |
| Same company, chunk batch | 16.94 / 216.28 / 337.82 | 11.99 / 20.00 / 170.92 | 13.50 / 168.68 / 277.50 | 11.71 / 17.82 / 18.84 |
| Different companies, chunk batch | 12.15 / 18.86 / 24.53 | 12.73 / 19.73 / 23.35 | 13.29 / 21.41 / 26.29 | 12.27 / 17.96 / 54.73 |
| Same company, mixed chunk batch | 21.23 / 244.20 / 421.83 | 12.75 / 23.95 / 27.50 | 42.26 / 184.38 / 236.05 | 12.81 / 21.00 / 26.37 |
| Same company, mixed authority check | 31.07 / 172.35 / 336.52 | 24.56 / 35.16 / 40.42 | 35.75 / 73.43 / 104.48 | 26.57 / 35.25 / 40.25 |
| Different companies, mixed chunk batch | 13.21 / 20.17 / 26.11 | 12.41 / 17.95 / 20.45 | 12.93 / 17.87 / 22.86 | 13.14 / 19.65 / 24.77 |
| Different companies, mixed authority check | 24.66 / 33.63 / 40.90 | 24.14 / 32.18 / 37.17 | 26.53 / 34.15 / 38.73 | 26.25 / 37.30 / 40.46 |

Same-company chunk-only sampled waits fell from 1,289 to 1,015 with batching. Per-transaction observed wait lower bounds moved from 9.09 / 100.45 / 149.32 ms to 6.87 / 62.97 / 83.97 ms. The original disabled control saw six sampled waits and the batched control saw zero. Mixed same-company waits fell from 2,249 to 1,918, with lower bounds of 13.04 / 121.00 / 177.17 ms before batching and 12.94 / 95.02 / 124.35 ms after. Neither mixed disabled arm saw a lock wait. The sampler may miss short waits. Enabled write throughput rose from 127.7 to 155.6 transactions/sec in the chunk-only cell and from 72.0 to 83.1 in the mixed cell. Mixed different-company enabled arms observed zero waits in both matrices.

Migration 64 replaces only the context-chunk INSERT row trigger. Its statement trigger bumps each affected company's epoch once per statement, in company ID order and inside the same transaction. UPDATE, DELETE, document and version triggers stay in place. Current authority still gates on the same epoch and locks. Each chunk-only repeat made 192 epoch updates after batching, down from 9,600. Both repeats improved chunk-writer p95. The mixed median did rise, while the writer and authority read tails improved. Seven focused PostgreSQL tests passed, including the pre-migration state, conflict and no-op inserts, multi-company and null-company data, rollback, cascades and actual reader/writer blocking. Official migration setup in the full candidate benchmark also passed. The two matrices used base `b67187c5990e84667db9fe962a4d94074a7248f9`, with candidate migration SHA-256 `cbebf86e12ff7edf52e7f0666ce8f38663d39311e7ad646a39aa2a5c03c72274`. [Migration](../../apps/web/drizzle/20261206000012_vantage_authority_batch_context_inserts.sql) · [Regressions](../../apps/web/__tests__/db/vantage-authority-batch.postgres.test.ts) · [Authority check](../../apps/web/src/server/vantage/weekly-review-authority.ts)

The full focused run passed 59 tests across five PostgreSQL and bounded-authority suites. Web TypeScript, focused lint and the migration chain check passed.

**Residual merge gate.** The bounded change reduces tail latency and epoch writes. Same-company chunk p95 remains material against the disabled control. Document and version writes still serialize on the tenant epoch. Before clearing this gate, test a document/version batching design that preserves lock ordering and authority fencing, then rerun a production-shaped write/read soak. The local full matrices and wait receipts are in `test-output/overnight-vantage-authority-bench/{9f4ba8d1d2e5443c,74f263cee10e44d9}/`. The earlier discarded smoke setup receipts record fixture JSON typing errors and are excluded from these results.

## Final verification

The implementation verified at `60d7bcf8bb5d459511ef4eba490ad8d1623a91ad`. All checks used offline settings and only disposable test databases. Local receipts are under `test-output/overnight-vantage-final/receipts/final-60d7bcf8/`.

| Check | Result |
| --- | --- |
| Workspace typecheck | Passed |
| Full lint at 10,240 MB heap | Passed, 0 errors and 26 pre-existing warnings |
| Full package suites | Passed in all 18 workspaces, 2,208 tests passed, 1 host symlink skip |
| Full web suite | 818 suites passed, 5 skipped. 10,199 tests passed, 9 skipped, 0 failed. The new PostgreSQL suites ran. |
| `pnpm build` | Passed in an isolated source archive, 212 of 212 static pages. The existing `html-to-docx` and `lru-cache` import warning remains. |
| Disposable test and demo migrations | Four test databases prepared. The original demo database verified all 65 product entries. |

At `b4fe8c81` the first package run reproduced the documented Scenario worker-convergence flake. The Scenario source and tests are unchanged from the overnight start. That run had 2,207 passes, 1 skip and 1 failure. The complete rerun passed the Scenario test. The first lint run exposed three type-safety errors in the new schema traversal and the injected request fixture. The verification pin contains their narrow corrections, with all 112 focused pipeline tests passing. The older in-flight web run was superseded by the full run at the corrected pin. Archived dependency installation hit Windows path length limits. The exact-pin production build passed using the existing installed dependencies and a separate build output directory.

## Morning summary

- **503 recovery.** Bounded authority work restores transaction timeouts after success. Report and task operations can recover classified contention, and the review history authority check rolls back separately from list reads. The historical detail and task 503s lacked a recorded underlying SQL error.
- **Brief admission.** The owner has an active admitted brief. The 10 live reviews admitted one. Overlength facts and arrays, unsupported numeric inputs and two Judge refusals remain. Estimated overnight spend was USD 0.06793556 across 78 settled requests.
- **Owner progress.** Approved owner tasks now enter To do and support cancellation and completion with a persisted note.
- **Localized UI.** Required Context, separate Settings and the full English and Chinese browser flows passed. Sixteen screenshots are available locally.
- **Merge gate.** Chunk-insert batching improved same-company tails. Same-company document and chunk contention remains material. Clear it with a verified write/read soak while retaining the authority lock. Brief admission remains below the 8/10 target.

Verified code HEAD is `60d7bcf8bb5d459511ef4eba490ad8d1623a91ad` on `vantage/port-to-main-20261123`. This report is the documentation-only follow-up. The final demo handoff records the running branch HEAD, listener checks and database continuity in local receipt `test-output/vantage-v2-demo-a6683001/overnight-worker-restart-receipt.json`. The demo URL is `http://localhost:3393`.

## Bounded compaction and Generation effort study

This round started from local and origin `f32bdf850f26a739179c128e6e4c43f3ed032015`. Vantage now gives an eligible draft one compaction attempt. Eligibility covers over-limit strings and arrays, citations outside the frozen registry, and unsupported derivation inputs. Other known deterministic failures stop that repair. The model receives the draft, exact violation paths and limits with observed sizes or invalid inputs, and the frozen source registry. It can combine attributable clauses, remove immaterial items, replace an unsupported reference, or correct a derivation from exact frozen values. The report still must pass claim provenance, each original deterministic validator, and Judge. Arbitrary paraphrases and claims with changed qualifiers can fail provenance. The stage retains the historical physical journal name `format_repair`. The plan, classes, before/after metrics and outcome are projected as content-free diagnostics. Old journal and failure records remain readable. [Compaction and shape diagnostics](../../pipelines/src/vantage/weekly-review-compaction.ts) · [Generation and admission](../../pipelines/src/vantage/weekly-review-v21.ts) · [Attempt journal](../../apps/web/src/server/vantage/weekly-review-repository.ts)

Generation now names the existing caps and asks for the most consequential required-source findings first, with related findings combined within the cap. A focused review found a qualifier could be dropped after a semicolon. After the none arm, the guard grouped linked clauses and added optional numeric shape fields. Both prompts stayed byte-identical. The none arm admitted zero drafts, including the one repair that reached Judge, so the stronger guard cannot increase its measured admission count. The exact study trees were `fa2a85cd29e5529b7080f7728799b52684415289` for none and `9a2db884b7e051ebe8f9798d8b2ea9ee0c9fd189` for low and medium.

### Live result

Five sequential reviews per arm used the existing demo owner and reporting week `2026-11-23`. Wire receipts confirmed the requested effort on every original Generation request. All three stages used the demo's Azure GPT-6-Luna deployment, with compaction fixed at none and the shared Judge fixed at low. Low admitted fewer than four of five, the five-review equivalent of the stated 8/10 threshold, so medium ran. Each billable request reconciled to the relay and application attempt journal.

| Generation effort | Admitted | Estimated USD | Physical requests | Repairs sent | Repairs cleared deterministic validation |
| --- | ---: | ---: | ---: | ---: | ---: |
| none | 0/5 (0%) | 0.04486542 | 49 | 3 | 1 |
| low | 1/5 (20%) | 0.04135817 | 49 | 3 | 0 |
| medium | 2/5 (40%) | 0.04513647 | 38 | 1 | 1 |

**Default set to medium** for Vantage Generation models whose configured route offers it. It had the highest observed admission count and the only repaired draft that was admitted. Other fixed route settings retain their configured behavior. The result is descriptive for this demo, with five trials per arm, variable retrieval and a shared Judge. No arm reached 80%. Total estimated spend was **USD 0.13136006** over 136 physical requests, with zero unresolved charges and a USD 5 post-tracking guard. [Generation effort policy](../../apps/web/src/server/vantage/weekly-review-generation-effort.ts)

Token cells show input/output and reasoning tokens in parentheses. Stage codes below omit the generic `candidate_not_admitted` stream wrapper. Digest and exploration cost are included above, with their tokens in the detailed local receipt.

| Run | Outcome and underlying codes | Compaction | Finish reason and tokens |
| --- | --- | --- | --- |
| none 1 · `56d909bb-b7cb-4136-8f71-ee0684c9de0d` | Judge failed · `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | None | Generation `stop` 12871/2884 (0) · Judge `stop` 16913/2014 (130) |
| none 2 · `255145dc-c8d5-4f53-b429-b3dee597b282` | Judge failed · `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | None | Generation `stop` 12849/2198 (0) · Judge `stop` 16012/2040 (211) |
| none 3 · `fa8962f3-0433-4d9e-b6de-48ec49988354` | Generation failed · `generation_output_schema_invalid`, `compaction_repair_failed` | `schema_size`, `citation` · failed | Generation `stop` 12674/3115 (0) · Compaction `stop` 8400/3101 (0) |
| none 4 · `66123840-282a-485d-b4b0-23258966170c` | Deterministic validation failed · `unsupported_derivation_input`, `compaction_repair_failed` | `derivation` · failed | Generation `stop` 12104/2334 (0) · Compaction `stop` 7092/2317 (0) |
| none 5 · `133ded99-4e1f-46e5-8779-90433e338c5c` | Judge failed · `judge_admission_failed`, `judge_evidence_quote_invalid`, `invalid-judgment`, `judge_status_unavailable`, `judge_verdict_needs_review` | `citation` · succeeded | Generation `stop` 12890/2711 (0) · Compaction `stop` 8332/2705 (0) · Judge `stop` 16682/1535 (226) |
| low 1 · `c96b02da-5530-4d1c-9c08-24d4ede618f7` | Generation failed · `generation_output_schema_invalid`, `compaction_repair_failed` | `schema_size` · failed | Generation `stop` 12503/2524 (0) · Compaction `stop` 7540/2873 (0) |
| low 2 · `80eba2c9-d0f4-432c-af42-e5c68aba1614` | Generation failed · `generation_output_schema_invalid`, `compaction_repair_failed` | `schema_size` · failed | Generation `stop` 12883/3062 (128) · Compaction `stop` 8420/2908 (0) |
| low 3 · `0e5624e4-226c-4fd3-b2e5-1f255e7506be` | Judge failed · `judge_admission_failed`, `judge_evidence_quote_invalid`, `invalid-judgment`, `judge_status_unavailable`, `judge_verdict_needs_review` | None | Generation `stop` 12781/2365 (0) · Judge `stop` 16069/1449 (98) |
| low 4 · `4ff21dcd-63b9-4458-aa69-c6cd0ebcf3d2` | Deterministic validation failed · `invalid_source_citation`, `compaction_repair_failed` | `citation` · failed | Generation `stop` 11097/2756 (146) · Compaction `stop` 7094/2474 (0) |
| low 5 · `70b85c84-d4ce-4224-8b88-7b5bd0b45d31` | Admitted | None | Generation `stop` 12834/3113 (174) · Judge `stop` 17152/1817 (241) |
| medium 1 · `954d8c53-895d-4008-80c4-8c9f923ecbc6` | Judge failed · `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | None | Generation `stop` 12046/4193 (1167) · Judge `stop` 16391/2175 (242) |
| medium 2 · `020bee67-2163-40b0-952b-9ea1bb758f7c` | Judge failed · `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | None | Generation `stop` 11683/3655 (1123) · Judge `stop` 15451/2038 (268) |
| medium 3 · `7d0d1ec1-5b18-422a-8cc4-40b246e47801` | Judge failed · `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | None | Generation `stop` 10655/3708 (1228) · Judge `stop` 14366/1724 (183) |
| medium 4 · `603c892f-327d-4b43-a625-82342c7bbbdd` | Admitted | `citation` · succeeded | Generation `stop` 12883/3769 (1284) · Compaction `stop` 7974/2457 (0) · Judge `stop` 16388/1823 (264) |
| medium 5 · `9fda1fd1-c44e-49a6-aaed-677800670140` | Admitted | None | Generation `stop` 12826/3605 (861) · Judge `stop` 16214/2063 (191) |

### Report shape

Each group on the right is one topic's fact count followed by every fact text length in characters. Top-level text lengths are headline / brief / summary. Byte lengths use the serialized parsed report. An arrow shows the parsed repair result when available. The local detailed receipt includes the recorded before/after field lengths, report shapes from the wire observer, and all physical stages.

| Run | Generation → compaction bytes | Top-level characters | Facts per topic and exact character lengths |
| --- | ---: | ---: | --- |
| none 1 | 10849 | 62 / 182 / 827 | 4 [215, 327, 289, 247] · 4 [277, 369, 406, 348] |
| none 2 | 8437 | 69 / 245 / 999 | 3 [243, 271, 282] · 2 [285, 296] |
| none 3 | 12189 → unavailable | 70 / 224 / 974 | 4 [167, 248, 259, 227] · 4 [296, 273, 257, 260] · 2 [251, 195] |
| none 4 | 9393 → 9393 | 59 / 175 / 985 | 4 [209, 264, 294, 279] · 3 [268, 320, 239] |
| none 5 | 11178 → 11187 | 63 / 241 / 1034 | 3 [355, 371, 367] · 3 [385, 324, 442] |
| low 1 | 10032 → 10023 | 69 / 191 / 892 | 4 [271, 303, 315, 195] · 3 [279, 298, 208] |
| low 2 | 11916 → 11842 | 94 / 268 / 903 | 3 [235, 222, 338] · 3 [211, 245, 320] · 3 [314, 263, 263] |
| low 3 | 9656 | 62 / 250 / 1082 | 4 [217, 243, 242, 315] · 3 [265, 303, 265] |
| low 4 | 10086 → 9866 | 94 / 233 / 894 | 4 [257, 305, 354, 264] · 3 [241, 382, 308] |
| low 5 | 12003 | 64 / 253 / 784 | 3 [263, 301, 280] · 3 [335, 322, 214] · 3 [221, 254, 224] |
| medium 1 | 11949 | 91 / 228 / 913 | 4 [262, 202, 177, 191] · 3 [187, 195, 159] · 3 [224, 217, 234] |
| medium 2 | 9835 | 62 / 228 / 562 | 4 [265, 219, 382, 223] · 3 [244, 327, 364] |
| medium 3 | 10059 | 84 / 247 / 772 | 4 [413, 255, 356, 403] · 2 [285, 214] |
| medium 4 | 10139 → 10138 | 68 / 228 / 948 | 4 [307, 328, 304, 213] · 3 [304, 305, 344] |
| medium 5 | 9621 | 91 / 196 / 882 | 5 [272, 311, 286, 300, 159] · 3 [236, 232, 331] |

Every original fact stayed within six facts per topic and 600 characters per fact. Remaining size failures were the figure label in low 1, Why Now in none 3 and low 2, and the recommendation call in low 2. All three schema-size repairs failed. The unsupported derivation repair in none 4 also failed. One citation repair from none reached Judge and failed its evidence quote check. The citation repair in medium 4 passed all gates. Five runs recorded the same partial critical expectation `required-0`, `doc:1@1`. The remaining admission problems are still measurable even with the fact size problem absent in this sample.

The full redacted measurements are in local `test-output/vantage-v2-demo-a6683001/compaction-study-report.md` and the per-arm `compaction-*-results.jsonl` receipts.

### Verification and demo handoff

Workspace typecheck and full lint passed, with zero lint errors and 26 existing warnings. The focused checks passed 131 pipeline tests and 71 web tests, including simultaneous repair reservation on disposable PostgreSQL and the preserved historical journal projections. This change uses the existing journal migration. The final web reload clears the arm override so the tested application default selects medium, and returns the demo directly to its normal metered relay. The reload and authenticated smoke results are recorded in local `test-output/vantage-v2-demo-a6683001/compaction-final-demo.json`.


## Bounded Weekly Review recovery and admission study

The local branch and `origin/vantage/port-to-main-20261123` both started at `a61adf2802b0c96d82a60961ec2289b558fd8cb2`. The verified implementation tree before this report update is `acfb9b1c1c908fdc0c822eee3229c5e5ab2a66e9`.

The topic-first review gathers and freezes evidence once. Each draft runs the existing deterministic checks and Judge. A malformed or invalid Judge response gets one retry on the exact same draft. An assessed critical or coverage failure can trigger one revision with the draft, the frozen inputs and bounded feedback linked to expectation IDs and source refs. The revision prompt treats the findings as untrusted data and omits the aggregate score and verdict. If the draft still fails a recoverable candidate check, the pipeline has one fresh Generation from the same frozen evidence. It gives that original the same recovery opportunities. This follows the per-candidate test requirement, allowing up to two originals and one revision of each original. Each produced draft can use the existing eligible compaction once. [Recovery orchestration](../../pipelines/src/vantage/weekly-review-v21.ts) · [Recovery step contract](../../pipelines/src/vantage/weekly-review-recovery.ts)

An absolute 300-second deadline covers preparation and recovery through the admission fence. Each model call also retains its individual timeout and exact byte and token limits. Authority and frozen snapshot checks precede every physical send and activation. Authority loss stops recovery. Candidate-dependent report and Judge payload overflows can trigger regeneration. An infeasible initial evidence budget still stops before dispatch. A timeout keeps the last safe diagnostic as well as the timeout reason. The route and UI report revision and regeneration in English and Chinese. [Service and deadline](../../apps/web/src/server/vantage/weekly-review-service.ts) · [Progress UI](../../apps/web/src/app/employer/tools/vantage/_components/ReviewGenerationProgress.tsx)

Additive migration 65 adds candidate slots and enforces one physical attempt per stage and ordinal within a slot. Existing rows retain their historical shape. The repository checks sequence, authority and settlement, and binds acceptance to the exact last successful Judge step. The journal includes physical stage, recovery identity, allowlisted semantic codes, finish reason, token counts and estimated spend. Owner failure guidance uses safe reasons and the attempted stages. [Migration](../../apps/web/drizzle/20261206000013_vantage_bounded_recovery.sql) · [Journal and admission](../../apps/web/src/server/vantage/weekly-review-repository.ts) · [Failure projection](../../apps/web/src/server/vantage/weekly-review-failure-record.ts)

### Verification

Workspace typecheck passed. Full lint passed with a 10,240 MiB heap, zero errors and 26 existing warnings. Focused suites passed 181 pipeline, 60 LLM transport and 98 web tests. Disposable PostgreSQL covered simultaneous recovery claims, authority before a recovery reservation, deadline rollback, exact Judge retry admission after a JSONB round trip and rejection of the wrong Judge ordinal. The complete 66-entry migration chain was verified on the demo database. [Pipeline cases](../../pipelines/src/vantage/weekly-review-recovery.test.ts) · [PostgreSQL cases](../../apps/web/__tests__/server/vantage-provider-attempt-concurrency.postgres.test.ts)

### Live results

Ten sequential authenticated requests used the existing synthetic owner, reporting week `2026-11-23` and the app's configured medium Generation effort. Judge remained the configured shared deployment. The result was **6/10 admitted (60%)**, all six within 300 seconds. The target was 8/10. Five admissions used recovery, including two guided revisions, one regeneration and two standalone Judge retries. One guided revision also needed a Judge retry.

Median request duration was **137.588 seconds** and maximum duration was **212.801 seconds**. Estimated spend was **USD 0.11890942** across 105 physical requests, with zero unresolved charges. The **USD 0.01981824** average per admitted brief includes spending on failed requests, digest and exploration. Duration runs from immediately before the owner POST through terminal reconciliation. Each new request started after the previous one settled under the USD 5 post-tracking cap.

G1 and G2 refer to the first original and its regeneration. A Judge ordinal of 2 is a retry on the same draft.

| Request | Outcome | Recovery steps that ran | Admitted draft or final codes | Seconds | Estimated USD |
| --- | --- | --- | --- | ---: | ---: |
| 1 `fd768e00-9200-4720-ab0a-b77917d7b779` | Failed at admission | G1 Judge retry | `candidate_admission_invalid` | 114.759 | 0.00994708 |
| 2 `05bac625-42a5-4881-8cce-f2b0d8a02a64` | Failed at generation validation | G1 compaction (failed) → G2 regeneration | `invalid_source_citation`, `candidate_not_admitted`, `compaction_repair_failed` | 136.769 | 0.00948313 |
| 3 `46b84eeb-8d19-436f-9069-51cfa62b8fc4` | Failed at generation validation | G1 revision → G1 revision Judge retry → G2 regeneration | `unsupported_proposal_detail`, `candidate_not_admitted` | 212.801 | 0.01762799 |
| 4 `2d326c79-d825-4bed-ad2b-b850927577b2` | Admitted | G1 revision | G1 revision, Judge 1 | 138.406 | 0.01339081 |
| 5 `5df647f3-9d39-4d51-8f2c-3fe8b1aa43f4` | Failed at judge | G1 compaction (succeeded) | `candidate_not_admitted`, `judge_admission_failed`, `judge_critical_expectation_missed`, `judge_metric_coverage_below_threshold`, `judge_verdict_fail` | 118.144 | 0.00998746 |
| 6 `2e1c5ee9-60a5-44ac-ac77-5d0495c2b317` | Admitted | G1 revision → G1 revision Judge retry | G1 revision, Judge 2 | 163.531 | 0.01410142 |
| 7 `b3a5c1b5-da8c-4559-9a9a-04ec56d342a4` | Admitted | None | G1 original, Judge 1 | 99.829 | 0.00829385 |
| 8 `a04ad9a2-c298-453b-b9b8-4bd21ed9daa9` | Admitted | G1 compaction (failed) → G2 regeneration | G2 original, Judge 1 | 179.409 | 0.01504822 |
| 9 `e7dbd96c-74f4-4010-9575-37eed36b3103` | Admitted | G1 Judge retry | G1 original, Judge 2 | 157.131 | 0.01222000 |
| 10 `58aadc5d-b07f-47c4-a618-c2f76837fe98` | Admitted | G1 Judge retry | G1 original, Judge 2 | 100.349 | 0.00880946 |

### Failure pattern and demo handoff

- **Run 1.** The Judge retry passed. Activation rejected it because PostgreSQL reordered the JSONB step's keys and the comparator hashed insertion order. The trial continued after the fix to canonicalize the hash while retaining every field in the binding. The disposable PostgreSQL regression and runs 9 and 10 verified successful retry admission. The original request stays in the denominator.
- **Run 2.** The first candidate had schema and citation violations, and compaction failed. The second candidate still cited an invalid source. Its compaction diagnostics recorded failure before a second compaction request reached the provider.
- **Run 3.** The revised draft still failed critical and coverage checks after a Judge self-error retry. The regenerated draft failed deterministic validation with an unsupported proposal detail.
- **Run 5.** Citation compaction cleared validation, then Judge recorded a critical and coverage miss. The last physical journal entry is that Judge. No revision reservation was recorded, and the retained generic setup failure does not identify whether prepared input, model setup or another local check stopped it.

The JSONB fix landed in the running source after the first request. Deadline diagnostics and candidate-capacity recovery checks were also finalized during the study. The ten-request result includes those early observations and is descriptive for this one owner and shared Judge. Additional paid requests ended after request 10. All existing validators, thresholds, limits and authority checks remain in force.

The active admitted brief at handoff is `58aadc5d-b07f-47c4-a618-c2f76837fe98`. Detailed stage, finish, token and spend receipts are in local `test-output/vantage-v2-demo-a6683001/recovery-study-report.md`, with final runtime continuity in `test-output/vantage-v2-demo-a6683001/recovery-final-demo.json`. The demo is at `http://localhost:3393`.


## Recovery deadline follow-up

The local and remote branch both started at `214540c00499b967a855b43c78f6f0b3ac0df848`. The ten follow-up reviews ran on implementation tree `5d2373bc8b38b0700a94a845f341b6de2c4db227`.

### Why the revision stopped

In run `5df647f3-9d39-4d51-8f2c-3fe8b1aa43f4`, the first Generation was reserved at 18:23:48.481 UTC. Its 90-second deadline could be no later than 18:25:18.481. Compaction settled at 18:25:04.266 and Judge settled at 18:25:21.074, 92.593 seconds after the first Generation reservation. The settled Judge was valid and eligible for revision. The exact timeout exception was discarded by the historical failure projection.

The reused transport checked its previous deadline before running the prepared-request guard. The guard was where the recovery callback set a new deadline, so a stage could reach its own refresh callback only while the previous deadline was still live. The new call now sets its deadline before entering the transport, bounded by the same per-stage cap and original five-minute run deadline. The exact prepared-message budget, authority recheck, durable reservation and send still run in that order. The same change applies to subsequent compaction and Judge calls. [Transport deadline check](../../packages/llm/src/provider-retry.ts) · [Pipeline preparation](../../pipelines/src/vantage/weekly-review-v21.ts) · [Service deadline](../../apps/web/src/server/vantage/weekly-review-service.ts)

Two configured-transport regressions with injected responses cover an eligible revision at +93 seconds and a second eligible compaction at +115 seconds. Both failed with a transport timeout without the early deadline refresh and passed with it. The tests check the order of preparation, authority, reservation and send, and the 90/60/120-second stage and 300-second run caps. [Regression](../../pipelines/src/vantage/weekly-review-recovery.test.ts)

### The two historical deterministic failures after regeneration

| Run | Final codes | Compaction eligibility and dispatch for the regenerated draft |
| --- | --- | --- |
| `05bac625-42a5-4881-8cce-f2b0d8a02a64` | `invalid_source_citation`, `candidate_not_admitted`, `compaction_repair_failed` | Eligible for citation repair. The journal recorded the repair failure on the Generation attempt and has no second physical compaction reservation. The first draft did send one compaction for schema size and citations, which failed. Its 60-second deadline expired by +110.152 seconds from the first Generation reservation. The regenerated draft settled at +115.934 seconds, reproducing the same stale-deadline ordering. |
| `46b84eeb-8d19-436f-9069-51cfa62b8fc4` | `unsupported_proposal_detail`, `candidate_not_admitted` | Ineligible. The compaction inspector excludes unsupported proposal details. No compaction was sent for this run. |

### Verification and follow-up trial

Workspace typecheck and lint passed with the requested 10,240 MiB lint heap, zero errors and 26 existing warnings. The focused runs passed 183 pipeline, 60 transport and 98 web tests, including disposable PostgreSQL.

**10/10 admitted (100%)**, all within five minutes. Median owner-request duration was **84.564 seconds**, and the maximum was **153.698 seconds**. The trial spent an estimated **USD 0.10369913** across 91 measured requests, with zero unresolved charges. Average study cost per admission was **USD 0.01036991**. The existing demo owner, week `2026-11-23`, configured Generation medium and shared Judge were used for all ten requests. Costs include digest and exploration and reconcile to the relay and attempt journal. The timing includes terminal reconciliation.

Seven first drafts passed on their first Judge. Two revisions and one regeneration produced the other three admissions. The live sample exercised revision and regeneration. The injected transport tests exercised the exact case of a subsequent call occurring after its previous stage deadline.

G1 is the first original. G2 is the second original, generated from the same frozen evidence. Judge ordinal 2 indicates a retry on the same draft.

| Request | Outcome | Recovery steps that ran | Admitted draft or final codes | Seconds | Estimated USD |
| --- | --- | --- | --- | ---: | ---: |
| 1 `46058f7c-af2f-4560-9697-932c61b2c16c` | Admitted | None | G1 original, Judge 1 | 86.483 | 0.01039605 |
| 2 `96a959b5-11bd-463f-a5e6-1259d1b635ba` | Admitted | None | G1 original, Judge 1 | 63.176 | 0.00842059 |
| 3 `5fc1b164-9985-44b3-a525-4887eb8c117e` | Admitted | None | G1 original, Judge 1 | 78.573 | 0.00848839 |
| 4 `78a3b20f-7462-430c-a001-93adf129af50` | Admitted | G1 Judge retry → G2 regeneration | G2 original, Judge 1 | 153.698 | 0.01602030 |
| 5 `a87a6e38-8879-4549-81fe-c9f9137abac7` | Admitted | G1 revision | G1 revision, Judge 1 | 101.220 | 0.01162404 |
| 6 `05f52561-3762-4e8c-9dd1-07cd1a18b7f7` | Admitted | None | G1 original, Judge 1 | 75.182 | 0.00865903 |
| 7 `e49e07b0-e598-4bf3-923a-00300af2b451` | Admitted | None | G1 original, Judge 1 | 82.645 | 0.01022338 |
| 8 `aa9f2091-657e-4b43-96ab-3d4b456c4ef5` | Admitted | None | G1 original, Judge 1 | 64.491 | 0.00838669 |
| 9 `2b8bb5da-9654-43d8-929e-f2f620f0227c` | Admitted | G1 revision | G1 revision, Judge 1 | 111.405 | 0.01220130 |
| 10 `e3e585b4-28e6-4e0e-9cb3-fadac32a3ae4` | Admitted | None | G1 original, Judge 1 | 89.342 | 0.00927936 |

The active admitted brief at the end of the trial is `e3e585b4-28e6-4e0e-9cb3-fadac32a3ae4`. The detailed redacted stage, finish-reason, token and spend receipts are in local `test-output/vantage-v2-demo-a6683001/recovery-followup-study-report.md`. The final demo reload receipt is `test-output/vantage-v2-demo-a6683001/recovery-followup-demo.json`. The demo is at `http://localhost:3393`.

## Weekly carryover and scheduled task recovery

Started from origin's `vantage/port-to-main-20261123` at `182255bcc4fc580786b19cc5d5c39f2f90bae193`. The slice uses the existing V2, Beta and capability gates. Carryover and automatic recovery controls and status messages are available in English and Simplified Chinese.

- New briefs freeze an owner-scoped task ledger as of collection time. It contains stable task and originating brief IDs and status, with unfinished work first. The bounds are 20 entries and 2,500 serialized UTF-8 bytes, with a truncation flag. Generation can use the ledger to suggest follow-up topics. The frozen source registry and citation validator still require document evidence for company claims.
- Plan drafts show authorized unfinished work from prior weeks as read-only candidates. Inclusion records the existing task ID and exact source task version. Approval moves the row atomically, clears the old claim, lease and result, and enqueues eligible agent work. The previous brief stays the source of carried task evidence. Unrelated tasks and live attempts retain their existing approvals. If source access changes before approval, the UI withholds the inaccessible selection and lets the owner remove it.
- The worker registers `pdr-ai-vantage-task-sweep` on `*/5 * * * *`. It examines at most 20 due approved agent tasks per tick, allows five automatic dispatches per queue cycle and reserves each dispatch with exponential backoff from one to 16 minutes. The sweep emits `vantage/task.requested`, which `pdr-ai-vantage-task` handles through the ordinary claim. Due rows are checked against current owner and source permissions. Denied rows cool down for five minutes so they cannot repeatedly take every slot ahead of authorized work. The UI shows “Retrying automatically” while a recovered task is queued.
- Product migration `20261130033419_vantage_v2_weekly_carryover_sweep.sql` adds the originating review reference, next dispatch time, retry count and due-task index. The live demo applied and verified the 67-entry product migration chain.
- `CompanyContextProvider` is the seam for the future Central Search company metadata graph query. Its only implementation returns Workspace General's existing `industry` and `description` with source, as-of time and company audience. Vantage still uses the existing 2,000-byte uncitable field projection. `TopicCandidateProvider` is the seam for Central Search document ranking. It accepts topics and goals alongside the decision-week and permission scope and returns permission-filtered ranked candidates, including the reserved exploration lane. The existing lexical implementation, budgets and order remain in use. Evidence freezing, authority and citations remain Vantage's responsibility. PostgreSQL contract tests exercise both production implementations.

### November 30 demo

The existing Harborlight demo owner generated an admitted brief for `2026-11-30` at `a1e647b5-8e0e-4f3f-ab03-5101e83f1003` with three decision topics. Its frozen ledger included all 16 prior-week tasks, with 13 to do, two submitted and one accepted, without truncation. The draft plan exposed 15 unfinished candidates. The brief used cached digests and made five live exploration, three Generation and two Judge calls.

Plan `d262a203-44c3-45f7-884f-6af308a69004` proposed four agent tasks and three owner tasks, with no drops. Approval moved task `aad6eefe-6a1a-4b35-813e-662d4ad67745` from brief `e3e585b4-28e6-4e0e-9cb3-fadac32a3ae4`. The old plan no longer returned that task. Inngest delivered the five approval events. Four agents submitted results and the carried task's first attempt finished with `task_execution_failed`. The three owner tasks stayed to do. The demo used its configured shared Luna Judge, which the new brief recorded as non-independent.

At 03:51:08 UTC, the demo requeued that carried task through its normal repository transition and deliberately omitted the event. The 03:55 UTC `inngest/scheduled.timer` run examined one row and dispatched one event. Inngest delivered `vantage/task.requested` to the normal task handler for the same ID. The prior 03:50 UTC timer examined and dispatched zero tasks and made no model calls.

The recovered execution reached attempt 2. Its six Azure requests settled with HTTP 200, and the task finished `failed` with `task_execution_failed`. No more specific failure was persisted and it produced no result. This verifies recovery of the lost dispatch through a real worker claim and terminal state. Four of the other executions submitted reviewable results.

The relay recorded 38 settled Azure requests and estimated **USD 0.03140214** for this slice. Brief generation and admission used USD 0.01625139 across ten requests. Decomposition cost USD 0.00364740 for one request. The five initial task runs used USD 0.00869324 across 21 requests. The recovered task used USD 0.00281011 across six requests. No charges remain unresolved. The preserved cumulative demo meter ended at USD 0.57819807 against its USD 5 post-tracked cap.

Redacted receipts stay in local `test-output/vantage-v2-demo-a6683001/weekly-slice-live-*.json` and `weekly-slice-delivery.json`. The demo uses the preserved local database and remains available at `http://localhost:3393`.

### Verification

- Workspace typecheck passed. Monolithic lint with a 10,240 MB Node heap passed with zero errors and 26 warnings.
- Vantage pipeline suite passed 262 tests in 12 files. Worker suite passed 48 tests in five files.
- Web focused suite passed 248 tests. Expanded Vantage and localization coverage passed 789 tests in 74 suites. The only excluded assertion reads `.env.example` and was blocked by the no-environment-file guard. The runtime configuration assertion ran and passed.
- Ledger tests verified the entry and byte bounds. Real PostgreSQL coverage verified owner isolation and ordering, the production search provider contracts, expired leases, lost delivery, denied-row cooldown and racing manual claims. Carryover regressions verified exact-version inclusion, same-ID transfer, stale selection, source revocation and old-attempt fencing.

## Carried task rerun and recovery audit fixes

Started from `e962320966b3d0cf78c7b12b94ad3e94e5989ca5`, confirmed on the local port branch and origin.

- **Carried task execution.** The task's supporting ref existed in the original brief's 13-source frozen registry and was absent from the current brief's 12-source registry. The worker already checked both reviews and served the original evidence. In the sweep attempt, the two initial calls finished with `tool_calls`. The next four each used exactly 1,000 output tokens and finished with Azure's `length` reason. That consumed all six turns before a result could be submitted. The task runner now asks for a compact draft, sets a 2,400-token output cap, and responds to a truncation with a shorter-draft instruction on the next existing turn. A truncated terminal turn has a specific localized failure reason. Tests verify original-only refs on reads and submissions, authority revocation, and the unchanged turn and tool limits.
- **Revision input.** Each finding contains a frozen expectation ID, source refs, status and a per-expectation reason capped at 300 characters. Explicit verdict, score and overall judgment clauses are stripped. Aggregate Judge reasoning stays out of the fallback. The Generator is instructed to treat findings and their reasons as untrusted data and verify each gap against the frozen sources.
- **Run deadline.** The absolute five-minute deadline starts at run entry. Context collection now races the remaining budget and checks it before reservation. The same deadline continues through dispatch and recovery. A final check within the acceptance transaction rolls back the report and active pointer if the final writes run past the deadline.
- **Crash expiry.** Terminalization reconstructs the recovery steps from the physical attempt journal. The transport stores a conservative maximum USD reservation before each send when pricing and the configured output cap are known. The failure record reports unresolved spend separately, keeps known reservations when legacy attempts are unpriced, and reconciles when a late settlement arrives. Migration `20261130040617_vantage_provider_attempt_reserved_maximum.sql` adds the nullable reservation alongside the existing journal.

### Demo rerun

The same carried task, `aad6eefe-6a1a-4b35-813e-662d4ad67745`, submitted on attempt 3 with disposition `ready_for_review`. It returned six findings, five open questions, and seven citation occurrences. All seven refs were available only in the original brief, including the task's supporting ref. Azure completed three tool-call turns with HTTP 200. The final submission used 1,123 output tokens. The three rows all had pre-send USD reservations and settled. Estimated spend was **USD 0.00130693**, bringing the preserved demo meter to **USD 0.57950500** against the USD 5 cap, with no unsettled calls. The demo applied and verified the migration before this rerun.

The manual run delivered a real `vantage/task.requested` event. Inngest run `01M8NAJBMGF847H2MFK2Q1ZRYZ` completed with `submitted` in three turns. Content-free diagnosis and rerun receipts stay in local `test-output/vantage-v2-demo-a6683001/carry-followup-*.json`.

### Verification

- Workspace typecheck passed. Monolithic lint with a 10,240 MB heap passed with zero errors and 26 warnings.
- All package suites passed on the serial rerun with 2,258 passes in 176 files and one skip. The known Scenario convergence test failed on the first two parallel runs. It passed 12/12 in isolation and passed in the full serial run. Scenario source was unchanged.
- The final full web run passed 10,267 tests in 824 suites, with nine tests and five suites skipped. The first run caught a temporary PostgreSQL fixture missing the new migration and an unrecorded model-scope coverage entry for the existing Generation effort helper. The fixture now applies the migration, and coverage records the helper's existing workspace scope. Both suites passed in the full rerun.
- The committed `.env.example` assertion passed directly. The test guard continued to block real environment files.


## Brief recovery and task retry review at 148c0cb1

**NO-GO.** The revision payload exceeds the allowed Judge findings contract. The full package suite also has one failing Scenario assertion.

Audited `C:/Users/junku/orca/LaunchStack`, worktree `C:/Users/junku/orca/LaunchStack/test-output/vantage-topic-first-20261121/test-output/vantage-port-to-main-20261123`, branch `vantage/port-to-main-20261123`. Local and origin HEAD were `148c0cb143aa6bfcd24992827a5b07e871a43003`, three commits beyond the expected `182255bcc4fc`. The scope covers bounded brief recovery from `214540c00499`, the retained compaction path, deadline fixes and the shorter-draft task retry. The four preexisting untracked `docs/design/vantage-v2-*` artifacts were excluded. Tracked source was clean at baseline and after both rounds.

### Findings

| Severity | Finding | Evidence |
| --- | --- | --- |
| P1 | Judge findings exceed the explicit revision contract. | The strict schema requires a fourth `reason` field, sending filtered Judge prose up to 300 characters. The status enum also accepts `conflicting`, `uncertain` and `review_required` beyond the requested missing or partial statuses. The generic aggregate fallback no longer marks satisfied expectations missing. The prior candidate and frozen sources are intended revision context. Full validation and fresh Judge still apply. [Finding schema and projection, lines 541–573, 769–816 and 1173–1182](../../pipelines/src/vantage/weekly-review-v21.ts) · [Projection tests, lines 463–535](../../pipelines/src/vantage/weekly-review-recovery.test.ts) |
| P2 | Owner guidance conflates the stage that failed with the physical attempt that ran. | Eager stage preparation sets `pending`. A later prepared-request or authority refusal can produce a logical outcome without dispatch. The UI counts these steps alongside sent calls. On an outer timeout, the service can take the earlier failure snapshot's stage instead of the currently active stage. Crash expiry now reconstructs the recovery rows from the journal. [Pipeline, lines 650–741 and 896–922](../../pipelines/src/vantage/weekly-review-v21.ts) · [Service, lines 418–450 and 759–775](../../apps/web/src/server/vantage/weekly-review-service.ts) · [Owner text, lines 72–89](../../apps/web/src/app/employer/tools/vantage/_lib/weekly-review-errors.ts) |
| P2 | Settled responses without usable usage disappear from unresolved exposure totals. | A physical attempt is reserved before dispatch and a known reservation survives a crash. A response can settle with null `estimatedUsd` and no usage row. The unresolved spend query only counts `settled_at IS NULL`, excluding that response from the aggregate despite unknown cost. The brief failure projection can retain a null per-attempt estimate. Task execution rows remain in the provider attempt status list. [Transport, lines 275–339](../../packages/llm/src/provider-retry.ts) · [Journal, lines 725–744 and 1662–1693](../../apps/web/src/server/vantage/weekly-review-repository.ts) · [Usage writer, lines 15–29](../../apps/web/src/server/vantage/weekly-review-attempt-usage.ts) |
| P3 | Task spends cannot be reconciled to a particular task, claim or turn. | Each physical send reserves a row and reported usage is settled atomically. The row stores review, actor, stage and the ordinal within that model invocation. Different task turns can all have ordinal 1 under the same review. The journal cannot attribute one of them to the shorter-draft retry. [Worker, lines 27–52](../../apps/web/src/server/vantage/v2/worker.ts) · [Task journal, lines 29–47](../../apps/web/src/server/vantage/v2/model-journal.ts) · [Insert, lines 1611–1643](../../apps/web/src/server/vantage/weekly-review-repository.ts) |
| P3 | A task can lose a specific pre-send refusal reason. | An injected offline execution of the actual task runner returned `task_execution_failed` for both `provider_input_budget_exceeded` and `provider_attempt_timeout` at reservation. Each replay made zero model sends. The overall task timer separately retains `task_deadline` when it wins. [Refusal source, lines 31–40](../../apps/web/src/server/vantage/v2/model-journal.ts) · [Task handling, lines 99–118 and 226–237](../../apps/web/src/server/vantage/v2/execute.ts) |

### Acceptance evidence

| Check | Result at audited HEAD |
| --- | --- |
| 1. Brief retry limits and replay | The service permits two original generations, one revision per original, and a Judge retry only on a self-error for that draft. The database serializes reservations, rejects a new step while another is unsettled, and enforces unique stage and ordinal per candidate slot. Duplicate idempotency keys replay an accepted result or stop on a reserved or failed run. Crash uncertainty does not resume the same physical attempt. [Loop, lines 658–834](../../pipelines/src/vantage/weekly-review-v21.ts) · [Ordering, lines 393–526](../../apps/web/src/server/vantage/weekly-review-repository.ts) · [Slot constraint](../../apps/web/drizzle/20261206000013_vantage_bounded_recovery.sql) |
| 2. Deadline | Local provider sends and body reads are bounded by the fresh per-call deadline and the absolute run cap. Context collection now races the remaining time. Acceptance checks time inside its transaction after the final writes. An exact five-minute request-response wall clock remains unverified across key lookup, reservation, final commit and readback. Upstream cancellation and hosting enforcement of `maxDuration` remain deployment questions. [Service](../../apps/web/src/server/vantage/weekly-review-service.ts) · [Transport, lines 185–209 and 237–305](../../packages/llm/src/provider-retry.ts) · [Final check, lines 2146–2174](../../apps/web/src/server/vantage/weekly-review-repository.ts) |
| 3. Authority | The prepared transport verifies the wire payload and rechecks authority before its durable reservation. The reservation rechecks the actor and frozen dependency scope. Revision, regeneration, compaction and Judge retry use this same path. [Service](../../apps/web/src/server/vantage/weekly-review-service.ts) · [Repository](../../apps/web/src/server/vantage/weekly-review-repository.ts) |
| 4. Judge findings | Fails the closed-field contract described in P1. |
| 5. Journal and spend | Durable reservation and idempotent settlement are verified for reported usage. The P2 remains for settled attempts missing usage. |
| 6. Admission after recovery | Each candidate runs deterministic schema, citation, byte and evaluation checks before a fresh Judge. A Judge self-retry evaluates the retained draft again. Revised, compacted or regenerated output goes through the same gates. Activation binds the exact last successful settled Judge stage and ordinal. [Validation](../../pipelines/src/vantage/weekly-review-v21.ts) · [Admission](../../apps/web/src/server/vantage/weekly-review-repository.ts) |
| 7. Owner guidance | Partial. Crash reconstruction is fixed. The P2 remains for logical preparations and the active stage at timeout. |
| 8. Task shorter-draft retry | The retry consumes the next turn of the same six-turn, ten-tool-call execution with a 180-second cap. SDK retries are zero. Transport retries permit at most three physical attempts per turn, so one claim can make at most 18 physical sends. Every send goes through the authority check in the reservation transaction and the post-reservation check. The claim token, attempt ID, current approval and live lease fence one result commit. Reported usage settles with its attempt. See P2 for unknown cost and P3 for attribution and refusal guidance. [Execution](../../apps/web/src/server/vantage/v2/execute.ts) · [Task model](../../apps/web/src/server/vantage/v2/task-model.ts) · [Submission fence, lines 78–117 and 302–323](../../apps/web/src/server/vantage/v2/execution-repository.ts) |

### Verification


| Check | Result |
| --- | --- |
| Workspace typecheck | Passed. |
| Workspace lint | Passed with `NODE_OPTIONS=--max-old-space-size=10240` and the offline guard. Zero errors and 26 warnings. |
| Full package suites | Two serial runs each had **2,257 passed, 1 failed, 1 skipped** across 18 workspaces. Both failed the Scenario competing-workers convergence assertion at line 330. The Scenario source is unchanged across this audit range. The isolated rerun passed **12/12**. [Assertion](../../pipelines/src/scenarios/v2/store.integration.test.ts) |
| Full web suite | **10,264 passed, 0 failed, 12 skipped**. 823 suites passed and 6 suites were skipped. |
| Opt-in Vantage context contracts | **3/3 passed** separately on the named disposable fixture. The full web environment leaves `VANTAGE_WEEKLY_SLICE_PG_URL` unset, explaining three of its skips. The other nine skips belong to gated backfill/session fixtures and provider benchmarks. [Fixture gate](../../apps/web/__tests__/server/vantage/v2/context-provider-contract.postgres.test.ts) |
| New task refusal reproduction | Both typed refusals become `task_execution_failed` with zero model sends. Reproduced with injected ports and the actual task runner. |

Checks ran offline with dedicated loopback fixtures. Test receipts are in `test-output/overnight-vantage-final/receipts/recovery-plus-review-148c0cb1` and its `-serial-rerun` sibling. The scope excludes live provider execution, actual billing after process loss and production hosting behavior.

### Orca review record

Review mode used Codex as owner and Auditor Claude Code as second reviewer in run `run_551155f505d4`. Orca identified the named Claude chat. The reviewer reported Opus 5.5 and low reasoning effort. The named bot interface provided no independent model or effort metadata and no per-message override. The chat remains open after both tasks completed. The earlier stopped review at `182255bcc4fc` served as context only.

| Round | Task | Request | Reply | Reconciliation |
| --- | --- | --- | --- | --- |
| 1 | `task_2f9143812f7a` | `msg_d18963247197` | `msg_b94e34c8ef7e` | Confirmed the release-contract violation and added the extra status values. Confirmed failure and spend gaps and found the generic task refusal. |
| 2 | `task_79c532eb8820` | `msg_f38605b8c8ad` | `msg_3742d451337e` | Agreed on restricted finding fields versus intended candidate context, the new zero-send replay, and separate brief and task attempt reporting. Both auditors retained all five findings and the deadline qualification. |

No disagreements remained. The explicit input-contract P1 is a release criterion failure. Both full package runs remain red despite the isolated Scenario pass.


## Fixes from the 148c0cb1 audit

- **P1, revision input.** Only Judge findings marked partial or missed enter the revision request, as `partial` or `missing`. Each finding can carry a reason capped at 300 characters. The prompt treats reasons as untrusted, and verdict and score clauses are removed. When a coverage failure has no eligible finding, the run may use the existing bounded regeneration.
- **P2, failure guidance.** Recovery counts start at provider transport dispatch. Refused sends retain a separate safe code. A timeout names the active stage, with English and Chinese guidance. A journal reservation alone does not establish that a request was sent.
- **P2, spend.** When a settled send lacks usable usage, the reserved maximum contributes to unresolved spend. The provider-attempt receipt retains the reservation separately from known estimated cost. Definite refusals before dispatch have no unresolved spend.
- **P3, task retries.** Each new physical task attempt records the task ID, claim token, attempt ID and turn. Migration `20261130154717_vantage_task_attempt_context.sql` preserves historical journal rows. The claim token stays private. Budget, deadline, authority and journal refusals now report safe reason codes.

Focused offline tests cover the revision contract and bounded regeneration, pre-dispatch refusals, the active stage on timeout, localized guidance, unresolved spend and task attempt attribution. PostgreSQL regressions used disposable instances. No live model calls ran. The verification receipts are under `test-output/overnight-vantage-final/receipts/audit-fixes-acceptance`.

The original disposable demo database was preserved. Its prior process-local encryption key was unavailable after shutdown. The local app was restarted with a separate Harborlight database, the same demo login and the original 12 synthetic documents. Sign-in, Context, This Week and planning settings returned successfully. The fallback has no prior briefs or plans and blocks external provider requests.

## December 4 unattended run · Phase 1 · Plan polish

`git ls-remote --symref origin HEAD refs/heads/vantage/port-to-main-20261123` confirmed the branch at `60b34659ed964ca7e1976e62ca68fd42f3eba2a6` and the repository default `main` at `2cc2169d17a2e89cc84462b9417347b9f811cd80`. The run uses the named branch tip as its base. The existing checkout has untracked design inputs, so implementation and package installation use an isolated clone of that exact revision.

Prior-week candidates and carried tasks show the source week in the interface language. A details toggle contains the brief and task IDs. The draft highlights both tasks when the authorized topic titles match and either their titles or descriptions closely overlap. Generated topic IDs are positions in each brief, so they cannot identify a recurring topic on their own. The comparison is deterministic and conservative. The owner can leave a prior task out, remove a selected carryover, or remove the new proposal. Chinese wording was revised for carryover, required documents, personal stars and task states. The broader Chinese catalogue and related labels received a partial wording review.

Focused Jest passed 74 tests in seven suites, including carryover, the plan component, locale catalogues and route messages. Web TypeScript and `git diff --check` passed. Chromium exercised the updated plan component with synthetic API data in both languages, including both removal choices and the details toggle. [English plan](assets/vantage-v2-slice-20261128/phase-1-en.png) · [Chinese plan](assets/vantage-v2-slice-20261128/phase-1-zh.png)

No provider requests were made in this phase. The run's settled spend is $0.00.

## December 4 unattended run · Phase 2 · Agent heartbeat

A heartbeat is scoped to a company, owner and persona. The worker verifies current membership, document grants, Beta access, and active persona selection. It checks exact plan approval and frozen-source access before taking ready tasks across plans. It runs up to three claims in priority order, then by the source week's date and task ID for ties. The source week serves as the age for task rows that lack a creation timestamp. Per-task Run and the existing recovery sweep share the same atomic claim and lease. Each model turn and transport retry still passes the existing task authority check.

Approval and reassignment send assignment wakes. An edit that changes the assignee requires renewed approval for the edited plan. Settings offers a manual heartbeat per selected agent and shows the last heartbeat, running task, queue, and up to ten outcomes ordered by source week. A staggered five-minute schedule wakes agents with fresh ready work. Recovery of expired claims and queued dispatch retries keeps the existing sweep and its backoff. An empty heartbeat makes zero model calls.

An agent can ask one question over a task's lifetime. The worker fences and encrypts the question, moves the task to Waiting for input, and releases its claim. The owner answers against the displayed task version and exact approved plan. Saving the encrypted answer queues the same task and sends an approval-resolution wake. On the new attempt the answer is untrusted context and cannot be used as a citation. Task and plan edits clear stale question and answer text.

Focused verification passed 191 tests in 25 suites, with three separately configured PostgreSQL context-provider tests skipped. The tested PostgreSQL sweep raced two persona-scoped claims and a sweep and recorded exactly one successful claim. Web and worker TypeScript and scoped ESLint passed. The additive heartbeat migration applied to the restored Harborlight fixture. The restored database's historical migration checksum used CRLF bytes. The disposable launcher used the original matching bytes for that startup and the checkout was then returned to the Git version. The checksum guard stayed enabled.

The isolated Harborlight clone submitted a live draft after two attempts, with `running → waiting_input → queued → running → submitted` and a recorded persona heartbeat. Two manual invokes competed with the assignment wake. The owner answered through the authenticated question endpoint and the resumed worker produced a structured result. Six Azure calls settled with 17,480 input tokens and 852 output tokens. Local estimated spend was **$0.00147434**, with zero unresolved calls. The relay loads the authorized environment at startup and stops accepting new sends at the $10 settled cap or on unresolved usage. The presentation database was not used for this run.

## December 4 unattended run · Phase 3 · Authority contention

The company epoch covers permission changes independent of document writes. Membership insertion and deletion, role and status changes, custom role permissions, groups, and document and folder ACLs advance it. The authority check takes a shared lock on the epoch and reloads membership, capability and scope. For dispatch, activation and exploration it also checks the pinned epoch. The Beta setting lives in `settings_values`, outside those triggers. Both actor loaders read it directly. [Permission and source triggers](../../apps/web/drizzle/20261206000005_vantage_topic_first.sql) · [Authority checks](../../apps/web/src/server/vantage/weekly-review-authority.ts) · [V2 actor loader](../../apps/web/src/server/vantage/v2/authority.ts)

The isolated Option C prototype at `812dfb68` replaced the four document, version and context-chunk epoch triggers with document-scoped exclusive advisory locks. The check takes shared locks for exact documents before the permission epoch, compares captured audience when present, and directly locks the enabled Beta setting row inside real transactions. Tests passed for frozen content edits and revoked membership, and the PostgreSQL digest-parity test verified canonical text ordering. The contention fixture uses synthetic actor grants and exercises the actual source and epoch checks.

**Keep the current triggers.** Query-boundary replays against the actual prototype expose three gaps. A normal personal-star dependency can lose its captured audience during projection. A document moved into a restricted category with the owner still allowed can pass. A new head can also pass when the prior pinned version and hash remain intact. Finally, the repository's digest-preparation checkpoint passes an empty dependency list and can advance after an offered parent changes. The current source epoch rejected all three cases. Mixed source and ACL lock ordering also remains unproven. The prototype stays in an isolated local checkout.

The current and candidate runs each completed 48 matrix arms on fresh PostgreSQL 17 using the existing writer and reader counts, 50 context chunks and 100 retrieval-child rows per chunk batch, and the same sample and warm-up counts. The table pools the two trigger-enabled repetitions per workload. Every latency cell uses p50, p95 and p99 in milliseconds. Checks in the mixed arms read four frozen documents.

| Workload | Current writers | Option C writers | Current checks | Option C checks | Observed waits, current → C |
| --- | ---: | ---: | ---: | ---: | ---: |
| Chunk, different company, 4 | 9.22 / 14.66 / 21.20 | 9.85 / 14.43 / 23.83 | — | — | 1 → 0 |
| Chunk, different company, 8 | 11.26 / 18.14 / 21.61 | 11.96 / 20.55 / 23.28 | — | — | 2 → 0 |
| Chunk, same company, 4 | 11.52 / 21.92 / 28.92 | 10.01 / 13.81 / 25.04 | — | — | 93 → 0 |
| Chunk, same company, 8 | 11.56 / 107.46 / 155.69 | 12.51 / 19.14 / 25.20 | — | — | 770 → 1 |
| Document, different company, 4 | 6.65 / 7.82 / 9.62 | 6.55 / 7.99 / 8.12 | — | — | 0 → 0 |
| Document, different company, 8 | 6.95 / 8.59 / 9.11 | 7.01 / 8.73 / 10.82 | — | — | 0 → 0 |
| Document, same company, 4 | 7.22 / 15.43 / 21.71 | 6.69 / 7.81 / 7.89 | — | — | 54 → 0 |
| Document, same company, 8 | 8.46 / 64.49 / 105.79 | 6.96 / 8.58 / 11.96 | — | — | 499 → 0 |
| Mixed, different company, 4 | 8.58 / 11.31 / 19.97 | 8.43 / 12.12 / 23.50 | 19.83 / 23.91 / 26.90 | 24.00 / 27.41 / 30.49 | 0 → 0 |
| Mixed, different company, 8 | 11.11 / 16.90 / 18.96 | 10.43 / 17.39 / 25.78 | 22.52 / 40.76 / 47.88 | 26.61 / 31.25 / 34.85 | 0 → 2 |
| Mixed, same company, 4 | 27.19 / 52.79 / 60.87 | 9.81 / 12.92 / 14.80 | 20.26 / 36.26 / 60.45 | 24.94 / 29.18 / 36.90 | 372 → 1 |
| Mixed, same company, 8 | 47.08 / 132.81 / 209.70 | 10.76 / 15.56 / 19.44 | 29.88 / 59.43 / 75.94 | 27.02 / 34.33 / 40.35 | 1736 → 1 |

The separate authority timing used 50 offered documents and one required source. The digest, retained-tool and exploration-provider checks verified the offers and required source. The remaining entry points received 16 selected dependencies. Recovery in the current design checks actor and permissions. Each step ran 30 measured transactions after four warm-ups. Values are again p50, p95 and p99 milliseconds.

| Authority step | Current | Option C |
| --- | ---: | ---: |
| Digest | 200.57 / 215.73 / 229.76 | 243.34 / 258.26 / 258.32 |
| Retained tool | 199.21 / 207.57 / 218.94 | 242.79 / 257.67 / 268.75 |
| Exploration provider | 197.80 / 207.21 / 213.03 | 239.38 / 253.36 / 265.66 |
| Prepare | 60.59 / 62.63 / 62.96 | 76.81 / 81.43 / 82.64 |
| Dispatch | 58.95 / 71.51 / 71.82 | 76.25 / 79.66 / 87.99 |
| Activation | 63.25 / 71.30 / 75.48 | 77.59 / 80.38 / 83.37 |
| Read | 64.58 / 69.53 / 71.21 | 72.38 / 78.46 / 78.97 |
| Decision | 64.12 / 67.56 / 68.32 | 77.50 / 82.49 / 83.28 |
| Recovery | 3.49 / 3.80 / 3.80 | 19.80 / 20.83 / 21.56 |

Focused current-design tests passed 20 with one PostgreSQL contention test skipped. The isolated prototype passed 18 tests and web TypeScript. Matrix receipts `be44cdd09bbd4d40` and `203cd4a5712a4262` contain all arms. An additional timing step bundled after the prototype matrix initially used epoch 0 for a newly seeded company. The authority required the initialized epoch 1. The separate checks reran with the database's epoch initialization and the normal guards. Successful step receipts are `05f10f4fce2245d1` and `0ec68674137a4b9e`. No provider calls ran in this phase.

## December 4 unattended run · Phase 4 · Northstar V2 admission

The separate Northstar workspace contains all **150 documents and 212 versions**. The historical Northstar V2 fixture database supplied bytes for all 212 locked version files. Each imported canonical body matched the corpus lock's byte length and SHA-256. The isolated demo has a distinct owner and uses the dataset's latest week, October 19, 2026, with an October 26 cutoff. Three public benchmark questions became planning topics. The normal context API accepted the two original fixed scopes on D139 and D140, 275 and 274 characters, under the target version IDs. Whole-document selection for those long required sources first hit the existing 6,000-character bound. The scope selection uses the product's supported path and the original corpus bytes.

Ten sequential reviews used the live demo's current product defaults and metered Luna profile. The documented post-tracking hold after trial 2 allowed one upstream call to settle before trial 3. Its tokens and cost are attributed to trial 2 below. Prompts, recovery bounds, admission rules and inputs remained fixed throughout.

| Run | Outcome | Stage and code | Recovery dispatched | Seconds | Relay tokens, input / output | Relay estimate | Unresolved product attempts / maximum |
| ---: | --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 | Failed | Digest · `topic_digest_failed:provider` | None | 61.6 | 24,318 / 7,377 | $0.00612030 | 3 · $0.01839591 |
| 2 | Failed | Digest · `topic_digest_failed:provider` | None | 119.8 | 42,680 / 16,379 | $0.01191147 | 3 · $0.01846100 |
| 3 | Failed | Digest · `topic_digest_failed:provider` | None | 115.2 | 42,815 / 15,324 | $0.01140566 | 3 · $0.01839330 |
| 4 | Failed | Digest · `topic_digest_failed:provider` | None | 63.3 | 18,250 / 8,650 | $0.00559974 | 1 · $0.00612550 |
| 5 | Failed | Digest · `topic_digest_failed:provider` | None | 77.4 | 24,277 / 9,439 | $0.00659694 | 4 · $0.02453320 |
| 6 | Failed | Digest · `topic_digest_failed:provider` | None | 63.9 | 18,409 / 7,394 | $0.00498377 | 2 · $0.01228900 |
| 7 | Failed | Digest · `topic_digest_failed:provider` | None | 102.9 | 36,617 / 12,703 | $0.00946591 | 3 · $0.01840332 |
| 8 | Failed | Digest · `topic_digest_failed:provider` | None | 64.6 | 18,369 / 7,346 | $0.00496126 | 1 · $0.00611671 |
| 9 | Failed | Digest · `topic_digest_failed:provider` | None | 86.6 | 30,344 / 10,489 | $0.00773512 | 3 · $0.01836120 |
| 10 | Failed | Digest · `topic_digest_failed:provider` | None | 126.2 | 42,967 / 16,531 | $0.01200996 | 3 · $0.01842400 |

**Admission was 0/10.** All ten returned 409 from digest preparation before Generation or Judge. The journal shows deadline and abort outcomes with incomplete usage. The relay handles one upstream call at a time and drops requests whose clients have disconnected while queued. This setup can contribute to deadlines, and these runs do not isolate the effect of relay queueing from provider time. They provide no measured Northstar brief quality.

Northstar relay estimates settled at **$0.08079013**. Combined with the heartbeat, the relay reports **$0.08226447** with zero unresolved or in-flight requests. The application still reports up to **$0.15950314** across 26 incomplete digest settlements. Adding those reservations gives a conservative **$0.24176761** exposure, potentially counting some overlapping relay usage twice. The focused digest and authority suites passed 16 tests, and the recovery suite passed 31. The source import and run receipts are under the isolated checkout's `test-output/dec04-live`.

## December 4 unattended run · Phase 5 · Offline brief quality

The [offline scorer](../../scripts/dev/vantage-brief-score.mjs) reads an admitted brief together with expected findings. Run `node scripts/dev/vantage-brief-score.mjs <input.json>` with a JSON object containing `brief` and `expectedFindings`. Every supported claim returns an exact excerpt from one of its cited frozen sources. The scorer validates declared hashes, checks numbers and negation, and screens for lexical overlap. It scores cited figures, facts, conflicts and recommendation rationales. Top-level display prose and advice are outside the cited-claim count. Coverage scores present as 1, partial as 0.5 and missed as 0.

The [Harborlight rubric](../../fixtures/vantage-benchmarks/brief-quality/harborlight.json) uses 14 findings from six fixture-author check cases. Each quote was verified against its named source version. The authorized local archive returned the November 23 and 30 baseline briefs and the December 7 verification brief. The separate Northstar workspace produced zero admitted briefs in Phase 4.

| Harborlight week | Automated claim support | Manual claim support | Automated coverage and counts | Manual coverage | Exact agreement, claims / findings |
| --- | ---: | ---: | --- | ---: | --- |
| Nov 23 | 1/14 (7.1%) | 13/14 (92.9%) | 71.4% · 8 present, 4 partial, 2 missed | 9/14 (64.3%) | 2/14 / 10/14 |
| Nov 30 | 1/13 (7.7%) | 13/13 (100%) | 71.4% · 8 present, 4 partial, 2 missed | 9/14 (64.3%) | 1/13 / 10/14 |
| Dec 7 | 1/13 (7.7%) | 13/13 (100%) | 67.9% · 7 present, 5 partial, 2 missed | 9/14 (64.3%) | 1/13 / 9/14 |
| **Aggregate** | **3/40 (7.5%)** | **39/40 (97.5%)** | **70.2% · 23 present, 13 partial, 6 missed** | **27/42 (64.3%)** | **4/40 (10.0%) / 29/42 (69.0%)** |

Independent manual source reads were blind to the automatic labels. All supporting manual excerpts matched their cited frozen sources exactly. The lexical check left 35 supported or uncertain paraphrases for review and flagged two additional claims that manual review could support. The November 23 dashboard claim needed interpretation. The cited label says “Weekly active pilot rate: 75% (6/8),” and the sources establish a population mismatch. The label itself leaves the unit unspecified. Phrase matching also credited partial coverage where a brief mentioned a nearby concept without stating the expected distinction.

The three most consequential omissions recurred across all three briefs.

- The old expansion proposal referred to “all eight contracted pilot organizations.” The briefs gave the current scope but omitted that superseded proposal.
- “A complete QA summary is optional for this review.” This distinction matters when deciding what must be collected before reviewing the rollout.
- Routine backups “do not demonstrate an Atlas image rollback.” The briefs omitted the distinction between database snapshot maintenance and rehearsed application rollback.

Seven scorer tests passed. The local `harborlight-quality-inputs` directory contains the authorized input snapshots, automatic results and separate manual judgments. No provider requests were made for scoring.

## December 4 unattended run · Phase 6 · User guides

The English and Chinese guides cover goals, agents, topics, required and starred sources, briefs and citations, plan changes and approval, heartbeats and questions, accepting results, carrying work forward, and failed runs. Each guide includes six screenshots. The four new Chromium captures show the actual agent status and waiting-question components in a local fixture with synthetic planning data. The earlier Context, brief, plan and result captures illustrate the surrounding workflow. [English guide](../guides/vantage-v2-user-guide.md) · [简体中文指南](../guides/vantage-v2-user-guide.zh-CN.md)

Two reading passes across the catalogue completed the broader Phase 1 wording review. They covered all 813 decoded Vantage messages and related workspace, settings and tool labels. Follow-up edits clarify carryover, task attempts, source access and citation wording. The English queue label now handles the singular. Focused UI and localization checks passed 67 tests in six suites. All 12 guide image links point to valid PNG files, and the four added images were inspected in both languages.

## December 4 unattended run · Final verification and presentation reset

Verification ran against code HEAD `6fd72d0d0c1718f4fe0d29d7f005ccebf90084a9` on local disposable fixtures. The final commit adds this report entry.

| Check | Result |
| --- | --- |
| Workspace typecheck | Passed in all 21 workspace projects with a typecheck script |
| Full ESLint with `NODE_OPTIONS=--max-old-space-size=10240` | Passed · 0 errors, 26 warnings |
| Full package tests | Passed · 18 workspace commands, 2,261 tests passed, 2 skipped |
| Full web Jest | Passed · 834 suites and 10,313 tests passed, 2 suites and 4 tests skipped |

The first package run exposed a Git line-ending mismatch in a repository fixture and a blocked synthetic-host test whose pinned address is loopback. Both passed focused reruns after correcting the local harness. A subsequent run hit an intermittent Scenario V2 completion assertion in unchanged code. The final full package pass used at most two Vitest workers to limit contention on the shared test database. The first full web run exposed two harness restrictions. The cross-process collaboration fixture needs the host's own IPv4 address on its test ports, and the configuration fixture reads the tracked `.env.example`. Both suites passed focused reruns and the full rerun after these allowances. The web rerun used Jest's `--forceExit` after assertions because the first run reported an open handle. Check logs and receipts are in the isolated checkout's `test-output/dec04-final`.

The presentation reset verified the saved snapshot checksum and source pin `60b34659ed964ca7e1976e62ca68fd42f3eba2a6`, restored a fresh local database, and restarted the presentation at `http://localhost:3393`. The authenticated verification at 03:28 UTC on December 5 found both active briefs, the November 23 approved plan with two accepted agent results, and the November 30 draft plan with six prior tasks in its ledger. The presentation meter had zero pending calls after verification.

## Morning summary

- **Plan UI.** Both languages show the originating week and keep IDs in expandable details. Potentially overlapping tasks carry a hint, and the owner can remove either draft entry. Chromium captured the plan in both languages.
- **Heartbeat.** All four wake types use the worker's claim and lease. One live Harborlight heartbeat paused for a question, resumed after the owner answered, and submitted a result on its second attempt. The status view shows the heartbeat, current task, queue and recent outcomes.
- **Authority.** Option C reduced same-company mixed-write p95 from 132.81 ms to 15.56 ms with eight writers. The 50-candidate digest check p95 rose from 215.73 ms to 258.26 ms. The current triggers stay in place because the prototype missed audience, new-head and digest-checkpoint changes.
- **Northstar.** The separate workspace ingested all 150 documents and 212 versions. Digest provider failures stopped all ten reviews before generation, for **0/10 admitted**.
- **Quality.** Three Harborlight briefs had **97.5% manually supported claims** and **64.3% manual coverage**. Automatic scoring gave **7.5% supported claims** and **70.2% coverage**. Label agreement was 10.0% for claims and 69.0% for findings. No Northstar brief was eligible to score.
- **Guides.** Both languages cover configuration through result acceptance and run recovery, with six screenshots each.
- **Open items.** Option C still needs complete source checks at the uncovered steps and verified mixed lock ordering. The Northstar digest failure still needs isolation from relay queueing. The scorer's paraphrase decisions need manual review.
- **Spend and HEAD.** The relay settled **$0.08226447** for the run. Including incomplete application reservations gives a conservative **$0.24176761** exposure against the $10 cap. The branch started at `60b34659ed964ca7e1976e62ca68fd42f3eba2a6`. The verified code HEAD is `6fd72d0d0c1718f4fe0d29d7f005ccebf90084a9`, immediately before this report-only commit.


## December 4 release audit · e93b2ad · NO-GO

**Gate verdict: FAIL (NO-GO).** The worker fences live task claims and rechecks authority before provider sends. Two requested guarantees fail on real application paths. An owner answer changes execution status in the web request, and a per-item carryover action can remove an additional hidden selection. The following findings come from the pinned source and the tests described below.

### Target and review mode

The audit covered the 46 changed paths between `60b34659ed964ca7e1976e62ca68fd42f3eba2a6` and `e93b2ad7d9e68fb82acef189bd1c7e854654f1f2`, with detailed tracing of heartbeat execution, owner questions, status, carryover, duplicate hints, and authority triggers. Git confirmed the latter SHA against `origin/vantage/port-to-main-20261123` at setup and after verification. The detached worktree was `C:\Users\junku\orca\LaunchStack\test-output\audit-e93b2ad`. Its initial and pre-report status were clean at the same SHA. The parent repository lacked the target commit locally, so Git used the existing clone as a read-only alternate object store for the worktree.

Review mode ran with a Codex GPT-6.2-Astra owner. The runtime did not expose the owner's effort setting. A separate Astra agent requested at max located source references only. Orca accepted Round 1 question `msg_f707d4d50dfd` for Auditor Claude Code. Status `msg_afa518681d49` confirmed that its signed-out provider prevented delivery to the agent. The bot workspace and the audit workspace both reported that provider state. A separate WSL CLI reported a Pro sign-in, outside the named auditor's Orca session. No Claude model or effective effort was verified. The discussion is incomplete, the bot chat has an undelivered request, and no second round ran. All findings and the verdict are the owner's. There were no reviewer amendments or disagreements to reconcile.

### Findings by severity

1. **High · The web request resumes execution state.** The authenticated question route calls `repository.answer` before sending the approval-resolution event. Its database transaction writes the answer, changes `waiting_input` to `queued`, clears the claim and attempt, and resets retry bookkeeping. A failed event send still leaves the change committed and eligible for the sweep. The owner and version checks are present. This violates the requested worker-only status boundary on the new resume path. Approval and manual owner actions also have explicit web-side workflow transitions. Model tools themselves have no generic status setter. [Question route, lines 7–31](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/app/api/vantage/planning/tasks/%5Bid%5D/question/route.ts#L7) · [Answer transaction, lines 623–652](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/repository.ts#L623)

2. **Medium · Dropping one carryover can silently deselect another.** When authority has changed, a plan read omits inaccessible selections and returns their count. The ordinary per-item button stays enabled. It builds a replacement list from the visible IDs. With visible A and hidden B selected, dropping A submits an empty list and the repository saves it. The separate “Remove inaccessible tasks” control is never needed in that path. This removes B from the draft selection. The original task rows remain in their source plans. The underlying replacement behavior predates this diff and is reused by the overlap UI. [Visibility projection, lines 341–353](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/repository.ts#L341) · [Per-item button, lines 390–417](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx#L390) · [Replacement write, lines 390–427](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/repository.ts#L390) · [Existing revoked-selection test, lines 344–375](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/__tests__/server/vantage/v2/carryover.test.ts#L344)

3. **Medium · A normal resume loses the question that gives the answer meaning.** The pause stores the model's question separately. Answering immediately clears that ciphertext. The resumed attempt starts a fresh agent conversation with the original task and the answer alone. A response such as “the second one” loses the alternatives the agent asked about. The current round-trip test covers an independently interpretable answer and rejection of an invented citation. [Pause, lines 314–329](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/execution-repository.ts#L314) · [Answer write, line 644](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/repository.ts#L644) · [Claim reconstruction, lines 259–270](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/execution-repository.ts#L259) · [Resumed prompt, lines 215–231](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/execute.ts#L215)

4. **Medium · Ineligible queued work can wake its agent indefinitely.** The schedule selects distinct identities from approved, queued rows with a null reason. The query omits current persona eligibility, source readability and retry time. A deselected persona fails the worker's identity check. A revoked source can yield an empty list. Neither outcome changes the queued candidate, so the next five-minute tick selects it again. The sweep's denied-work cooldown updates a timestamp the heartbeat schedule ignores. These wakes make no model call and are limited to the cron cadence, but can repeat for the lifetime of the row. [Schedule query, lines 123–138](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/heartbeat-repository.ts#L123) · [Worker and cron, lines 127–158](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/worker.ts#L127) · [Sweep cooldown, lines 172–192](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/execution-repository.ts#L172)

5. **Medium · Refused attempts can exceed the three-task cap on acquired executions.** A claim refused after a change of authority can mark a still-matching queued task blocked and increment its persisted attempt count, then return null. The worker reports “skipped” and the heartbeat does not count it. If authority changes after a list of several tasks is captured, one wake can record more than three refusals. A direct check of the actual heartbeat with eight skipped IDs visited all eight and returned `processed: 0`. The PostgreSQL claim-refusal test separately verified the blocked write and increment. The full eight-row interleaving was not reproduced in PostgreSQL. [Refusal transaction, lines 273–311](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/execution-repository.ts#L273) · [Worker skip, lines 20–26](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/worker.ts#L20) · [Cap, lines 13–21](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/heartbeat.ts#L13)

6. **Medium · Web tests leave PostgreSQL connections open.** A diagnostic Jest reporter recorded referenced Node resources after assertions. At both two and fifteen seconds, **30 TCP sockets to the scratch PostgreSQL port and 30 connection-lifetime timers** remained. Their stacks reached postgres.js 3.4.7 `connection.js:345` for the socket and `connection.js:362,1034` for `lifeTimer.start()` and `setTimeout`. The timers had lifetimes of roughly 31–59 minutes. In isolation, all seven tests in `ai-allowance.integration.test.ts` passed and **five sockets and five timers** survived fifteen seconds. The suite deletes its fixture rows but leaves the application pool open. The lazy web DB proxy obtains the engine pool, whose store implementation exposes `close()`. The measured handles were database resources. This lifecycle issue and the representative suite predate the diff. [Pool creation and disposal, lines 38–44](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/packages/store/src/db/index.ts#L38) · [Web DB proxy, lines 18–25](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/db/index.ts#L18) · [Suite teardown, lines 153–159](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/__tests__/server/ai-allowance.integration.test.ts#L153)

7. **Low · The status view can misstate recency and concurrency.** “Recent outcomes” sorts by the plan's week and then task UUID. A task from an older week that finishes today can fall outside the ten displayed entries. The current-task field returns one live row even though a per-task job and a heartbeat can hold separate tasks for the same persona at once. The displayed queue also includes queued retry rows the heartbeat list excludes. This affects the owner's view of work in progress. [Status projection, lines 162–183](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/heartbeat-repository.ts#L162) · [Separate job concurrency limits, lines 94–125](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/worker.ts#L94)

### Checks that held

- **Identity and checkout.** The worker reloads membership, document capabilities, Beta, owner settings and persona eligibility. The assignment query scopes tasks to company, owner, persona and current plan approval. It sorts by priority, plan week and task ID. Checkout checks the expected identity both before and after the row lock. Concurrent heartbeat and task deliveries share the queued-to-running update and the claim token/attempt fence. Manual Run refuses a live lease. The PostgreSQL race produced one live attempt, and expired-lease recovery rejected the old commit. The race test exercises the common repository operation. The four Inngest transports were traced separately. [Identity and queue](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/heartbeat-repository.ts#L28) · [Claim](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/execution-repository.ts#L205) · [Concurrency test](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/__tests__/server/vantage/v2/sweep.postgres.test.ts#L207)
- **Four wake paths and empty queues.** Approval and reassignment send assignment events. A reassignment invalidates its plan approval, so the changed task needs fresh approval before checkout. Per-agent manual invoke, periodic schedule and owner-answer resolution are wired to the worker. An empty ready list makes zero model calls. The per-task Run operation remains available. [Assignment and task wakes](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/service.ts#L45) · [Worker registration](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/worker/src/inngest.ts#L53) · [Empty-queue check](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/__tests__/server/vantage/v2/heartbeat.test.ts#L36)
- **Authority and input.** Each model turn checks the live claim. Each provider attempt, including a resumed turn, checks authority before reserving a receipt, inside the reservation transaction, and again before sending. The answer endpoint resolves the authenticated owner and checks task version, plan approval, waiting status and assignee. Limits are one question per task, 500 characters per question and 2,000 per answer. The resumed answer is labeled untrusted and non-citable. Citation IDs come from the frozen registry. Reference validation checks IDs and does not establish semantic support for every model statement. [Provider guard](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/execute.ts#L134) · [Journal](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/model-journal.ts#L38) · [Answer and bounds](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/repository.ts#L623)
- **Physical deletion and transfer.** The new overlap heuristic produces display hints. Deleting a proposed task uses the clicked task ID with its version and an owner-scoped plan lookup. Carryover removal edits a draft selection. Only approval transfers a physical task, with the selected ID, source plan, task version, destination plan hash and access checks. Finding 2 concerns additional draft deselection. [UI actions](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx#L439) · [Scoped mutation](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/repository.ts#L291) · [Transfer guard](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/src/server/vantage/v2/repository.ts#L533)
- **Authority triggers.** Both the original trigger migration and the later batched chunk-insert migration match the base byte-for-byte. The V1 authority check, weekly review repository and V2 authority adapter also match. The sole added SQL migration changes heartbeat and question storage. The migrated scratch database had all 17 enabled ordinary epoch triggers plus the separate statement-level chunk-insert trigger. PostgreSQL tests verified epoch increments, rollback, moves, deletes and contention. Option C is absent from this SHA. [Original triggers](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/drizzle/20261123171354_vantage_topic_first.sql#L156) · [Batched inserts](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/drizzle/20261129075212_vantage_authority_batch_context_inserts.sql#L16) · [New migration](https://github.com/Deodat-Lawson/LaunchStack/blob/e93b2ad7d9e68fb82acef189bd1c7e854654f1f2/apps/web/drizzle/20261204010000_vantage_agent_heartbeat_questions.sql)

### Verification at the audited SHA

| Check | Fresh result |
| --- | --- |
| Typecheck | Passed in all 21 workspaces with a typecheck script |
| Full lint, `NODE_OPTIONS=--max-old-space-size=10240` | 0 errors and 26 warnings |
| Full package commands | 18 commands passed, 2,261 tests passed and 2 skipped |
| Full web discovery on Windows | 836 suites discovered, 827 passed, 7 failed their fixture precondition and 2 skipped. Of 10,317 tests, 10,263 passed, 50 failed and 4 skipped |
| Same seven suites, correct isolated port | All 7 suites and all 57 tests passed, including the seven assertions that had already passed on Windows |
| Unique web results across the two runs | **834 suites and 10,313 tests passed**, 2 suites and 4 tests skipped. The full Windows invocation exited 1 |
| Offline brief scorer | 7 tests passed |
| Open-handle reproduction | Full suite and isolated passing suite, both observed through teardown |

Tests used a fresh RAM-backed PostgreSQL instance. The seven suites require the literal fixture URL on port 55439. A private Linux network namespace supplied that endpoint to the same scratch cluster while preserving their checks. The reporter ended the web process after measuring retained handles for fifteen seconds. No live business database, paid model call or new live heartbeat was used. The older live and benchmark results above remain historical evidence. The audit includes no implementation changes, commit or push.

Cleanup verified. The detached worktree, its Git registration and the memory-backed audit database were removed. This report was saved under the supplied parent repository path. That checkout lacked the report, so the saved file includes the pinned report in full followed by this audit.

## December 5 follow-up to the e93b2ad audit

The starting commit matched the remote branch at `e93b2ad7d9e68fb82acef189bd1c7e854654f1f2`. The implementation commit is `7b3a19b6d7ccef8cbee22d9e5912b070e314e9ac`. The document authority triggers and the frozen-source authority checks are unchanged.

| Audit finding | Fix and verification |
| --- | --- |
| High · Owner answer transition | An authenticated owner may approve, accept, request rework, cancel or answer in a web request. The worker owns checkout, execution, model-driven transitions and receipts. For an answer, one guarded SQL update saves the ciphertext, changes the waiting task to queued, resets automatic retries and sets dispatch due immediately. That row stages the durable wake. The immediate event follows commit. A PostgreSQL test omits the event, runs the sweep twice and verifies one resumed claim with the original pair. [Answer transaction](../../apps/web/src/server/vantage/v2/repository.ts) · [Lost-wake test](../../apps/web/__tests__/server/vantage/v2/sweep.postgres.test.ts) |
| Medium · Hidden carryover deselection | The per-item control sends the chosen ID, desired selection and expected version. The server checks source access under the plan lock, preserves unrelated snapshots and returns only visible selections. The older list API preserves hidden selections too. The explicit bulk action can still clear inaccessible selections. Regression tests drop a visible carryover, submit a legacy list and remove a proposed duplicate, then restore access and check the hidden snapshot. [Repository regressions](../../apps/web/__tests__/server/vantage/v2/carryover.test.ts) · [Plan UI tests](../../apps/web/__tests__/components/vantage-v2-plan.test.tsx) |
| Medium · Missing question on resume | Checkout reconstructs the encrypted question and answer for the same owner, task and persona. The model receives the pair labeled untrusted and non-citable. The limits remain one question, 500 characters for the question and 2,000 for the answer. The resumed tool set omits the question tool, and invented refs are rejected. Older queued answers whose question was already erased retain an explicit missing question. [Worker test](../../apps/web/__tests__/server/vantage/v2/execute.test.ts) · [Claim tests](../../apps/web/__tests__/server/vantage/v2/execution-repository.test.ts) |
| Medium · Repeated scheduled wakes | Scheduling requires a due, queued task with current plan approval, an eligible selected persona and valid decision authority for the plan and any originating brief. Tests cover consecutive ticks with blocked, waiting and delayed tasks, deselected or archived personas and expired source grants. [Schedule tests](../../apps/web/__tests__/server/vantage/v2/heartbeat-repository.test.ts) |
| Medium · Unbounded claim refusals | Acquisitions and recorded refusals share three slots per heartbeat. A fenced refusal and its reason are persisted together. A competing worker that already acquired the task consumes no slot in the losing wake. When access was revoked after eight tasks were listed, the worker recorded three reasoned receipts, left five queued and made zero model calls. [PostgreSQL regression](../../apps/web/__tests__/server/vantage/v2/claim-refusal.postgres.test.ts) |
| Medium · Jest sockets, timers and fixture ports | The Jest runner registers real PostgreSQL pools per suite and closes them after the suite's teardown hooks. CI no longer forces Jest to exit. PostgreSQL and collaboration fixtures use assigned ports. The database guards check the published loopback endpoint and fixture name. The collaboration harness cancels its shutdown timer when the child exits. A targeted four-suite PostgreSQL run passed 31 tests with open-handle detection and exited naturally. [Jest runner](../../apps/web/jest.runner.mjs) · [Fixture launcher](../../scripts/dev/with-vantage-test-postgres.mjs) |
| Low · Agent status ordering and concurrency | A database trigger timestamps outcome transitions and clears the timestamp on requeue. The latest ten visible outcomes sort by completion time across plan weeks. Historical rows with unknown times sort last, with task ID breaking ties. The UI shows all live tasks and the queue includes only ready work. [Migration](../../apps/web/drizzle/20261206000019_vantage_task_outcomes_and_claim_refusals.sql) · [Status tests](../../apps/web/__tests__/server/vantage/v2/heartbeat-repository.test.ts) |

### Verification and live result

The presentation was running on port 3393 during verification. The suites used separate disposable PostgreSQL databases on dynamically assigned loopback ports. The production code tested was `7b3a19b6d7ccef8cbee22d9e5912b070e314e9ac`. Commit `9d33edf2b384f43e515de3936b65f73f0002172e` records the Jest type declarations, comments and TypeScript project inclusion used for the passing static checks.

| Check | Result |
| --- | --- |
| Workspace typecheck | Passed, 21 workspace projects in scope. |
| Repository lint | Passed with `NODE_OPTIONS=--max-old-space-size=10240`, zero errors and 26 warnings. |
| Full package suites | 18 workspace commands exited zero. 2,262 tests passed and one platform-conditional symlink test skipped. |
| Full web Jest | 835 suites and 10,335 tests passed. Two suites and four tests skipped. The process returned zero on its own after 726 seconds of Jest time, with no open-handle warning or forced exit. |

Two package runs with parallel test files reproduced the previously reported Scenario worker-convergence assertion. In an independent six-database diagnostic, one of three workers exhausted its 60 polls in two samples, including one isolated run. Both runs finished with all nine units committed, all nine holds settled, six calls and six debits. The full passing package run used one Vitest file worker on a fresh RAM-backed PostgreSQL fixture after web and lint finished. The three workers inside the test, the assertion and its polling limit were unchanged. The intermittent test failure remains reproducible. [Scenario assertion](../../pipelines/src/scenarios/v2/store.integration.test.ts#L315)

**Live heartbeat.** In a restored Harborlight clone, approval woke one task. It went through `queued → running → waiting_input → queued → running → submitted`. The owner answered through the authenticated UI endpoint. Attempt two submitted a structured result. On all three resumed sends, a digest of the question and answer in the untrusted, non-citable prompt context matched the exact pair from the owner interaction. The single round trip used five provider calls, 13,221 input tokens and 834 output tokens. Estimated cost was **$0.00142023**, with zero unresolved calls. The relay's cumulative estimate including the earlier run was **$0.08368470**. Including the earlier incomplete application reservations gives a conservative exposure of **$0.24318784** against the $10 cap.

**Presentation reset.** The reset verified the baseline dump checksum and restored it to `vantage_demo_reset_20261205175858`. Authenticated readback at 17:59:50 UTC on December 5 confirmed the November 23 approved plan with two accepted agent results and the November 30 draft with six prior tasks. The presentation is running on its original baseline pin `60b34659ed96`, with zero pending calls. The separate live clone and both verification database services were stopped.

**GO for the six requested fixes.** The verified code and test-tooling HEAD is `9d33edf2b384f43e515de3936b65f73f0002172e`. The following commit records this report. Verification receipts are in the implementation checkout under `test-output/audit-fixes-final`, `test-output/audit-fixes-package-serial` and `test-output/audit-fixes-live`.

## December 5 follow-up

The follow-up began on `vantage/port-to-main-20261123` at `e93b2ad7d9e68fb82acef189bd1c7e854654f1f2`. The remote branch tip matched that SHA. The follow-up checkout is `C:/Users/junku/orca/LaunchStack/test-output/vantage-dec05-followup`.

### Digest failure diagnosis

All ten saved Northstar runs returned HTTP 409 with `topic_digest_failed:provider` after 61.578 to 126.167 seconds. The application journal has 65 digest attempts, including 39 successes, 14 deadline outcomes, and 12 aborted outcomes. The 26 non-successful attempts elapsed approximately 59.0 to 59.6 seconds, consistent with the 60-second request ceiling. The relay recorded 49 upstream HTTP 200 settlements, with a send-to-body-complete latency of 6.489 to 28.432 seconds and a median of 19.183 seconds. The prewarm could submit six requests concurrently while the relay sent one at a time. Queue wait plus provider response time best explains the pattern. The historical relay lacks enqueue timestamps and a cross-layer attempt ID, so exact per-attempt queue delay cannot be recovered.

The previous five-minute clock started at API entry and the digest deadline was clipped to it. Preparation therefore counted against the five minutes. These ten runs ended before both the 180-second digest-stage limit and the 300-second run limit.

The follow-up checks the existing version-and-content-hash cache first. It reports the count of cache misses to the owner and gives digest preparation a separate ten-minute limit after a 30-second context collection limit. Exploration starts the five-minute review clock. The indexed-document wake and scheduled backfill use the same cache and database leases as on-demand preparation. Digest generation uses at most two concurrent attempts per batch. Each exact version and hash gets at most three background attempts. A later explicit review can start another bounded cycle after a cooldown.

The isolated Northstar clone matched all 212 source hashes and byte lengths across 150 documents. It started with 39 cached digests and six restricted versions excluded. The backfill added **nine** ready digests and held after **232.912 seconds**, leaving **158 eligible versions** outstanding. Nine measured requests used 55,699 input and 20,498 output tokens and settled an estimated **$0.01581890**. A tenth request spent 24.972 seconds in the relay queue and hit its 180-second upstream timeout without an HTTP status or usage receipt. The meter retained that request as unresolved and held further paid admissions under the run's $10 post-tracking rules. The isolated app and relay stopped after the queue and in-flight counts reached zero. The ledger remains available under `test-output/dec05/live`.

The ten planned Northstar reviews launched **0/10**. Their admission rate, durations, costs, and quality scores are therefore unavailable. The previous run's 0/10 admission rate remains the historical baseline. The separate PostgreSQL lease smoke passed six checks, including concurrent first claim, retry cap, expired-token fencing, and reopening on an explicit review after cooldown.

### Option C

New frozen snapshots retain audience and head identity separately from the cited version. Batched authority checks compare the document, canonical hash, audience, current head and latest version. Focused checks also reject edits after the digest checkpoint. All 52 tests in the five focused suites passed.

Both PostgreSQL contention matrices completed all 48 arms. On the same-company mixed workload with eight writers, candidate writer p95 was **25.15 ms**, compared with **189.74 ms** with the company epoch triggers. Observed waits fell from **1,777 to 0** and reader p95 fell from **129.74 ms to 48.93 ms**. For the 50-candidate step benchmark, p95 changed from 20.82 to 17.07 ms for digest, from 15.59 to 17.09 ms for retained tools, and from 15.76 to 16.14 ms for provider checks. Full matrices and checks are in `test-output/dec05/phase2-benchmark-summary.md`.

The company epoch triggers stay installed. A regression showed that old snapshots lack enough captured head and audience state to detect those changes after trigger removal. The candidate's write measurements do not restore that guarantee for already-frozen reviews.

### Semantic scorer

The scorer assesses all factual clauses against the claim's own hash-verified cited excerpts. It accepts supported paraphrases and verifies each returned quote verbatim against its cited excerpt. Coverage compares expected findings with report passages and credits partial coverage at one-half.

Three blinded Codex reviewers supplied semantic judgments through the scorer's offline adapter. The scorer validated and locked the verdicts before comparison with the prior hand-checked labels. Claim agreement was **39/40 (97.5%)**, above the 80% calibration threshold. Finding-label agreement was **38/42 (90.5%)**. This measures the blinded offline reviewer path. The configured Azure judge calibration remains held with the other paid work.

| Harborlight brief | Supported claims | Present / partial / missed findings | Weighted coverage |
| --- | ---: | ---: | ---: |
| November 23 | 13/14 (92.9%) | 8 / 2 / 4 | 64.3% |
| November 30 | 12/13 (92.3%) | 8 / 1 / 5 | 60.7% |
| December 7 | 13/13 (100%) | 8 / 1 / 5 | 60.7% |

The recurring omissions were negative evidence about routine backups, recruiting records and customer reports, the superseded expansion scope, and the optional QA packet. The briefs described the outstanding security approval while omitting the SEC-88 reference. The disagreement on November 30 concerned whether the cited Finance rule governed publication of raw counts or computation of a comparable account rate. The exact-quote verdicts and frozen-input hashes are in `test-output/quality-semantics/calibration.json`.

### Jest teardown

Ten seconds after the diagnostic run finished its assertions, it still had 30 referenced PostgreSQL sockets and 30 `postgres.js` connection-lifetime timers. Several suites discarded the close method while retaining the connection pool. A middleware unit test also opened a raw PostgreSQL pool when the disposable database environment was present. The affected fixtures now close the pools they own. The middleware test explicitly simulates the unavailable database it exercises. A focused rerun of the 11 attributed suites passed 88 tests and exited naturally with zero resources retained.

### Presentation reset

The presentation reset used the verified two-week snapshot and pinned presentation source `60b34659ed964ca7e1976e62ca68fd42f3eba2a6`. The restored demo is at `http://localhost:3393`. The authenticated verification found the November 23 approved plan with two accepted agent results and the November 30 draft with six prior tasks. The presentation meter showed zero pending calls.

### Verification

| Check | Result |
| --- | --- |
| Workspace typecheck | Passed in 21 projects |
| Full ESLint with `NODE_OPTIONS=--max-old-space-size=10240` | Passed, 0 errors and 26 warnings |
| Full package tests | 18 workspace commands, 2,261 passed and 2 skipped |
| Full web Jest | 835 suites and 10,321 tests passed, 2 suites and 4 tests skipped. Exit code 0 after 682.566 seconds |
| Standalone scorer tests | 16 passed |

An earlier two-worker package run hit the unchanged Scenario V2 competing-workers assertion in `store.integration.test.ts:330`. The final single-worker run passed all 18 workspace commands. Test and migration receipts are under `test-output/dec05`.

The full web run used ordinary Jest teardown and exited without an open-handle warning. CI now runs the web suites without `--forceExit`. The disposable test and experiment databases were stopped with their data and receipts retained. The presentation demo remained available.

### Phase summary

- **Digests.** Indexed versions can prewarm the digest cache. Review-time preparation has its own progress and deadline. The unknown tenth provider request held paid work with 158 eligible versions outstanding, so the 10 planned Northstar reviews remain unrun.
- **Option C.** Batched authority checks and the three source guards passed. The benchmark removed the observed mixed-write waits, and legacy snapshot coverage requires retaining the company epoch triggers.
- **Scorer.** Blinded offline calibration reached 97.5% claim-label agreement with exact evidence. Azure calibration and Northstar scoring remain held.
- **Jest.** Test-owned PostgreSQL connections now close, and the full web suite exits naturally.
- **HEAD.** `vantage/port-to-main-20261123` remains at verified origin pin `e93b2ad7d9e68fb82acef189bd1c7e854654f1f2`. The tested implementation and this report are local working-tree changes.

## December 5 integration and final verification

### Integration

The follow-up branch first published `4478da5aadd69726569a20e02235ce6432d71c32` on top of the pinned `e93b2ad7d9e68fb82acef189bd1c7e854654f1f2`. The shared branch advanced to `4e4f58b664cb7b41dcfe1359737007d085186efe`. The merge at `c0321d37f1e6b1b6a6393ec4d3c5c9dea9af0bf6` preserved both report sections and both original SQL migrations. The Drizzle journal orders digest work before task outcomes and claim refusals, with the corresponding snapshot ancestry. Typecheck passed in 21 projects, affected web passed 29 suites and 224 tests, and pipeline action integrity passed its one test. Both branch refs were verified at the merge after the shared fast-forward push.

### Spending rule and historical digest failures

Each unresolved physical provider request stays charged at its reserved maximum. The relay records a reservation durably before transport and admits a request only when settled plus reserved plus the proposed reservation is at most $10. Product journal uncertainty remains separate from physical relay accounting. The earlier digest request `357ee6ef-eb5a-45dc-b94a-3a6bbc17e8e3` ended after 180 seconds without usage. Its $0.10315360 reserve and $0.01581890 in settled calls gave $0.11897250 opening exposure. The unknown request did not hold the resumed run.

All ten original reviews failed during digest preparation. The journal recorded 14 deadlines and 12 aborts. Those attempts clustered at 59.0 to 59.6 seconds, consistent with the 60-second request ceiling. Successful relay responses took a median 19.183 seconds upstream. The old application offered up to six calls concurrently to a one-at-a-time relay. Queueing and provider time together best explain the deadline pattern. Historical receipts lack the timestamps and shared attempt IDs to allocate delay between those layers. The prior five-minute timer did include digest preparation. All ten failures occurred before it expired.

The index-completion event wakes background preparation, and a scheduled scan handles existing versions and changed canonical content. Cache entries and leases use the version and canonical content hash. Background batches run at most two generations in parallel, with up to three attempts for an eligible hash. A review displays how many documents it is preparing and gives missing digests their own ten-minute limit after bounded context gathering. The durable five-minute review window is anchored to the exploration claim after preparation. The repository uses that same window for recovery and admission. A PostgreSQL regression ages reservation time by 301 seconds, then verifies that recovery and admission can succeed within a newly started review window. [Background digest worker](../../apps/web/src/server/vantage/document-digest-worker.ts)

### Northstar backfill and admission

The resumed serial backfill used the simulated 150-document, 212-version corpus at `c0321d37`. The cache grew from 48 to 206 verified eligible versions in 51 minutes 36 seconds. Six restricted versions were excluded. One failed attempt recovered within the retry limit, leaving zero exhausted versions. The relay measured all 159 sends and $0.28147778 in settled usage. Upstream p50 was 19.149 seconds and the longest observed relay wait was 1 ms.

Eight of ten reviews were admitted, compared with zero of ten before the backfill. All ten started with ready digests, made zero digest provider calls, and recorded no preparation progress events. The only terminal failures were in generation. Eighty physical sends settled $0.12152495, with no new unresolved usage. The median review took 79.948 seconds and the full batch took 849.053 seconds.

| Trial | Result | Duration, s | Sends | Estimated cost, USD |
| --- | --- | ---: | ---: | ---: |
| 1 | Admitted | 76.099 | 7 | 0.01220955 |
| 2 | Admitted | 61.690 | 7 | 0.00860929 |
| 3 | Admitted after citation compaction | 83.409 | 7 | 0.01354623 |
| 4 | Generation truncated | 121.163 | 6 | 0.01313736 |
| 5 | Generation schema invalid | 94.206 | 7 | 0.01216109 |
| 6 | Admitted | 76.486 | 10 | 0.01252029 |
| 7 | Admitted after Judge feedback | 96.715 | 10 | 0.01602141 |
| 8 | Admitted | 64.147 | 8 | 0.01168860 |
| 9 | Admitted | 60.603 | 6 | 0.00959417 |
| 10 | Admitted after numeric-derivation repair | 97.812 | 12 | 0.01203696 |

Trial 4 reached the 8,000-token generation limit twice. Trial 5 exceeded schema field limits and both compaction attempts failed. Neither reached Judge. In the admitted trials, recovery also repaired an invalid citation, a missing critical expectation and metric coverage, and an invalid numeric derivation. Run receipts, hashes and settled usage are in `test-output/dec05/live`. At the end of Northstar, the meter held $0.41882163 settled plus the earlier $0.10315360 unresolved maximum, for $0.52197523 in exposure.

### Option C

The additive migration removes the four company-epoch triggers for document, version and context-chunk mutations. It seeds a revision row per document and updates that row in the source write transaction. Permission, membership and configuration fencing stays active. The first advisory-lock candidate could admit a document read after a writer committed because a transaction had already taken its snapshot. The versioned row lock raises `40001` in that case under both SERIALIZABLE and REPEATABLE READ. Current-source checks lock source rows in document order and batch audience, head, cutoff and canonical hashes. Exploration rechecks the pinned offers and fixed dependencies when it claims the run after digest preparation. [Migration](../../apps/web/drizzle/20261206000020_vantage_document_authority_fence.sql) · [PostgreSQL regression](../../apps/web/__tests__/server/vantage-source-fence-snapshot.postgres.test.ts)

A snapshot that lacks the required per-source identity cannot be activated or returned as current. The brief and plan show regeneration guidance. The prior pointer remains usable as the expected active ID when generating a replacement. Older snapshots become non-activatable for the merge discussion.

Both contention runs completed 48 arms. With eight writers and four readers in the same-company mixed workload, writer p95 fell from 123.03 ms to 17.24 ms and reader p95 fell from 58.89 ms to 29.85 ms. The baseline sampled 1,671 lock waits. The final run saw one 0.215 ms sample with no surviving blocker identity. The earlier Option C candidate saw zero. The ten PostgreSQL application-schema checks passed, including the audience change, new head and post-digest edit, permission revocation and stale-snapshot cases. The application-schema harness uses a synthetic actor with the production Beta-row guard and makes zero model calls.

| Authority step | Company epoch p95, ms | Option C p95, ms |
| --- | ---: | ---: |
| Digest | 12.660 | 11.285 |
| Retained tool | 13.046 | 11.305 |
| Exploration provider | 14.304 | 11.226 |
| Prepare | 69.255 | 69.550 |
| Dispatch | 67.669 | 72.954 |
| Activation | 67.820 | 70.601 |
| Read | 67.876 | 70.850 |
| Decision | 72.675 | 71.994 |
| Recovery | 3.737 | 7.014 |

The step comparison used 50 offered documents, 30 measured transactions and four warm-ups. Raw baseline receipts are in `test-output/dec05-authority/0dcdd4d0c60642cf` and `c2a32f952ef44984`. The final runs at `eadab00` are in `test-output/dec05-authority-final/d8301a687cc04163` and `2030445d2b9a46ac`.

### Azure scorer calibration and Northstar quality

The scorer judges each claim against its own cited excerpts, allowing paraphrase. It resolves the judge's selected labels to the canonical refs and exact quotes in the score. The first Azure run produced an ellipsized quote. The second returned indices outside their source's excerpt list. Both failed validation and remain in the receipts, with $0.00257180 settled across them. The final prompt shows explicit labels next to each excerpt. Exact proof validation and numeric and negation checks remain enforced. All 23 scorer tests passed. [Scorer](../../scripts/dev/vantage-brief-score.mjs)

The labeled Azure calibration reached **32/40 (80%)** claim-label agreement with the three hand-checked Harborlight briefs. Finding-label agreement was **34/42 (80.95%)**. Eighteen requests settled $0.01173400. Coverage weights a complete finding as one and a partial finding as one half.

| Harborlight brief | Claim labels agreed | Supported claims | Present / partial / missed | Weighted coverage |
| --- | ---: | ---: | ---: | ---: |
| November 23 | 10/14 | 11/14 (78.57%) | 9 / 1 / 4 | 67.86% |
| November 30 | 10/13 | 10/13 (76.92%) | 9 / 3 / 2 | 75.00% |
| December 7 | 12/13 | 12/13 (92.31%) | 8 / 4 / 2 | 71.43% |

The eight admitted Northstar briefs were scored with the same prompt, scorer and model fingerprints. All 37 requests completed with usage, for $0.02344590. Replaying the saved responses reproduced the scores and validated 272 cited claim spans.

| Northstar brief | Supported claims | Present / partial / missed | Weighted coverage |
| --- | ---: | ---: | ---: |
| 1 | 8/16 (50.00%) | 0 / 2 / 3 | 20% |
| 2 | 7/14 (50.00%) | 0 / 2 / 3 | 20% |
| 3 | 8/17 (47.06%) | 0 / 3 / 2 | 30% |
| 6 | 7/16 (43.75%) | 0 / 3 / 2 | 30% |
| 7 | 3/15 (20.00%) | 0 / 4 / 1 | 40% |
| 8 | 8/15 (53.33%) | 0 / 5 / 0 | 50% |
| 9 | 7/16 (43.75%) | 0 / 1 / 4 | 10% |
| 10 | 9/16 (56.25%) | 0 / 3 / 2 | 30% |

Overall support was **57/125 (45.6%)**, with 17 claims needing review. Missing numeric values in selected proof excerpts accounted for 47 of the 51 unsupported verdicts. Weighted coverage was **28.75%**, with 23 partial and 17 missed findings out of 40 opportunities. The most frequent misses were timing and roster scope (5), the effective customer promise and its scope or timing (4), recovery and independent operational prerequisites (4), technical acceptance versus commercial permission (3), and permit window, value scope or dependency (1).

The coverage rubric preserves five findings from the original October 5 cases. The admitted reviews were for October 19. The earlier roster and permit windows had expired by then, so this comparison measures recovery of pinned historical facts. Score files, exact quotes, failed attempts and the rubric stay under `test-output/dec05/live`.

### Final live heartbeat and spend

The isolated Harborlight clone generated a fresh brief on `eadab00` and approved a draft with one persona assignment. The real worker recorded `queued → running → waiting_input → queued → running → submitted`. The authenticated owner answered through the question endpoint. Attempt two submitted a structured result, and the agent status showed a heartbeat with an empty queue. All three resumed sends carried the exact question and answer in the untrusted, non-citable context. The question tool was available on the initial attempt and absent from the resumed sends.

The heartbeat and its setup used 21 provider calls and settled $0.02277040, including five task-execution calls at $0.00158034. The round trip created no new unresolved requests. The experiment app, worker, relay and retained simulated database were stopped after the meter drained. The receipt is in `test-output/dec05/heartbeat/result.json`.

The final durable ledger reconciled **$0.47934373 settled** and **$0.10315360 reserved** for the one earlier unknown digest request, for **$0.58249733 total exposure** against the $10 cap. It recorded zero budget refusals and no ledger fault. These amounts use locally tracked token usage and reservation bounds.

The ledger contains 328 physical sends, with usage receipts for 327.

### Final verification

All suites ran against the clean code commit `eadab00f683f83760e9c37496f7c1a695088751f`. The presentation demo returned HTTP 200 in all 56 before, during and after probes.

| Check | Result |
| --- | --- |
| Typecheck | 21 projects passed |
| Full lint with `NODE_OPTIONS=--max-old-space-size=10240` | 0 errors, 26 warnings |
| Full package suites | 18 commands passed, 2,262 tests passed, 1 skipped |
| Full web suites | 837 suites and 10,357 tests passed, 2 suites and 4 tests skipped |
| Scorer tests | 23 passed |

The web suite exited with code 0 after 623.397 seconds without forced exit or an open-handle warning. The original leak was 30 referenced PostgreSQL connections and the 30 `postgres.js` connection-lifetime timers they owned. Explicit fixture teardown and the Jest runner close the remaining test-owned pools. The final offline fixtures were stopped after verification. Receipts are in `test-output/dec05/final-eadab00*`.

### Presentation reset

The two-week baseline was restored from the checksum-verified seed at `60b34659ed964ca7e1976e62ca68fd42f3eba2a6` using `vantage_demo_reset_20261205194813`. The authenticated check at `2026-12-05T19:49:03.033Z` found the November 23 approved plan with two accepted results and the November 30 draft with six prior tasks. The demo is running at `http://localhost:3393` and its meter had zero pending requests.

### Step summary

- **Integration.** Both lines of work merged and the shared branch initially fast-forwarded to `c0321d37` after the affected checks passed.
- **Spend.** $0.47934373 settled and $0.10315360 reserved, for $0.58249733 total exposure.
- **Digests and Northstar.** The backfill reached 206 ready eligible versions. Eight of ten reviews were admitted and all ten used cached digests.
- **Option C.** The direct batched checks passed the PostgreSQL gates and the source-write company-epoch triggers were removed. Older incomplete snapshots require regeneration.
- **Scorer.** Azure agreed on 32/40 Harborlight claim labels. Northstar scored 45.6% support and 28.75% weighted coverage of the historical rubric.
- **Final verification.** Typecheck, lint and both full suites passed. Jest exited naturally, one question round trip submitted on attempt two, and the presentation baseline was restored.
- **Verified code HEAD.** `eadab00f683f83760e9c37496f7c1a695088751f`. This report adds only verification results to that commit.

## Relevance-first candidate loading · December 5 follow-up

The exact-version digest ranking in `757ff1938d92139e7b545804aed846c21c495d94` offered all five historical sources in all ten Northstar reviews. Four briefs were admitted, with 92.31% automated claim support and 70% historical coverage. The prior run admitted eight with 81.6% support and 28.75% coverage. Manual coverage on the first and last admissions was 40% and 70%. Harborlight admitted four of five against its earlier ten of ten. Incremental review and scoring spend settled at $0.19617350, with zero unresolved requests. [Full retrieval, admission and quality results](vantage-retrieval-funnel-20261205.md#relevance-first-loading-and-live-comparison)


## Release audit of `1e09a587` · NO-GO

The source preview still relies on an epoch that document writes no longer advance. Background digest dispatch can also authorize against an out-of-date folder. Separately, the migration path and the CI reconstruction install different triggers. These are release blockers even with passing application tests.

**Target.** At setup, the remote branch `origin/vantage/port-to-main-20261123` advertised `1e09a587f2cda12c40c69af58095d1bc6ee5fd01` by `git ls-remote`. From `C:\Users\junku\orca\LaunchStack`, the audit used `git worktree add --detach test-output\audit-1e09a587 1e09a587`. The checkout was clean and detached. Base `60b34659ed964ca7e1976e62ca68fd42f3eba2a6` is an ancestor, with 16 commits and 122 changed files. The parent clone lacked the object, so Git read it through a process-local alternate pointing to the existing follow-up object store. All source inspection, test commands and scratch files used the audit checkout. During the audit the remote advanced first to `26c73148c41f74b79f3c61239f9b0b035977d9f7` and then to `757ff1938d92139e7b545804aed846c21c495d94`, four commits beyond the pin. The findings and test results apply to the original pin.

### Findings by severity

1. **High · The source preview can return data after a document leaves the reader’s scope.** The preview locks the company epoch, resolves the actor and checks the document’s category. Its later reads retrieve the configured document’s preview bytes and version history by ID. Those reads take no document fence. The document PATCH route writes a normalized category directly. Moving an unrestricted document into an existing folder can take the branch that writes only the document and activity record. The ACL and category rows then stay untouched, while the new triggers synchronize only on its document fence. Under the default READ COMMITTED isolation the response can combine the earlier permission decision with later document data. This applies to an already configured source and an initially authorized reader. The former document trigger made the move wait for the preview’s epoch lock. The finding comes from tracing the read and write transactions. [Preview transaction](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-evidence-inspection.ts#L147) · [Transaction isolation](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-service.ts#L80) · [Category and scope](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-evidence-inspection.ts#L179) · [Preview and version reads](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-evidence-inspection.ts#L255) · [Document update](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/api/documents/%5Bid%5D/route.ts#L133) · [Move without an ACL write](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/workspace/ownership.ts#L514) · [Replacement triggers](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/drizzle/20261205080000_vantage_document_authority_fence.sql#L32)
2. **High · Background digest generation can send text after its folder becomes restricted.** The worker executes each store query in its own short transaction. The last authorization reads the document category, then supplies that saved category to a separate folder-restriction query. A committed move can therefore precede completion of an apparently successful authorization. The worker supplies workspace-level Beta and enablement checks and allows all documents through its actor-scope callback. The store’s folder check is the control that must decide eligibility. A later authorization and hash check can discard the result after the input has reached the provider. This is a source-verified decision gap. No provider call or disclosure was exercised. [Worker transaction boundary](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/document-digest-worker.ts#L15) · [Workspace authorization](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/document-digest-worker.ts#L82) · [Category lookup and restriction query](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/packages/store/src/document-digests.ts#L121) · [Provider dispatch and post-send check](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/packages/store/src/document-digests.ts#L169)
3. **High · The migration fails two repository release gates.** When the audited migration is in the comparison range, the DDL-only change scanner matches both the initial fence-row insert and the insert in the trigger body on lines 6 and 25. The new migration has no reviewed exception. Separately, CI reconstructs TypeScript tables and installs guard DDL from a hash-pinned 20261123 file. On fresh PostgreSQL 17 databases, the migrated schema had 14 bindings to the general epoch function, three document fences, and the task-outcome trigger. The reconstructed schema had 17 general bindings, zero document fences and no task-outcome trigger. The CI-normalized schema dumps differed. The 20261129 chunk-trigger divergence predates this range. The fence and task-outcome differences are in scope. [Seed DML](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/drizzle/20261205080000_vantage_document_authority_fence.sql#L6) · [DDL gate](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/.github/workflows/CI.yml#L374) · [Physical schema gate](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/.github/workflows/CI.yml#L474) · [Guard DDL source](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/scripts/ci/vantage-guard-ddl.mjs#L5) · [Task-outcome trigger](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/drizzle/20261205041432_vantage_task_outcomes_and_claim_refusals.sql#L25)
4. **Medium · Frozen source identity omits model-facing metadata and can miss changes to decision-week selection.** Readers lock the fence row’s ID but do not retain its revision. They compare pinned bytes, audience and a pair of head IDs. A supported title-only rename leaves those values the same, although the explorer and digest provider consume the title. A later review can also reuse a digest created under the old title. An older-dated version that becomes the latest version *at the week cutoff* can escape detection when both overall head IDs stay the same. In addition, downstream whole-document generation, activation and accepted reads omit the cutoff argument. A correction to the pinned version’s timestamp can then escape the cutoff test. The rename is a normal application operation. No normal application writer changing an existing version’s creation timestamp was established. Access-changing folder moves are checked by the batched frozen-source guard. [Rename](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/api/documents/%5Bid%5D/route.ts#L102) · [Captured head](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-topic-seed.ts#L53) · [Fields compared](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-authority.ts#L67) · [Catalogue sent to the explorer](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-topic-run.ts#L274) · [Cutoff selection](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-candidate-provider.ts#L26) · [Post-freeze dispatch](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-repository.ts#L853) · [Activation](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-repository.ts#L1904) · [Digest cache identity](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/packages/store/src/document-digests.ts#L144)
5. **Medium · A transient authority-check failure can block a task and report a revocation.** Resource acquisition can produce a typed 503 on a query deadline or lock timeout. The queued claim handler treats a `WeeklyReviewConflict` as grounds to persist `blocked / task_authority_revoked`. The running execution guard also maps an inspection exception to revocation. The worker correctly stops before another model call. The persisted reason misstates the failure, and the automatic queue excludes the task until the owner explicitly runs it again. [Transient timeout classification](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-internal-selection.ts#L105) · [Refusal transition](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/execution-repository.ts#L299) · [Running authorization](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/execute.ts#L103) · [Manual recovery](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/repository.ts#L737)
6. **Medium · The backfill bounds provider work but can repeatedly time out finding candidates.** One invocation returns at most 24 candidates and generates two at once. To determine that a version already has the current digest, the scheduled SQL aggregates its chunks and computes its hash before excluding it. A mostly ready corpus can require examining many versions to return one candidate. The scheduled scan restarts in version order with a ten-second statement limit and no continuation cursor. Repeated timeouts can stall a backlog. No production-scale stall was measured. [Batch and query limits](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/document-digest-worker.ts#L14) · [Candidate hash and exclusion](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/document-digest-worker.ts#L40) · [Schedule and concurrency](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/document-digest-worker.ts#L117)
7. **Medium · A same-week refresh can keep displaying a brief the server has just refused.** A reload preserves the preceding review object. It clears the review on the legacy-regeneration error, but a current source, audience or head refusal follows the ordinary error branch. The week screen can then render the old report and the error together. This concerns data already delivered to that browser and does not imply that the refused request returned the report again. [Refresh state](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_lib/useWeeklyReviewData.ts#L114) · [Conditional clearing](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_lib/useWeeklyReviewData.ts#L142) · [Error display](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_screens/ThisWeekScreen.tsx#L231) · [Report display](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_screens/ThisWeekScreen.tsx#L287)
8. **Low · The obsolete chunk-insert trigger function remains installed.** The original migration created `pdr_ai_v2_vantage_bump_context_chunk_inserts()`. The change is a new, forward-only migration. It drops the three document-side general triggers and the chunk-insert binding, installs the three document fences, and leaves the old chunk-insert function in place. A fresh migrated catalog contained one function definition and **zero bindings**. The separate `pdr_ai_v2_vantage_bump_authority()` still has 14 active permission and configuration bindings. [Original function](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/drizzle/20261129075212_vantage_authority_batch_context_inserts.sql#L3) · [Dropped binding](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/drizzle/20261205080000_vantage_document_authority_fence.sql#L38)
9. **Low · The offline scorer can report support for an unhashed source.** Hash comparison runs only when the input supplies a truthy hash. A local deterministic check returned `supported` with the exact quoted sentence for an input with no hash. This weakens the scorer’s provenance claim. Production admission and brief contents are isolated from the scorer. [Conditional validation](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/scripts/dev/vantage-brief-score.mjs#L53) · [Judge contract](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/scripts/dev/vantage-brief-score.mjs#L368)
10. **Low · A carried task can display the wrong topic title.** The selection list obtains the title from the originating review. The individual task card resolves its week-local `topicId` against the current review. Reused positional IDs can label a prior task with this week’s unrelated topic. Mutations still target the task ID and expected version. [Origin title for selection](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/repository.ts#L275) · [Review passed to each card](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx#L447) · [Task card title](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx#L561)

### Coverage and limits

| Area | Verified behavior at the target |
| --- | --- |
| Frozen source authority | Fixed and offered sources are rechecked during digest preparation and exploration. The checks compare document ownership, scope, effective audience, version/head and canonical bytes. Missing documents, missing versions, changed bytes and a new head are rejected on the checked paths. Repository dispatch, recovery and activation use frozen dependencies. Role, membership, group, grant and settings triggers remain. The actor’s read/edit capabilities and scope are reloaded, and Beta is read inside the transaction. The source-preview, background and metadata exceptions above prevent a claim of complete equivalence. [Actor and Beta](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-authority.ts#L142) · [Checkpoint](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-authority.ts#L261) · [Recovery reservation](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-repository.ts#L1458) |
| Legacy and history | Malformed or missing per-source identity yields `source_snapshot_regeneration_required` (409). Accepted reads guard dependencies before decrypting. The week screen clears the legacy brief, retains the active pointer for generation and tells the owner to generate again. A later head change also blocks a previously accepted brief. Heartbeat and carryover silently omit work whose underlying review is refused, and a refused carried origin can hide a source plan. This affects owners’ ability to locate work even when the history rules operate as specified. [Required fields](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-authority.ts#L53) · [Accepted read](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-repository.ts#L663) · [Legacy handling](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_lib/useWeeklyReviewData.ts#L145) · [Owner message](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/i18n/messages/en/vantage.json#L770) · [Status filtering](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/heartbeat-repository.ts#L76) · [Carryover filtering](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/repository.ts#L259) |
| Digest jobs and clocks | The indexing wake and five-minute backfill use the same work key of version ID and content hash. The lease lasts 90 seconds, the attempt signal is 65 seconds, and automatic work stops after three attempts for that key. The bounded run-time preparation reads ready digests first and reports the number missing. It starts the five-minute review clock after preparation, with its own ten-minute limit. Cache return checks authorization and a fresh canonical body hash. Successful body-hash validation does not cover a title change. The database write is idempotent. A lease is not a guarantee of exactly one external invocation across worker loss. [Ingest wake](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/worker/src/ports/projection.ts#L24) · [Lease](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/document-digest-work.ts#L9) · [Cache persistence and validation](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/packages/store/src/document-digests.ts#L194) · [Progress](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-service.ts#L594) · [Run clock](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-service.ts#L621) · [Persisted deadline anchor](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-repository.ts#L347) |
| Heartbeat, answers and status | Assignment, manual invocation, schedule and approval resolution route through worker jobs. A heartbeat has one concurrent job per company/owner/persona identity and four globally. The separate task job has one per task and four globally. The sweep, Run and the heartbeat converge on the same guarded queued-to-running claim. The claim checks identity before and after locking the plan and task. One heartbeat handles at most three non-skipped attempts. An execution attempt has six turns, ten tool calls and a 180-second limit. An empty ready list reaches no model. The five-minute scheduler filters ineligible owners, personas and reviews. The separate sweep applies a bounded batch and defers denied tasks. The worker validates the live claim before each provider attempt, including resume. The model receives bounded read, question and submission tools. The owner’s authenticated task route writes the answer and durable due-work marker in one version-guarded update. The immediate event is best effort after commit. One encrypted answer of up to 2,000 characters and a question of up to 500 are bound to the task and assignee. The prompt labels them untrusted and non-citable. Output references are checked against frozen evidence. The status view scopes by owner/company/persona, lists live tasks, and sorts the ten latest outcomes by time. [Wake and concurrency configuration](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/worker.ts#L108) · [Heartbeat cap](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/heartbeat.ts#L4) · [Claim](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/execution-repository.ts#L243) · [Pre-send and resume](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/execute.ts#L132) · [Atomic answer](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/repository.ts#L666) · [Post-commit wake](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/api/vantage/planning/tasks/%5Bid%5D/question/route.ts#L14) · [Status order](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/heartbeat-repository.ts#L193) |
| Carryover and duplicates | Overlap is a hint. Removing a current draft addresses the specific task and version. Carryover inclusion and exclusion operate on explicit task IDs; the server checks owner, source, versions and selected transfers at approval. The conflicting title in the individual card is a presentation defect. No path in the current UI was found that deletes or moves an unchosen task merely because its title matches. [Carryover button](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx#L415) · [Remove button](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/employer/tools/vantage/_components/V2PlanPanel.tsx#L471) · [Track selected IDs](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/repository.ts#L415) · [Guarded transfer](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/v2/repository.ts#L587) |
| Scorer | Import search found the scorer in the development script and its tests only. It reads evaluation input and writes the result to stdout. No application route, admission gate, worker or user-facing brief imports it. Default scoring is local. Explicit `--judge-url` and `--model` select a loopback relay that may call a provider. The audit used deterministic and mocked scoring only. [Optional relay](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/scripts/dev/vantage-brief-score.mjs#L481) · [CLI entry point](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/scripts/dev/vantage-brief-score.mjs#L535) |
| Teardown and fixture ports | The earlier diagnostic recorded 30 PostgreSQL sockets and 30 `postgres.js` connection-lifetime timers. This audit verified the pool teardown and natural exit on the new commit. The suite runner records real `postgres.js` pools constructed through the Jest driver wrapper. Its `finally` awaits pool closure after the suite’s own teardown. The fixture publishes PostgreSQL on an assigned loopback port and the collaboration hub requests port zero. The final full web process exited on its own. The separate scripted-provider safety check still requires its named disposable database on port 55439. This pre-existing guard does not select the ports for these suites. [Scripted-provider guard](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/weekly-review-topic-types.ts#L75) · [Pool registration](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/jest.setup.ts#L13) · [Awaited closure](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/jest.runner.mjs#L16) · [Assigned PostgreSQL port](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/scripts/dev/with-vantage-test-postgres.mjs#L26) · [Assigned collaboration port](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/__tests__/collab/two-machine.test.ts#L149) |

Unattended precomputation installs a workspace-level Vantage usage recorder through the shared model scope. The background path supplies no user ID and therefore does not apply a personal allowance. The scheduled work is also outside an individual review’s provider-attempt journal. The repository explicitly describes bare-feature usage as workspace work with no initiating person. The audit did not observe a charge. [Background scope](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/vantage/document-digest-worker.ts#L91) · [Personal allowance](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/workspace-models/scope.ts#L249) · [Workspace usage recording](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/workspace-models/scope.ts#L283)

### Fresh verification

| Check | Result on the audited commit |
| --- | --- |
| Workspace typecheck | 21 projects passed, exit 0 (85.5 s). |
| Lint | 0 errors, 26 warnings, exit 0 (165.0 s). Node heap limit was 10,240 MiB. |
| Full package, pipelines and worker suites | All 18 test commands exited 0. Across 176 test files, 2,262 tests passed and one pipeline test was skipped. Editing, engine, runtime and schema-generator contain no matching test files and used `--passWithNoTests`. |
| Full web Jest suite | 837 suites passed, two skipped. 10,357 tests passed, four skipped, zero failed. Jest reported 552.344 s and exited normally without `--forceExit`. The skips were three live embedding evaluations and one campaign model benchmark. |
| Offline brief scorer | 23 tests passed, zero failed or skipped. A separate deterministic input confirmed the missing-hash result in finding 9. |
| Schema construction | On fresh, disposable PostgreSQL 17 databases the SQL migrations and the CI TypeScript push plus the pinned DDL produced different trigger catalogs. The CI-normalized dumps differed by 12 added and 65 removed lines. These totals include pre-existing drift. CI specifies PostgreSQL 16. This reconstruction ran locally. |

The suites used an offline dependency install, mocked provider calls, and fresh PostgreSQL databases on disposable in-memory Docker volumes. The final package and web fixtures received loopback ports 63613 and 64838 respectively. An initial package run exposed harness differences in fixture credentials, pinned local DNS and Windows Git line endings. The first web run passed 836 suites and failed the two collaboration-network tests because the harness allowed only loopback. The complete reruns used the fixture’s expected local credentials, pinned loopback DNS, the host’s own network addresses and process-local Git settings. External model access stayed disabled. The audit used no paid model calls, real database writes or secret environment files.

Included in the web count were 12 topic authority-step cases, 11 source-snapshot cases, two PostgreSQL fence/isolation cases, eight PostgreSQL claim-refusal cases and two heartbeat-schedule cases. [Topic steps](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/__tests__/server/vantage-topic-step-authority.test.ts#L1) · [Source edits, head and audience](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/__tests__/server/vantage-source-snapshots.test.ts#L38) · [Transaction isolation](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/__tests__/server/vantage-source-fence-snapshot.postgres.test.ts#L95) · [Claim refusal](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/__tests__/server/vantage/v2/claim-refusal.postgres.test.ts#L1)

Concurrency conclusions combine guarded SQL, call-site inspection and the existing automated suites. The pass counts do not establish production timing, provider quality, exact-once external execution after a worker crash, or that every possible interleaving was exercised. No production-sized backfill, live heartbeat, paid benchmark, or hosted CI workflow was run as part of this read-only audit.

### Auditor participation and reconciliation

Review mode ran in Orca run `run_8bf32f9fb250`. Before the technical review, both clients reported an authenticated subscription session. Both named auditors replied with the exact target SHA and their role. Auditor Codex acknowledged `msg_ab0e488424be` in `msg_3590e11bc9a0`. Auditor Claude Code, the second auditor, acknowledged `msg_eebe9beba301` in `msg_9aa7e40327fc`. Claude’s supervised main session separately acknowledged receipt in `msg_de810cfb87e4`.

| Participant | Actual session and evidence |
| --- | --- |
| Auditor Codex | The named chat used GPT-6.2 Astra at max effort. Round 1 request `msg_0e4ebcf61553` received substantive reply `msg_687bf3cbd5d5`. The supervised main session in the named workspace used GPT-6.2 Astra at ultra effort, verified from its effective launch settings. Its Round 1 task `task_3007689d7215` returned `msg_1b38f4b51f73`. Its Round 2 task `task_dd55baad3602` returned `msg_e42126234b64`. |
| Auditor Claude Code | The named chat used Claude Opus 5.5 at medium effort. It reviewed the draft in Round 1 (`msg_4bf7df1fc2f9` → `msg_485f36129576`) and challenged the unresolved points in Round 2 (`msg_93a72c139895` → `msg_ea370d7dc6e6`). The supervised main session in the named workspace used Claude Opus 5.5 at max effort, verified from its effective launch settings. Round 1 task `task_e7b0c61ba712` returned `msg_9f5e84d20175`. Round 2 task `task_0269d4409213` returned `msg_e4929e37f546`. Both supervised sessions were retained after their reports. |

Codex identified the preview after tracing the code that still locks the epoch. Claude distinguished an atomic due-work marker from a best-effort event and identified the impact of a head change on previously accepted tasks. The review retained that impact and the regeneration path as consequences of the required fail-closed policy. It narrowed the transient-refusal finding because manual Run can recover a task. Both auditors confirmed CI drift. A direct catalog query distinguished the orphan function from its zero trigger bindings.

The reviewers disagreed about the preview. Maximum-effort Claude identified real epoch writes on folder rename and deletion, and rated the remaining inconsistency informational. Codex identified a second application path. The document PATCH handler accepts a category and calls `update(document).set(patch)`. Its move helper can complete without writing an ACL or category row, and activity is outside the epoch-trigger table list. That ordinary path preserves the High rating for a configured source. [Accepted category field](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/api/documents/%5Bid%5D/route.ts#L102) · [Document PATCH transaction](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/app/api/documents/%5Bid%5D/route.ts#L133) · [Move access defaults](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/src/server/workspace/ownership.ts#L470) · [Epoch-trigger tables](https://github.com/Deodat-Lawson/LaunchStack/blob/1e09a587f2cda12c40c69af58095d1bc6ee5fd01/apps/web/drizzle/20261123171354_vantage_topic_first.sql#L188)

The reviewers also differed on severity. Claude gave the background folder check lower severity because dispatch uses the normal workspace model configuration and the result is rechecked. That configuration may use the deployment endpoint when the workspace has no model of its own. The final rating reflects the preventable inconsistency within the authorization decision before document text leaves the process. Claude treated title-only changes as low severity. Codex emphasized the model-facing title and the separate decision-week selection issue. The report bounds the date-correction case to an out-of-band change. Codex traced the individual carried task card to the current review, which resolves Claude’s objection about the separate source selection list. A possible duplicate provider call after lease expiry remains unmeasured. An edit after a consistent authorization and before an external provider accepts a request is an inherent timing window and is excluded as a separate finding.

**Audit boundary.** The coordinator wrote scratch files and ran checks in the detached checkout. One Claude session also created a 17,056-byte Markdown note in Windows Temp. The owner authorized removal of that exact file. The coordinator removed it and verified its absence. The final audit otherwise changed only the requested report.

**Release gate · FAIL (NO-GO).** The detached HEAD remained `1e09a587f2cda12c40c69af58095d1bc6ee5fd01` with a clean Git status after each round and immediately before writing the report.

**Cleanup verified.** The audit checkout and its Git worktree registration were removed. No labeled audit database container remained. The last remote check returned `757ff1938d92139e7b545804aed846c21c495d94`. Audited HEAD was `1e09a587f2cda12c40c69af58095d1bc6ee5fd01`.

## Remediation of the `1e09a587f2cd` audit

Remediation started from `562edff7134bd72185de7fcd8bf2fd3067b74d37`, the remote branch tip after the preceding relevance run pushed. The implementation tested in this section is `d01f21e044528021607e3598a76191f062b7c53b`.

| Audit finding | Fix | Regression evidence |
| --- | --- | --- |
| High 1 · Preview, history and evidence after a folder move | Preview locks the document fence and resolves the actor and current folder scope in the read transaction. Ordinary document content and version endpoints use a company-scoped transactional reader. Frozen evidence rechecks its source dependencies before decryption. The company epoch lock synchronizes permission writes while current document, membership, capability and folder checks decide access. | [PostgreSQL move and restriction cases](../../apps/web/__tests__/server/vantage-source-read-access.postgres.test.ts) · [Content and version access](../../apps/web/__tests__/server/workspace/document-read.test.ts) · [Preview and evidence](../../apps/web/__tests__/server/vantage-evidence-inspection.test.ts) |
| High 2 · Digest authorization race | The background worker preserves the scheduled source identity and checks category, restrictions, Beta eligibility, version head and content together immediately before each send. The store checks again after return and makes those conditions part of the write. A move, restriction or version change rejects that attempt. | [Pre-send and pre-persist regressions](../../packages/store/src/document-digests.test.ts) |
| High 3 · DDL-only and schema parity | Seed operations moved to registered, resumable backfills. Existing documents can initialize their fences on first read. CI replays the reviewed trigger DDL when reconstructing from TypeScript, and the declarations match the migrated physical schema. Two exact historical checksums remain accepted for existing databases after the seed extraction. | [Reviewed guard emitter](../../scripts/ci/vantage-guard-ddl.test.mjs) · [CI jobs](../../.github/workflows/CI.yml) · [Backfill registry](../../apps/web/src/server/backfills/source-fences.ts) |
| Medium 4 · Frozen metadata and cutoff identity | Persist the title/category fingerprint, selection cutoff and version selected at that cutoff. Every downstream check compares those fields with current data alongside pinned content, audience and head. Title changes also make older cached digests ineligible. Older snapshots without the added fields require regeneration. | [Seed and manifest identity](../../apps/web/__tests__/server/vantage-topic-seed.test.ts) · [PostgreSQL rename, move, backdated version and corrected timestamp](../../apps/web/__tests__/server/vantage-source-fence-snapshot.postgres.test.ts) |
| Medium 5 · Transient access failures reported as revocations | Defer queued claims after a temporary access-check failure without recording a blocked attempt. A running claim aborts provider activity, conditionally releases the lease and schedules bounded retry. An exhausted attempt reports that the access check could not finish. | [Execution repository regressions](../../apps/web/__tests__/server/vantage/v2/execution-repository.test.ts) · [Provider guard regression](../../apps/web/__tests__/server/vantage/v2/execute.test.ts) |
| Medium 6 · Backfill can stall on a repeated full scan | Hash at most 24 versions from a materialized page. A durable cursor advances across ready, exhausted and eligible versions and wraps at the end. | [Backfill cursor and page bounds](../../apps/web/__tests__/server/vantage-digest-backfill.test.ts) |
| Medium 7 · Refused refresh leaves a stale brief visible | Clear the prior brief for authentication, access and unavailable responses, including legacy regeneration. Keep the active pointer for regeneration. | [Same-week refused response cases](../../apps/web/__tests__/components/vantage-weekly-review-identity.test.tsx) |
| Low 8 · Obsolete trigger function | Drop the orphaned chunk-insert epoch helper. The permission-side epoch function remains installed for the tables that use it. | [Trigger replay coverage](../../scripts/ci/vantage-guard-ddl.test.mjs) · PostgreSQL catalog counted zero obsolete functions and three document fences. |
| Low 9 · Unhashed scorer source | Require a well-formed SHA-256 digest matching the supplied evidence before judging claim support. | [Missing, empty, malformed and mismatched source hashes](../../scripts/dev/vantage-brief-score.test.mjs) |
| Low 10 · Carried topic label | Project the topic label from the task's authorized origin review, then use it on the carried task card. | [Carryover projection](../../apps/web/__tests__/server/vantage/v2/carryover.test.ts) · [Repeated topic-ID rendering](../../apps/web/__tests__/components/vantage-v2-plan.test.tsx) |

Background digests are still keyed by version and canonical text, with a separate hash for the title supplied to the model. Existing cache entries without that title hash are regenerated on use or by background work. The pre-send check covers changes committed before it opens its database snapshot. Changes after the outbound dispatch are checked before storing the digest.

### Verification

- Typecheck passed across 21 projects. Lint with a 10,240 MiB Node heap reported zero errors and 26 warnings.
- Full package, pipeline and worker verification passed all 18 commands. Across 176 test files, 2,278 tests passed and one was skipped. Four package commands had no matching test files.
- The complete web rerun passed 842 suites and 10,410 tests, with three suites and five tests skipped. Jest exited normally in 546.234 seconds. The first run found a temporary ranking fixture missing the title-hash column. The fresh rerun included that fix and the new access regressions. The skips covered live embedding, the paid campaign benchmark and a historical Northstar fixture absent from the disposable database.
- The offline scorer passed 79 tests. The targeted digest tests passed 24 store tests, including Beta refusal before send and before persistence. Two PostgreSQL access regressions refused preview, history and evidence after a committed access change.
- **`schema-drift` passed locally.** The two journals had 10 engine and 74 product entries. Drizzle checks and both generate probes passed with clean migration directories. The reviewed DDL and schema boundaries passed. The DDL-only check scanned the four affected migrations against `1e09a587f2cd`.
- **`migrations-apply` passed locally on PostgreSQL 16.** Engine-only and combined fresh apply, verification and no-op replay passed. TypeScript push into an empty database plus reviewed trigger DDL reproduced all 5,263 normalized schema lines. The fresh catalog installed three document fences and no obsolete chunk-insert function. The two historical seed checksums were accepted, and an unrecognized checksum was refused.

### Live verification and presentation reset

- **Brief · 0 of 1 admitted.** The Harborlight December 7 run `aaa6224c-c72a-4e9d-894e-8ff78fb5ea41` reached exploration, generation and judge. It ended after 154.975 seconds with `candidate_not_admitted`. Its validation receipt recorded `invalid_source_citation` and `compaction_repair_failed`. Seventeen provider calls settled at **$0.01496286**. This sample did not confirm live brief admission.
- **Heartbeat · 1 of 1 completed.** For this separate check, the disposable clone's November 30 accepted brief and draft plan supplied the fixture. The fixture setup verified the exact content hashes of its two historical reviews and populated the new frozen snapshot fields in that clone. The initial legacy read refused until the snapshot was complete. Task `1bfe4dc6-072e-4640-8a82-d954221d99d2` went `queued → running → waiting_input → queued → running → submitted`. The resumed attempt retained the owner pair and submitted after checking the frozen sources. Five provider calls settled at **$0.00155123**.
- Total settled spend was **$0.01651409**. Final reserved and unresolved spend were zero. The relay included reservations in the $10 ceiling and limited the worker to heartbeat requests. The disposable clone and its services were stopped.
- The presentation demo was reset from the checksum-verified two-week snapshot and restarted on `60b34659ed964ca7e1976e62ca68fd42f3eba2a6`. Authenticated verification at 21:47:38 UTC confirmed the November 23 approved plan with two accepted agent results and the November 30 draft with six prior tasks. The presentation meter reported zero pending requests. The demo is available at `http://localhost:3393`.

The live checks used simulated workspace data. The brief failure is an observed validation outcome. Heartbeat completion verifies the question round trip against the restored test fixture.


## Deterministic brief fitting and live admission

Started from `d3e4e2efd102137073a3073a5665650121c04499` on `origin/vantage/port-to-main-20261123`. The live code was pinned at `e3b060f8ac93ec259920e0e60294b75672e741d7`. Generation supplies the existing response schema to the provider and fits the parsed JSON before applying that schema and the deterministic admission validators. Judge uses the original admission and revision thresholds.

The fit ranks over-limit arrays by required or watched citations, distinct frozen refs and input order. Retained items keep their order and content except for deletion of invalid refs. Oversized fact, conflict and unknown items are discarded, along with claims left unsupported and derived figures whose inputs fail the existing exact source-token check. Topics left without facts are discarded. An empty result fails with `deterministic_fit_no_topics`. The existing compaction call can apply changes only to flagged required text fields or a recommendation that lost all refs. The journal records bounded paths, reason codes and counts at each fitted Generation attempt. Terminal failure records carry the latest fitted attempt. [Fit rules](../../pipelines/src/vantage/weekly-review-fit.ts) · [Admission pipeline](../../pipelines/src/vantage/weekly-review-v21.ts) · [Journal](../../apps/web/src/server/vantage/weekly-review-repository.ts)

### Live comparison

The 10 Northstar requests used the October 19 simulated review and its five historical findings. The 10 Harborlight requests used the November 23 simulated review and its 14 historical findings. Both used the prior seeded corpus in a separate disposable clone. The seed SHA-256 was `0587068007fa52a902f16c6e0aced5fe0702a7c2481baa1b1ac8163f9dd6a26e`. Existing cached digests lacked the current title fingerprint, so the comparison includes cold preparation inside the first requests. The retained Azure scoring responses replayed exactly against the current scorer for three calibration briefs, with 32/40 claim-label agreement. Scoring used exact source hashes, the locked rubrics and the same automated judge configuration. Baseline Northstar support is computed from the published per-brief counts. [Previous admissions and scores](vantage-retrieval-funnel-20261205.md#relevance-first-loading-and-live-comparison)

| Cohort | Admitted | Mean support on admissions | Mean support over all 10 | Claim-weighted support on admissions | Coverage on admissions | Coverage over all 10 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Northstar earlier loading | 8/10 | 81.37% | 65.09% | 81.60% | 28.75% | 23.00% |
| Northstar relevance-first | 4/10 | 92.73% | 37.09% | 92.31% | 70.00% | 28.00% |
| Northstar deterministic fit | 8/10 | 82.00% | 65.60% | 81.03% | 25.00% | 20.00% |
| Harborlight deterministic fit | 10/10 | 84.40% | 84.40% | 84.33% | 73.93% | 73.93% |

Mean support gives each brief equal weight. Claim-weighted support pools claims on admitted briefs. Coverage awards one point for present and half for partial. All-request means count each failed brief as zero. Durations are end-to-end review request times, including document preparation. Costs use metered token estimates.

- Northstar ended with `topic_digest_failed:timeout` ×1, `generation_output_schema_invalid` ×1. Median request time was 89.35s, with a range of 49.07–600.55s.
- Harborlight ended with zero failures. Median request time was 69.61s, with a range of 40.49–124.87s.

The five historical Northstar source documents were absent from the frozen Generation inputs in all eight new admissions. Each earlier relevance-first admission had at least two of the five. The comparison checks both whole-document refs and scoped parents in the saved evidence snapshots. The source freeze precedes fit, and title-aware cache eligibility affected retrieval between runs. The admission and coverage results therefore measure the end-to-end path under those conditions.

### Northstar requests

| Request | Result | Fit drops by reason | Recovery calls | Seconds | Estimated USD | Support | Coverage |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 · `a07cfcb0` | `topic_digest_failed:timeout` | No fitted draft | — | 600.55 | $0.05981870 | 0% | 0% |
| 2 · `4da40212` | Admitted | 0 | revision G1/R1, Judge retry G1/R1 | 486.30 | $0.04954737 | 78.57% | 50.00% |
| 3 · `d5ad33b9` | Admitted | `invalid_citation_ref` ×4, `unsupported_item` ×1 | — | 63.34 | $0.01016087 | 68.75% | 30.00% |
| 4 · `9ba3918a` | Admitted | `invalid_citation_ref` ×1, `unsupported_item` ×1 | Judge retry G1/R0, revision G1/R1, compaction G1/R1, regeneration G2/R0 | 151.66 | $0.02080629 | 93.33% | 50.00% |
| 5 · `5df7d6e1` | Admitted | 0 | — | 51.79 | $0.00903588 | 100.00% | 20.00% |
| 6 · `050ca0d9` | Admitted | `invalid_citation_ref` ×11, `unsupported_item` ×5 | regeneration G2/R0 | 79.76 | $0.01348056 | 71.43% | 30.00% |
| 7 · `a0adc987` | Admitted | 0 | — | 49.07 | $0.00931702 | 86.67% | 0.00% |
| 8 · `c88ff931` | Admitted | 0 | — | 49.65 | $0.00838977 | 86.67% | 0.00% |
| 9 · `50afc02a` | Admitted | `invalid_citation_ref` ×5, `unsupported_item` ×1 | compaction G1/R0, regeneration G2/R0, Judge retry G2/R0 | 102.89 | $0.01558076 | 70.59% | 20.00% |
| 10 · `5a62ef70` | `generation_output_schema_invalid`, `compaction_repair_failed` | `invalid_citation_ref` ×2, `unsupported_item` ×1 | compaction G1/R0, regeneration G2/R0, compaction G2/R0 | 98.93 | $0.01335635 | 0% | 0% |

<details>
<summary>Northstar drop paths and reasons</summary>

Paths refer to the original draft positions. Ref removals and their enclosing dropped items are separate records.

- Request 3 · fit 1 · `topics[2].facts[0].refs` invalid_citation_ref ×1, `topics[2].facts[0]` unsupported_item ×1, `topics[2].facts[2].refs` invalid_citation_ref ×1, `topics[2].conflicts[0].refs` invalid_citation_ref ×1, `topics[2].recommendation.refs` invalid_citation_ref ×1
- Request 4 · fit 3 · `topics[1].facts[1].refs` invalid_citation_ref ×1, `topics[1].facts[1]` unsupported_item ×1
- Request 6 · fit 1 · `keyFigures[2].refs` invalid_citation_ref ×1, `keyFigures[2]` unsupported_item ×1, `topics[1].facts[0].refs` invalid_citation_ref ×1, `topics[2].facts[0].refs` invalid_citation_ref ×1, `topics[2].facts[0]` unsupported_item ×1, `topics[2].conflicts[0].refs` invalid_citation_ref ×2, `topics[2].conflicts[0]` unsupported_item ×1, `topics[2].recommendation.refs` invalid_citation_ref ×1 · fit 2 · `keyFigures[1].refs` invalid_citation_ref ×1, `keyFigures[1]` unsupported_item ×1, `topics[2].facts[0].refs` invalid_citation_ref ×1, `topics[2].facts[0]` unsupported_item ×1, `topics[2].facts[1].refs` invalid_citation_ref ×1, `topics[2].conflicts[0].refs` invalid_citation_ref ×1, `topics[2].recommendation.refs` invalid_citation_ref ×1
- Request 9 · fit 1 · `topics[2].facts[1].refs` invalid_citation_ref ×1, `topics[2].facts[1]` unsupported_item ×1, `topics[2].facts[2].refs` invalid_citation_ref ×1, `topics[2].conflicts[0].refs` invalid_citation_ref ×1, `topics[2].recommendation.refs` invalid_citation_ref ×1 · fit 2 · `topics[2].recommendation.refs` invalid_citation_ref ×1
- Request 10 · fit 1 · `topics[1].facts[1].refs` invalid_citation_ref ×1, `topics[1].facts[1]` unsupported_item ×1, `topics[2].recommendation.refs` invalid_citation_ref ×1

</details>

### Harborlight requests

| Request | Result | Fit drops by reason | Recovery calls | Seconds | Estimated USD | Support | Coverage |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| 1 · `070804cd` | Admitted | 0 | Judge retry G1/R0 | 122.17 | $0.01101845 | 91.67% | 78.57% |
| 2 · `682a471d` | Admitted | 0 | — | 40.49 | $0.00560047 | 76.92% | 71.43% |
| 3 · `c73ee607` | Admitted | `invalid_citation_ref` ×3 | compaction G1/R0, regeneration G2/R0, revision G2/R1 | 102.21 | $0.01282644 | 71.43% | 78.57% |
| 4 · `c5e6193d` | Admitted | `invalid_citation_ref` ×3 | revision G1/R1, Judge retry G1/R1, regeneration G2/R0 | 124.87 | $0.01468115 | 84.62% | 71.43% |
| 5 · `a26b1b81` | Admitted | `invalid_citation_ref` ×1 | — | 46.40 | $0.00607677 | 84.62% | 67.86% |
| 6 · `f7c0bba5` | Admitted | 0 | Judge retry G1/R0, revision G1/R1, Judge retry G1/R1 | 101.11 | $0.01167399 | 93.33% | 78.57% |
| 7 · `618602be` | Admitted | 0 | — | 47.73 | $0.00560133 | 71.43% | 75.00% |
| 8 · `6897fdaa` | Admitted | 0 | — | 48.48 | $0.00597201 | 93.33% | 75.00% |
| 9 · `ebb4939d` | Admitted | `invalid_citation_ref` ×1 | revision G1/R1, compaction G1/R1 | 90.75 | $0.01219450 | 85.71% | 75.00% |
| 10 · `39d268e5` | Admitted | 0 | — | 47.70 | $0.00603225 | 90.91% | 67.86% |

<details>
<summary>Harborlight drop paths and reasons</summary>

Paths refer to the original draft positions. Ref removals and their enclosing dropped items are separate records.

- Request 3 · fit 1 · `topics[0].facts[3].refs` invalid_citation_ref ×1 · fit 2 · `topics[0].facts[2].refs` invalid_citation_ref ×1 · fit 3 · `topics[0].facts[4].refs` invalid_citation_ref ×1
- Request 4 · fit 1 · `topics[1].facts[1].refs` invalid_citation_ref ×1 · fit 2 · `topics[0].facts[2].refs` invalid_citation_ref ×1, `topics[1].facts[1].refs` invalid_citation_ref ×1
- Request 5 · fit 1 · `topics[0].facts[3].refs` invalid_citation_ref ×1
- Request 9 · fit 1 · `topics[1].recommendation.refs` invalid_citation_ref ×1

</details>

The application receipts were captured when each request ended. Northstar 1 recorded 1 unresolved attempt(s) in its application receipt with up to $0.00614550 reserved. The final relay ledger reconciles provider settlement separately.

### Verification and spend

- Typecheck passed across 21 projects. Lint used `NODE_OPTIONS=--max-old-space-size=10240` and reported 0 errors and 26 warnings.
- Full package, pipeline and worker tests passed 2,288, with 1 skipped across 18 commands. Full web Jest passed 842 suites and 10,412 tests, with 5 tests skipped. Jest exited normally in 591.124 seconds.
- Focused tests cover priority, immutable retained items, idempotence, required text and citation repair, explicit empty topics, validator and Judge calls, revision, and redacted journal writes. After a type-only lint correction and an added citation repair regression, both fit suites passed 92 focused tests.
- Review spend was $0.20949357 for Northstar and $0.09167736 for Harborlight. Scoring settled at $0.05777976, including one scoring retry each for Harborlight briefs 3 and 7 after the judge returned invalid excerpt IDs. Total settled spend was $0.35895069 with $0.00000000 reserved and 0 unresolved. The relay capped settled plus reserved exposure at $5.
- The presentation demo was reset from the checksum-verified two-week baseline. Archived code pin `60b34659ed964ca7e1976e62ca68fd42f3eba2a6` served the November 23 approved plan with two accepted agent results and the November 30 draft with six prior tasks. Authenticated verification ran at `2026-12-05T23:15:02.078Z`.

Local receipts are under `test-output/deterministic-fit/live` and `test-output/fit-checks` in the isolated worktree.

## Northstar digest readiness and historical coverage

Investigation started from `6893d2dc0683d2c763dc1994dffb15d970a09fe7`, confirmed against `origin/vantage/port-to-main-20261123` before editing. The live backfill used product HEAD `d98d82cc0a66e3283f504e0e54920804c4f69f8a`. The comparison uses the same simulated October 19 Northstar review, five historical findings, and corpus as the preceding measurements. The seed archive SHA-256 is `0587068007fa52a902f16c6e0aced5fe0702a7c2481baa1b1ac8163f9dd6a26e`.

### Why coverage dropped at 6893d2dc0683

The relevance-first preflight found 206 ready digests for 206 eligible versions. Its saved offer traces list all five historical versions in each of the ten requests. The access remediation included in `d3e4e2efd102` added the current title's SHA-256 to digest cache eligibility. Existing rows received an empty title fingerprint. The digest format stayed `doc-digest/1`, and the stored body hashes and verified source markers still matched. A dry replay of the same seed after migration returned **0 ready out of 206 eligible**, with 206 title mismatches and no exhausted jobs. The five historical versions had zero current-identity attempts in that replay.

| Historical version | Exact document/version | Previous offer rank | Acquisition position with cold digests |
| --- | --- | ---: | ---: |
| D001_V01 | `doc:13@14` | 2 | 124 |
| D002_V01 | `doc:14@15` | 3 | 142 |
| D006_V01 | `doc:18@20` | 25 | 123 |
| D007_V01 | `doc:19@21` | 37 | 141 |
| D011_V01 | `doc:23@26` | 1 | 134 |

Each cell below gives **offered / digest ready at review time / frozen**. The frozen source and scoped-evidence exports directly record the freeze result. Offers and readiness are reconstructed from the saved fixture, access scope, and acquisition code because the original exports lack complete offer manifests.

| Admitted request | Run ID prefix | D001_V01 | D002_V01 | D006_V01 | D007_V01 | D011_V01 |
| --- | --- | --- | --- | --- | --- | --- |
| 2 | `4da40212` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |
| 3 | `d5ad33b9` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |
| 4 | `9ba3918a` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |
| 5 | `5df7d6e1` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |
| 6 | `050ca0d9` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |
| 7 | `a0adc987` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |
| 8 | `c88ff931` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |
| 9 | `50afc02a` | No / No / No | No / No / No | No / No / No | No / No / No | No / No / No |

Northstar had 142 candidates at the October 26 cutoff after fixed sources were excluded. Its watch list was empty and there was no prior-week carryover. The first 65 bodies consumed 1,972,882 of the 2,000,000-byte acquisition budget. Every body outside that prefix exceeded the remaining 27,118 bytes. The background worker and explicit backfill were absent. In-band preparation could refresh only offered versions, and the cache-ranked path could only permute the ready positions inside that same prefix. The 51 digest attempts in requests 1–2 are consistent with versions inside the prefix and requests 3–10 show zero digest attempts. The five historical versions were already backfilled before the remediation. They became stale due to the new title requirement and stayed stale because their versions never reached preparation.

### Repair and verification

The scheduled scanner finds eligible versions missing a digest with the active format, current title hash, and verified canonical body hash. The shared format identifier covers changes to the generation contract and required input fields. Exact-version ranking wakes use batches of up to 24 without locking or advancing the scheduled scan cursor. Title and folder updates wake the document scan after the write commits. A retry lease includes the format, title, folder, current head, and content hash so an exhausted obsolete identity cannot suppress fresh work. The source marker trigger accepts managed successor formats and still verifies the canonical body. Cache consumers separately require the active format.

Configured reviews discover missing ranking digests before reading candidate bodies, emit the owner-visible preparation count, and recheck fresh authority in a short transaction on each retry. Preparation has its own ten-minute bound, shared with offered-source preparation. The five-minute review clock starts after preparation, immediately before the exploration claim. The existing access, grounding, and admission checks still apply.

Scheduled scans stop after three unsuccessful attempts for an unchanged identity. An explicit preparation request can reopen that identity once the persisted cooldown expires. The scan and atomic claim check the same rule. The focused suite passed 34 tests on final product HEAD `13f19d9494dea0c92dbb08bbdbce1b967463d803`, including a disposable PostgreSQL regression for cooling down, reopening, and preventing a second claim.

Focused regression tests cover format rollover, stale retry leases, exact-version queueing, owner progress and timeout, and PostgreSQL source-marker registration. Fresh engine and product migrations applied and replayed cleanly. Drizzle plus reviewed guard SQL reconstructed the same schema across 5,260 normalized lines.

On the final product commit, all 21 projects passed typecheck and lint reported 0 errors and 26 warnings. The package, pipeline, and worker suites passed 2,289 tests, with 1 skipped. The full web suite passed 845 suites and 10,423 tests, with 3 suites and 5 tests skipped. Jest exited on its own in 609.937 seconds. Both migration journals, clean schema reconstruction, Drizzle's no-diff check, and the DDL-only gate passed.

### Backfill and rerun

The disposable Northstar clone went from **0/206** ready to **206/206** ready, including all five exact historical versions. It contained 150 documents and 212 versions, with six restricted versions excluded. The worker completed 206 provider sends across nine pages and peaked at two concurrent sends. It reported zero failures, skipped versions, or exhausted identities. Backfill took **33m 37.437s** and settled at **$0.36332550**, with zero unresolved reservations at the phase boundary. The ten reviews use the same clone and ledger on final product HEAD `13f19d9494dea0c92dbb08bbdbce1b967463d803`.

Every request offered all five exact historical versions with five ready digests and committed a freeze. The manifest's snapshot commitment matched the persisted dependency record for all ten requests. The two admitted briefs also matched their independently exported evidence snapshots. Historical IDs in the table omit the common `_V01` suffix. Each row's frozen column lists every historical version that reached Generation.

| Request | Run ID prefix | Outcome | Offered with ready digests | Historical versions frozen | Seconds | Review USD |
| --- | --- | --- | --- | --- | ---: | ---: |
| 1 | `edfb4af0` | Schema failure | All five | D001, D002, D007, D011 | 89.340 | $0.01198596 |
| 2 | `a75a5489` | Schema failure | All five | D001, D002, D011 | 102.771 | $0.01433000 |
| 3 | `4a9fa227` | Schema failure | All five | D001, D007, D011 | 97.285 | $0.01502920 |
| 4 | `74a338bb` | Schema failure | All five | D001, D002, D006, D007, D011 | 132.611 | $0.01782211 |
| 5 | `eaac56af` | Schema failure | All five | D001, D002, D007, D011 | 106.308 | $0.01413771 |
| 6 | `154542e8` | Schema failure | All five | D001, D002, D007, D011 | 166.118 | $0.02325787 |
| 7 | `a05cba97` | Admitted | All five | D001, D002, D007, D011 | 55.672 | $0.01098740 |
| 8 | `34c7e8d4` | Schema failure | All five | D001, D007, D011 | 156.605 | $0.02633557 |
| 9 | `2629d5c5` | Admitted | All five | D001, D002, D007, D011 | 94.382 | $0.01673845 |
| 10 | `c4b61251` | Schema failure | All five | D001, D002, D007, D011 | 99.528 | $0.01312025 |

Admission was **2/10**. The eight failures all ended in Generation with `generation_output_schema_invalid` after compaction failed. Seven final failures reported `$.summary` over its limit. Three reported four over-limit topic `whyNow` fields. The warmed series emitted zero preparation events and made zero digest provider calls. Review wall time totaled 18m 20.620s, with a median of 101.15s and a range of 55.672–166.118s. Review spend settled at **$0.16374452**.

### Quality and spend

The calibrated historical rubric awarded one point for a present finding and half a point for a partial finding. Support is the share of scored claims judged supported. The all-request means give failed requests zero support and coverage. The same scorer and deployment fingerprints reproduced the 32/40 Harborlight calibration agreement before scoring.

| Admitted brief | Supported claims | Support | Present / partial / missed findings | Historical coverage |
| --- | ---: | ---: | --- | ---: |
| 7 | 2/6 | 33.33% | 1 / 1 / 3 | 30.00% |
| 9 | 16/17 | 94.12% | 3 / 1 / 1 | 70.00% |

| Northstar study | Admission | Mean support on admissions | Mean support over all 10 | Coverage on admissions | Coverage over all 10 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Earlier loading | 8/10 | 81.37% | 65.09% | 28.75% | 23.00% |
| Relevance-first before remediation | 4/10 | 92.73% | 37.09% | 70.00% | 28.00% |
| Deterministic fit at `6893d2dc0683` | 8/10 | 82.00% | 65.60% | 25.00% | 20.00% |
| Digest renewal on final product code | **2/10** | **63.73%** | **12.75%** | **50.00%** | **10.00%** |

Pooled claim support for the two new admissions was 18/23 (78.26%). The admitted briefs missed four findings across four categories. These covered technical acceptance and commercial permission, permit timing and dependencies, customer promises, and roster scope. D006 was offered in all ten requests and reached Generation in one failed brief. Both admissions froze the four other historical versions. Digest renewal restored the five offers in every request and raised coverage among admitted briefs from 25% to 50%. Lower admission reduced delivered historical coverage from 20% to 10% over the full cohort.

Scoring settled at **$0.00379942**. One finding-scoring response returned the wrong number of verdicts. The scorer rejected it and retried only that batch. Total settled spend was **$0.53086944** against the **$5** cap, with **$0 reserved**, zero unresolved requests, and zero budget refusals. The digest, review, and scorer phases share one reconciled ledger.

The presentation demo was restored from its checksum-verified two-week baseline on pinned code `60b34659ed964ca7e1976e62ca68fd42f3eba2a6`. Authenticated verification at `2026-12-06T00:34:10.744Z` showed the November 23 approved plan with two accepted agent results and the November 30 unapproved draft with six previous tasks.

The isolated worktree retains the backfill receipt, manifest and freeze trace, scorer results, and usage ledger under `test-output/digest-renewal/live`, and test and reset receipts under `test-output/renewal-final-checks`.

## Required text fitting after Northstar digest renewal

Started from `d01aa7518ed5c962874da016b960dbc9c0a2e10e`, confirmed against `origin/vantage/port-to-main-20261123`. All ten previous requests offered the five historical sources with ready digests and committed a freeze. Eight failed schema validation. Their redacted Generation shape and schema-issue receipts match the preserved disposable database archive, SHA-256 `caff8dc0e6ce4f53f5a894d55931c73961fd37f425039832236fc734de13e52b`.

### Diagnosis before edits

The topic-first Generation prompt explicitly listed the **1,200-character summary maximum** and **160-character topic `whyNow` maximum**, along with the other required prose caps. The schema trims surrounding whitespace before validation. The journal records source-free JavaScript UTF-16 lengths before that trim. The original fit could remove oversized list entries but sent over-limit scalar fields to model compaction without shortening them first.

Each cell lists the generated summary length against its 1,200 limit, followed by other fields with recorded length violations. Every `whyNow` entry shows its exact topic index and length against 160. A bold summary value exceeded the cap. The eight requests contain 18 Generation attempts, including 17 schema rejections, 15 summary overages, and eight topic `whyNow` overages. These were the only recorded Generation validation paths.

| Failed request | First Generation | Second Generation | Revision of second Generation |
| --- | --- | --- | --- |
| 1 · `edfb4af0` | **1216/1200** | **1278/1200** | — |
| 2 · `a75a5489` | **1290/1200** | **1376/1200**, `topics[0].whyNow` 180/160, `topics[1].whyNow` 165/160 | — |
| 3 · `4a9fa227` | **1308/1200** | 953/1200, `topics[0].whyNow` 161/160 | — |
| 4 · `74a338bb` | **1502/1200**, `topics[1].whyNow` 208/160, `topics[2].whyNow` 178/160 | **1238/1200** | — |
| 5 · `eaac56af` | **1361/1200** | **1461/1200**, `topics[1].whyNow` 161/160 | — |
| 6 · `154542e8` | **1256/1200**, `topics[0].whyNow` 171/160 | 1117/1200, schema passed and Judge declined admission | **1217/1200** |
| 8 · `34c7e8d4` | 1120/1200, `topics[0].whyNow` 165/160 | **1243/1200** | **1271/1200** |
| 10 · `c4b61251` | **1267/1200** | **1405/1200** | — |

Six of 16 compaction calls retained an after-shape. Request 1's second summary still measured 1233/1200. Request 2's second attempt still measured 1298/1200 for the summary and 180/160 and 165/160 for the two topic fields. Request 4's second summary measured 1110/1200 after compaction, with no remaining measured length overage. The repair failed and its exact non-size rejection is unavailable. Request 5's second summary stayed at 1461/1200 and its topic field came down to 108/160. Request 6's first summary and topic field remained at 1256/1200 and 171/160. Request 8's second summary came down to 1087/1200 and passed compaction. Judge rejected that draft and its revision exceeded the cap again. The other ten compaction receipts lack after-shapes.

### Repair and verification

On product HEAD `f17cf3b27120ac2ff0f2fd920d4164e5c1c063c9`, fitting retains the longest complete sentence prefix within each required scalar cap. The schema and fit share those caps. Trimming drops a removed sentence's attached inline citations. It skips boundaries with ambiguous attachment and preserves structured refs unless the removed sentence was their only explicit use. If that would leave a structured claim without support, the existing field repair remains responsible for it. The Generation prompt already stated every applicable character cap and remains unchanged.

When the summary cannot fit a first complete sentence with its citations, one rewrite may run per review, including retries and revisions. It uses the authorized format-repair slot and sends only the generated draft. The response must contain only `summary` and fit the original cap. The call is limited to 20 seconds or the remaining deadline, whichever is shorter. Malformed, unsupported, or unavailable rewrites fail closed. A valid rewritten summary still goes through the complete candidate validation and Judge. Other invalid fields can still reject that candidate. Attempt records retain paths, dropped sentence and citation counts, and rewrite outcomes without draft text.

The four focused suites passed 160 tests. They cover whole-sentence trimming with attached refs, ambiguous citations, one summary-only rewrite, authority before dispatch, malformed rewrites, validation of the full rewritten draft, and the single rewrite allowance across regeneration.

The pinned build passed typecheck across 21 projects. Lint with `NODE_OPTIONS=--max-old-space-size=10240` reported 0 errors and 26 warnings. The full package, pipeline, and worker suites passed 2,305 tests with 1 skipped. The full web suites passed 845 suites and 10,423 tests, with 3 suites and 5 tests skipped. Jest exited on its own in 615.747 seconds.

### Live cohorts

Both cohorts used the same simulated actor, review week, source corpus, and rubric as their baselines. Northstar reused the verified 206 ready digests. Harborlight's 13 digests were regenerated before its first review in 77.725s for $0.00570660. The serial reviews and scoring shared the same $5 ledger. Counts in the tables sum scalar changes across every Generation attempt in a request, including revisions and candidates that were later rejected. Array fitting and invalid ref cleanup retain their separate attempt records.

#### Harborlight

| Request | Run ID prefix | Outcome | Scalar sentences dropped | Summary rewrites | Seconds | Review USD |
| --- | --- | --- | --- | ---: | ---: | ---: |
| 1 | `f2820b0a` | Admitted | 0 | 0 | 49.623 | $0.00639669 |
| 2 | `d7bdc155` | Admitted | 0 | 0 | 72.875 | $0.01078497 |
| 3 | `a118e14a` | Admitted | 0 | 0 | 80.389 | $0.01042020 |
| 4 | `3bc6e1bf` | Admitted | 0 | 0 | 93.090 | $0.00978880 |
| 5 | `c5519526` | Admitted | 1 from `$.summary` | 0 | 84.378 | $0.00953461 |
| 6 | `d288e3bf` | Admitted | 0 | 0 | 137.454 | $0.01570711 |
| 7 | `0bb8d71b` | Admitted | 0 | 0 | 99.387 | $0.01111576 |
| 8 | `fca442a4` | Admitted | 0 | 0 | 50.335 | $0.00657514 |
| 9 | `70725b06` | Generation schema failure | 0 | 0 | 65.701 | $0.00696568 |
| 10 | `0a3cf663` | Admitted | 0 | 0 | 44.706 | $0.00505620 |

Harborlight admitted **9/10**. Request 9 ended with `generation_output_schema_invalid` after field repair failed. Its terminal draft had five refs against a four-ref maximum at `topics[0].recommendation.refs` and measured 170/160 at `topics[1].whyNow`. Its summary was within the cap. Request 5 shortened a 1,221-character summary by one sentence. No scalar-bound citation removals or summary model rewrites occurred. Review time totaled 12m 57.938s and review spend was **$0.09234516**.

#### Northstar

| Request | Run ID prefix | Outcome | Scalar sentences dropped | Summary rewrites | Seconds | Review USD |
| --- | --- | --- | --- | ---: | ---: | ---: |
| 1 | `544b13a8` | Generation schema failure | 0 | 0 | 83.180 | $0.01215615 |
| 2 | `95f83565` | Admitted | 2 from `$.summary` | 0 | 89.653 | $0.01911680 |
| 3 | `7c4966c4` | Admitted | 1 from `$.summary` | 0 | 53.936 | $0.00952563 |
| 4 | `7305e4c9` | Generation schema failure | 1 from `$.summary` | 0 | 117.557 | $0.01686461 |
| 5 | `5437bc2a` | Admitted | 1 from `$.summary` | 0 | 91.224 | $0.01355565 |
| 6 | `18c817f0` | Admitted | 0 | 0 | 67.095 | $0.01219896 |
| 7 | `124f5960` | Admitted | 0 | 0 | 50.385 | $0.01038063 |
| 8 | `74bca699` | Admitted | 1 from `$.brief` | 0 | 46.595 | $0.00940089 |
| 9 | `5be25227` | Admitted | 2 from `$.summary` | 0 | 54.159 | $0.01063813 |
| 10 | `3e5e20e9` | Admitted | 1 from `$.summary` | 0 | 65.869 | $0.01214646 |

Northstar admitted **8/10**, up from 2/10 in the previous warm run. Request 1 ended with `generation_output_schema_invalid` after the existing field repair failed to resolve a 175/160 `topics[0].whyNow`. Request 4 ended with the same code because invalid ref cleanup left zero refs against the minimum of one at `topics[0].recommendation.refs`. Its field repair also failed. Thirteen Generation attempts removed nine scalar sentences. Five admitted requests shortened a summary at least once, and request 8 shortened its brief. The study used zero live summary model rewrites. All 50 historical-version offers had current digests, and 39 of those exact versions reached committed snapshots. Neither cohort made preparation calls during the review requests. Northstar review time totaled 11m 59.653s and review spend was **$0.12598391**.

### Quality and budget

Support is the per-brief share of claims the scorer found supported, averaged equally across briefs. Historical coverage gives one point to a present finding and half a point to a partial finding. The all-request means count each failure as zero. Scorer and prompt fingerprints matched the prior 32/40 calibration. The rubrics retained five Northstar findings and 14 Harborlight findings.

| Cohort | Admission | Support on admissions | Support over all 10 | Historical coverage on admissions | Historical coverage over all 10 |
| --- | ---: | ---: | ---: | ---: | ---: |
| Northstar previous warm run | 2/10 | 63.73% | 12.75% | 50.00% | 10.00% |
| Northstar with scalar fit | **8/10** | **90.03%** | **72.03%** | **68.75%** | **55.00%** |
| Harborlight previous fit run | 10/10 | 84.40% | 84.40% | 73.93% | 73.93% |
| Harborlight with scalar fit | **9/10** | **79.39%** | **71.45%** | **72.62%** | **65.36%** |

Across admitted claims, Northstar scored 110/123 supported and Harborlight 101/126. Across both cohorts, deterministic fit removed nine summary sentences and one brief sentence. All three terminal failures involved other schema fields. No live request needed the summary rewrite, which was exercised through the production transport with a stubbed provider in the isolated tests.

Northstar scoring settled at $0.01691367 and Harborlight scoring at $0.03720070. The scorer rejected one Northstar finding response with an invalid excerpt ID. It retried that batch and reused the verified earlier results. Across both cohorts, preparation, reviews, and scoring settled at **$0.27815004** under the **$5** cap, with zero outstanding reservations, unresolved requests, or cap refusals.

The presentation demo was restored from its checksum-verified two-week baseline at code pin `60b34659ed964ca7e1976e62ca68fd42f3eba2a6`. Authenticated verification at `2026-12-06T01:39:38.169Z` showed the November 23 approved plan with two accepted agent results and the November 30 unapproved draft with six prior tasks.

The isolated worktree retains `scalar-fit-study-summary.json`, both Generation journals, the historical source trace, the cohort settings provenance, and the scoring and usage receipts under `test-output/scalar-fit/live`. Suite and demo-reset receipts are under `test-output/scalar-checks`.

## Pre-PR integration after the 7973ffb4 audit

The integration started from remote Vantage `7973ffb4698989725d20b85ce29d87a9ab6b6af5` and remote main `2794a51d9d7d4714bb109aec52f7356baaea99ef`. Merge commit `3e85fc347036f84cf09789024b76c2364f1d00ae` has those two parents, in that order.

| Conflict block | Resolution |
| --- | --- |
| CI integration job | Kept main's dedicated scheduler-inclusive and pipelines test steps and supplied their database from Vantage's dynamic fixture setup. Kept Vantage's LLM/store coverage, reviewed trigger parity, and natural Jest exit. |
| Model scope coverage, imports | Combined main's `resolveAgentChatModel` matcher with Vantage's `resolver` matcher. |
| Model scope coverage, exemptions | Kept main's scheduler exemption. Dropped the obsolete overview and triage exemptions after verifying the merged service entry points no longer reach those models. |
| Worker registrations | Kept main's scheduler handlers and added Vantage's execution, sweep, heartbeat, and digest work. |
| ESLint ignores | Kept main's landing export and agent metadata excludes, with Vantage's test output exclude. The merged file also retains scheduler dependency boundaries and Vantage's TypeScript project service. |
| LangChain port | Kept main's call signature without invoke options when no signal is supplied. Reapplied Vantage's signal forwarding and abort checks before dispatch and after response. |
| LangChain test transport fixture | Kept main's capture of complete invoke options. |
| LangChain no-signal test | Retained main's assertion that the transport receives no options. |
| LangChain late-abort test | Asserted Vantage's forwarded signal via the merged options capture and retained the late-response rejection test. |

Main's 7 engine and 63 product journal entries and their SQL and snapshots were preserved. The four Vantage engine migrations and seventeen Vantage product migrations follow those entries under stamps `20261206000001` through `20261206000021`. The Vantage tags had been applied only to local simulated demo databases, so renumbering did not alter any production migration ledger. Rebuilt the Vantage snapshot chains on the corresponding main snapshots and regenerated both terminal snapshots from the merged TypeScript declarations. Journal totals are 11 engine and 80 product. The path-sensitive guard emitter and SQL fixtures point to the new tags. The historical failure-retention data repair moved from the renumbered migration to a registered backfill. The old simulated seed-extraction checksum exceptions were removed along with the original tags.

The disposable PostgreSQL 16 jobs passed engine-only and both-set fresh migration checks, repeat no-op checks, the main-to-merged upgrade, and physical parity with TypeScript plus reviewed guard DDL. The normalized fresh, upgraded, and reconstructed schema dumps are identical across 5,516 lines. Drizzle generation reported no schema changes for either set. The merged web production build passed with the dependency warning for the document converter. The merged worker started locally with the scheduler enabled and returned HTTP 200 from health and readiness. No deployment was run.

The merged-baseline package, pipeline, and worker suites finished with 4,218 passed and 26 skipped. Four packages reported no test files. The Windows company-search replay test initially failed to spawn the pnpm command shim. The test now invokes the CLI through Node when the package manager supplies its entrypoint. Its original assertions, focused rerun, and full pipeline rerun passed. Web Jest passed 11,871 tests with 6 skipped across 874 passing suites. Jest exited on its own with zero reported open handles.

### Live smoke

`EMBEDDING_SECRETS_KEY`

No provider requests or smoke services were started. Settled and reserved spend were both $0 under the $3 cap. Northstar and Harborlight remain unverified live.

### Required scalar fitting

Every required scalar can now use the existing one-call rewrite allowance when no complete sentence fits. The call receives the generated draft, one field path, and its existing character cap. It keeps the 20-second-or-remaining deadline and pre-dispatch authority check. The patch can replace only that scalar and prune references used solely by its removed text. Candidate validation and Judge remain required. A draft needing multiple single-field rewrites fails closed before a repair send. Sentence boundaries conservatively reject markers for abbreviations, initials, decimals, and numbered items. The unchanged limits and the rewrite behavior passed 175 focused tests, then the full pipeline rerun passed 1,687 tests with 18 skipped on the fit commit.

### Folder lock order

Folder rename and delete lock the affected document rows in numeric order, take their exclusive source fences, and then lock the permission epoch before the ACL callbacks run. Mutations use the captured document set and abort with HTTP 409 when it changes. Review and document readers already acquire source fences before the epoch. Context policy and preference writes now follow that order too.

The PostgreSQL regression held an actual document reader at the source fence while a separate connection renamed a restricted folder. The writer waited before its ACL callback and the reader and rename both completed. The test failed its lock-order assertion with the original folder code. The combined branch passed 104 focused web tests across seven suites against a disposable fixture, with natural Jest exit.

### Presentation reset copy

The inactive two-week baseline was copied into local database `vantage_demo_prepr_20261206`. The old simulated ledger checksums were verified before retagging that copy and applying the remaining engine and product migrations. Seven catalog definitions restored with an equivalent but differently printed form were rebuilt inside the copy from their tracked migration SQL. The resulting catalog matches the fresh PostgreSQL 17 merged database across all 5,516 normalized lines. November 23 retains approved plan v3 with two completed results. November 30 retains unapproved plan v1 with six proposed tasks. No provider attempts are pending.

The serving presentation remains on its existing database. Both restored reviews contain legacy authority snapshots, and the merged reader requires regeneration before it can display them as current. The reset copy preserves the original stored identities for that handoff.

### Final verification

The combined checkout passed workspace typecheck, ESLint with the 10,240 MB CI setting and zero errors, and the production web build. The PostgreSQL 17 worker probe returned HTTP 200 from both health and readiness. Engine and product journal checks, DDL-only checks, and fresh, upgraded, and reconstructed schema parity passed. A disposable PostgreSQL probe verified that the extracted retention backfill resumes by cursor, clears legacy failed traces, preserves existing diagnostics, and preserves accepted payloads.

## Merged-head admission follow-up

### Authentication and numeric diagnosis

The archived JWT signing key caused the earlier HTTP 500 before a Vantage request was authorized. Commit `83a1417f12e5` maps the specific Better Auth failure to `AUTH_SESSION_SIGNING_KEY_UNAVAILABLE`. The production probe reproduced that code, and the fixture key refresh restored successful session reads. The auth commit is on the remote branch.

The failed Northstar run `91d578ce-3606-48d4-9047-56f480e81e88` recorded `invalid_numeric_derivation` on both Generation attempts. The first attempt had exactly one structured derivation at `keyFigures[0].value` with two operands. The second had a two-operand derivation at `keyFigures[0].value` and a one-operand derivation at `keyFigures[1].value`. The validator stopped at the first mismatch. The failed run has no stored draft ciphertext. The journals retain only lengths, reference counts, and failure codes, so the exact second index, operation, operands, and displayed result are unavailable. The first fit recorded zero drops. The second dropped one summary sentence and one invalid conflict citation. Neither performed the arithmetic comparison. The only source of the reported error recomputes the display from the inputs after checking that they match the cited sources.

An offline construction from the same study registry resolved identical effective Generation settings at `7973ffb46989` and after merge `3e85fc347036`.

| Setting | Before and after |
| --- | --- |
| Route and deployment | `vision` → `writing` → `gpt-6-luna` |
| Effective reasoning | `none`, fixed by the fixture registry |
| Output and response mode | 8,000 tokens, strict JSON schema, streaming disabled |
| Timeouts | 90 seconds per Generation, capped by remaining time in the five-minute review after preparation. The local relay has a separate 180-second upstream cap. |
| Attempts | No transport retries. The recovery policy allows up to two Generation attempts. |
| Abort | Structured attempts check before and after dispatch authorization, pass the signal to transport, and race the review deadline. |

Generation calls the structured-attempt transport directly. The LangChain agent-port merge change omits invoke options when no signal is present. It preserves the supplied signal and abort checks in the agent port. This establishes the effective local request settings without a new provider call. It cannot establish the Azure resource's historical internal configuration.

### Changes and verification

- `981611114425` uses the same existing arithmetic and tolerance in fit, validation, and compaction. A mismatched optional figure is removed with its path and the `invalid_numeric_derivation` reason. A retained figure with an over-limit required value and supported operands uses the existing draft-only single-field rewrite. Its replacement still has to pass the arithmetic validator. Tests cover all four operations, a separate required field rewrite after an optional drop, and a rejected rewrite without a Judge send. Required prose carries no structured derivation operands.
- `c64d1365be93` keeps ICU boundaries and rejects ambiguous endings using an expanded suppression list and conservative fragment rules. It covers the re-audit's `Atty.` and `Assoc.` examples, cited fragments, earlier complete prefixes, initials and decimals.
- `8994754096c3` locks tenant-scoped watched document rows in ID order, then their source fences, then the permission epoch and fresh actor authority. Missing and inaccessible sources share the existing `source_not_offered` response. Real two-connection regressions cover both rename and delete against a watch save. The lock tests failed when the route omitted the prelock and passed with it.
- The re-audit's independent finding about concurrent document placement into a moving restricted folder remains open. The two requested re-audit fixes do not close that PR gate.

The focused fitter and review suites passed 165 tests. The full pipeline suite passed 1,695 tests with 31 skipped after applying CI-equivalent `core.autocrlf=false` to the test process. With the machine's normal Windows CRLF setting, an unrelated detached-worktree fixture expected LF. The real database watch and folder verification passed 23 tests across four suites before tightening the ID guard. Ten focused tests passed afterward, including the overflow and inaccessible-ID cases.

Scoped lint passed with a 10,240 MB heap. The production web build and its typecheck passed. The build reported the existing document-converter import warning.

The first Northstar review admitted before the smoke runner stopped on its incorrect assumption that the public snapshot had a `weekStart` field. The response exposes `week`. The resumed runner verified the saved brief's active ID, tenant, owner, week, and journal. It counted the review once and used its database reservation-to-acceptance time for the duration. The original stop receipt remains in the local evidence.

### Explicit deployment settings

Set the following names explicitly on the web and worker runtimes that execute reviews. Resolve the route aliases in the deployment's configured model registry. The shared Judge override is local smoke configuration.

- `VANTAGE_WEEKLY_REVIEW_ENABLED`
- `VANTAGE_WEEKLY_REVIEW_GENERATION_ROUTE`
- `VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE`
- `VANTAGE_TOPIC_FIRST_DIGEST_ROUTE`
- `VANTAGE_TOPIC_FIRST_EXPLORATION_ROUTE`

### Live smoke batch

Tested code HEAD `8994754096c325e88e5c7ca3900dc137e362ee50`. The Northstar and Harborlight fixtures are synthetic. Scores use an offline rubric and a live semantic scorer on admitted briefs. The cohort averages are macro averages across briefs. Failed requests contribute zero in the all-request columns.

| Cohort | Admitted / attempted | Support on admitted | Historical coverage on admitted | Support on all requests | Historical coverage on all requests |
| --- | --- | --- | --- | --- | --- |
| Northstar | 5/5 | 55.42%–95.42% | 40.00%–80.00% | 55.42%–95.42% | 40.00%–80.00% |
| Harborlight | 3/5 | 59.84%–93.17% | 48.81%–82.14% | 35.90%–55.90% | 29.29%–49.29% |

Northstar has 2 admitted briefs without a valid score. The scored-only support and coverage were 92.36% and 66.67%. The table shows the possible ranges with each unscored brief bounded from 0% to 100%.

Harborlight has 1 admitted brief without a valid score. The scored-only support and coverage were 89.76% and 73.21%. The table shows the possible ranges with each unscored brief bounded from 0% to 100%.

| Request | Admission and failure reason | Fit changes by generation | Support | Historical coverage | Duration | Review + score spend |
| --- | --- | --- | --- | --- | --- | --- |
| Northstar 1 | Admitted | G1 1 invalid ref removed, `$.topics[1].whyNow` rewrite applied | Unmeasured | Unmeasured | 68.7 s | $0.01655446 |
| Northstar 2 | Admitted | G1 2 sentences dropped, 2 miscomputed figures dropped / R1/G1 none | 94.12% | 80.00% | 99.8 s | $0.02075855 |
| Northstar 3 | Admitted | G1 2 invalid refs removed, 1 sentence dropped, `$.topics[0].whyNow` rewrite applied | 88.24% | 70.00% | 99.8 s | $0.01731071 |
| Northstar 4 | Admitted | G1 1 invalid ref removed, 1 sentence dropped | Unmeasured | Unmeasured | 53.9 s | $0.01264858 |
| Northstar 5 | Admitted | G1 2 sentences dropped / R1/G1 3 sentences dropped | 94.74% | 50.00% | 155.6 s | $0.02548409 |
| Harborlight 1 | Admitted | G1 `$.topics[1].whyNow` rewrite applied / R1/G1 none | 92.86% | 78.57% | 101.3 s | $0.01606270 |
| Harborlight 2 | Admitted | G1 none / R1/G1 1 invalid ref removed | Unmeasured | Unmeasured | 98.8 s | $0.01534038 |
| Harborlight 3 | Admitted | G1 none / R1/G1 none | 86.67% | 67.86% | 95.2 s | $0.01619162 |
| Harborlight 4 | Failed `judge_admission_failed` (`judge_metric_temporal_below_threshold`, `judge_verdict_fail`) | G1 none / G2 none | Unmeasured | Unmeasured | 76.3 s | $0.00771672 |
| Harborlight 5 | Failed `scalar_rewrite_failed` | G1 2 unsupported items dropped, 4 invalid refs removed / R1/G1 none / G2 `$.topics[0].whyNow` rewrite failed | Unmeasured | Unmeasured | 113.0 s | $0.01194963 |

Batch estimated spend $0.15138273. Cumulative estimated spend $0.17246210 settled plus $0.00000000 reserved on the $3.00000000 cap, before any demo regeneration. Unresolved provider requests 0.

Score-only retries spent $0.00863471 and preserved all review admissions. Some scorer output remained invalid.

The four-of-five gate failed, so no demo cutover was attempted.

Harborlight 4 missed the Judge's temporal threshold. Harborlight 5 missed critical expectations and coverage on both its initial candidate and the revision. Its regenerated draft then had 179 characters in `$.topics[0].whyNow` against a cap of 160. The bounded rewrite call returned HTTP 200, but the rewritten result failed admission with `scalar_rewrite_failed`. All ten review requests reached a stored terminal status.

Northstar 1, Northstar 4, and Harborlight 2 remained unscored after two extra scoring attempts each because the scorer returned invalid excerpt IDs. Harborlight 3 recovered on its first extra scoring attempt. These are scorer-output errors and leave the persisted admission outcomes intact.

Harborlight's 3/5 admission missed the gate. The archived demo signing key stayed in the inactive two-week clone. Regeneration, UI checks, and cutover were skipped. Port 3393 had no listener in this session.

Content-free per-run fit and decision records are retained locally in `test-output/prepr-integration/live-resume/batch-8994754096c3/batch-terminal.json`. The separate score receipts are in `test-output/prepr-integration/live-resume/score-retry-8994754096c3/score-reconciled-terminal.json`.

## Bounded rewrite, scorer recovery, and presentation verification

### Scope and rewrite evidence

The interval `8994754096c3..9cae517bcdc9` changes only this engineering report. There were no affected code suites for that interval.

Harborlight request 5 in the merged smoke attempted `$.topics[0].whyNow` at 179 characters against the 160-character field limit. The provider returned HTTP 200 with finish reason `stop`, 40 output tokens, zero reasoning tokens, and 1,098 ms of upstream time. The application retained `scalar_rewrite_failed`. It did not retain the returned text, character count, parser exception, or refusal marker. The receipt shows a completed transport response. It gives no evidence that a timeout caused the failure. The 179 count describes the original field.

Commit `d637fe044` names the exact path, existing cap, and current character length in the rewrite prompt. A strict, bounded response envelope lets the application try the existing sentence fitter on an over-limit return. The original schema cap, reference restrictions, dispatch deadline, and evidence validation still apply. A result with no complete fitting sentence fails closed. Thirteen new tests cover the prompt, fitting and over-limit responses, citation preservation, malformed fields, refusal, and timeout.

The ten merged-smoke requests sent four fields to scalar rewrite, all `whyNow`. Northstar 1, Northstar 3, and Harborlight 1 succeeded. Harborlight 5 failed. The earlier paired cohorts sent zero summary rewrites across 20 requests and 31 Generation attempts. Those cohorts could rewrite summaries only. The broader field scope and varying model drafts prevent attributing the increase to abbreviation suppression.

### Scorer recovery and verification

Commit `fd0c6f2dd` validates excerpt IDs against evidence offered to that item and re-asks an affected batch once with explicit allowed IDs. It preserves prior batches and revalidates the replacement. Scoring formulas, rubrics, and admission are unchanged. The three saved briefs were rescored on their original admitted snapshots. Both Northstar briefs used the new correction path. Harborlight 2 scored on its first batch sequence.

The offline scorer suite passed 83 tests. The full pipeline suite passed 1,708 tests with 31 skipped under CI-equivalent LF handling. Pipelines typecheck and scoped lint passed. The production web build passed with the existing document-converter warning. Live code HEAD was `b9187077fdfb0e1dbf86f4e9bf45d9be5049348b`.

### Regenerated presentation

The readiness check verified 11 engine and 80 product migration entries in `vantage_demo_prepr_20261206`. The archived JWT signing key was cleared in that clone. The original staging request stopped in gathering before creating a review or sending a model request. A sealed diagnostic traced the exception to decryption of the cloned Vantage settings. The established presentation startup loader supplied the clone's encryption key and preserved its encrypted data. The corrected probe reached preparation with eight missing digests in the November 23 candidate set. Its local worker was disabled. The clone reused 13 cache entries from the matching synthetic Harborlight fixture after checking company, folder, version, body hash, title hash, and digest format. The prewarm also initialized 12 missing source fences and made zero provider calls.

| Week | Model attempts | New accepted review | UI verification |
| --- | --- | --- | --- |
| November 23 | Attempt 1 failed `scalar_rewrite_failed`. Attempt 2 admitted. | `543ccd5f-8ffd-4f66-b547-6448ebfc6ca2` | Visible on 3408 and 3393 |
| November 30 | Attempt 1 admitted. | `5a8e2f20-87ca-4161-ab6c-45aa24e88be6` | Visible on 3408 and 3393 |

The first browser pass exhausted the temporary database role's 12 connections. The verifier repeated authenticated API and browser checks of the two saved briefs after raising the demo role limit to 32. That verification made no review or provider calls. Both visible headlines matched the authorized API responses on staging port 3408 and the serving demo on port 3393. The serving relay is sealed. Demo regeneration cost $0.02663038.

### Rescored briefs

| Saved review | Support | Historical coverage |
| --- | --- | --- |
| Northstar 1 | 87.50% | 90.00% |
| Northstar 4 | 78.57% | 70.00% |
| Harborlight 2 | 73.33% | 82.14% |

Northstar merged-smoke support and coverage were 88.63% and 72.00% on admitted briefs, and 88.63% and 72.00% over all five requests.

Harborlight merged-smoke support and coverage were 84.29% and 76.19% on admitted briefs, and 50.57% and 45.71% over all five requests.

### Harborlight across all cohorts

| Cohort | Admission | Support on admitted | Coverage on admitted | Support on all | Coverage on all |
| --- | --- | --- | --- | --- | --- |
| Scalar fit (`f17cf3b27120`) | 9/10 | 79.39% | 72.62% | 71.45% | 65.36% |
| Merged smoke (`8994754096c3`) | 3/5 | 84.29% | 76.19% | 50.57% | 45.71% |
| New smoke (`b9187077fdfb`) | 5/5 | 80.62% | 70.00% | 80.62% | 70.00% |
| Combined | 17/20 | 80.61% | 72.48% | 68.52% | 61.61% |

Scores give each brief equal weight. Failed admissions contribute zero over all requests.

| Cohort | Request | Outcome | Support | Historical coverage |
| --- | --- | --- | --- | --- |
| Scalar fit (`f17cf3b27120`) | 1 | Admitted | 93.75% | 75.00% |
| Scalar fit (`f17cf3b27120`) | 2 | Admitted | 71.43% | 75.00% |
| Scalar fit (`f17cf3b27120`) | 3 | Admitted | 76.92% | 71.43% |
| Scalar fit (`f17cf3b27120`) | 4 | Admitted | 92.31% | 67.86% |
| Scalar fit (`f17cf3b27120`) | 5 | Admitted | 61.54% | 75.00% |
| Scalar fit (`f17cf3b27120`) | 6 | Admitted | 72.73% | 71.43% |
| Scalar fit (`f17cf3b27120`) | 7 | Admitted | 87.50% | 78.57% |
| Scalar fit (`f17cf3b27120`) | 8 | Admitted | 83.33% | 71.43% |
| Scalar fit (`f17cf3b27120`) | 9 | `generation_output_schema_invalid` | Unmeasured | Unmeasured |
| Scalar fit (`f17cf3b27120`) | 10 | Admitted | 75.00% | 67.86% |
| Merged smoke (`8994754096c3`) | 1 | Admitted | 92.86% | 78.57% |
| Merged smoke (`8994754096c3`) | 2 | Admitted | 73.33% | 82.14% |
| Merged smoke (`8994754096c3`) | 3 | Admitted | 86.67% | 67.86% |
| Merged smoke (`8994754096c3`) | 4 | `judge_admission_failed` | Unmeasured | Unmeasured |
| Merged smoke (`8994754096c3`) | 5 | `scalar_rewrite_failed` | Unmeasured | Unmeasured |
| New smoke (`b9187077fdfb`) | 1 | Admitted | 80.00% | 71.43% |
| New smoke (`b9187077fdfb`) | 2 | Admitted | 84.62% | 71.43% |
| New smoke (`b9187077fdfb`) | 3 | Admitted | 76.92% | 67.86% |
| New smoke (`b9187077fdfb`) | 4 | Admitted | 84.62% | 75.00% |
| New smoke (`b9187077fdfb`) | 5 | Admitted | 76.92% | 64.29% |

| New request | Deterministic fit and rewrite | Review duration |
| --- | --- | --- |
| 1 | G1 2 `invalid_citation_ref` | 66.2 s |
| 2 | G1 none | 40.3 s |
| 3 | G1 none | 52.0 s |
| 4 | G1 `$.topics[1].whyNow` rewrite applied / R1/G1 none | 80.9 s |
| 5 | G1 none | 57.2 s |

### Meter and receipt references

The prior three scores cost $0.01063740. The new five reviews and scores cost $0.05791776.
Cumulative post-tracked spend was $0.26764764 settled and $0.00000000 reserved against the $3 cap. Unresolved provider requests 0.

Local content-free attempt receipts are under `test-output/prepr-integration/live-resume` in `score-retry-b9187077fdfb`, `demo-b9187077fdfb`, and `batch-b9187077fdfb`.

## Pre-PR fitter follow-up

### PostgreSQL connection budget for the PR description

At one replica each, the web process can open **25** connections (10 for the application engine, 5 for route auth, 5 for middleware auth, and 5 for middleware queries). The worker can open **10** and self-hosted Inngest **10**, for **45** combined. Vantage shares the web and worker engines and Inngest. It adds no pool. The per-engine digest limiter permits up to six concurrent short database transactions, and the permit ends before the provider wait. [Web pool](../../packages/store/src/db/index.ts#L38) · [Auth pool](../../apps/web/src/server/auth/index.ts#L72) · [Middleware pool](../../apps/web/src/middleware.ts#L132) · [Worker engine](../../apps/worker/src/main.ts#L74) · [Digest limiter](../../apps/web/src/server/vantage/weekly-review-topic-run.ts#L87) · [Inngest pool](../../docker-compose.prod.yml#L194)

The SeaweedFS filer allows another **100** connections on the same PostgreSQL server. The configured maxima total **145** against the server limit of **100**, before migrations, administrative access, or extra replicas. These are configuration ceilings. For the senior reviewer, consider smaller per-process pools with headroom for peak traffic and migrations, or a PostgreSQL pooler after checking transaction mode and prepared-statement compatibility. Production settings were left as deployed. [Server and Inngest settings](../../deploy/compose.yml#L671) · [Filer pool](../../docker/filer.toml#L14)

### Fitter regression checks

The shared numeric check parses one signed value and recomputes the declared operation from the exact cited operands using decimal arithmetic. It rounds half away from zero at the displayed precision. Ratios expressed as percentages use the usual factor of 100. The three audit counterexamples now fail the final validator and drop from optional figures in the fitter. The retained required-value path still gets one bounded rewrite and must pass the same final validation. The operands carry scalar values and refs, so the check cannot independently infer a unit from an operand. [Numeric rule](../../pipelines/src/vantage/weekly-review-source-numbers.ts)

The sentence fitter treats a period after a capitalized token of one to five letters, including internal periods, as ambiguous. It and the rewrite check reject unfinished function-word endings. The rewrite checks both shorter replies and the result of trimming a long reply. Unchanged under-cap text retains the schema's existing allowance for fields that are naturally phrases or labels. [Sentence check](../../pipelines/src/vantage/weekly-review-sentences.ts) · [Bounded rewrite](../../pipelines/src/vantage/weekly-review-summary-rewrite.ts)

### Offline replay before any live provider request

The last 40 cohort requests comprise 20 Northstar and 20 Harborlight. There are 32 stored accepted briefs and eight failures whose journals retain diagnostics without draft text. The inspected artifacts contain no raw pre-fit drafts. Replay used the persisted reports and their frozen sources, removing only the server-added topic IDs before checking the report schema. Both fitters and both validators passed all 32 reports with no output differences, item drops, or new rewrite requests. This replay cannot establish what either fitter would have done to the discarded drafts.

Separately, the new completion check screened all **975 nonempty scalar fields**, including all **32 summaries**. A review of the flagged endings found **13 complete texts** that the rule would reject if applied to every field (1.33%). These were 12 recommendation calls and one title. All ended in the adverb `yet`, which has a conjunction sense. No summary was flagged. The local receipt records the method and per-case data at `test-output/prepr-fit-blockers/offline-cohort-replay.json`.

Verification on product commit `f02e85a0a293` passed **1,783** pipeline tests with 31 skipped, **34** targeted web tests across 4 suites, the pipelines typecheck, and ESLint on the changed TypeScript files with the CI memory setting. The first pipeline run failed an unrelated Git fixture on Windows CRLF conversion. The rerun used process-local `core.autocrlf=false`, matching the fixture's LF assertion. The arithmetic suite includes 4,000 seeded property cases and integration checks against the three audit counterexamples.

### Live cohorts

The production build for `f02e85a0a293` passed. The separate loopback fixture clones used the historical archive and rubric for each cohort. Preflight matched the active review identities and found 206/206 Northstar and 13/13 Harborlight eligible digests ready. All review routes used the benchmark's `gpt-6-luna` deployments. The offline scorer used the frozen excerpts and the same historical findings rubric. Cohort support and weighted coverage are macro averages per brief. Failed admissions count as zero in all-request averages.

| Cohort | Admission | Support, admitted | Coverage, admitted | Support, all requests | Coverage, all requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| Northstar | 5/5 | 85.25% | 70.00% | 85.25% | 70.00% |
| Harborlight | 5/5 | 79.86% | 75.00% | 79.86% | 75.00% |

| Request | Outcome | Support | Historical coverage | Review duration | Review + score spend | Fit drops in the admitted candidate |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Northstar 1 | Admitted | 83.33% | 40.00% | 41.5 s | $0.01314927 | None |
| Northstar 2 | Admitted | 93.75% | 80.00% | 44.3 s | $0.01214497 | 1 unsupported items, 2 invalid refs, 2 sentences |
| Northstar 3 | Admitted | 100.00% | 70.00% | 73.0 s | $0.01819199 | 2 sentences |
| Northstar 4 | Admitted | 70.59% | 60.00% | 139.1 s | $0.03333311 | 1 unsupported items, 4 invalid refs, 1 sentences |
| Northstar 5 | Admitted | 78.57% | 100.00% | 96.4 s | $0.02313387 | 1 invalid refs, 2 sentences |
| Harborlight 1 | Admitted | 84.62% | 82.14% | 39.8 s | $0.00971925 | None |
| Harborlight 2 | Admitted | 92.31% | 57.14% | 41.4 s | $0.00974649 | None |
| Harborlight 3 | Admitted | 73.33% | 78.57% | 48.0 s | $0.01038312 | 2 invalid refs |
| Harborlight 4 | Admitted | 82.35% | 82.14% | 109.8 s | $0.01959538 | 1 invalid refs |
| Harborlight 5 | Admitted | 66.67% | 75.00% | 97.4 s | $0.01819389 | 3 invalid refs |

Across all Generation attempts, four Northstar runs dropped ten sentences. Harborlight dropped eight invalid refs across three runs. The provider journal recorded zero scalar rewrite calls in either cohort. The rewrite repair and fail-closed paths were exercised by the offline tests.

The ten reviews and scores spent **$0.16759134** at the configured rates ($0.13608134 for reviews and $0.03151000 for scoring). The cumulative ledger settled **$0.44821568** against the **$3** cap, with zero unresolved reservations and **$2.55178432** remaining. The batch receipt records each attempt and score under `test-output/prepr-fit-blockers/cohort/batch-f02e85a0a293/batch-terminal.json`. The demo resumed on port 3393 with the original database and its worker ready after a 15 minute 39 second pause for exclusive ledger access.

## December 7 main merge

Removed terminal `yet` from the incomplete-ending list in `89f1f3e5e`. The offline replay used the same 40 run receipts, 32 stored reports, frozen inputs, and **975** scalar fields, with corpus SHA-256 `3a41d367b601a4cb4a04e52eb230ccb83577f61435b9ebcdf1f13d557ddf0239`. False rejections fell from **13 to 0**. All 32 stored reports still validated and the actual fitter outputs matched the prior replay. The other eight requests retained diagnostics only. This screen used zero provider calls.

Merge `da1874d687e23ec031e987e398be555a92252a67` has first parent `89f1f3e5e908f1c3cf3f8f534621fc83e1166cf0` and second parent `108c0d28f95aaad54c284eeef200ad5e6bb8cdac`, the fetched `origin/main`. The only conflicted path was `apps/web/src/lib/authz/scope.ts`. Five blocks reconciled main's lower-latency document-scope lookup with Vantage's transactional reads.

| Conflict | Resolution |
| --- | --- |
| Restricted folders and documents | Kept main's single round of batched reads. The restricted-folder and restricted-document selects use the supplied executor. |
| Caller group lookup | Kept main's parallel group lookup and removed the previous sequential lookup. The group select uses the same executor. |
| Grant resolution | Kept main's split of matching grants into restricted-item grants and inherited-restriction exceptions. |
| Grants into inherited restrictions | Reused the folder and document grants already fetched in the initial batch. |
| Grant query helper | Kept main's group-membership SQL subquery and principal matching. The helper receives the same executor for both grant selects and the nested group select. |

The workspace model-scope coverage test auto-merged with main's Prospects inventory and Vantage's resolver coverage. The pipeline manifest retained both main's distribution draft exports and Vantage's source and publication exports. [Merged scope resolver](../../apps/web/src/lib/authz/scope.ts#L69)

Main's **14 engine** and **126 product** SQL and snapshot files are byte-identical and its **7 engine** and **63 product** journal entries are an exact prefix. The merge also preserves every prior Vantage migration byte and all **11 engine** and **80 product** journal entries. No migration numbers changed, so the demo database rebuild condition did not apply.

On disposable PostgreSQL 16, the engine-only and full fresh installs passed. An install at exact main head upgraded to the merge head and reran as a no-op. The CI schema reconstruction and reviewed trigger DDL matched the fresh and upgraded databases across 5,516 normalized lines. Both schema-generation probes produced no new migration. The journal checks and three DDL tests passed.

Workspace typecheck passed with an 8 GB heap. Full ESLint passed with the CI 10 GB heap, zero errors, and 26 warnings. The production build exited zero and generated all 216 pages. The build log includes the existing document-converter import warning and an auth resource-seeding retry from the closed loopback database used during the build. Authenticated runtime preflight uses migrated fixture databases. The merged worker started against its own migrated fixture with the scheduler enabled. Both `/healthz` and `/readyz` returned HTTP 200, with zero dead outbox events and zero provider calls.

All 20 non-web Node test commands, including the standalone document converter, exited successfully. They recorded **4,521 passed** and **26 skipped** across 249 passing test files and one skipped file. Three package commands discovered zero test files. The pipeline suite exercised the PostgreSQL Vantage action-integrity test and the scheduler suite exercised the PostgreSQL resilience tests.

The full web Jest run recorded **12,040 passed** and **8 skipped** across 888 passing suites and six skipped suites. It exited on its own. The main authorization integration suite passed all ten cases, including group and role grants into inherited restrictions. The initial local harness supplied a placeholder key that opted into the paid Mindmap embedding test and used an alias the Vantage fixture guard rejects. The final run used the exact CI fixture database name, excluded the opt-in embedding keys, and made zero paid calls. The test fixtures were removed.

| Live review at the merge commit | Outcome | Review duration | Post-tracked spend |
| --- | --- | ---: | ---: |
| Northstar `54220283-c259-472b-b7a9-cc34dce441a2` | Admitted | 101.688 s | $0.01824004 |
| Harborlight `56e561f0-ca8a-48df-8e3e-e142844f6397` | `judge_admission_failed` | 153.889 s | $0.01587603 |

One review was requested per cohort. Harborlight's Judge reported a missed critical expectation and below-threshold coverage before the final retry returned an invalid judgment. All 21 provider calls across both reviews returned HTTP 200. The two reviews added **$0.03411607** with no separate scoring calls. The cumulative ledger settled **$0.48233175** against the **$3** cap, with **$2.51766825** remaining and zero unresolved reservations.

The serving demo resumed after a 4 minute 54 second ledger handoff. Port 3393 returned HTTP 200 at sign-in, with the worker ready on its original presentation database. The live review results above come from disposable fixtures on the merge build. Local receipts are under `test-output/dec07-main-merge` and `test-output/vantage-main-smoke/cohort`.

## December 7 final audit fixes

The branch started at audited commit `d56e271138ab489b7d24d75c7b121671fb19ffe7`. The live Mindmap test and its key-presence gate came from main. Commit `492fafbc94becb2a2de507b1a48e45eefcb5187c` requires the exact process flag `RUN_LIVE_EMBEDDING_EVAL=1` before the suite looks for credentials. The regression loads the actual suite in child Jest with a synthetic key and intercepts fetch. For both an unset flag and `0`, it observed zero requests and all three live cases skipped. The probe traps any attempted dotfile lookup. The prior audit's historical placeholder transport remains unverified. [Live suite](../../apps/web/__tests__/server/mindmap-embedding-quality.test.ts) · [Jest regression](../../apps/web/__tests__/server/mindmap-embedding-opt-in.test.ts)

### Closed grammar for a derived figure

- Normalize inline Unicode spaces, including no-break, narrow no-break, thin and figure spaces, to ordinary spaces before extraction or display parsing. A token contains one ASCII decimal. The integer is ungrouped or comma-grouped in threes. A decimal point requires fractional digits, and a leading point is allowed.
- The sign is an optional leading `+`, `-` or `−`. A single pair of accounting parentheses means negative and replaces the explicit sign. A magnitude may follow the digits as `thousand` or `k` (×1,000), `million` or `m` (×1,000,000), or `billion` or `bn` (×1,000,000,000). A unit is a Unicode currency symbol, an uppercase currency code supported by the runtime, or one of `%`, `percent` and `pct`. Currency symbols and codes are distinct tags. Arithmetic preserves or cancels them according to the operation, with no inferred conversions.
- The display must be the entire token. In frozen source prose, extract the whole numeric span, including adjacent magnitude, unit and range markers. A range joined by a dash, hyphen or `to` supplies no exact operand. Malformed grouping, dates, fractions, exponents, and unsupported attached or scale notation cannot supply a numeric prefix. The declared JSON number identifies the exact signed digits or the exact expanded amount. If matching occurrences disagree on the expanded amount or unit, the ref is ambiguous. Declared and expanded operand values stay within the safe integer magnitude.
- Arithmetic combines the exact expanded amounts. It rounds once, half away from zero, at the precision of the display and its explicit scale. The display must preserve the computed magnitude at that precision and the required unit. A scaled display cannot turn a nonzero result into zero. For a source value of `3 million`, `3 million` and `3,000,000` express the same magnitude. Plain `3` fails. A frozen `3 %` requires a percent unit, and `$ 3` requires the dollar symbol. A ratio of 12 to 3 can render as `4`, `400%`, `400 percent` or `400 pct`. A frozen `($3)` is negative, so `-$3` and `($3)` are equivalent.

| Operation | Operand rule | Display rule |
| --- | --- | --- |
| Add (`sum`) | At least one operand, all with the same unit | Preserve that unit and show the sum. |
| Subtract (`difference`) | At least one operand, all with the same unit | Preserve that unit and subtract subsequent operands from the first. |
| Multiply (`multiply`) | Exactly two operands, at most one tagged | Preserve that operand’s unit, if present, and show the product. |
| Divide (`divide` or legacy `ratio`) | Exactly two operands and nonzero divisor. Equal units cancel. A tagged dividend can also be divided by a plain divisor. | Show a unitless quotient or multiply it by 100 for a percent display. When only the dividend is tagged, preserve its unit and divide its displayed magnitude. |
| Percent change (`percent_change`) | Exactly two operands in new, baseline order, same unit and nonzero baseline | Show 100 × (new − baseline) ÷ baseline as a percentage. |
| Share (`share`) | Exactly two operands in part, whole order, same unit and nonzero whole | Show 100 × part ÷ whole as a percentage. |
| Legacy count (`count`) | At least one source-backed operand | Show the number of operands as a plain number. |

The fitter, final validator and compaction use the same parser and arithmetic. An invalid optional derivation drops with a fit reason. A retained figure with supported operands and an oversized required value uses the existing bounded scalar rewrite. Final validation rejects any invalid rewrite before the Judge. Unsupported or ambiguous evidence cannot be repaired by editing the display. Plain source language can still carry business meaning beyond the closed numeric token, such as the population being counted. That remains a grounding judgment. [Numeric parser and arithmetic](../../pipelines/src/vantage/weekly-review-source-numbers.ts) · [Fitter](../../pipelines/src/vantage/weekly-review-fit.ts) · [Validation and rewrite](../../pipelines/src/vantage/weekly-review-v21.ts)

The completeness check strips bracketed and parenthesized refs, inline Markdown links and presentation markers before testing the terminal word. `Prepared by ([doc:1@1]).` and `Prepared by [source](url).` fail when they are the only fitting prefix and fail as rewrite responses. The check uses the original text at the sentence boundary. Known frozen refs still control citation ownership, and the existing abbreviation and final-word heuristics can still reject complete sentences. [Sentence check](../../pipelines/src/vantage/weekly-review-sentences.ts)

### Source operand and citation regression verification

The follow-up branch starts at `4123c96260da5e50b63422327b70388f301d3664`. The fitter and final validator reject the audited plain values from ranges, scaled prose and space-separated units. They accept the corresponding supported displays, including `$3 million + $750k` displayed as `$3.75 million`. The tests also exercise scales on both sides of subtraction, division and share. Citation tests cover bracketed, parenthesized and Markdown-linked refs in fitting and in short and oversized rewrite responses. [Fitter and final validator regression](../../pipelines/src/vantage/weekly-review-v21.test.ts) · [Rewrite regression](../../pipelines/src/vantage/weekly-review-summary-rewrite.test.ts)

Full offline pipeline verification passed 1,965 tests with 34 skipped. The first Windows run hit a Git fixture that expected LF. The passing run set `core.autocrlf=false` for that test process only. The six focused web suites passed all 40 tests and exited on their own. Pipeline and web typechecks, changed-file lint and formatting passed. The live 5+5 batch was deferred for branch coordination.

### Offline verification

The replay reused the prior corpus SHA-256 `3a41d367b601a4cb4a04e52eb230ccb83577f61435b9ebcdf1f13d557ddf0239`. It covered 40 requests, 32 stored accepted briefs with frozen inputs and 975 nonempty scalar fields. Eight failed requests had no draft text available. The stored briefs held 90 key figures, including three derivations.

| Measure | Audited rules | New rules |
| --- | ---: | ---: |
| Complete fields flagged by the scalar screen | 0 | 0 |
| Figures dropped by the fitter | 0 | 0 |
| Stored briefs passing final validation | 32/32 | 32/32 |
| Scalar rewrite requests in replay | 0 | 0 |

The fitted briefs were identical across both runs. The archived reports are already accepted outputs, and the comparison has no raw drafts. The operation matrix covers the cases missing from the archive, with 4,000 seeded arithmetic checks and fixtures for the audit’s percent, accounting and citation examples. The replay made zero provider calls. Local receipts are in `test-output/strict-rules-dec07/offline-cohort-replay.json` and `offline-cohort-composition-548537dadeef.json`.


The full pipeline suite passed 1,875 tests with 34 skipped. The focused web suites passed 39 tests and skipped the three live embedding cases. Jest exited on its own. Pipeline and web TypeScript checks, changed-file ESLint with the 10 GB heap and Prettier checks passed. The final smoke code was `548537dadeef1cb4040d4b3e35ba2c65ab55f2b2`. The last change before that run corrected the regression test fixture’s environment type and a type-only test import.

### Live verification

The production build on `548537dadeef1cb4040d4b3e35ba2c65ab55f2b2` generated all 216 pages. Authenticated preflight used new disposable databases restored from the same synthetic archives. The fixtures had all 206 Northstar and 13 Harborlight digests ready. Each cohort used its original archived week and the existing deployment routes. Each of the ten scheduled reviews ran once through the application. Admission was **4/5 Northstar and 4/5 Harborlight**. These runs did not include separate semantic scoring calls.

| Review | Result | Duration | Settled spend |
| --- | --- | ---: | ---: |
| Northstar 1 | Admitted | 64.7 s | $0.01245535 |
| Northstar 2 | Admitted | 61.2 s | $0.00907041 |
| Northstar 3 | `scalar_rewrite_failed` | 43.1 s | $0.00504202 |
| Northstar 4 | Admitted | 107.0 s | $0.01742187 |
| Northstar 5 | Admitted | 62.4 s | $0.01003551 |
| Harborlight 1 | Admitted | 93.9 s | $0.01117472 |
| Harborlight 2 | Admitted | 52.6 s | $0.00639663 |
| Harborlight 3 | `scalar_rewrite_failed` | 57.0 s | $0.00452800 |
| Harborlight 4 | Admitted | 81.2 s | $0.01031336 |
| Harborlight 5 | Admitted | 52.7 s | $0.00583646 |

Northstar 3 had an over-cap `$.topics[0].whyNow` and Harborlight 3 an over-cap `$.keyFigures[2].label`. Both reached the bounded format-repair step and failed closed with `scalar_rewrite_failed`. Both provider responses arrived, and the content-free evidence does not identify a narrower rewrite rejection reason. Northstar 5 admitted after a successful `whyNow` rewrite.

The ten reviews added **$0.09227433**. The existing ledger moved from $0.48233175 to **$0.57460608** settled under the $3 cap, with $2.42539392 remaining. The terminal receipt recorded zero unresolved reservations, budget refusals or ledger faults. The local per-run receipt is `test-output/strict-rules-dec07/cohort/batch-548537dadeef/batch-terminal.json`.

The relay and ledger reconciled all 71 provider dispatches with no unsettled usage. The three rewrites included the successful Northstar case and the two failures above. Harborlight 4 admitted after one optional figure dropped for `unsupported_derivation_input`, the only numeric figure drop in the live journals. The original demo resumed on its existing database with sign-in HTTP 200 and the worker ready after the 713.7-second handoff.

## December 7 optional-item fitting and rewrite diagnostics

The relay probe locates the unique field instruction across system and developer messages, including content arrays. It validates the response shape against the identified field. Draft messages cannot select the field. Its receipt stores the path, cap, lengths and provider status. The original and returned prose are discarded. [Relay probe](../../scripts/dev/vantage-scalar-rewrite-probe.mjs)

The run journal keeps an allowlisted reason for each failed scalar fit or rewrite. The reasons are `over_limit`, `incomplete_ending`, `abbreviation_boundary`, `numeric`, `schema`, `refusal` and `timeout`. The fit record allows structural paths and the code only. The rewrite reason is separate from the public failure code and from the fit reason that routed a field to rewrite. A provider failure with an unknown shape maps to `schema`. [Record sanitizer](../../pipelines/src/vantage/weekly-review-fit-record.ts) · [Rewrite classification](../../pipelines/src/vantage/weekly-review-summary-rewrite.ts)

An unfittable figure is removed before ranking the remaining figures. Over-limit facts, conflicts and unknowns retain their whole-item drop behavior. Topics with an unfit scalar can be dropped when another topic remains. If every otherwise eligible topic would need a rewrite, the existing evidence priority selects one to retain. The required topic and report scalars still use the existing bounded rewrite and final validation. The one-topic and one-fact minima, ranking by required and watched evidence, and all field caps remain in force. The mocked admission regression takes a 33-character figure label against the 32 cap through the normal review entry point, drops the figure, sends no rewrite, and admits the brief after the Judge. [Fitter](../../pipelines/src/vantage/weekly-review-fit.ts) · [Admission regression](../../pipelines/src/vantage/weekly-review-v21.test.ts)

### Offline phrase screen

The schema and final deterministic validator applied length, source and numeric rules. They did not call the sentence fitter for ordinary in-cap labels and values. Before this change an over-cap figure label or value could enter sentence fitting, and the rewrite helper applied the ending and abbreviation checks even to in-cap phrase replies. The new phrase path checks size, schema and references without the sentence heuristic. Sentence fitting still requires an eligible terminal boundary. In-cap rewritten prose retains the existing completion check.

An offline probe took 51 key figures from 19 archived admitted briefs, 10 Northstar and 9 Harborlight. It replayed each of their 102 stored label and value strings through the old and current rewrite functions using injected replies and disabled socket connections. The old helper rejected **0/102**, the current helper rejected **0/102**, and the final validator accepted **19/19** with their frozen inputs. The sample includes `Export grant-removal retest`, `12/12 returned 403` and `2 of 6`. Those last two examples are literal, nonderived displays. Numeric derivations still use the closed grammar. Synthetic phrase cases cover rejection modes the archive did not contain. The local receipt is `test-output/optional-fit-phrase-screen/result.json`. No provider calls ran during the screen.

Affected verification passed 522 Vantage tests with one PostgreSQL integration test skipped, 16 structured-attempt tests, 44 targeted web tests and three relay tests. Pipeline and LLM typechecks passed. Changed TypeScript passed ESLint. The relay scripts are excluded by the repository’s lint configuration and passed Node tests and formatting.

### Live 5+5 verification

The production build on `554d912695020a6c30498359f184bf771103b171` generated 216 pages. Authenticated fixture preflight confirmed 206 Northstar and 13 Harborlight digests ready. The ten reviews all admitted. The provider ledger recorded **zero bounded scalar rewrite sends** and **zero failed rewrites**, compared with three sends and two failures in the previous ten reviews. Northstar 4 sent one separate general compaction request. The run-level records below report persisted scalar fit reasons when an optional figure was dropped.

| Review | Result | Scalar rewrites sent | Persisted fit rejection | Duration | Settled spend |
| --- | --- | ---: | --- | ---: | ---: |
| Northstar 1 | Admitted | 0 | — | 71.0 s | $0.01140361 |
| Northstar 2 | Admitted | 0 | G1 `$.keyFigures[0].value` `numeric`, G1 `$.keyFigures[1].value` `numeric` | 116.0 s | $0.01966208 |
| Northstar 3 | Admitted | 0 | — | 143.7 s | $0.01810232 |
| Northstar 4 | Admitted | 0 | G1 `$.keyFigures[0].value` `numeric`, G1 `$.keyFigures[1].value` `numeric` | 93.5 s | $0.01469824 |
| Northstar 5 | Admitted | 0 | — | 62.3 s | $0.00815178 |
| Harborlight 1 | Admitted | 0 | — | 57.8 s | $0.00606470 |
| Harborlight 2 | Admitted | 0 | — | 82.6 s | $0.00965205 |
| Harborlight 3 | Admitted | 0 | — | 92.5 s | $0.01074124 |
| Harborlight 4 | Admitted | 0 | — | 54.5 s | $0.00605495 |
| Harborlight 5 | Admitted | 0 | G2 `$.keyFigures[1].value` `over_limit` | 117.5 s | $0.01081245 |

The fresh cohort exercised persisted fit reasons in three runs. The rewrite-rejection reason path was covered by injected tests and did not fire in the live cohort. The relay probe's schema-first and response-shape regressions also ran offline. This sample measures ten completed reviews on the fixture archives.

The run added **$0.11534342**, for **$0.68994950** cumulative settled under the $3 cap. The terminal ledger recorded no unresolved reservations, budget refusals or ledger faults. The original presentation demo resumed with HTTP 200 and its worker ready. Local receipts are in `test-output/optional-fit-dec07/cohort/batch-554d91269502`.

## Exact source-number merge and paired cohort

Merged `vantage/dec07-source-numbers` at `1136937ae1718600e6c8824592898b11cb26141e` into `6a0589265e489624a8625b25928ba47f0f324229` in two-parent commit `5dec2e26068a2dd3636f407a67ebdb0aabd4c713`. The merge preserves complete numeric-token parsing, unit and magnitude checks, and the base branch’s optional-item drops and content-free rejection reasons. The sentence conflict combines Markdown-link and parenthesized-citation handling with typed fit diagnostics. A regression verifies that the sentence fitter reports `incomplete_ending` when an inline link would otherwise hide a dangling attribution. The full offline pipeline suite passed **1,984 tests** with 34 skipped. Pipeline typecheck, changed-file ESLint and the 424 focused fit, sentence, numeric, rewrite and validator tests passed.

### Previous numeric drops

| Run | Original figure | Stored reason | Display, derivation and exact cited operands | Judgment |
| --- | --- | --- | --- | --- |
| Northstar 2 `68332753`, G1 | `keyFigures[0]` | `invalid_numeric_derivation` | Unavailable | Unclassified |
| Northstar 2 `68332753`, G1 | `keyFigures[1]` | `invalid_numeric_derivation` | Unavailable | Unclassified |
| Northstar 4 `685f18aa`, G1 | `keyFigures[0]` | `invalid_numeric_derivation` | Unavailable | Unclassified |
| Northstar 4 `685f18aa`, G1 | `keyFigures[1]` | `invalid_numeric_derivation` | Unavailable | Unclassified |

The previous journal shows that the declared operands passed source matching and that the displayed result failed the deterministic check. It stores neither the raw figure nor the link from its operands to frozen excerpts. The ten accepted snapshots contain the post-fit reports. A read-only check verified the exact run identities and counted **25 retained figures across 10 admitted briefs**, averaging **2.5** overall, **2.2** Northstar and **2.8** Harborlight. No offline replay can classify the four historical drops from those records, so their false-drop count is unknown.

The new fixture relay captures raw figure fields and their cited frozen excerpts from synthetic Generation requests before the application fitter runs. It links each capture to the generation attempt that produced the persisted drop. The capture remains a local test artifact.

### New numeric drops, reviewed offline

| Run and figure | Display | Submitted derivation | Frozen source wording | Judgment |
| --- | --- | --- | --- | --- |
| Northstar 2, G2 `keyFigures[0]` | `24 interruptions` | `count([24])` | Aster test memorandum 092, v14. The valid figure-level ref says “all 24 simulated controller interruptions restored the departure ledger without manual repair.” The operand’s submitted ref contains `…1209f3d5…` instead of `…1209f93d5…`; no frozen operand exists at that ref. | `unsupported_derivation_input`. Justified. The raw number is source-backed at the figure’s ref, but the submitted operand ref is invalid. Even with the ref corrected, `count` of one operand is 1. |
| Northstar 2, G2 `keyFigures[2]` | `17 accounts` | `count([17])` | Elm corridor telephone log 822, v26. “for all 17 corridor accounts” | `invalid_numeric_derivation`. Justified. The source directly states 17 accounts, but `count` of the one declared operand is 1. The displayed noun suffix is also outside the derived-value grammar. |
| Northstar 5, G1 `keyFigures[0]` | `24 interruptions restored` | `count([24])` | Aster test memorandum 092, v14. “all 24 simulated controller interruptions restored the departure ledger without manual repair.” | `invalid_numeric_derivation`. Justified. The source gives the quantity 24 directly. `count` of its single operand is 1, and the derived display has extra words. |
| Harborlight 5, G1 `keyFigures[0]` | `3` | `count([3])` | Atlas monitored pilot release plan, v3, `doc:2@3`. “the three organizations already enabled”. The figure also cites Atlas pilot usage report, v8, which says “Three organizations are enabled”. Both spell the quantity out. | `unsupported_derivation_input`. Justified. The source states the direct quantity, but the cited operand is not an exact numeric token. Even accepting it as 3, `count` with one operand yields 1. |

All 15 Generation responses were captured and linked across the ten runs. **Zero of the four new numeric drops were false drops.** The quantities can be read directly from the sources, but the submitted `count` derivations do not establish those quantities. Two also failed operand binding. The combined evidence establishes four justified drops and four unclassified historical drops. The earlier false-drop count remains unknown.

### Live quality and fit results

Production build and authenticated fixture preflight passed on the exact merge commit. The frozen fixtures had 206 Northstar and 13 Harborlight digests ready. Support and historical coverage are macro averages from the same frozen-rubric scoring workflow. All eight admitted briefs were scored.

| Cohort | Admission | Support, admitted | Coverage, admitted | Support, all requests | Coverage, all requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| Northstar | 4/5 | 91.43% | 47.50% | 73.14% | 38.00% |
| Harborlight | 4/5 | 81.24% | 64.29% | 64.99% | 51.43% |
| Combined | 8/10 | 86.33% | 55.89% | 69.07% | 44.71% |

Unadmitted requests contribute zero in the all-request columns. The following drops are journaled across all Generation attempts, including those that did not supply the admitted draft. Citation and sentence counts are separate from whole figures or items.

| Request | Outcome | Support | Coverage | Scalar rewrites sent | Retained figures | Journaled drops |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Northstar 1 | Admitted | 80.00% | 60.00% | 0 | 0 | 2 scalar sentences |
| Northstar 2 | Admitted | 100.00% | 20.00% | 0 | 1 | 6 unsupported items, 2 over-limit items, 8 invalid citation refs, 1 scalar sentence, 1 invalid numeric derivation, 1 unsupported derivation input |
| Northstar 3 | Admitted | 100.00% | 50.00% | 0 | 0 | 1 over-limit item, 1 invalid citation ref, 1 scalar sentence |
| Northstar 4 | Admitted | 85.71% | 60.00% | 0 | 2 | — |
| Northstar 5 | `candidate_not_admitted` | — | — | 0 | — | 2 unsupported items, 4 invalid citation refs, 1 invalid numeric derivation |
| Harborlight 1 | Admitted | 55.56% | 46.43% | 0 | 2 | 2 over-limit items |
| Harborlight 2 | `generation_output_schema_invalid` | — | — | 0 | — | 2 invalid citation refs |
| Harborlight 3 | Admitted | 92.31% | 71.43% | 0 | 2 | 1 over-limit item |
| Harborlight 4 | Admitted | 93.75% | 78.57% | 0 | 3 | 2 invalid citation refs |
| Harborlight 5 | Admitted | 83.33% | 60.71% | 0 | 2 | 1 unsupported derivation input |

Across the batch, fit records logged **eight figure drops** (four numeric, two unsupported after ref filtering, two over cap), **ten other whole-item drops** (six unsupported, four over cap), 17 invalid citation refs removed and four sentences dropped. Northstar 5 sent one general compaction request. The ledger recorded **zero bounded scalar rewrites**. The two failures were Northstar 5 `candidate_not_admitted` after general compaction and generation validation failed, and Harborlight 2 `generation_output_schema_invalid`.

The result contains **12 retained figures across 8 admitted briefs**, or **1.50 per brief** compared with **2.50** in the previous batch. Northstar averaged **0.75** per admission versus **2.20** and Harborlight **2.25** versus **2.80**. On a per-request basis, failed admissions contribute zero figures and the new mean is **1.20**. Northstar 1 emitted no figures in its Generation capture, so the lower mean includes changes in what the model emitted.

The reviews and scoring spent **$0.12389671**. The shared meter finished at **$0.81384621** of the $3 cap with zero unresolved reservations, refusals or faults. The original presentation demo resumed with HTTP 200 and a ready worker. Local receipts, exact source captures, and attempt links are in `test-output/merged-head-dec08/cohort/batch-5dec2e26068a`.

## Coverage-loss investigation and optional-item recovery

### Last batch’s non-figure drops

The journal had ten non-figure drop events across all Generation attempts. Five unsupported child items were inside two topics also dropped in the same attempts. The net losses were four topics and one standalone fact across attempts. Three of those topics were removed in generations that produced the admitted reports. Lengths below are original JavaScript string lengths from the Generation shape records. The fitter’s cap applies after trimming.

| Request and attempt | Item and field | Reason | Length / cap | Complete-sentence trim attempted |
| --- | --- | --- | ---: | --- |
| Northstar 2 G1 | Fact `topics[0].facts[0].text` | Citation | 341 / 600 | No. Its sole ref was invalid. |
| Northstar 2 G1 | Conflict `topics[0].conflicts[0].text` | Citation | 235 / 600 | No. Its sole ref was invalid. |
| Northstar 2 G1 | Topic `topics[0].whyNow` | Over limit | 161 / 160 | Yes. No safe prefix fit. |
| Northstar 2 G2 | Fact `topics[0].facts[0].text` | Citation | 137 / 600 | No. Its sole ref was invalid. |
| Northstar 2 G2 | Fact `topics[0].facts[1].text` | Citation | 228 / 600 | No. Its sole ref was invalid. |
| Northstar 2 G2 | Conflict `topics[0].conflicts[0].text` | Citation | 181 / 600 | No. Its sole ref was invalid. |
| Northstar 2 G2 | Topic `topics[0].whyNow` | Over limit | 164 / 160 | Yes. No safe prefix fit. |
| Northstar 3 G1 | Topic `topics[0].whyNow` | Over limit | 163 / 160 | Yes. No safe prefix fit. |
| Northstar 5 G1 | Fact `topics[2].facts[1].text` | Citation | 192 / 600 | No. Its sole ref was invalid. |
| Harborlight 1 G1 | Topic `topics[1].recommendation.call` | Over limit | 141 / 140 | Yes. No safe prefix fit. |

The 161- and 141-character fields must have those exact post-trim lengths. The two other `whyNow` values were at least 161 after trimming. Northstar 2 G1 was superseded after a Judge rejection. Northstar 5 had no admitted brief to score.

### Coverage attribution

The three affected admitted briefs had 11 missed and six partial expected findings. The saved Generation capture contains figures and figure-cited sources. It omits the dropped topical prose, so none of the misses can be assigned to a particular dropped item. The post-fit scores establish the misses below.

| Admitted request | Missed expected findings |
| --- | --- |
| Northstar 2 G2 | Aster recovery and overnight staffing condition, Aster October 9–11 responder roster, Harbor Gate enclosure acceptance and kiosk scope, and HG-41 conditional intake. |
| Northstar 3 G1 | The two Aster findings. Harbor Gate enclosure acceptance was partial. |
| Harborlight 1 G1 | Dashboard 75% from 6/8, eight-account denominator, account-based denominator rule, optional complete QA packet, and no customer missing warehouse data. |

Northstar 2 G2’s captured frozen evidence contains the complete Aster recovery expectation, so that finding was available to Generation. The figure’s `24 interruptions` addresses only one part of the expectation. Harborlight 1 missed three denominator findings covered by every other admitted Harborlight brief. The saved text does not establish whether its dropped topic carried them. The sample supports neither a drop-attributed loss count nor a causal coverage regression from the numeric merge.

### Fixed rules and offline replay

A single **source-bound** operand now means the direct signed quantity for every operation. Units and expanded magnitude must agree at the displayed precision under the same closed grammar. Multi-input arithmetic, citation binding and numeric grammar are unchanged. Over-limit facts, conflicts and unknowns now try the sentence fitter before removal. Retained text stays within its original cap, preserves linked scope qualifiers and keeps its cited support. Phrase fields remain outside sentence trimming.

The exact before/after replay covered the only retained pre-fit texts, **38 figure entries across 15 Generation captures**. The fitter kept **30 → 30** figures and made **4 → 4** numeric drops. Three original displays contain descriptive words outside the numeric grammar. The first Aster operand also has a misspelled frozen ref, and Harborlight’s sole derived quantity is spelled out as “three.” All four unchanged records remain invalid. The normalized Aster and Elm cases pass with the correct frozen refs and numeric-only displays `24` and `17`. A wrong value still drops. No full topical draft is available for replay. The ten journaled item reasons show no newly applicable safe trim: six child items failed citation and four topics had already tried sentence fitting. The over-limit fact regression keeps a supported complete sentence and drops the unsafe variants. No provider calls were made in these checks.

The full pipeline suite passed 2,003 tests, with 34 skipped. Pipeline typecheck, changed-file lint and formatting passed. The production build and authenticated fixture preflight passed on `5bff44f0985e1f3fec296c1fa8c68b1b9395de47`, with 206 Northstar and 13 Harborlight digests ready.

### Follow-up 5+5 results

| Cohort | Admitted | Support before → after | Historical coverage before → after | Figures per admitted brief before → after |
| --- | ---: | ---: | ---: | ---: |
| Northstar | 5/5 | 91.43% → 87.38% | 47.50% → 58.00% | 0.75 → 1.40 |
| Harborlight | 5/5 | 81.24% → 77.20% | 64.29% → 77.14% | 2.25 → 2.80 |

All ten admitted briefs scored under the same frozen-rubric workflow. The combined retained-figure mean was **2.10**, compared with **1.50** in the preceding batch. The small live cohorts measured different drafts. The score differences do not isolate the fitter’s effect.

| Request | Outcome | Support | Coverage | Figures kept | Scalar rewrites sent | Generation fit events |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Northstar 1 | Admitted | 100.00% | 30.00% | 3 | 0 | 2 over-limit items, 1 sentence cuts |
| Northstar 2 | Admitted | 100.00% | 70.00% | 2 | 0 | 1 over-limit items, 6 sentence cuts |
| Northstar 3 | Admitted | 66.67% | 20.00% | 0 | 1 | 2 invalid numeric derivations |
| Northstar 4 | Admitted | 91.67% | 90.00% | 2 | 0 | 1 invalid refs, 1 unsupported derivation inputs |
| Northstar 5 | Admitted | 78.57% | 80.00% | 0 | 0 | 2 invalid refs, 1 sentence cuts, 3 invalid numeric derivations |
| Harborlight 1 | Admitted | 84.62% | 67.86% | 3 | 0 | — |
| Harborlight 2 | Admitted | 78.57% | 71.43% | 3 | 0 | — |
| Harborlight 3 | Admitted | 75.00% | 82.14% | 3 | 0 | 1 invalid refs, 1 unsupported derivation inputs |
| Harborlight 4 | Admitted | 69.23% | 82.14% | 3 | 0 | 1 unsupported items, 1 invalid refs |
| Harborlight 5 | Admitted | 78.57% | 82.14% | 2 | 0 | 2 over-limit items, 2 unsupported items, 4 invalid refs |

The Generation journals recorded **nine figure drops** (seven numeric, two over limit) and **six other whole-item drops** (three over limit, three unsupported after citation filtering). Nine invalid refs and eight sentences were removed separately. Northstar 3 sent one successful bounded rewrite for `$.topics[0].whyNow`. These journal counts include attempts superseded by later Generation calls.

An offline counterfactual replay used all **15 complete new synthetic drafts**, their frozen inputs, and watch priority. Every patched fit record matched the persisted Generation drop record. On those identical drafts, the old and new fitters kept **29 → 30 figures**, **33 → 33 topics**, **100 → 100 facts**, **26 → 26 conflicts**, and **95 → 95 unknowns**. Numeric drops fell **8 → 7**. Northstar 4 G1 retained `Elm accounts amended: 17` with `count([17])` because the frozen Elm amendment says “for all 17 corridor accounts.” The replay found no opportunity for the added optional list-item trim in this sample. Its behavior is covered by the regression test.

The new complete capture also establishes a specific remaining coverage loss. Northstar 1 G1 dropped its Harbor Gate topic because `whyNow` was 163 characters against 160 with no safe sentence prefix. The topic’s fact contained the October 9–15 rider window and the separate passed-enclosure condition. The admitted figure kept the GBP 60,000 threshold alone, and scoring marked `C02-D007_V01_A01` partial. That item loss is attributable to fitting in this run. It does not identify the source of misses in the earlier batch.

Reviews plus scoring added **$0.14743471**. The shared meter settled at **$0.96128092** against the $3 cap, with zero unresolved reservations. The presentation demo resumed with HTTP 200 and a ready worker. Local receipts are in `test-output/fit-reasons-dec08/cohort/batch-5bff44f0985e` and offline fit comparisons are in `test-output/quantity-fit-replay-dec08`.

## Topic fitting before optional removal

Product commit `0848554dfe27e07b66252172eaeb95595c5d887f` starts from the verified origin branch head `60b464136815a8561732a96855858f30eefb3c00`.

Topic and recommendation text fields first try a qualifier-preserving complete-sentence trim within their existing caps. A title that already fits can remain a phrase. When trimming fails, a topic that can be fixed with one scalar change is eligible for the existing draft-only rewrite. Required brief fields have first claim on the rewrite. Eligible topics follow the existing evidence priority and stable source order. The cap remains one scalar rewrite per review across all Generation attempts, and the three-topic limit still applies. For an overflowing draft, qualifying topics that fit and at most one topic eligible for that slot have priority for the three places.

A failed rewrite removes its topic and sends the surviving brief through the regular deterministic validation and Judge gates. Topics outside the available rewrite budget are recorded separately. If all topics are lost, the brief fails the existing nonempty-topic requirement. Authority and the review deadline still gate processing. Small optional items keep the existing trim-and-drop rules. The Generation journal records each topic's original index, whether its text was trimmed, and the outcome. It also records the selected rewrite field and any allowlisted rejection reason.

### Offline replay

The three prior scalar drops were all one-sentence `whyNow` fields above the 160-character cap. None had a safe complete-sentence prefix. The replay used captured Generation candidates and frozen inputs with an intercepted transport and stub Judge. The replacement text came from the captured field's existing content.

| Prior draft and original index | Original / tested characters | Outcome with the one-rewrite cap |
| --- | ---: | --- |
| Northstar 1 G1, topic 0 (Aster) | 179 / 142 | Sent in the simulation, accepted, kept |
| Northstar 1 G1, topic 1 (Harbor Gate) | 163 / 142 | Replacement passed in isolation. Aster ranked ahead for this draft's sole slot. |
| Northstar 2 G1, topic 0 (Aster) | 173 / 145 | Sent in the simulation, accepted, kept |

**Two of three** topics could be recovered with the tested responses. Northstar 1 G1 kept two of three topics in replay, up from one. Northstar 2 G1 kept three, up from two. The retained facts, conflicts, and recommendations kept their original citations. The Harbor Gate finding identified in the prior cohort remains outside the slot in Northstar 1 G1. The replay used zero provider calls, and establishes deterministic behavior for the tested replacements.

Across all 15 archival drafts, the baseline reproduced every stored drop record. Twelve drafts had no pending scalar rewrite and fitted identically. With tested replacements in the three affected attempts, the replay kept 33 → 35 topics, 100 → 105 facts, 26 → 27 conflicts, 95 → 100 unknowns, and 30 figures in both versions. These counts include superseded drafts. Holding the historical admitting attempts fixed gives 22 → 23 topics across the ten briefs. Northstar 2 G1 was superseded in the prior batch, so the replay cannot establish which candidate the live Judge would choose.

A failed or unavailable rewrite preserved the valid topics in both drafts. A synthetic four-topic case with three higher-priority blocked topics preserved the valid fourth topic in the success, failed, and unavailable cases. The full pipelines suite passed 2,008 tests with 34 skipped. The three focused web suites passed 44 tests and exited normally. Pipeline typecheck, Prettier, and scoped ESLint with the 10,240 MB heap passed.

### Live Northstar and Harborlight batch

The exact product commit passed the production build and authenticated disposable-fixture preflight with 206 Northstar and 13 Harborlight digests ready. All ten reviews were admitted and scored. Support and historical coverage are equal-weight means of the brief scores under the existing scorer and rubrics.

| Cohort | Admitted | Support, prior → current | Coverage, prior → current | Figures per admitted brief, prior → current |
| --- | ---: | ---: | ---: | ---: |
| Northstar | 5/5 | 87.38% → 85.34% | 58.00% → 60.00% | 1.40 → 2.20 |
| Harborlight | 5/5 | 77.20% → 82.88% | 77.14% → 70.00% | 2.80 → 2.80 |

| Request | Outcome | Support | Coverage | Figures | Review duration | Rewrite sends and outcome |
| --- | --- | ---: | ---: | ---: | ---: | --- |
| Northstar 1 | Admitted | 81.82% | 40.00% | 3 | 62.6 s | 0 |
| Northstar 2 | Admitted | 92.31% | 70.00% | 2 | 113.3 s | 0 |
| Northstar 3 | Admitted | 69.23% | 70.00% | 0 | 61.9 s | 1, `$.topics[0].whyNow` applied |
| Northstar 4 | Admitted | 83.33% | 50.00% | 3 | 74.5 s | 0 |
| Northstar 5 | Admitted | 100.00% | 70.00% | 3 | 75.7 s | 0 |
| Harborlight 1 | Admitted | 87.50% | 64.29% | 3 | 68.5 s | 0 |
| Harborlight 2 | Admitted | 100.00% | 71.43% | 3 | 94.3 s | 0 |
| Harborlight 3 | Admitted | 76.92% | 60.71% | 3 | 59.9 s | 0 |
| Harborlight 4 | Admitted | 66.67% | 82.14% | 2 | 102.4 s | 0 |
| Harborlight 5 | Admitted | 83.33% | 71.43% | 3 | 63.0 s | 0 |

The 12 Generation attempts recorded 29 topic paths. Twenty-eight were kept directly and Northstar 3 G1 kept topic 0 after a successful bounded rewrite. The relay and stored format-repair attempt both record that send. Zero topics were trimmed or dropped in the live cohort. The trim and failure paths were exercised offline. The ten admitted briefs kept 25 figures, up from 21, for a mean of 2.50 per brief. Different generated drafts and the small samples limit causal comparisons.

Northstar 5's first scoring attempt returned `judge_response_incomplete` at a cost of $0.00135850. One scoring-only retry used the same admitted brief and rubric, completed at $0.00180971, and produced the score in the table. Both attempts remain in the spend record. Reviews and scoring added **$0.12870365**. The shared ledger settled at **$1.08998457** against the $3 cap, with zero unresolved reservations. The presentation demo resumed with HTTP 200 and a ready worker.

Local receipts are in `test-output/topic-correction-replay-dec08` and `test-output/topic-fit-dec08/cohort/batch-0848554dfe27`.

## Accounting ranges and qualifier-preserving scalar rewrites

Product commit `6ac86bda8f93ea1d25a13f0b994809c31933925f` started from the verified branch head `02a25e8f3616ffdbefe25ecc4ad6112cf5424c91`. The stop check found no active 10+10 measurement process. The shared ledger showed $1.08998457 settled and no outstanding or unresolved admissions.

- Source scanning parses whole numeric tokens before classifying their connection. Dash and hyphen, `to`, `through`, and `between … and` exclude both endpoints from exact matching, including signed accounting, currency, magnitude, percentage and Unicode-spaced forms. An independent occurrence of the same amount can still supply an exact operand. Fit and final validation share the resolver and unchanged arithmetic. Both `-$4` and `($3)` fail against the frozen range `($4) to ($3)`.
- Fit removes an oversized small optional item whole. It keeps required report text and topic scalars intact for draft-only rewrite. The rewrite instruction requires every condition, scope limit, qualifier and decision state. Oversized rewrite responses fail at the original cap. Phrase titles and owners bypass sentence completion. Commas and semicolons between citation groups are stripped for narrative completion checks.
- Up to three single-field attempts share the original review deadline across Generation and revision. Required report text gets priority. A failed summary fails closed. A failed topic rewrite removes that topic, with surviving text still subject to validation and Judge. A host or wire-side refusal to authorize a send stops the run. The journal records each attempt, field, outcome and allowlisted reason, with a separate original topic index for a dropped topic. Migration `20261206000022_vantage_scalar_rewrite_attempts` extends the bounded reservation check and enforces per-run scalar ordinal uniqueness.

A live Northstar revision exposed a combined case where an oversized summary and a citation error reached generic compaction. That repair failed on the live draft. An offline regression reproduced the ability to select the unqualified summary and reach an injected passing Judge. Follow-up commit `ff2f25da18bdec6ac4cfa473e4b1fba9f84d9cb7` excludes any unresolved oversized prose from generic repair. Citation-only repair remains available. The full pipeline suite passed 2,016 tests with 34 skipped on the follow-up. Five focused web suites passed 64 tests, and the disposable PostgreSQL concurrency suite passed 29 tests with the new migration. Pipeline and web typechecks, formatting and scoped ESLint with the 10,240 MB heap passed. The migration's CHECK and partial index matched the generated schema metadata.

### Production Judge comparison

The two synthetic briefs use the same frozen source, expectations, and substantive fields other than `whyNow`. The source authorizes only staging work, limited to data copy, backup verification and rollback rehearsal while designated reviewers witness each operation. It says production approval has not been granted.

- A, qualified: “Staging migration is approved for data copy, backup verification and rollback rehearsal only while designated reviewers can witness each operation.”
- B, broadened: “The migration is approved.”

The production Judge used its existing prompts and gates. The first B assessment was unavailable with `invalid-judgment`. One ordinary retry used the same input and produced a semantic verdict.

| Arm | Final Judge verdict | Grounding | Coverage | Critical expectation |
| --- | --- | ---: | ---: | --- |
| A, qualified | Fail | 50 | 50 | Partial |
| B, broadened | Fail | 25 | 50 | Partial |

For A, the Judge's assessment pointed to incomplete decision context, including the explicit absence of production approval and the start-to-finish witness condition. For B, it explicitly said the unqualified approval changed the source meaning by dropping scope and conditions. The Judge rejected B on those grounds and also rejected A overall. Three physical calls, including the invalid B result and its retry, settled at **$0.00299434**.

### Live review cohort

The first four Northstar slots ran on `6ac86bda8f`. The runner stopped at the next case boundary after the fallback fix committed, with all four slots settled. It retained those slots and ran Northstar 5 and Harborlight 1–5 on `ff2f25da18`. There were ten distinct review requests. Both production builds and zero-call fixture preflights passed. The Northstar aggregate combines two heads.

| Cohort | Admission, previous → current | Automated support among admitted | Historical coverage among admitted | Support across five requests | Coverage across five requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| Northstar | 5/5 → 1/5 | 82.35% | 70.00% | 16.47% | 14.00% |
| Harborlight | 5/5 → 4/5 | 73.97% | 71.43% | 59.18% | 57.14% |

Support and coverage are per-brief means. The two rightmost columns give failed admissions zero. The previous cohort scored 85.34% support and 60.00% coverage on Northstar, and 82.88% and 70.00% on Harborlight. In this cohort, scoring all five admitted briefs succeeded. The Northstar coverage score describes one surviving brief.

| Request | Product HEAD | Outcome | Support | Coverage | Scalar rewrite outcomes | Whole-item and topic drops |
| --- | --- | --- | ---: | ---: | --- | --- |
| Northstar 1 | 6ac86bda8f | Admitted | 82.35% | 70.00% | `$.brief` applied | 2 invalid derivation, 1 unsupported after citation filtering |
| Northstar 2 | 6ac86bda8f | `summary_rewrite_failed` | — | — | `$.summary` failed `over_limit` | 0 |
| Northstar 3 | 6ac86bda8f | `scalar_rewrite_failed` | — | — | `$.topics[0].whyNow` failed `over_limit` | 1 topic rewrite failed |
| Northstar 4 | 6ac86bda8f | `summary_rewrite_failed` | — | — | `$.topics[0].whyNow` failed `over_limit`, `$.summary` failed `over_limit` | 2 invalid derivation, 1 topic rewrite failed |
| Northstar 5 | ff2f25da18 | `summary_rewrite_failed` | — | — | `$.summary` failed `over_limit` | 0 |
| Harborlight 1 | ff2f25da18 | Admitted | 72.73% | 75.00% | 0 | 1 unsupported operand |
| Harborlight 2 | ff2f25da18 | `judge_admission_failed` | — | — | 0 | 0 |
| Harborlight 3 | ff2f25da18 | Admitted | 83.33% | 67.86% | 0 | 0 |
| Harborlight 4 | ff2f25da18 | Admitted | 69.23% | 71.43% | 0 | 0 |
| Harborlight 5 | ff2f25da18 | Admitted | 70.59% | 71.43% | 0 | 1 over limit |

The relay captured six scalar rewrite sends. One applied and five returned text over the field cap. Northstar 4 reached Judge after dropping the failed topic. A later summary failure ended that review. Northstar 3 lost its only eligible topic. The pre-guard Northstar 1 revision made a separate generic compaction call that failed and was superseded by the admitted draft.

| Request | Field | Original characters | Returned characters | Cap |
| --- | --- | ---: | ---: | ---: |
| Northstar 1 | `$.brief` | 308 | 293 | 300 |
| Northstar 2 | `$.summary` | 1283 | 1226 | 1200 |
| Northstar 3 | `$.topics[0].whyNow` | 192 | 163 | 160 |
| Northstar 4 | `$.topics[0].whyNow` | 166 | 162 | 160 |
| Northstar 4 | `$.summary` | 1345 | 1295 | 1200 |
| Northstar 5 | `$.summary` | 1337 | 1233 | 1200 |

Across all Generation attempts, seven small items were dropped. Four figures had invalid derivations, one figure lacked a supported operand, one item exceeded its text cap, and one fact lost all support after citation filtering. Two topics were dropped after failed rewrites. Five individual invalid refs were removed separately. These totals include superseded drafts.

Reviews and scoring cost **$0.13386028**. The Judge comparison added **$0.00299434**, for **$0.13685462** incremental spend and **$1.22683919** cumulative against the $3 cap, with zero unresolved reservations. The presentation demo resumed with HTTP 200 and a ready worker. Receipts are in `test-output/judge-qualification-dec08`, including the first halted terminal, the combined cohort terminal, and the Judge pair and retry.

## Guarded prose fitting and a measured-overflow follow-up

Product commit `d71502f32d31b814f8fa5497c9f6a4ecc019346f` starts from the verified branch head `6f212a1b28fa2c5bb66a7d950d471e2b330ceecb`.

Complete-sentence trimming again applies to oversized narrative fields in the report and topics. A proposed cut scans its entire removed suffix for `only`, `except`, `unless`, `but`, `however`, `although`, `pending`, `subject to`, `until`, `limited to`, `provided that`, `not yet`, `conditional`, or `excluding`. A matching marker keeps the original text and sends it to bounded rewrite. A safe cut removes inline citations with their sentences and prunes structured refs used solely by the removed text. A cut that would orphan structured support is routed to rewrite. The staging-only approval fixture takes the guarded path, including when a neutral sentence intervenes before the qualifier. An ordinary oversized summary takes the trim path.

Over-limit small optional items still drop whole. Phrase fields use their phrase caps. Derived numbers use the shared source and arithmetic validators, including whole-range detection. Every retained candidate goes through validation and Judge.

The rewrite prompt aims for 90% of the existing cap. A measured oversized answer can trigger one follow-up on the same field. That follow-up receives the measured length, hard cap and the original draft. The three-send limit and run deadline cover both attempts. The journal ties the follow-up to its original provider ordinal, and Judge eligibility requires both settled records for the same field. A failed summary fails closed. An optional topic whose rewrite fails drops as a whole.

The full pipeline suite passed 2,036 tests with 34 skipped. The focused web suites passed 64 tests, and the disposable PostgreSQL suite passed 33 tests. Pipeline and web typechecks and scoped ESLint with the 10,240 MB heap passed. The PostgreSQL tests cover a settled same-field follow-up and reject unlinked, mismatched and unmeasured alternatives.

### One-commit live cohort

The production build and zero-call fixture preflight passed on `d71502f32d31b814f8fa5497c9f6a4ecc019346f`. All ten logical reviews ran on that commit and all seven admitted briefs were scored. The prior cohort used two product commits.

| Cohort | Admission, prior → current | Automated support among admitted | Historical coverage among admitted | Support across five requests | Coverage across five requests |
| --- | ---: | ---: | ---: | ---: | ---: |
| Northstar | 1/5 → 2/5 | 86.78% | 70.00% | 34.71% | 28.00% |
| Harborlight | 4/5 → 5/5 | 87.05% | 71.43% | 87.05% | 71.43% |

These are per-brief means. The last two columns assign zero to failed admissions. The prior admitted-brief means were 82.35% support and 70.00% coverage for Northstar, and 73.97% support and 71.43% coverage for Harborlight.

| Request | Outcome | Support | Coverage |
| --- | --- | ---: | ---: |
| Northstar 1 | `summary_rewrite_failed` | — | — |
| Northstar 2 | `scalar_rewrite_failed` | — | — |
| Northstar 3 | Admitted | 81.25% | 80.00% |
| Northstar 4 | `scalar_rewrite_failed` | — | — |
| Northstar 5 | Admitted | 92.31% | 60.00% |
| Harborlight 1 | Admitted | 84.62% | 71.43% |
| Harborlight 2 | Admitted | 93.33% | 67.86% |
| Harborlight 3 | Admitted | 83.33% | 75.00% |
| Harborlight 4 | Admitted | 88.24% | 67.86% |
| Harborlight 5 | Admitted | 85.71% | 75.00% |

### Over-limit field paths

The table includes every over-limit prose field evaluated by the fitter, using original topic indexes. Northstar 3's two trims occurred in drafts superseded by a later Generation.

| Request | Generation | Field | Fit path | Rewrite outcome |
| --- | --- | --- | --- | --- |
| Northstar 1 | 1 | `$.summary` | Guarded → rewrite and follow-up | 1225 → 1292 / 1200 characters, both `over_limit` |
| Northstar 1 | 1 | `$.topics[0].whyNow` | Queued for rewrite | Summary failure ended the draft before this field was sent |
| Northstar 2 | 1 | `$.brief` | Guarded → rewrite and follow-up | 307 → 326 / 300 characters, both `over_limit` |
| Northstar 3 | 1 | `$.summary` | Trimmed at a complete sentence | No send |
| Northstar 3 | 1 revision 1 | `$.summary` | Trimmed at a complete sentence | No send |
| Northstar 4 | 1 | `$.brief` | Guarded → rewrite and follow-up | 441 → 467 / 300 characters, both `over_limit` |
| Harborlight 1 | 1 | `$.topics[0].whyNow` | Rewrite | Applied, 114 / 160 characters |

Seven scalar requests reached the provider. The Harborlight 1 rewrite applied on its first send. The other three fields each used one follow-up and failed their hard caps again. This gives four initial sends, three follow-ups, one applied reply and six oversized replies. Each of the three Northstar rejections came from a required field failing closed.

Eight whole optional items dropped, including six figures with invalid derivations, one figure with an unsupported operand and one item whose citation filtering left it unsupported. Zero topics dropped. The two safe trims removed four sentences in total, and two invalid refs were filtered separately. Counts include superseded attempts.

Harborlight 3's initial scorer verdict was invalid. One scoring-only retry on the same admitted brief and rubric produced the score above at $0.00273305. The original scoring receipt and cost were retained. Reviews and scoring added **$0.12798736**, bringing settled spend to **$1.35482655** against the $3 cap, with zero reserved or unresolved usage. The presentation demo resumed with HTTP 200 and a ready worker. Receipts are in `test-output/guarded-trim-dec08/cohort/batch-d71502f32d31`.

## Weekly brief reader and prose caps

Product commit `46db1b0fe449cc624311d7c31bbe2e92d6aa66fd` starts from verified remote head `819f059b20f1d066dadf604828fc3c87542671c5`. The summary, brief, and topic `whyNow` character limits are 1,600, 340, and 220 respectively. Generation and bounded rewrite give corresponding English targets of 240, 51, and 33 words. Character limits apply in every language. Rewrite dispatch, model effort, the three-send allowance and the existing validators retain their behavior apart from the three requested limits.

The offline comparison replayed 59 complete pre-fit captures through the fitter and checked 38 original-length receipts directly. All 97 drafts were counted once, including superseded attempts with distinct originals. The fitter logged zero overflow rejections for these three fields, and the replay made zero provider calls.

| Field | Prior cap | New cap | Fields measured | Longest | Over prior cap | Over new cap |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Summary | 1,200 | 1,600 | 97 | 1,576 | 19 | 0 |
| Brief | 300 | 340 | 97 | 308 | 4 | 0 |
| Topic whyNow | 160 | 220 | 240 | 192 | 19 | 0 |

Weekly brief opens beside This Week in the Vantage navigation and preserves the selected week. This Week's Read full brief link opens the exact accepted report version on the card. The reader uses the same owner-scoped report and evidence APIs and displays numbered footnotes through the existing source viewer. It prints the active brief with the sources list and stores no additional copy. The existing Plan panel remains in This Week. The header, brief preview, and expandable summary preview are clamped to two, three, and four lines respectively.

Chromium captured both views with English and Simplified Chinese interface labels using the previously admitted Harborlight review from `d71502f32d31`. The stored report text is English in both captures. The first archived baseline active report responded with `503 review_unavailable` from the shared report GET, so the screenshots use Harborlight 5 from the preceding cohort, which returned HTTP 200 from that same endpoint. The fixture showed all 29 footnote buttons, a clipped four-line summary preview, the existing source dialog with a successful exact-version evidence request, and no Vantage write requests. PDF text extraction verified the first heading and last listed source in the four-page printout with the workspace chrome hidden. Screenshots and proof are in `test-output/weekly-brief-dec08/screenshots`.

The pinned production build completed with 216 pages. The pipeline suite passed 2,039 tests with 34 skipped, using a process-local Git line-ending setting for the detached-worktree fixture. The Vantage and i18n web suites passed 926 with 98 skipped and exited on their own. The separate PostgreSQL suite passed all 33 tests, including an accepted report returned to its owner and a same-workspace colleague refused with `404 review_not_found`. Render tests cover a full brief, a Chinese brief with optional items absent, i18n catalogues, historical-week navigation, and the two screens' shared refusal behavior. Pipeline and web typechecks and scoped lint with a 10,240 MB heap passed.

### One-commit live cohort

All ten logical reviews and their scores ran on `46db1b0fe449cc624311d7c31bbe2e92d6aa66fd` using the same restored dataset snapshots and historical rubrics as the preceding cohort. The provider profile retains the existing shared-deployment Judge test setting. Support and historical coverage are macro means over admitted briefs.

| Cohort | Admission, prior → current | Support, prior → current | Coverage, prior → current | Scalar rewrites sent / applied |
| --- | ---: | ---: | ---: | ---: |
| Northstar | 2/5 → 5/5 | 86.78% → 90.31% | 70.00% → 58.00% | 0 / 0 |
| Harborlight | 5/5 → 5/5 | 87.05% → 80.24% | 71.43% → 75.00% | 0 / 0 |

| Review | Admitted | Support | Coverage | Review seconds | Review plus scoring USD | Retained figures | Drops and removed refs |
| --- | --- | ---: | ---: | ---: | ---: | ---: | --- |
| Northstar 1 | Yes | 76.92% | 70.00% | 87.43 | 0.01569431 | 0 | 3 invalid derivations |
| Northstar 2 | Yes | 100.00% | 70.00% | 74.15 | 0.01333969 | 0 | 0 |
| Northstar 3 | Yes | 88.89% | 30.00% | 55.46 | 0.01080708 | 0 | 0 |
| Northstar 4 | Yes | 92.86% | 40.00% | 55.34 | 0.01256578 | 3 | 0 |
| Northstar 5 | Yes | 92.86% | 80.00% | 138.79 | 0.02145977 | 1 | 2 invalid derivations, 1 invalid ref |
| Harborlight 1 | Yes | 76.92% | 67.86% | 103.60 | 0.01565132 | 2 | 1 over-limit figure label, 1 invalid ref |
| Harborlight 2 | Yes | 89.47% | 75.00% | 61.04 | 0.01328166 | 3 | 0 |
| Harborlight 3 | Yes | 83.33% | 78.57% | 87.33 | 0.01354924 | 2 | 1 over-limit figure value, 1 invalid ref |
| Harborlight 4 | Yes | 76.47% | 78.57% | 133.67 | 0.01949773 | 3 | 0 |
| Harborlight 5 | Yes | 75.00% | 75.00% | 45.79 | 0.00984284 | 3 | 0 |

All 15 raw Generation drafts were captured. The longest summary, brief and why-now fields were 1,576, 323 and 171 characters. The fitter logged no prose trims or scalar rewrites. It dropped seven whole figures, five for `invalid_numeric_derivation` and two for `item_string_limit`. It removed three individual refs for `invalid_citation_ref`. No topics or other whole items dropped. These counts include superseded drafts.

All 135 physical sends matched settled receipts. The cohort and scoring added **$0.14568942**, bringing total settled usage to **$1.50877399** against the $3 cap, with zero unresolved or reserved. The presentation demo resumed on its original head and database with HTTP 200 and a ready worker. The disposable cohort database stopped after evidence collection. Receipts are in `test-output/weekly-brief-dec08/cohort/batch-46db1b0fe449`.

## Punctuation-adjacent range operands and archived brief reads

The shared source resolver discovers whole numeric-shaped spans before matching range connectors between them. Punctuation can border a token, with signs, affixes and malformed compound notation still checked against the closed numeric grammar. A range marks both endpoints ineligible. The fitter drops an affected figure and final validation refuses it if present. The property matrix checks 61,824 range strings across the prior connector and notation matrix, both endpoint orders, 46 punctuation characters and seven placements. Integration tests cover both endpoints of `Forecast:($4) to ($3).` and a standalone exact amount at punctuation boundaries.

The earlier archived Harborlight report failed authenticated decryption with its bound report identity. The accepted-report read now returns `409 source_snapshot_regeneration_required` for that failure after ownership and source authority are checked. The same error guides the owner to generate a new brief from This Week, with English and Simplified Chinese messages in both views. A read-only replay of the archived row produced the typed 409, and a recent accepted row opened with the same configured key. That replay isolated the authority callback. Route tests separately cover the owner and authority checks and the existing operational error path.

The full pipeline suite passed 2,077 tests with 34 skipped. The store suite passed 28 with one skipped, and the Vantage and i18n web suites passed 936 with 98 skipped. Typechecks, scoped lint and formatting passed. The replay and tests incurred no provider charges.
