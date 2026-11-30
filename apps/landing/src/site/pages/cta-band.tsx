import { getTranslations } from "next-intl/server";

import { buttonVariants } from "~/components/ui/button";
import { SIGN_UP_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { Icon } from "~/site/icon";
import { appPath, href } from "~/site/link";

import s from "./cta-band.module.css";

/**
 * The call to action at the foot of the pricing, docs and What's new pages
 * (prototype A's band): create a free workspace, or host it yourself. Its
 * words are in the pricing page's catalogue (pricingPage.band), the first
 * page that shows it; the button's own label is the site's (site.cta).
 */
export async function CtaBand({ locale }: { locale: Locale }) {
    const [t, site] = await Promise.all([
        getTranslations({ locale, namespace: "pricingPage" }),
        getTranslations({ locale, namespace: "site" }),
    ]);
    return (
        <section className={s.band}>
            <div className={`a-wrap ${s.in}`}>
                <div className={s.copy}>
                    <h2>{t("band.title")}</h2>
                    <p>{t("band.text")}</p>
                </div>
                <div className={s.actions}>
                    <a className={buttonVariants({ size: "lg" })} href={SIGN_UP_URL}>
                        {site("cta")}
                        <Icon name="arrow-up-right" />
                    </a>
                    <a
                        className={buttonVariants({ variant: "outline", size: "lg" })}
                        href={href(locale, appPath("selfhost"))}
                    >
                        {t("band.selfHost")}
                        <Icon name="arrow-right" />
                    </a>
                </div>
            </div>
        </section>
    );
}
