import type { ReactNode } from "react";

import { buttonVariants } from "~/components/ui/button";
import { APP_URL, SIGN_UP_URL } from "~/config/site";
import type { Locale } from "~/i18n/locales";
import { cn } from "~/lib/utils";
import { Icon } from "~/site/icon";
import { href } from "~/site/link";

import styles from "./blocks.module.css";

/*
 * The calls to action, as links that look like the kit's buttons: the accent
 * one that creates a workspace, and the quiet one beside it. Links that leave
 * the site (sign-up, the app) are plain <a> with absolute addresses on the
 * app's origin; links to the site's own pages go through href().
 */

const primary = cn(buttonVariants({ size: "lg" }), styles.action);
const secondary = cn(
    buttonVariants({ variant: "outline", size: "lg" }),
    "font-medium",
    styles.action
);

/** "Create a free workspace": sign-up on the app's origin. */
export function SignUpLink({ label }: { label: string }) {
    return (
        <a className={primary} href={SIGN_UP_URL}>
            {label}
            <Icon name="arrow-up-right" size={16} />
        </a>
    );
}

/** "Open Extract in your workspace": the app's own address for this app, on the app's origin. */
export function OpenInAppLink({ label, path }: { label: string; path: string }) {
    return (
        <a className={secondary} href={`${APP_URL}${path}`}>
            {label}
            <Icon name="arrow-up-right" size={14} className="size-3.5" />
        </a>
    );
}

/** A quiet button to a page of the site ("Host it yourself", "Read the deployment guide"). */
export function PageButton({
    locale,
    path,
    label,
    icon = "arrow-right",
}: {
    locale: Locale;
    path: string;
    label: string;
    icon?: string;
}) {
    return (
        <a className={secondary} href={href(locale, path)}>
            {label}
            <Icon name={icon} size={14} className="size-3.5" />
        </a>
    );
}

/** A quiet button to a place on the same page ("See the apps" → #apps). */
export function InPageButton({
    target,
    label,
    icon = "arrow-down",
}: {
    /** The id of the element to go to, without its #. */
    target: string;
    label: string;
    icon?: string;
}) {
    return (
        <a className={secondary} href={`#${target}`}>
            {label}
            <Icon name={icon} size={14} className="size-3.5" />
        </a>
    );
}

/** A row of calls to action. */
export function Actions({ children, className }: { children: ReactNode; className?: string }) {
    return <div className={cn(styles.actions, className)}>{children}</div>;
}

/**
 * The call-to-action band at the foot of a page (prototype A's ctaBand): a
 * line, the fine print under it, and the calls to action.
 */
export function CtaBand({
    title,
    text,
    children,
}: {
    title: string;
    text: string;
    children: ReactNode;
}) {
    return (
        <section className={styles.band}>
            <div className={cn("a-wrap", styles.bandIn)}>
                <div>
                    <h2>{title}</h2>
                    <p>{text}</p>
                </div>
                <Actions>{children}</Actions>
            </div>
        </section>
    );
}
