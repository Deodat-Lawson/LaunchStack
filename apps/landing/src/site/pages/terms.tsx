import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { TERMS_UPDATED } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { TERMS } from "~/site/legal/content";
import { PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";

import { LegalPage } from "./legal";
import type { PageProps } from "./types";

/*
 * /terms: the Terms of Service. Its text is in src/site/legal/content.ts,
 * unchanged and English in both languages (the English text is the binding
 * one); the page is plain HTML that renders without JavaScript.
 */

export async function termsMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.terms,
        title: t("pages.terms"),
        description: t("meta.terms"),
    });
}

export default async function TermsPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    return (
        <LegalPage
            locale={locale}
            path={PATHS.terms}
            title={t("pages.terms")}
            effective={TERMS_UPDATED}
            document={TERMS}
        />
    );
}
