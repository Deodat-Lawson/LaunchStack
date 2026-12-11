#!/usr/bin/env node
/*
 * Development tool, not part of the site: serves the repository so one sample
 * can be worked on by itself, in either language and theme, without Next.
 *
 *   node apps/landing/scripts/sample-harness.mjs [port]
 *   open http://localhost:3470/apps/landing/scripts/sample-harness.html?id=extract&lang=zh-CN
 *
 * TypeScript is served as JavaScript (types stripped with the repo's own
 * TypeScript), and imports without an extension resolve to .ts, as the
 * bundler resolves them.
 */
import { createServer } from "node:http";
import { readFile, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import ts from "typescript";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const port = Number(process.argv[2] ?? 3470);
// What the harness page loads: this app's scripts and sources, and the design tokens.
// Nothing else in the repository is served: no dotfiles (.env), no node_modules.
const SERVED = ["apps/landing/", "packages/design-tokens/"];

/** The file a request may read, or null. */
function servable(pathname) {
    const file = path.join(repo, pathname);
    const rel = path.relative(repo, file);
    if (!rel || rel.startsWith("..") || path.isAbsolute(rel)) return null;
    const parts = rel.split(path.sep);
    if (parts.some(part => part.startsWith(".") || part === "node_modules")) return null;
    const posix = parts.join("/");
    return SERVED.some(prefix => posix.startsWith(prefix)) ? file : null;
}
const TYPES = {
    ".html": "text/html",
    ".css": "text/css",
    ".json": "application/json",
    ".js": "text/javascript",
    ".mjs": "text/javascript",
    ".svg": "image/svg+xml",
};

async function exists(file) {
    try {
        return (await stat(file)).isFile();
    } catch {
        return false;
    }
}

createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let file;
    try {
        file = servable(decodeURIComponent(url.pathname));
    } catch {
        file = null;
    }
    if (!file) {
        res.writeHead(403).end();
        return;
    }
    if (!path.extname(file) && (await exists(file + ".ts"))) file += ".ts";
    if (!(await exists(file))) {
        res.writeHead(404, { "content-type": "text/plain" }).end("Not found: " + url.pathname);
        return;
    }
    const ext = path.extname(file);
    if (ext === ".ts") {
        const out = ts.transpileModule(await readFile(file, "utf8"), {
            compilerOptions: {
                module: ts.ModuleKind.ESNext,
                target: ts.ScriptTarget.ES2022,
                verbatimModuleSyntax: false,
            },
            fileName: file,
        });
        res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }).end(
            out.outputText
        );
        return;
    }
    res.writeHead(200, {
        "content-type": TYPES[ext] ?? "application/octet-stream",
        "cache-control": "no-store",
    }).end(await readFile(file));
}).listen(port, "127.0.0.1", () => {
    console.log(
        `Sample harness: http://localhost:${port}/apps/landing/scripts/sample-harness.html?id=extract&lang=en`
    );
});
