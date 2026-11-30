import type { ReactNode } from "react";

import type { Locale } from "~/i18n/locales";
import { Shell } from "~/site/shell/Shell";
import styles from "~/styles/legal.module.css";

export { styles as legalStyles };

interface LegalPageProps {
    locale: Locale;
    /** The page's English path (/privacy, /terms). */
    path: string;
    eyebrow: string;
    title: string;
    /** When this page's current text took effect, e.g. "October 17, 2026". */
    effective: string;
    /** One plain-language paragraph shown above the full text. */
    summary: ReactNode;
    children: ReactNode;
}

/**
 * The frame of the Privacy Policy and Terms of Service: the site's shell, a
 * short hero with the effective date, then a single reading column. Google's
 * OAuth brand review fetches these pages, so they must render without
 * JavaScript and without signing in: everything here is server-rendered HTML.
 *
 * The text is English in both languages (the English text is the binding
 * one); the eyebrow and the effective line are still the English they were
 * before the site had two languages, and belong in the legal pages'
 * catalogue (legalPage) with the Chinese note.
 */
export function LegalPage({
    locale,
    path,
    eyebrow,
    title,
    effective,
    summary,
    children,
}: LegalPageProps) {
    return (
        <Shell locale={locale} path={path}>
            <section className="a-pagehero">
                <div className="a-wrap">
                    <p className="a-kicker">{eyebrow}</p>
                    <h1>{title}</h1>
                    <span className={styles.meta}>Effective {effective}</span>
                </div>
            </section>
            <div className="a-wrap">
                <article className={styles.legal}>
                    <div className={styles.legalSummary}>{summary}</div>
                    {children}
                </article>
            </div>
        </Shell>
    );
}
