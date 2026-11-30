import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GITHUB_REPO } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { app, CHANGELOG } from "~/site/content/model";
import { Icon } from "~/site/icon";
import { appPath, href, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import cite from "./cite.module.css";
import { CtaBand } from "./cta-band";
import { PageBody } from "./page-body";
import type { PageProps } from "./types";
import s from "./whats-new.module.css";

/*
 * /whats-new (prototype A): the repository changelog's entries as a
 * timeline, in the model's order (CHANGELOG), each linked to the page of the
 * app it belongs to. Words: changelog (content), whatsNewPage (layout).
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
    const [common, page, changelog, apps] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "whatsNewPage" }),
        getTranslations({ locale, namespace: "changelog" }),
        getTranslations({ locale, namespace: "apps" }),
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
                                            className={cite.cite}
                                            href={href(locale, appPath(entry.app))}
                                        >
                                            <Icon name={app(entry.app).icon} />
                                            {apps(`${entry.app}.name`)}
                                            <Icon name="arrow-right" />
                                        </a>
                                    </div>
                                </li>
                            ))}
                        </ol>
                    </div>
                </section>

                <CtaBand locale={locale} />
            </PageBody>
        </Shell>
    );
}
