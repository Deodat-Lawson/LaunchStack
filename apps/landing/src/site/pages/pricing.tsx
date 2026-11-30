import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GithubMark } from "~/app/_components/GithubMark";
import { buttonVariants } from "~/components/ui/button";
import { GITHUB_REPO, SIGN_UP_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import { CtaBand, PageButton, SignUpLink } from "~/site/blocks/actions";
import { Faq } from "~/site/blocks/Faq";
import { Section } from "~/site/blocks/Section";
import { PLANS, PRICING_COST_COUNT } from "~/site/content/model";
import { Icon } from "~/site/icon";
import { appPath, href, PATHS } from "~/site/link";
import { CARDS, pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import { PageBody } from "./page-body";
import s from "./pricing.module.css";
import type { PageProps } from "./types";

/*
 * /pricing (prototype A): the three ways to have Launchstack side by side
 * (the hosted workspace, free and available now; self-hosted, featured;
 * managed cloud, later), what running it yourself costs, the questions, and
 * the call to action. Words: pricing (content) and pricingPage (this page's
 * layout); the columns and their buttons from PLANS in the model. The
 * questions and the band are the shared blocks (Faq, CtaBand; the band's
 * words are home.band's).
 */

export async function pricingMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.pricing,
        title: t("pages.pricing"),
        description: t("meta.pricing"),
        card: CARDS.pricing,
    });
}

export default async function PricingPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const [common, pricing, page, home, site] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "pricing" }),
        getTranslations({ locale, namespace: "pricingPage" }),
        getTranslations({ locale, namespace: "home" }),
        getTranslations({ locale, namespace: "site" }),
    ]);

    return (
        <Shell locale={locale} path={PATHS.pricing}>
            <PageBody>
                <section className="a-pagehero">
                    <div className="a-wrap">
                        <p className="a-kicker">{common("pages.pricing")}</p>
                        <h1>{pricing("headline")}</h1>
                        <p>{pricing("lede")}</p>
                    </div>
                </section>

                <section className="a-sec a-sec--flush">
                    <div className={`a-wrap ${s.plans}`}>
                        {PLANS.map(plan => {
                            const word = (key: string) => pricing(`plans.${plan.id}.${key}`);
                            return (
                                <article
                                    key={plan.id}
                                    className={cn(s.plan, plan.featured && s.featured)}
                                    aria-labelledby={`plan-${plan.id}`}
                                >
                                    <h2 id={`plan-${plan.id}`}>{word("name")}</h2>
                                    <span className={s.badge}>{word("badge")}</span>
                                    <p className={s.price}>
                                        <b>{word("price")}</b>
                                        <span>{word("per")}</span>
                                    </p>
                                    <p className={s.text}>{word("text")}</p>
                                    <ul>
                                        {Array.from({ length: plan.points }, (_, i) => (
                                            <li key={i}>
                                                <Icon name="check" size={14} />
                                                <span>{word(`points.${i}`)}</span>
                                            </li>
                                        ))}
                                    </ul>
                                    {plan.cta === "signup" ? (
                                        <a
                                            className={cn(
                                                buttonVariants({ variant: "outline" }),
                                                "h-10 w-full"
                                            )}
                                            href={SIGN_UP_URL}
                                        >
                                            {word("cta")}
                                            <Icon name="arrow-up-right" />
                                        </a>
                                    ) : plan.cta === "docs" ? (
                                        <a
                                            className={cn(
                                                buttonVariants(),
                                                "h-10 w-full font-semibold"
                                            )}
                                            href={href(locale, PATHS.docs)}
                                        >
                                            {word("cta")}
                                            <Icon name="arrow-right" />
                                        </a>
                                    ) : (
                                        <a
                                            className={cn(
                                                buttonVariants({ variant: "outline" }),
                                                "h-10 w-full"
                                            )}
                                            href={GITHUB_REPO}
                                            target="_blank"
                                            rel="noopener noreferrer"
                                        >
                                            <GithubMark size={15} />
                                            {word("cta")}
                                            <span className="sr-only">{common("newTab")}</span>
                                        </a>
                                    )}
                                </article>
                            );
                        })}
                    </div>
                </section>

                <Section
                    kicker={page("costs.kicker")}
                    title={page("costs.title")}
                    lede={page("costs.lede")}
                >
                    <dl className={s.costs}>
                        {Array.from({ length: PRICING_COST_COUNT }, (_, i) => (
                            <div key={i}>
                                <dt>{pricing(`costs.${i}.title`)}</dt>
                                <dd>{pricing(`costs.${i}.text`)}</dd>
                            </div>
                        ))}
                    </dl>
                </Section>

                <Section kicker={page("faq.kicker")} title={page("faq.title")}>
                    <Faq locale={locale} />
                </Section>

                <CtaBand title={home("band.title")} text={home("band.text")}>
                    <SignUpLink label={site("cta")} />
                    <PageButton
                        locale={locale}
                        path={appPath("selfhost")}
                        label={home("band.selfHost")}
                    />
                </CtaBand>
            </PageBody>
        </Shell>
    );
}
