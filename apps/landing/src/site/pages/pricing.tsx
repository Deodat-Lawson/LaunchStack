import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { PATHS } from "~/site/link";
import { CARDS, pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import type { PageProps } from "./types";

/*
 * /pricing. A placeholder until the pricing page is built (three columns: the
 * hosted workspace, free and available now; self-hosted; managed cloud,
 * later): it renders inside the shell with its heading.
 */

export async function pricingMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.pricing,
        title: t("pages.pricing"),
        description: t("meta.pricing"),
        card: CARDS.pricing,
    });
}

export default async function PricingPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    return (
        <Shell locale={locale} path={PATHS.pricing}>
            <section className="a-pagehero">
                <div className="a-wrap">
                    <h1>{t("pages.pricing")}</h1>
                    <p>{t("meta.pricing")}</p>
                </div>
            </section>
        </Shell>
    );
}
