import { getTranslations } from "next-intl/server";

import { GithubMark } from "~/app/_components/GithubMark";
import { LaunchstackMark } from "~/app/_components/LaunchstackLogo";
import { GITHUB_REPO } from "~/config/site";
import { localePath, type Locale } from "~/i18n/locales";
import { appsIn, GROUPS } from "~/site/content/model";
import { appPath, href, PATHS } from "~/site/link";

import { SearchButton } from "./search/Search";

/**
 * The year the build ran, for the copyright line (the site is rebuilt on
 * every deploy). A string, so the message does not format it as a number
 * ("2,026").
 */
const YEAR = String(new Date().getUTCFullYear());

/** The footer: every app by group, the site's pages, the legal pages, and search. */
export async function Footer({ locale }: { locale: Locale }) {
    const [t, apps] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "apps" }),
    ]);
    return (
        <footer className="a-footer">
            <div className="a-footer__in">
                <div className="a-footer__brand">
                    <a
                        className="a-brand"
                        href={href(locale, PATHS.home)}
                        aria-label={t("brand.home")}
                    >
                        <LaunchstackMark size={26} />
                        <span>Launchstack</span>
                    </a>
                    <p>{t("footer.tagline", { license: "Apache 2.0" })}</p>
                </div>
                {GROUPS.map(group => (
                    <div key={group}>
                        <h2>{apps(`groups.${group}.name`)}</h2>
                        {appsIn(group).map(model => (
                            <a key={model.id} href={href(locale, appPath(model.id))}>
                                {apps(`${model.id}.name`)}
                                {model.beta ? <span className="ls-beta">{t("beta")}</span> : null}
                            </a>
                        ))}
                    </div>
                ))}
                <div>
                    <h2>{t("footer.site")}</h2>
                    <a href={href(locale, PATHS.pricing)}>{t("pages.pricing")}</a>
                    <a href={href(locale, PATHS.docs)}>{t("pages.docs")}</a>
                    <a href={href(locale, PATHS.whatsNew)}>{t("pages.whatsNew")}</a>
                    <a href={href(locale, PATHS.contact)}>{t("pages.contact")}</a>
                    <a href={GITHUB_REPO} target="_blank" rel="noopener noreferrer">
                        <GithubMark size={14} />
                        {t("footer.github")}
                        <span className="sr-only">{t("newTab")}</span>
                    </a>
                </div>
            </div>
            <div className="a-footer__base">
                <span>{t("footer.copyright", { year: YEAR })}</span>
                <a href={href(locale, PATHS.privacy)}>{t("pages.privacy")}</a>
                <a href={href(locale, PATHS.terms)}>{t("pages.terms")}</a>
                <span className="a-footer__fill" />
                <SearchButton indexUrl={localePath(locale, "/search.json")} variant="link">
                    {t("footer.jump")}
                    <kbd className="ls-kbd">⌘K</kbd>
                </SearchButton>
            </div>
        </footer>
    );
}
