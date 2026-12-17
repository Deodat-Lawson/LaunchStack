#!/usr/bin/env node
/**
 * Runs after `next build` (package.json "build"): removes what the static
 * export writes but the site never asks for.
 *
 * Next writes a React Server Components payload beside every page
 * (<route>.txt) for moving between pages inside the browser. This site
 * links with plain <a>, so every move is a document navigation and nothing
 * ever fetches those files; the payload a page needs is already inline in
 * its HTML. They are a quarter of the export, and the export is most of the
 * image's own weight. robots.txt is a real file and stays.
 *
 * Usage: node scripts/prune-export.mjs [--dir out]
 */
import { readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({ options: { dir: { type: "string" } } });
const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const out = path.resolve(appRoot, args.dir ?? "out");

/** Files Next writes for client-side navigation only. */
const isPayload = file => file.endsWith(".txt") && file !== "robots.txt";

let removed = 0;
for (const entry of readdirSync(out, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile() || !isPayload(path.relative(out, path.join(entry.parentPath, entry.name))))
        continue;
    rmSync(path.join(entry.parentPath, entry.name));
    removed++;
}
console.log(
    `prune-export: removed ${removed} client-navigation payloads from ${path.relative(process.cwd(), out) || "."}`
);
