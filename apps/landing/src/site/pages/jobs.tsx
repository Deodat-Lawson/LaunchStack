import type { Metadata } from "next";
import { ArrowRight } from "lucide-react";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { JOBS } from "~/site/content/model";
import { href, jobPath, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import type { PageProps } from "./types";

/*
 * /jobs: the ten jobs as a list. A placeholder until the jobs page is built:
 * the heading and a plain link to each job's page.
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
    const [common, jobs] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "jobs" }),
    ]);
    return (
        <Shell locale={locale} path={PATHS.jobs}>
            <section className="a-pagehero">
                <div className="a-wrap">
                    <h1>{common("pages.jobs")}</h1>
                </div>
            </section>
            <section className="a-sec a-sec--flush">
                <ul className="a-wrap flex flex-col gap-3">
                    {JOBS.map(job => (
                        <li key={job.id}>
                            <a className="a-inline" href={href(locale, jobPath(job.id))}>
                                {jobs(`${job.id}.name`)}
                                <ArrowRight aria-hidden="true" size={14} />
                            </a>
                            <p className="text-ink-3">{jobs(`${job.id}.outcome`)}</p>
                        </li>
                    ))}
                </ul>
            </section>
        </Shell>
    );
}
