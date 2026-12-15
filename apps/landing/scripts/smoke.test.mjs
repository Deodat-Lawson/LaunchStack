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

const origin = process.env.LANDING_TEST_URL ?? "http://127.0.0.1:3011";
const siteOrigin = process.env.NEXT_PUBLIC_SITE_URL ?? "https://launchstack.app";
const home = await fetch(new URL("/", origin));
const html = await home.text();

const PAGES = ["/", "/pricing", "/contact", "/privacy", "/terms", ...GUIDE_SECTIONS.map(guidePath)];

const pages = new Map();
/** The status and HTML served for a path, fetched once. */
async function fetchPage(pathname) {
    if (!pages.has(pathname)) {
        const response = await fetch(new URL(pathname, origin));
        pages.set(pathname, { status: response.status, body: await response.text() });
    }
    return pages.get(pathname);
}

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

test("homepage serves the startup OS with one semantic main heading", () => {
    assert.equal(home.status, 200);
    assert.match(html, /The Open-Source Startup Operating System/);
    assert.equal([...html.matchAll(/<h1[\s>]/g)].length, 1);
    assert.match(html, /<main id="main"/);
    assert.match(html, /href="#main"[^>]*>Skip to content/);
    assert.match(html, /Sample workspace/);
});

test("structured FAQ questions and answers match the actual page", () => {
    const blocks = [
        ...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g),
    ].map(m => JSON.parse(m[1]));
    const faq = blocks.find(item => item["@type"] === "FAQPage");
    assert.ok(faq);
    assert.equal(faq.mainEntity.length, 5);
    const decode = text =>
        text.replaceAll("&amp;", "&").replaceAll("&#x27;", "'").replaceAll("&quot;", '"');
    for (const item of faq.mainEntity) {
        assert.ok(decode(html).includes(item.name), item.name);
        assert.ok(decode(html).includes(item.acceptedAnswer.text), item.name);
    }
    const organization = blocks.find(item => item["@type"] === "Organization");
    assert.ok(organization.logo.endsWith("/logo-512.png"));
});

test("every homepage fragment link has a target", () => {
    const ids = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]));
    for (const match of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.has(match[1]), match[1]);
});

test("account CTAs keep the configured app origin", () => {
    const appOrigin = process.env.NEXT_PUBLIC_APP_URL ?? "https://app.launchstack.app";
    assert.ok(html.includes(`href="${appOrigin}/signup"`));
    assert.ok(html.includes(`href="${appOrigin}/signin"`));
    assert.ok(!html.includes('href="/signup"'));
});

test("brand images are local, valid SVG files", async () => {
    const images = [...new Set([...html.matchAll(/<img[^>]+src="([^"]+)"/g)].map(m => m[1]))];
    assert.equal(images.length, 4);
    await Promise.all(
        images.map(async path => {
            assert.ok(path.startsWith("/brands/"), path);
            const response = await fetch(new URL(path, origin));
            assert.equal(response.status, 200, path);
            assert.match(response.headers.get("content-type"), /image\/svg\+xml/);
            const svg = await response.text();
            assert.match(svg, /<svg/);
            assert.match(svg, /viewBox=/);
            assert.doesNotMatch(svg, /<script/);
        })
    );
});

test("navigation destinations and discoverability routes respond", async () => {
    await Promise.all(
        [
            "/pricing",
            "/contact",
            "/deployment",
            "/robots.txt",
            "/sitemap.xml",
            "/icon.svg",
            "/logo-512.png",
        ].map(async path => {
            const response = await fetch(new URL(path, origin));
            assert.equal(response.status, 200, path);
        })
    );
});

test("social preview renders as an actual PNG", async () => {
    const response = await fetch(new URL("/opengraph-image", origin));
    assert.equal(response.status, 200);
    assert.match(response.headers.get("content-type"), /image\/png/);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(bytes.buffer);
    assert.equal(view.getUint32(16), 1200);
    assert.equal(view.getUint32(20), 630);
});

test("deployment sections render directly, with current commands and working fragment targets", async () => {
    const headings = new Set();
    for (const section of GUIDE_SECTIONS) {
        const response = await fetch(new URL(guidePath(section), origin));
        assert.equal(response.status, 200, section);
        const page = await response.text();
        assert.equal([...page.matchAll(/<h1[\s>]/g)].length, 1, section);
        assert.match(page, /id="guide-content"/);
        assert.doesNotMatch(page, /@launchstack\/core/);
        const ids = new Set([...page.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]));
        for (const fragment of page.matchAll(/href="#([^"]+)"/g))
            assert.ok(ids.has(fragment[1]), `${section}: ${fragment[1]}`);
        if (section === "local-dev")
            assert.match(page, /pnpm --filter @launchstack\/web db:migrate/);
        if (section === "connections") assert.match(page, /GMAIL_CONNECTOR_ENABLED=true/);
        if (section === "connections") assert.match(page, /OUTLOOK_CONNECTOR_ENABLED=true/);
        if (section === "production") assert.match(page, /docker-compose\.prod\.yml/);

        // Each section is a page of its own: its heading, title and canonical URL.
        headings.add(/<h1>([^<]+)<\/h1>/.exec(page)?.[1]);
        assert.ok(
            page.includes(`<link rel="canonical" href="${siteOrigin}${guidePath(section)}"/>`),
            `${section}: canonical`
        );
        const title = /<title>([^<]*)<\/title>/.exec(page)?.[1] ?? "";
        if (section === "main") assert.match(title, /^Deployment Guide — /);
        else assert.match(title, / — Deployment Guide \| Launchstack$/, section);
    }
    assert.equal(headings.size, GUIDE_SECTIONS.length, "every section has its own heading");
});

test("guide navigation links to the section pages, never to the old query string", async () => {
    for (const section of GUIDE_SECTIONS) {
        const { body } = await fetchPage(guidePath(section));
        assert.doesNotMatch(body, /href="\/deployment\?section=/, section);
        // The rail lists every section and marks this page as the current one.
        for (const other of GUIDE_SECTIONS)
            assert.ok(body.includes(`href="${guidePath(other)}"`), `${section} links to ${other}`);
        const current = /<a[^>]*aria-current="page"[^>]*>/.exec(body)?.[0] ?? "";
        assert.ok(current.includes(`href="${guidePath(section)}"`), `${section}: ${current}`);
        // Every in-site link on the page leads to a page that exists.
        for (const [, href] of body.matchAll(/href="(\/[^"#?]*)(?:[#?][^"]*)?"/g)) {
            if (href.startsWith("/_next/") || /\.[a-z0-9]+$/.test(href)) continue;
            assert.ok(PAGES.includes(href), `${section}: ${href} is not a page`);
        }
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
    const heading = async section =>
        /<h1>([^<]+)<\/h1>/.exec((await fetchPage(guidePath(section))).body)?.[1];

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

    // Every retired id: replaced, not pushed, with the front page hidden on the way.
    for (const [legacy, current] of Object.entries(LEGACY_SECTIONS)) {
        const url = new URL(`/deployment?section=${legacy}`, origin);
        const { calls, hidden } = runForwardScript(await forwardScript(url), url.href);
        assert.deepEqual(calls, [["replace", guidePath(current)]], legacy);
        assert.ok(hidden, `${legacy}: the front page must not show on the way`);
        const landed = await fetchPage(guidePath(current));
        assert.equal(landed.status, 200, legacy);
        assert.ok(landed.body.includes(`<h1>${await heading(current)}</h1>`), legacy);
        assert.notEqual(await heading(current), await heading("main"), legacy);
    }

    // The old shape of every current section. The first one is already on its
    // page, so only the address is corrected.
    for (const section of GUIDE_SECTIONS) {
        const url = new URL(`/deployment?section=${section}`, origin);
        const { calls } = runForwardScript(await forwardScript(url), url.href);
        const how = section === "main" ? "replaceState" : "replace";
        assert.deepEqual(calls, [[how, guidePath(section)]], section);
    }

    // Unknown ids stay on the guide's front page; other parameters and the
    // fragment ride along; a link with no `section` is left alone.
    const front = new URL("/deployment", origin);
    const script = await forwardScript(front);
    const at = (search, hash = "") =>
        runForwardScript(script, `${front.href}${search}${hash}`).calls;
    assert.deepEqual(at("?section=no-such-section"), [["replaceState", "/deployment"]]);
    assert.deepEqual(at("?section=__proto__"), [["replaceState", "/deployment"]]);
    assert.deepEqual(at("?section="), [["replaceState", "/deployment"]]);
    assert.deepEqual(at("?section=storage&utm_source=docs", "#step-2"), [
        ["replace", "/deployment/storage?utm_source=docs#step-2"],
    ]);
    assert.deepEqual(at(""), []);
    assert.deepEqual(at("?utm_source=docs"), []);

    // Only the front page carries the script: a section page is never asked
    // to forward anything.
    assert.doesNotMatch((await fetchPage("/deployment/storage")).body, /legacy-section-forward/);
});

test("deployment social preview is a real 1200 by 630 PNG", async () => {
    const response = await fetch(new URL("/deployment/opengraph-image", origin));
    assert.equal(response.status, 200);
    const bytes = new Uint8Array(await response.arrayBuffer());
    assert.deepEqual([...bytes.slice(0, 8)], [137, 80, 78, 71, 13, 10, 26, 10]);
    const view = new DataView(bytes.buffer);
    assert.equal(view.getUint32(16), 1200);
    assert.equal(view.getUint32(20), 630);
});

// ── The static export ────────────────────────────────────────────────────

test("every route is served as a page or file of its own", async () => {
    const routes = [
        ...PAGES.map(path => [path, /^text\/html/]),
        ["/robots.txt", /^text\/plain/],
        ["/sitemap.xml", /^(application|text)\/xml/],
        ["/icon.svg", /^image\/svg\+xml/],
        ["/favicon.ico", /^image\/(x-icon|vnd\.microsoft\.icon)/],
        ["/logo-512.png", /^image\/png/],
        ["/opengraph-image", /^image\/png/],
        ["/pricing/opengraph-image", /^image\/png/],
        ["/deployment/opengraph-image", /^image\/png/],
    ];
    assert.equal(new Set(routes.map(([path]) => path)).size, 5 + 13 + 8);
    for (const [path, type] of routes) {
        const response = await fetch(new URL(path, origin), { redirect: "manual" });
        assert.equal(response.status, 200, path);
        assert.match(response.headers.get("content-type") ?? "", type, path);
        assert.ok((await response.arrayBuffer()).byteLength > 0, path);
    }
});

test("the sitemap and robots.txt list this site's pages, each once", async () => {
    const sitemap = await (await fetch(new URL("/sitemap.xml", origin))).text();
    const listed = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1]);
    const expected = PAGES.map(path => (path === "/" ? siteOrigin : `${siteOrigin}${path}`));
    assert.deepEqual([...listed].sort(), [...expected].sort());
    const robots = await (await fetch(new URL("/robots.txt", origin))).text();
    assert.match(robots, /^User-Agent: \*$/im);
    assert.match(robots, /^Allow: \/$/m);
    assert.ok(robots.includes(`Sitemap: ${siteOrigin}/sitemap.xml`));
});

test("a trailing slash redirects to the bare path", async () => {
    for (const [from, to] of [
        ["/pricing/", "/pricing"],
        ["/deployment/", "/deployment"],
        ["/deployment/storage/", "/deployment/storage"],
        ["/deployment/?section=storage", "/deployment?section=storage"],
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

test("an unknown path gets the 404 page with status 404", async () => {
    const notFound = await fetch(new URL("/no-such-page", origin));
    assert.equal(notFound.status, 404);
    assert.match(notFound.headers.get("content-type") ?? "", /^text\/html/);
    const body = await notFound.text();
    assert.match(body, /This page could not be found/);
    assert.match(body, /<meta name="robots" content="noindex"\/>/);
    for (const path of [
        "/deployment/no-such-section",
        // The front page is /deployment, not a section of itself.
        "/deployment/main",
        "/pricing/no-such-page",
        "/_next/static/no-such-chunk.js",
        // The 404 page is an answer, not a page.
        "/404",
        "/404.html",
    ]) {
        const response = await fetch(new URL(path, origin), { redirect: "manual" });
        assert.equal(response.status, 404, path);
        assert.equal(await response.text(), body, path);
    }
});

test("pages are revalidated and hashed build files are cached for good", async () => {
    for (const path of [
        "/",
        "/pricing",
        "/deployment/storage",
        "/opengraph-image",
        "/robots.txt",
    ]) {
        const response = await fetch(new URL(path, origin));
        assert.equal(
            response.headers.get("cache-control"),
            "public, max-age=0, must-revalidate",
            path
        );
    }
    const assets = [...new Set([...html.matchAll(/"(\/_next\/static\/[^"\\]+)"/g)].map(m => m[1]))];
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
});

test("every page's social card URL resolves to a real 1200 by 630 PNG", async () => {
    const cards = new Set();
    for (const path of PAGES) {
        const { body } = await fetchPage(path);
        const og = /<meta property="og:image" content="([^"]+)"\/>/.exec(body)?.[1];
        const twitter = /<meta name="twitter:image" content="([^"]+)"\/>/.exec(body)?.[1];
        assert.ok(og, `${path}: no og:image`);
        assert.equal(twitter, og, path);
        assert.ok(og.startsWith(`${siteOrigin}/`), `${path}: ${og}`);
        cards.add(og.slice(siteOrigin.length));
    }
    // Home, pricing and the guide each have their own card.
    assert.equal(cards.size, 3);
    for (const card of cards) {
        const response = await fetch(new URL(card, origin));
        assert.equal(response.status, 200, card);
        assert.match(response.headers.get("content-type") ?? "", /^image\/png/, card);
        assertPng1200x630(new Uint8Array(await response.arrayBuffer()), card);
    }
});

test("client-side navigation has a payload for every page", async () => {
    // The router fetches <route>.txt instead of the HTML when a link is
    // followed inside the site; without it every click is a full page load.
    for (const path of PAGES) {
        const payload = path === "/" ? "/index.txt" : `${path}.txt`;
        const response = await fetch(new URL(payload, origin));
        assert.equal(response.status, 200, payload);
        assert.match(response.headers.get("content-type") ?? "", /^text\/plain/, payload);
    }
});

test("nothing served asks for the Vercel analytics script", async () => {
    const scripts = new Set();
    for (const path of [...PAGES, "/no-such-page"]) {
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
        for (const path of PAGES) {
            const file = path === "/" ? "index.html" : `${path.slice(1)}.html`;
            assert.ok(files.includes(file), file);
        }
        assert.ok(files.includes("404.html"));
    }
);
