/**
 * The message catalogues (src/messages/<locale>/**.json), both languages.
 *
 * For every catalogue file in either language, samples included: the other
 * language has the same file with exactly the same keys, no message is
 * empty, every message parses as ICU MessageFormat (with intl-messageformat,
 * the parser next-intl formats with), and a message asks for the same
 * arguments and tags in both languages. One test per file, so a run names
 * the namespaces that are not complete yet.
 *
 *   pnpm --filter @launchstack/landing test:unit
 */
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { IntlMessageFormat } from "intl-messageformat";

import { LOCALES, type Locale } from "../src/i18n/locales";

type Tree = Record<string, unknown>;

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../src/messages");

/** Catalogue files of one language, relative to its folder ("common.json", "samples/extract.json"). */
function catalogueFiles(locale: Locale): string[] {
    const dir = path.join(ROOT, locale);
    if (!existsSync(dir)) return [];
    return readdirSync(dir, { recursive: true, encoding: "utf8" })
        .filter(file => file.endsWith(".json"))
        .map(file => file.split(path.sep).join("/"))
        .sort();
}

/** Every message by its key path ("journey.0.title"). Arrays index like objects. */
function leaves(
    tree: unknown,
    prefix = "",
    out = new Map<string, unknown>()
): Map<string, unknown> {
    if (tree && typeof tree === "object") {
        for (const [key, value] of Object.entries(tree as Tree)) {
            const at = prefix ? `${prefix}.${key}` : key;
            if (value && typeof value === "object") leaves(value, at, out);
            else out.set(at, value);
        }
    }
    return out;
}

interface Shape {
    arguments: string[];
    tags: string[];
}

// The element types of @formatjs/icu-messageformat-parser's AST.
const ARGUMENT_TYPES = new Set([1, 2, 3, 4, 5, 6]); // argument, number, date, time, select, plural
const TAG = 8;

interface Element {
    type: number;
    value?: string;
    options?: Record<string, { value: Element[] }>;
    children?: Element[];
}

/** The arguments and tags a message asks for, at any depth. Throws when it does not parse. */
function shapeOf(message: string, locale: Locale): Shape {
    const ast = new IntlMessageFormat(message, locale).getAst() as unknown as Element[];
    const args = new Set<string>();
    const tags = new Set<string>();
    const walk = (elements: Element[]) => {
        for (const el of elements) {
            if (ARGUMENT_TYPES.has(el.type) && el.value) args.add(el.value);
            if (el.type === TAG && el.value) tags.add(el.value);
            if (el.options) for (const option of Object.values(el.options)) walk(option.value);
            if (el.children) walk(el.children);
        }
    };
    walk(ast);
    return { arguments: [...args].sort(), tags: [...tags].sort() };
}

function list(keys: string[], max = 12): string {
    const shown = keys.slice(0, max).join(", ");
    return keys.length > max ? `${shown} … and ${keys.length - max} more` : shown;
}

const files = [...new Set(LOCALES.flatMap(catalogueFiles))].sort();

void test("there are catalogues to check", () => {
    assert.ok(files.includes("common.json"));
    assert.ok(files.some(file => file.startsWith("samples/")));
});

for (const file of files) {
    void test(`${file}: both languages, the same keys and arguments, every message parses`, () => {
        const problems: string[] = [];
        const trees = new Map<Locale, Map<string, unknown>>();
        for (const locale of LOCALES) {
            const full = path.join(ROOT, locale, file);
            if (!existsSync(full)) {
                problems.push(`${locale} has no ${file}`);
                continue;
            }
            const tree = JSON.parse(readFileSync(full, "utf8")) as unknown;
            const messages = leaves(tree);
            trees.set(locale, messages);
            for (const [key, value] of messages) {
                if (key.split(".").some(part => part === "" || part.includes(" ")))
                    problems.push(`${locale}: "${key}" is not a usable key`);
                if (typeof value !== "string") {
                    problems.push(`${locale}: ${key} is not a string`);
                    continue;
                }
                if (!value.trim()) problems.push(`${locale}: ${key} is empty`);
                try {
                    shapeOf(value, locale);
                } catch (error) {
                    problems.push(`${locale}: ${key} does not parse (${(error as Error).message})`);
                }
            }
        }
        const [first, ...others] = LOCALES;
        const base = trees.get(first);
        for (const other of others) {
            const theirs = trees.get(other);
            if (!base || !theirs) continue;
            const missing = [...base.keys()].filter(key => !theirs.has(key));
            const extra = [...theirs.keys()].filter(key => !base.has(key));
            if (missing.length) problems.push(`${other} lacks ${missing.length}: ${list(missing)}`);
            if (extra.length)
                problems.push(
                    `${other} has ${extra.length} that ${first} does not: ${list(extra)}`
                );
            for (const [key, value] of base) {
                const translated = theirs.get(key);
                if (typeof value !== "string" || typeof translated !== "string") continue;
                try {
                    const a = shapeOf(value, first);
                    const b = shapeOf(translated, other);
                    if (
                        a.arguments.join() !== b.arguments.join() ||
                        a.tags.join() !== b.tags.join()
                    )
                        problems.push(
                            `${key}: ${first} asks for {${a.arguments.join(", ")}}, ${other} for {${b.arguments.join(", ")}}`
                        );
                } catch {
                    // Reported above.
                }
            }
        }
        assert.deepEqual(problems, [], `${file}:\n  ${problems.join("\n  ")}`);
    });
}
