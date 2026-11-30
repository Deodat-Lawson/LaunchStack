import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { SIGN_UP_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import { firstStopIn } from "~/site/blocks/stations";
import { app, JOBS, jobsThrough, type JobId, type JobModel } from "~/site/content/model";
import { Icon } from "~/site/icon";
import { appPath, href, jobPath, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { JobStops, type JobLink, type JobStopView } from "~/site/sample/JobStops";
import { availableSamples, jobStopsLabels } from "~/site/sample/labels";
import { Shell } from "~/site/shell/Shell";

import styles from "./job.module.css";
import type { PageProps } from "./types";

/*
 * A job's page, /jobs/<id> (prototype C's pageRoute): the job's name in its
 * line colour and what you walk away with, then the job stop by stop with
 * JobStops: the line across the top, the stop's step, note and hand-off, the
 * app's sample at that step (held still across stops of one app), "Change
 * here for" the other jobs through the same app, and the end of the line.
 * The stop is in the address (#stop-2, #end).
 */

/** How many other jobs the end of the line offers. */
const OTHERS_AT_THE_END = 4;

export function jobStaticParams(): { id: JobId }[] {
    return JOBS.map(job => ({ id: job.id }));
}

function resolve(id: string): JobModel {
    const found = JOBS.find(job => job.id === id);
    if (!found) notFound();
    return found;
}

export async function jobMetadata(locale: Locale, id: string): Promise<Metadata> {
    const job = resolve(id);
    const t = await getTranslations({ locale, namespace: "jobs" });
    return pageMetadata({
        locale,
        path: jobPath(job.id),
        title: t(`${job.id}.name`),
        description: t(`${job.id}.outcome`),
    });
}

/** The jobs after this one in the list, from the top again at the end: each page offers different ones. */
function jobsAfter(job: JobModel, count: number): JobModel[] {
    const at = JOBS.findIndex(other => other.id === job.id);
    return Array.from({ length: count }, (_, i) => JOBS[(at + 1 + i) % JOBS.length]!).filter(
        other => other.id !== job.id
    );
}

export default async function JobPage({ locale, id }: PageProps & { id: string }) {
    setRequestLocale(locale);
    const job = resolve(id);
    const [t, common, apps, jobs, site] = await Promise.all([
        getTranslations({ locale, namespace: "jobPage" }),
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "jobs" }),
        getTranslations({ locale, namespace: "site" }),
    ]);
    const samples = availableSamples();
    const link = (other: JobModel, stop?: number): JobLink => ({
        id: other.id,
        name: jobs(`${other.id}.name`),
        href: href(locale, jobPath(other.id, stop)),
        hue: other.hue,
        beta: other.beta,
    });
    /** A message the catalogue may not have for every step or stop. */
    const optional = (words: typeof apps, key: string) => (words.has(key) ? words(key) : undefined);
    /** Where a step's label is found when it is not in the app. */
    const where = {
        terminal: common("journey.inTerminal"),
        assistant: common("journey.inAssistant"),
    };

    const stops: JobStopView[] = job.stops.map((stop, i) => {
        const model = app(stop.app);
        const step = `${stop.app}.journey.${stop.step}`;
        const stepWhere = model.steps[stop.step]?.where;
        return {
            app: stop.app,
            step: stop.step,
            appName: apps(`${stop.app}.name`),
            appHref: href(locale, appPath(stop.app)),
            appIcon: <Icon name={model.icon} size={13} />,
            appBeta: model.beta,
            title: apps(`${step}.title`),
            ui: optional(apps, `${step}.ui`),
            uiWhere: stepWhere ? where[stepWhere] : undefined,
            text: optional(apps, `${step}.text`),
            beta: model.steps[stop.step]?.beta,
            handoff: stop.handoff ? optional(jobs, `${job.id}.stops.${i}.handoff`) : undefined,
            note: stop.note ? optional(jobs, `${job.id}.stops.${i}.note`) : undefined,
            caveat: model.caveat ? optional(apps, `${stop.app}.caveat`) : undefined,
            changes: jobsThrough(stop.app)
                .filter(other => other.id !== job.id)
                .map(other => link(other, firstStopIn(other, stop.app))),
            hasSample: samples.has(stop.app),
        };
    });
    const lastApp = app(job.stops[job.stops.length - 1]!.app);

    // A job that runs into a beta app, or a beta part of one, says how to turn it on.
    const betaPartApp = job.stops
        .map(stop => app(stop.app))
        .find((model, i) => model.betaPart && model.steps[job.stops[i]!.step]?.beta);
    const betaNote = job.beta
        ? site("betaNote")
        : betaPartApp
          ? apps(`${betaPartApp.id}.betaPart.note`)
          : null;

    return (
        <Shell locale={locale} path={jobPath(job.id)}>
            <section className={styles.head}>
                <div className="a-wrap">
                    <nav className={styles.crumbs} aria-label={common("nav.breadcrumb")}>
                        <a href={href(locale, PATHS.jobs)}>
                            <Icon name="map" size={13} />
                            {common("stops.allJobs")}
                        </a>
                    </nav>
                    <div className={styles.row}>
                        <div className={styles.title}>
                            <p className="c-line" data-hue={job.hue}>
                                <i aria-hidden="true" />
                                <span className={styles.kind}>
                                    {t("kind", { n: job.stops.length })}
                                </span>
                            </p>
                            <h1>{jobs(`${job.id}.name`)}</h1>
                            <p className={styles.out}>
                                <Icon name="flag" size={15} />
                                <span>{jobs(`${job.id}.outcome`)}</span>
                            </p>
                        </div>
                        {betaNote ? (
                            <p className={cn("a-callout a-callout--beta", styles.note)}>
                                <Icon name="flask-conical" size={16} />
                                <span>{betaNote}</span>
                            </p>
                        ) : null}
                    </div>
                    <JobStops
                        locale={locale}
                        hue={job.hue}
                        stops={stops}
                        end={{
                            outcome: jobs(`${job.id}.outcome`),
                            step: lastApp.steps.length - 1,
                            signupHref: SIGN_UP_URL,
                            others: jobsAfter(job, OTHERS_AT_THE_END).map(other => link(other)),
                        }}
                        labels={await jobStopsLabels(locale, stops.length)}
                    />
                </div>
            </section>
        </Shell>
    );
}
