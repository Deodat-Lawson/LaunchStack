/*
 * Everything a sample needs, loaded the first time a page shows one (see
 * SampleHost): the shared sample styles, the runtime, next-intl's translator,
 * the sample's own module and its catalogue in the page's language. None of
 * this is in a page's first-load JavaScript.
 *
 * The two dynamic imports below are template strings, so the bundler makes one
 * chunk per sample file and per catalogue that exists at build time: a page
 * fetches only the sample it shows. A sample is src/samples/<id>.ts with its
 * words in src/messages/<locale>/samples/<id>.json.
 */
import "~/samples/kit.css";

import { createTranslator } from "next-intl";

import { localePath, type Locale } from "~/i18n/locales";
import {
    configure,
    D,
    mount,
    type MountedSample,
    type Sample,
    type Translate,
} from "~/samples/runtime";
import type { AppId } from "~/site/content/model";
import { appPath } from "~/site/link";

type Messages = Record<string, unknown>;

export interface LoadedSample {
    def: Sample;
    t: Translate;
}

/** The sample for `id` and its words in `locale`. Rejects when either does not exist. */
export async function loadSample(id: string, locale: Locale): Promise<LoadedSample> {
    const [module, catalogue] = await Promise.all([
        import(
            /* webpackChunkName: "sample-[request]" */
            /* webpackExclude: /(runtime|icons)\.ts$/ */
            `~/samples/${id}.ts`
        ) as Promise<{ default: Sample }>,
        import(
            /* webpackChunkName: "sample-words-[request]" */
            /* webpackInclude: /[\\/]samples[\\/][^\\/]+\.json$/ */
            `~/messages/${locale}/samples/${id}.json`
        ) as Promise<{ default: Messages }>,
    ]);
    const translate = createTranslator({
        locale,
        messages: catalogue.default as never,
        // A missing word shows its key, as the sample harness does, rather than
        // breaking the sample; the catalogue test keeps both languages complete.
        getMessageFallback: ({ key, namespace }) => `⟦${namespace ? `${namespace}.` : ""}${key}⟧`,
        onError: () => undefined,
    }) as unknown as (key: string, values?: Record<string, string | number>) => string;
    return { def: module.default, t: (key, values) => translate(key, values) };
}

/** Mount a loaded sample into `el`, in the page's language. Hand-off buttons open that app's page. */
export function mountSample(
    loaded: LoadedSample,
    id: string,
    el: HTMLElement,
    locale: Locale,
    sampleData: string
): MountedSample {
    configure({ sampleData });
    return mount(loaded.def, id, el, {
        t: loaded.t,
        locale,
        go: (app: string) => window.location.assign(localePath(locale, appPath(app as AppId))),
    });
}

/** Keep what the current step rings in view in a height-limited slot (.d-fit). */
export function fitSoon(el: HTMLElement): void {
    D.fitSoon(el);
}

/** A cancellable chain of timed steps that a page paces itself ("Play the journey"). */
export function hostTimeline() {
    return D.timeline({ host: true });
}
