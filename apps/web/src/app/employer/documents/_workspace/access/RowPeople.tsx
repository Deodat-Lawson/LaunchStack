"use client";

/**
 * Who a row is shared with: up to two faces, then "+N". Hover for the
 * names; click to change who has it (the Share dialog). Drawn only for what
 * the item itself is shared with — a file inside a shared folder shows
 * nothing of its own, like the audience glyph.
 */

import React, { useMemo } from "react";
import { useTranslations } from "next-intl";

import { useRoleLabel } from "~/lib/authz/i18n";
import { usePeople } from "~/lib/profile/use-people";
import { cn } from "~/lib/utils";

import type { SharePrincipalView } from "../types";
import { PrincipalFace } from "./PeopleInput";
import { joinNames } from "./shareWords";

const SHOWN = 2;

export function RowPeople({
    people,
    count,
    onClick,
    testId,
}: {
    people: readonly SharePrincipalView[];
    /** Everyone the item's own grants name, the caller left out. */
    count: number;
    onClick?: () => void;
    testId?: string;
}) {
    const t = useTranslations("team.access");
    const roleLabel = useRoleLabel();
    const looks = usePeople(
        useMemo(
            () => people.map(p => p.authUserId).filter((id): id is string => Boolean(id)),
            [people]
        )
    );
    if (people.length === 0 || count === 0) return null;

    const nameOf = (p: SharePrincipalView) =>
        p.principalType === "role"
            ? roleLabel(p.principalId, p.name)
            : ((p.authUserId ? looks[p.authUserId]?.displayName : undefined) ?? p.name);
    const shown = people.slice(0, SHOWN);
    const extra = Math.max(0, count - shown.length);
    const names = joinNames(t, people.map(nameOf), Math.max(0, count - people.length));
    const label = t("box.sharedWithNames", { names });

    const faces = (
        <>
            {/* Side by side, not stacked: two initials fill a face this small. */}
            <span className="flex gap-0.5">
                {shown.map(p => (
                    <PrincipalFace
                        key={`${p.principalType}:${p.principalId}`}
                        entry={p}
                        name={nameOf(p)}
                        avatarUrl={p.authUserId ? looks[p.authUserId]?.avatarUrl : null}
                        className="size-[18px] [&_svg]:size-2.5"
                        initialsClassName="text-[7.5px] tracking-tight"
                    />
                ))}
            </span>
            {extra > 0 && <span className="text-ink-3 text-[10px] font-semibold">+{extra}</span>}
        </>
    );

    const className = "inline-flex shrink-0 items-center gap-0.5 rounded-full";
    return onClick ? (
        <button
            type="button"
            data-testid={testId}
            aria-label={label}
            title={label}
            className={cn(className, "hover:bg-panel p-px")}
            onClick={e => {
                e.stopPropagation();
                onClick();
            }}
        >
            {faces}
        </button>
    ) : (
        <span
            role="img"
            data-testid={testId}
            aria-label={label}
            title={label}
            className={className}
        >
            {faces}
        </span>
    );
}
