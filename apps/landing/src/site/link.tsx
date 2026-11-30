/**
 * Links inside the site.
 *
 * The site is multi-page: every internal link is a plain <a href>, so moving
 * between pages is a document navigation (with the cross-document view
 * transition in src/styles/site.css), the browser keeps Back and Forward
 * positions, and nothing is prefetched. Never next/link here.
 *
 * Paths are written in English ("/pricing"); the helpers add /zh-CN for
 * Chinese pages. Links that leave the site (the app, GitHub) are plain <a>
 * with their absolute URL and need none of this.
 */
import type { AnchorHTMLAttributes } from "react";

import { localePath, type Locale } from "~/i18n/locales";
import { app, appBySlug, type AppId, type GuideSectionId, type JobId } from "~/site/content/model";

/** A site path in a language: href("zh-CN", "/pricing") → "/zh-CN/pricing". */
export function href(locale: Locale, path: string): string {
    return localePath(locale, path);
}

/** English paths of the site's pages, by what they show. */
export const PATHS = {
    home: "/",
    jobs: "/jobs",
    pricing: "/pricing",
    docs: "/deployment",
    whatsNew: "/whats-new",
    contact: "/contact",
    privacy: "/privacy",
    terms: "/terms",
} as const;

/** An app's page: /apps/<slug>. */
export function appPath(id: AppId): string {
    return `/apps/${app(id).slug}`;
}

/** The app behind an /apps/<slug> address, if there is one. */
export function appFromSlug(slug: string): AppId | undefined {
    return appBySlug(slug)?.id;
}

/**
 * A job's page, optionally at a stop. Stops are counted from 0 here and from
 * 1 in the address (#stop-1 is the first); `"end"` is the end-of-the-line card.
 */
export function jobPath(id: JobId, stop?: number | "end"): string {
    const base = `/jobs/${id}`;
    if (stop === undefined || stop === 0) return base;
    return `${base}#${stopHash(stop)}`;
}

/** The fragment for a stop: "stop-2" for the second, "end" for the end card. */
export function stopHash(stop: number | "end"): string {
    return stop === "end" ? "end" : `stop-${stop + 1}`;
}

/** A section of the deployment guide: /deployment for the first, /deployment/<id> for the rest. */
export function guidePath(id: GuideSectionId | (string & {})): string {
    return id === "main" ? "/deployment" : `/deployment/${id}`;
}

type SiteLinkProps = Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & {
    locale: Locale;
    /** The English path, e.g. "/pricing" or appPath("extract"). */
    href: string;
};

/** A plain <a> to a page of the site, in the page's language. */
export function SiteLink({ locale, href: path, ...props }: SiteLinkProps) {
    return <a href={href(locale, path)} {...props} />;
}
