import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { href, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import type { PageProps } from "./types";

/*
 * The not-found page: out/404.html in English (app/global-not-found.tsx) and
 * /zh-CN/not-found in Chinese, which the static servers send, with status
 * 404, for any address that is not a page. Never indexed. A placeholder until
 * the page is built (prototype A: a few apps to try, and the way home).
 */

export async function notFoundMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: "/",
        title: t("pages.notFound"),
        description: t("meta.notFound"),
        noindex: true,
    });
}

export default async function NotFoundPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    return (
        // The address is unknown, so the language switch leads to the other home page.
        <Shell locale={locale} path="/">
            <section className="a-pagehero">
                <div className="a-wrap">
                    <p className="a-kicker">404</p>
                    <h1>{t("pages.notFound")}</h1>
                    <p>{t("meta.notFound")}</p>
                    <p>
                        <a className="a-inline" href={href(locale, PATHS.home)}>
                            {t("nav.backHome")}
                            <ArrowRight aria-hidden="true" size={14} />
                        </a>
                    </p>
                </div>
            </section>
        </Shell>
    );
}
