"use client";

import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { Search, X } from "lucide-react";
import { useTheme } from "next-themes";

import { Dialog, DialogClose, DialogContent, DialogTitle } from "~/components/ui/dialog";
import { Input } from "~/components/ui/input";
import { localePath, otherLocale, splitLocale } from "~/i18n/locales";
import { cn } from "~/lib/utils";

import { nextTheme, searchReturnFocus } from "../stores";

import type { SearchIndex, SearchItem, SearchLabels } from "./types";

/*
 * The site's search (⌘K): pages, apps, jobs and the deployment guide's
 * sections, in the page's language. Loaded on demand by ./Search.tsx; the
 * index is a static file per language (/search.json, /zh-CN/search.json).
 *
 * The field is a combobox over a listbox: ↑ and ↓ move, Enter opens, Escape
 * closes and gives focus back to whatever had it.
 */

const indexes = new Map<string, Promise<SearchIndex>>();

/** Fetch the index once per page; a failed fetch is tried again next time. */
export function prefetchIndex(url: string): Promise<SearchIndex> {
    let pending = indexes.get(url);
    if (!pending) {
        pending = fetch(url).then(response => {
            if (!response.ok) throw new Error(`${url}: ${response.status}`);
            return response.json() as Promise<SearchIndex>;
        });
        pending.catch(() => indexes.delete(url));
        indexes.set(url, pending);
    }
    return pending;
}

function matches(item: SearchItem, terms: string[]): boolean {
    if (!terms.length) return true;
    const hay = `${item.label} ${item.hint ?? ""} ${item.group} ${item.keys ?? ""}`.toLowerCase();
    return terms.every(term => hay.includes(term));
}

/** The same page in the other language, fragment and all. */
function otherLanguageHref(): string {
    const { locale, path } = splitLocale(window.location.pathname);
    return localePath(otherLocale(locale), path) + window.location.hash;
}

export default function SearchDialog({
    open,
    onOpenChange,
    indexUrl,
    labels,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    indexUrl: string;
    labels: SearchLabels;
}) {
    const { setTheme } = useTheme();
    const [index, setIndex] = useState<SearchIndex | null>(null);
    const [failed, setFailed] = useState(false);
    const [query, setQuery] = useState("");
    const [selected, setSelected] = useState(0);
    const list = useRef<HTMLDivElement>(null);
    const input = useRef<HTMLInputElement>(null);

    useEffect(() => {
        if (!open) return;
        setQuery("");
        setSelected(0);
        if (index) return;
        let live = true;
        setFailed(false);
        prefetchIndex(indexUrl).then(
            loaded => {
                if (live) setIndex(loaded);
            },
            () => {
                if (live) setFailed(true);
            }
        );
        return () => {
            live = false;
        };
    }, [open, index, indexUrl]);

    const shown = useMemo(() => {
        const terms = query.trim().toLowerCase().split(/\s+/).filter(Boolean);
        return (index?.items ?? []).filter(item => matches(item, terms));
    }, [index, query]);

    // Keep the selected option in view as it moves.
    useEffect(() => {
        list.current
            ?.querySelector<HTMLElement>(`[data-index="${selected}"]`)
            ?.scrollIntoView({ block: "nearest" });
    }, [selected, shown]);

    function run(item: SearchItem) {
        if (item.action === "theme") {
            setTheme(nextTheme());
            onOpenChange(false);
            return;
        }
        const target = item.action === "language" ? otherLanguageHref() : item.href;
        if (target) window.location.assign(target);
    }

    function onKeyDown(event: KeyboardEvent<HTMLInputElement>) {
        if (event.key === "ArrowDown" || event.key === "ArrowUp") {
            event.preventDefault();
            if (!shown.length) return;
            const step = event.key === "ArrowDown" ? 1 : -1;
            setSelected(i => (i + step + shown.length) % shown.length);
        } else if (event.key === "Enter") {
            event.preventDefault();
            const item = shown[selected];
            if (item) run(item);
        }
    }

    const active = shown[selected] ? `search-option-${selected}` : undefined;
    let lastGroup: string | null = null;

    return (
        <Dialog open={open} onOpenChange={onOpenChange}>
            <DialogContent
                showCloseButton={false}
                aria-describedby={undefined}
                onOpenAutoFocus={event => {
                    event.preventDefault();
                    input.current?.focus();
                }}
                // Radix gives focus back to a Dialog.Trigger; search opens from
                // several places (and ⌘K), so it goes back to what opened it.
                onCloseAutoFocus={event => {
                    event.preventDefault();
                    searchReturnFocus()?.focus();
                }}
                className="top-[12vh] flex max-h-[min(560px,calc(100dvh-96px))] w-[min(620px,calc(100vw-32px))] max-w-none -translate-y-0 flex-col gap-0 overflow-hidden p-0 sm:max-w-none"
            >
                <DialogTitle className="sr-only">{labels.title}</DialogTitle>
                <div className="border-line text-ink-3 flex items-center gap-2.5 border-b px-3.5 py-2.5">
                    <Search aria-hidden="true" className="size-4 shrink-0" />
                    <Input
                        ref={input}
                        type="text"
                        inputMode="search"
                        enterKeyHint="go"
                        role="combobox"
                        aria-expanded="true"
                        aria-controls="search-results"
                        aria-activedescendant={active}
                        aria-autocomplete="list"
                        aria-label={labels.inputLabel}
                        placeholder={labels.placeholder}
                        autoComplete="off"
                        spellCheck={false}
                        value={query}
                        onChange={event => {
                            setQuery(event.target.value);
                            setSelected(0);
                        }}
                        onKeyDown={onKeyDown}
                        className="h-9 flex-1 border-0 bg-transparent px-0 text-base shadow-none focus-visible:ring-0 md:text-base dark:bg-transparent"
                    />
                    <kbd className="ls-kbd max-sm:hidden">{labels.escKey}</kbd>
                    <DialogClose
                        aria-label={labels.close}
                        title={labels.close}
                        className="text-ink-3 hover:bg-surface-2 hover:text-ink inline-flex size-8 items-center justify-center rounded-md sm:hidden"
                    >
                        <X aria-hidden="true" className="size-4" />
                    </DialogClose>
                </div>
                <div
                    ref={list}
                    id="search-results"
                    role="listbox"
                    aria-label={labels.results}
                    className="min-h-0 flex-1 overflow-auto p-1.5"
                >
                    {!index && !failed ? (
                        <p className="text-ink-3 px-6 py-6 text-center" role="status">
                            {labels.loading}
                        </p>
                    ) : failed ? (
                        <p className="text-ink-3 px-6 py-6 text-center" role="status">
                            {labels.failed}
                        </p>
                    ) : !shown.length ? (
                        <p className="text-ink-3 px-6 py-6 text-center" role="status">
                            {labels.emptyBefore}
                            {query}
                            {labels.emptyAfter}
                        </p>
                    ) : (
                        shown.map((item, i) => {
                            const heading = item.group !== lastGroup ? item.group : null;
                            lastGroup = item.group;
                            const on = i === selected;
                            return (
                                <div
                                    key={`${item.group}:${item.label}:${item.href ?? item.action}`}
                                >
                                    {heading ? (
                                        <div
                                            role="presentation"
                                            className="text-ink-3 px-2.5 pb-1 pt-2.5 text-[10.5px] font-semibold uppercase tracking-[0.04em]"
                                        >
                                            {heading}
                                        </div>
                                    ) : null}
                                    <a
                                        id={`search-option-${i}`}
                                        data-index={i}
                                        role="option"
                                        aria-selected={on}
                                        tabIndex={-1}
                                        href={item.href ?? "#"}
                                        onClick={event => {
                                            if (item.action) {
                                                event.preventDefault();
                                                run(item);
                                            }
                                        }}
                                        onMouseMove={() => {
                                            if (!on) setSelected(i);
                                        }}
                                        className={cn(
                                            "flex min-w-0 items-center gap-2.5 rounded-sm px-2.5 py-2 text-sm",
                                            on ? "bg-brand-soft text-brand-ink" : "text-ink"
                                        )}
                                    >
                                        <span
                                            aria-hidden="true"
                                            className={cn(
                                                "inline-flex shrink-0",
                                                on ? "text-brand-ink" : "text-ink-3"
                                            )}
                                            dangerouslySetInnerHTML={{
                                                __html: index?.icons[item.icon] ?? "",
                                            }}
                                        />
                                        <span className="whitespace-nowrap">{item.label}</span>
                                        {item.beta ? (
                                            <span className="ls-beta">{item.beta}</span>
                                        ) : null}
                                        {item.hint ? (
                                            <span
                                                className={cn(
                                                    "ml-auto min-w-0 truncate text-xs",
                                                    on ? "text-brand-ink" : "text-ink-3"
                                                )}
                                            >
                                                {item.hint}
                                            </span>
                                        ) : null}
                                    </a>
                                </div>
                            );
                        })
                    )}
                </div>
                <div className="border-line text-ink-3 flex gap-4 border-t px-3.5 py-2 text-xs max-sm:hidden">
                    <span className="inline-flex items-center gap-1">
                        <kbd className="ls-kbd">↑</kbd>
                        <kbd className="ls-kbd">↓</kbd>
                        {labels.toMove}
                    </span>
                    <span className="inline-flex items-center gap-1">
                        <kbd className="ls-kbd">↵</kbd>
                        {labels.toOpen}
                    </span>
                </div>
            </DialogContent>
        </Dialog>
    );
}
