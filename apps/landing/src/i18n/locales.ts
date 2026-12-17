/**
 * The site's two languages and their addresses.
 *
 * English keeps the site's addresses as they are (/pricing); Chinese has the
 * same path under /zh-CN (/zh-CN/pricing). There is no middleware and no
 * redirect by browser language: this is a static export, and each language
 * is a tree of pages of its own (app/(en) and app/(zh)/zh-CN).
 *
 * Dependency-free, so server components, client components, route handlers
 * and the tests all import it.
 */

export const LOCALES = ["en", "zh-CN"] as const;
export type Locale = (typeof LOCALES)[number];
export const DEFAULT_LOCALE: Locale = "en";

export function isLocale(value: unknown): value is Locale {
    return typeof value === "string" && (LOCALES as readonly string[]).includes(value);
}

/** What a locale's addresses start with: nothing for English, /zh-CN for Chinese. */
export const LOCALE_PREFIX: Record<Locale, string> = { en: "", "zh-CN": "/zh-CN" };

/** The Open Graph name of each locale (og:locale). */
export const OG_LOCALE: Record<Locale, string> = { en: "en_US", "zh-CN": "zh_CN" };

/** The other language: the one the language switch offers. */
export function otherLocale(locale: Locale): Locale {
    return locale === "en" ? "zh-CN" : "en";
}

/**
 * A site path in a language. `path` is the English address ("/", "/pricing",
 * "/jobs/answer#stop-2"); fragments and query strings ride along.
 *
 *   localePath("en", "/pricing")    → "/pricing"
 *   localePath("zh-CN", "/pricing") → "/zh-CN/pricing"
 *   localePath("zh-CN", "/")        → "/zh-CN"
 *   localePath("zh-CN", "/#jobs")   → "/zh-CN#jobs"
 *
 * Anything that is not a site path (an absolute URL, "#main", "mailto:") is
 * returned as it is.
 */
export function localePath(locale: Locale, path: string): string {
    if (!path.startsWith("/") || path.startsWith("//")) return path;
    const prefix = LOCALE_PREFIX[locale];
    if (!prefix) return path;
    const rest = path.replace(/^\/(?=[?#]|$)/, "");
    return `${prefix}${rest}`;
}

/** The locale an address is in, and its English path. The inverse of localePath. */
export function splitLocale(pathname: string): { locale: Locale; path: string } {
    for (const locale of LOCALES) {
        const prefix = LOCALE_PREFIX[locale];
        if (!prefix) continue;
        if (pathname === prefix || /^[?#]/.test(pathname.slice(prefix.length))) {
            return { locale, path: `/${pathname.slice(prefix.length)}` };
        }
        if (pathname.startsWith(`${prefix}/`))
            return { locale, path: pathname.slice(prefix.length) };
    }
    return { locale: DEFAULT_LOCALE, path: pathname };
}

/**
 * hreflang alternates for one page, as Next's `alternates.languages` takes
 * them: every language, plus x-default (English) for everyone else.
 */
export function languageAlternates(path: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const locale of LOCALES) out[locale] = localePath(locale, path);
    out["x-default"] = localePath(DEFAULT_LOCALE, path);
    return out;
}
