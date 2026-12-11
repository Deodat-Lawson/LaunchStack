"use client";

import { useCallback, useEffect, useState, type ReactNode } from "react";

/**
 * The same page in the other language: a plain link, so it works before any
 * script runs. Once the page is running it also carries the fragment along
 * (/jobs/raise#stop-3 → /zh-CN/jobs/raise#stop-3), so you stay at the same
 * stop or section.
 */
export function LanguageLink({
    href,
    hrefLang,
    label,
    className,
    children,
}: {
    href: string;
    hrefLang: string;
    /** Says where the link goes, in the language of the page it is on. */
    label: string;
    className?: string;
    children: ReactNode;
}) {
    const [hash, setHash] = useState("");
    const update = useCallback(() => setHash(window.location.hash), []);
    useEffect(() => {
        update();
        window.addEventListener("hashchange", update);
        return () => window.removeEventListener("hashchange", update);
    }, [update]);
    return (
        <a
            href={`${href}${hash}`}
            hrefLang={hrefLang}
            aria-label={label}
            title={label}
            className={className}
            // A fragment changed without a hashchange event is still picked
            // up before the link is followed.
            onPointerDown={update}
            onFocus={update}
        >
            {children}
        </a>
    );
}
