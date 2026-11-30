import { getTranslations } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { GUIDE_SECTIONS } from "~/site/content/model";
import { Icon } from "~/site/icon";
import { guidePath, href, PATHS } from "~/site/link";
import s from "~/styles/deploymentGuide.module.css";

import { CONFIG_REVISION, GUIDES, type Guide, type GuideBlock, type GuideLink } from "./content";
import { CopyButton, type CopyWords } from "./CopyButton";

/**
 * One section of the deployment guide, rendered on the server: its heading
 * and summary, its blocks (text, settings, code with a copy button, notes,
 * links), the sources it was checked against, and the way to the sections
 * before and after it.
 *
 * The section's title and group are in the page's language (guides); the
 * rest is the guide's English, marked lang="en" on a Chinese page. On the
 * docs page (`front`) the first section sits under that page's own heading:
 * its title is an h3 there, without breadcrumbs or contents.
 */
export async function GuideArticle({
    guide,
    locale,
    front = false,
}: {
    guide: Guide;
    locale: Locale;
    front?: boolean;
}) {
    const [t, guides, common] = await Promise.all([
        getTranslations({ locale, namespace: "docsPage" }),
        getTranslations({ locale, namespace: "guides" }),
        getTranslations({ locale, namespace: "common" }),
    ]);
    const english = locale === "en" ? undefined : "en";
    const title = (id: string) => guides(`${id}.title`);
    const group = guides(
        `groups.${GUIDE_SECTIONS.find(section => section.id === guide.id)?.group ?? "start"}`
    );
    const at = GUIDES.findIndex(item => item.id === guide.id);
    const previous = GUIDES[at - 1];
    const next = GUIDES[at + 1];
    const Title = front ? "h3" : "h1";
    const Heading = front ? "h4" : "h2";

    const newTab = (
        <span className="sr-only" lang={english ? locale : undefined}>
            {common("newTab")}
        </span>
    );
    const link = (item: GuideLink) =>
        item.href.startsWith("/") ? (
            <a key={item.href} className="a-inline" href={href(locale, item.href)}>
                {item.label}
                <Icon name="arrow-right" size={14} />
            </a>
        ) : (
            <a
                key={item.href}
                className="a-inline"
                href={item.href}
                target="_blank"
                rel="noopener noreferrer"
            >
                {item.label}
                <Icon name="arrow-up-right" size={14} />
                {newTab}
            </a>
        );
    const copyWords = (block: GuideBlock): CopyWords => ({
        copy: t("code.copy"),
        copied: t("code.copied"),
        done: t("code.done"),
        failed: t("code.failed"),
        name: t("code.copyLabel", { title: block.title }),
    });

    return (
        <article className={front ? `${s.article} ${s.front}` : s.article}>
            {front ? (
                <p className={s.kicker}>{group}</p>
            ) : (
                <nav className="a-crumbs" aria-label={common("nav.breadcrumb")}>
                    <a href={href(locale, PATHS.docs)}>{common("pages.docs")}</a>
                    <Icon name="chevron-right" size={12} />
                    <span>{group}</span>
                    <Icon name="chevron-right" size={12} />
                    <span aria-current="page">{title(guide.id)}</span>
                </nav>
            )}
            <Title>{title(guide.id)}</Title>
            <p className={s.summary} lang={english}>
                {guide.summary}
            </p>
            {!front && english ? (
                <p className="a-callout">
                    <Icon name="languages" />
                    <span>{t("englishNote")}</span>
                </p>
            ) : null}
            {front ? null : (
                <nav className={s.toc} aria-labelledby={`${guide.id}-toc`}>
                    <strong id={`${guide.id}-toc`}>{t("article.onThisPage")}</strong>
                    <ul>
                        {guide.blocks.map((block, i) => (
                            <li key={block.title}>
                                <a href={`#step-${i + 1}`} lang={english}>
                                    {block.title}
                                </a>
                            </li>
                        ))}
                    </ul>
                </nav>
            )}
            {guide.blocks.map((block, i) => (
                <section key={block.title} className={s.block} id={`step-${i + 1}`} lang={english}>
                    <Heading>
                        <a href={`#step-${i + 1}`}>
                            {block.title}
                            <span aria-hidden="true">#</span>
                        </a>
                    </Heading>
                    {block.body.map(paragraph => (
                        <p key={paragraph}>{paragraph}</p>
                    ))}
                    {block.rows ? (
                        <dl className={s.rows}>
                            {block.rows.map(row => (
                                <div key={row.name}>
                                    <dt>{row.name}</dt>
                                    <dd>{row.detail}</dd>
                                </div>
                            ))}
                        </dl>
                    ) : null}
                    {block.code ? (
                        <div className={s.code}>
                            <div className={s.codeBar}>
                                <span>{block.file ?? t("code.file")}</span>
                                <CopyButton text={block.code} words={copyWords(block)} />
                            </div>
                            <pre tabIndex={0} aria-label={t("code.region", { title: block.title })}>
                                <code>{block.code}</code>
                            </pre>
                        </div>
                    ) : null}
                    {block.note ? (
                        <div className={s.note}>
                            <Icon name="book-open" />
                            <p>{block.note}</p>
                        </div>
                    ) : null}
                    {block.links ? <div className={s.links}>{block.links.map(link)}</div> : null}
                </section>
            ))}
            <footer className={s.sources}>
                <strong>{t("article.sources")}</strong>
                <p>
                    {t.rich("article.checked", {
                        revision: CONFIG_REVISION,
                        code: chunks => <code>{chunks}</code>,
                    })}
                </p>
                <div className={s.links} lang={english}>
                    {guide.sources.map(link)}
                </div>
            </footer>
            <nav className={s.pager} aria-label={t("article.pager")}>
                {previous ? (
                    <a className={s.pagerPrevious} href={href(locale, guidePath(previous.id))}>
                        <small>
                            <Icon name="arrow-left" size={14} />
                            {t("article.previous")}
                        </small>
                        <span>{title(previous.id)}</span>
                    </a>
                ) : (
                    <span />
                )}
                {next ? (
                    <a className={s.pagerNext} href={href(locale, guidePath(next.id))}>
                        <small>
                            {t("article.next")}
                            <Icon name="arrow-right" size={14} />
                        </small>
                        <span>{title(next.id)}</span>
                    </a>
                ) : null}
            </nav>
        </article>
    );
}
