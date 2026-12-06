"use client";

import { ExternalLink } from "lucide-react";
import { useTranslations } from "next-intl";

import { useCopyText } from "~/lib/tools/copyText";
import { cn } from "~/lib/utils";

import type { CompanyDetail, ContactRoute } from "../api";
import { Citation } from "./Citation";

type Reach = Pick<CompanyDetail, "otherRoutes" | "whoDecides" | "evidence">;

/** Whether research found any way in besides an email address, or anyone who decides by title. */
export function hasOtherRoutes(company: Pick<Reach, "otherRoutes" | "whoDecides">): boolean {
    return company.otherRoutes.length > 0 || company.whoDecides.length > 0;
}

/** A page as people read it: no scheme, no trailing slash. */
function pageText(url: string): string {
    return url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
}

function RouteValue({ route }: { route: ContactRoute }) {
    if (route.kind === "phone" && route.href)
        return (
            <a href={route.href} className="text-brand-ink tabular-nums hover:underline">
                {route.value}
            </a>
        );
    if (route.kind === "page" && route.href)
        return (
            <a
                href={route.href}
                target="_blank"
                rel="noreferrer"
                className="text-brand-ink inline-flex min-w-0 items-center gap-1 hover:underline"
            >
                <span className="truncate">{pageText(route.value)}</span>
                <ExternalLink className="size-3 shrink-0" aria-hidden />
            </a>
        );
    return <span className="text-ink">{route.value}</span>;
}

/**
 * "Other ways to reach them" on the company page: each route research found
 * that is not an email (a number to call, a contact page or form, a desk it
 * named) and who decides, by title, where no name was found. Every line
 * cites its evidence like the rest of the page. Nothing when there is none.
 */
export function OtherRoutes({ company }: { company: Reach }) {
    const t = useTranslations("growth.prospects.company");
    const tc = useTranslations("growth.common");
    const word = useCopyText();
    if (!hasOtherRoutes(company)) return null;
    return (
        <>
            {company.otherRoutes.length > 0 && (
                <ul className="space-y-1.5 text-[13px]">
                    {company.otherRoutes.map(route => (
                        <li key={route.id} className="grid grid-cols-[92px_1fr] gap-x-3">
                            <span className="text-ink-3 truncate pt-px text-xs">
                                {word(route.labelCopy, route.label)}
                            </span>
                            <span className="flex min-w-0 items-baseline">
                                <RouteValue route={route} />
                                {route.cites.map(n => (
                                    <Citation key={n} n={n} evidence={company.evidence} />
                                ))}
                            </span>
                        </li>
                    ))}
                </ul>
            )}
            {company.whoDecides.length > 0 && (
                <p
                    className={cn(
                        "text-[13px]",
                        company.otherRoutes.length > 0 && "border-line-2 mt-2.5 border-t pt-2.5"
                    )}
                >
                    <span className="text-ink-3 text-xs">{t("whoDecides")}</span>{" "}
                    {company.whoDecides.map((d, i) => (
                        <span key={`${d.title}-${i}`} className="text-ink">
                            {i > 0 && tc("listSeparator")}
                            {d.title}
                            {d.cites.map(n => (
                                <Citation key={n} n={n} evidence={company.evidence} />
                            ))}
                        </span>
                    ))}
                </p>
            )}
        </>
    );
}
