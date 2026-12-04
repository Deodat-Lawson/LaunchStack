import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GITHUB_REPO, SITE_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import { Actions, CtaBand, InPageButton, PageButton, SignUpLink } from "~/site/blocks/actions";
import { AppGroups } from "~/site/blocks/AppCards";
import { Faq } from "~/site/blocks/Faq";
import { JobRows } from "~/site/blocks/JobRows";
import { Section } from "~/site/blocks/Section";
import { FileTypes } from "~/site/blocks/Sources";
import { GROUPS, JOBS, type AppId } from "~/site/content/model";
import { AppTile, Icon } from "~/site/icon";
import { appPath, href, jobPath, PATHS } from "~/site/link";
import { CARDS, pageMetadata } from "~/site/metadata";
import { sampleLabels } from "~/site/sample/labels";
import { SampleHost } from "~/site/sample/SampleHost";
import { Shell } from "~/site/shell/Shell";

import styles from "./home.module.css";
import type { PageProps } from "./types";

/*
 * The home page (prototype A's home): the site's line with the live Chat
 * sample under it, "Start from the job" (each job opens its own page), the
 * apps by group (each card's tile travels into the app's page), what you can
 * bring, ownership, the questions, and the call to action.
 */

export async function homeMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: "/",
        title: t("meta.title"),
        absoluteTitle: true,
        description: t("meta.description"),
        card: CARDS.home,
    });
}

/** Truthful facts only: no ratings, review counts or usage numbers (ADR-006 §4). */
const organizationLd = {
    "@context": "https://schema.org",
    "@type": "Organization",
    name: "Launchstack",
    url: SITE_URL,
    // Not favicon.ico: Google's Organization.logo wants a raster image it can
    // crop. logo-512.png is the same mark, rendered from public/icon.svg.
    logo: `${SITE_URL}/logo-512.png`,
    sameAs: [GITHUB_REPO],
};

/** "On your terms": the pages about owning the workspace. */
const OWN: AppId[] = ["selfhost", "models", "sharing"];

/** The Chat sample opens on its third step: an answer with its trace, as the app looks mid-use. */
const HOME_SAMPLE_STEP = 2;

export default async function HomePage({ locale }: PageProps) {
    setRequestLocale(locale);
    const [t, site, common, apps, jobs, sample] = await Promise.all([
        getTranslations({ locale, namespace: "home" }),
        getTranslations({ locale, namespace: "site" }),
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "jobs" }),
        sampleLabels(locale),
    ]);
    const beta = common("beta");

    return (
        <Shell locale={locale} path="/">
            <script
                type="application/ld+json"
                dangerouslySetInnerHTML={{ __html: JSON.stringify(organizationLd) }}
            />
            <section className={styles.hero}>
                <div className={cn("a-wrap", styles.heroIn)}>
                    <div className={styles.heroTitle}>
                        <a
                            className={styles.badge}
                            href={GITHUB_REPO}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            <span className={styles.badgeDot} aria-hidden="true" />
                            {t("hero.badge")}
                            <Icon name="arrow-up-right" size={13} />
                            <span className="sr-only">{common("newTab")}</span>
                        </a>
                        <h1>{site("hero")}</h1>
                    </div>
                    <div className={styles.heroCopy}>
                        <p className="a-kicker">{site("category")}</p>
                        <p className={styles.lede}>{site("lede")}</p>
                        <Actions className={styles.cta}>
                            <SignUpLink label={site("cta")} />
                            <InPageButton target="apps" label={t("hero.seeApps")} />
                        </Actions>
                        <p className={styles.fine}>
                            <Icon name="check" size={13} />
                            {site("finePrint.0")}
                            <i aria-hidden="true" />
                            {site("finePrint.1")}
                        </p>
                    </div>
                </div>
                <div className="a-wrap">
                    <div className={styles.demo}>
                        <div className={styles.demoCap}>
                            <span>
                                <i aria-hidden="true" />
                                {t("sample.label")}
                            </span>
                            <span>{t("sample.hint")}</span>
                        </div>
                        <SampleHost
                            id="chat"
                            step={HOME_SAMPLE_STEP}
                            locale={locale}
                            labels={sample}
                            height={520}
                        />
                    </div>
                </div>
            </section>

            <Section
                id="jobs"
                kicker={common("nav.startFromJob")}
                title={t("jobs.title")}
                lede={t("jobs.lede")}
            >
                <JobRows
                    rows={JOBS.map(job => ({ job, href: href(locale, jobPath(job.id)) }))}
                    apps={apps}
                    jobs={jobs}
                    beta={beta}
                />
            </Section>

            <Section id="apps" kicker={t("apps.kicker")} title={t("apps.title")}>
                <AppGroups locale={locale} groups={GROUPS} apps={apps} beta={beta} />
            </Section>

            <Section kicker={t("bring.kicker")} title={t("bring.title")} lede={t("bring.lede")}>
                <FileTypes locale={locale} />
                <p className="a-more">
                    <a className="a-inline" href={href(locale, appPath("knowledge"))}>
                        {t("bring.more")}
                        <Icon name="arrow-right" size={14} />
                    </a>
                </p>
            </Section>

            <Section alt kicker={t("own.kicker")} title={t("own.title")} lede={t("own.lede")}>
                <ul className={styles.ownGrid} role="list">
                    {OWN.map(id => (
                        <li key={id}>
                            <a className={styles.ownItem} href={href(locale, appPath(id))}>
                                <AppTile id={id} size={36} />
                                <h3>{apps(`${id}.headline`)}</h3>
                                <p>{apps(`${id}.lede`)}</p>
                                <span className={styles.ownGo}>
                                    {apps(`${id}.name`)}
                                    <Icon name="arrow-right" size={14} />
                                </span>
                            </a>
                        </li>
                    ))}
                </ul>
            </Section>

            <Section
                id="faq"
                kicker={t("faq.kicker")}
                title={t("faq.title")}
                lede={t.rich("faq.lede", {
                    link: chunks => (
                        <a className="b-link" href={href(locale, PATHS.contact)}>
                            {chunks}
                        </a>
                    ),
                })}
            >
                <Faq locale={locale} />
            </Section>

            <CtaBand title={t("band.title")} text={t("band.text")}>
                <SignUpLink label={site("cta")} />
                <PageButton locale={locale} path={appPath("selfhost")} label={t("band.selfHost")} />
            </CtaBand>
        </Shell>
    );
}
