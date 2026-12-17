import type { ReactNode } from "react";

import { cn } from "~/lib/utils";

import styles from "./blocks.module.css";

/** A section's heading (prototype A): the kicker, the title, and a line under it. */
export function SectionHead({
    kicker,
    title,
    lede,
}: {
    kicker?: string;
    title: ReactNode;
    lede?: ReactNode;
}) {
    return (
        <header className="a-sec__head">
            {kicker ? <p className="a-kicker">{kicker}</p> : null}
            <h2>{title}</h2>
            {lede ? <p>{lede}</p> : null}
        </header>
    );
}

/**
 * A band of a page (prototype A's section()): its heading, then the body, in
 * the page's column. `alt` gives it the quieter background between rules.
 */
export function Section({
    id,
    kicker,
    title,
    lede,
    alt = false,
    className,
    children,
}: {
    id?: string;
    kicker?: string;
    title: ReactNode;
    lede?: ReactNode;
    alt?: boolean;
    className?: string;
    children: ReactNode;
}) {
    return (
        <section id={id} className={cn("a-sec", alt && "a-sec--alt", styles.section, className)}>
            <div className="a-wrap">
                <SectionHead kicker={kicker} title={title} lede={lede} />
                {children}
            </div>
        </section>
    );
}
