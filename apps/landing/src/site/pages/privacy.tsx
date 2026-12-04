import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { PRIVACY_UPDATED } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { PRIVACY } from "~/site/legal/content";
import { PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";

import { LegalPage } from "./legal";
import type { PageProps } from "./types";

/*
 * /privacy: the Privacy Policy. Its text is in src/site/legal/content.ts,
 * unchanged and English in both languages (the English text is the binding
 * one); the page is plain HTML that renders without JavaScript.
 */

export async function privacyMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.privacy,
        title: t("pages.privacy"),
        description: t("meta.privacy"),
    });
}

export default async function PrivacyPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    return (
        <LegalPage
            locale={locale}
            path={PATHS.privacy}
            title={t("pages.privacy")}
            effective={PRIVACY_UPDATED}
            document={PRIVACY}
        />
    );
}
