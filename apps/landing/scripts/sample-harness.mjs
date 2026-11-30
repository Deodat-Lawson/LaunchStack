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
const TYPES = { ".html": "text/html", ".css": "text/css", ".json": "application/json", ".js": "text/javascript", ".mjs": "text/javascript", ".svg": "image/svg+xml" };

async function exists(file) {
    try {
        return (await stat(file)).isFile();
    } catch {
        return false;
    }
}

createServer(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    let file = path.join(repo, decodeURIComponent(url.pathname));
    if (!file.startsWith(repo)) {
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
            compilerOptions: { module: ts.ModuleKind.ESNext, target: ts.ScriptTarget.ES2022, verbatimModuleSyntax: false },
            fileName: file,
        });
        res.writeHead(200, { "content-type": "text/javascript", "cache-control": "no-store" }).end(out.outputText);
        return;
    }
    res.writeHead(200, { "content-type": TYPES[ext] ?? "application/octet-stream", "cache-control": "no-store" }).end(await readFile(file));
}).listen(port, "127.0.0.1", () => {
    console.log(`Sample harness: http://localhost:${port}/apps/landing/scripts/sample-harness.html?id=extract&lang=en`);
});
