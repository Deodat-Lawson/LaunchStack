import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GITHUB_REPO } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { CtaBand, PageButton, SignUpLink } from "~/site/blocks/actions";
import { app, CHANGELOG } from "~/site/content/model";
import { Icon } from "~/site/icon";
import { appPath, href, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import { PageBody } from "./page-body";
import type { PageProps } from "./types";
import s from "./whats-new.module.css";

/*
 * /whats-new (prototype A): the repository changelog's entries as a
 * timeline, in the model's order (CHANGELOG), each linked to the page of the
 * app it belongs to, then the shared call-to-action band. Words: changelog
 * (content), whatsNewPage (layout), home.band (the band's).
 */

const CHANGELOG_URL = `${GITHUB_REPO}/blob/main/CHANGELOG.md`;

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
    const [common, page, changelog, apps, home, site] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "whatsNewPage" }),
        getTranslations({ locale, namespace: "changelog" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "home" }),
        getTranslations({ locale, namespace: "site" }),
    ]);

    return (
        <Shell locale={locale} path={PATHS.whatsNew}>
            <PageBody>
                <section className="a-pagehero">
                    <div className="a-wrap">
                        <p className="a-kicker">{common("pages.whatsNew")}</p>
                        <h1>{page("title")}</h1>
                        <p>
                            {page.rich("lede", {
                                link: chunks => (
                                    <a
                                        className="b-link"
                                        href={CHANGELOG_URL}
                                        target="_blank"
                                        rel="noopener noreferrer"
                                    >
                                        {chunks}
                                        <span className="sr-only">{common("newTab")}</span>
                                    </a>
                                ),
                            })}
                        </p>
                    </div>
                </section>

                <section className="a-sec a-sec--flush">
                    <div className="a-wrap">
                        <ol className={s.log}>
                            {CHANGELOG.map((entry, n) => (
                                <li key={n}>
                                    <span className={s.dot} aria-hidden="true" />
                                    <div>
                                        <h2>{changelog(`items.${n}.title`)}</h2>
                                        <p>{changelog(`items.${n}.text`)}</p>
                                        <a
                                            className={s.app}
                                            href={href(locale, appPath(entry.app))}
                                        >
                                            <Icon name={app(entry.app).icon} size={13} />
                                            {apps(`${entry.app}.name`)}
                                            <Icon name="arrow-right" size={13} />
                                        </a>
                                    </div>
                                </li>
                            ))}
                        </ol>
                    </div>
                </section>

                <CtaBand title={home("band.title")} text={home("band.text")}>
                    <SignUpLink label={site("cta")} />
                    <PageButton
                        locale={locale}
                        path={appPath("selfhost")}
                        label={home("band.selfHost")}
                    />
                </CtaBand>
            </PageBody>
        </Shell>
    );
}
