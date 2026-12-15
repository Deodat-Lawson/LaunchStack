/**
 * The service map: what the API is made of, and which tier each part sits in.
 *
 * The route tree grew a folder at a time and reads as 130-odd peers. This
 * declares the grouping that actually exists underneath, so a new route has an
 * obvious home and a reviewer has something to check it against.
 *
 * This is a description of the API, not a router. Next.js still owns routing;
 * nothing here moves a file. It is the source of truth a lint rule, a docs
 * page, or a future physical reorganisation can be driven from — and until then
 * it is the answer to "where does this belong?".
 *
 * ## The two tiers
 *
 * A **tool** is something a founder opens and uses. It owns a job end to end
 * and has a surface in the product.
 *
 * A **platform** service is a shared capability that tools draw on. Not every
 * tool uses every platform service — knowledge and retrieval are used widely,
 * voice by a few, connectors by one today. What makes it platform is that it is
 * *available* to tools rather than being a destination of its own.
 *
 * ## The third case
 *
 * Some routes belong to no tool and no capability: health, metrics, signup,
 * workspace selection, the webhooks. They are marked `scope: "unscoped"` where
 * they legitimately run outside a workspace, which exists so nobody later
 * "fixes" a route by adding a workspace gate that would break it.
 */

export type ServiceTier = "tool" | "platform" | "system";

/**
 * Whether a service's routes resolve an active workspace.
 *
 * `workspace` — every route gates on workspace context. The default.
 * `mixed`     — mostly workspace-scoped, with named exceptions below.
 * `unscoped`  — deliberately outside a workspace, for a stated reason.
 */
export type ServiceScope = "workspace" | "mixed" | "unscoped";

export interface ServiceDefinition {
    /** Stable id. Kebab-case, and the name a route folder should eventually use. */
    id: string;
    tier: ServiceTier;
    /** What a founder would say this does. */
    summary: string;
    scope: ServiceScope;
    /** Current route folders under `src/app/api`, relative to it. */
    routes: readonly string[];
    /** The feature package behind it, when there is one. */
    feature?: string;
    /**
     * Routes that intentionally run without workspace context, and why.
     * Present only when `scope` is `mixed` or `unscoped`.
     */
    unscopedRoutes?: Readonly<Record<string, string>>;
    notes?: string;
}

// ============================================================================
// Tier 1 — tools. A founder opens these.
// ============================================================================

export const TOOL_SERVICES: readonly ServiceDefinition[] = [
    {
        id: "investor-updates",
        tier: "tool",
        summary: "Generate a cited investor update for a reporting period.",
        scope: "workspace",
        feature: "@launchstack/pipelines/founder-weekly-review",
        routes: ["founder-weekly-reviews"],
        notes:
            "Resolves its actor through a vertical-specific resolver rather than the shared " +
            "route contract; folding that in is the reference conversion.",
    },
    {
        id: "email-campaigns",
        tier: "tool",
        summary: "Generate an email from a template, review it, and send it to a recipient list.",
        scope: "mixed",
        feature: "@launchstack/pipelines/email",
        routes: ["email-campaigns", "email-campaign-runs", "email-pipeline"],
        unscopedRoutes: {
            "email-pipeline/unsubscribe/[token]":
                "Recipients are not users. The company and address travel inside a signed token.",
        },
        notes:
            "One tool across three route folders today. Owns the shared route contract that " +
            "now lives in ~/server/api/context.",
    },
    {
        id: "client-prospector",
        tier: "tool",
        summary: "Find and score prospective customers in a place and category.",
        scope: "workspace",
        feature: "@launchstack/pipelines/client-prospector",
        routes: ["client-prospector"],
        notes: "Backend and background job complete; no UI exists yet.",
    },
    {
        id: "social-marketing",
        tier: "tool",
        summary: "Draft platform-specific posts grounded in company documents.",
        scope: "workspace",
        feature: "@launchstack/pipelines/marketing",
        routes: ["marketing-pipeline"],
    },
    {
        id: "market-analysis",
        tier: "tool",
        summary: "Research a market question against the web and synthesise a brief.",
        scope: "workspace",
        feature: "@launchstack/pipelines/trend-search",
        routes: ["trend-search"],
        notes: "Backend and background job complete; no UI exists yet.",
    },
    {
        id: "predictive-analysis",
        tier: "tool",
        summary: "Identify documents a set of sources implies but does not contain.",
        scope: "workspace",
        routes: ["agents/predictive-document-analysis"],
        notes: "Document-scoped today, and reachable only from a background job — no UI caller.",
    },
    {
        id: "repo-explainer",
        tier: "tool",
        summary: "Explain a code repository and diagram its architecture.",
        scope: "workspace",
        feature: "@launchstack/pipelines/repo-explainer",
        routes: ["repo-explainer"],
    },
    {
        id: "repo-workspaces",
        tier: "tool",
        summary: "Connect a repository as a synced mirror the repo explainer reads from.",
        scope: "mixed",
        feature: "@launchstack/pipelines/repo-workspace",
        routes: ["repo-workspaces", "webhooks/github"],
        unscopedRoutes: {
            "webhooks/github":
                "GitHub calls it; the request is authenticated by the webhook HMAC signature, not a session, and the workspace is resolved from the payload.",
        },
        notes:
            "Connecting does no git work in the request — it opens a sync request the " +
            "worker fulfils. The webhook is a latency optimisation; the poll reconciler " +
            "is the guarantee.",
    },
    {
        id: "distribution",
        tier: "tool",
        summary:
            "Find, qualify and run B2B distribution partners: programs, discovery runs, evidence-backed dossiers, relationship stages, agreements, and an outreach hand-off to email campaigns.",
        scope: "workspace",
        feature: "@launchstack/pipelines/distribution",
        routes: ["distribution"],
        notes: "Discovery runs execute on the worker (distribution/run.requested); dossiers publish into Sources.",
    },
    {
        id: "brand",
        tier: "tool",
        summary:
            "Establish and run the company's presence: compose once for several networks, schedule or publish, see the calendar, know which accounts are connected.",
        scope: "workspace",
        feature: "@launchstack/pipelines/marketing",
        routes: ["brand"],
        notes: "The Brand area of Growth. Posts are one row per network in brand_posts; the worker's brand-publish-due cron (and the web app's due-check in dev) claims and publishes them through @launchstack/tools/social-publish. Campaign drafting is the marketing pipeline, embedded.",
    },
    {
        id: "prospects",
        tier: "tool",
        summary:
            "Find the companies that would buy what the workspace sells: segments, cited company profiles, people to contact, deals with stage rules, and an outreach hand-off to email campaigns.",
        scope: "workspace",
        feature: "@launchstack/pipelines/distribution",
        routes: ["prospects"],
        notes: "An adapter over the Distribution data until the pipeline reframe lands: a program is a segment, a partner organisation a company, its relationship the deal. Runs reuse distribution/run.requested.",
    },
    {
        id: "proposals",
        tier: "tool",
        summary:
            "Write grant and funding proposals from what the workspace's sources prove: an organisation profile, funders that fit, the call turned into a checklist, each answer drafted from evidence, a review pass, and reusable answers.",
        scope: "workspace",
        feature: "@launchstack/pipelines/proposals",
        routes: ["proposals"],
        notes: "Runs are the unit of background work (profile, funders, extract, draft, rewrite, review) and list in the History feed. Claimed here when Vantage landed beside it; the Proposals PR had left its routes unclaimed.",
    },
    {
        id: "accelerators",
        tier: "tool",
        summary:
            "Compare sourced accelerator Programs with the Core profile and save answers from checked application Forms, with explicit matching and empty-Field AI drafting.",
        scope: "workspace",
        feature: "@launchstack/pipelines/accelerators",
        routes: ["accelerators"],
        notes: "Requires unrestricted company-document access. Shares revision-aware Application storage and claimed execution with Proposals, without exposing accelerator records to grants actions.",
    },
    {
        id: "vantage",
        tier: "tool",
        summary:
            "Run the weekly founder meeting on evidence: an inbox of conversations, links and claims, metric definitions with dated observations, a drafted agenda whose facts cite their sources, decisions that open commitments, and a program triage view over what the founder shares.",
        scope: "workspace",
        feature: "@launchstack/pipelines/vantage",
        routes: ["vantage"],
        notes: "The draft comes from the deployment's default chat model when one is configured and from deterministic rules otherwise; the agenda records which (model_metadata). Sharing is per topic, commitment and evidence item; triage and the weekly update read only shared rows. Triage and program deadlines need settings.manage.",
    },
    {
        id: "investors",
        tier: "tool",
        summary:
            "Find the venture funds raising now and pitch them: SEC Form D search with the people, size and amount closed, plus pitch drafts from the workspace's sources.",
        scope: "workspace",
        feature: "@launchstack/tools/investor-search",
        routes: ["investors"],
        notes: "Stateless: every search reads SEC EDGAR live (keyless, paced under SEC's 10 req/s). Pitch drafting is the chat, seeded from the Studio pane.",
    },
    {
        id: "scenarios",
        tier: "tool",
        summary:
            "Simulate how people built from the workspace's own records react to a situation: a social network in rounds (the OASIS design), a cited report, and interviews with any simulated person. Brand's post tests run on it too.",
        scope: "workspace",
        feature: "@launchstack/pipelines/scenarios",
        routes: ["scenarios"],
        notes: "Runs are private to their creator until shared with the workspace; evidence from files a shared reader can't open is redacted for them. Runs execute after the response in the web process (resuming on poll after a restart) or, with SCENARIOS_EXECUTOR=worker, one Inngest step per round. Brand's /api/brand/post-tests routes use the same service.",
    },
    {
        id: "extraction",
        tier: "tool",
        summary:
            "Read the same fields out of many documents into one table: a row per document, a cell per field, each value with the sentence and page it came from. Exports to CSV and XLSX; the chat can answer from a saved table.",
        scope: "workspace",
        feature: "@launchstack/pipelines/extraction",
        routes: ["extraction"],
        notes: "Tables are private to their creator until shared with the workspace; a row whose document the reader can't open is withheld. Documents are read under the creator's access, re-checked on every read. Runs execute after the response in the web process (resuming on poll after a restart) or, with EXTRACTION_EXECUTOR=worker, as Inngest steps. Image files whose text lacks a field are read once more by a vision-capable model.",
    },
    {
        id: "mindmaps",
        tier: "tool",
        summary: "Collaborative canvas: draw a map, share it, publish a revision.",
        scope: "workspace",
        routes: ["mindmaps"],
        notes:
            "Workspace-scoped rather than user-scoped — anyone in the company can open a map a " +
            "colleague drew, matching how sources already behave.",
    },
    {
        id: "artifacts",
        tier: "tool",
        summary:
            "Claude artifacts from before they were sources: listed, read and archived as " +
            "Add a source → Claude artifact moves them into the library.",
        scope: "workspace",
        routes: ["artifacts"],
        notes:
            "New imports are ordinary documents, registered through uploadDocument with an " +
            "artifact marker (~/lib/artifact-document) and stored as text/plain; the viewer " +
            "renders them in an iframe sandboxed without allow-same-origin. These routes " +
            "remain for the old rows until every workspace has moved them. The raw route " +
            "serves attachment-only for the same reason.",
    },
    {
        id: "notes",
        tier: "tool",
        summary: "Freeform notes that link to sources and to each other.",
        scope: "workspace",
        routes: ["notes"],
        notes:
            "A tool a founder opens, and also a retrieval source for chat — the one entry " +
            "that genuinely sits on the line between the tiers.",
    },
];

// ============================================================================
// Tier 2 — platform. Capabilities tools draw on. Not every tool uses every one.
// ============================================================================

export const PLATFORM_SERVICES: readonly ServiceDefinition[] = [
    {
        id: "knowledge",
        tier: "platform",
        summary: "Get sources in, and get them back out: upload, convert, index, retrieve, serve.",
        scope: "workspace",
        routes: [
            "documents",
            "files",
            "fetchDocument",
            "deleteDocument",
            "uploadDocument",
            "upload",
            "upload-local",
            "uploadthing",
            "google-docs",
            "storage",
            "ocr",
            "graph",
            "embedding-indexes",
            "Categories",
            "folders",
            "employer/upload",
            "updateUploadPreference",
        ],
        notes:
            "The largest and least consistent service: eleven separate upload entry points, and " +
            "RPC-style routes that shadow the documents resource. `google-docs` is the odd one " +
            "— it authors a new source in Drive rather than accepting bytes — but it lands in " +
            "the same document store, so it belongs here rather than with the connectors.",
    },
    {
        id: "public-links",
        tier: "platform",
        summary: "Open one file from its public link, without signing in (ADR-016).",
        scope: "unscoped",
        routes: ["s"],
        unscopedRoutes: {
            "s/*": "Public: whoever holds the link reads that one file. The token in the path is the credential, resolved by resolvePublicLink; making and changing links is under workspace/documents.",
        },
    },
    {
        id: "retrieval",
        tier: "platform",
        summary: "Answer a question over the workspace's sources, with references.",
        scope: "workspace",
        routes: ["agents/documentQ&A", "Questions", "ask"],
        notes:
            "`ask/starters` writes the workspace's starter questions from the company profile " +
            "and the source inventory — the questions, not the answers. " +
            "Route path contains a literal ampersand. Also hosts a persisted chat/task/tool " +
            "surface that has no client. `Questions/{add,fetch}` are the chat-history reads " +
            "and writes — live and tested, but named as procedures in PascalCase, so they are " +
            "the clearest rename candidates in the service.",
    },
    {
        id: "company",
        tier: "platform",
        summary: "The company's own facts: profile, extracted metadata, history.",
        scope: "workspace",
        feature: "@launchstack/pipelines/company-metadata",
        routes: ["company", "fetchCompany", "updateCompany"],
        notes: "Read by most tools to ground generation; written by the projection worker.",
    },
    {
        id: "collab",
        tier: "platform",
        summary: "Agent personas, meetings, and the channels they run in.",
        scope: "mixed",
        routes: ["collab"],
        unscopedRoutes: {
            "collab/slack/events": "Slack webhook, authenticated by request signature.",
            "collab/hub/[...path]": "Remote agent nodes, authenticated by HMAC.",
        },
    },
    {
        id: "voice",
        tier: "platform",
        summary: "Speech to text and text to speech.",
        scope: "workspace",
        feature: "@launchstack/conversion",
        routes: ["voice"],
        notes: "Used by a few tools rather than most — capture and narration, not core.",
    },
    {
        id: "connectors",
        tier: "platform",
        summary: "Register an external body of knowledge as a source.",
        scope: "workspace",
        feature: "@launchstack/pipelines/connectors",
        routes: ["connectors"],
        notes: "One connector today, environment-gated.",
    },
    {
        id: "assistants",
        tier: "platform",
        summary:
            "Let Claude, ChatGPT and Gemini search the workspace and save conversations into it (the MCP server), and manage who is connected.",
        scope: "mixed",
        routes: ["mcp", "assistants", "oauth"],
        unscopedRoutes: {
            mcp: "Called by assistants with an OAuth access token or access key, never a session; the credential names the workspace.",
            "oauth/workspace-choice":
                "Runs mid-sign-in for an assistant, to pick the workspace the connection will be bound to.",
        },
        notes:
            "The OAuth server itself is better-auth's mcp() plugin under `auth`, with its discovery " +
            "documents at the origin's /.well-known paths. `assistants/*` is the Settings side: the " +
            "member's own connections and access keys, and admin-created OAuth clients.",
    },
];

// ============================================================================
// Tier 3 — system. Belongs to no tool and no capability.
// ============================================================================

export const SYSTEM_SERVICES: readonly ServiceDefinition[] = [
    {
        id: "workspace",
        tier: "system",
        summary:
            "Accounts, profiles, workspaces, membership, roles, groups, invitations, folder access, audit (ADR-010).",
        scope: "mixed",
        routes: [
            "auth",
            "workspaces",
            "signup",
            "workspace",
            "fetchUserInfo",
            "profile",
            "profile-images",
        ],
        unscopedRoutes: {
            "auth/*": "better-auth's own surface — sign-in/out/up, sessions, password reset.",
            "signup/*": "Runs before a user row or membership exists.",
            workspaces: "Selecting a workspace cannot require one to already be active.",
            "workspaces/[id]/switch": "Changes which workspace is active.",
            "workspaces/slug-available": "Checked while creating a workspace.",
            "workspace/invitations/preview": "Public: previewed before the caller has an account.",
            "workspace/invitations/accept":
                "Session only: creates the membership it would otherwise require.",
            "workspace/join-links/preview": "Public: previewed before the caller has an account.",
            "workspace/join-links/accept":
                "Session only: creates the membership it would otherwise require.",
            "workspace/members/leave": "Removes the caller's own membership.",
            fetchUserInfo: "User-level identity, not workspace-scoped.",
            profile:
                "A profile belongs to the person; the workspace half is added when one is active.",
            "profile/photo": "Same: `scope=global` works without a workspace.",
            "profile-images/[id]":
                "One person's photo shows in every workspace they share with the viewer; visibility is checked per image.",
        },
    },
    {
        id: "settings",
        tier: "system",
        summary:
            "The config panel: scoped settings (workspace → folder → member) over one registry, plus the read-only overviews it shows — models, usage, privacy, archive.",
        scope: "workspace",
        routes: ["settings"],
        notes:
            "`settings` is the one write path (registry-validated, permission-gated, audited). " +
            "`settings/models`, `settings/usage`, `settings/privacy` and `settings/archive` are " +
            "overviews computed for the panel. The one other write is " +
            "`settings/usage/members/[userId]`, a person's AI limit (settings.manage, audited), " +
            "which is a row of its own rather than a registry value. The Account section's " +
            "profile is the `workspace` service's `profile` routes.",
    },
    {
        id: "usage",
        tier: "system",
        summary:
            "The Usage tab: who is active, what they asked, added and opened, and the AI it took — for the workspace, a group or one person, by UTC day.",
        scope: "workspace",
        routes: ["usage"],
        notes:
            "Read-only rollups over what is already recorded (`ai_usage_daily`, Ask turns, " +
            "`workspace_activity`, `document_views`); ~/server/usage. `usage/summary`, " +
            "`usage/people`, `usage/activity` and `usage/documents` need analytics.view; " +
            "`usage/me` answers any member with their own numbers and the workspace median, " +
            "never anyone else's. The Spending screen's ledger is `settings/usage`.",
    },
    {
        id: "feedback",
        tier: "system",
        summary:
            "In-app bug reports and feature requests, triaged by the instance's operators (FEEDBACK_ADMIN_EMAILS).",
        scope: "unscoped",
        routes: ["feedback"],
        unscopedRoutes: {
            "feedback/*":
                "Instance-wide: filed from anywhere, the workspace picker included; triagers are operators, not a workspace role. The reporter's active workspace is recorded when there is one.",
        },
    },
    {
        id: "platform-ops",
        tier: "system",
        summary:
            "Health, metrics, runtime configuration, and usage accounting, including each person's own AI allowance.",
        scope: "mixed",
        routes: ["health", "metrics", "config", "credits", "ai-allowance"],
        unscopedRoutes: {
            health: "Liveness probe.",
            metrics: "Prometheus scrape, authenticated by bearer token.",
            "config/*": "Non-secret client configuration.",
            "ocr/benchmark": "CI-only benchmark.",
        },
    },
];

export const ALL_SERVICES: readonly ServiceDefinition[] = [
    ...TOOL_SERVICES,
    ...PLATFORM_SERVICES,
    ...SYSTEM_SERVICES,
];

/** Which service a route folder belongs to, or null when it is unclaimed. */
export function serviceForRoute(routePath: string): ServiceDefinition | null {
    const normalized = routePath.replace(/^\/+/, "");
    let best: ServiceDefinition | null = null;
    let bestLength = -1;
    for (const service of ALL_SERVICES) {
        for (const owned of service.routes) {
            const matches = normalized === owned || normalized.startsWith(`${owned}/`);
            // Longest prefix wins so a nested owner beats a broader one.
            if (matches && owned.length > bestLength) {
                best = service;
                bestLength = owned.length;
            }
        }
    }
    return best;
}
