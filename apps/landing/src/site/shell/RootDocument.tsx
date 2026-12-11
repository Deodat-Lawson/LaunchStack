import "@launchstack/design-tokens/tokens.css";
import "~/styles/tailwind.css";
import "~/styles/site.css";

import type { ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { THEME_BOOT_SCRIPT } from "@launchstack/design-tokens/theme";
import { ThemeProvider } from "next-themes";

import { ThemeChoiceSync } from "~/app/_components/ThemeChoiceSync";
import { inter, jetbrainsMono } from "~/app/fonts";
import { SITE_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";

/**
 * Back and Forward between the site's pages play the page transition the
 * other way round. Cross-document view transitions only: `pagereveal` and
 * transition types are Chromium's, and elsewhere this does nothing.
 */
const TRANSITION_DIRECTION_SCRIPT = `(function(){try{addEventListener("pagereveal",function(e){var t=e.viewTransition,a=window.navigation&&navigation.activation;if(!t||!a||a.navigationType!=="traverse"||!a.from||!a.entry)return;if(a.entry.index<a.from.index)t.types.add("back")})}catch(e){}})();`;

/** What every page of both languages shares: the base URL, the icons, the site name. */
export const rootMetadata: Metadata = {
    metadataBase: new URL(SITE_URL),
    applicationName: "Launchstack",
    // Both files are the Launchstack mark. The SVG is listed first so browsers
    // that support it render the logo crisply at any density; favicon.ico is
    // the multi-resolution raster fallback (see public/icon.svg).
    icons: [
        { rel: "icon", url: "/icon.svg", type: "image/svg+xml" },
        { rel: "icon", url: "/favicon.ico", sizes: "any" },
    ],
};

export const rootViewport: Viewport = {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
};

/**
 * The document around a page: <html lang>, the fonts, the tokens and the
 * site's styles, the theme. Each language's root layout renders it (the site
 * has two root layouts, app/(en) and app/(zh)), and so does the English 404.
 */
export function RootDocument({ locale, children }: { locale: Locale; children: ReactNode }) {
    return (
        <html
            lang={locale}
            className={`${inter.variable} ${jetbrainsMono.variable}`}
            suppressHydrationWarning
        >
            {/* The App Router root document (both root layouts and the English
                404 render it), where a plain <head> is right; next/head is the
                Pages Router's. */}
            {/* eslint-disable-next-line @next/next/no-head-element */}
            <head>
                {/* A theme picked in the app shows here too: see design-tokens/theme.ts. */}
                <script dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }} />
                <script dangerouslySetInnerHTML={{ __html: TRANSITION_DIRECTION_SCRIPT }} />
            </head>
            <body suppressHydrationWarning>
                {/*
                  data-theme on <html> is the one dark-mode mechanism: the
                  stylesheets key off [data-theme="dark"] and Tailwind's
                  darkMode selector matches the same attribute.
                */}
                <ThemeProvider attribute="data-theme" defaultTheme="dark" enableSystem>
                    <ThemeChoiceSync />
                    {children}
                </ThemeProvider>
            </body>
        </html>
    );
}
