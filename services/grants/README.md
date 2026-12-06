# Grants service

LaunchStack's Grants screens use the existing `/api/proposals` routes. Next.js verifies the session and active workspace, applies route limits and localizes the response. The Python API owns the records and accepts work. An independent Python process polls PostgreSQL, including when all browsers are closed.

## Start

From the repository root, `docker compose up -d --build app grants-api grants-worker` starts the source deployment. The packaged self-host Compose file includes both Grants services by default. The migration service must finish before they start. Both processes use the same database as the web application. Keep the Python API on the private service network.

For host development, start a migrated database and the existing Next.js app. Export the same `DATABASE_URL` in each terminal. When using database-backed file storage, set the web app’s `APP_PUBLIC_URL` to its reachable host address (for example `http://localhost:3000`) so historical citations can load their stored bytes. From `services/grants`, run these commands in separate terminals.

```sh
uv run --frozen uvicorn grants.api:app --host 127.0.0.1 --port 8030
```

```sh
uv run --frozen python -m grants.worker
```

The web bridge reads `GRANTS_API_URL` (default `http://127.0.0.1:8030`). Python reads `GRANTS_PLATFORM_URL` (default `http://127.0.0.1:3000`). The migration provisions a random per-installation service credential. Installations that manage secrets externally can supply the same `GRANTS_SERVICE_TOKEN` to the app, API and worker. Workspace model settings, retention of shared documents and storage configuration stay with the platform.

## Request ownership

| Surface | Python owner | Shared platform dependency |
| --- | --- | --- |
| Home, counts and Sources picker | `domain.py`, `domain_views.py` | Current writer's scoped documents and company-profile view |
| Funder search results, add, save, dismiss, delete | `domain.py` | Connector availability |
| Application create, import, detail, status, checklist and delete | `domain.py`, `domain_inputs.py` | Readable request source, transactional extraction on create |
| Section edit, approval, delete and library save | `domain.py`, `domain_views.py` | Live document access for the draft and saved-answer dependencies |
| Markdown download and export to Sources | `domain.py`, `domain_views.py` | Destination audience check, blob storage and document ingestion |
| Library list, create, edit and delete | `domain.py` | Document provenance |
| Run acceptance, list, detail, decisions and shared History | `runtime.py`, `domain_history.py` | Active writer and reviewer identities |
| Discovery, extraction, drafting, rewrite and application review | `stages.py`, `stages_rules.py`, `stages_evidence.py`, `stages_writes.py` | Scoped retrieval, workspace model selection, usage recording and public grant connectors |
| Funder qualification, revision and approved draft | `workflow.py`, `worker.py` | Current reviewer role and current access to assessment sources |
| Profile tab | Shared `CompanyProfileView` and its existing company-profile API | Same profile owner used by workspace Settings |

## Durability and reviews

Acceptance inserts a versioned run and its dispatch row in one transaction. Workers claim due rows with a lease and renew the lease while working. A replacement claims an expired lease, reads the stable section or assessment checkpoint, and resumes unfinished work. The checkpoint and each local product change commit together. Concurrent user edits cause a visible conflict. Successful finalization settles credits and the daily ledger in the same transaction as the terminal status.

Model calls use the persisted writer's workspace routing and named call receipts. A worker can reconnect to a model result after losing its HTTP response. If the web process dies after sending a model call but before recording the result, the run reports an unknown outcome. Inspect the provider's usage before starting another run. The platform's model-token usage reports provider activity separately from the product credit ledger.

In Funders, expand a listing and choose **Assess eligibility**. The author-defined loop in `workflow.qualify` allows an initial assessment and two revisions. The reviewer sees findings and source quotations. Workspace owners, admins and the `grants_reviewer` role may decide. An ineligible assessment allows revision or decline. An eligible assessment also allows approval. A decision binds to one run, request ID and revision, and must arrive within seven days. A waiting run releases its worker lease. A recorded decision wakes it, including when the worker was offline. Approval rechecks the reviewed funder, source access and reviewer role, then opens one application. The existing ungated manual application and authoring paths remain available.

When the shared platform is starting or unavailable, the worker retains dispatch and backs off to one retry per minute. Once the platform returns, a worker resumes from the last committed checkpoint. A known provider failure remains visible on the run.

## Adopt existing installations

1. Quiesce new Grants submissions on the old web instances. Keep old web instances alive for in-process runs and retain the old Inngest worker for its outstanding events.
2. Inspect the existing queue and partial results before retiring those processes.

```sql
SELECT id, company_id, kind, status, started_at, steps, credits_used
FROM pdr_ai_v2_proposal_runs
WHERE input->>'workflowVersion' IS NULL AND status IN ('queued','running')
ORDER BY created_at;
```

3. Let active legacy executions finish. For an abandoned run, reconcile its saved sections and credit transaction by run ID before marking that specific row failed under the original operator procedure. Start a fresh run for the remaining work. Legacy rows lack the input revisions and checkpoints required for automatic takeover.
4. Apply the additive migration, start the Python API and worker, and switch traffic to the new web build. New rows carry `workflowVersion=1`. Legacy Inngest deliveries cannot claim, expire or fail them. Completed records stay in their existing tables.
5. Before reverting the web deployment, stop acceptance and drain or explicitly reconcile all version-one work, including outstanding human reviews. Leave the Python worker and matching web platform callback available during the drain.

## Verification

Use a disposable migrated Postgres database for the worker tests. The test harness starts real HTTP and worker processes and uses a local platform fixture. The stage suite uses connection-local tables and recording provider adapters.

```sh
cd services/grants
GRANTS_TEST_DATABASE_URL="$DATABASE_URL" uv run --frozen python -m pytest -q -s tests/test_worker_process.py
GRANTS_STAGE_TEST_DATABASE_URL="$DATABASE_URL" uv run --frozen python -m pytest -q tests/test_stages.py
```

The authenticated domain contract test runs against a seeded local stack with `GRANTS_HTTP_TEST_URL`, `GRANTS_TEST_DATABASE_URL` and `DEV_SEED_PASSWORD`. The loopback provider in `tests/provider_fixture.py` serves deterministic Grants.gov, embedding and model responses for local HTTP and UI exercises.
