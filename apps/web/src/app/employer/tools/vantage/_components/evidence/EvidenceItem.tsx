"use client";

import {
    ChevronDown,
    ChevronUp,
    ExternalLink,
    FileText,
    Link as LinkIcon,
    Lock,
    MessageSquare,
    Pencil,
    Quote,
    SquareCheck,
    StickyNote,
    Trash2,
    Users,
    type LucideIcon,
} from "lucide-react";
import { useTranslations } from "next-intl";
import { useId } from "react";

import { Button } from "~/components/ui/button";

import type { EvidenceDto, VantageEvidenceKind } from "../../api";
import { evidenceHref } from "../../_lib/evidenceLog";
import { todayIso, useVantageFormat } from "../../_lib/format";
import { MoreMenu, type MoreMenuItem } from "../look/MoreMenu";

export const KIND_ICON: Record<VantageEvidenceKind, LucideIcon> = {
    interview: MessageSquare,
    note: StickyNote,
    task: SquareCheck,
    link: LinkIcon,
    claim: Quote,
    document: FileText,
};

/**
 * One piece of evidence in the log: its kind as an icon tile, the title
 * (which opens its text in place) over where it came from, and who can see
 * it. Its creator gets the … menu: edit, share or make private, open the
 * link, remove. Only an http(s) link is linked or opened; any other address
 * on file is shown as plain text.
 */
export function EvidenceItem({
    evidence,
    open,
    onToggle,
    canEdit,
    onEdit,
    onToggleShared,
    onRemove,
}: {
    evidence: EvidenceDto;
    open: boolean;
    onToggle: () => void;
    /** The viewer may write evidence; the item also needs its own `canEdit`. */
    canEdit: boolean;
    onEdit: () => void;
    onToggleShared: () => void;
    onRemove: () => void;
}) {
    const t = useTranslations("vantage.evidence");
    const tx = useTranslations("vantage.capture.evidence");
    const tk = useTranslations("vantage.evidenceKind");
    const tc = useTranslations("common");
    const fmt = useVantageFormat();
    const bodyId = useId();
    const Icon = KIND_ICON[evidence.kind];
    const shared = evidence.visibility === "shared";
    // A blank source reads as none: the kind stands in for it.
    const named = evidence.source?.trim() ?? "";
    const source = named.length > 0 ? named : tk(`label.${evidence.kind}`);
    const href = evidenceHref(evidence.sourceUrl);
    const Chevron = open ? ChevronUp : ChevronDown;
    const items: MoreMenuItem[] = [
        {
            key: "edit",
            label: tc("actions.edit"),
            icon: <Pencil aria-hidden="true" />,
            onSelect: onEdit,
        },
        {
            key: "visibility",
            label: shared ? t("makePrivate") : t("share"),
            icon: shared ? <Lock aria-hidden="true" /> : <Users aria-hidden="true" />,
            onSelect: onToggleShared,
        },
        ...(href
            ? [
                  {
                      key: "link",
                      label: t("openLink"),
                      icon: <ExternalLink aria-hidden="true" />,
                      onSelect: () => {
                          window.open(href, "_blank", "noopener,noreferrer");
                      },
                  },
              ]
            : []),
        {
            key: "remove",
            label: tc("actions.remove"),
            icon: <Trash2 aria-hidden="true" />,
            onSelect: onRemove,
            destructive: true,
        },
    ];

    return (
        <li className="border-line bg-panel @max-sm:grid-cols-[32px_minmax(0,1fr)_40px] @max-sm:gap-x-3 @max-sm:px-3.5 grid grid-cols-[32px_minmax(0,1fr)_150px] items-start gap-x-3.5 rounded-[10px] border px-4 py-3">
            <span
                aria-hidden="true"
                className="bg-surface-2 text-ink-2 dark:bg-panel-2 grid size-8 place-items-center rounded-lg"
            >
                <Icon className="size-4" />
            </span>
            <div className="min-w-0">
                <Button
                    variant="ghost"
                    aria-expanded={open}
                    aria-controls={open ? bodyId : undefined}
                    onClick={onToggle}
                    className="text-ink @max-sm:min-h-10 group block h-auto min-h-6 w-full whitespace-normal rounded-sm p-0 text-left font-normal hover:bg-transparent hover:text-inherit dark:hover:bg-transparent"
                >
                    <span className="text-ink decoration-ink-4 block text-[14px] font-medium leading-5 underline-offset-[3px] group-hover:underline">
                        {evidence.title}
                        <Chevron
                            aria-hidden="true"
                            className="text-ink-3 ml-1.5 inline size-3.5 align-[-2px]"
                        />
                    </span>
                    <span className="text-ink-2 mt-0.5 block text-[13px] leading-[19px]">
                        {source}
                        <span className="@max-sm:inline hidden">
                            {tx("separator")}
                            {shared ? tx("shared") : tx("private")}
                        </span>
                    </span>
                </Button>
                {open ? (
                    <div id={bodyId} className="border-line-2 mt-2.5 border-t pt-2.5">
                        <p className="text-ink max-w-[68ch] whitespace-pre-wrap break-words text-[14px] leading-[21px]">
                            {evidence.body}
                        </p>
                        <p className="text-ink-3 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-[12px] leading-[17px]">
                            <span>
                                {t("addedOn", {
                                    date: fmt.dateLong(todayIso(new Date(evidence.createdAt))),
                                })}
                            </span>
                            {href ? (
                                <a
                                    href={href}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="text-brand-ink @max-sm:min-h-10 inline-flex min-h-6 min-w-0 items-center gap-1 break-all underline-offset-2 hover:underline"
                                >
                                    {evidence.sourceUrl}
                                    <ExternalLink aria-hidden="true" className="size-3 shrink-0" />
                                </a>
                            ) : evidence.sourceUrl ? (
                                <span className="min-w-0 break-all">{evidence.sourceUrl}</span>
                            ) : null}
                        </p>
                    </div>
                ) : null}
            </div>
            <div className="text-ink-3 @max-sm:justify-end flex min-h-8 items-center justify-end gap-2 text-[12px] leading-[17px]">
                <span className="@max-sm:hidden inline-flex items-center gap-1">
                    {shared ? (
                        <Users aria-hidden="true" className="size-3" />
                    ) : (
                        <Lock aria-hidden="true" className="size-3" />
                    )}
                    {shared ? tx("shared") : tx("private")}
                </span>
                {canEdit && evidence.canEdit === true ? (
                    <MoreMenu
                        label={t("actionsFor", { title: evidence.title })}
                        items={items}
                        className="text-ink-3 @max-sm:-mr-2 @max-sm:-mt-1"
                    />
                ) : null}
            </div>
        </li>
    );
}
