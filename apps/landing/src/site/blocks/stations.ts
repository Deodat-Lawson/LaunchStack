/**
 * A job's stations: the apps it runs through, in the order it first reaches
 * them. A stop in a beta part of an app (Brand inside Growth) is a station of
 * its own, so a page can tag exactly where a job goes into beta: "Find your
 * first buyers" runs Growth, then Brand (beta).
 */
import { app, type AppId, type JobModel } from "~/site/content/model";
import type { Words } from "~/site/words";

export interface Station {
    app: AppId;
    /** The stops here are behind the Beta apps switch (a beta app, or a beta part of one). */
    beta: boolean;
    /** The stops here are in the app's beta part (catalogue: apps.<id>.betaPart.name). */
    part: boolean;
}

/** Whether a stop of a job is behind the Beta apps switch. */
export function stopIsBeta(stop: JobModel["stops"][number]): boolean {
    const model = app(stop.app);
    return !!model.beta || !!model.steps[stop.step]?.beta;
}

export function stationsOf(job: JobModel): Station[] {
    const out: Station[] = [];
    for (const stop of job.stops) {
        const model = app(stop.app);
        const part = !!model.betaPart && !!model.steps[stop.step]?.beta;
        const beta = stopIsBeta(stop);
        if (!out.some(s => s.app === stop.app && s.part === part))
            out.push({ app: stop.app, beta, part });
    }
    return out;
}

/** A station's name: the app's, or its beta part's (Brand). */
export function stationName(apps: Words, station: Station): string {
    return apps(station.part ? `${station.app}.betaPart.name` : `${station.app}.name`);
}

/** The first stop of `job` in `id` (from 0): where a link from that app's page joins the job. */
export function firstStopIn(job: JobModel, id: AppId): number {
    const i = job.stops.findIndex(stop => stop.app === id);
    return i < 0 ? 0 : i;
}
