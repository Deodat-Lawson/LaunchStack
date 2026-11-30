import { ArrowRight, ArrowUpRight, Languages, Search } from "lucide-react";
import { getTranslations } from "next-intl/server";

import { LaunchstackMark } from "~/app/_components/LaunchstackLogo";
import { buttonVariants } from "~/components/ui/button";
import { SIGN_IN_URL, SIGN_UP_URL } from "~/config/site";
import { localePath, otherLocale, type Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import { appsIn, GROUPS } from "~/site/content/model";
import { AppTile } from "~/site/icon";
import { appPath, href, PATHS } from "~/site/link";

import { LanguageLink } from "./LanguageLink";
import { MenuPanel, MenuSearchButton, MenuToggle, ProductButton } from "./Menu";
import { SearchButton } from "./search/Search";
import { ThemeToggle } from "./ThemeToggle";

/** Which part of the site a page belongs to, for the header's current item. */
export type Section = "product" | "pricing" | "docs" | "whatsNew" | null;

/** The part of the site an English path is in. */
export function sectionOf(path: string): Section {
    if (path.startsWith("/apps/") || path === "/jobs" || path.startsWith("/jobs/"))
        return "product";
    if (path === "/pricing") return "pricing";
    if (path === "/deployment" || path.startsWith("/deployment/")) return "docs";
    if (path === "/whats-new") return "whatsNew";
    return null;
}

/**
 * The site header: the logo, the Product menu, Pricing, Docs, What's new,
 * search, the theme, the language switch, Sign in and Start free; on a phone,
 * a menu button opens the same menu with the site's other pages in it.
 *
 * A server component: everything in it is HTML from the build, and only the
 * menu, search, theme and language controls are client islands.
 */
export async function Header({ locale, path }: { locale: Locale; path: string }) {
    const [t, apps] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "apps" }),
    ]);
    const section = sectionOf(path);
    const other = otherLocale(locale);
    const indexUrl = localePath(locale, "/search.json");

    /** aria-current: "page" on the page itself, "true" on the section a page is inside. */
    const current = (target: string, own: Section) =>
        path === target ? ("page" as const) : section === own ? ("true" as const) : undefined;

    const navLink = (target: string, own: Section, label: string) => (
        <a className="a-nav__link" href={href(locale, target)} aria-current={current(target, own)}>
            {label}
        </a>
    );

    return (
        <header className="a-header">
            <div className="a-header__in">
                <a className="a-brand" href={href(locale, PATHS.home)} aria-label={t("brand.home")}>
                    <LaunchstackMark size={28} />
                    <span>Launchstack</span>
                </a>
                <nav className="a-nav" aria-label={t("nav.label")}>
                    <ProductButton label={t("nav.product")} active={section === "product"} />
                    {navLink(PATHS.pricing, "pricing", t("pages.pricing"))}
                    {navLink(PATHS.docs, "docs", t("pages.docs"))}
                    {navLink(PATHS.whatsNew, "whatsNew", t("pages.whatsNew"))}
                </nav>
                <div className="a-actions">
                    <SearchButton
                        indexUrl={indexUrl}
                        label={t("search.open")}
                        className={cn(
                            buttonVariants({ variant: "outline", size: "sm" }),
                            "a-search"
                        )}
                    >
                        <Search aria-hidden="true" className="size-[15px]" />
                        <span>{t("search.button")}</span>
                        <kbd className="ls-kbd">⌘K</kbd>
                    </SearchButton>
                    <ThemeToggle label={t("theme.toggle")} />
                    <LanguageLink
                        href={localePath(other, path)}
                        hrefLang={other}
                        label={t("language.switch")}
                        className="a-lang"
                    >
                        <Languages aria-hidden="true" className="size-4" />
                        <span lang={other}>{t("language.short")}</span>
                    </LanguageLink>
                    <a
                        className={cn(buttonVariants({ variant: "ghost" }), "a-signin")}
                        href={SIGN_IN_URL}
                    >
                        {t("nav.signIn")}
                    </a>
                    <a className={cn(buttonVariants(), "a-start font-semibold")} href={SIGN_UP_URL}>
                        {t("nav.startFree")}
                        <ArrowUpRight aria-hidden="true" className="size-3.5" />
                    </a>
                    <MenuToggle openLabel={t("nav.openMenu")} closeLabel={t("nav.closeMenu")} />
                </div>
            </div>
            <MenuPanel label={t("nav.menu")}>
                <div className="a-menu__in">
                    {GROUPS.map(group => (
                        <div className="a-menu__col" key={group}>
                            <span className="a-menu__label">{apps(`groups.${group}.name`)}</span>
                            <p className="a-menu__line">{apps(`groups.${group}.line`)}</p>
                            {appsIn(group).map(model => (
                                <a
                                    key={model.id}
                                    className="a-menu__item"
                                    href={href(locale, appPath(model.id))}
                                    aria-current={path === appPath(model.id) ? "page" : undefined}
                                >
                                    <AppTile id={model.id} size={32} />
                                    <span>
                                        <b>
                                            {apps(`${model.id}.name`)}
                                            {model.beta ? (
                                                <span className="ls-beta">{t("beta")}</span>
                                            ) : null}
                                        </b>
                                        <small>{apps(`${model.id}.headline`)}</small>
                                    </span>
                                </a>
                            ))}
                        </div>
                    ))}
                </div>
                <div className="a-menu__foot">
                    <span>{t("nav.notSure")}</span>
                    <a href={href(locale, PATHS.jobs)}>
                        {t("nav.startFromJob")}
                        <ArrowRight aria-hidden="true" size={14} />
                    </a>
                    <span className="a-menu__site">
                        <a href={href(locale, PATHS.pricing)}>{t("pages.pricing")}</a>
                        <a href={href(locale, PATHS.docs)}>{t("pages.docs")}</a>
                        <a href={href(locale, PATHS.whatsNew)}>{t("pages.whatsNew")}</a>
                        <a href={href(locale, PATHS.contact)}>{t("pages.contact")}</a>
                        <a href={SIGN_IN_URL}>{t("nav.signIn")}</a>
                        <LanguageLink
                            href={localePath(other, path)}
                            hrefLang={other}
                            label={t("language.switch")}
                        >
                            <Languages aria-hidden="true" size={14} />
                            <span lang={other}>{t("language.short")}</span>
                        </LanguageLink>
                        <MenuSearchButton>
                            <Search aria-hidden="true" size={14} />
                            {t("search.button")}
                        </MenuSearchButton>
                    </span>
                </div>
            </MenuPanel>
        </header>
    );
}
