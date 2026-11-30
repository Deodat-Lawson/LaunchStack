import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { AppCard } from "~/site/blocks/AppCards";
import { APPS } from "~/site/content/model";
import { Icon } from "~/site/icon";
import { href, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import s from "./not-found.module.css";
import { PageBody } from "./page-body";
import type { PageProps } from "./types";

/*
 * The not-found page: out/404.html in English (app/global-not-found.tsx) and
 * /zh-CN/not-found in Chinese, which the static servers send, with status
 * 404, for any address that is not a page. Never indexed. Prototype A's: a
 * few apps to try (the shared app cards), and the way back home.
 */

/** The apps the page offers: the model's first six, as in the prototype. */
const SUGGESTED = APPS.slice(0, 6);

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
    const [common, page, apps] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "notFound" }),
        getTranslations({ locale, namespace: "apps" }),
    ]);
    return (
        // The address is unknown, so the language switch leads to the other home page.
        <Shell locale={locale} path="/">
            <PageBody>
                <section className="a-pagehero">
                    <div className="a-wrap">
                        <p className="a-kicker">{page("kicker")}</p>
                        <h1>{page("title")}</h1>
                        <p>{page("lede")}</p>
                    </div>
                </section>
                <section className="a-sec a-sec--flush">
                    <div className="a-wrap">
                        <ul className={s.cards} role="list">
                            {SUGGESTED.map(model => (
                                <li key={model.id}>
                                    <AppCard
                                        locale={locale}
                                        id={model.id}
                                        apps={apps}
                                        beta={model.beta ? common("beta") : undefined}
                                    />
                                </li>
                            ))}
                        </ul>
                        <p className="a-more">
                            <a className="a-inline" href={href(locale, PATHS.home)}>
                                {common("nav.backHome")}
                                <Icon name="arrow-right" size={14} />
                            </a>
                        </p>
                    </div>
                </section>
            </PageBody>
        </Shell>
    );
}
