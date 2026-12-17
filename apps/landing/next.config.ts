import path from "node:path";
import { config as loadDotenv } from "dotenv";
import type { NextConfig } from "next";
import createNextIntlPlugin from "next-intl/plugin";

// `.env` lives at the monorepo root, but Next (running from apps/landing/) only
// auto-loads `.env` from its own cwd. Load the root file here so NEXT_PUBLIC_*
// values are in process.env before the bundler inlines them into client chunks.
// Mirrors apps/web/src/env.ts's dotenv call, minus the Zod gate: this app reads
// two optional URLs with production defaults, so there is nothing to validate —
// a wrong value produces a visibly wrong link, not a runtime crash.
loadDotenv({ path: path.resolve(__dirname, "../../.env") });

const config: NextConfig = {
    // The public site is a static export: `next build` writes plain files to
    // out/ and nothing runs Node to serve them. apps/landing/Dockerfile copies
    // out/ into a Caddy image (URL rules in apps/landing/Caddyfile), and
    // `pnpm start` serves the same directory locally through
    // scripts/serve-static.mjs. Anything that would need a server per request
    // (searchParams read in a page, a route handler that is not force-static)
    // now fails the build, and `redirects`, `rewrites` and `headers` set here
    // would not apply: the URL rules live in the Caddyfile.
    output: "export",

    // Canonical URLs carry no trailing slash (/pricing, not /pricing/), so the
    // export writes pricing.html rather than pricing/index.html and the static
    // servers map the extensionless URL onto it.
    trailingSlash: false,

    // A static export has no image optimizer. The site only hands next/image
    // small brand SVGs, which Next serves untouched either way.
    images: { unoptimized: true },

    // Pins the workspace root so Next doesn't walk up looking for a lockfile
    // and emit noisy warnings.
    outputFileTracingRoot: path.join(__dirname, "../../"),

    // design-tokens ships its theme cookie helper as TypeScript source.
    transpilePackages: ["@launchstack/design-tokens"],

    // Same reason as apps/web: pin the Turbopack root to the monorepo root so
    // `next dev --turbo` can't land on a stray lockfile above the repo.
    turbopack: {
        root: path.join(__dirname, "../../"),
    },

    // `pnpm lint` at the root is the lint authority (same rationale as apps/web).
    eslint: { ignoreDuringBuilds: true },

    productionBrowserSourceMaps: false,

    experimental: {
        // The site has two root layouts, one per language (app/(en) and
        // app/(zh)), so no single layout can wrap the 404. app/global-not-found.tsx
        // renders its own <html> and becomes out/404.html, the English 404;
        // the Chinese one is the page /zh-CN/not-found, which the static
        // servers (Caddyfile, scripts/serve-static.mjs) send for unknown
        // /zh-CN/... addresses.
        globalNotFound: true,
    },
};

// Words come from next-intl catalogues (src/messages/<locale>/*.json), read
// while the pages are rendered at build time; see src/i18n/request.ts.
const withNextIntl = createNextIntlPlugin("./src/i18n/request.ts");

export default withNextIntl(config);
