import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GITHUB_REPO, SITE_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { CARDS, pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import type { PageProps } from "./types";

/*
 * The home page. A placeholder until the home page is built (prototype A's
 * home: hero, the live Chat sample, "Start from the job", the apps by group):
 * it renders inside the shell with the site's line as its heading.
 */

export async function homeMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: "/",
        title: t("meta.title"),
        absoluteTitle: true,
        description: t("meta.description"),
        card: CARDS.home,
    });
}

/** Truthful facts only: no ratings, review counts or usage numbers (ADR-006 §4). */
const organizationLd = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Launchstack",
    url: SITE_URL,
    // Not favicon.ico: Google's Organization.logo wants a raster image it can
    // crop. logo-512.png is the same mark, rendered from public/icon.svg.
    logo: `${SITE_URL}/logo-512.png`,
    sameAs: [GITHUB_REPO],
};

export default async function HomePage({ locale }: PageProps) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    return (
        <Shell locale={locale} path="/">
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationLd) }}
            />
            <section className="a-pagehero">
                <div className="a-wrap">
                    <h1>{t("brand.line")}</h1>
                </div>
            </section>
        </Shell>
    );
}
