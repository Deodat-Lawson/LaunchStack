/**
 * The site's structure: addresses in both languages, the link helpers, a
 * job's stops in the address, and the shared catalogue keys every page
 * relies on (BUILD.md, "Shared keys"), checked against the content model so
 * a key both languages lack is caught too.
 *
 *   pnpm --filter @launchstack/landing test:unit
 */
import assert from "node:assert/strict";
import test from "node:test";

import {
    languageAlternates,
    LOCALES,
    localePath,
    otherLocale,
    splitLocale,
} from "../src/i18n/locales";
import { loadMessages, type MessageTree } from "../src/i18n/messages";
import { APPS, GROUPS, GUIDE_GROUPS, GUIDE_SECTIONS, JOBS } from "../src/site/content/model";
import { GUIDES, guideHref } from "../src/site/guide/content";
import { appFromSlug, appPath, guidePath, jobPath, stopHash } from "../src/site/link";
import { hashForStop, stopFromHash } from "../src/site/sample/stops";
import { APP_SLUGS, JOB_IDS, PAGE_PATHS } from "./site-routes.mjs";

void test("the smoke test's page lists match the content model", () => {
    assert.deepEqual(
        APP_SLUGS,
        APPS.map(model => model.slug)
    );
    assert.deepEqual(
        JOB_IDS,
        JOBS.map(job => job.id)
    );
    assert.equal(new Set(PAGE_PATHS).size, PAGE_PATHS.length);
    for (const model of APPS) assert.ok(PAGE_PATHS.includes(appPath(model.id)), model.id);
    for (const job of JOBS) assert.ok(PAGE_PATHS.includes(jobPath(job.id)), job.id);
});

void test("addresses: English as it is, Chinese under /zh-CN", () => {
    assert.equal(localePath("en", "/"), "/");
    assert.equal(localePath("en", "/pricing"), "/pricing");
    assert.equal(localePath("zh-CN", "/"), "/zh-CN");
    assert.equal(localePath("zh-CN", "/pricing"), "/zh-CN/pricing");
    assert.equal(localePath("zh-CN", "/jobs/raise#stop-3"), "/zh-CN/jobs/raise#stop-3");
    assert.equal(localePath("zh-CN", "/#jobs"), "/zh-CN#jobs");
    assert.equal(
        localePath("zh-CN", "/deployment?section=storage"),
        "/zh-CN/deployment?section=storage"
    );
    // Not site paths: left alone.
    for (const other of [
        "#main",
        "https://app.launchstack.app/signup",
        "mailto:a@b.c",
        "//example.com/",
    ])
        assert.equal(localePath("zh-CN", other), other);

    assert.deepEqual(splitLocale("/zh-CN"), { locale: "zh-CN", path: "/" });
    assert.deepEqual(splitLocale("/zh-CN/apps/extract"), {
        locale: "zh-CN",
        path: "/apps/extract",
    });
    assert.deepEqual(splitLocale("/apps/extract"), { locale: "en", path: "/apps/extract" });
    // A path that only starts with the same letters is English.
    assert.deepEqual(splitLocale("/zh-CNx"), { locale: "en", path: "/zh-CNx" });
    for (const locale of LOCALES)
        for (const path of ["/", "/pricing", "/deployment/storage"])
            assert.deepEqual(splitLocale(localePath(locale, path)), { locale, path });

    assert.deepEqual(languageAlternates("/pricing"), {
        en: "/pricing",
        "zh-CN": "/zh-CN/pricing",
        "x-default": "/pricing",
    });
    assert.equal(otherLocale("en"), "zh-CN");
    assert.equal(otherLocale("zh-CN"), "en");
});

void test("link helpers: every app, job and guide section has its address", () => {
    const appPaths = APPS.map(model => appPath(model.id));
    assert.equal(new Set(appPaths).size, APPS.length);
    for (const model of APPS) {
        assert.match(appPath(model.id), /^\/apps\/[a-z]+(?:-[a-z]+)*$/);
        assert.equal(appFromSlug(model.slug), model.id);
    }
    assert.equal(appPath("investors"), "/apps/investor-relations");
    assert.equal(appPath("selfhost"), "/apps/self-hosting");
    assert.equal(appFromSlug("no-such-app"), undefined);

    for (const job of JOBS) {
        assert.equal(jobPath(job.id), `/jobs/${job.id}`);
        assert.equal(jobPath(job.id, 0), `/jobs/${job.id}`);
        // The link helper and JobStops name a stop the same way.
        for (let i = 1; i < job.stops.length; i++)
            assert.equal(jobPath(job.id, i), `/jobs/${job.id}${hashForStop(i, job.stops.length)}`);
        assert.equal(
            jobPath(job.id, "end"),
            `/jobs/${job.id}${hashForStop(job.stops.length, job.stops.length)}`
        );
    }
    assert.equal(stopHash(1), "stop-2");

    assert.deepEqual(
        GUIDE_SECTIONS.map(section => section.id),
        GUIDES.map(guide => guide.id),
        "the model lists the guide's sections in the guide's order"
    );
    for (const guide of GUIDES) assert.equal(guidePath(guide.id), guideHref(guide.id));
});

void test("a job's stop in the address", () => {
    assert.equal(stopFromHash("", 5), 0);
    assert.equal(stopFromHash("#stop-1", 5), 0);
    assert.equal(stopFromHash("#stop-3", 5), 2);
    assert.equal(stopFromHash("#end", 5), 5);
    // Out of range or not a stop: the first stop.
    for (const hash of ["#stop-0", "#stop-6", "#stop-", "#stop-1x", "#journey", "#END"])
        assert.equal(stopFromHash(hash, 5), 0, hash);
    for (let at = 0; at <= 5; at++) assert.equal(stopFromHash(hashForStop(at, 5), 5), at);
});

function has(tree: MessageTree, key: string): boolean {
    let node: unknown = tree;
    for (const part of key.split(".")) {
        if (!node || typeof node !== "object") return false;
        node = (node as Record<string, unknown>)[part];
    }
    return typeof node === "string" && node.trim().length > 0;
}

/** The keys the shell, the search index and the sample components read. */
function sharedKeys(): string[] {
    const keys: string[] = [];
    for (const group of GROUPS) keys.push(`apps.groups.${group}.name`, `apps.groups.${group}.line`);
    for (const model of APPS) {
        keys.push(`apps.${model.id}.name`, `apps.${model.id}.tagline`, `apps.${model.id}.headline`);
        model.steps.forEach((_, i) => keys.push(`apps.${model.id}.journey.${i}.title`));
    }
    for (const job of JOBS) keys.push(`jobs.${job.id}.name`, `jobs.${job.id}.outcome`);
    for (const section of GUIDE_SECTIONS) keys.push(`guides.${section.id}.title`);
    for (const group of GUIDE_GROUPS) keys.push(`guides.groups.${group}`);
    return keys;
}

const SHELL_KEYS = [
    "brand.line",
    "brand.home",
    "skipToContent",
    "nav.label",
    "nav.product",
    "nav.signIn",
    "nav.startFree",
    "nav.openMenu",
    "nav.closeMenu",
    "nav.menu",
    "nav.notSure",
    "nav.startFromJob",
    "nav.backHome",
    "nav.breadcrumb",
    "search.button",
    "search.open",
    "search.title",
    "search.placeholder",
    "search.inputLabel",
    "search.results",
    "search.empty",
    "search.toMove",
    "search.toOpen",
    "search.loading",
    "search.failed",
    "search.close",
    "theme.toggle",
    "language.switch",
    "language.short",
    "beta",
    "newTab",
    "sample.data",
    "sample.loading",
    "sample.failed",
    "footer.tagline",
    "footer.site",
    "footer.github",
    "footer.copyright",
    "footer.jump",
    ...["site", "apps", "platform", "jobs", "guide", "actions"].map(g => `search.groups.${g}`),
    ...["play", "stop", "previous", "next", "position", "inTheApp"].map(k => `journey.${k}`),
    ...[
        "allJobs",
        "line",
        "position",
        "inTheApp",
        "changeHere",
        "next",
        "finish",
        "previous",
        "endOfLine",
        "whatYouHave",
        "walkAway",
        "doItYourself",
        "anotherJob",
        "backOneStop",
    ].map(k => `stops.${k}`),
    ...[
        "home",
        "apps",
        "jobs",
        "pricing",
        "docs",
        "whatsNew",
        "contact",
        "privacy",
        "terms",
        "notFound",
    ].map(k => `pages.${k}`),
].map(key => `common.${key}`);

for (const locale of LOCALES)
    void test(`${locale}: every shared key the pages and the shell read is there`, () => {
        const messages = loadMessages(locale);
        const missing = [...sharedKeys(), ...SHELL_KEYS].filter(key => !has(messages, key));
        assert.deepEqual(missing, [], `${locale} lacks: ${missing.join(", ")}`);
    });
