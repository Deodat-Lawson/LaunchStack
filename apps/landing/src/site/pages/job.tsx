import type { Metadata } from "next";
import { ArrowLeft } from "lucide-react";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { SIGN_UP_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import {
    app,
    JOBS,
    jobsThrough,
    type JobId,
    type JobModel,
    type AppId,
} from "~/site/content/model";
import { Icon } from "~/site/icon";
import { appPath, href, jobPath, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { JobStops, type JobLink, type JobStopView } from "~/site/sample/JobStops";
import { availableSamples, jobStopsLabels } from "~/site/sample/labels";
import { Shell } from "~/site/shell/Shell";

import type { PageProps } from "./types";

/*
 * A job's page, /jobs/<id> (prototype C's pageRoute). A placeholder until the
 * job pages are built: the heading, then the job stop by stop with JobStops,
 * the app's sample at each stop's step.
 */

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

/** The first stop of `job` in `appId`, for "Change here for" (from 0). */
function stationOf(job: JobModel, appId: AppId): number {
    const i = job.stops.findIndex(stop => stop.app === appId);
    return i < 0 ? 0 : i;
}

export default async function JobPage({ locale, id }: PageProps & { id: string }) {
    setRequestLocale(locale);
    const job = resolve(id);
    const [common, apps, jobs] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "jobs" }),
    ]);
    const samples = availableSamples();
    const link = (other: JobModel, stop?: number): JobLink => ({
        id: other.id,
        name: jobs(`${other.id}.name`),
        href: href(locale, jobPath(other.id, stop)),
        hue: other.hue,
        beta: other.beta,
    });
    /** A message when the catalogue has it (stop notes, step texts arrive with the content). */
    const optional = (t: typeof apps, key: string) => (t.has(key) ? t(key) : undefined);

    const stops: JobStopView[] = job.stops.map((stop, i) => {
        const model = app(stop.app);
        const step = `${stop.app}.journey.${stop.step}`;
        return {
            app: stop.app,
            step: stop.step,
            appName: apps(`${stop.app}.name`),
            appHref: href(locale, appPath(stop.app)),
            appIcon: <Icon name={model.icon} size={13} />,
            appBeta: model.beta,
            title: apps(`${step}.title`),
            ui: optional(apps, `${step}.ui`),
            text: optional(apps, `${step}.text`),
            beta: model.steps[stop.step]?.beta,
            handoff: stop.handoff ? optional(jobs, `${job.id}.stops.${i}.handoff`) : undefined,
            note: stop.note ? optional(jobs, `${job.id}.stops.${i}.note`) : undefined,
            caveat: model.caveat ? optional(apps, `${stop.app}.caveat`) : undefined,
            changes: jobsThrough(stop.app)
                .filter(other => other.id !== job.id)
                .map(other => link(other, stationOf(other, stop.app))),
            hasSample: samples.has(stop.app),
        };
    });
    const lastApp = app(job.stops[job.stops.length - 1]!.app);

    return (
        <Shell locale={locale} path={jobPath(job.id)}>
            <section className="a-pagehero">
                <div className="a-wrap">
                    <nav className="a-crumbs" aria-label={common("nav.breadcrumb")}>
                        <a
                            className="inline-flex items-center gap-1.5"
                            href={href(locale, PATHS.jobs)}
                        >
                            <ArrowLeft aria-hidden="true" size={13} />
                            {common("stops.allJobs")}
                        </a>
                    </nav>
                    <h1>{jobs(`${job.id}.name`)}</h1>
                    <p>{jobs(`${job.id}.outcome`)}</p>
                </div>
            </section>
            <section className="a-sec a-sec--flush">
                <div className="a-wrap">
                    <JobStops
                        locale={locale}
                        hue={job.hue}
                        stops={stops}
                        end={{
                            outcome: jobs(`${job.id}.outcome`),
                            step: lastApp.steps.length - 1,
                            signupHref: SIGN_UP_URL,
                            others: JOBS.filter(other => other.id !== job.id)
                                .slice(0, 4)
                                .map(other => link(other)),
                        }}
                        labels={await jobStopsLabels(locale, stops.length)}
                    />
                </div>
            </section>
        </Shell>
    );
}
