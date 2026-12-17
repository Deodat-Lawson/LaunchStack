import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import { CtaBand, PageButton, SignUpLink } from "~/site/blocks/actions";
import { stationName, stationsOf } from "~/site/blocks/stations";
import { JOBS } from "~/site/content/model";
import { AppTile, Icon } from "~/site/icon";
import { appPath, href, jobPath, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import styles from "./jobs.module.css";
import type { PageProps } from "./types";

/*
 * /jobs: the ten jobs as lines, each in its colour, with the apps it runs
 * through as stations (a stop behind the Beta switch says so), what you walk
 * away with, and the way into its page. Where the Product menu's "Start from
 * the job" goes, and where a job page's "All jobs" comes back to.
 */

export async function jobsMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.jobs,
        title: t("pages.jobs"),
        description: t("meta.jobs"),
    });
}

export default async function JobsPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const [t, home, common, site, apps, jobs] = await Promise.all([
        getTranslations({ locale, namespace: "jobsPage" }),
        getTranslations({ locale, namespace: "home" }),
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "site" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "jobs" }),
    ]);
    const beta = common("beta");
    return (
        <Shell locale={locale} path={PATHS.jobs}>
            <section className={cn("a-pagehero", styles.hero)}>
                <div className="a-wrap">
                    <p className="a-kicker">{common("nav.startFromJob")}</p>
                    <h1>{t("title")}</h1>
                    <p>{t("lede")}</p>
                </div>
            </section>
            <section className="a-sec a-sec--flush">
                <div className="a-wrap">
                    <ul className={styles.lines} role="list">
                        {JOBS.map(job => (
                            <li key={job.id}>
                                <a
                                    className={styles.line}
                                    href={href(locale, jobPath(job.id))}
                                    data-hue={job.hue}
                                >
                                    <span className={styles.name}>
                                        <b>
                                            <i aria-hidden="true" />
                                            <span>{jobs(`${job.id}.name`)}</span>
                                        </b>
                                        <span className={styles.count}>
                                            {t("stops", { n: job.stops.length })}
                                        </span>
                                    </span>
                                    <span className={styles.stations}>
                                        {stationsOf(job).map((station, i) => (
                                            // The stretch of line stays with the station
                                            // it leads to, so a wrapped line never ends on it.
                                            <span
                                                key={`${station.app}-${station.part}`}
                                                className={styles.hop}
                                            >
                                                {i > 0 ? (
                                                    <span
                                                        className={styles.track}
                                                        aria-hidden="true"
                                                    />
                                                ) : null}
                                                <span className={styles.station}>
                                                    <AppTile id={station.app} size={28} />
                                                    {stationName(apps, station)}
                                                    {station.beta ? (
                                                        <span className="ls-beta">{beta}</span>
                                                    ) : null}
                                                </span>
                                            </span>
                                        ))}
                                    </span>
                                    <span className={styles.out}>{jobs(`${job.id}.outcome`)}</span>
                                    <span className={styles.go}>
                                        <Icon name="arrow-right" size={16} />
                                    </span>
                                </a>
                            </li>
                        ))}
                    </ul>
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
        </Shell>
    );
}
