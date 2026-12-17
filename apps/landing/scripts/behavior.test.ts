import assert from "node:assert/strict";
import { readdirSync, readFileSync, existsSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import {
    CONFIG_REVISION,
    GUIDES,
    GUIDE_INDEX_ID,
    LEGACY_GUIDE_IDS,
    filterGuides,
    guideHref,
    resolveGuide,
} from "../src/site/guide/content";
import {
    LEGACY_SECTION_SCRIPT,
    legacySectionPath,
    legacySectionScript,
    legacySectionTarget,
} from "../src/site/guide/legacy";
import { GUIDE_SECTIONS, LEGACY_SECTIONS, guidePath } from "./guide-routes.mjs";

void test("all legacy guide links resolve and unknown ids fail safely", () => {
    for (const [legacy, current] of Object.entries(LEGACY_GUIDE_IDS))
        assert.equal(resolveGuide(legacy).id, current);
    for (const unknown of [undefined, "missing", "constructor", "__proto__"])
        assert.equal(resolveGuide(unknown).id, "main");
    assert.equal(new Set(GUIDES.map(guide => guide.id)).size, GUIDES.length);
    // Links between sections go straight to a section's own page: never the
    // old query string, never a retired id, never a page that does not exist.
    const guidePages = new Set(GUIDES.map(guide => guideHref(guide.id)));
    let internalLinks = 0;
    for (const guide of GUIDES)
        for (const block of guide.blocks)
            for (const link of block.links ?? []) {
                assert.ok(!link.href.includes("section="), link.href);
                if (link.href.startsWith("/")) {
                    internalLinks++;
                    assert.ok(guidePages.has(link.href), link.href);
                }
            }
    assert.ok(internalLinks > 0, "no links between sections were checked");
});
void test("every guide is a page of its own and the first is the guide's front page", () => {
    assert.equal(GUIDES[0]!.id, GUIDE_INDEX_ID);
    assert.equal(guideHref(GUIDE_INDEX_ID), "/deployment");
    for (const guide of GUIDES) {
        // An id is a URL path segment, and the export writes the guide's social
        // card beside the section pages under this name.
        assert.match(guide.id, /^[a-z0-9]+(?:-[a-z0-9]+)*$/);
        assert.notEqual(guide.id, "opengraph-image");
        if (guide.id !== GUIDE_INDEX_ID)
            assert.equal(guideHref(guide.id), `/deployment/${guide.id}`);
    }
    assert.equal(new Set(GUIDES.map(guide => guideHref(guide.id))).size, GUIDES.length);
    // A retired id never shadows a current one, and always points at one.
    for (const [legacy, current] of Object.entries(LEGACY_GUIDE_IDS)) {
        assert.ok(!GUIDES.some(guide => guide.id === legacy), legacy);
        assert.ok(
            GUIDES.some(guide => guide.id === current),
            current
        );
    }
});
void test("the smoke test's route lists match the guide", () => {
    assert.deepEqual(
        GUIDE_SECTIONS,
        GUIDES.map(guide => guide.id)
    );
    assert.deepEqual(LEGACY_SECTIONS, LEGACY_GUIDE_IDS);
    for (const guide of GUIDES) assert.equal(guidePath(guide.id), guideHref(guide.id));
});
void test("old ?section= links resolve to the section's page", () => {
    for (const guide of GUIDES)
        assert.equal(legacySectionTarget(`?section=${guide.id}`), guideHref(guide.id));
    for (const [legacy, current] of Object.entries(LEGACY_GUIDE_IDS)) {
        assert.equal(legacySectionPath(legacy), guideHref(current));
        assert.equal(legacySectionTarget(`?section=${legacy}`), guideHref(current));
    }
    for (const unknown of ["missing", "", "constructor", "__proto__", "../pricing", "storage/"])
        assert.equal(legacySectionTarget(`?section=${encodeURIComponent(unknown)}`), "/deployment");
    // No `section`, nothing to forward; everything else on the link rides along.
    assert.equal(legacySectionTarget(""), null);
    assert.equal(legacySectionTarget("?utm_source=docs"), null);
    assert.equal(
        legacySectionTarget("?section=storage&utm_source=docs", "#step-2"),
        "/deployment/storage?utm_source=docs#step-2"
    );
    assert.equal(legacySectionTarget("?section=nope", "#step-1"), "/deployment#step-1");
});
for (const prefix of ["", "/zh-CN"])
    void test(`the inline forward script does what legacySectionTarget says (${prefix || "English"})`, () => {
        const script = prefix ? legacySectionScript(prefix) : LEGACY_SECTION_SCRIPT;
        // The script is written into a <script> element as is.
        assert.ok(!script.includes("</"));

        function load(search: string, hash = "") {
            const calls: [string, string][] = [];
            const style: { visibility?: string } = {};
            const timers: (() => void)[] = [];
            vm.runInNewContext(script, {
                URL,
                location: {
                    href: `https://launchstack.app${prefix}/deployment${search}${hash}`,
                    replace: (target: string) => calls.push(["replace", target]),
                },
                history: {
                    state: null,
                    replaceState: (_state: unknown, _title: string, target: string) =>
                        calls.push(["replaceState", target]),
                },
                document: { documentElement: { style } },
                setTimeout: (callback: () => void) => timers.push(callback),
            });
            return { calls, style, timers };
        }

        const sections = [
            ...GUIDES.map(guide => guide.id),
            ...Object.keys(LEGACY_GUIDE_IDS),
            "missing",
            "",
            "constructor",
            "__proto__",
            "toString",
        ];
        for (const section of sections)
            for (const [extra, hash] of [
                ["", ""],
                ["&utm_source=docs&ref=a%20b", "#step-2"],
            ] as const) {
                const search = `?section=${encodeURIComponent(section)}${extra}`;
                const expected = `${prefix}${legacySectionTarget(search, hash)!}`;
                const { calls, style, timers } = load(search, hash);
                if (expected.split(/[?#]/)[0] === `${prefix}/deployment`) {
                    // Already on the right page: the address is corrected in place.
                    assert.deepEqual(calls, [["replaceState", expected]], search);
                    assert.equal(style.visibility, undefined, search);
                } else {
                    // Another page: left without a history entry, and without the
                    // front page showing on the way out.
                    assert.deepEqual(calls, [["replace", expected]], search);
                    assert.equal(style.visibility, "hidden", search);
                    // ...and shown again if the browser is somehow still here.
                    assert.equal(timers.length, 1, search);
                    timers[0]!();
                    assert.equal(style.visibility, "", search);
                }
            }

        for (const search of ["", "?utm_source=docs", "?sections=storage"]) {
            const { calls, style } = load(search);
            assert.deepEqual(calls, [], search);
            assert.equal(style.visibility, undefined, search);
        }
    });
void test("guide search finds actual environment variables and supports multiple terms", () => {
    assert.ok(filterGuides("EMBEDDING_INDEX").some(guide => guide.id === "ai-providers"));
    assert.ok(filterGuides("google oauth").some(guide => guide.id === "connections"));
    assert.ok(filterGuides("FILE_ACCESS_TOKEN_SECRET").some(guide => guide.id === "storage"));
    assert.equal(filterGuides("no-such-config-xyz").length, 0);
    assert.equal(filterGuides("   ").length, GUIDES.length);
});

const appRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
void test("the site's styles reference real shared tokens", () => {
    const tokens = readFileSync(
        path.resolve(appRoot, "../../packages/design-tokens/tokens.css"),
        "utf8"
    );
    const declared = (css: string) => [...css.matchAll(/(--[\w-]+)\s*:/g)].map(match => match[1]);
    // Every stylesheet in src, whatever it is called: the site's own, the pages'
    // modules and the samples' kit.
    const files = (readdirSync(path.join(appRoot, "src"), { recursive: true }) as string[])
        .filter(file => file.endsWith(".css"))
        .map(file => path.join("src", file))
        .map(file => [file, readFileSync(path.join(appRoot, file), "utf8")] as const);
    assert.ok(files.length > 5, "found the site's stylesheets");
    // Besides the tokens: what the site's own stylesheets declare (--ease and
    // --header-h on :root, a job's --job), and what components set inline (an
    // app tile's size, a sample's height).
    const known = new Set([
        ...declared(tokens),
        ...files.flatMap(([, css]) => declared(css)),
        "--tile",
        "--d-h",
    ]);
    for (const [file, css] of files)
        for (const variable of css.matchAll(/var\((--[\w-]+)/g))
            assert.ok(known.has(variable[1]), `${file}: ${variable[1]}`);
});

// Set this to the product checkout to audit the published reference against its actual configuration.
const productRoot = process.env.DEPLOYMENT_SOURCE_ROOT;
void test(
    "deployment instructions match the current product source",
    { skip: !productRoot },
    () => {
        const read = (file: string) => readFileSync(path.join(productRoot!, file), "utf8");
        for (const guide of GUIDES)
            for (const source of guide.sources) {
                const relative = source.href.split(`/blob/${CONFIG_REVISION}/`)[1];
                assert.ok(relative && existsSync(path.join(productRoot!, relative)), source.href);
            }
        const web = JSON.parse(read("apps/web/package.json")) as {
            scripts: Record<string, string>;
        };
        assert.match(web.scripts["db:migrate"]!, /@launchstack\/store/);
        assert.match(web.scripts["db:migrate"]!, /--set=product/);
        assert.match(web.scripts["inngest:dev"]!, /8020\/api\/inngest/);
        const worker = JSON.parse(read("apps/worker/package.json")) as {
            scripts: Record<string, string>;
        };
        assert.ok(worker.scripts.dev);
        assert.match(read("apps/web/src/lib/storage.ts"), /"s3"\s*\|\s*"database"/);
        assert.match(read("packages/llm/src/presets.ts"), /name: "google\/gemini-3.8-flash"/);
        assert.match(
            read("packages/llm/src/embeddings/index-registry.ts"),
            /indexKey: "gemini-embedding-768"/
        );
        const docs = JSON.stringify(GUIDES);
        assert.doesNotMatch(docs, /@launchstack\/core|clerk\.com/);
        const definitions = [
            read("apps/web/src/env.ts"),
            read(".env.example"),
            read("docker-compose.yml"),
            read("docker-compose.prod.yml"),
            read("apps/landing/src/config/site.ts"),
        ].join("\n");
        for (const guide of GUIDES)
            for (const block of guide.blocks) {
                if (block.file?.startsWith(".env"))
                    for (const setting of (block.code ?? "").matchAll(/^([A-Z][A-Z0-9_]+)=/gm)) {
                        assert.ok(
                            definitions.includes(setting[1]!),
                            `Unknown setting: ${setting[1]}`
                        );
                    }
            }
    }
);
