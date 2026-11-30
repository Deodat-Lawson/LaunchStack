import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { LOCALE_PREFIX, type Locale } from "~/i18n/locales";
import { GUIDE_SECTIONS } from "~/site/content/model";
import { DeploymentGuide, type GuideWords } from "~/site/guide/DeploymentGuide";
import { GUIDES, GUIDE_INDEX_ID, guideHref, type Guide } from "~/site/guide/content";
import { legacySectionScript } from "~/site/guide/legacy";
import { CARDS, pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import type { PageProps } from "./types";

/*
 * The docs: the deployment guide, /deployment (its first section) and
 * /deployment/<section>, inside the site's shell. The guide's body stays in
 * English in both languages; its section titles and group names come from
 * the guides catalogue. Until the docs page is built around it (prototype A:
 * install commands, the guide's index, its first page), this is the guide
 * as it was, moved behind a page module so both languages serve it.
 */

/** The sections that are pages of their own under /deployment/<section>. */
export function docsStaticParams(): { section: string }[] {
    return GUIDES.filter(guide => guide.id !== GUIDE_INDEX_ID).map(guide => ({
        section: guide.id,
    }));
}

function resolve(section: string | undefined): Guide {
    const id = section ?? GUIDE_INDEX_ID;
    const guide = GUIDES.find(item => item.id === id);
    // The front page is /deployment, never /deployment/main.
    if (!guide || (section !== undefined && id === GUIDE_INDEX_ID)) notFound();
    return guide;
}

export async function docsMetadata(locale: Locale, section?: string): Promise<Metadata> {
    const guide = resolve(section);
    const [common, guides] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "guides" }),
    ]);
    const front = guide.id === GUIDE_INDEX_ID;
    const title = guides(`${guide.id}.title`);
    return pageMetadata({
        locale,
        path: guideHref(guide.id),
        title: front ? common("meta.docsTitle") : common("meta.docsSection", { title }),
        absoluteTitle: front,
        // The guide's own summaries are English, like its body.
        description: front
            ? common("meta.docsDescription")
            : locale === "en"
              ? guide.summary
              : common("meta.guideSection", { title }),
        card: CARDS.docs,
    });
}

export default async function DocsPage({ locale, section }: PageProps & { section?: string }) {
    setRequestLocale(locale);
    const guide = resolve(section);
    const guides = await getTranslations({ locale, namespace: "guides" });
    const groupOf = (item: Guide) => GUIDE_SECTIONS.find(s => s.id === item.id)?.group ?? "start";
    const words: GuideWords = {
        titles: Object.fromEntries(GUIDES.map(item => [item.id, guides(`${item.id}.title`)])),
        groups: Object.fromEntries(
            GUIDES.map(item => [item.group, guides(`groups.${groupOf(item)}`)])
        ) as GuideWords["groups"],
    };
    return (
        <>
            {guide.id === GUIDE_INDEX_ID ? (
                // Old /deployment?section=<id> links are forwarded by this script
                // before anything is painted, so it comes ahead of the shell.
                <script
                    id="legacy-section-forward"
                    dangerouslySetInnerHTML={{ __html: legacySectionScript(LOCALE_PREFIX[locale]) }}
                />
            ) : null}
            <Shell locale={locale} path={guideHref(guide.id)}>
                <DeploymentGuide guideId={guide.id} locale={locale} words={words} />
            </Shell>
        </>
    );
}
