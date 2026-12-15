"use client";

/**
 * Share from the row: a small box at the file or folder itself. Type a
 * name, Enter, the next name, Enter, and Enter again (or "Share with 2")
 * shares — no dialog to load, no Save, no reload. Only the new people are
 * sent (`peopleApi.access.change…People`); the row's faces and the
 * confirmation come from the shell (`onShare`), which updates the row at
 * once and offers Undo.
 *
 * Who else has it, General access and the public link stay in the Share
 * dialog, one click away under "More settings".
 */

import React, { useMemo, useState } from "react";
import { UserPlus } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "~/components/ui/popover";
import {
    Select,
    SelectContent,
    SelectItem,
    SelectTrigger,
    SelectValue,
} from "~/components/ui/select";
import { isGrantLevel, type GrantLevel } from "~/lib/authz/permissions";
import { cn } from "~/lib/utils";

import type { ItemAccessView } from "../types";
import { keepOpenWhileTyping, PeopleInput, type PickedEntry } from "./PeopleInput";
import { entryKey, preloadPrincipalDirectory, usePrincipalDirectory } from "./principalDirectory";
import { handOverPicked, shareTargetKey } from "./shareStateCache";
import { joinNames } from "./shareWords";

export type RowShareTarget =
    | { kind: "document"; id: number; name: string }
    | { kind: "folder"; path: string; name: string };

/** What the shell does with a share from the row. */
export type RowShareHandler = (
    target: RowShareTarget,
    people: PickedEntry[],
    level: GrantLevel,
    /** The row's access now, for drawing the new faces before the server answers. */
    access: ItemAccessView | undefined
) => void;

const LEVELS = ["view", "edit", "manage"] as const satisfies readonly GrantLevel[];

export type ShareBoxTranslator = ReturnType<typeof useTranslations<"team.access.box">>;

/** The box's one line about who has it now. */
export function shareBoxStatus(
    t: ShareBoxTranslator,
    access: Pick<ItemAccessView, "audience" | "principalCount"> | undefined,
    workspaceName: string | null | undefined,
    /** "Dev Admin and Dev Member": who else has it, when the row knows. */
    names?: string | null
): string | null {
    if (!access) return null;
    if (access.audience === "shared" && names) return t("nowSharedWith", { names });
    switch (access.audience) {
        case "private":
            return t("nowOnlyYou");
        case "workspace":
            return workspaceName
                ? t("nowEveryoneAt", { workspace: workspaceName })
                : t("nowEveryone");
        case "shared":
            return access.principalCount > 0
                ? t("nowShared", { count: access.principalCount })
                : t("nowSharedSome");
    }
}

function ShareBoxBody({
    target,
    access,
    workspaceName,
    selfAuthId,
    onShare,
    onMoreSettings,
    onClose,
}: {
    target: RowShareTarget;
    access: ItemAccessView | undefined;
    workspaceName: string | null | undefined;
    selfAuthId: string | null | undefined;
    onShare: RowShareHandler;
    onMoreSettings: () => void;
    onClose: () => void;
}) {
    const t = useTranslations("team.access.box");
    const tTeam = useTranslations("team");
    const tAccess = useTranslations("team.access");
    const [picked, setPicked] = useState<PickedEntry[]>([]);
    const [level, setLevel] = useState<GrantLevel>("view");
    const { directory } = usePrincipalDirectory();

    // You: never offered.
    const exclude = useMemo(() => {
        const keys = new Set<string>();
        for (const e of directory?.entries ?? []) {
            if (e.principalType === "user" && e.authUserId && e.authUserId === selfAuthId) {
                keys.add(entryKey(e.principalType, e.principalId));
            }
        }
        return keys;
    }, [directory, selfAuthId]);
    // Who already has it, as far as the row knows: listed as "Has access".
    const present = useMemo(
        () => new Set((access?.people ?? []).map(p => entryKey(p.principalType, p.principalId))),
        [access]
    );

    const share = () => {
        if (picked.length === 0) return;
        onShare(target, picked, level, access);
        onClose();
        refocusRowShare(shareTargetKey(target));
    };

    const others = access?.people ?? [];
    const names =
        others.length > 0
            ? joinNames(
                  tAccess,
                  others.map(p => p.name),
                  Math.max(0, (access?.peopleCount ?? others.length) - others.length)
              )
            : null;
    const status = shareBoxStatus(t, access, workspaceName, names);

    return (
        <form
            className="flex flex-col gap-2.5"
            aria-label={t("title", { name: target.name })}
            onSubmit={e => {
                e.preventDefault();
                share();
            }}
        >
            <div className="text-ink truncate text-[13px] font-semibold">
                {t("title", { name: target.name })}
            </div>
            <PeopleInput
                value={picked}
                onChange={setPicked}
                exclude={exclude}
                present={present}
                onSubmit={share}
                onEscape={onClose}
                autoFocus
                placeholder={t("placeholder")}
            />
            <div className="flex items-center justify-between gap-2">
                <span
                    className="text-ink-3 min-w-0 truncate text-[12px]"
                    data-testid="share-box-status"
                >
                    {status}
                </span>
                <Select
                    value={level}
                    onValueChange={value => {
                        if (isGrantLevel(value)) setLevel(value);
                    }}
                >
                    <SelectTrigger size="sm" className="w-fit shrink-0" aria-label={t("level")}>
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                        {LEVELS.map(l => (
                            <SelectItem key={l} value={l}>
                                {tTeam(`levels.${l}`)}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            <div className="flex items-center justify-between gap-2">
                <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="text-ink-2 h-auto px-0"
                    onClick={() => {
                        // The names picked so far go with it, still to be saved.
                        handOverPicked(shareTargetKey(target), picked, level);
                        onClose();
                        onMoreSettings();
                    }}
                >
                    {t("moreSettings")}
                </Button>
                <Button type="submit" size="sm" disabled={picked.length === 0}>
                    {picked.length > 0 ? t("shareWith", { count: picked.length }) : t("share")}
                </Button>
            </div>
        </form>
    );
}

/** Long enough for the server's answer to redraw the row too. */
const REFOCUS_MS = 1500;

/**
 * Keyboard focus back on the row's share icon after a share. A folder shared
 * out of Private moves to Shared — at once, and again when the server
 * answers — and its row (with this icon) is drawn anew, so the icon focus
 * would return to is gone: find the new one. Acts only while focus has
 * nowhere else to be, and only for a moment.
 */
function refocusRowShare(key: string): void {
    if (typeof window === "undefined") return;
    const until = performance.now() + REFOCUS_MS;
    const step = () => {
        const active = document.activeElement;
        if (!active || active === document.body || !active.isConnected) {
            document.querySelector<HTMLElement>(`[data-row-share="${CSS.escape(key)}"]`)?.focus();
        }
        if (performance.now() < until) requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
}

/**
 * Beside the row on a wide screen; below it on a phone, where the sidebar is a
 * drawer with no room either side (and a box below can slide sideways to stay
 * on screen, which one beside it cannot). Read when the box opens.
 */
function besideRow(): boolean {
    if (typeof window === "undefined") return true;
    return !window.matchMedia?.("(max-width: 767px)")?.matches;
}

/**
 * The row's share icon and its box. The row owns `open`, so "Share…" in
 * its menu opens the same box.
 */
export function RowShareButton({
    open,
    onOpenChange,
    visible,
    target,
    access,
    workspaceName,
    selfAuthId,
    onShare,
    onMoreSettings,
    testId,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    /** Shown while the row is hovered or focused, or the box is open. */
    visible: boolean;
    target: RowShareTarget;
    access: ItemAccessView | undefined;
    workspaceName: string | null | undefined;
    selfAuthId: string | null | undefined;
    onShare: RowShareHandler;
    onMoreSettings: () => void;
    testId?: string;
}) {
    const t = useTranslations("team.access.box");
    const [focused, setFocused] = useState(false);
    return (
        <Popover open={open} onOpenChange={onOpenChange}>
            <PopoverTrigger asChild>
                <button
                    type="button"
                    data-testid={testId}
                    data-row-share={shareTargetKey(target)}
                    aria-label={t("open", { name: target.name })}
                    title={t("openShort")}
                    onPointerEnter={() => void preloadPrincipalDirectory()}
                    onFocus={() => {
                        setFocused(true);
                        void preloadPrincipalDirectory();
                    }}
                    onBlur={() => setFocused(false)}
                    onClick={e => e.stopPropagation()}
                    className={cn(
                        "text-ink-3 hover:text-ink hover:bg-panel focus-visible:ring-brand/50 grid h-[18px] shrink-0 place-items-center overflow-hidden rounded outline-none focus-visible:ring-2",
                        // Out of the row's way until it is wanted: no width (and the
                        // row's 8px gap taken back), so titles keep their room. Still
                        // in the tab order; focusing it opens it up.
                        visible || open || focused ? "w-[18px] opacity-100" : "-ml-2 w-0 opacity-0"
                    )}
                >
                    <UserPlus className="size-3" aria-hidden />
                </button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                side={besideRow() ? "right" : "bottom"}
                sideOffset={8}
                collisionPadding={12}
                className="w-80 max-w-[calc(100vw-24px)] p-3"
                onClick={e => e.stopPropagation()}
                // Closing hands focus back to the row's share icon, so the keyboard keeps its place.
                onEscapeKeyDown={keepOpenWhileTyping}
            >
                <ShareBoxBody
                    target={target}
                    access={access}
                    workspaceName={workspaceName}
                    selfAuthId={selfAuthId}
                    onShare={onShare}
                    onMoreSettings={onMoreSettings}
                    onClose={() => onOpenChange(false)}
                />
            </PopoverContent>
        </Popover>
    );
}
