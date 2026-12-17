import { getTranslations } from "next-intl/server";

import type { Locale } from "~/i18n/locales";
import { CONNECTORS, FILE_TYPE_COUNT } from "~/site/content/model";
import { Icon } from "~/site/icon";

import styles from "./blocks.module.css";

/** What goes into Knowledge, by kind of file (catalogue: connectors.fileTypes). */
export async function FileTypes({ locale }: { locale: Locale }) {
    const t = await getTranslations({ locale, namespace: "connectors" });
    return (
        <dl className={styles.types}>
            {Array.from({ length: FILE_TYPE_COUNT }, (_, i) => (
                <div key={i}>
                    <dt>{t(`fileTypes.${i}.label`)}</dt>
                    <dd>{t(`fileTypes.${i}.items`)}</dd>
                </div>
            ))}
        </dl>
    );
}

/** The connections, each with how often it syncs and whose it is (catalogue: connectors.items). */
export async function Connectors({ locale }: { locale: Locale }) {
    const t = await getTranslations({ locale, namespace: "connectors" });
    return (
        <ul className={styles.connectors} role="list">
            {CONNECTORS.map((connector, i) => (
                <li key={i}>
                    <span className={styles.connIcon}>
                        <Icon name={connector.icon} size={18} />
                    </span>
                    <div>
                        <h3>{t(`items.${i}.name`)}</h3>
                        <p>{t(`items.${i}.text`)}</p>
                    </div>
                    <span className={styles.connMeta}>
                        <span>{t(`items.${i}.kind`)}</span>
                        <span>{t(`items.${i}.scope`)}</span>
                    </span>
                </li>
            ))}
        </ul>
    );
}
