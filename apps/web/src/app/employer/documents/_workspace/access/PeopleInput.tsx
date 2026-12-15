"use client";

/**
 * Names as chips, picked from the keyboard: type, Enter, type the next,
 * Enter. ↑ ↓ move through the matches, Backspace on an empty box takes the
 * last chip back, and Enter on an empty box submits (the Share box shares).
 *
 * The matches come from the page's one copy of the directory
 * (`principalDirectory`), so they show as you type, without a round trip,
 * and the list stays open after a pick for the next name.
 */

import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { ShieldCheck, Users, X } from "lucide-react";
import { useTranslations } from "next-intl";

import { ProfileAvatar } from "~/components/ProfileAvatar";
import { useRoleLabel } from "~/lib/authz/i18n";
import { usePeople } from "~/lib/profile/use-people";
import { cn } from "~/lib/utils";

import { entryKey, useDirectoryMatches, type DirectoryEntry } from "./principalDirectory";

export type PickedEntry = DirectoryEntry;

/**
 * For the overlay holding a `PeopleInput` (`onEscapeKeyDown`): Escape with a
 * name half-typed clears the name and leaves the box or dialog open. Radix
 * hears Escape on the document before the input does, so the input alone
 * cannot stop it.
 */
export function keepOpenWhileTyping(event: KeyboardEvent): void {
    const target = event.target;
    if (
        target instanceof HTMLInputElement &&
        target.dataset.peopleInput &&
        (target.value || target.getAttribute("aria-expanded") === "true")
    ) {
        event.preventDefault();
    }
}

/** A person's face, or a group's or role's icon, at `size`. */
export function PrincipalFace({
    entry,
    name,
    avatarUrl,
    className,
    initialsClassName,
}: {
    entry: Pick<DirectoryEntry, "principalType">;
    name: string;
    avatarUrl?: string | null;
    className?: string;
    /** The initials' text size, for a face smaller than the default. */
    initialsClassName?: string;
}) {
    if (entry.principalType === "user") {
        return (
            <ProfileAvatar
                name={name}
                src={avatarUrl ?? null}
                className={cn("size-5", className)}
                fallbackClassName={cn("text-[9px]", initialsClassName)}
            />
        );
    }
    const Icon = entry.principalType === "group" ? Users : ShieldCheck;
    return (
        <span
            className={cn(
                "bg-panel-2 text-ink-2 grid size-5 shrink-0 place-items-center rounded-full",
                className
            )}
        >
            <Icon className="size-3" aria-hidden />
        </span>
    );
}

const NOBODY: ReadonlySet<string> = new Set();

export function PeopleInput({
    value,
    onChange,
    exclude,
    present = NOBODY,
    onSubmit,
    onEscape,
    autoFocus = false,
    disabled = false,
    placeholder,
    label,
    /** Keep the chips on one scrolling line (the box) or let them wrap (the dialog). */
    className,
    listClassName,
    /** Show the keyboard hint under the matches. */
    hint = true,
    /** Let a click or ↓ open the list before anything is typed (the dialog); the box waits for a name. */
    browse = false,
}: {
    value: readonly PickedEntry[];
    onChange: (next: PickedEntry[]) => void;
    /** `entryKey(type, id)` of whoever is never offered (you). */
    exclude: ReadonlySet<string>;
    /**
     * `entryKey(type, id)` of whoever already has access: listed when their
     * name is typed, marked "Has access", and never picked — so typing "vi"
     * for Dev Viewer, who has it, shows that instead of offering only the
     * Viewer role for Enter to pick.
     */
    present?: ReadonlySet<string>;
    /** Enter on an empty box with names picked. */
    onSubmit?: () => void;
    /** Escape on an empty box. */
    onEscape?: () => void;
    autoFocus?: boolean;
    disabled?: boolean;
    placeholder?: string;
    label?: string;
    className?: string;
    listClassName?: string;
    hint?: boolean;
    browse?: boolean;
}) {
    const t = useTranslations("team.access.picker");
    const roleLabel = useRoleLabel();
    const [query, setQuery] = useState("");
    const [active, setActive] = useState(0);
    // The list with nothing typed: opened by a click or ↓, never by focus
    // alone, so a dialog that focuses the field on open shows no list.
    const [browsing, setBrowsing] = useState(false);
    const inputRef = useRef<HTMLInputElement>(null);
    const listId = useId();
    const optionId = (i: number) => `${listId}-o${i}`;

    const typed = query.trim().length > 0;
    const taken = useMemo(() => {
        const keys = new Set(exclude);
        for (const v of value) keys.add(entryKey(v.principalType, v.principalId));
        // Browsing with nothing typed offers only who can still be added.
        if (!typed) for (const k of present) keys.add(k);
        return keys;
    }, [exclude, value, present, typed]);
    const { matches, loading, error } = useDirectoryMatches(
        query,
        taken,
        !disabled,
        browse && browsing
    );

    const faces = usePeople(
        useMemo(
            () =>
                [...value, ...matches]
                    .map(e => e.authUserId)
                    .filter((id): id is string => Boolean(id)),
            [value, matches]
        )
    );

    const pickable = (i: number) => {
        const m = matches[i];
        return m !== undefined && !present.has(entryKey(m.principalType, m.principalId));
    };
    // New matches start at the best one, unless that one already has access:
    // then nothing is chosen, and Enter adds no one they didn't point at.
    // Browsing with nothing typed starts with nothing chosen: ↓ or the
    // pointer chooses.
    const matchKey = matches.map(m => entryKey(m.principalType, m.principalId)).join("|");
    const topPickable = typed && pickable(0);
    useEffect(() => setActive(topPickable ? 0 : -1), [query, matchKey, topPickable]);
    /**
     * Where the pointer last was. A row chooses on a real move only: when the
     * list grows or scrolls under a pointer that stays put, the browser still
     * reports it entering a row, and that row must not become the choice.
     */
    const lastPointer = useRef<{ x: number; y: number } | null>(null);
    const pointAt = (i: number, e: React.PointerEvent) => {
        const at = { x: e.clientX, y: e.clientY };
        const was = lastPointer.current;
        lastPointer.current = at;
        if (!was || (was.x === at.x && was.y === at.y)) return;
        if (i !== active) setActive(i);
    };
    /** The next match that can be added, `step` (±1) from `from`, wrapping; -1 if none. */
    const nextPickable = (from: number, step: 1 | -1) => {
        const n = matches.length;
        for (let k = 1; k <= n; k++) {
            const i = (((from + step * k) % n) + n) % n;
            if (pickable(i)) return i;
        }
        return -1;
    };

    const nameOf = (e: PickedEntry) =>
        e.principalType === "role"
            ? roleLabel(e.principalId, e.principalName)
            : ((e.authUserId ? faces[e.authUserId]?.displayName : undefined) ?? e.principalName);

    const pick = (entry: PickedEntry) => {
        onChange([...value, entry]);
        setQuery("");
        inputRef.current?.focus();
    };

    const remove = (key: string) => {
        onChange(value.filter(v => entryKey(v.principalType, v.principalId) !== key));
        inputRef.current?.focus();
    };

    const open = !disabled && (query.trim().length > 0 || (browse && browsing));

    const onKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
        if (e.nativeEvent.isComposing) return;
        switch (e.key) {
            case "ArrowDown":
                if (!open && browse) {
                    e.preventDefault();
                    setBrowsing(true);
                    return;
                }
                if (!open || matches.length === 0) return;
                e.preventDefault();
                setActive(i => nextPickable(i < 0 ? -1 : i, 1));
                return;
            case "ArrowUp":
                if (!open || matches.length === 0) return;
                e.preventDefault();
                setActive(i => nextPickable(i < 0 ? 0 : i, -1));
                return;
            case "Enter": {
                e.preventDefault();
                const choice = open && pickable(active) ? matches[active] : undefined;
                if (choice) pick(choice);
                else if (!query.trim() && value.length > 0) onSubmit?.();
                return;
            }
            case "Backspace":
                if (query === "" && value.length > 0) {
                    e.preventDefault();
                    const last = value[value.length - 1]!;
                    remove(entryKey(last.principalType, last.principalId));
                }
                return;
            case "Escape":
                if (query || open) {
                    // Clear the box and close the list first; a second Escape
                    // closes whatever holds it.
                    e.preventDefault();
                    e.stopPropagation();
                    setQuery("");
                    setBrowsing(false);
                } else {
                    onEscape?.();
                }
                return;
        }
    };

    return (
        <div className="flex flex-col gap-1.5">
            <div
                className={cn(
                    "border-line bg-panel focus-within:border-brand focus-within:ring-brand/20 flex min-h-9 flex-wrap items-center gap-1 rounded-md border px-1.5 py-1 focus-within:ring-[3px]",
                    disabled && "opacity-60",
                    className
                )}
                onMouseDown={e => {
                    // A click on the field's padding focuses the input.
                    if (e.target === e.currentTarget) {
                        e.preventDefault();
                        inputRef.current?.focus();
                    }
                }}
            >
                {value.map(v => {
                    const key = entryKey(v.principalType, v.principalId);
                    const name = nameOf(v);
                    return (
                        <span
                            key={key}
                            data-testid={`people-chip-${key}`}
                            className="bg-panel-2 text-ink inline-flex max-w-full items-center gap-1 rounded-full py-0.5 pl-0.5 pr-1 text-[12.5px]"
                        >
                            <PrincipalFace
                                entry={v}
                                name={name}
                                avatarUrl={v.authUserId ? faces[v.authUserId]?.avatarUrl : null}
                                className="size-[18px]"
                            />
                            <span className="truncate">{name}</span>
                            <button
                                type="button"
                                className="text-ink-3 hover:text-ink hover:bg-line-2 grid size-4 place-items-center rounded-full"
                                aria-label={t("removeChip", { name })}
                                disabled={disabled}
                                onClick={() => remove(key)}
                            >
                                <X className="size-3" aria-hidden />
                            </button>
                        </span>
                    );
                })}
                <input
                    ref={inputRef}
                    value={query}
                    onChange={e => setQuery(e.target.value)}
                    onKeyDown={onKeyDown}
                    onMouseDown={() => setBrowsing(true)}
                    onBlur={() => setBrowsing(false)}
                    disabled={disabled}
                    autoFocus={autoFocus}
                    placeholder={
                        value.length > 0 ? t("addMore") : (placeholder ?? t("placeholder"))
                    }
                    aria-label={label ?? t("label")}
                    role="combobox"
                    aria-autocomplete="list"
                    aria-expanded={open}
                    aria-controls={listId}
                    aria-activedescendant={open && pickable(active) ? optionId(active) : undefined}
                    autoComplete="off"
                    spellCheck={false}
                    data-people-input="true"
                    className="text-ink placeholder:text-ink-3 h-6 min-w-[7rem] flex-1 bg-transparent px-1 text-[13px] outline-none"
                />
            </div>
            {open && (
                <div
                    className={cn(
                        "border-line bg-panel overflow-hidden rounded-md border",
                        listClassName
                    )}
                    // Keep focus in the input while a click lands on the list.
                    onMouseDown={e => e.preventDefault()}
                >
                    <div
                        id={listId}
                        role="listbox"
                        aria-label={t("matches")}
                        className="max-h-56 overflow-y-auto py-1"
                    >
                        {matches.length === 0 ? (
                            <div className="text-ink-3 px-3 py-1.5 text-[12.5px]">
                                {error
                                    ? t("searchError")
                                    : loading
                                      ? t("searching")
                                      : query.trim()
                                        ? t("noMatch")
                                        : t("hint")}
                            </div>
                        ) : (
                            matches.map((m, i) => {
                                const key = entryKey(m.principalType, m.principalId);
                                const name = nameOf(m);
                                const email =
                                    m.email && m.email !== m.principalName ? m.email : null;
                                const has = present.has(key);
                                return (
                                    <div
                                        key={key}
                                        id={optionId(i)}
                                        role="option"
                                        aria-selected={i === active}
                                        aria-disabled={has || undefined}
                                        data-testid={`people-option-${key}`}
                                        onPointerMove={has ? undefined : e => pointAt(i, e)}
                                        onClick={has ? undefined : () => pick(m)}
                                        className={cn(
                                            "flex items-center gap-2 px-2.5 py-1.5 text-[13px]",
                                            has
                                                ? "text-ink-3 cursor-default"
                                                : "text-ink cursor-pointer",
                                            i === active && "bg-brand-soft text-brand-ink"
                                        )}
                                    >
                                        <PrincipalFace
                                            entry={m}
                                            name={name}
                                            avatarUrl={
                                                m.authUserId ? faces[m.authUserId]?.avatarUrl : null
                                            }
                                        />
                                        <span className="truncate">{name}</span>
                                        {has ? (
                                            <span className="text-ink-3 ml-auto shrink-0 text-[12px]">
                                                {t("hasAccess")}
                                            </span>
                                        ) : email ? (
                                            <span className="text-ink-3 truncate text-[12px]">
                                                {email}
                                            </span>
                                        ) : m.principalType !== "user" ? (
                                            <span className="text-ink-3 text-[12px]">
                                                {m.principalType === "group"
                                                    ? t("group")
                                                    : t("role")}
                                            </span>
                                        ) : null}
                                    </div>
                                );
                            })
                        )}
                    </div>
                    {hint && matches.length > 0 && (
                        <div className="border-line text-ink-3 border-t px-2.5 py-1 text-[11px]">
                            {t("keysHint")}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}
