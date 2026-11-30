import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { APPS } from "~/site/content/model";
import { AppTile, Icon } from "~/site/icon";
import { appPath, href, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import s from "./not-found.module.css";
import type { PageProps } from "./types";

/*
 * The not-found page: out/404.html in English (app/global-not-found.tsx) and
 * /zh-CN/not-found in Chinese, which the static servers send, with status
 * 404, for any address that is not a page. Never indexed. Prototype A's: a
 * few apps to try, and the way back home.
 *
 * Its styles are its own (not-found.module.css), and it imports no CSS module
 * that other pages share, such as the blocks' (AppCard) or PageBody's.
 * app/global-not-found.tsx imports this page before the root document's
 * global CSS, and a shared module imported there first makes Next's CSS
 * chunking put site.css ahead of Tailwind on every page (the phone menu
 * button then shows at desktop widths). Once that file imports RootDocument
 * first, this page can use the shared AppCard.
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
            <div className={s.page}>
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
                                    <a className={s.card} href={href(locale, appPath(model.id))}>
                                        <AppTile id={model.id} size={40} morph />
                                        <span className={s.body}>
                                            <b>
                                                {apps(`${model.id}.name`)}
                                                {model.beta ? (
                                                    <span className="ls-beta">
                                                        {common("beta")}
                                                    </span>
                                                ) : null}
                                            </b>
                                            <span>{apps(`${model.id}.headline`)}</span>
                                        </span>
                                        <Icon name="arrow-right" className={s.go} />
                                    </a>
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
            </div>
        </Shell>
    );
}
