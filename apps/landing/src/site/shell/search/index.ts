/**
 * The search index for one language, written to /search.json and
 * /zh-CN/search.json by `next build` (app/(en)/search.json/route.ts and its
 * Chinese twin) and fetched by the dialog the first time it opens. It holds
 * only what search shows and matches on: labels, hints, a few keywords, the
 * address, and each icon once.
 */
import { getTranslations } from "next-intl/server";

import { localePath, type Locale } from "~/i18n/locales";
import { LSAnyIcon } from "~/samples/icons";
import { APPS, GUIDE_SECTIONS, JOBS } from "~/site/content/model";
import { GUIDES } from "~/site/guide/content";
import { appPath, guidePath, jobPath, PATHS } from "~/site/link";
import { journeyTitles } from "~/site/words";

import type { SearchIndex, SearchItem } from "./types";

const PAGE_ICONS: Record<keyof typeof PATHS, string> = {
    home: "layout-grid",
    jobs: "route",
    pricing: "tag",
    docs: "book-open",
    whatsNew: "sparkles",
    contact: "mail",
    privacy: "shield",
    terms: "scale",
};

export async function buildSearchIndex(locale: Locale): Promise<SearchIndex> {
    const [common, apps, jobs, guides] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "jobs" }),
        getTranslations({ locale, namespace: "guides" }),
    ]);
    const beta = common("beta");
    const items: SearchItem[] = [];

    const site = common("search.groups.site");
    for (const page of Object.keys(PATHS) as (keyof typeof PATHS)[]) {
        items.push({
            group: site,
            label: common(`pages.${page}`),
            href: localePath(locale, PATHS[page]),
            icon: PAGE_ICONS[page],
        });
    }

    for (const model of APPS) {
        items.push({
            group: common(model.kind === "app" ? "search.groups.apps" : "search.groups.platform"),
            label: apps(`${model.id}.name`),
            hint: apps(`${model.id}.headline`),
            keys: [apps(`${model.id}.tagline`), ...journeyTitles(apps, model)].join(" "),
            href: localePath(locale, appPath(model.id)),
            icon: model.icon,
            beta: model.beta ? beta : undefined,
        });
    }

    const jobsGroup = common("search.groups.jobs");
    for (const model of JOBS) {
        items.push({
            group: jobsGroup,
            label: jobs(`${model.id}.name`),
            hint: jobs(`${model.id}.outcome`),
            href: localePath(locale, jobPath(model.id)),
            icon: "route",
            beta: model.beta ? beta : undefined,
        });
    }

    const guideGroup = common("search.groups.guide");
    for (const section of GUIDE_SECTIONS) {
        const guide = GUIDES.find(g => g.id === section.id);
        items.push({
            group: guideGroup,
            label: guides(`${section.id}.title`),
            hint: guides(`groups.${section.group}`),
            // The guide's own words are English in both languages, and so are
            // its setting names: search finds a section by either.
            keys: guide ? `${guide.title} ${guide.keywords}` : undefined,
            href: localePath(locale, guidePath(section.id)),
            icon: "book-open",
        });
    }

    const actions = common("search.groups.actions");
    items.push(
        { group: actions, label: common("theme.toggle"), action: "theme", icon: "sun" },
        { group: actions, label: common("language.switch"), action: "language", icon: "languages" }
    );

    const icons: Record<string, string> = {};
    for (const item of items) icons[item.icon] ??= LSAnyIcon(item.icon, 15);
    return { icons, items };
}
