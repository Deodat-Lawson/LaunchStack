import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GITHUB_REPO } from "~/config/site";
import { LOCALE_PREFIX, localePath, type Locale } from "~/i18n/locales";
import { GUIDE_GROUPS, GUIDE_SECTIONS } from "~/site/content/model";
import {
    GUIDES,
    GUIDE_INDEX_ID,
    guideHref,
    guideSearchText,
    type Guide,
} from "~/site/guide/content";
import { CopyButton } from "~/site/guide/CopyButton";
import { GuideArticle } from "~/site/guide/GuideArticle";
import {
    GuideFrame,
    GuideIndex,
    type GuideNavGroup,
    type GuideNavWords,
} from "~/site/guide/GuideNav";
import { legacySectionScript } from "~/site/guide/legacy";
import { Icon } from "~/site/icon";
import { guidePath, PATHS } from "~/site/link";
import { CARDS, pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";
import s from "~/styles/deploymentGuide.module.css";

import { CtaBand } from "./cta-band";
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
 * page (src/site/guide/legacy.ts).
 */

/** The installer, exactly as docs/self-hosting.md gives it. */
const INSTALL =
    "curl -fsSL https://raw.githubusercontent.com/Deodat-Lawson/LaunchStack/main/deploy/install.sh | bash";
const SETUP = "launchstack setup";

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

/** Every section by group, each section's search text, and the search's words, in a language. */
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
    // A Chinese reader can search by the Chinese titles too.
    const texts = Object.fromEntries(
        GUIDE_SECTIONS.map(section => {
            const guide = GUIDES.find(item => item.id === section.id)!;
            const extra =
                locale === "en"
                    ? []
                    : [guides(`${section.id}.title`), guides(`groups.${section.group}`)];
            return [section.id, guideSearchText(guide, extra)];
        })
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
    return { groups, texts, words };
}

async function DocsFront({ locale, guide }: { locale: Locale; guide: Guide }) {
    const [t, common, site, nav] = await Promise.all([
        getTranslations({ locale, namespace: "docsPage" }),
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "site" }),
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
                        <div
                            className={`${s.code} ${s.install}`}
                            role="group"
                            aria-label={site("install.label")}
                        >
                            <div className={s.codeBar}>
                                <span>{site("install.where")}</span>
                                <CopyButton
                                    text={`${INSTALL}\n${SETUP}`}
                                    words={{
                                        copy: site("install.copy"),
                                        copied: t("code.copied"),
                                        done: site("install.copied"),
                                        failed: site("install.copyFailed"),
                                    }}
                                />
                            </div>
                            <pre tabIndex={0}>
                                <code>
                                    <span className={s.prompt}>$ </span>
                                    {INSTALL}
                                    {"\n"}
                                    <span className={s.prompt}>$ </span>
                                    {SETUP}
                                </code>
                            </pre>
                        </div>
                    </div>
                </section>
                <section className="a-sec">
                    <div className="a-wrap">
                        <header className="a-sec__head">
                            <p className="a-kicker">{t("index.kicker")}</p>
                            <h2>{t("index.title")}</h2>
                            <p>{t("index.lede")}</p>
                        </header>
                        <GuideIndex groups={nav.groups} texts={nav.texts} words={nav.words} />
                    </div>
                </section>
                <section className="a-sec a-sec--flush">
                    <div className="a-wrap">
                        <header className="a-sec__head">
                            <p className="a-kicker">{t("first.kicker")}</p>
                            <h2>{t("first.title")}</h2>
                        </header>
                        <div id="guide-content">
                            <GuideArticle guide={guide} locale={locale} front />
                        </div>
                    </div>
                </section>
                <CtaBand locale={locale} />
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
                        texts={nav.texts}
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
