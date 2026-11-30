import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import type { PageProps } from "./types";

/*
 * /whats-new. A placeholder until the page is built (the repository
 * changelog's entries, each linked to its app): the shell and the heading.
 */

export async function whatsNewMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.whatsNew,
        title: t("pages.whatsNew"),
        description: t("meta.whatsNew"),
    });
}

export default async function WhatsNewPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    return (
        <Shell locale={locale} path={PATHS.whatsNew}>
            <section className="a-pagehero">
                <div className="a-wrap">
                    <h1>{t("pages.whatsNew")}</h1>
                </div>
            </section>
        </Shell>
    );
}
