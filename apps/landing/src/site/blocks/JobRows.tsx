import { app, type JobModel } from "~/site/content/model";
import { Icon } from "~/site/icon";
import type { Words } from "~/site/words";

import styles from "./blocks.module.css";
import { stationName, stationsOf } from "./stations";

export interface JobRow {
    job: JobModel;
    /** Where the row goes: the job's page, at the stop to arrive at, in the page's language. */
    href: string;
}

/**
 * Jobs as rows (prototype A's "Start from the job"): each job's name in its
 * line colour, the apps it runs through, what you walk away with, and the
 * way into the job's page. A stop behind the Beta switch carries the tag.
 */
export function JobRows({
    rows,
    apps,
    jobs,
    beta,
}: {
    rows: JobRow[];
    /** The apps and jobs catalogues, in the page's language. */
    apps: Words;
    jobs: Words;
    /** The Beta tag's word. */
    beta: string;
}) {
    return (
        <ul className={styles.jobs} role="list">
            {rows.map(({ job, href }) => (
                <li key={job.id}>
                    <a className={styles.job} href={href} data-hue={job.hue}>
                        <span className={styles.jobName}>
                            <i aria-hidden="true" />
                            <span>{jobs(`${job.id}.name`)}</span>
                        </span>
                        <span className={styles.jobStops}>
                            {stationsOf(job).map((station, i) => (
                                // The arrow stays with the station after it, so a
                                // wrapped row never ends on an arrow.
                                <span
                                    key={`${station.app}-${station.part}`}
                                    className={styles.jobHop}
                                >
                                    {i > 0 ? (
                                        <span className={styles.jobSep}>
                                            <Icon name="arrow-right" size={12} />
                                        </span>
                                    ) : null}
                                    <span className={styles.jobStop}>
                                        <Icon name={app(station.app).icon} size={14} />
                                        {stationName(apps, station)}
                                        {station.beta ? (
                                            <span className="ls-beta">{beta}</span>
                                        ) : null}
                                    </span>
                                </span>
                            ))}
                        </span>
                        <span className={styles.jobOut}>{jobs(`${job.id}.outcome`)}</span>
                        <span className={styles.jobGo}>
                            <Icon name="arrow-right" size={16} />
                        </span>
                    </a>
                </li>
            ))}
        </ul>
    );
}
