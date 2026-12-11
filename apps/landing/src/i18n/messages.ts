/**
 * The message catalogues, read on the server while `next build` renders the
 * pages. Each language is a folder, src/messages/<locale>/, with one JSON
 * file per namespace (common.json, apps.json, home.json, …); every file in
 * the folder is a namespace, so a new one needs no registration here.
 * Subfolders are not namespaces: samples/<id>.json are loaded in the browser
 * by the sample that uses them (src/site/sample).
 *
 * Nothing here reaches the browser. Server components read words with
 * getTranslations({ locale, namespace }); a client component receives only
 * the strings it shows, as props.
 */
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import type { Locale } from "./locales";

export type MessageTree = { [key: string]: string | MessageTree };

/** Where the catalogues live. `next build`, `next dev` and the tests all run from apps/landing. */
export const MESSAGES_DIR = path.join(process.cwd(), "src/messages");

const cache = new Map<Locale, MessageTree>();

/** Every namespace of one language, keyed by file name. */
export function loadMessages(locale: Locale): MessageTree {
    // In development a catalogue edit shows on the next request.
    const cached = process.env.NODE_ENV === "development" ? undefined : cache.get(locale);
    if (cached) return cached;
    const dir = path.join(MESSAGES_DIR, locale);
    const messages: MessageTree = {};
    for (const file of readdirSync(dir).sort()) {
        if (!file.endsWith(".json")) continue;
        messages[file.slice(0, -".json".length)] = JSON.parse(
            readFileSync(path.join(dir, file), "utf8")
        ) as MessageTree;
    }
    cache.set(locale, messages);
    return messages;
}
