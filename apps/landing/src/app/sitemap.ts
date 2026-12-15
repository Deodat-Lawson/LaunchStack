import type { MetadataRoute } from "next";
import { GUIDES, GUIDE_INDEX_ID, guideHref } from "./deployment/deploymentContent";
import { SITE_URL } from "~/config/site";

// Only routes this origin actually serves. Two entries were dropped in the
// apps/landing split:
//   /about  — the route has never existed in any app; it 404'd.
//   /signup — it lives on app.launchstack.app now, and a sitemap entry
//             pointing at a different host is invalid, so search engines
//             ignore or flag it rather than following it.

// Written to out/sitemap.xml at build time (static export), so `lastModified`
// is the build date.
export const dynamic = "force-static";

export default function sitemap(): MetadataRoute.Sitemap {
    return [
        { url: SITE_URL, lastModified: new Date(), changeFrequency: "weekly", priority: 1 },
        {
            url: `${SITE_URL}/pricing`,
            lastModified: new Date(),
            changeFrequency: "weekly",
            priority: 0.9,
        },
        {
            url: `${SITE_URL}/deployment`,
            lastModified: new Date(),
            changeFrequency: "weekly",
            priority: 0.8,
        },
        // The guide's other sections, one page each.
        ...GUIDES.filter(guide => guide.id !== GUIDE_INDEX_ID).map(guide => ({
            url: `${SITE_URL}${guideHref(guide.id)}`,
            lastModified: new Date(),
            changeFrequency: "weekly" as const,
            priority: 0.6,
        })),
        {
            url: `${SITE_URL}/contact`,
            lastModified: new Date(),
            changeFrequency: "monthly",
            priority: 0.5,
        },
        {
            url: `${SITE_URL}/privacy`,
            lastModified: new Date(),
            changeFrequency: "yearly",
            priority: 0.3,
        },
        {
            url: `${SITE_URL}/terms`,
            lastModified: new Date(),
            changeFrequency: "yearly",
            priority: 0.3,
        },
    ];
}
