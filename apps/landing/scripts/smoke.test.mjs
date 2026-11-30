// Runs against a served build of the static export. Build, serve, test:
//
//   pnpm --filter @launchstack/landing build
//   pnpm --filter @launchstack/landing start --port 3011   (another terminal)
//   pnpm --filter @launchstack/landing test:smoke
//
// LANDING_TEST_URL points it at any other origin serving the same build, for
// example the Caddy container the production image runs.
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import nodePath from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import vm from "node:vm";
import { GUIDE_SECTIONS, LEGACY_SECTIONS, guidePath } from "./guide-routes.mjs";
import {
    ALL_PAGES,
    APP_SLUGS,
    JOB_IDS,
    LANGUAGES,
    PAGE_PATHS,
    inLanguage,
} from "./site-routes.mjs";

const origin = process.env.LANDING_TEST_URL ?? "http://127.0.0.1:3011";
const siteOrigin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://launchstack.app";
const appOrigin = process.env.NEXT_PUBLIC_APP_URL ?? "https://app.launchstack.app";

const pages = new Map();
/** The status, type and HTML served for a path, fetched once. */
async function fetchPage(pathname) {
    if (!pages.has(pathname)) {
        const response = await fetch(new URL(pathname, origin), { redirect: "manual" });
        pages.set(pathname, {
            status: response.status,
            type: response.headers.get("content-type") ?? "",
            body: await response.text(),
        });
    }
    return pages.get(pathname);
}

const absolute = path => (path === "/" ? siteOrigin : `${siteOrigin}${path}`);
const twinOf = (prefix, path) => (prefix ? path : inLanguage("/zh-CN", path));
const decode = text =>
    text
        .replaceAll("&amp;", "&")
        .replaceAll("&#x27;", "'")
        .replaceAll("&quot;", '"')
        .replaceAll("&lt;", "<")
        .replaceAll("&gt;", ">");

function assertPng1200x630(bytes, label) {
    assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10], label);
    const view = new DataView(bytes.buffer);
    assert.equal(view.getUint32(16), 1200, label);
    assert.equal(view.getUint32(20), 630, label);
}

/**
 * What a browser does with the guide's inline forward script when it loads
 * `url`: it is sent to another page (`replace`), its address bar is corrected
 * in place (`replaceState`), or nothing happens.
 */
function runForwardScript(script, url) {
    const calls = [];
    const style = {};
    vm.runInNewContext(script, {
        URL,
        location: { href: url, replace: target => calls.push(["replace", target]) },
        history: {
            state: null,
            replaceState: (_state, _title, target) => calls.push(["replaceState", target]),
        },
        document: { documentElement: { style } },
        setTimeout: () => 0,
    });
    return { calls, hidden: style.visibility === "hidden" };
}

// ── Every page, both languages ───────────────────────────────────────────

test("every page is served in both languages, as a document of its own", async () => {
    assert.equal(ALL_PAGES.length, 2 * PAGE_PATHS.length);
    for (const { locale, prefix } of LANGUAGES)
        for (const path of PAGE_PATHS) {
            const at = inLanguage(prefix, path);
            const page = await fetchPage(at);
            assert.equal(page.status, 200, at);
            assert.match(page.type, /^text\/html/, at);
            assert.match(page.body, new RegExp(`<html lang="${locale}"`), at);
            // One main heading, the page in <main id="main">, and the skip link
            // to it is the first link on the page.
            assert.equal([...page.body.matchAll(/<h1[\s>]/g)].length, 1, `${at}: one h1`);
            assert.match(page.body, /<main id="main"/, at);
            const firstLink =
                /<a\b[^>]*>/.exec(page.body.slice(page.body.indexOf("<body")))?.[0] ?? "";
            assert.match(firstLink, /href="#main"/, `${at}: skip link first`);
        }
});

test("every page names itself and its twin: canonical, hreflang, og:locale", async () => {
    for (const { locale, prefix } of LANGUAGES)
        for (const path of PAGE_PATHS) {
            const at = inLanguage(prefix, path);
            const { body } = await fetchPage(at);
            assert.ok(
                body.includes(`<link rel="canonical" href="${absolute(at)}"/>`),
                `${at}: canonical`
            );
            for (const [lang, href] of [
                ["en", path],
                ["zh-CN", inLanguage("/zh-CN", path)],
                ["x-default", path],
            ])
                assert.ok(
                    body.includes(
                        `<link rel="alternate" hrefLang="${lang}" href="${absolute(href)}"/>`
                    ),
                    `${at}: hreflang ${lang}`
                );
            assert.ok(
                body.includes(
                    `<meta property="og:locale" content="${locale === "en" ? "en_US" : "zh_CN"}"/>`
                ),
                `${at}: og:locale`
            );
            assert.match(
                body,
                /<title>[^<]+ \| Launchstack<\/title>|<title>[^<]*Launchstack[^<]*<\/title>/,
                at
            );
        }
});

test("the language switch leads to the same page in the other language", async () => {
    for (const { prefix } of LANGUAGES)
        for (const path of PAGE_PATHS) {
            const at = inLanguage(prefix, path);
            const { body } = await fetchPage(at);
            const twin = twinOf(prefix, path);
            const other = prefix ? "en" : "zh-CN";
            assert.ok(
                body.includes(`href="${twin}" hrefLang="${other}"`),
                `${at}: switch to ${twin}`
            );
        }
});

test("account CTAs keep the configured app origin, in both languages", async () => {
    for (const { prefix } of LANGUAGES) {
        const { body } = await fetchPage(inLanguage(prefix, "/"));
        assert.ok(body.includes(`href="${appOrigin}/signup"`), prefix || "en");
        assert.ok(body.includes(`href="${appOrigin}/signin"`), prefix || "en");
        assert.ok(!body.includes('href="/signup"'));
        assert.ok(!body.includes('href="/signin"'));
    }
});

test("the header reaches every part of the site, and the Product menu every app", async () => {
    for (const { prefix } of LANGUAGES) {
        const { body } = await fetchPage(inLanguage(prefix, "/pricing"));
        const header = body.slice(body.indexOf("<header"), body.indexOf("</header>"));
        for (const path of ["/", "/pricing", "/deployment", "/whats-new", "/jobs", "/contact"])
            assert.ok(
                header.includes(`href="${inLanguage(prefix, path)}"`),
                `${prefix} header: ${path}`
            );
        for (const slug of APP_SLUGS)
            assert.ok(
                header.includes(`href="${inLanguage(prefix, `/apps/${slug}`)}"`),
                `${prefix} menu: ${slug}`
            );
        assert.match(header, /aria-controls="site-menu"/);
        // The page is marked in the header.
        assert.match(header, /aria-current="page"[^>]*>|href="[^"]*\/pricing" aria-current="page"/);
    }
});

test("every link inside the site leads to a page that exists", async () => {
    const known = new Set(ALL_PAGES);
    const files =
        /^\/(_next\/|brands\/|icons?\.svg$|favicon\.ico$|logo-512\.png$|(zh-CN\/)?search\.json$)/;
    const checked = new Set();
    for (const page of [...ALL_PAGES, "/no-such-page", "/zh-CN/no-such-page"]) {
        const { body } = await fetchPage(page);
        for (const [, href] of body.matchAll(/href="(\/[^"#?]*)(?:[#?][^"]*)?"/g)) {
            if (files.test(href)) continue;
            assert.ok(known.has(href), `${page} links to ${href}, which is not a page`);
            checked.add(href);
        }
    }
    // Every page is reachable from some page.
    for (const page of ALL_PAGES) assert.ok(checked.has(page), `nothing links to ${page}`);
});

test("Chinese pages read in Chinese", async () => {
    for (const path of ["/", "/apps/extract", "/jobs/contracts", "/pricing", "/deployment"]) {
        const at = inLanguage("/zh-CN", path);
        const { body } = await fetchPage(at);
        const header = body.slice(body.indexOf("<header"), body.indexOf("</header>"));
        for (const word of ["产品", "价格", "文档", "登录", "免费开始"])
            assert.ok(header.includes(word), `${at}: ${word}`);
        assert.ok(body.includes("跳到正文"), `${at}: skip link`);
    }
});

// ── The deployment guide ─────────────────────────────────────────────────

test("deployment sections render directly, with current commands and working fragment targets", async () => {
    for (const { prefix } of LANGUAGES) {
        const headings = new Set();
        for (const section of GUIDE_SECTIONS) {
            const at = inLanguage(prefix, guidePath(section));
            const { status, body: page } = await fetchPage(at);
            assert.equal(status, 200, at);
            assert.equal([...page.matchAll(/<h1[\s>]/g)].length, 1, at);
            assert.match(page, /id="guide-content"/);
            assert.doesNotMatch(page, /@launchstack\/core/);
            const ids = new Set([...page.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
            for (const fragment of page.matchAll(/href="#([^"]+)"/g))
                assert.ok(ids.has(fragment[1]), `${at}: ${fragment[1]}`);
            // The guide's body is English in both languages.
            if (section === "local-dev")
                assert.match(page, /pnpm --filter @launchstack\/web db:migrate/);
            if (section === "connections") assert.match(page, /GMAIL_CONNECTOR_ENABLED=true/);
            if (section === "connections") assert.match(page, /OUTLOOK_CONNECTOR_ENABLED=true/);
            if (section === "production") assert.match(page, /docker-compose\.prod\.yml/);

            // Each section is a page of its own: its heading, title and canonical URL.
            headings.add(/<h1>([^<]+)<\/h1>/.exec(page)?.[1]);
            const title = decode(/<title>([^<]*)<\/title>/.exec(page)?.[1] ?? "");
            if (!prefix) {
                if (section === "main") assert.match(title, /^Deployment Guide — /);
                else assert.match(title, / — Deployment Guide \| Launchstack$/, section);
            } else if (section === "main") assert.match(title, /^部署指南 — /);
            else assert.match(title, / — 部署指南 \| Launchstack$/, section);
        }
        assert.equal(headings.size, GUIDE_SECTIONS.length, "every section has its own heading");
    }
});

test("guide navigation links to the section pages, never to the old query string", async () => {
    for (const { prefix } of LANGUAGES)
        for (const section of GUIDE_SECTIONS) {
            const at = inLanguage(prefix, guidePath(section));
            const { body } = await fetchPage(at);
            assert.doesNotMatch(body, /href="(\/zh-CN)?\/deployment\?section=/, at);
            // The rail lists every section and marks this page as the current one.
            for (const other of GUIDE_SECTIONS) {
                const href = inLanguage(prefix, guidePath(other));
                assert.ok(body.includes(`href="${href}"`), `${at} links to ${href}`);
            }
            const current = /<a[^>]*aria-current="page"[^>]*>/.exec(body)?.[0] ?? "";
            assert.ok(current.includes(`href="${at}"`), `${at}: ${current}`);
        }
});

// The site is static, so nothing on the server reads `?section=` any more. The
// page served for an old link carries an inline script that sends the browser
// to the section's own page before anything is painted. This runs that script,
// exactly as served, for every old link, then fetches the page it leads to.
test("legacy deployment URLs lead to the replacement guide's page", async () => {
    const forwardScript = async url => {
        const response = await fetch(url);
        assert.equal(response.status, 200, url.href);
        const script = /<script id="legacy-section-forward">([\s\S]*?)<\/script>/.exec(
            await response.text()
        )?.[1];
        assert.ok(script, `${url.href}: no forward script`);
        return script;
    };
    const heading = async path => /<h1>([^<]+)<\/h1>/.exec((await fetchPage(path)).body)?.[1];

    for (const [section, expected] of [
        ["vercel-blob", "Files &amp; object storage"],
        ["inngest", "Workers &amp; scheduled jobs"],
        ["ocr-azure", "Documents, audio &amp; editing"],
        ["voice", "Documents, audio &amp; editing"],
    ]) {
        const url = new URL(`/deployment?section=${section}`, origin);
        const { calls } = runForwardScript(await forwardScript(url), url.href);
        assert.equal(calls.length, 1, section);
        const landed = await fetchPage(calls[0][1]);
        assert.equal(landed.status, 200);
        assert.ok(landed.body.includes(`<h1>${expected}</h1>`), section);
    }

    for (const { prefix } of LANGUAGES) {
        // Every retired id: replaced, not pushed, with the front page hidden on the way.
        for (const [legacy, current] of Object.entries(LEGACY_SECTIONS)) {
            const url = new URL(`${prefix}/deployment?section=${legacy}`, origin);
            const { calls, hidden } = runForwardScript(await forwardScript(url), url.href);
            const target = inLanguage(prefix, guidePath(current));
            assert.deepEqual(calls, [["replace", target]], legacy);
            assert.ok(hidden, `${legacy}: the front page must not show on the way`);
            const landed = await fetchPage(target);
            assert.equal(landed.status, 200, legacy);
            assert.notEqual(
                await heading(target),
                await heading(inLanguage(prefix, "/deployment")),
                legacy
            );
        }

        // The old shape of every current section. The first one is already on
        // its page, so only the address is corrected.
        for (const section of GUIDE_SECTIONS) {
            const url = new URL(`${prefix}/deployment?section=${section}`, origin);
            const { calls } = runForwardScript(await forwardScript(url), url.href);
            const how = section === "main" ? "replaceState" : "replace";
            assert.deepEqual(calls, [[how, inLanguage(prefix, guidePath(section))]], section);
        }

        // Unknown ids stay on the guide's front page; other parameters and the
        // fragment ride along; a link with no `section` is left alone.
        const front = new URL(`${prefix}/deployment`, origin);
        const script = await forwardScript(front);
        const at = (search, hash = "") =>
            runForwardScript(script, `${front.href}${search}${hash}`).calls;
        assert.deepEqual(at("?section=no-such-section"), [
            ["replaceState", `${prefix}/deployment`],
        ]);
        assert.deepEqual(at("?section=__proto__"), [["replaceState", `${prefix}/deployment`]]);
        assert.deepEqual(at("?section="), [["replaceState", `${prefix}/deployment`]]);
        assert.deepEqual(at("?section=storage&utm_source=docs", "#step-2"), [
            ["replace", `${prefix}/deployment/storage?utm_source=docs#step-2`],
        ]);
        assert.deepEqual(at(""), []);
        assert.deepEqual(at("?utm_source=docs"), []);

        // Only the front page carries the script: a section page is never asked
        // to forward anything.
        assert.doesNotMatch(
            (await fetchPage(inLanguage(prefix, "/deployment/storage"))).body,
            /legacy-section-forward/
        );
    }
});

// ── Files of the export ──────────────────────────────────────────────────

test("every route is served as a page or file of its own", async () => {
    const routes = [
        ...ALL_PAGES.map(path => [path, /^text\/html/]),
        ["/robots.txt", /^text\/plain/],
        ["/sitemap.xml", /^(application|text)\/xml/],
        ["/search.json", /^application\/json/],
        ["/zh-CN/search.json", /^application\/json/],
        ["/icons.svg", /^image\/svg\+xml/],
        ["/icon.svg", /^image\/svg\+xml/],
        ["/favicon.ico", /^image\/(x-icon|vnd\.microsoft\.icon)/],
        ["/logo-512.png", /^image\/png/],
        ["/opengraph-image", /^image\/png/],
        ["/pricing/opengraph-image", /^image\/png/],
        ["/deployment/opengraph-image", /^image\/png/],
    ];
    assert.equal(new Set(routes.map(([path]) => path)).size, ALL_PAGES.length + 11);
    for (const [path, type] of routes) {
        const response = await fetch(new URL(path, origin), { redirect: "manual" });
        assert.equal(response.status, 200, path);
        assert.match(response.headers.get("content-type") ?? "", type, path);
        assert.ok((await response.arrayBuffer()).byteLength > 0, path);
    }
});

test("social previews render as real 1200 by 630 PNGs, one card each for home, pricing and the guide", async () => {
    const cards = new Set();
    for (const path of ALL_PAGES) {
        const { body } = await fetchPage(path);
        const og = /<meta property="og:image" content="([^"]+)"\/>/.exec(body)?.[1];
        const twitter = /<meta name="twitter:image" content="([^"]+)"\/>/.exec(body)?.[1];
        assert.ok(og, `${path}: no og:image`);
        assert.equal(twitter, og, path);
        assert.ok(og.startsWith(`${siteOrigin}/`), `${path}: ${og}`);
        cards.add(og.slice(siteOrigin.length));
    }
    assert.deepEqual([...cards].sort(), [
        "/deployment/opengraph-image",
        "/opengraph-image",
        "/pricing/opengraph-image",
    ]);
    for (const card of cards) {
        const response = await fetch(new URL(card, origin));
        assert.equal(response.status, 200, card);
        assert.match(response.headers.get("content-type") ?? "", /^image\/png/, card);
        assertPng1200x630(new Uint8Array(await response.arrayBuffer()), card);
    }
});

test("the sitemap lists every page of both languages once, each with its twin, and robots.txt points at it", async () => {
    const sitemap = await (await fetch(new URL("/sitemap.xml", origin))).text();
    const urls = [...sitemap.matchAll(/<url>([\s\S]*?)<\/url>/g)].map(match => match[1]);
    const listed = urls.map(url => /<loc>([^<]+)<\/loc>/.exec(url)?.[1]);
    assert.deepEqual([...listed].sort(), ALL_PAGES.map(absolute).sort());
    for (const url of urls) {
        const loc = /<loc>([^<]+)<\/loc>/.exec(url)?.[1] ?? "";
        const path = loc.slice(siteOrigin.length) || "/";
        const english = path.startsWith("/zh-CN") ? path.slice("/zh-CN".length) || "/" : path;
        for (const [lang, href] of [
            ["en", english],
            ["zh-CN", inLanguage("/zh-CN", english)],
            ["x-default", english],
        ])
            assert.ok(
                url.includes(`hreflang="${lang}" href="${absolute(href)}"`),
                `${loc}: ${lang} alternate`
            );
    }
    const robots = await (await fetch(new URL("/robots.txt", origin))).text();
    assert.match(robots, /^User-Agent: \*$/im);
    assert.match(robots, /^Allow: \/$/m);
    assert.ok(robots.includes(`Sitemap: ${siteOrigin}/sitemap.xml`));
});

test("search has an index in each language: every page, app, job and guide section", async () => {
    for (const { prefix } of LANGUAGES) {
        const response = await fetch(new URL(`${prefix}/search.json`, origin));
        assert.equal(response.status, 200, prefix);
        const index = await response.json();
        const hrefs = new Set(index.items.map(item => item.href).filter(Boolean));
        for (const slug of APP_SLUGS)
            assert.ok(hrefs.has(inLanguage(prefix, `/apps/${slug}`)), slug);
        for (const id of JOB_IDS) assert.ok(hrefs.has(inLanguage(prefix, `/jobs/${id}`)), id);
        for (const section of GUIDE_SECTIONS)
            assert.ok(hrefs.has(inLanguage(prefix, guidePath(section))), section);
        for (const href of hrefs) assert.ok(ALL_PAGES.includes(href), `${prefix} search: ${href}`);
        for (const item of index.items) {
            assert.ok(item.label && item.group && item.icon, JSON.stringify(item));
            assert.match(index.icons[item.icon] ?? "", /^<svg/, item.icon);
        }
    }
});

test("a trailing slash redirects to the bare path", async () => {
    for (const [from, to] of [
        ["/pricing/", "/pricing"],
        ["/deployment/", "/deployment"],
        ["/deployment/storage/", "/deployment/storage"],
        ["/deployment/?section=storage", "/deployment?section=storage"],
        ["/zh-CN/", "/zh-CN"],
        ["/zh-CN/pricing/", "/zh-CN/pricing"],
        ["/apps/extract/", "/apps/extract"],
    ]) {
        const response = await fetch(new URL(from, origin), { redirect: "manual" });
        assert.equal(response.status, 308, from);
        assert.equal(response.headers.get("location"), to, from);
    }
    // Followed, the redirect ends on the page itself.
    const followed = await fetch(new URL("/pricing/", origin));
    assert.equal(followed.status, 200);
    assert.equal(new URL(followed.url).pathname, "/pricing");
    // Never to another host, however the path is spelled: a browser reads
    // `//host`, `/\host` and `/<tab>/host` in a Location as another origin.
    for (const path of ["//example.com/", "/%5Cexample.com/", "/%09/example.com/"]) {
        const response = await fetch(`${origin}${path}`, { redirect: "manual" });
        const location = response.headers.get("location");
        if (location !== null)
            assert.equal(new URL(location, origin).origin, new URL(origin).origin, path);
    }
});

test("an unknown path gets the 404 page of its language, with status 404", async () => {
    const english = await fetch(new URL("/no-such-page", origin));
    assert.equal(english.status, 404);
    assert.match(english.headers.get("content-type") ?? "", /^text\/html/);
    const body = await english.text();
    assert.match(body, /<html lang="en"/);
    assert.match(body, /This page could not be found/);
    assert.match(body, /<meta name="robots" content="noindex"\/>/);
    for (const path of [
        "/deployment/no-such-section",
        // The front page is /deployment, not a section of itself.
        "/deployment/main",
        "/pricing/no-such-page",
        "/apps/no-such-app",
        "/jobs/no-such-job",
        "/_next/static/no-such-chunk.js",
        // The 404 page is an answer, not a page.
        "/404",
        "/404.html",
    ]) {
        const response = await fetch(new URL(path, origin), { redirect: "manual" });
        assert.equal(response.status, 404, path);
        assert.equal(await response.text(), body, path);
    }

    const chinese = await fetch(new URL("/zh-CN/no-such-page", origin));
    assert.equal(chinese.status, 404);
    assert.match(chinese.headers.get("content-type") ?? "", /^text\/html/);
    const zh = await chinese.text();
    assert.match(zh, /<html lang="zh-CN"/);
    assert.match(zh, /找不到页面/);
    assert.match(zh, /<meta name="robots" content="noindex"\/>/);
    for (const path of [
        "/zh-CN/apps/no-such-app",
        "/zh-CN/deployment/main",
        "/zh-CN/jobs/no-such-job/deeper",
        // The Chinese 404 is an answer, not a page, too.
        "/zh-CN/not-found",
        "/zh-CN/not-found.html",
    ]) {
        const response = await fetch(new URL(path, origin), { redirect: "manual" });
        assert.equal(response.status, 404, path);
        assert.equal(await response.text(), zh, path);
    }
});

test("pages are revalidated and hashed build files are cached for good", async () => {
    for (const path of [
        "/",
        "/pricing",
        "/zh-CN/apps/extract",
        "/deployment/storage",
        "/opengraph-image",
        "/robots.txt",
        "/search.json",
    ]) {
        const response = await fetch(new URL(path, origin));
        assert.equal(
            response.headers.get("cache-control"),
            "public, max-age=0, must-revalidate",
            path
        );
    }
    const { body } = await fetchPage("/");
    const assets = [...new Set([...body.matchAll(/"(\/_next\/static\/[^"\\]+)"/g)].map(m => m[1]))];
    assert.ok(assets.some(asset => asset.endsWith(".js")));
    assert.ok(assets.some(asset => asset.endsWith(".css")));
    assert.ok(assets.some(asset => asset.endsWith(".woff2")));
    for (const asset of assets) {
        const response = await fetch(new URL(asset, origin));
        assert.equal(response.status, 200, asset);
        assert.equal(
            response.headers.get("cache-control"),
            "public, max-age=31536000, immutable",
            asset
        );
    }
    // The icon sprite: pages ask for it by an address with its hash, cached for
    // good; the bare address is revalidated like any page.
    const sprite = /<use href="(\/icons\.svg\?v=[0-9a-f]+)#i-[a-z0-9-]+"/.exec(body)?.[1];
    assert.ok(sprite, "pages draw icons from the sprite");
    const hashed = await fetch(new URL(sprite, origin));
    assert.equal(hashed.status, 200);
    assert.equal(hashed.headers.get("cache-control"), "public, max-age=31536000, immutable");
    const svg = await hashed.text();
    for (const [, id] of body.matchAll(/<use href="\/icons\.svg\?v=[0-9a-f]+#(i-[a-z0-9-]+)"/g))
        assert.ok(svg.includes(`<symbol id="${id}"`), id);
    const bare = await fetch(new URL("/icons.svg", origin));
    assert.equal(bare.headers.get("cache-control"), "public, max-age=0, must-revalidate");
});

test("no page loads a sample with it: samples are fetched when they come into view", async () => {
    for (const path of ALL_PAGES) {
        const { body } = await fetchPage(path);
        assert.doesNotMatch(body, /\/_next\/static\/chunks\/sample-/, path);
    }
    // The Extract page has its sample slot, waiting to load.
    for (const { prefix } of LANGUAGES) {
        const { body } = await fetchPage(inLanguage(prefix, "/apps/extract"));
        assert.match(body, /data-sample="extract"/, prefix || "en");
    }
});

test("nothing served asks for the Vercel analytics script", async () => {
    const scripts = new Set();
    for (const path of [...ALL_PAGES, "/no-such-page", "/zh-CN/no-such-page"]) {
        const { body } = await fetchPage(path);
        assert.doesNotMatch(body, /_vercel|vercel-scripts|vercel-insights/, path);
        for (const [, src] of body.matchAll(/"(\/_next\/static\/[^"\\]+\.js)"/g)) scripts.add(src);
    }
    assert.ok(scripts.size > 5);
    for (const src of scripts) {
        const code = await (await fetch(new URL(src, origin))).text();
        assert.doesNotMatch(code, /_vercel|vercel-scripts|vercel-insights/, src);
    }
});

// The build output itself. It sits beside this file unless the tests are
// pointed at a build served from somewhere else.
const outDir = nodePath.resolve(nodePath.dirname(fileURLToPath(import.meta.url)), "../out");
const noLocalBuild =
    !existsSync(outDir) && process.env.LANDING_TEST_URL
        ? "no local out/ to inspect for a remote origin"
        : false;

test(
    "the export is static files only: no server bundle, no Vercel reference",
    { skip: noLocalBuild },
    () => {
        assert.ok(existsSync(nodePath.join(outDir, "index.html")), `no export at ${outDir}`);
        const files = readdirSync(outDir, { recursive: true, withFileTypes: true })
            .filter(entry => entry.isFile())
            .map(entry =>
                nodePath
                    .relative(outDir, nodePath.join(entry.parentPath ?? entry.path, entry.name))
                    .replaceAll("\\", "/")
            );
        assert.ok(files.length > 50);
        for (const file of files) {
            // Scripts exist only as browser chunks: nothing here is meant for Node,
            // and none of what a Next server reads at start-up came along.
            if (/\.(js|mjs|cjs)$/.test(file)) assert.match(file, /^_next\/static\//, file);
            assert.doesNotMatch(
                file,
                /(^|\/)node_modules\/|\.nft\.json$|(^|\/)package\.json$/,
                file
            );
            assert.doesNotMatch(file, /(^|\/)[a-z-]+-manifest\.json$|required-server-files/, file);
            if (/\.(html|txt|js|css|json|xml)$/.test(file))
                assert.doesNotMatch(
                    readFileSync(nodePath.join(outDir, file), "utf8"),
                    /_vercel|vercel-scripts|vercel-insights/,
                    file
                );
        }
        // One HTML file per page, at the path the static servers map its URL to.
        for (const path of ALL_PAGES) {
            const file = path === "/" ? "index.html" : `${path.slice(1)}.html`;
            assert.ok(files.includes(file), file);
        }
        assert.ok(files.includes("404.html"));
        assert.ok(files.includes("zh-CN/not-found.html"));
        // The client-navigation payloads are pruned (scripts/prune-export.mjs):
        // the site links with plain <a>, so nothing asks for them.
        assert.deepEqual(
            files.filter(file => file.endsWith(".txt")),
            ["robots.txt"]
        );
    }
);
