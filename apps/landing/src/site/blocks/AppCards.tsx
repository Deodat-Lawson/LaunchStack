import type { Locale } from "~/i18n/locales";
import { appsIn, type AppId, type GroupId } from "~/site/content/model";
import { AppTile, Icon } from "~/site/icon";
import { appPath, href } from "~/site/link";
import type { Words } from "~/site/words";

import styles from "./blocks.module.css";

/**
 * An app as a card (prototype A's appCard): its tile, name, headline, and the
 * way in. The tile carries the app's transition name, so it travels into the
 * app page's hero; a page may show only one card per app.
 */
export function AppCard({
    locale,
    id,
    apps,
    beta,
}: {
    locale: Locale;
    id: AppId;
    apps: Words;
    /** The Beta tag's word, when the app is behind the Beta switch. */
    beta?: string;
}) {
    return (
        <a className={styles.card} href={href(locale, appPath(id))}>
            <AppTile id={id} size={40} morph />
            <span className={styles.cardBody}>
                <b>
                    {apps(`${id}.name`)}
                    {beta ? <span className="ls-beta">{beta}</span> : null}
                </b>
                <span>{apps(`${id}.headline`)}</span>
            </span>
            <span className={styles.cardGo}>
                <Icon name="arrow-right" size={16} />
            </span>
        </a>
    );
}

/** The apps of each group, the group's name and line beside its cards. */
export function AppGroups({
    locale,
    groups,
    apps,
    beta,
}: {
    locale: Locale;
    groups: GroupId[];
    apps: Words;
    beta: string;
}) {
    return (
        <div>
            {groups.map(group => (
                <div className={styles.group} key={group}>
                    <div>
                        <h3>{apps(`groups.${group}.name`)}</h3>
                        <p>{apps(`groups.${group}.line`)}</p>
                    </div>
                    <ul className={styles.cards} role="list">
                        {appsIn(group).map(model => (
                            <li key={model.id}>
                                <AppCard
                                    locale={locale}
                                    id={model.id}
                                    apps={apps}
                                    beta={model.beta ? beta : undefined}
                                />
                            </li>
                        ))}
                    </ul>
                </div>
            ))}
        </div>
    );
}
