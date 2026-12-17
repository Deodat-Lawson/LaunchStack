/**
 * Server helpers for the sample components: their words in a language, and
 * which apps have a sample. Page modules call these and pass the results to
 * SampleHost, JourneyController and JobStops as props (the words travel to
 * the browser only as the strings those components show).
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { getTranslations } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { APPS, type AppId } from "~/site/content/model";

import type { JobStopsLabels } from "./JobStops";
import type { JourneyLabels } from "./JourneyController";
import type { SampleLabels } from "./SampleHost";

/** The frame words every sample uses (common.sample). */
export async function sampleLabels(locale: Locale): Promise<SampleLabels> {
    const t = await getTranslations({ locale, namespace: "common" });
    return { data: t("sample.data"), loading: t("sample.loading"), failed: t("sample.failed") };
}

/** JourneyController's words, with one "Step n of N · title" per step. */
export async function journeyLabels(locale: Locale, titles: string[]): Promise<JourneyLabels> {
    const t = await getTranslations({ locale, namespace: "common" });
    return {
        play: t("journey.play"),
        stop: t("journey.stop"),
        previous: t("journey.previous"),
        next: t("journey.next"),
        positions: titles.map((title, i) =>
            t("journey.position", { n: i + 1, total: titles.length, title })
        ),
        inTheApp: t("journey.inTheApp"),
        beta: t("beta"),
        sample: await sampleLabels(locale),
    };
}

/** JobStops' words, with one "Stop n of N" per stop. */
export async function jobStopsLabels(locale: Locale, stops: number): Promise<JobStopsLabels> {
    const t = await getTranslations({ locale, namespace: "common" });
    return {
        line: t("stops.line"),
        positions: Array.from({ length: stops }, (_, i) =>
            t("stops.position", { n: i + 1, total: stops })
        ),
        inTheApp: t("stops.inTheApp"),
        changeHere: t("stops.changeHere"),
        next: t("stops.next"),
        finish: t("stops.finish"),
        previous: t("stops.previous"),
        endOfLine: t("stops.endOfLine"),
        whatYouHave: t("stops.whatYouHave"),
        walkAway: t("stops.walkAway"),
        doItYourself: t("stops.doItYourself"),
        anotherJob: t("stops.anotherJob"),
        backOneStop: t("stops.backOneStop"),
        beta: t("beta"),
        sample: await sampleLabels(locale),
    };
}

const SAMPLES_DIR = path.join(process.cwd(), "src/samples");

/**
 * The apps that have a sample (src/samples/<id>.ts), read when the page is
 * built. A page shows a sample only for these, so an app whose sample has not
 * been written yet shows its steps without an empty frame.
 */
export function hasSample(id: AppId): boolean {
    return existsSync(path.join(SAMPLES_DIR, `${id}.ts`));
}

export function availableSamples(): Set<AppId> {
    return new Set(APPS.map(model => model.id).filter(hasSample));
}
