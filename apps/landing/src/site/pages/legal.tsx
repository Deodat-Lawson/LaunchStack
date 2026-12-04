import type { ReactNode } from "react";
import { getTranslations } from "next-intl/server";

import {
    Table,
    TableBody,
    TableCell,
    TableHead,
    TableHeader,
    TableRow,
} from "~/components/ui/table";
import { APP_URL, GITHUB_REPO, PRIVACY_EMAIL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { Icon } from "~/site/icon";
import type { LegalBlock, LegalDocument } from "~/site/legal/content";
import { href, PATHS } from "~/site/link";
import { Shell } from "~/site/shell/Shell";
import styles from "~/styles/legal.module.css";

import { PageBody } from "./page-body";

/*
 * The frame of the Privacy Policy and the Terms of Service (prototype A's
 * legal page): the page's heading and when the text took effect, then the
 * text itself, its contents first. The text is English in both languages
 * (src/site/legal/content.ts); a Chinese page says above it that the English
 * text is the binding one.
 *
 * Google's OAuth brand review fetches these pages, so they must render
 * without JavaScript and without signing in: everything here is
 * server-rendered HTML, and none of it is a client component.
 */

const MONTHS = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];

/**
 * A date as src/config/site.ts writes it ("October 17, 2026"), read at build
 * time so each language can format it. A date in any other form fails the
 * build rather than showing a wrong one.
 */
export function effectiveDate(text: string): Date {
    const match = /^([A-Z][a-z]+) (\d{1,2}), (\d{4})$/.exec(text);
    const month = match ? MONTHS.indexOf(match[1]!) : -1;
    if (!match || month < 0) throw new Error(`Not a date like "October 17, 2026": ${text}`);
    return new Date(Date.UTC(Number(match[3]), month, Number(match[2])));
}

type Values = Record<string, string>;

/** Fills the {name} values into a piece of text. An unknown name fails the build. */
function fill(text: string, values: Values): string {
    return text.replace(/\{(\w+)\}/g, (_, name: string) => {
        const value = values[name];
        if (value === undefined)
            throw new Error(`Legal text asks for {${name}}, which has no value`);
        return value;
    });
}

const INLINE = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;

/** The text's inline markup (see src/site/legal/content.ts) as HTML. */
function inline(text: string, values: Values): ReactNode[] {
    const out: ReactNode[] = [];
    let last = 0;
    for (const match of text.matchAll(INLINE)) {
        const at = match.index;
        if (at > last) out.push(fill(text.slice(last, at), values));
        const [whole, bold, code, label, target] = match;
        if (bold !== undefined) out.push(<strong key={at}>{fill(bold, values)}</strong>);
        else if (code !== undefined) out.push(<code key={at}>{code}</code>);
        else {
            const url = fill(target!, values);
            out.push(
                /^https?:/.test(url) ? (
                    <a key={at} href={url} target="_blank" rel="noopener noreferrer">
                        {fill(label!, values)}
                    </a>
                ) : (
                    <a key={at} href={url}>
                        {fill(label!, values)}
                    </a>
                )
            );
        }
        last = at + whole.length;
    }
    if (last < text.length) out.push(fill(text.slice(last), values));
    return out;
}

function Block({ block, values }: { block: LegalBlock; values: Values }) {
    switch (block.kind) {
        case "p":
            return <p>{inline(block.text, values)}</p>;
        case "h3":
            return <h3>{inline(block.text, values)}</h3>;
        case "ul":
            return (
                <ul>
                    {block.items.map(item => (
                        <li key={item}>{inline(item, values)}</li>
                    ))}
                </ul>
            );
        case "table":
            return (
                <div className={styles.table}>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                {block.head.map(cell => (
                                    <TableHead key={cell}>{cell}</TableHead>
                                ))}
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {block.rows.map(row => (
                                <TableRow key={row[0]}>
                                    {row.map((cell, i) => (
                                        <TableCell key={i}>{inline(cell, values)}</TableCell>
                                    ))}
                                </TableRow>
                            ))}
                        </TableBody>
                    </Table>
                </div>
            );
    }
}

interface LegalPageProps {
    locale: Locale;
    /** The page's English path (/privacy, /terms). */
    path: string;
    title: string;
    /** When the text took effect, as src/config/site.ts writes it ("October 17, 2026"). */
    effective: string;
    document: LegalDocument;
}

export async function LegalPage({ locale, path, title, effective, document }: LegalPageProps) {
    const t = await getTranslations({ locale, namespace: "legalPage" });
    const values: Values = {
        appHost: new URL(APP_URL).host,
        privacyEmail: PRIVACY_EMAIL,
        mailto: `mailto:${PRIVACY_EMAIL}`,
        privacyPage: href(locale, PATHS.privacy),
        license: `${GITHUB_REPO}/blob/main/LICENSE`,
    };
    // The text is English on every page; say so to the browser on the Chinese ones.
    const english = locale === "en" ? undefined : "en";

    return (
        <Shell locale={locale} path={path}>
            <PageBody>
                <section className="a-pagehero">
                    <div className="a-wrap">
                        <p className="a-kicker">{t("kicker")}</p>
                        <h1>{title}</h1>
                    </div>
                </section>
                <section className="a-sec a-sec--flush">
                    <div className="a-wrap">
                        <div className={styles.page}>
                            <p className={styles.meta}>
                                {t("effective", { date: effectiveDate(effective) })}
                            </p>
                            {english ? (
                                <p className="a-callout">
                                    <Icon name="info" />
                                    <span>{t("englishNote")}</span>
                                </p>
                            ) : null}
                            <article className={styles.legal}>
                                <div className={styles.summary} lang={english}>
                                    <p>{inline(document.summary, values)}</p>
                                </div>
                                <nav className={styles.contents} aria-label={t("contents")}>
                                    <p className={styles.contentsLabel} aria-hidden="true">
                                        {t("contents")}
                                    </p>
                                    <ol lang={english}>
                                        {document.sections.map(section => (
                                            <li key={section.id}>
                                                <a href={`#${section.id}`}>
                                                    {section.title.replace(/^\d+\.\s+/, "")}
                                                </a>
                                            </li>
                                        ))}
                                    </ol>
                                </nav>
                                {document.sections.map(section => (
                                    <section key={section.id} lang={english}>
                                        <h2 id={section.id}>{section.title}</h2>
                                        {section.blocks.map((block, i) => (
                                            <Block key={i} block={block} values={values} />
                                        ))}
                                    </section>
                                ))}
                            </article>
                        </div>
                    </div>
                </section>
            </PageBody>
        </Shell>
    );
}
