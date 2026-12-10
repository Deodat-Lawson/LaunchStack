"use client";

import { forwardRef, type AnchorHTMLAttributes } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { useOptionalToolNav } from "~/components/tool-app/nav";
import { toolTabHref } from "~/lib/tool-app/locations";

/**
 * A link to another Vantage screen ("/weekly-brief?…", "/context?…"): inside
 * the tab it moves the tab; mounted bare (a test, a harness) it is the tab's
 * shareable URL.
 */
export const WeekLink = forwardRef<
    HTMLAnchorElement,
    Omit<AnchorHTMLAttributes<HTMLAnchorElement>, "href"> & { href: string }
>(function WeekLink({ href, ...rest }, ref) {
    const nav = useOptionalToolNav();
    return nav ? (
        <ToolLink ref={ref} href={href} {...rest} />
    ) : (
        <a ref={ref} href={toolTabHref("vantage", href)} {...rest} />
    );
});
