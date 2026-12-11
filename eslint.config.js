import { FlatCompat } from "@eslint/eslintrc";
import js from "@eslint/js";
import typescriptEslint from "@typescript-eslint/eslint-plugin";
import tsParser from "@typescript-eslint/parser";
// @ts-ignore - eslint-plugin-drizzle doesn't have type declarations
import drizzle from "eslint-plugin-drizzle";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const compat = new FlatCompat({
    baseDirectory: __dirname,
    recommendedConfig: js.configs.recommended,
    allConfig: js.configs.all,
});

// Flat config REPLACES a rule's options when a later block matches the same
// file — it never merges them. Every block below that re-declares
// no-restricted-imports for an apps/web scope must therefore carry the full
// set of error-level restrictions itself; these shared pieces keep that
// composition in one place. The same holds for every other rule id: a ban
// that must coexist with a different severity on the same files (the
// warn-level hex ratchet on no-restricted-syntax) goes on its own rule id
// instead of sharing one.

const nativeConfirmMessage =
    "window.confirm is suppressed in embedded web views and returns false unseen. " +
    "Mount ConfirmDialog from ~/components/ui/confirm-dialog with the pending action in state.";

// Deleted packages and renamed bricks (ADR-008), banned everywhere — so every
// scoped no-restricted-imports below must include it.
const legacyBan = {
    group: [
        "@launchstack/core",
        "@launchstack/core/*",
        "@launchstack/protocol",
        "@launchstack/protocol/*",
        "@launchstack/application",
        "@launchstack/application/*",
        "@launchstack/adapters",
        "@launchstack/adapters/*",
        "@launchstack/features",
        "@launchstack/features/*",
        "@launchstack/search",
        "@launchstack/search/*",
    ],
    message:
        "Deleted package (ADR-008) or renamed brick " +
        "(@launchstack/search → @launchstack/retrieval). Import the " +
        "owning feature package instead: store/llm/conversion/indexing/" +
        "retrieval/orchestration/editing/collab/runtime/engine/pipelines.",
};

const chatClientImportBans = [
    {
        name: "@langchain/openai",
        importNames: ["ChatOpenAI"],
        message:
            "Resolve a route with `resolveChatModel` from " +
            "`@launchstack/llm/chat-model-factory` instead. " +
            "ChatOpenAI belongs to openai-compatible-transport.ts alone. " +
            "(OpenAIEmbeddings is fine — embeddings are configured separately.)",
    },
    {
        name: "@langchain/anthropic",
        importNames: ["ChatAnthropic"],
        message:
            "Chat reaches one OpenAI-compatible endpoint; native provider " +
            "transports are tracked in the multi-endpoint follow-up issue.",
    },
    {
        name: "@langchain/google-genai",
        importNames: ["ChatGoogleGenerativeAI"],
        message:
            "Chat reaches one OpenAI-compatible endpoint; native provider " +
            "transports are tracked in the multi-endpoint follow-up issue.",
    },
    {
        name: "@langchain/ollama",
        importNames: ["ChatOllama"],
        message:
            "Point CHAT_BASE_URL at Ollama's OpenAI-compatible /v1 surface " +
            "instead. (OllamaEmbeddings is fine — embeddings are separate.)",
    },
];

const oldKitTombstone = {
    group: ["~/app/employer/documents/components/ui/*", "**/documents/components/ui/*"],
    message: "The base kit moved: import from ~/components/ui/<name>.",
};

// ADR-010: the retired management-role shim.
const membershipRolesMessage =
    "Deleted (ADR-010). Gate on ctx.data.can(permission) from ~/lib/authz/permissions.";
const membershipRolesPath = { name: "~/lib/membership-roles", message: membershipRolesMessage };
const membershipRolesPattern = {
    group: ["**/lib/membership-roles"],
    message: membershipRolesMessage,
};

// The full error-level import set for apps/web/src. Narrower web scopes (the
// route areas) pass their extra bans as patterns rather than redeclaring it.
const webImportBans = (...patterns) => [
    "error",
    {
        paths: [...chatClientImportBans, membershipRolesPath],
        patterns: [legacyBan, oldKitTombstone, membershipRolesPattern, ...patterns],
    },
];

// no-restricted-imports matches the raw specifier, so relative escapes from
// a route area must be banned explicitly alongside the alias forms.
const relativeReaches = area => [
    `../${area}/*`,
    `../../${area}/*`,
    `../../../${area}/*`,
    `../../../../${area}/*`,
    `../../../../../${area}/*`,
    `../../../../../../${area}/*`,
];

// One icon set and one font loader, product-wide (apps/web + apps/landing).
// lucide-react's brand glyphs are deprecated and removed in v1, so brand
// marks come from each app's own brand module; every other icon library is
// out. The counts are zero, so these are errors.
const LUCIDE_BRAND_GLYPHS = [
    "Chrome",
    "Codepen",
    "Codesandbox",
    "Dribbble",
    "Facebook",
    "Figma",
    "Framer",
    "Github",
    "Gitlab",
    "Instagram",
    "Linkedin",
    "Pocket",
    "Slack",
    "Trello",
    "Twitch",
    "Twitter",
    "Youtube",
];
const iconAndFontBans = {
    paths: [
        {
            name: "lucide-react",
            importNames: LUCIDE_BRAND_GLYPHS.flatMap(n => [n, `${n}Icon`, `Lucide${n}`]),
            message:
                "lucide's brand glyphs are deprecated (gone in v1). Use " +
                "~/components/icons/brand (apps/web) or GithubMark (apps/landing).",
        },
    ],
    patterns: [
        {
            group: [
                "react-icons",
                "react-icons/*",
                "@heroicons/*",
                "@radix-ui/react-icons",
                "@tabler/icons-react",
                "@phosphor-icons/*",
                "phosphor-react",
                "react-feather",
                "@fortawesome/*",
                "@mui/icons-material",
                "@mui/icons-material/*",
            ],
            message: "Icons come from lucide-react — one set across every app.",
        },
        {
            group: ["**/_workspace/icons"],
            message:
                "Deleted: the hand-drawn set was replaced by lucide-react " +
                "(glyphs) and ~/components/icons/brand (brand marks).",
        },
        {
            group: ["next/font/*"],
            message:
                "Fonts load once, in src/app/fonts.ts. Use var(--font-sans) / " +
                "var(--font-mono) or the font-sans / font-mono classes.",
        },
    ],
};

const eslintConfig = [
    {
        // Flat-config patterns are anchored: without a `**/` prefix they only
        // match at the repository root. Build output and generated artifacts
        // need the prefix or every `pnpm build` floods lint with dist errors.
        ignores: [
            "**/.next/**",
            "**/node_modules/**",
            "**/dist/**",
            // The public site's static export (`next build` in apps/landing).
            "apps/landing/out/**",
            // Agent worktrees are full checkouts of this repository. ESLint
            // does not skip dot-directories, so without this a local run
            // type-checks every copy and dies of heap exhaustion (exit 134)
            // however large the heap is. CI never sees them.
            ".claude/**",
            // The accelerator scraper's local Python venv (git-ignored) can
            // ship Playwright's JS driver, which is not ours to lint.
            "services/accelerator-scraper/.venv/**",
            // Disposable local runs and their fixture scripts are outside the workspace.
            "test-output/**",
            // Generated migration SQL + drizzle journal/snapshots.
            "**/drizzle/**",
            "**/next-env.d.ts",
            "eslint.config.js",
            "**/jest.config.mjs",
            "**/jest.config.js",
            // Jest-only babel plugin (import.meta.url shim); untyped babel AST API.
            "apps/web/jest-import-meta.cjs",
            "apps/web/public/vad/**",
            // Minified pdf.js worker, copied from node_modules at build time
            // by apps/web/scripts/copy-pdf-worker.mjs. Vendored output, not
            // source — and it is outside every tsconfig, so typed linting
            // cannot parse it anyway.
            "apps/web/public/pdf.worker.min.mjs",
            // Untyped operational scripts (repo-root scripts/, package .mjs
            // scripts): plain files run directly by node, outside every
            // tsconfig project — the type-aware parser cannot load them.
            "scripts/**",
            "**/scripts/**/*.mjs",
            ".pnpmfile.cjs",
            "prettier.config.js",
            "**/drizzle.config.ts",
            "**/vitest.config.ts",
        ],
    },
    ...compat.extends(
        "next/core-web-vitals",
        "plugin:@typescript-eslint/recommended-type-checked",
        "plugin:@typescript-eslint/stylistic-type-checked"
    ),
    {
        files: ["**/*.{js,mjs,cjs,ts,tsx}"],
        plugins: {
            "@typescript-eslint": typescriptEslint,
            drizzle,
        },

        languageOptions: {
            parser: tsParser,
            parserOptions: {
                // Share TypeScript's document registry across the workspace
                // projects so monolithic lint fits the CI heap budget.
                projectService: true,
                tsconfigRootDir: __dirname,
            },
        },

        rules: {
            "@typescript-eslint/array-type": "off",
            "@typescript-eslint/consistent-type-definitions": "off",

            "@typescript-eslint/consistent-type-imports": [
                "warn",
                {
                    prefer: "type-imports",
                    fixStyle: "inline-type-imports",
                },
            ],

            "@typescript-eslint/no-unused-vars": [
                "warn",
                {
                    argsIgnorePattern: "^_",
                },
            ],

            "@typescript-eslint/require-await": "off",

            "@typescript-eslint/no-misused-promises": [
                "error",
                {
                    checksVoidReturn: {
                        attributes: false,
                    },
                },
            ],

            "drizzle/enforce-delete-with-where": [
                "error",
                {
                    drizzleObjectName: ["db", "ctx.db"],
                },
            ],

            "drizzle/enforce-update-with-where": [
                "error",
                {
                    drizzleObjectName: ["db", "ctx.db"],
                },
            ],
        },
    },
    // `services/*` is deliberately outside the pnpm workspace (see
    // pnpm-workspace.yaml), so its dependencies are never installed here and no
    // tsconfig project covers it. Type-aware linting consequently resolves
    // every import in the tree to `error` and buries it under ~440 phantom
    // no-unsafe-* violations — the reason lint has been red on main.
    //
    // Drop the type information, not the files. Each service's own CI job runs
    // `tsc --noEmit` and its test suite against its own lockfile, but none of
    // them run ESLint, so ignoring `services/**` here would leave this code
    // with no lint coverage anywhere. The syntactic rules need no type
    // information and keep working.
    {
        files: ["services/**/*.{ts,tsx,js,mjs,cjs}"],
        languageOptions: {
            parserOptions: {
                project: false,
                projectService: false,
            },
        },
        rules: typescriptEslint.configs["disable-type-checked"].rules,
    },
    // Tests and dev-harness scripts interact with jest/vitest mocks and
    // ad-hoc JSON, where the type-aware `no-unsafe-*` family is ~all noise.
    // This is a scoped RULE policy, not a bypass: every other rule (including
    // correctness rules and the boundary restrictions) still applies to
    // tests, and production code keeps the full ruleset (ADR-006).
    {
        files: [
            "**/__tests__/**/*.{ts,tsx}",
            "**/*.test.{ts,tsx}",
            "apps/web/scripts/**/*.{ts,tsx}",
            "apps/web/jest.setup.ts",
        ],
        rules: {
            "@typescript-eslint/no-unsafe-assignment": "off",
            "@typescript-eslint/no-unsafe-member-access": "off",
            "@typescript-eslint/no-unsafe-argument": "off",
            "@typescript-eslint/no-unsafe-call": "off",
            "@typescript-eslint/no-unsafe-return": "off",
            "@typescript-eslint/no-explicit-any": "off",
            "@typescript-eslint/unbound-method": "off",
            "@typescript-eslint/require-await": "off",
            "@typescript-eslint/no-empty-function": "off",
            "@typescript-eslint/no-non-null-assertion": "off",
        },
    },
    // The flat legacy ban, everywhere. First, so every narrower block below
    // (which replaces it) can re-include it.
    {
        files: ["**/*.{ts,tsx,mjs}"],
        ignores: ["**/node_modules/**", "**/dist/**"],
        rules: {
            "no-restricted-imports": ["error", { patterns: [legacyBan] }],
        },
    },
    // Every chat request goes through one OpenAI-compatible transport, which
    // is the only module allowed to construct a chat client. A feature that
    // builds its own skips route resolution, declared-behavior filtering, and
    // usage normalization — and can silently borrow an unrelated API key.
    // This is the whole ban for scopes with no narrower block (e.g.
    // packages/editing); the narrower blocks below repeat it.
    {
        files: [
            "packages/**/src/**/*.{ts,tsx}",
            "pipelines/src/**/*.{ts,tsx}",
            "apps/web/src/**/*.{ts,tsx}",
        ],
        ignores: ["packages/llm/src/openai-compatible-transport.ts"],
        rules: {
            "no-restricted-imports": [
                "error",
                { paths: chatClientImportBans, patterns: [legacyBan] },
            ],
        },
    },

    // ── Feature-package boundaries (ADR-008) ─────────────────────────────
    // Flat config REPLACES no-restricted-imports per matching block, so each
    // scope below composes every ban that applies to it: the legacy-name ban
    // (the flat ban that replaced the facade ratchet), the framework ban, the
    // tier ban, the per-package dependency direction, and the chat-transport
    // path bans from above.
    ...(() => {
        const frameworkBan = {
            group: ["next/*", "next", "@clerk/*", "react", "react-dom", "~/*"],
            message:
                "Engine packages must stay framework-agnostic: no Next, Clerk, " +
                "React, or apps/web imports below the app boundary.",
        };
        const noPipelines = {
            group: ["@launchstack/pipelines", "@launchstack/pipelines/*"],
            message:
                "Bricks must not import compositions: pipelines/* may import " +
                "packages/*, never the reverse (ADR-008).",
        };
        const only = (allowed, name) => ({
            group: [
                "engine",
                "runtime",
                "evidence",
                "store",
                "llm",
                "conversion",
                "indexing",
                "retrieval",
                "orchestration",
                "scheduler",
                "editing",
                "document-conversion-engine",
                "google-drive",
                "collab",
                "simulation",
                "schema-generator",
                "pipelines",
                "design-tokens",
            ]
                .filter(p => !allowed.includes(p))
                .flatMap(p => [`@launchstack/${p}`, `@launchstack/${p}/*`]),
            message:
                `${name} may import only ${allowed.length ? allowed.join(", ") : "nothing"} ` +
                "(ADR-008 dependency direction).",
        });
        const noEnv = {
            "no-restricted-globals": [
                "error",
                {
                    name: "process",
                    message:
                        "Engine packages must not read process.env — configuration " +
                        "is injected by the composition roots (CoreConfig / configure* hooks).",
                },
            ],
        };
        const restrict = patterns => ({
            "no-restricted-imports": ["error", { paths: chatClientImportBans, patterns }],
        });
        return [
            {
                files: ["packages/runtime/src/**/*.ts", "packages/evidence/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only([], "runtime/evidence"),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/store/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only(["runtime"], "@launchstack/store"),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/llm/src/**/*.ts"],
                ignores: ["packages/llm/src/openai-compatible-transport.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only(["runtime", "store"], "@launchstack/llm"),
                    ]),
                    ...noEnv,
                },
            },
            // The transport file keeps the boundary patterns but not the
            // chat-client paths ban — it IS the one allowed constructor.
            {
                files: ["packages/llm/src/openai-compatible-transport.ts"],
                rules: {
                    "no-restricted-imports": [
                        "error",
                        { patterns: [legacyBan, frameworkBan, noPipelines] },
                    ],
                    ...noEnv,
                },
            },
            {
                files: ["packages/orchestration/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only(["runtime", "store"], "@launchstack/orchestration"),
                    ]),
                    ...noEnv,
                },
            },
            // @launchstack/scheduler — scheduled jobs and agent runs (ADR-017).
            // Beside the spine at orchestration's tier: it stores through
            // store and calls models through llm. The host injects the
            // database, the event publisher and the model scope.
            {
                files: ["packages/scheduler/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only(["runtime", "store", "llm"], "@launchstack/scheduler"),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/conversion/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only(
                            ["runtime", "store", "llm", "orchestration"],
                            "@launchstack/conversion"
                        ),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/indexing/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only(
                            ["runtime", "store", "llm", "orchestration", "conversion"],
                            "@launchstack/indexing"
                        ),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/retrieval/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        // "indexing" is here for exactly one edge: the graph
                        // algorithm's Neo4j backend reuses indexing's graph
                        // client (isNeo4jConfigured/getNeo4jSession). Indexing
                        // sits below retrieval in the DAG, so the edge is legal.
                        only(
                            ["runtime", "store", "llm", "evidence", "indexing"],
                            "@launchstack/retrieval"
                        ),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/collab/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only([], "@launchstack/collab"),
                    ]),
                    ...noEnv,
                },
            },
            // @launchstack/simulation — the OASIS-style social simulation.
            // Zero dependencies like collab: the host injects the model.
            {
                files: ["packages/simulation/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only([], "@launchstack/simulation"),
                    ]),
                    ...noEnv,
                },
            },
            // @launchstack/document-conversion-engine — the Gotenberg client (ADR-009).
            // Bottom-of-graph like collab, and unlike the editing client it
            // has no env exception: connection settings are injected by the
            // composition root.
            {
                files: ["packages/document-conversion-engine/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only([], "@launchstack/document-conversion-engine"),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/google-drive/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only([], "@launchstack/google-drive"),
                    ]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/engine/src/**/*.ts"],
                rules: {
                    ...restrict([legacyBan, frameworkBan, noPipelines]),
                    ...noEnv,
                },
            },
            {
                files: ["packages/schema-generator/src/**/*.ts"],
                rules: {
                    ...restrict([
                        legacyBan,
                        frameworkBan,
                        noPipelines,
                        only(
                            ["runtime", "conversion", "orchestration", "editing"],
                            "@launchstack/schema-generator"
                        ),
                    ]),
                },
            },
            // @launchstack/tools — shared, contract-typed capabilities the
            // verticals compose. A brick above retrieval, below pipelines; may
            // read process.env (social/web-research provider keys, inherited
            // from the features tier where these capabilities were born).
            {
                files: ["packages/tools/src/**/*.{ts,tsx}"],
                rules: restrict([
                    legacyBan,
                    frameworkBan,
                    noPipelines,
                    only(
                        ["runtime", "evidence", "store", "llm", "retrieval", "conversion"],
                        "@launchstack/tools"
                    ),
                ]),
            },
            // The transcription clients (from the voice vertical) and the adeu
            // client (from the old features tier) resolve their service
            // endpoints from the environment — the documented env exceptions
            // below the composition root (ADR-008).
            {
                files: [
                    "packages/conversion/src/transcription-service.ts",
                    "packages/conversion/src/audio-transcription/providers/**/*.ts",
                    "packages/editing/src/**/*.ts",
                ],
                rules: {
                    "no-restricted-globals": "off",
                },
            },
            // pipelines/ — the compositions tier. May import any brick; can
            // read process.env (product verticals, not engine code); must not
            // import Next / Clerk / React or apps/web.
            {
                files: ["pipelines/src/**/*.{ts,tsx}"],
                rules: restrict([
                    legacyBan,
                    {
                        group: ["next/*", "next", "@clerk/*", "react", "react-dom"],
                        message:
                            "@launchstack/pipelines must not import Next, Clerk, or React. " +
                            "Those belong in apps/web. A composition has to work in any Node host.",
                    },
                    {
                        group: ["~/*"],
                        message:
                            "@launchstack/pipelines cannot import from apps/web (~/*). " +
                            "Rewrite as a relative import inside the vertical or as a " +
                            "feature-package import.",
                    },
                ]),
            },
        ];
    })(),
    // Design-system guardrails (see apps/web/README.md). Two tiers so that
    // error- and warn-level restrictions can coexist on the same files
    // (one rule id holds one severity): hard boundaries live in the base
    // no-restricted-imports — every block that redefines it for a narrower
    // web scope repeats the wider scope's restrictions, because flat
    // config replaces rather than merges — and warn-level deprecation
    // ratchets live in the @typescript-eslint twin rule. Warn counts may
    // only go down.
    {
        files: ["apps/web/src/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": webImportBans(),
        },
    },
    // Route areas are products: employer and employee must not reach into
    // each other. Shared pieces belong in ~/components, ~/lib, or
    // ~/app/_components. Both legs are hard errors. The employee area was
    // deleted with ADR-010 (and with it the one sanctioned, inline-disabled
    // exception); its block stays so a stale branch cannot revive the area
    // unguarded.
    {
        files: ["apps/web/src/app/employer/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": webImportBans({
                group: ["~/app/employee/*", "**/app/employee/*", ...relativeReaches("employee")],
                message:
                    "employer must not import from the employee area; " +
                    "promote shared code to ~/components or ~/lib.",
            }),
        },
    },
    {
        files: ["apps/web/src/app/employee/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": webImportBans({
                group: [
                    "~/app/employer/*",
                    "**/app/employer/*",
                    "~/styles/Employer/*",
                    ...relativeReaches("employer"),
                ],
                message:
                    "employee must not import from the employer area; " +
                    "promote shared code to ~/components or ~/lib.",
            }),
        },
    },
    // Icons and fonts, on the @typescript-eslint twin rule so no base
    // no-restricted-imports block can replace it (see the note above).
    {
        files: ["apps/web/src/**/*.{ts,tsx}", "apps/landing/src/**/*.{ts,tsx}"],
        ignores: ["apps/*/src/app/fonts.ts"],
        rules: {
            "@typescript-eslint/no-restricted-imports": ["error", iconAndFontBans],
        },
    },
    // ADR-010: authorization is `ctx.data.can(permission)` over the membership
    // role. The retired management-role shim and the legacy global
    // `users.role` / `users.status` columns must not come back through a
    // stale branch. Error-level: the count is zero and stays zero.
    //
    // The shim ban is composed into webImportBans for apps/web/src; tests get
    // it here, beside the legacy ban this block would otherwise drop. The
    // column ban uses no-restricted-properties, not no-restricted-syntax, so
    // the warn-level hex ratchet below cannot replace it on .tsx files.
    {
        files: ["apps/web/__tests__/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-imports": [
                "error",
                {
                    paths: [membershipRolesPath],
                    patterns: [legacyBan, membershipRolesPattern],
                },
            ],
        },
    },
    {
        files: ["apps/web/src/**/*.{ts,tsx}", "apps/web/__tests__/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-properties": [
                "error",
                ...["role", "status"].map(property => ({
                    object: "users",
                    property,
                    message:
                        "users.role / users.status are legacy and unread (ADR-010). Use the membership row: user_company_memberships.role + status.",
                })),
                ...["window", "globalThis"].map(object => ({
                    object,
                    property: "confirm",
                    message: nativeConfirmMessage,
                })),
            ],
        },
    },
    // window.confirm returns false unseen in embedded web views (the desktop
    // shell, in-app browser panes), so the action it guards silently does
    // nothing. Error-level: the count is zero and stays zero. A local
    // function named `confirm` is not the global and is not flagged.
    {
        files: ["apps/web/src/**/*.{ts,tsx}"],
        rules: {
            "no-restricted-globals": ["error", { name: "confirm", message: nativeConfirmMessage }],
        },
    },
    // Colors come from tokens (var(--…) / semantic Tailwind classes), not
    // hex literals in any CSS form (#rgb, #rgba, #rrggbb, #rrggbbaa).
    // Warn-level ratchet; baseline ~74 occurrences.
    {
        files: ["apps/web/src/**/*.tsx"],
        rules: {
            "no-restricted-syntax": [
                "warn",
                {
                    selector:
                        "Literal[value=/#([0-9a-fA-F]{6}([0-9a-fA-F]{2})?|[0-9a-fA-F]{3,4})\\b/]",
                    message:
                        "Use design tokens (var(--…) or semantic Tailwind classes " +
                        "like bg-panel/text-ink/border-line) instead of hex colors.",
                },
                {
                    selector:
                        "TemplateElement[value.raw=/#([0-9a-fA-F]{6}([0-9a-fA-F]{2})?|[0-9a-fA-F]{3,4})\\b/]",
                    message:
                        "Use design tokens (var(--…) or semantic Tailwind classes) " +
                        "instead of hex colors.",
                },
            ],
        },
    },
];

export default eslintConfig;
