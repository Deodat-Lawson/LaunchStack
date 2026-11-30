/**
 * next-intl's per-request configuration (wired in next.config.ts).
 *
 * The site is a static export with no middleware, so the locale is never read
 * from a request: each tree of pages knows its own. app/(en) renders English
 * and app/(zh)/zh-CN renders Chinese; their layouts and pages call
 * setRequestLocale, and server components pass the locale explicitly too
 * (getTranslations({ locale, namespace })).
 *
 * Only `import type` from "next-intl" here: its main entry also exports the
 * client provider, and a value import from a server file puts that provider
 * (and the whole message formatter) into every page's JavaScript.
 */
import type { IntlError } from "next-intl";
import { getRequestConfig } from "next-intl/server";

import { DEFAULT_LOCALE, isLocale } from "./locales";
import { loadMessages } from "./messages";

/**
 * A missing or broken message fails `next build`, naming the key, rather than
 * shipping a page that shows a key path. In development it is logged.
 */
function onError(error: IntlError): void {
    if (process.env.NODE_ENV === "production") throw error;
    console.error(error);
}

export default getRequestConfig(async ({ requestLocale }) => {
    const requested = await requestLocale;
    const locale = isLocale(requested) ? requested : DEFAULT_LOCALE;
    return {
        locale,
        messages: loadMessages(locale),
        // Fixed, so a build renders the same dates wherever it runs.
        timeZone: "UTC",
        onError,
    };
});
