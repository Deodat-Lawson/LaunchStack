import type { Metadata } from "next";
import { getTranslations, setRequestLocale } from "next-intl/server";

import { GITHUB_REPO, PRIVACY_EMAIL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { Icon } from "~/site/icon";
import { PATHS } from "~/site/link";
import { pageMetadata } from "~/site/metadata";
import { Shell } from "~/site/shell/Shell";

import { ContactForm, type ContactWords } from "./contact-form";
import s from "./contact.module.css";
import { PageBody } from "./page-body";
import type { PageProps } from "./types";

/*
 * /contact (prototype A): other ways to reach the team beside today's
 * working form. The privacy address is shown as text to copy, not as a link.
 * Words: contactPage, handed to the form as props.
 */

export async function contactMetadata(locale: Locale): Promise<Metadata> {
    const t = await getTranslations({ locale, namespace: "common" });
    return pageMetadata({
        locale,
        path: PATHS.contact,
        title: t("pages.contact"),
        description: t("meta.contact"),
    });
}

export default async function ContactPage({ locale }: PageProps) {
    setRequestLocale(locale);
    const [common, page] = await Promise.all([
        getTranslations({ locale, namespace: "common" }),
        getTranslations({ locale, namespace: "contactPage" }),
    ]);
    const words: ContactWords = {
        title: page("form.title"),
        name: page("form.name"),
        email: page("form.email"),
        emailHint: page("form.emailHint"),
        subject: page("form.subject"),
        message: page("form.message"),
        send: page("form.send"),
        sending: page("form.sending"),
        sent: page("form.sent"),
        failed: page("form.failed"),
        errors: {
            name: page("form.errors.name"),
            email: page("form.errors.email"),
            emailInvalid: page("form.errors.emailInvalid"),
            subject: page("form.errors.subject"),
            message: page("form.errors.message"),
        },
    };

    return (
        <Shell locale={locale} path={PATHS.contact}>
            <PageBody>
                <section className="a-pagehero">
                    <div className="a-wrap">
                        <p className="a-kicker">{common("pages.contact")}</p>
                        <h1>{page("title")}</h1>
                        <p>{page("lede")}</p>
                    </div>
                </section>
                <section className="a-sec a-sec--flush">
                    <div className={`a-wrap ${s.two}`}>
                        <div className={s.other}>
                            <h2>{page("other.title")}</h2>
                            <p>{page("other.tracked")}</p>
                            <p>
                                <a
                                    className="a-inline"
                                    href={`${GITHUB_REPO}/issues`}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                >
                                    {page("other.issue")}
                                    <Icon name="arrow-up-right" size={14} />
                                    <span className="sr-only">{common("newTab")}</span>
                                </a>
                            </p>
                            <p>{page("other.privacy")}</p>
                            <p className={s.address}>{PRIVACY_EMAIL}</p>
                        </div>
                        <ContactForm words={words} />
                    </div>
                </section>
            </PageBody>
        </Shell>
    );
}
