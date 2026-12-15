/**
 * Language links: `/zh-CN/<page>` and `/en/<page>` open `<page>` in that
 * language and remember it, so a link can be handed to someone in the
 * language they read (`https://<domain>/zh-CN` for a reader in China). Any
 * page works, `/zh-CN` alone included.
 *
 * The prefix is not part of the app's addresses. The middleware records the
 * choice in the `ls-locale` cookie, exactly as the language menu does, and
 * redirects to the page itself, so every link and bookmark inside the app
 * stays the same in every language (./README.md). Dependency-free: the
 * middleware imports it.
 */

import { LOCALES, LOCALE_COOKIE, formatLocaleChoice, type Locale } from "./locales";

/** As long as the language menu keeps its choice (./client.ts). */
const ONE_YEAR_SECONDS = 60 * 60 * 24 * 365;

export interface LanguageLink {
    locale: Locale;
    /** The page the link names, always a path on this origin. */
    pathname: string;
}

/**
 * The language and page a path names, or null when its first segment is not
 * a language code. Codes match in any case (`/zh-cn` is what people type).
 */
export function parseLanguageLink(pathname: string): LanguageLink | null {
    const match = /^\/([^/]+)(.*)$/.exec(pathname);
    if (!match) return null;
    const [, segment = "", rest = ""] = match;
    const locale = LOCALES.find(l => l.code.toLowerCase() === segment.toLowerCase())?.code;
    if (!locale) return null;
    // `/zh-CN` and `/zh-CN/` both mean the front door. Extra leading slashes
    // are dropped: Next sends a same-origin redirect as a relative Location,
    // and `//evil.example` there would be read as another host.
    return { locale, pathname: `/${rest.replace(/^[/\\]+/, "")}` };
}

/** The cookie a language link sets: the choice, made now. */
export function languageLinkCookie(locale: Locale, at: number, secure: boolean) {
    return {
        name: LOCALE_COOKIE,
        value: formatLocaleChoice({ locale, at }),
        // Host-only, where the menu writes on the shared domain: a browser
        // holding both reads the newer (parseLocaleChoice), and this one is
        // newer. Not httpOnly — the workspace reads it to save the choice to
        // the person's account (PreferenceSync).
        path: "/",
        maxAge: ONE_YEAR_SECONDS,
        sameSite: "lax" as const,
        secure,
    };
}
