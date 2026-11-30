import type { ReactNode } from "react";

import s from "./page.module.css";

/**
 * The content of the pricing, docs, What's new, contact, legal and
 * not-found pages, inside the shell's <main>: see page.module.css.
 */
export function PageBody({ children }: { children: ReactNode }) {
    return <div className={s.page}>{children}</div>;
}
