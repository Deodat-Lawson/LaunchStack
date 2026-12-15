"use client";

import { ChevronLeft, ChevronRight } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useMemo, type ReactNode } from "react";

import { useToolSearchParams } from "~/components/tool-app/nav";
import { ToolLink } from "~/components/tool-app/ToolLink";
import { Button } from "~/components/ui/button";

import { useAccelerators } from "../_lib/context";
import { visiblePrograms } from "../_lib/list";
import { programPath } from "../_lib/screens";
import { useTracker } from "../_lib/tracker";

/**
 * The Program's place in the list it was opened from, with the one before and
 * after: the same filters and order, read from the same query, so stepping
 * through never loses the list. Hidden when the Program is not in that list.
 */
export function ProgramPager({ id }: { id: string }) {
    const t = useTranslations("accelerators.pager");
    const format = useFormatter();
    const locale = useLocale();
    const params = useToolSearchParams();
    const { home } = useAccelerators();
    const { opportunities } = useTracker();
    const query = params.toString();
    const today = new Date().toISOString().slice(0, 10);
    const list = useMemo(
        () =>
            home
                ? visiblePrograms(
                      home,
                      new URLSearchParams(query),
                      opportunities ?? [],
                      locale,
                      today
                  )
                : [],
        [home, query, opportunities, locale, today]
    );
    const index = list.findIndex(view => view.program.id === id);
    if (index < 0 || list.length < 2) return null;
    const previous = list[index - 1];
    const next = list[index + 1];
    const hrefFor = (programId: string) => `${programPath(programId)}${query ? `?${query}` : ""}`;
    return (
        <nav aria-label={t("label")} className="flex items-center gap-1">
            <span className="text-ink-3 mr-1 text-xs tabular-nums">
                {t("position", {
                    index: format.number(index + 1),
                    total: format.number(list.length),
                })}
            </span>
            <Step
                href={previous ? hrefFor(previous.program.id) : null}
                label={previous ? t("previous", { name: previous.program.name }) : t("first")}
            >
                <ChevronLeft className="size-4" />
            </Step>
            <Step
                href={next ? hrefFor(next.program.id) : null}
                label={next ? t("next", { name: next.program.name }) : t("last")}
            >
                <ChevronRight className="size-4" />
            </Step>
        </nav>
    );
}

function Step({
    href,
    label,
    children,
}: {
    href: string | null;
    label: string;
    children: ReactNode;
}) {
    if (!href)
        return (
            <Button
                type="button"
                variant="outline"
                size="icon"
                className="size-7"
                disabled
                aria-label={label}
            >
                {children}
            </Button>
        );
    return (
        <Button asChild variant="outline" size="icon" className="size-7">
            <ToolLink href={href} replace aria-label={label} title={label}>
                {children}
            </ToolLink>
        </Button>
    );
}
