import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GITHUB_REPO } from "~/config/site";
import { LOCALE_PREFIX, localePath, type Locale } from "~/i18n/locales";
import { CtaBand, PageButton, SignUpLink } from "~/site/blocks/actions";
import { InstallCommands } from "~/site/blocks/InstallCommands";
import { Section } from "~/site/blocks/Section";
import { GUIDE_GROUPS, GUIDE_SECTIONS } from "~/site/content/model";
import { GUIDES, GUIDE_INDEX_ID, guideHref, type Guide } from "~/site/guide/content";
import { GuideArticle } from "~/site/guide/GuideArticle";
import {
    GuideFrame,
    GuideIndex,
    type GuideNavGroup,
    type GuideNavWords,
} from "~/site/guide/GuideNav";
import { legacySectionScript } from "~/site/guide/legacy";
import { searchText } from "~/site/guide/search";
import { Icon } from "~/site/icon";
import { appPath, guidePath, PATHS } from "~/site/link";
import { CARDS, pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";
import s from "~/styles/deploymentGuide.module.css";

import { PageBody } from "./page-body";
import type { PageProps } from "./types";

/*
 * The docs: the deployment guide in prototype A's frame.
 *
 *   /deployment            the docs page: what the guide covers, the install
 *                          commands, every section by group (with the guide's
 *                          own search), then the guide's first section.
 *   /deployment/<section>  a section: the rail of every section (with the
 *                          search) beside the section's article.
 *
 * The guide's body is English in both languages (src/site/guide/content.ts);
 * section titles and group names come from the guides catalogue, the page's
 * own words from docsPage, and a Chinese page says the body is English. Old
 * /deployment?section=<id> links are forwarded by the script on the docs
 * page (src/site/guide/legacy.ts). The install commands, the sections'
 * headings and the band are the shared blocks (src/site/blocks).
 */

/** The sections that are pages of their own under /deployment/<section>. */
export function docsStaticParams(): { section: string }[] {
    return GUIDES.filter(guide => guide.id !== GUIDE_INDEX_ID).map(guide => ({
        section: guide.id,
    }));
}

function resolve(section: string | undefined): Guide {
    const id = section ?? GUIDE_INDEX_ID;
    const guide = GUIDES.find(item => item.id === id);
    // The front page is /deployment, never /deployment/main.
    if (!guide || (section !== undefined && id === GUIDE_INDEX_ID)) notFound();
    return guide;
}

export async function docsMetadata(locale: Locale, section?: string): Promise<Metadata> {
    const guide = resolve(section);
    const [common, guides] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "guides" }),
    ]);
    const front = guide.id === GUIDE_INDEX_ID;
    const title = guides(`${guide.id}.title`);
    return pageMetadata({
        locale,
        path: guideHref(guide.id),
        title: front ? common("meta.docsTitle") : common("meta.docsSection", { title }),
        absoluteTitle: front,
        // The guide's own summaries are English, like its body.
        description: front
            ? common("meta.docsDescription")
            : locale === "en"
              ? guide.summary
              : common("meta.guideSection", { title }),
        card: CARDS.docs,
    });
}

/**
 * Every section by group and the search's words, in a language. The guide's
 * text for the search loads in the browser (src/site/guide/search-texts.ts);
 * a Chinese page adds each section's Chinese title and group to it, so a
 * Chinese reader can search by those too.
 */
async function guideNav(locale: Locale) {
    const [t, guides] = await Promise.all([
        getTranslations({ locale, namespace: "docsPage" }),
        getTranslations({ locale, namespace: "guides" }),
    ]);
    const groups: GuideNavGroup[] = GUIDE_GROUPS.map(group => ({
        id: group,
        name: guides(`groups.${group}`),
        sections: GUIDE_SECTIONS.filter(section => section.group === group).map(section => ({
            id: section.id,
            title: guides(`${section.id}.title`),
            href: localePath(locale, guidePath(section.id)),
        })),
    }));
    const extra: Record<string, string> =
        locale === "en"
            ? {}
            : Object.fromEntries(
                  GUIDE_SECTIONS.map(section => [
                      section.id,
                      searchText([
                          guides(`${section.id}.title`),
                          guides(`groups.${section.group}`),
                      ]),
                  ])
              );
    const words: GuideNavWords = {
        label: t("nav.label"),
        search: t("search.label"),
        placeholder: t("search.placeholder"),
        clear: t("search.clear"),
        counts: Array.from({ length: GUIDES.length + 1 }, (_, count) =>
            t("search.count", { count })
        ),
        empty: t("search.empty"),
        emptyHint: t("search.emptyHint"),
        reset: t("search.reset"),
    };
    return { groups, extra, words };
}

async function DocsFront({ locale, guide }: { locale: Locale; guide: Guide }) {
    const [t, common, site, home, nav] = await Promise.all([
        getTranslations({ locale, namespace: "docsPage" }),
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "site" }),
        getTranslations({ locale, namespace: "home" }),
        guideNav(locale),
    ]);
    return (
        <Shell locale={locale} path={PATHS.docs}>
            <PageBody>
                <section className="a-pagehero">
                    <div className="a-wrap">
                        <p className="a-kicker">{common("pages.docs")}</p>
                        <h1>{site("deploymentGuide")}</h1>
                        <p>{t("lede")}</p>
                        {locale === "en" ? null : (
                            <p className="a-callout">
                                <Icon name="languages" />
                                <span>{t("englishNote")}</span>
                            </p>
                        )}
                        <div className={s.install}>
                            <InstallCommands
                                labels={{
                                    label: site("install.label"),
                                    where: site("install.where"),
                                    copy: site("install.copy"),
                                    copied: site("install.copied"),
                                    copyFailed: site("install.copyFailed"),
                                }}
                            />
                        </div>
                    </div>
                </section>
                <Section kicker={t("index.kicker")} title={t("index.title")} lede={t("index.lede")}>
                    <GuideIndex groups={nav.groups} extra={nav.extra} words={nav.words} />
                </Section>
                <Section
                    kicker={t("first.kicker")}
                    title={t("first.title")}
                    className="a-sec--flush"
                >
                    <div id="guide-content">
                        <GuideArticle guide={guide} locale={locale} front />
                    </div>
                </Section>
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

export default async function DocsPage({ locale, section }: PageProps & { section?: string }) {
    setRequestLocale(locale);
    const guide = resolve(section);
    if (guide.id === GUIDE_INDEX_ID)
        return (
            <>
                {/* Old /deployment?section=<id> links are forwarded by this script
                    before anything is painted, so it comes ahead of the shell. */}
                <script
                    id="legacy-section-forward"
                    dangerouslySetInnerHTML={{ __html: legacySectionScript(LOCALE_PREFIX[locale]) }}
                />
                <DocsFront locale={locale} guide={guide} />
            </>
        );

    const [t, common, site, nav] = await Promise.all([
        getTranslations({ locale, namespace: "docsPage" }),
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "site" }),
        guideNav(locale),
    ]);
    return (
        <Shell locale={locale} path={guideHref(guide.id)}>
            <PageBody>
                <div className="a-wrap">
                    <GuideFrame
                        groups={nav.groups}
                        extra={nav.extra}
                        words={nav.words}
                        current={guide.id}
                        home={{
                            href: localePath(locale, PATHS.docs),
                            label: site("deploymentGuide"),
                        }}
                        sheet={t("nav.sheet")}
                        report={{
                            href: `${GITHUB_REPO}/issues`,
                            label: t("nav.report"),
                            newTab: common("newTab"),
                        }}
                    >
                        <GuideArticle guide={guide} locale={locale} />
                    </GuideFrame>
                </div>
            </PageBody>
        </Shell>
    );
}
