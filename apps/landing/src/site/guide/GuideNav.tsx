"use client";

import { type ReactNode, useId, useRef, useState } from "react";
import { ArrowRight, ArrowUpRight, BookOpen, ChevronDown, Search, X } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import s from "~/styles/deploymentGuide.module.css";

import { matchesQuery, queryWords } from "./search";

/*
 * The deployment guide's sections, by group, with the guide's own search:
 * a section stays listed while every word of the query is somewhere in its
 * text (setting names, commands, notes), so "S3" or "EMBEDDING_INDEX" finds
 * the page that explains it.
 *
 *   GuideFrame: a section page's rail beside the article, and on a phone the
 *               same list folded above it.
 *   GuideIndex: the docs page's index of the whole guide.
 *
 * Both arrive with everything rendered by the server (the links work without
 * JavaScript); the search filters them in the browser. The sections' text
 * (./search-texts.ts) is loaded the first time the search field is used, as
 * a chunk of its own, so it is not in every page; until it arrives the list
 * stays whole, and if it cannot load the search falls back to the titles.
 */

let loading: Promise<Record<string, string>> | null = null;

/** The sections' search texts, loaded once and shared by every search on the page. */
function loadSearchTexts(): Promise<Record<string, string>> {
    loading ??= import("./search-texts").then(
        module => module.SEARCH_TEXTS,
        (error: unknown) => {
            loading = null;
            throw error;
        }
    );
    return loading;
}

export interface GuideNavSection {
    id: string;
    /** The section's title in the page's language. */
    title: string;
    /** Its address in the page's language. */
    href: string;
}

export interface GuideNavGroup {
    id: string;
    name: string;
    sections: GuideNavSection[];
}

export interface GuideNavWords {
    /** The list's accessible name. */
    label: string;
    /** The search field's accessible name. */
    search: string;
    placeholder: string;
    /** The clear button's accessible name. */
    clear: string;
    /** "3 sections found", by count (counts[3]). */
    counts: string[];
    empty: string;
    emptyHint: string;
    reset: string;
}

/**
 * The search over the groups. `extra` adds words a page shows for a section
 * (its title and group in Chinese), lower-cased, by section id.
 */
function useGuideSearch(groups: GuideNavGroup[], extra: Record<string, string>) {
    const [query, setQuery] = useState("");
    const [texts, setTexts] = useState<Record<string, string> | null>(null);
    const [failed, setFailed] = useState(false);

    /** Starts loading the sections' text, once, when the search is about to be used. */
    function prepare() {
        if (texts) return;
        loadSearchTexts().then(
            loaded => {
                setTexts(loaded);
                setFailed(false);
            },
            () => setFailed(true)
        );
    }

    const textOf = (section: GuideNavSection, group: GuideNavGroup) =>
        texts
            ? `${texts[section.id] ?? ""} ${extra[section.id] ?? ""}`
            : `${section.title} ${group.name}`.toLowerCase();
    // Until the text arrives the list stays whole, rather than show "no matches".
    const searching = queryWords(query).length > 0 && (texts !== null || failed);
    const shown = searching
        ? groups
              .map(group => ({
                  ...group,
                  sections: group.sections.filter(section =>
                      matchesQuery(textOf(section, group), query)
                  ),
              }))
              .filter(group => group.sections.length > 0)
        : groups;
    const count = shown.reduce((total, group) => total + group.sections.length, 0);
    return {
        query,
        setQuery: (next: string) => {
            prepare();
            setQuery(next);
        },
        prepare,
        searching,
        shown,
        count,
    };
}

type SearchState = ReturnType<typeof useGuideSearch>;

function SearchField({
    id,
    search,
    words,
}: {
    id: string;
    search: SearchState;
    words: GuideNavWords;
}) {
    const input = useRef<HTMLInputElement>(null);
    const { query, setQuery } = search;
    return (
        <div role="search" className={s.search}>
            <Search aria-hidden="true" className={s.searchIcon} />
            <Input
                ref={input}
                id={id}
                value={query}
                onFocus={search.prepare}
                onChange={event => setQuery(event.target.value)}
                onKeyDown={event => {
                    if (event.key === "Escape" && query) {
                        event.preventDefault();
                        event.stopPropagation();
                        setQuery("");
                    }
                }}
                aria-label={words.search}
                placeholder={words.placeholder}
                autoComplete="off"
                spellCheck={false}
                className="pl-8 pr-9"
            />
            {query ? (
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    aria-label={words.clear}
                    className={cn("size-7", s.searchClear)}
                    onClick={() => {
                        setQuery("");
                        input.current?.focus();
                    }}
                >
                    <X aria-hidden="true" />
                </Button>
            ) : null}
        </div>
    );
}

function Results({
    search,
    words,
    current,
    layout,
}: {
    search: SearchState;
    words: GuideNavWords;
    current?: string;
    layout: "rail" | "index";
}) {
    const id = useId();
    const { searching, shown, count } = search;
    return (
        <>
            <p role="status" className={searching ? s.count : "sr-only"}>
                {searching ? words.counts[count] : ""}
            </p>
            {count === 0 ? (
                <div className={s.empty}>
                    <strong>{words.empty}</strong>
                    <p>{words.emptyHint}</p>
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => search.setQuery("")}
                    >
                        {words.reset}
                    </Button>
                </div>
            ) : (
                <div className={layout === "index" ? s.indexGroups : s.railGroups}>
                    {shown.map(group => {
                        const label = `${id}-${group.id}`;
                        return (
                            <div key={group.id} className={s.group}>
                                {layout === "index" ? (
                                    <h3 id={label}>{group.name}</h3>
                                ) : (
                                    <p id={label}>{group.name}</p>
                                )}
                                <ul aria-labelledby={label}>
                                    {group.sections.map(section => (
                                        <li key={section.id}>
                                            <a
                                                href={section.href}
                                                aria-current={
                                                    section.id === current ? "page" : undefined
                                                }
                                            >
                                                <span>{section.title}</span>
                                                {layout === "index" ? (
                                                    <ArrowRight
                                                        aria-hidden="true"
                                                        className="size-[13px]"
                                                    />
                                                ) : null}
                                            </a>
                                        </li>
                                    ))}
                                </ul>
                            </div>
                        );
                    })}
                </div>
            )}
        </>
    );
}

/** The docs page's index of the guide: the search, then every section by group. */
export function GuideIndex({
    groups,
    extra,
    words,
}: {
    groups: GuideNavGroup[];
    /** Words a page adds to each section's search text (its Chinese title and group), by id. */
    extra: Record<string, string>;
    words: GuideNavWords;
}) {
    const search = useGuideSearch(groups, extra);
    const id = useId();
    return (
        <nav className={s.index} aria-label={words.label}>
            <SearchField id={id} search={search} words={words} />
            <Results search={search} words={words} layout="index" />
        </nav>
    );
}

/**
 * A section page: the rail (the guide's title, the search, every section,
 * and where to report a problem with the docs) beside the article, which
 * arrives rendered as `children`. Below 960px the rail folds into a list
 * above the article.
 */
export function GuideFrame({
    groups,
    extra,
    words,
    current,
    home,
    sheet,
    report,
    children,
}: {
    groups: GuideNavGroup[];
    /** Words a page adds to each section's search text (its Chinese title and group), by id. */
    extra: Record<string, string>;
    words: GuideNavWords;
    /** The section on show. */
    current: string;
    /** The guide's front page: its address and the guide's name. */
    home: { href: string; label: string };
    /** The folded list's label on a phone. */
    sheet: string;
    /** Where docs problems are reported, and what to call it. */
    report: { href: string; label: string; newTab: string };
    children: ReactNode;
}) {
    const search = useGuideSearch(groups, extra);
    const rail = useId();
    const folded = useId();
    return (
        <div className={s.layout}>
            <aside className={s.rail}>
                <a className={s.railTitle} href={home.href}>
                    <BookOpen aria-hidden="true" className="size-4" />
                    {home.label}
                </a>
                <nav aria-label={words.label} className={s.railNav}>
                    <SearchField id={rail} search={search} words={words} />
                    <Results search={search} words={words} current={current} layout="rail" />
                </nav>
                <a
                    className={s.railFoot}
                    href={report.href}
                    target="_blank"
                    rel="noopener noreferrer"
                >
                    {report.label}
                    <ArrowUpRight aria-hidden="true" className="size-3.5" />
                    <span className="sr-only">{report.newTab}</span>
                </a>
            </aside>
            <div id="guide-content" className={s.main}>
                <details className={s.sheet}>
                    <summary>
                        <span>{sheet}</span>
                        <ChevronDown aria-hidden="true" className="size-4" />
                    </summary>
                    <nav aria-label={words.label} className={s.railNav}>
                        <SearchField id={folded} search={search} words={words} />
                        <Results search={search} words={words} current={current} layout="rail" />
                    </nav>
                </details>
                {children}
            </div>
        </div>
    );
}
