import type { ReactNode } from "react";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { localePath, type Locale } from "~/i18n/locales";

import { Footer } from "./Footer";
import { Header } from "./Header";
import { SearchRoot } from "./search/Search";
import type { SearchLabels } from "./search/types";

/**
 * The frame every page sits in: the skip link (the first thing Tab reaches),
 * the header, the page in <main id="main">, the footer, and search.
 *
 *   <Shell locale={locale} path="/pricing">…the page…</Shell>
 *
 * `path` is the page's English address ("/", "/apps/extract"). The header
 * marks where the page is from it, and the language switch goes to the same
 * path in the other language.
 */
export async function Shell({
    locale,
    path,
    children,
}: {
    locale: Locale;
    path: string;
    children: ReactNode;
}) {
    setRequestLocale(locale);
    const t = await getTranslations({ locale, namespace: "common" });
    const [emptyBefore = "", emptyAfter = ""] = t("search.empty", { query: "\u0001" }).split(
        "\u0001"
    );
    const labels: SearchLabels = {
        title: t("search.title"),
        placeholder: t("search.placeholder"),
        inputLabel: t("search.inputLabel"),
        results: t("search.results"),
        emptyBefore,
        emptyAfter,
        toMove: t("search.toMove"),
        toOpen: t("search.toOpen"),
        loading: t("search.loading"),
        failed: t("search.failed"),
        close: t("search.close"),
        escKey: t("search.escKey"),
    };
    return (
        <>
            <a className="a-skip" href="#main">
                {t("skipToContent")}
            </a>
            <Header locale={locale} path={path} />
            <main id="main" tabIndex={-1}>
                {children}
            </main>
            <Footer locale={locale} />
            <SearchRoot indexUrl={localePath(locale, "/search.json")} labels={labels} />
        </>
    );
}
