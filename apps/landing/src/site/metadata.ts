/**
 * Page metadata in both languages: title, description, the canonical address,
 * hreflang alternates for every language (and x-default), the Open Graph
 * locale, and the social card.
 *
 * Every page module builds its metadata here, so the two trees cannot drift:
 * the English page and its Chinese twin always point at each other.
 */
import type { Metadata } from "next";

import { SITE_URL } from "~/config/site";
import {
    languageAlternates,
    localePath,
    OG_LOCALE,
    otherLocale,
    type Locale,
} from "~/i18n/locales";

/**
 * The three social cards. They are drawn in English (next/og cannot set
 * Chinese type without shipping a CJK font into the build), and the Chinese
 * pages use the same cards. The files are app/opengraph-image.tsx,
 * app/pricing/opengraph-image.tsx and app/deployment/opengraph-image.tsx.
 */
export const CARDS = {
    home: "/opengraph-image",
    pricing: "/pricing/opengraph-image",
    docs: "/deployment/opengraph-image",
} as const;

export const SITE_NAME = "Launchstack";

export interface PageMetadataInput {
    locale: Locale;
    /** The page's English path ("/", "/pricing", "/apps/extract"). */
    path: string;
    /** The page's own title; " | Launchstack" is added unless `absoluteTitle`. */
    title: string;
    /** The title exactly as given (the home page, the guide's front page). */
    absoluteTitle?: boolean;
    description: string;
    /** The social card; the home page's when not given. */
    card?: (typeof CARDS)[keyof typeof CARDS];
    /** A page that is only ever an answer (the not-found pages): not indexed. */
    noindex?: boolean;
}

export function pageMetadata({
    locale,
    path,
    title,
    absoluteTitle = false,
    description,
    card = CARDS.home,
    noindex = false,
}: PageMetadataInput): Metadata {
    const fullTitle = absoluteTitle ? title : `${title} | ${SITE_NAME}`;
    const canonical = localePath(locale, path);
    return {
        // Also set by the root layouts; repeated here for the English 404,
        // which renders its own document without them.
        metadataBase: new URL(SITE_URL),
        title: { absolute: fullTitle },
        description,
        alternates: noindex ? undefined : { canonical, languages: languageAlternates(path) },
        openGraph: {
            type: "website",
            siteName: SITE_NAME,
            locale: OG_LOCALE[locale],
            alternateLocale: [OG_LOCALE[otherLocale(locale)]],
            url: noindex ? undefined : canonical,
            title: fullTitle,
            description,
            images: [{ url: card, width: 1200, height: 630 }],
        },
        twitter: {
            card: "summary_large_image",
            title: fullTitle,
            description,
            images: [card],
        },
        robots: noindex ? { index: false } : { index: true, follow: true },
    };
}
