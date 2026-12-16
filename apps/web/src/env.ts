import path from "node:path";
import { fileURLToPath } from "node:url";
import { config as loadDotenv } from "dotenv";
import { z } from "zod";
// Leaf module by design: importing ./server/chat-models here would pull the
// core LLM barrel (ChatOpenAI, openai SDK, yaml) into everything that imports
// ~/env, including next.config.ts at build time.
import { resolveChatEndpoint } from "./server/chat-endpoint";

// `.env` lives at the monorepo root, but Next.js (running from apps/web/) only
// auto-loads `.env` from its own cwd. Load the root file here so this module
// — which acts as the env validation gate — sees the real values regardless of
// whether it's pulled in by next.config.ts, route handlers, scripts, or tests.
// dotenv leaves already-defined process.env entries untouched, so platform-set
// vars (Vercel, Docker, root scripts that pre-load) win.
// apps/web is "type": "module", so __dirname is undefined under raw tsx — derive
// from import.meta.url so backfill scripts and Next bundles both resolve it.
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
loadDotenv({ path: path.resolve(moduleDir, "../../../.env") });

const normalize = (value: unknown) =>
    typeof value === "string" && value.trim().length === 0 ? undefined : value;

const requiredString = () => z.preprocess(normalize, z.string().min(1, "Value is required"));

const optionalString = () => z.preprocess(normalize, z.string().min(1).optional());
const optionalVantageRoute = () =>
    z.preprocess(normalize, z.enum(["default", "fast", "reasoning", "vision"]).optional());

/** The literal `.env.example` once shipped; it is public, so it never signs anything. */
const AUTH_SECRET_PLACEHOLDER = "BETTER_AUTH_SECRET";
const AUTH_SECRET_MIN_LENGTH = 32;
const AUTH_SECRET_HINT = "Generate one with: openssl rand -base64 32";

/**
 * BETTER_AUTH_SECRET signs session cookies and reset tokens. better-auth only
 * warns on a short or low-entropy secret, so refuse at boot instead: a copied
 * placeholder would sign every session with a value from the public repo.
 */
export const betterAuthSecretSchema = z.preprocess(
    normalize,
    z
        .string({ required_error: `BETTER_AUTH_SECRET is required. ${AUTH_SECRET_HINT}` })
        .superRefine((value, ctx) => {
            if (value === AUTH_SECRET_PLACEHOLDER) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `BETTER_AUTH_SECRET is still the .env.example placeholder. ${AUTH_SECRET_HINT}`,
                });
            } else if (value.length < AUTH_SECRET_MIN_LENGTH) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    message: `BETTER_AUTH_SECRET must be at least ${AUTH_SECRET_MIN_LENGTH} characters. ${AUTH_SECRET_HINT}`,
                });
            }
        })
);

const serverSchema = z.object({
    // Non-empty string only — avoid z.string().url(): many valid Prisma/Postgres URLs fail strict URL parsing (password encoding, sslmode params, etc.).
    DATABASE_URL: requiredString(),
    // Optional override used only by the migration runner and drizzle-kit.
    // Must be a DIRECT (session) connection: the runner takes a session-level
    // advisory lock, which does not survive a transaction-mode pooler such as
    // pgbouncer, Supabase :6543, or a Neon pooled endpoint. Falls back to
    // DATABASE_URL when unset.
    MIGRATE_DATABASE_URL: optionalString(),
    // OPENAI_API_KEY is optional when AI_API_KEY is set (validated in superRefine)
    OPENAI_API_KEY: optionalString(),
    OPENAI_MODEL: optionalString(),
    // Chat: one OpenAI-compatible endpoint, its credential, and the file
    // describing which models it serves. Model ids and per-model behavior live
    // in that file, never here.
    CHAT_BASE_URL: optionalString(),
    CHAT_API_KEY: optionalString(),
    CHAT_MODELS_CONFIG: optionalString(),
    EMBEDDING_INDEX: optionalString(),
    // 32 raw bytes encoded as base64 (44 chars). Used to encrypt per-company
    // embedding provider credentials at rest. Required whenever a company sets
    // its own API key through the settings UI. Generate with:
    //   node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
    EMBEDDING_SECRETS_KEY: optionalString(),
    VANTAGE_WEEKLY_REVIEW_ENABLED: z.preprocess(normalize, z.enum(["true", "false"]).optional()),
    VANTAGE_V2_ENABLED: z.preprocess(normalize, z.enum(["true", "false"]).optional()),
    VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT: z.preprocess(
        normalize,
        z.enum(["true", "false"]).optional()
    ),
    VANTAGE_WEEKLY_REVIEW_GENERATION_ROUTE: optionalVantageRoute(),
    VANTAGE_WEEKLY_REVIEW_GENERATION_EFFORT: z.preprocess(
        normalize,
        z.enum(["none", "low", "medium"]).optional()
    ),
    VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE: optionalVantageRoute(),
    // A `models:` entry in chat-models.yaml; defaults to the entry named `judge`.
    VANTAGE_WEEKLY_REVIEW_JUDGE_MODEL: optionalString(),
    VANTAGE_TOPIC_FIRST_DIGEST_ROUTE: optionalVantageRoute(),
    VANTAGE_TOPIC_FIRST_EXPLORATION_ROUTE: optionalVantageRoute(),
    OPENROUTER_API_KEY: optionalString(),
    GOOGLE_AI_API_KEY: optionalString(),
    GOOGLE_MODEL: optionalString(),
    OLLAMA_BASE_URL: optionalString(),
    OLLAMA_MODEL: optionalString(),
    OLLAMA_EMBEDDING_MODEL: optionalString(),
    OLLAMA_EMBEDDING_DIMENSION: optionalString(),
    OLLAMA_EMBEDDING_VERSION: optionalString(),
    HUGGINGFACE_API_KEY: optionalString(),
    HUGGINGFACE_EMBEDDING_MODEL: optionalString(),
    HUGGINGFACE_EMBEDDING_DIMENSION: optionalString(),
    HUGGINGFACE_EMBEDDING_VERSION: optionalString(),
    // Signs session cookies and verification tokens (see betterAuthSecretSchema).
    // Rotating it invalidates every live session (users just sign in again).
    BETTER_AUTH_SECRET: betterAuthSecretSchema,
    // Public origin of the app (e.g. https://app.example.com). Browser sign-up
    // is refused with "Invalid origin" without it, locally too
    // (http://localhost:3000); behind a proxy it is the outside hostname, so
    // callback URLs and trusted origins resolve there.
    BETTER_AUTH_URL: optionalString(),
    // Optional social sign-in. Auth works credentials-only without these;
    // a provider appears on the sign-in page only when both halves are set.
    AUTH_GOOGLE_CLIENT_ID: optionalString(),
    AUTH_GOOGLE_CLIENT_SECRET: optionalString(),
    AUTH_GITHUB_CLIENT_ID: optionalString(),
    AUTH_GITHUB_CLIENT_SECRET: optionalString(),
    // Microsoft work, school and personal accounts. TENANT_ID narrows who can
    // sign in (common | organizations | consumers | a tenant id; default
    // common); AUTH_MICROSOFT_AUTHORITY moves sign-in to a national cloud.
    AUTH_MICROSOFT_CLIENT_ID: optionalString(),
    AUTH_MICROSOFT_CLIENT_SECRET: optionalString(),
    AUTH_MICROSOFT_TENANT_ID: optionalString(),
    AUTH_MICROSOFT_AUTHORITY: optionalString(),
    // The deployment's own OpenID Connect identity provider (Okta, Entra,
    // Keycloak, Authentik…): its issuer URL, a client, and the button's name
    // ("Continue with <AUTH_OIDC_NAME>", default "SSO").
    AUTH_OIDC_ISSUER: optionalString(),
    AUTH_OIDC_CLIENT_ID: optionalString(),
    AUTH_OIDC_CLIENT_SECRET: optionalString(),
    AUTH_OIDC_NAME: optionalString(),
    BLOB_READ_WRITE_TOKEN: optionalString(),
    UPLOADTHING_TOKEN: optionalString(),
    DATALAB_API_KEY: optionalString(),
    // Web search: SEARCH_PROVIDER picks one engine for every feature, and the
    // engine needs its key (SearXNG: its address). Unset or empty, the first
    // configured engine in this order is used. Read at call time by
    // @launchstack/tools/web-research; validated here so a typo fails boot.
    // `fallback` and `parallel` were trend-search strategies; they are retired
    // and count as unset, so old configurations still boot.
    SEARCH_PROVIDER: z.preprocess(
        value => (typeof value === "string" ? normalize(value.trim().toLowerCase()) : value),
        z
            .enum(
                [
                    "exa",
                    "serper",
                    "brave",
                    "tavily",
                    "searchapi",
                    "searxng",
                    "fallback",
                    "parallel",
                ],
                {
                    errorMap: () => ({
                        message:
                            "SEARCH_PROVIDER must be one of exa, serper, brave, tavily, searchapi, searxng (or empty to use the first configured one).",
                    }),
                }
            )
            .optional()
    ),
    EXA_API_KEY: optionalString(),
    SERPER_API_KEY: optionalString(),
    BRAVE_SEARCH_API_KEY: optionalString(),
    TAVILY_API_KEY: optionalString(),
    SEARCHAPI_API_KEY: optionalString(),
    // A SearXNG instance with the JSON format enabled, e.g. http://searxng:8080.
    SEARXNG_URL: z.preprocess(normalize, z.string().url().optional()),
    // Foursquare Places API (for Client Prospector)
    FOURSQUARE_SERVICE_KEY: optionalString(),
    // Distribution pipeline — optional ports (design §4.6). Unset = stage skipped.
    OPENSANCTIONS_API_URL: optionalString(),
    OPENSANCTIONS_API_KEY: optionalString(),
    TRADE_DATA_PROVIDER: optionalString(),
    // Investor relations — SEC asks every automated caller for "<name> <email>".
    SEC_EDGAR_USER_AGENT: optionalString(),
    // Platform API Keys for Marketing Pipeline
    REDDIT_CLIENT_ID: optionalString(),
    REDDIT_CLIENT_SECRET: optionalString(),
    REDDIT_USER_AGENT: optionalString(),
    TWITTER_BEARER_TOKEN: optionalString(),
    LINKEDIN_ACCESS_TOKEN: optionalString(),
    BLUESKY_HANDLE: optionalString(),
    BLUESKY_APP_PASSWORD: optionalString(),
    // Which workspace (company id) the keys above post for. Unset, they belong
    // to the only workspace on the server; with two or more workspaces and
    // nothing set, no workspace may post through them (each connects its own).
    BRAND_DEPLOYMENT_ACCOUNTS_COMPANY_ID: optionalString(),
    // Azure Document Intelligence (for OCR pipeline)
    AZURE_DOC_INTELLIGENCE_ENDPOINT: optionalString(),
    AZURE_DOC_INTELLIGENCE_KEY: optionalString(),
    // prebuilt-layout (default): text, reading order, tables. prebuilt-read:
    // text only, roughly a seventh of the per-page price.
    AZURE_DOC_INTELLIGENCE_MODEL: z.preprocess(
        normalize,
        z.enum(["prebuilt-layout", "prebuilt-read"]).optional()
    ),
    // Landing.AI (fallback OCR for complex documents)
    LANDING_AI_API_KEY: optionalString(),
    // LangSmith configuration (optional, for tracing and monitoring)
    LANGCHAIN_TRACING_V2: z.preprocess(
        val => val === "true" || val === "1",
        z.boolean().optional()
    ),
    LANGCHAIN_API_KEY: optionalString(),
    LANGCHAIN_PROJECT: optionalString(), // Optional project name for LangSmith
    // Which kind of deployment this is. Unset means self-hosted: the hosted
    // service opts IN to cloud behaviour rather than every self-hoster opting
    // out of it.
    //
    // The asymmetry is deliberate. If the hosted deploy forgets this var, one
    // operator who owns the environment loses usage metering and fixes it in
    // seconds. If a self-hoster forgets it, their instance refuses uploads the
    // moment a workspace exhausts its signup grant — and there is no way to add
    // credits from anywhere in the product. The failure that lands on the party
    // who cannot fix it must not be the default.
    //
    // Read via ~/server/deployment, never directly: a `.default()` here does NOT
    // apply under SKIP_ENV_VALIDATION (see parseServerEnv), so the fallback has
    // to exist in code as well.
    DEPLOYMENT_MODE: z.enum(["self-hosted", "cloud"]).optional(),
    // Inngest event key — required for cloud deploys; warned about otherwise
    INNGEST_EVENT_KEY: optionalString(),
    // Agent-knowledge connector. Reads Claude Code / Codex knowledge from the
    // filesystem of the machine running this server, so it stays off unless a
    // deployment explicitly opts in — on a shared host the server's disk is not
    // the user's disk.
    AGENT_KNOWLEDGE_CONNECTOR_ENABLED: optionalString(),
    // Path-separator-delimited allowlist of project directories the connector
    // may scan (`:` on POSIX, `;` on Windows). Global `~/.claude` and `~/.codex`
    // are always in scope when the connector is enabled; this governs
    // project-scoped roots only.
    AGENT_KNOWLEDGE_PROJECT_ROOTS: optionalString(),
    // Agent-sessions connector. Imports Claude Code / Codex session transcripts
    // from `~/.claude/projects` and `~/.codex/sessions` on the machine running
    // this server. Same trust model as the agent-knowledge connector, so the
    // same default: off unless a deployment explicitly opts in.
    AGENT_SESSIONS_CONNECTOR_ENABLED: optionalString(),
    // Workspace connections (OAuth). All optional — with no client pair set a
    // provider's Connect button renders "not configured" and its routes
    // decline. Each pair comes from an OAuth app the deployment registers with
    // that provider; the redirect URI to register is
    // <BETTER_AUTH_URL>/api/connectors/<provider>/oauth/callback (slack, github, notion).
    // Storing a grant also requires EMBEDDING_SECRETS_KEY — without it there
    // is nowhere safe to put a token, so the connector declines to exist.
    // (Google Drive's pair is GOOGLE_OAUTH_CLIENT_ID/SECRET below, shared
    // with Drive-linked files.)
    // Slack app client pair (OAuth v2 bot install). Distinct from
    // SLACK_BOT_TOKEN below, which remains the deployment-global fallback.
    SLACK_CLIENT_ID: optionalString(),
    SLACK_CLIENT_SECRET: optionalString(),
    // GitHub OAuth app pair. GITHUB_OAUTH_* to keep clear of GITHUB_TOKEN,
    // the deployment-global PAT fallback used by the repo explainer.
    GITHUB_OAUTH_CLIENT_ID: optionalString(),
    GITHUB_OAUTH_CLIENT_SECRET: optionalString(),
    // Notion public connection pair, from Notion's developer portal. Its
    // capabilities should be read content only; Notion's own consent screen
    // picks the pages. Redirect URI to register:
    // <BETTER_AUTH_URL>/api/connectors/notion/oauth/callback.
    NOTION_OAUTH_CLIENT_ID: optionalString(),
    NOTION_OAUTH_CLIENT_SECRET: optionalString(),
    // LinkedIn app client pair for Growth › Brand: a workspace signs in and
    // posts as its members and the Pages they administer. Redirect URI to
    // register: <BETTER_AUTH_URL>/api/connectors/linkedin/oauth/callback.
    // LINKEDIN_OAUTH_SCOPES must list exactly the scopes the app's Auth tab
    // shows (space-separated); unset means the self-serve set
    // "openid profile email w_member_social" (profiles only, no Pages).
    LINKEDIN_CLIENT_ID: optionalString(),
    LINKEDIN_CLIENT_SECRET: optionalString(),
    LINKEDIN_OAUTH_SCOPES: optionalString(),
    // Overrides for LinkedIn's endpoints and API version. Only a dev
    // stand-in (/dev/stand-ins/linkedin) or a version rotation needs them.
    LINKEDIN_OAUTH_BASE_URL: optionalString(),
    LINKEDIN_API_BASE_URL: optionalString(),
    LINKEDIN_API_VERSION: optionalString(),
    // Bluesky PDS and public AppView; default bsky.social / public.api.bsky.app.
    BLUESKY_SERVICE_URL: optionalString(),
    BLUESKY_APPVIEW_URL: optionalString(),
    // services/transcription (ADR-004) — Whisper transcription + yt-dlp
    // download. Used by the voice features when TRANSCRIPTION_PROVIDER=sidecar
    // or when transcribing video-platform URLs.
    TRANSCRIPTION_SERVICE_URL: optionalString(),
    // Shared secret sent as X-API-Key on every transcription-service call.
    // The service fails closed: unset means every call returns 401 rather than
    // running unauthenticated.
    TRANSCRIPTION_SERVICE_API_KEY: optionalString(),
    // services/adeu-ai-docs-editing (ADR-004, renamed in ADR-007) — the
    // authoritative Adeu DOCX redlining service, plus its fail-closed
    // X-API-Key secret.
    ADEU_SERVICE_API_KEY: optionalString(),
    // Deprecated by ADR-007: read as fallbacks for ADEU_SERVICE_* so existing
    // deployments keep working across the rename.
    DOCUMENT_EDITOR_URL: optionalString(),
    DOCUMENT_EDITOR_API_KEY: optionalString(),
    // Legacy (deprecated by ADR-004): the sidecar was split into
    // services/transcription and services/adeu-ai-docs-editing. SIDECAR_URL and
    // SIDECAR_API_KEY are still read as fallbacks for TRANSCRIPTION_SERVICE_*
    // (with a warning); the sidecar embed/rerank/NER inference surface they
    // used to enable was removed entirely — no service ever implemented it.
    SIDECAR_URL: optionalString(),
    SIDECAR_API_KEY: optionalString(),
    ADEU_SERVICE_URL: optionalString(),
    // Gotenberg PDF rendering (ADR-009) — DOCX/Office → PDF via LibreOffice,
    // HTML/Markdown → PDF via Chromium. Gotenberg is the one PDF owner:
    // unset, every PDF-producing route returns a typed 503.
    GOTENBERG_SERVICE_URL: optionalString(),
    // Basic-auth pair for the service (it runs with --api-enable-basic-auth,
    // failing closed like the other compute services' X-API-Key). Both or
    // neither — a lone half is a configuration error at client construction.
    GOTENBERG_SERVICE_USERNAME: optionalString(),
    GOTENBERG_SERVICE_PASSWORD: optionalString(),
    // services/document-converter (ADR-004) — the consolidated OCR routing,
    // vision classification, PDF page rendering, and Docling parsing service.
    // When set, DOCLING becomes available and DoclingIngestionAdapter takes
    // over Office formats.
    DOCUMENT_CONVERTER_URL: optionalString(),
    // Shared secret sent as X-API-Key on every converter call. The converter
    // fails closed: there is deliberately NO legacy fallback for this value —
    // when it is unset, every routing/parsing call returns 401 rather than
    // silently running unauthenticated. Set the same value in the converter's
    // own environment (CONVERTER_API_KEY).
    DOCUMENT_CONVERTER_API_KEY: optionalString(),
    // Legacy (deprecated by ADR-004): read only as a URL fallback for
    // DOCUMENT_CONVERTER_URL so existing deployments keep routing.
    OCR_ROUTER_URL: optionalString(),
    // Legacy (deprecated by ADR-004): the ocr-worker service was removed;
    // this variable is ignored with a startup warning.
    OCR_WORKER_URL: optionalString(),
    // Model for OCR vision classification (default: gemini-3.8-flash). Any OpenAI-compatible vision model.
    OCR_VISION_MODEL: optionalString(),
    // Optional pin on the OCR order (Azure → Docling → Landing AI → Datalab →
    // text layer). Empty means unpinned — Compose passes "" when it is unset.
    // The Marker provider was removed by ADR-004 (it always aliased Docling),
    // so it is deliberately absent here and rejected with an actionable error.
    OCR_DEFAULT_PROVIDER: z.preprocess(
        normalize,
        z
            .enum(["DOCLING", "NATIVE_PDF", "AZURE", "LANDING_AI", "DATALAB"], {
                errorMap: () => ({
                    message:
                        "OCR_DEFAULT_PROVIDER must be one of DOCLING, NATIVE_PDF, AZURE, LANDING_AI, DATALAB. " +
                        "The Marker provider was removed (ADR-004): it never had a real implementation and " +
                        "silently aliased Docling — set OCR_DEFAULT_PROVIDER=DOCLING instead.",
                }),
            })
            .optional()
    ),
    // How PDFs are read. provider-first (the default) sends every PDF to the
    // first OCR engine that can run — OCR_DEFAULT_PROVIDER when it can, else
    // the order above — then the next engines, and reads the text layer only
    // when they all fail; with no engine at all it reads the text layer.
    // text-layer-first uses a PDF's own text when it has one and sends only
    // scans to OCR. Empty means unset.
    OCR_PDF_STRATEGY: z.preprocess(
        normalize,
        z.enum(["text-layer-first", "provider-first"]).optional()
    ),
    // Where this app's other services (document converter, Word editor,
    // worker) reach it to fetch /api/files URLs; it must be in their
    // ALLOWED_FETCH_ORIGINS. Unset, the converter and file reads use the
    // Compose service http://app:3000 and upload processing uses the request
    // origin, while what the worker runs without a request (Drive and Gmail
    // connector imports, Drive reconcile) fails on database-backed files — so
    // set it whenever storage is database-backed. It may be an internal
    // address, so nothing a person or OAuth provider opens is built on it:
    // those use BETTER_AUTH_URL (server/public-origin.ts).
    APP_PUBLIC_URL: optionalString(),
    // Signs short-lived tokens that let the OCR worker read /api/files URLs
    // without a session. Required alongside OCR_WORKER_URL when documents
    // are stored in the database; without it those fetches get a 401.
    // Generate with:
    //   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
    FILE_ACCESS_TOKEN_SECRET: optionalString(),
    // The MCP server (/api/mcp) that lets Claude, ChatGPT and Gemini search
    // this workspace and save conversations to it. On unless set to "false".
    // Also off, with a warning, when BETTER_AUTH_URL is neither HTTPS nor a
    // loopback address: OAuth for assistants needs one of the two. Read
    // directly from process.env by ~/server/mcp/config (the auth module is in
    // the middleware bundle).
    MCP_SERVER_ENABLED: optionalString(),
    // Bearer token required by GET /api/metrics (Prometheus scrapers).
    // In production the endpoint returns 503 if this is unset.
    METRICS_SCRAPE_TOKEN: optionalString(),
    // HMAC key for the unsubscribe links in outgoing campaign mail. Read
    // directly from process.env by packages/features (which cannot import this
    // module), and throws there if unset or under 16 chars — so a campaign send
    // fails at the point of use rather than here. Declared for documentation and
    // so it appears in the same place as every other secret.
    // Generate with:
    //   node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
    EMAIL_UNSUBSCRIBE_SECRET: optionalString(),
    // When false/unset, campaign sends run as a dry run and no mail leaves the
    // machine. Read directly by the send routes.
    EMAIL_SENDING_ENABLED: optionalString(),
    // Signing key Inngest uses to verify requests to the serve endpoint. Read by
    // the Inngest SDK itself, not by this app; declared so it is documented.
    INNGEST_SIGNING_KEY: optionalString(),
    // Stage F of ingestion: LLM entity extraction into the kg_* tables. Off
    // unless set (ADR-011): nothing user-facing reads the graph, and it bills
    // an NER call per five chunks of every upload.
    ENABLE_ENTITY_EXTRACTION: z.preprocess(
        val => val === "true" || val === "1",
        z.boolean().optional()
    ),
    // Enable Graph RAG retrieval (needs ENABLE_ENTITY_EXTRACTION to have
    // populated kg_*; not covered by the golden retrieval tests).
    ENABLE_GRAPH_RETRIEVER: z.preprocess(
        val => val === "true" || val === "1",
        z.boolean().optional()
    ),
    // The company-facts leg: cited facts from the company-metadata projection
    // join the chat ensemble (ADR-011). On unless explicitly "false" / "0".
    ENABLE_COMPANY_FACTS_RETRIEVER: z.preprocess(
        val => !(val === "false" || val === "0"),
        z.boolean().optional()
    ),
    // Enable retrieval over user-authored notes in the ensemble search.
    // Off by default: empty-notes deployments would just run extra SQL.
    ENABLE_NOTES_RETRIEVER: z.preprocess(
        val => val === "true" || val === "1",
        z.boolean().optional()
    ),
    NEO4J_URI: optionalString(),
    NEO4J_USERNAME: optionalString(),
    NEO4J_PASSWORD: optionalString(),
    // Storage provider configuration
    // "s3" → any S3-compatible endpoint (AWS, MinIO, SeaweedFS, etc.)
    // "database" → base64 fallback stored in Postgres fileUploads.fileData
    // Unset → auto-detect: "s3" if S3 env vars are present, else "database"
    NEXT_PUBLIC_STORAGE_PROVIDER: z.enum(["s3", "database"]).optional(),
    NEXT_PUBLIC_S3_ENDPOINT: optionalString(),
    S3_PUBLIC_ENDPOINT: optionalString(), // Browser-facing S3 URL (defaults to NEXT_PUBLIC_S3_ENDPOINT)
    S3_REGION: optionalString(),
    S3_ACCESS_KEY: optionalString(),
    S3_SECRET_KEY: optionalString(),
    S3_BUCKET_NAME: optionalString(),
    // Repo Explainer
    GITHUB_TOKEN: optionalString(),
    // Global AI provider fallback — set once to route ALL capabilities to one provider
    // Per-capability env vars override these when set
    AI_BASE_URL: optionalString(), // e.g. https://api.siliconflow.cn/v1
    AI_API_KEY: optionalString(),
    // Per-capability overrides (optional — falls back to AI_BASE_URL / AI_API_KEY / OPENAI_API_KEY)
    EMBEDDING_API_BASE_URL: optionalString(),
    EMBEDDING_API_KEY: optionalString(),
    EMBEDDING_MODEL: optionalString(),
    RERANK_API_BASE_URL: optionalString(),
    RERANK_API_KEY: optionalString(),
    RERANK_MODEL: optionalString(), // required when RERANK_API_BASE_URL is set; else defaults to gemini-3.8-flash
    NER_API_BASE_URL: optionalString(), // e.g. https://api.siliconflow.cn/v1 (Qwen3.5-4B free)
    NER_API_KEY: optionalString(),
    NER_MODEL: optionalString(), // default gemini-3.8-flash; e.g. Qwen/Qwen3.5-4B
    TRANSCRIPTION_API_BASE_URL: optionalString(), // defaults to the Gemini endpoint
    TRANSCRIPTION_API_KEY: optionalString(),
    TRANSCRIPTION_MODEL: optionalString(), // defaults to gemini-3.8-flash
    GEMINI_TTS_VOICE: optionalString(), // Chirp 3: HD voice; defaults to en-US-Chirp3-HD-Kore
    // Transcription mode: "sidecar" routes uploads to the self-hosted
    // services/transcription deployment (TRANSCRIPTION_SERVICE_URL). It is the
    // only capability that still has a self-hosted mode — the sidecar rerank
    // and NER providers were phantoms and were removed with their
    // RERANK_PROVIDER / NER_PROVIDER selectors (ADR-004 §5).
    TRANSCRIPTION_PROVIDER: z.enum(["cloud", "sidecar"]).optional(),
    // Token system
    TOKEN_SIGNUP_BONUS: optionalString(),
    // Per-person monthly AI allowance on this server's own models: tokens in
    // plus out, summed over every workspace the person belongs to, reset on
    // the 1st (UTC). Unset or 0 means no server-wide cap; workspace admins can
    // still set their own limits. Read via ~/server/ai-usage/quota.
    AI_MONTHLY_TOKEN_LIMIT_PER_USER: optionalString(),
    // Comma-separated emails the server-wide allowance never applies to.
    AI_TOKEN_LIMIT_EXEMPT_EMAILS: optionalString(),
    // Converting embeddings and web searches into chat-token equivalents (by
    // what they cost) for usage and allowances; see ~/server/ai-usage/weights.
    // USD per 1M standard chat tokens (default: the Standard model's declared
    // price, else 1.00), per 1M embedding tokens (default: the model's list
    // price) and per 1,000 web searches (default: the provider's list price).
    AI_USAGE_CHAT_PRICE_PER_MTOK: optionalString(),
    AI_USAGE_EMBEDDING_PRICE_PER_MTOK: optionalString(),
    AI_USAGE_WEB_SEARCH_PRICE_PER_1K: optionalString(),
    // The operator's own prices for models and search providers the built-in
    // list doesn't know: inline JSON or a path to a JSON file. See
    // ~/server/ai-usage/price-table for the shape.
    AI_USAGE_PRICES: optionalString(),
    // Collaboration: meetings held in channels, with agents that may run on
    // other machines. COLLAB_HUB_SECRET is the shared secret every remote agent
    // worker signs its requests with — without it the hub refuses to accept any
    // node, which is the safe default for a deployment that does not use them.
    COLLAB_HUB_SECRET: optionalString(),
    COLLAB_HUB_ID: optionalString(),
    // Slack: `SLACK_BOT_TOKEN` posts meeting turns into a channel;
    // `SLACK_SIGNING_SECRET` verifies inbound Events API deliveries so a human
    // can steer a meeting from Slack. Both are required for two-way mirroring.
    SLACK_BOT_TOKEN: optionalString(),
    SLACK_SIGNING_SECRET: optionalString(),
    SLACK_WEBHOOK_URL: optionalString(),
    // Drive-linked files: PDFs and Word docs manually editable via a durable
    // Google Drive sync. Dark until GOOGLE_DOCS_EDITING_ENABLED=true AND the
    // OAuth client below exists — the GCP consent screen is the one real
    // lead-time item, so the flag ships off by default.
    GOOGLE_DOCS_EDITING_ENABLED: optionalString(),
    GOOGLE_OAUTH_CLIENT_ID: optionalString(),
    GOOGLE_OAUTH_CLIENT_SECRET: optionalString(),
    // Absolute callback URL registered on the GCP OAuth client. Defaults to
    // `${BETTER_AUTH_URL}/api/connectors/google/oauth/callback`, falling back
    // to the request origin in dev.
    GOOGLE_OAUTH_REDIRECT_URL: optionalString(),
    // Quiet period before the reconciler pulls a Drive revision (minutes,
    // default 10) — Docs autosaves per keystroke; a settled revision becomes
    // one document version instead of eight.
    GOOGLE_DOCS_SETTLE_MINUTES: optionalString(),
    // Gmail connector (per-member mailbox sync into a private folder). Uses
    // the same GOOGLE_OAUTH_* client, but gmail.readonly is a restricted
    // scope the consent screen must carry (and Google must verify unless the
    // app is Internal), so it stays dark until the operator flips this on.
    GMAIL_CONNECTOR_ENABLED: optionalString(),
    // Google Drive folder import. drive.file (the default) only reaches files
    // picked one by one, so a picked folder arrives empty; this flag lets the
    // panel's "Allow folder access" ask for drive.readonly (a plain connect
    // never does), a restricted scope the consent screen must carry (and
    // Google must verify unless the app is Internal), so it ships off.
    GOOGLE_DRIVE_FOLDER_ACCESS_ENABLED: optionalString(),
    // Development only: answer for Google (OAuth, Drive, Picker) from the
    // stand-in `next dev` serves under /dev/stand-ins/google. Ignored when
    // the /dev routes are off.
    GOOGLE_STAND_IN_URL: optionalString(),
    // Microsoft 365 connectors: OneDrive and SharePoint files for the
    // workspace, and (with OUTLOOK_CONNECTOR_ENABLED) each member's own
    // Outlook mailbox. One Entra app registration, separate from the sign-in
    // one (AUTH_MICROSOFT_*): this one holds Graph permissions and its
    // redirect is `${BETTER_AUTH_URL}/api/connectors/microsoft/oauth/callback`.
    MICROSOFT_OAUTH_CLIENT_ID: optionalString(),
    MICROSOFT_OAUTH_CLIENT_SECRET: optionalString(),
    // `common` (any work, school or personal account) unless set to one
    // tenant's id or domain, which keeps other organisations out.
    MICROSOFT_OAUTH_TENANT_ID: optionalString(),
    // Outlook mail is opt-in per deployment: Mail.Read reaches a whole
    // mailbox, and many tenants want an admin to consent to it first.
    OUTLOOK_CONNECTOR_ENABLED: optionalString(),
    // Development only: answer for Microsoft (sign-in consent and Graph) from
    // the stand-in `next dev` serves under /dev/stand-ins/microsoft. Ignored
    // when the /dev routes are off.
    MICROSOFT_STAND_IN_URL: optionalString(),
    // In-app feedback (bug reports + feature requests). The triagers' emails,
    // comma/space/semicolon separated; unset keeps the feature off. Read per
    // call by ~/server/feedback/access.
    FEEDBACK_ADMIN_EMAILS: optionalString(),
    // Optional Slack or Discord incoming webhook told about each new report
    // (one line: kind, title, link — never the body or screenshots). Checked
    // at send time, so a malformed value disables it rather than the boot.
    FEEDBACK_WEBHOOK_URL: optionalString(),
    // CORS
    CORS_ALLOWED_ORIGINS: optionalString(),
    // Logging
    LOG_LEVEL: z.enum(["fatal", "error", "warn", "info", "debug", "trace"]).optional(),
});

const serverSchemaRefined = serverSchema.superRefine((data, ctx) => {
    // Chat reaches exactly one OpenAI-compatible endpoint. CHAT_BASE_URL names
    // it; the deprecated single-provider variables are translated for one
    // release when they unambiguously describe one endpoint. Which models that
    // endpoint serves is validated when the configuration file is parsed, not
    // here — env only has to establish that an endpoint exists.
    try {
        resolveChatEndpoint(data);
    } catch (error) {
        ctx.addIssue({
            code: z.ZodIssueCode.custom,
            path: ["CHAT_BASE_URL"],
            message:
                error instanceof Error
                    ? error.message
                    : "Configure an OpenAI-compatible chat endpoint",
        });
    }

    if (data.NEXT_PUBLIC_STORAGE_PROVIDER === "s3") {
        const required = [
            "NEXT_PUBLIC_S3_ENDPOINT",
            "S3_REGION",
            "S3_ACCESS_KEY",
            "S3_SECRET_KEY",
            "S3_BUCKET_NAME",
        ] as const;
        for (const key of required) {
            if (!data[key]) {
                ctx.addIssue({
                    code: z.ZodIssueCode.custom,
                    path: [key],
                    message: `${key} is required when NEXT_PUBLIC_STORAGE_PROVIDER is "s3"`,
                });
            }
        }
    }
});

const clientSchema = z.object({
    NEXT_PUBLIC_UPLOADTHING_ENABLED: z.preprocess(
        val => val === "true" || val === "1",
        z.boolean().optional()
    ),
    NEXT_PUBLIC_STORAGE_PROVIDER: z.enum(["s3", "database"]).optional(),
    NEXT_PUBLIC_S3_ENDPOINT: optionalString(),
    // Google Picker needs a browser API key (restricted to the Picker API) and
    // the Cloud project number — setAppId is what registers the drive.file
    // grant for picked items to our OAuth client.
    NEXT_PUBLIC_GOOGLE_API_KEY: optionalString(),
    NEXT_PUBLIC_GOOGLE_APP_ID: optionalString(),
});

const skipValidation =
    process.env.SKIP_ENV_VALIDATION === "true" || process.env.SKIP_ENV_VALIDATION === "1";

const parseEnv = <T extends z.AnyZodObject>(schema: T, values: z.input<T>): z.infer<T> => {
    if (skipValidation) {
        const result = schema.partial().safeParse(values);
        if (result.success) {
            return result.data as z.infer<T>;
        }

        return values as z.infer<T>;
    }

    return schema.parse(values);
};

function parseServerEnv() {
    const rawValues = {
        DATABASE_URL: process.env.DATABASE_URL,
        MIGRATE_DATABASE_URL: process.env.MIGRATE_DATABASE_URL,
        OPENAI_API_KEY: process.env.OPENAI_API_KEY,
        OPENAI_MODEL: process.env.OPENAI_MODEL,
        CHAT_BASE_URL: process.env.CHAT_BASE_URL,
        CHAT_API_KEY: process.env.CHAT_API_KEY,
        CHAT_MODELS_CONFIG: process.env.CHAT_MODELS_CONFIG,
        EMBEDDING_INDEX: process.env.EMBEDDING_INDEX,
        EMBEDDING_SECRETS_KEY: process.env.EMBEDDING_SECRETS_KEY,
        VANTAGE_WEEKLY_REVIEW_ENABLED: process.env.VANTAGE_WEEKLY_REVIEW_ENABLED,
        VANTAGE_V2_ENABLED: process.env.VANTAGE_V2_ENABLED,
        VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT: process.env.VANTAGE_ALLOW_SHARED_JUDGE_DEPLOYMENT,
        VANTAGE_WEEKLY_REVIEW_GENERATION_ROUTE: process.env.VANTAGE_WEEKLY_REVIEW_GENERATION_ROUTE,
        VANTAGE_WEEKLY_REVIEW_GENERATION_EFFORT:
            process.env.VANTAGE_WEEKLY_REVIEW_GENERATION_EFFORT,
        VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE: process.env.VANTAGE_WEEKLY_REVIEW_JUDGE_ROUTE,
        VANTAGE_WEEKLY_REVIEW_JUDGE_MODEL: process.env.VANTAGE_WEEKLY_REVIEW_JUDGE_MODEL,
        VANTAGE_TOPIC_FIRST_DIGEST_ROUTE: process.env.VANTAGE_TOPIC_FIRST_DIGEST_ROUTE,
        VANTAGE_TOPIC_FIRST_EXPLORATION_ROUTE: process.env.VANTAGE_TOPIC_FIRST_EXPLORATION_ROUTE,
        OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
        GOOGLE_AI_API_KEY: process.env.GOOGLE_AI_API_KEY,
        GOOGLE_MODEL: process.env.GOOGLE_MODEL,
        OLLAMA_BASE_URL: process.env.OLLAMA_BASE_URL,
        OLLAMA_MODEL: process.env.OLLAMA_MODEL,
        OLLAMA_EMBEDDING_MODEL: process.env.OLLAMA_EMBEDDING_MODEL,
        OLLAMA_EMBEDDING_DIMENSION: process.env.OLLAMA_EMBEDDING_DIMENSION,
        OLLAMA_EMBEDDING_VERSION: process.env.OLLAMA_EMBEDDING_VERSION,
        HUGGINGFACE_API_KEY: process.env.HUGGINGFACE_API_KEY,
        HUGGINGFACE_EMBEDDING_MODEL: process.env.HUGGINGFACE_EMBEDDING_MODEL,
        HUGGINGFACE_EMBEDDING_DIMENSION: process.env.HUGGINGFACE_EMBEDDING_DIMENSION,
        HUGGINGFACE_EMBEDDING_VERSION: process.env.HUGGINGFACE_EMBEDDING_VERSION,
        BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET,
        BETTER_AUTH_URL: process.env.BETTER_AUTH_URL,
        AUTH_GOOGLE_CLIENT_ID: process.env.AUTH_GOOGLE_CLIENT_ID,
        AUTH_GOOGLE_CLIENT_SECRET: process.env.AUTH_GOOGLE_CLIENT_SECRET,
        AUTH_GITHUB_CLIENT_ID: process.env.AUTH_GITHUB_CLIENT_ID,
        AUTH_GITHUB_CLIENT_SECRET: process.env.AUTH_GITHUB_CLIENT_SECRET,
        AUTH_MICROSOFT_CLIENT_ID: process.env.AUTH_MICROSOFT_CLIENT_ID,
        AUTH_MICROSOFT_CLIENT_SECRET: process.env.AUTH_MICROSOFT_CLIENT_SECRET,
        AUTH_MICROSOFT_TENANT_ID: process.env.AUTH_MICROSOFT_TENANT_ID,
        AUTH_MICROSOFT_AUTHORITY: process.env.AUTH_MICROSOFT_AUTHORITY,
        AUTH_OIDC_ISSUER: process.env.AUTH_OIDC_ISSUER,
        AUTH_OIDC_CLIENT_ID: process.env.AUTH_OIDC_CLIENT_ID,
        AUTH_OIDC_CLIENT_SECRET: process.env.AUTH_OIDC_CLIENT_SECRET,
        AUTH_OIDC_NAME: process.env.AUTH_OIDC_NAME,
        BLOB_READ_WRITE_TOKEN: process.env.BLOB_READ_WRITE_TOKEN,
        UPLOADTHING_TOKEN: process.env.UPLOADTHING_TOKEN,
        DATALAB_API_KEY: process.env.DATALAB_API_KEY,
        EXA_API_KEY: process.env.EXA_API_KEY,
        SERPER_API_KEY: process.env.SERPER_API_KEY,
        BRAVE_SEARCH_API_KEY: process.env.BRAVE_SEARCH_API_KEY,
        TAVILY_API_KEY: process.env.TAVILY_API_KEY,
        SEARCHAPI_API_KEY: process.env.SEARCHAPI_API_KEY,
        SEARXNG_URL: process.env.SEARXNG_URL,
        FOURSQUARE_SERVICE_KEY: process.env.FOURSQUARE_SERVICE_KEY,
        OPENSANCTIONS_API_URL: process.env.OPENSANCTIONS_API_URL,
        OPENSANCTIONS_API_KEY: process.env.OPENSANCTIONS_API_KEY,
        TRADE_DATA_PROVIDER: process.env.TRADE_DATA_PROVIDER,
        SEC_EDGAR_USER_AGENT: process.env.SEC_EDGAR_USER_AGENT,
        SEARCH_PROVIDER: process.env.SEARCH_PROVIDER,
        REDDIT_CLIENT_ID: process.env.REDDIT_CLIENT_ID,
        REDDIT_CLIENT_SECRET: process.env.REDDIT_CLIENT_SECRET,
        REDDIT_USER_AGENT: process.env.REDDIT_USER_AGENT,
        TWITTER_BEARER_TOKEN: process.env.TWITTER_BEARER_TOKEN,
        LINKEDIN_ACCESS_TOKEN: process.env.LINKEDIN_ACCESS_TOKEN,
        BLUESKY_HANDLE: process.env.BLUESKY_HANDLE,
        BLUESKY_APP_PASSWORD: process.env.BLUESKY_APP_PASSWORD,
        BRAND_DEPLOYMENT_ACCOUNTS_COMPANY_ID: process.env.BRAND_DEPLOYMENT_ACCOUNTS_COMPANY_ID,
        AZURE_DOC_INTELLIGENCE_ENDPOINT: process.env.AZURE_DOC_INTELLIGENCE_ENDPOINT,
        AZURE_DOC_INTELLIGENCE_KEY: process.env.AZURE_DOC_INTELLIGENCE_KEY,
        AZURE_DOC_INTELLIGENCE_MODEL: process.env.AZURE_DOC_INTELLIGENCE_MODEL,
        LANDING_AI_API_KEY: process.env.LANDING_AI_API_KEY,
        LANGCHAIN_TRACING_V2: process.env.LANGCHAIN_TRACING_V2,
        LANGCHAIN_API_KEY: process.env.LANGCHAIN_API_KEY,
        LANGCHAIN_PROJECT: process.env.LANGCHAIN_PROJECT,
        DEPLOYMENT_MODE: process.env.DEPLOYMENT_MODE as "self-hosted" | "cloud" | undefined,
        INNGEST_EVENT_KEY: process.env.INNGEST_EVENT_KEY,
        TRANSCRIPTION_SERVICE_URL: process.env.TRANSCRIPTION_SERVICE_URL,
        TRANSCRIPTION_SERVICE_API_KEY: process.env.TRANSCRIPTION_SERVICE_API_KEY,
        ADEU_SERVICE_API_KEY: process.env.ADEU_SERVICE_API_KEY,
        DOCUMENT_EDITOR_URL: process.env.DOCUMENT_EDITOR_URL,
        DOCUMENT_EDITOR_API_KEY: process.env.DOCUMENT_EDITOR_API_KEY,
        AGENT_KNOWLEDGE_CONNECTOR_ENABLED: process.env.AGENT_KNOWLEDGE_CONNECTOR_ENABLED,
        AGENT_KNOWLEDGE_PROJECT_ROOTS: process.env.AGENT_KNOWLEDGE_PROJECT_ROOTS,
        AGENT_SESSIONS_CONNECTOR_ENABLED: process.env.AGENT_SESSIONS_CONNECTOR_ENABLED,
        SLACK_CLIENT_ID: process.env.SLACK_CLIENT_ID,
        SLACK_CLIENT_SECRET: process.env.SLACK_CLIENT_SECRET,
        GITHUB_OAUTH_CLIENT_ID: process.env.GITHUB_OAUTH_CLIENT_ID,
        GITHUB_OAUTH_CLIENT_SECRET: process.env.GITHUB_OAUTH_CLIENT_SECRET,
        NOTION_OAUTH_CLIENT_ID: process.env.NOTION_OAUTH_CLIENT_ID,
        NOTION_OAUTH_CLIENT_SECRET: process.env.NOTION_OAUTH_CLIENT_SECRET,
        LINKEDIN_CLIENT_ID: process.env.LINKEDIN_CLIENT_ID,
        LINKEDIN_CLIENT_SECRET: process.env.LINKEDIN_CLIENT_SECRET,
        LINKEDIN_OAUTH_SCOPES: process.env.LINKEDIN_OAUTH_SCOPES,
        LINKEDIN_OAUTH_BASE_URL: process.env.LINKEDIN_OAUTH_BASE_URL,
        LINKEDIN_API_BASE_URL: process.env.LINKEDIN_API_BASE_URL,
        LINKEDIN_API_VERSION: process.env.LINKEDIN_API_VERSION,
        BLUESKY_SERVICE_URL: process.env.BLUESKY_SERVICE_URL,
        BLUESKY_APPVIEW_URL: process.env.BLUESKY_APPVIEW_URL,
        SIDECAR_URL: process.env.SIDECAR_URL,
        SIDECAR_API_KEY: process.env.SIDECAR_API_KEY,
        ADEU_SERVICE_URL: process.env.ADEU_SERVICE_URL,
        GOTENBERG_SERVICE_URL: process.env.GOTENBERG_SERVICE_URL,
        GOTENBERG_SERVICE_USERNAME: process.env.GOTENBERG_SERVICE_USERNAME,
        GOTENBERG_SERVICE_PASSWORD: process.env.GOTENBERG_SERVICE_PASSWORD,
        DOCUMENT_CONVERTER_URL: process.env.DOCUMENT_CONVERTER_URL,
        DOCUMENT_CONVERTER_API_KEY: process.env.DOCUMENT_CONVERTER_API_KEY,
        OCR_WORKER_URL: process.env.OCR_WORKER_URL,
        OCR_ROUTER_URL: process.env.OCR_ROUTER_URL,
        OCR_VISION_MODEL: process.env.OCR_VISION_MODEL,
        OCR_DEFAULT_PROVIDER: process.env.OCR_DEFAULT_PROVIDER as
            | "DOCLING"
            | "NATIVE_PDF"
            | "AZURE"
            | "LANDING_AI"
            | "DATALAB"
            | undefined,
        OCR_PDF_STRATEGY: process.env.OCR_PDF_STRATEGY,
        APP_PUBLIC_URL: process.env.APP_PUBLIC_URL,
        FILE_ACCESS_TOKEN_SECRET: process.env.FILE_ACCESS_TOKEN_SECRET,
        MCP_SERVER_ENABLED: process.env.MCP_SERVER_ENABLED,
        METRICS_SCRAPE_TOKEN: process.env.METRICS_SCRAPE_TOKEN,
        EMAIL_UNSUBSCRIBE_SECRET: process.env.EMAIL_UNSUBSCRIBE_SECRET,
        EMAIL_SENDING_ENABLED: process.env.EMAIL_SENDING_ENABLED,
        INNGEST_SIGNING_KEY: process.env.INNGEST_SIGNING_KEY,
        ENABLE_ENTITY_EXTRACTION: process.env.ENABLE_ENTITY_EXTRACTION,
        ENABLE_GRAPH_RETRIEVER: process.env.ENABLE_GRAPH_RETRIEVER,
        ENABLE_COMPANY_FACTS_RETRIEVER: process.env.ENABLE_COMPANY_FACTS_RETRIEVER,
        ENABLE_NOTES_RETRIEVER: process.env.ENABLE_NOTES_RETRIEVER,
        NEO4J_URI: process.env.NEO4J_URI,
        NEO4J_USERNAME: process.env.NEO4J_USERNAME,
        NEO4J_PASSWORD: process.env.NEO4J_PASSWORD,
        GITHUB_TOKEN: process.env.GITHUB_TOKEN,
        AI_BASE_URL: process.env.AI_BASE_URL,
        AI_API_KEY: process.env.AI_API_KEY,
        EMBEDDING_API_BASE_URL: process.env.EMBEDDING_API_BASE_URL,
        EMBEDDING_API_KEY: process.env.EMBEDDING_API_KEY,
        EMBEDDING_MODEL: process.env.EMBEDDING_MODEL,
        RERANK_API_BASE_URL: process.env.RERANK_API_BASE_URL,
        RERANK_API_KEY: process.env.RERANK_API_KEY,
        RERANK_MODEL: process.env.RERANK_MODEL,
        NER_API_BASE_URL: process.env.NER_API_BASE_URL,
        NER_API_KEY: process.env.NER_API_KEY,
        NER_MODEL: process.env.NER_MODEL,
        TRANSCRIPTION_API_BASE_URL: process.env.TRANSCRIPTION_API_BASE_URL,
        TRANSCRIPTION_API_KEY: process.env.TRANSCRIPTION_API_KEY,
        TRANSCRIPTION_MODEL: process.env.TRANSCRIPTION_MODEL,
        GEMINI_TTS_VOICE: process.env.GEMINI_TTS_VOICE,
        TRANSCRIPTION_PROVIDER: process.env.TRANSCRIPTION_PROVIDER as
            | "cloud"
            | "sidecar"
            | undefined,
        TOKEN_SIGNUP_BONUS: process.env.TOKEN_SIGNUP_BONUS,
        AI_MONTHLY_TOKEN_LIMIT_PER_USER: process.env.AI_MONTHLY_TOKEN_LIMIT_PER_USER,
        AI_TOKEN_LIMIT_EXEMPT_EMAILS: process.env.AI_TOKEN_LIMIT_EXEMPT_EMAILS,
        AI_USAGE_CHAT_PRICE_PER_MTOK: process.env.AI_USAGE_CHAT_PRICE_PER_MTOK,
        AI_USAGE_EMBEDDING_PRICE_PER_MTOK: process.env.AI_USAGE_EMBEDDING_PRICE_PER_MTOK,
        AI_USAGE_WEB_SEARCH_PRICE_PER_1K: process.env.AI_USAGE_WEB_SEARCH_PRICE_PER_1K,
        AI_USAGE_PRICES: process.env.AI_USAGE_PRICES,
        GOOGLE_DOCS_EDITING_ENABLED: process.env.GOOGLE_DOCS_EDITING_ENABLED,
        GOOGLE_OAUTH_CLIENT_ID: process.env.GOOGLE_OAUTH_CLIENT_ID,
        GOOGLE_OAUTH_CLIENT_SECRET: process.env.GOOGLE_OAUTH_CLIENT_SECRET,
        GOOGLE_OAUTH_REDIRECT_URL: process.env.GOOGLE_OAUTH_REDIRECT_URL,
        GOOGLE_DOCS_SETTLE_MINUTES: process.env.GOOGLE_DOCS_SETTLE_MINUTES,
        GMAIL_CONNECTOR_ENABLED: process.env.GMAIL_CONNECTOR_ENABLED,
        GOOGLE_DRIVE_FOLDER_ACCESS_ENABLED: process.env.GOOGLE_DRIVE_FOLDER_ACCESS_ENABLED,
        GOOGLE_STAND_IN_URL: process.env.GOOGLE_STAND_IN_URL,
        MICROSOFT_OAUTH_CLIENT_ID: process.env.MICROSOFT_OAUTH_CLIENT_ID,
        MICROSOFT_OAUTH_CLIENT_SECRET: process.env.MICROSOFT_OAUTH_CLIENT_SECRET,
        MICROSOFT_OAUTH_TENANT_ID: process.env.MICROSOFT_OAUTH_TENANT_ID,
        OUTLOOK_CONNECTOR_ENABLED: process.env.OUTLOOK_CONNECTOR_ENABLED,
        MICROSOFT_STAND_IN_URL: process.env.MICROSOFT_STAND_IN_URL,
        COLLAB_HUB_SECRET: process.env.COLLAB_HUB_SECRET,
        COLLAB_HUB_ID: process.env.COLLAB_HUB_ID,
        SLACK_BOT_TOKEN: process.env.SLACK_BOT_TOKEN,
        SLACK_SIGNING_SECRET: process.env.SLACK_SIGNING_SECRET,
        SLACK_WEBHOOK_URL: process.env.SLACK_WEBHOOK_URL,
        NEXT_PUBLIC_STORAGE_PROVIDER: process.env.NEXT_PUBLIC_STORAGE_PROVIDER as
            | "s3"
            | "database"
            | undefined,
        NEXT_PUBLIC_S3_ENDPOINT: process.env.NEXT_PUBLIC_S3_ENDPOINT,
        S3_PUBLIC_ENDPOINT: process.env.S3_PUBLIC_ENDPOINT,
        S3_REGION: process.env.S3_REGION,
        S3_ACCESS_KEY: process.env.S3_ACCESS_KEY,
        S3_SECRET_KEY: process.env.S3_SECRET_KEY,
        S3_BUCKET_NAME: process.env.S3_BUCKET_NAME,
        FEEDBACK_ADMIN_EMAILS: process.env.FEEDBACK_ADMIN_EMAILS,
        FEEDBACK_WEBHOOK_URL: process.env.FEEDBACK_WEBHOOK_URL,
    };

    let server: z.infer<typeof serverSchemaRefined>;
    if (skipValidation) {
        const result = serverSchema.partial().safeParse(rawValues);
        server = (result.success ? result.data : rawValues) as z.infer<typeof serverSchemaRefined>;
    } else {
        server = serverSchemaRefined.parse(rawValues);
    }

    // Inngest backs the background verticals (trend search, prospector, founder
    // review, …). Ingestion does NOT need it — that runs through the Postgres
    // transactional outbox in apps/worker (ADR-003).
    //
    // So this is fatal only for a cloud deploy, where a missing key is a real
    // misconfiguration. A self-hoster who does not want those verticals should
    // get a warning and a working instance, not a crash-looping container. The
    // old message claimed "required in production" while actually throwing
    // whenever validation ran at all, regardless of NODE_ENV.
    //
    // INNGEST_DEV satisfies it too: the SDK ignores the event key in dev mode,
    // which is exactly what docker-compose's bundled inngest-dev container runs.
    const inngestKeyMissing =
        (server.INNGEST_EVENT_KEY == null || server.INNGEST_EVENT_KEY.length === 0) &&
        !process.env.INNGEST_DEV;

    if (!skipValidation && inngestKeyMissing) {
        if (server.DEPLOYMENT_MODE === "cloud") {
            throw new Error("INNGEST_EVENT_KEY is required when DEPLOYMENT_MODE=cloud.");
        }
        console.warn(
            "[env] INNGEST_EVENT_KEY is not set. Document ingestion is unaffected " +
                "(it runs through the transactional outbox), but the background " +
                "verticals — trend search, client prospector, founder weekly review, " +
                "predictive analysis, website crawl, document modify, reindex — will " +
                "not run. Set INNGEST_EVENT_KEY, or INNGEST_DEV=1 with the bundled " +
                "dev server, to enable them."
        );
    }

    // The half-configured state production ran in until 2026-10-17: the key
    // lets events be sent, but with no signing key no Inngest server can call
    // the worker's /api/inngest, so every event is accepted and none runs.
    const inngestSigningKeyMissing =
        !inngestKeyMissing &&
        !process.env.INNGEST_DEV &&
        (server.INNGEST_SIGNING_KEY == null || server.INNGEST_SIGNING_KEY.length === 0);

    if (!skipValidation && inngestSigningKeyMissing) {
        console.warn(
            "[env] INNGEST_EVENT_KEY is set but INNGEST_SIGNING_KEY is not. Events will " +
                "be accepted and never run — Google Drive and Gmail sync, crons and the " +
                "other background verticals stay idle. Set INNGEST_SIGNING_KEY to the " +
                "signing key of the Inngest server that calls this worker."
        );
    }
    return server;
}

export const env = {
    server: parseServerEnv(),
    client: parseEnv(clientSchema, {
        NEXT_PUBLIC_UPLOADTHING_ENABLED: process.env.NEXT_PUBLIC_UPLOADTHING_ENABLED,
        NEXT_PUBLIC_STORAGE_PROVIDER: process.env.NEXT_PUBLIC_STORAGE_PROVIDER as
            | "s3"
            | "database"
            | undefined,
        NEXT_PUBLIC_S3_ENDPOINT: process.env.NEXT_PUBLIC_S3_ENDPOINT,
        NEXT_PUBLIC_GOOGLE_API_KEY: process.env.NEXT_PUBLIC_GOOGLE_API_KEY,
        NEXT_PUBLIC_GOOGLE_APP_ID: process.env.NEXT_PUBLIC_GOOGLE_APP_ID,
    }),
};
