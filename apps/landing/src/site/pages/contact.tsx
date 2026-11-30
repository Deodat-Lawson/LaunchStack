import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import { ContactForm } from "./contact-form";
import type { PageProps } from "./types";

/*
 * /contact: today's working form, inside the shell, under the page's heading.
 * A placeholder until the contact page is built (prototype A: "Other ways to
 * reach us" beside the form).
 */

export async function contactMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.contact,
        title: t("pages.contact"),
        description: t("meta.contact"),
    });
}

export default async function ContactPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    return (
        <Shell locale={locale} path={PATHS.contact}>
            <section className="a-pagehero">
                <div className="a-wrap">
                    <h1>{t("pages.contact")}</h1>
                    <p>{t("meta.contact")}</p>
                </div>
            </section>
            <section className="a-sec a-sec--flush">
                <div className="a-wrap">
                    <ContactForm />
                </div>
            </section>
        </Shell>
    );
}
