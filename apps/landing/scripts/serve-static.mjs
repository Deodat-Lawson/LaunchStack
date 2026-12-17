#!/usr/bin/env node
/**
 * Serves the static export (`next build` → out/) for `pnpm start` and
 * `pnpm preview`. Node built-ins only.
 *
 * Production does not run this: the image serves the same files with Caddy
 * (../Caddyfile). The URL rules below are that file's, and
 * scripts/smoke.test.mjs passes against either server:
 *
 *   /pricing             pricing.html (the export writes <route>.html)
 *   /deployment/storage  deployment/storage.html
 *   /zh-CN/pricing       zh-CN/pricing.html (the Chinese site, the same paths under /zh-CN)
 *   /pricing/            308 to /pricing (canonical URLs have no trailing slash)
 *   /zh-CN/anything-else zh-CN/not-found.html with status 404 (the Chinese 404)
 *   anything else        404.html with status 404
 *
 * Usage: node scripts/serve-static.mjs [--port 3001] [--host <address>] [--dir out]
 *
 * The last --port wins, so `pnpm --filter @launchstack/landing start --port 3011`
 * overrides the package script's 3001. Without the flags, PORT and HOST are
 * read from the environment.
 */
import { createReadStream, statSync } from "node:fs";
import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
    options: {
        port: { type: "string", short: "p" },
        host: { type: "string" },
        dir: { type: "string" },
    },
});

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const root = path.resolve(appRoot, args.dir ?? "out");
const port = Number(args.port ?? process.env.PORT ?? 3001);
const host = args.host ?? process.env.HOST;

/** Size of a regular file, or null for anything else (missing, a directory, unreadable). */
function fileSize(file) {
    try {
        const stat = statSync(file);
        return stat.isFile() ? stat.size : null;
    } catch {
        return null;
    }
}

if (fileSize(path.join(root, "index.html")) === null) {
    console.error(
        `No static export at ${root}.\nBuild it first: pnpm --filter @launchstack/landing build`
    );
    process.exit(1);
}
if (!Number.isInteger(port) || port < 0 || port > 65535) {
    console.error(`Not a port: ${args.port ?? process.env.PORT}`);
    process.exit(1);
}

// The types Caddy sends for the same files.
const TYPES = {
    ".html": "text/html; charset=utf-8",
    ".txt": "text/plain; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".json": "application/json",
    ".xml": "text/xml; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".jpg": "image/jpeg",
    ".jpeg": "image/jpeg",
    ".webp": "image/webp",
    ".avif": "image/avif",
    ".gif": "image/gif",
    ".ico": "image/vnd.microsoft.icon",
    ".woff2": "font/woff2",
};

// The export writes each Open Graph card without a file extension
// (/opengraph-image, /pricing/opengraph-image, ...).
const CARD_NAME = "opengraph-image";

// Files under /_next/static carry a content hash in their name, so a name
// never changes meaning, and so does the icon sprite's address
// (/icons.svg?v=<hash>). Everything else is revalidated on every use.
const IMMUTABLE = "public, max-age=31536000, immutable";
const REVALIDATE = "public, max-age=0, must-revalidate";

// /pricing/ becomes /pricing. Only plain path segments are redirected, so the
// Location can never be read as another host (`/\example.com/`).
const TRAILING_SLASH = /^((?:\/[A-Za-z0-9._~-]+)+)\/$/;

const NOT_FOUND_PAGE = path.join(root, "404.html");
// The Chinese site's 404: the answer for anything missing under /zh-CN.
const ZH_PREFIX = "/zh-CN";
const ZH_NOT_FOUND_PAGE = path.join(root, "zh-CN", "not-found.html");

/** The not-found page for a path: the Chinese one under /zh-CN, the English one elsewhere. */
function notFoundPageFor(pathname) {
    const chinese = pathname === ZH_PREFIX || pathname.startsWith(`${ZH_PREFIX}/`);
    return chinese && fileSize(ZH_NOT_FOUND_PAGE) !== null ? ZH_NOT_FOUND_PAGE : NOT_FOUND_PAGE;
}

/** The file a path is served from: itself, or its exported `.html`. */
function resolveFile(pathname) {
    if (pathname === "/") return path.join(root, "index.html");
    const base = path.join(root, pathname);
    if (!base.startsWith(root + path.sep)) return null;
    return [base, `${base}.html`].find(file => fileSize(file) !== null) ?? null;
}

function sendFile(req, res, status, file, cacheControl) {
    const type =
        path.basename(file) === CARD_NAME
            ? "image/png"
            : (TYPES[path.extname(file).toLowerCase()] ?? "application/octet-stream");
    res.writeHead(status, {
        "Content-Type": type,
        "Content-Length": fileSize(file) ?? 0,
        "Cache-Control": cacheControl,
    });
    if (req.method === "HEAD") return res.end();
    createReadStream(file)
        .on("error", () => res.destroy())
        .pipe(res);
}

function sendText(req, res, status, headers = {}) {
    const body = `${status}\n`;
    res.writeHead(status, { "Content-Type": "text/plain; charset=utf-8", ...headers });
    res.end(req.method === "HEAD" ? undefined : body);
}

function handle(req, res) {
    if (req.method !== "GET" && req.method !== "HEAD") {
        return sendText(req, res, 405, { Allow: "GET, HEAD" });
    }

    const url = req.url ?? "/";
    const queryAt = url.indexOf("?");
    const rawPath = queryAt === -1 ? url : url.slice(0, queryAt);
    const query = queryAt === -1 ? "" : url.slice(queryAt);

    let pathname;
    try {
        pathname = decodeURIComponent(rawPath);
    } catch {
        return sendText(req, res, 400);
    }
    if (!pathname.startsWith("/") || pathname.includes("\0")) return sendText(req, res, 400);
    // Collapses `//` and resolves `..`, so nothing below can leave the export.
    pathname = path.posix.normalize(pathname);

    const trailing = TRAILING_SLASH.exec(pathname);
    if (trailing) {
        res.writeHead(308, { Location: `${trailing[1]}${query}` });
        return res.end();
    }

    const file = resolveFile(pathname);
    // The not-found pages are only ever the answer to something that is
    // missing, never pages of their own with status 200.
    if (file === null || file === NOT_FOUND_PAGE || file === ZH_NOT_FOUND_PAGE) {
        const page = notFoundPageFor(pathname);
        if (fileSize(page) === null) return sendText(req, res, 404);
        return sendFile(req, res, 404, page, REVALIDATE);
    }
    const hashed =
        pathname.startsWith("/_next/static/") ||
        (pathname === "/icons.svg" && /[?&]v=/.test(query));
    sendFile(req, res, 200, file, hashed ? IMMUTABLE : REVALIDATE);
}

const server = createServer((req, res) => {
    try {
        handle(req, res);
    } catch (error) {
        console.error(
            `${req.method} ${req.url}: ${error instanceof Error ? error.message : error}`
        );
        if (res.headersSent) res.destroy();
        else sendText(req, res, 500);
    }
});

server.on("error", error => {
    console.error(error.code === "EADDRINUSE" ? `Port ${port} is already in use.` : error.message);
    process.exit(1);
});

server.listen(port, host, () => {
    const shown = host && host !== "0.0.0.0" && host !== "::" ? host : "localhost";
    console.log(
        `Serving ${path.relative(process.cwd(), root) || "."} at http://${shown}:${server.address().port}`
    );
});

for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
        server.close(() => process.exit(0));
        server.closeAllConnections();
    });
}
