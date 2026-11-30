import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { APPS, app, type AppId } from "~/site/content/model";
import { AppTile } from "~/site/icon";
import { appFromSlug, appPath } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { hasSample, journeyLabels } from "~/site/sample/labels";
import { JourneyController, type JourneyStep } from "~/site/sample/JourneyController";
import { Shell } from "~/site/shell/Shell";
import { journeyTitles } from "~/site/words";

import type { PageProps } from "./types";

/*
 * An app's page, /apps/<slug>. A placeholder until the app pages are built
 * (prototype A's pageApp: hero, journey, outputs, proof, hand-offs, limits,
 * jobs, pager). It already carries the page's heading and the journey: the
 * app's steps beside its working sample, driven by JourneyController.
 */

export function appStaticParams(): { slug: string }[] {
    return APPS.map(model => ({ slug: model.slug }));
}

function resolve(slug: string): AppId {
    const id = appFromSlug(slug);
    if (!id) notFound();
    return id;
}

export async function appMetadata(locale: Locale, slug: string): Promise<Metadata> {
    const id = resolve(slug);
    const t = await getTranslations({ locale, namespace: "apps" });
    return pageMetadata({
        locale,
        path: appPath(id),
        title: t(`${id}.name`),
        description: t(`${id}.tagline`),
    });
}

export default async function AppPage({ locale, slug }: PageProps & { slug: string }) {
    setRequestLocale(locale);
    const id = resolve(slug);
    const model = app(id);
    const [apps, common] = await Promise.all([
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "common" }),
    ]);
    const titles = journeyTitles(apps, model);
    const steps: JourneyStep[] = titles.map((title, i) => ({
        title,
        beta: model.steps[i]?.beta,
    }));
    return (
        <Shell locale={locale} path={appPath(id)}>
            <section className="a-pagehero">
                <div className="a-wrap">
                    <p className="flex items-center gap-3 text-lg font-semibold">
                        <AppTile id={id} size={48} morph />
                        <span className="inline-flex items-center gap-2.5">
                            {apps(`${id}.name`)}
                            {model.beta ? <span className="ls-beta">{common("beta")}</span> : null}
                        </span>
                    </p>
                    <h1>{apps(`${id}.headline`)}</h1>
                </div>
            </section>
            <section className="a-sec a-sec--flush" id="journey">
                <div className="a-wrap">
                    <JourneyController
                        sample={hasSample(id) ? id : null}
                        locale={locale}
                        steps={steps}
                        labels={await journeyLabels(locale, titles)}
                    />
                </div>
            </section>
        </Shell>
    );
}
