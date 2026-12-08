# Grants service

LaunchStack's Grants screens use the existing `/api/proposals` routes. Next.js verifies the session and active workspace, applies route limits and localizes the response. The Python API owns the records and accepts work. New runs use a Python Inngest worker and continue after the initiating client disconnects. A separate Python poller drains earlier runs.

## Start

From the repository root, `docker compose up -d --build` starts the source deployment, including the Grants services and Inngest. The packaged self-host stack registers both SDK endpoints with its signed Inngest server. The Python API, native worker, poller and outbox use the migrated web database. Keep the Python services on the private service network.

For host development, start the existing Next.js app, a migrated Postgres database and a local Inngest dev server. From `services/grants`, run each process in its own terminal with the same database. Set the Inngest base URL to the server address as seen by the Python services. When Inngest runs in Docker, set `INNGEST_SERVE_ORIGIN` to an address the container can reach. Set the app’s `APP_PUBLIC_URL` to its reachable host address so stored citations open.

```sh
export INNGEST_DEV=1 INNGEST_BASE_URL=http://127.0.0.1:8288 INNGEST_EVENT_KEY=local
uv run --frozen uvicorn grants.api:app --host 127.0.0.1 --port 8030
uv run --frozen uvicorn grants.inngest_app:app --host 127.0.0.1 --port 8031
uv run --frozen python -m grants.outbox
uv run --frozen python -m grants.worker
```

Configure the server to register the worker at `/api/inngest`. For manual registration on the host, run `curl -fX PUT http://127.0.0.1:8031/api/inngest`. Signed self-host mode uses `INNGEST_DEV=0`, the server's hex signing key on the native worker and its event key on the relay. Native concurrency is two active steps per workspace and eight across the function. Human waits release worker capacity.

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
| Funder qualification, revision and approved draft | `inngest_app.py`, `inngest_steps.py`, `graph.py`, `workflow.py` | Current reviewer role and current access to assessment sources |
| Profile tab | Shared `CompanyProfileView` and its existing company-profile API | Same profile owner used by workspace Settings |

## Durability and reviews

Acceptance records the run, executor, workflow revision and start intent in one transaction. The relay retries until the owning handler consumes the intent. Transport retries reuse the event ID after an uncertain send. A fresh wake after an acknowledged send handles registration and review races. Each native run binds to a single Inngest execution. Inngest schedules named steps, retries failed callbacks and waits for a particular run, workspace, request and revision. Only references and decisions enter broker step results. Postgres stores the source material, authorization and product effects. A step uses a renewable, fenced lease during work. Each local write commits with its checkpoint. Settlement and the terminal status commit together.

The normal UI attaches an `Idempotency-Key` to each run submission. An API caller can supply that header to recover its original acknowledgement. Keys are scoped to the authenticated workspace and writer. Reusing a key with different inputs returns HTTP 409.

The qualification step compiles a bounded LangGraph investigation. A planner proposes up to four checks. At most two run at once and each searches only readable workspace evidence. The reducer retains disagreements and source-version references. Unknown required findings block approval. Native discovery uses a separate graph for public source selection and private ranking. Explicit search terms pass through. Profile-derived terms are limited to public funding topics and locations. Each graph bounds calls, prompt size, time and admitted model output. The adapter requests a provider-side output limit on models that accept it. For endpoints that reject limit parameters it checks the returned usage, using response bytes if usage is missing. Such endpoints can generate more tokens than the graph accepts.

Model calls use the persisted writer's workspace routing and named call receipts. A worker can reconnect to a model result after losing its HTTP response. If the web process dies after sending a model call but before recording the result, the run reports an unknown outcome. Inspect the provider's usage before starting another run. The platform's model-token usage reports provider activity separately from the product credit ledger.

In Funders, expand a listing and choose **Assess eligibility**. The author-defined loop in `inngest_app.qualification` allows an initial assessment and two revisions. The reviewer sees findings and source quotations. Workspace owners, admins and the `grants_reviewer` role may decide. An ineligible assessment allows revision or decline. An eligible assessment also allows approval. A decision binds to one run, request ID and revision, and must arrive within seven days. A waiting run releases its worker lease. A recorded decision wakes it, including when the worker was offline. Approval rechecks the reviewed funder, source access and reviewer role, then opens one application. The existing ungated manual application and authoring paths remain available.

The outbox retains undelivered work across outages. Native steps have up to eight Inngest retries for transient failures. Failure handling records a terminal error if those retries are exhausted. The poller backs off to one retry per minute on platform outages.

## Adopt existing installations

### Upgrading from the Python poller

Apply the additive migration before switching the API. Existing runs keep the `poller` executor and `grants-poller-v1` revision, including pending human reviews. New runs use `inngest` and `grants-inngest-v1`. The migration fences native rows from older poller binaries. Keep the poller running while any of its jobs or reviews remain open.

To roll back new submissions, set `GRANTS_EXECUTOR=poller` and recreate the Grants API. Keep the outbox, native SDK registration, web callback and both workers serving their pinned runs until they drain. Use a new registered revision for incompatible graph, step or prompt changes.

```sql
SELECT executor, workflow_revision, status, count(*)
FROM pdr_ai_v2_proposal_runs
WHERE status IN ('queued', 'running', 'waiting')
GROUP BY executor, workflow_revision, status;
```

### Adopting from the earlier TypeScript executor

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

For the native review/restart test, provide a dedicated dev Inngest instance, a running outbox, the seeded web application and the test provider. The test controls the worker port and registration. Set `DATABASE_URL`, `INNGEST_BASE_URL`, `INNGEST_SERVE_ORIGIN`, `DEV_SEED_PASSWORD` and `GRANTS_INNGEST_TEST_URL` (the web origin). Run `uv run --frozen python -m pytest -qs tests/test_inngest_restart.py`. The default test worker port is 8478. Set `GRANTS_TEST_EVIDENCE` to keep its redacted broker history and process transcript.
