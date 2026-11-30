import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { getTranslations, setRequestLocale } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import { Actions, CtaBand, OpenInAppLink, PageButton, SignUpLink } from "~/site/blocks/actions";
import { InstallCommands } from "~/site/blocks/InstallCommands";
import { JobRows } from "~/site/blocks/JobRows";
import { Section, SectionHead } from "~/site/blocks/Section";
import { Connectors, FileTypes } from "~/site/blocks/Sources";
import { firstStopIn } from "~/site/blocks/stations";
import { APPS, app, jobsThrough, type AppId, type AppModel } from "~/site/content/model";
import { AppTile, Icon } from "~/site/icon";
import { appFromSlug, appPath, href, jobPath, PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { hasSample, journeyLabels } from "~/site/sample/labels";
import { JourneyController, type JourneyStep } from "~/site/sample/JourneyController";
import { Shell } from "~/site/shell/Shell";
import { journeyTitles, type Words } from "~/site/words";

import styles from "./app.module.css";
import type { PageProps } from "./types";

/*
 * An app's page, /apps/<slug> (prototype A's pageApp): the hero (its tile is
 * where the card's tile lands), the journey beside the app's working sample,
 * what you walk away with, why you can check it, the blocks only some apps
 * have (Knowledge's sources, Meetings' agents, Self-hosting's install), where
 * it sits among the other apps and what it does not do, the jobs that run
 * through it, then the previous and next app in the menu's order.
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
        description: t(`${id}.lede`),
    });
}

/** The Deployment guide, as a place an app hands work to (Self-hosting → Docs). */
const DOCS_TARGET = { icon: "book-open", path: PATHS.docs } as const;

/** One hand-off, as a link to the app (or the guide) on the other side. */
function FlowLink({
    locale,
    target,
    text,
    apps,
    site,
    beta,
}: {
    locale: Locale;
    target: AppId | "docs";
    text: string;
    apps: Words;
    site: Words;
    beta: string;
}) {
    const isDocs = target === "docs";
    const model = isDocs ? null : app(target);
    return (
        <a
            className={styles.flowLink}
            href={href(locale, isDocs ? DOCS_TARGET.path : appPath(target))}
        >
            <span className={styles.flowIcon}>
                <Icon name={model ? model.icon : DOCS_TARGET.icon} size={15} />
            </span>
            <span className={styles.flowText}>
                <b>
                    {model ? apps(`${model.id}.name`) : site("deploymentGuide")}
                    {model?.beta ? <span className="ls-beta">{beta}</span> : null}
                </b>
                <small>{text}</small>
            </span>
            <span className={styles.flowGo}>
                <Icon name="arrow-right" size={14} />
            </span>
        </a>
    );
}

/** The previous or next app, as a card whose tile travels into that app's hero. */
function PagerCard({
    locale,
    model,
    dir,
    label,
    apps,
    beta,
}: {
    locale: Locale;
    model: AppModel;
    dir: "previous" | "next";
    label: string;
    apps: Words;
    beta: string;
}) {
    return (
        <a
            className={cn(styles.pagerCard, dir === "next" && styles.pagerNext)}
            href={href(locale, appPath(model.id))}
            rel={dir === "previous" ? "prev" : "next"}
        >
            <span className={styles.pagerDir}>
                {dir === "previous" ? <Icon name="arrow-left" size={14} /> : null}
                {label}
                {dir === "next" ? <Icon name="arrow-right" size={14} /> : null}
            </span>
            <span className={styles.pagerRow}>
                <AppTile id={model.id} size={36} morph />
                <span>
                    <b>
                        {apps(`${model.id}.name`)}
                        {model.beta ? <span className="ls-beta">{beta}</span> : null}
                    </b>
                    <small>{apps(`${model.id}.headline`)}</small>
                </span>
            </span>
        </a>
    );
}

export default async function AppPage({ locale, slug }: PageProps & { slug: string }) {
    setRequestLocale(locale);
    const id = resolve(slug);
    const model = app(id);
    const [t, home, apps, common, site, jobs] = await Promise.all([
        getTranslations({ locale, namespace: "appPage" }),
        getTranslations({ locale, namespace: "home" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "site" }),
        getTranslations({ locale, namespace: "jobs" }),
    ]);
    const name = apps(`${id}.name`);
    const beta = common("beta");
    const optional = (key: string) => (apps.has(key) ? apps(key) : undefined);

    const titles = journeyTitles(apps, model);
    const where = {
        terminal: common("journey.inTerminal"),
        assistant: common("journey.inAssistant"),
    };
    const steps: JourneyStep[] = model.steps.map((step, i) => ({
        title: titles[i]!,
        ui: optional(`${id}.journey.${i}.ui`),
        uiWhere: step.where ? where[step.where] : undefined,
        text: optional(`${id}.journey.${i}.text`),
        beta: step.beta,
    }));
    // Self-hosting is not a screen in the app: its line says where it runs.
    const heroWhere = model.steps.every(step => step.where === "terminal")
        ? common("journey.runsOn")
        : common("journey.inTheApp");

    const betaNote = model.beta
        ? site("betaNote")
        : model.betaPart
          ? apps(`${id}.betaPart.note`)
          : null;
    const caveat = model.caveat ? apps(`${id}.caveat`) : null;
    const openInApp = model.deeplink ? (
        <OpenInAppLink label={site("openInApp", { app: name })} path={model.deeplink} />
    ) : null;

    const index = APPS.findIndex(other => other.id === id);
    const previous = APPS[index - 1];
    const next = APPS[index + 1];
    const through = jobsThrough(id);

    const flowSide = (side: "from" | "to") => {
        const targets: (AppId | "docs")[] = side === "from" ? model.from : model.to;
        if (!targets.length)
            return (
                <p className={styles.flowNone}>
                    {apps(`${id}.${side === "from" ? "fromNone" : "toNone"}`)}
                </p>
            );
        return targets.map(target => (
            <FlowLink
                key={target}
                locale={locale}
                target={target}
                text={apps(`${id}.${side}.${target}`)}
                apps={apps}
                site={site}
                beta={beta}
            />
        ));
    };

    return (
        <Shell locale={locale} path={appPath(id)}>
            <section className={styles.hero}>
                <div className="a-wrap">
                    <nav
                        className={cn("a-crumbs", styles.crumbs)}
                        aria-label={common("nav.breadcrumb")}
                    >
                        <a href={href(locale, PATHS.home)}>{common("pages.home")}</a>
                        <Icon name="chevron-right" size={12} />
                        <span>{apps(`groups.${model.group}.name`)}</span>
                        <Icon name="chevron-right" size={12} />
                        <span aria-current="page">{name}</span>
                    </nav>
                    <div className={styles.grid}>
                        <div>
                            <p className={styles.name}>
                                <AppTile id={id} size={48} morph />
                                <span>
                                    {name}
                                    {model.beta ? <span className="ls-beta">{beta}</span> : null}
                                </span>
                            </p>
                            <h1>{apps(`${id}.headline`)}</h1>
                        </div>
                        <div className={styles.copy}>
                            <p className={styles.lede}>{apps(`${id}.lede`)}</p>
                            <p className={styles.who}>{apps(`${id}.who`)}</p>
                            <Actions className={styles.cta}>
                                <SignUpLink label={site("cta")} />
                                {openInApp}
                            </Actions>
                            <p className="a-where">
                                <span>{heroWhere}</span>
                                <code>{apps(`${id}.inApp`)}</code>
                            </p>
                        </div>
                    </div>
                    {betaNote || caveat ? (
                        <div className={styles.callouts}>
                            {betaNote ? (
                                <p className="a-callout a-callout--beta">
                                    <Icon name="flask-conical" size={16} />
                                    <span>{betaNote}</span>
                                </p>
                            ) : null}
                            {caveat ? (
                                <p className="a-callout">
                                    <Icon name="info" size={16} />
                                    <span>{caveat}</span>
                                </p>
                            ) : null}
                        </div>
                    ) : null}
                </div>
            </section>

            <Section
                id="journey"
                kicker={t("journey.kicker")}
                title={t("journey.title", { n: steps.length })}
                className={styles.journey}
            >
                <JourneyController
                    sample={hasSample(id) ? id : null}
                    locale={locale}
                    steps={steps}
                    labels={await journeyLabels(locale, titles)}
                />
            </Section>

            <Section kicker={t("outputs.kicker")} title={t("outputs.title")}>
                <ul className={styles.outputs} role="list">
                    {model.outputIcons.map((icon, i) => (
                        <li key={i}>
                            <div className={styles.output}>
                                <span className={styles.outputIcon}>
                                    <Icon name={icon} size={18} />
                                </span>
                                <h3>{apps(`${id}.outputs.${i}.title`)}</h3>
                                <p>{apps(`${id}.outputs.${i}.text`)}</p>
                            </div>
                        </li>
                    ))}
                </ul>
            </Section>

            <Section kicker={t("proof.kicker")} title={t("proof.title")}>
                <dl className={styles.proof}>
                    {Array.from({ length: model.counts.proof }, (_, i) => (
                        <div key={i}>
                            <dt>{apps(`${id}.proof.${i}.title`)}</dt>
                            <dd>{apps(`${id}.proof.${i}.text`)}</dd>
                        </div>
                    ))}
                </dl>
            </Section>

            {id === "knowledge" ? (
                <>
                    <Section kicker={t("types.kicker")} title={t("types.title")}>
                        <FileTypes locale={locale} />
                    </Section>
                    <Section
                        kicker={t("connections.kicker")}
                        title={t("connections.title")}
                        lede={t("connections.lede")}
                    >
                        <Connectors locale={locale} />
                    </Section>
                </>
            ) : null}

            {apps.has(`${id}.agents.text`) ? (
                <Section kicker={t("agents.kicker")} title={t("agents.title")}>
                    <div className={styles.note}>
                        <p className={styles.noteTag}>{apps(`${id}.agents.tagline`)}</p>
                        <p>{apps(`${id}.agents.text`)}</p>
                    </div>
                </Section>
            ) : null}

            {id === "selfhost" ? (
                <Section kicker={t("install.kicker")} title={t("install.title")}>
                    <InstallCommands
                        labels={{
                            label: site("install.label"),
                            where: site("install.where"),
                            copy: site("install.copy"),
                            copied: site("install.copied"),
                            copyFailed: site("install.copyFailed"),
                        }}
                    />
                    <p className="a-more">
                        <a className="a-inline" href={href(locale, PATHS.docs)}>
                            {t("install.guide")}
                            <Icon name="arrow-right" size={14} />
                        </a>
                    </p>
                </Section>
            ) : null}

            <section className="a-sec">
                <div className={cn("a-wrap", styles.two)}>
                    <div>
                        <SectionHead kicker={t("where.kicker")} title={t("where.title")} />
                        <div className={styles.flow}>
                            <div className={styles.flowCol}>
                                <span className={styles.flowLabel}>{site("worksWith.from")}</span>
                                {flowSide("from")}
                            </div>
                            <div className={styles.flowSelf}>
                                <AppTile id={id} size={44} />
                                <b>{name}</b>
                            </div>
                            <div className={styles.flowCol}>
                                <span className={styles.flowLabel}>{site("worksWith.to")}</span>
                                {flowSide("to")}
                            </div>
                        </div>
                    </div>
                    <div>
                        <SectionHead kicker={t("limits.kicker")} title={t("limits.title")} />
                        <ul className={styles.limits} role="list">
                            {Array.from({ length: model.counts.limits }, (_, i) => (
                                <li key={i}>
                                    <Icon name="minus" size={14} />
                                    <span>{apps(`${id}.limits.${i}`)}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                </div>
            </section>

            {through.length ? (
                <Section kicker={t("jobs.kicker")} title={t("jobs.title", { app: name })}>
                    <JobRows
                        rows={through.map(job => ({
                            job,
                            href: href(locale, jobPath(job.id, firstStopIn(job, id))),
                        }))}
                        apps={apps}
                        jobs={jobs}
                        beta={beta}
                    />
                </Section>
            ) : null}

            <nav className={cn("a-wrap", styles.pager)} aria-label={t("pager.label")}>
                {previous ? (
                    <PagerCard
                        locale={locale}
                        model={previous}
                        dir="previous"
                        label={t("pager.previous")}
                        apps={apps}
                        beta={beta}
                    />
                ) : null}
                {next ? (
                    <PagerCard
                        locale={locale}
                        model={next}
                        dir="next"
                        label={t("pager.next")}
                        apps={apps}
                        beta={beta}
                    />
                ) : null}
            </nav>

            <CtaBand
                title={model.kind === "app" ? t("band.title", { app: name }) : home("band.title")}
                text={home("band.text")}
            >
                <SignUpLink label={site("cta")} />
                {openInApp ??
                    (model.to.includes("docs") ? (
                        <PageButton locale={locale} path={PATHS.docs} label={t("install.guide")} />
                    ) : null)}
            </CtaBand>
        </Shell>
    );
}
