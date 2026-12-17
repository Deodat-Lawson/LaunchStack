import type { MetadataRoute } from "next";

import { SITE_URL } from "~/config/site";
import { languageAlternates, LOCALES, localePath } from "~/i18n/locales";
import { APPS, JOBS } from "~/site/content/model";
import { GUIDES } from "~/site/guide/content";
import { appPath, guidePath, jobPath, PATHS } from "~/site/link";

// Only pages this origin serves, in both languages, each listing its twin in
// the other language (hreflang). Written to out/sitemap.xml at build time
// (static export), so `lastModified` is the build date. The not-found pages
// are answers, not pages, and are not listed.
export const dynamic = "force-static";

type Entry = { path: string; changeFrequency: "weekly" | "monthly" | "yearly"; priority: number };

const PAGES: Entry[] = [
    { path: PATHS.home, changeFrequency: "weekly", priority: 1 },
    ...APPS.map(app => ({
        path: appPath(app.id),
        changeFrequency: "weekly" as const,
        priority: 0.8,
    })),
    { path: PATHS.jobs, changeFrequency: "weekly", priority: 0.8 },
    ...JOBS.map(job => ({
        path: jobPath(job.id),
        changeFrequency: "weekly" as const,
        priority: 0.7,
    })),
    { path: PATHS.pricing, changeFrequency: "weekly", priority: 0.9 },
    ...GUIDES.map((guide, i) => ({
        path: guidePath(guide.id),
        changeFrequency: "weekly" as const,
        priority: i === 0 ? 0.8 : 0.6,
    })),
    { path: PATHS.whatsNew, changeFrequency: "weekly", priority: 0.5 },
    { path: PATHS.contact, changeFrequency: "monthly", priority: 0.5 },
    { path: PATHS.privacy, changeFrequency: "yearly", priority: 0.3 },
    { path: PATHS.terms, changeFrequency: "yearly", priority: 0.3 },
];

const absolute = (path: string) => (path === "/" ? SITE_URL : `${SITE_URL}${path}`);

export default function sitemap(): MetadataRoute.Sitemap {
    const lastModified = new Date();
    return LOCALES.flatMap(locale =>
        PAGES.map(page => ({
            url: absolute(localePath(locale, page.path)),
            lastModified,
            changeFrequency: page.changeFrequency,
            priority: page.priority,
            alternates: {
                languages: Object.fromEntries(
                    Object.entries(languageAlternates(page.path)).map(([lang, path]) => [
                        lang,
                        absolute(path),
                    ])
                ),
            },
        }))
    );
}
