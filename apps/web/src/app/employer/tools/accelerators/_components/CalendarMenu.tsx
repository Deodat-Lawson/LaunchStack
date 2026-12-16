"use client";

import { CalendarPlus, Download, ExternalLink } from "lucide-react";
import { useFormatter, useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import {
    DropdownMenu,
    DropdownMenuContent,
    DropdownMenuItem,
    DropdownMenuLabel,
    DropdownMenuSeparator,
    DropdownMenuTrigger,
} from "~/components/ui/dropdown-menu";
import { cn } from "~/lib/utils";

import { downloadIcs, googleCalendarHref, type CalendarEntry } from "../_lib/calendar";

/**
 * Adds dates to the user's own calendar: one date through Google Calendar's
 * "add event" page, or every entry as an .ics file any calendar imports.
 * Nothing is sent anywhere until the user saves it in their calendar.
 */
export function CalendarMenu({
    entries,
    google,
    filename,
    label,
    compact = false,
    className,
}: {
    entries: readonly CalendarEntry[];
    /**
     * The one date Google Calendar adds, since its page takes one event. Defaults
     * to the only entry when there is one; with several and none named, only the file.
     */
    google?: CalendarEntry;
    filename: string;
    label?: string;
    /** An icon button, for a place as tight as a fact's label. */
    compact?: boolean;
    className?: string;
}) {
    const t = useTranslations("accelerators.calendar");
    const format = useFormatter();
    if (entries.length === 0) return null;
    const googleEntry = google ?? (entries.length === 1 ? entries[0] : undefined);
    return (
        <DropdownMenu>
            <DropdownMenuTrigger asChild>
                <Button
                    type="button"
                    variant="ghost"
                    size={compact ? "icon" : "sm"}
                    aria-label={compact ? (label ?? t("add")) : undefined}
                    title={compact ? (label ?? t("add")) : undefined}
                    className={cn(compact && "text-ink-3 hover:text-ink -my-1 size-6", className)}
                >
                    <CalendarPlus className={compact ? "size-3.5" : "size-4"} />
                    {!compact && (label ?? t("add"))}
                </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-64">
                <DropdownMenuLabel className="text-ink-3 text-xs font-normal leading-relaxed">
                    {t("count", { count: entries.length })}
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {googleEntry && (
                    <DropdownMenuItem asChild>
                        <a
                            href={googleCalendarHref(googleEntry)}
                            target="_blank"
                            rel="noopener noreferrer"
                        >
                            <ExternalLink />
                            {/* Says which date, since it may not be the one beside the button. */}
                            {t("googleOn", {
                                date: format.dateTime(new Date(`${googleEntry.date}T00:00:00Z`), {
                                    month: "short",
                                    day: "numeric",
                                    timeZone: "UTC",
                                }),
                            })}
                        </a>
                    </DropdownMenuItem>
                )}
                <DropdownMenuItem onSelect={() => downloadIcs(filename, entries)}>
                    <Download />
                    {entries.length === 1 ? t("ics") : t("icsAll", { count: entries.length })}
                </DropdownMenuItem>
            </DropdownMenuContent>
        </DropdownMenu>
    );
}
