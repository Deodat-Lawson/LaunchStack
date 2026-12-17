import { getTranslations } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { app, FAQS } from "~/site/content/model";
import { Icon } from "~/site/icon";
import { appPath, href, PATHS } from "~/site/link";

import styles from "./blocks.module.css";

/**
 * The questions (catalogue: faq), each answer with the pages that back it.
 * Plain <details>: it opens and closes without JavaScript, by mouse or
 * keyboard.
 */
export async function Faq({ locale }: { locale: Locale }) {
    const [faq, apps, common] = await Promise.all([
        getTranslations({ locale, namespace: "faq" }),
        getTranslations({ locale, namespace: "apps" }),
        getTranslations({ locale, namespace: "common" }),
    ]);
    return (
        <div className={styles.faq}>
            {FAQS.map((item, i) => (
                <details key={i}>
                    <summary>
                        {faq(`items.${i}.q`)}
                        <Icon name="plus" size={16} />
                    </summary>
                    <p>{faq(`items.${i}.a`)}</p>
                    <p className={styles.cites}>
                        <span>{faq("readMore")}</span>
                        {item.cite.map(target =>
                            target === "pricing" ? (
                                <a
                                    key={target}
                                    className={styles.cite}
                                    href={href(locale, PATHS.pricing)}
                                >
                                    <Icon name="tag" size={12} />
                                    {common("pages.pricing")}
                                </a>
                            ) : (
                                <a
                                    key={target}
                                    className={styles.cite}
                                    href={href(locale, appPath(target))}
                                >
                                    <Icon name={app(target).icon} size={12} />
                                    {apps(`${target}.name`)}
                                </a>
                            )
                        )}
                    </p>
                </details>
            ))}
        </div>
    );
}
