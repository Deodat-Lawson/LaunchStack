"use client";

import { ListChecks, Loader2 } from "lucide-react";
import { useFormatter, useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import { ToolLink } from "~/components/tool-app/ToolLink";
import { useToolNav, useToolPathname, useToolSearchParams } from "~/components/tool-app/nav";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import {
    Pagination,
    PaginationContent,
    PaginationEllipsis,
    PaginationItem,
    PaginationLink,
    PaginationNext,
    PaginationPrevious,
} from "~/components/ui/pagination";
import { cn } from "~/lib/utils";

import type { ProgramView } from "../api";
import { CompareDialog, CompareTray } from "../_components/Compare";
import { DiscoveryToolbar } from "../_components/DiscoveryToolbar";
import { ScoreControl } from "../_components/ScoreControl";
import { FIT_BAND_TEXT, Notice } from "../_components/ProgramFacts";
import { ProgramRow } from "../_components/ProgramRow";
import { ProgramsIntro } from "../_components/ProgramsIntro";
import { QuickLook } from "../_components/QuickLook";
import { RecommendedPrograms } from "../_components/RecommendedPrograms";
import { SelectionBar } from "../_components/SelectionBar";
import { useAccelerators } from "../_lib/context";
import type { ProgramDetailsMap } from "../_lib/details";
import {
    DEFAULT_DISCOVERY_FILTERS,
    currentScore,
    filterPrograms,
    fitBand,
    rankPrograms,
    readDiscoveryFilters,
    recommendedPrograms,
    updateDiscoveryParams,
    type DiscoveryFilters,
    type FitBand,
} from "../_lib/discovery";
import { useIntro } from "../_lib/intro";
import { COMPARE_LIMIT, readCompare, updateCompareParams } from "../_lib/list";
import { FIRST_PAGE, PAGE_SIZE, pageWindow, readPaging, updatePagingParams } from "../_lib/paging";
import { programPath } from "../_lib/screens";
import { useTracker } from "../_lib/tracker";
import { useProgramSelection } from "../_lib/selection";
import {
    DEFAULT_VISION_FILTERS,
    applyVisionFilters,
    daysBetween,
    isConfirmedIneligible,
    nextDeadline,
    readVisionFilters,
    updateVisionParams,
    type VisionFilters,
} from "../_lib/vision-filters";

/** How many of the best current fits the list recommends. */
const RECOMMENDED = 3;
/** The deadline window the header's "closing soon" figure counts and filters by. */
const SOON_WINDOW = "30";
/** Stands in for the details map until the Programs have loaded, so hooks can run first. */
const NO_DETAILS: ProgramDetailsMap = {};

export function ProgramsScreen() {
    const t = useTranslations("accelerators");
    const locale = useLocale();
    const format = useFormatter();
    const { home } = useAccelerators();
    const { opportunities, latestByProgram } = useTracker();
    const { navigate } = useToolNav();
    const pathname = useToolPathname();
    const params = useToolSearchParams();
    // Parsed again only when the address changes: a new object each render would defeat every memo below.
    const queryString = params.toString();
    const catalogue = useMemo(
        () => readDiscoveryFilters(new URLSearchParams(queryString)),
        [queryString]
    );
    const vision = useMemo(
        () => readVisionFilters(new URLSearchParams(queryString)),
        [queryString]
    );
    const today = new Date().toISOString().slice(0, 10);
    const programs = home?.programs;
    const details = home?.details ?? NO_DETAILS;
    const tracker = useMemo(() => opportunities ?? [], [opportunities]);
    const ranked = useMemo(() => rankPrograms(programs ?? [], locale), [programs, locale]);
    const { q, fit, minScore, intake } = catalogue;
    const catalogueVisible = useMemo(
        () => filterPrograms(ranked, { q, fit, minScore, intake }, details),
        [ranked, q, fit, minScore, intake, details]
    );
    const visionContext = useMemo(() => ({ details, tracker, today }), [details, tracker, today]);
    const visible = useMemo(
        () => applyVisionFilters(catalogueVisible, vision, visionContext),
        [catalogueVisible, vision, visionContext]
    );
    // Facet counts: what each option would show alongside every other active filter. Each
    // answer is worked out once per filter state, however many times the toolbar asks.
    const { countVision, countCatalogue } = useMemo(() => {
        const visionCounts = new Map<string, number>();
        const catalogueCounts = new Map<string, number>();
        return {
            countVision: (patch: Partial<VisionFilters>) => {
                const key = JSON.stringify(patch);
                let count = visionCounts.get(key);
                if (count === undefined) {
                    count = applyVisionFilters(
                        catalogueVisible,
                        { ...vision, ...patch },
                        visionContext
                    ).length;
                    visionCounts.set(key, count);
                }
                return count;
            },
            countCatalogue: (patch: Partial<DiscoveryFilters>) => {
                const key = JSON.stringify(patch);
                let count = catalogueCounts.get(key);
                if (count === undefined) {
                    count = applyVisionFilters(
                        filterPrograms(ranked, { q, fit, minScore, intake, ...patch }, details),
                        vision,
                        visionContext
                    ).length;
                    catalogueCounts.set(key, count);
                }
                return count;
            },
        };
    }, [catalogueVisible, ranked, q, fit, minScore, intake, details, vision, visionContext]);
    // The figures describe the list they filter: confirmed-ineligible Programs are left
    // out unless the list includes them, so the top score is always one you can see.
    const { includeIneligible } = vision;
    const { scored, best, closingSoon } = useMemo(() => {
        const all = programs ?? [];
        const counted = includeIneligible ? all : all.filter(view => !isConfirmedIneligible(view));
        const scored = counted.filter(view => currentScore(view) !== null);
        return {
            scored,
            best: scored.reduce<number | null>(
                (top, view) => Math.max(top ?? 0, currentScore(view) ?? 0),
                null
            ),
            closingSoon: counted.filter(view => {
                const deadline = nextDeadline(view.program, details, today);
                return deadline !== null && daysBetween(today, deadline) <= Number(SOON_WINDOW);
            }).length,
        };
    }, [programs, includeIneligible, details, today]);
    const rows = useRef<HTMLDivElement | null>(null);
    /** Where among the shown rows "Show more" revealed its first, until that row has focus. */
    const revealed = useRef<number | null>(null);
    // Keyboard users carry on from the first new row; the page stays where it was.
    useEffect(() => {
        if (revealed.current === null) return;
        const row = rows.current?.children[revealed.current];
        revealed.current = null;
        // In selection mode a row is its checkbox and link; the link is what opens.
        const target = row?.querySelector("a") ?? row;
        if (target instanceof HTMLElement) target.focus({ preventScroll: true });
    }, [queryString]);
    const { selecting, setSelecting, selected, full, select } = useProgramSelection();
    const selectRow = useCallback(
        (programId: string, on: boolean) => select([programId], on),
        [select]
    );
    const intro = useIntro();
    const [lookId, setLookId] = useState<string | null>(null);
    /**
     * What opened the quick look, and whether ↑/↓ moved it since: closing returns to
     * the opener (a row or a Recommended card) unless you stepped through the list,
     * then to the row last shown, so the place in the list is kept.
     */
    const lookReturn = useRef<{ id: string | null; opener: HTMLElement | null; stepped: boolean }>({
        id: null,
        opener: null,
        stepped: false,
    });
    const openLook = useCallback((id: string) => {
        lookReturn.current = {
            id,
            opener: document.activeElement instanceof HTMLElement ? document.activeElement : null,
            stepped: false,
        };
        setLookId(id);
    }, []);
    const moveLook = (id: string) => {
        lookReturn.current = { ...lookReturn.current, id, stepped: true };
        setLookId(id);
    };
    const returnFocus = () => {
        const { id, opener, stepped } = lookReturn.current;
        const row =
            stepped && id
                ? rows.current?.querySelector<HTMLElement>(
                      `[data-program-row="${CSS.escape(id)}"] a[href]`
                  )
                : null;
        (row ?? opener)?.focus();
    };
    // Stepping through the quick look keeps its row in sight behind the panel;
    // opening it leaves the list where it is.
    useEffect(() => {
        if (!lookId || !lookReturn.current.stepped) return;
        rows.current
            ?.querySelector(`[data-program-row="${CSS.escape(lookId)}"]`)
            ?.scrollIntoView({ block: "nearest" });
    }, [lookId]);
    const [comparing, setComparing] = useState(false);
    // A link can name Programs the catalogue no longer lists; they take no place.
    const picked = useMemo(
        () =>
            readCompare(new URLSearchParams(queryString)).filter(id =>
                (programs ?? []).some(item => item.program.id === id)
            ),
        [queryString, programs]
    );
    // The same visit: ticking a box neither moves the page nor adds a Back step.
    const setPicked = useCallback(
        (ids: readonly string[]) => {
            const search = updateCompareParams(new URLSearchParams(queryString), ids).toString();
            navigate(search ? `${pathname}?${search}` : pathname, {
                replace: true,
                keepVisit: true,
            });
        },
        [navigate, pathname, queryString]
    );
    const compareRow = useCallback(
        (programId: string, on: boolean) =>
            setPicked(on ? [...picked, programId] : picked.filter(id => id !== programId)),
        [setPicked, picked]
    );
    if (!home) return null;
    if (intro.visible) return <ProgramsIntro />;

    const hrefWith = (next: URLSearchParams) => {
        const search = next.toString();
        return search ? `${pathname}?${search}` : pathname;
    };
    // A new filter or sort is a new list: it starts again on the first page.
    const filterTo = (next: URLSearchParams) =>
        navigate(hrefWith(updatePagingParams(next, FIRST_PAGE)), { replace: true });
    const setCatalogue = (patch: Partial<DiscoveryFilters>) =>
        filterTo(updateDiscoveryParams(params, patch));
    const setVision = (patch: Partial<VisionFilters>) =>
        filterTo(updateVisionParams(params, patch));
    const resetFilters = () =>
        filterTo(
            updateVisionParams(updateDiscoveryParams(params, DEFAULT_DISCOVERY_FILTERS), {
                ...DEFAULT_VISION_FILTERS,
                tracked: vision.tracked,
                sort: vision.sort,
            })
        );
    const trackedFor = (programId: string) => latestByProgram.get(programId);
    const waitingForTracker =
        opportunities === null && (vision.tracked !== "any" || vision.priority !== "any");
    const hrefFor = (programId: string) =>
        `${programPath(programId)}${queryString ? `?${queryString}` : ""}`;
    const deadlineFor = (view: ProgramView) => nextDeadline(view.program, details, today);
    const { start, end, pageCount } = readPaging(params, visible.length);
    const offset = (start - 1) * PAGE_SIZE;
    const shown = visible.slice(offset, end * PAGE_SIZE);
    // Recommended sits above the first page only; later pages are the list alone.
    const recommended = start === 1 ? recommendedPrograms(visible, RECOMMENDED) : [];
    const pageHref = (page: number) => hrefWith(updatePagingParams(params, { page, pages: 1 }));
    // Grows the visit in place: the page stays scrolled where it was.
    const showMore = () => {
        revealed.current = shown.length;
        navigate(hrefWith(updatePagingParams(params, { pages: end - start + 2 })), {
            replace: true,
            keepVisit: true,
        });
    };

    const pickedViews = picked.flatMap(id => {
        const view = home.programs.find(item => item.program.id === id);
        return view ? [view] : [];
    });
    const compareFull = picked.length >= COMPARE_LIMIT;
    const look = lookId ? (home.programs.find(view => view.program.id === lookId) ?? null) : null;

    const soonActive = vision.deadline === SOON_WINDOW;
    const shownIds = shown.map(item => item.program.id);
    const pagePicked = shownIds.filter(id => selected.has(id)).length;
    const pageChecked =
        pagePicked === 0 ? false : pagePicked === shownIds.length ? true : "indeterminate";

    return (
        <div className="min-w-0 space-y-6">
            <div className="space-y-5">
                <header className="border-line space-y-4 border-b pb-5">
                    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-4">
                        <div className="min-w-0 max-w-xl space-y-1.5">
                            <h1 className="display text-ink text-3xl tracking-tight">
                                {t("home.title")}
                            </h1>
                            <p className="text-ink-2 text-sm leading-relaxed">
                                {t("home.description")}
                            </p>
                        </div>
                        <ScoreControl visible={visible} />
                    </div>
                    <ul className="flex flex-wrap items-center gap-x-6 gap-y-1 text-sm">
                        <Stat
                            label={t("home.stats.programs")}
                            value={format.number(home.programs.length)}
                        />
                        <Stat
                            label={t("home.stats.scored")}
                            value={format.number(scored.length)}
                            active={catalogue.fit === "scored"}
                            onSelect={() =>
                                setCatalogue({
                                    fit: catalogue.fit === "scored" ? "all" : "scored",
                                })
                            }
                        />
                        <Stat
                            label={t("home.stats.best")}
                            value={best === null ? "—" : format.number(best)}
                            tone={best === null ? undefined : fitBand(best)}
                        />
                        <Stat
                            label={t("home.stats.closingSoon", { days: Number(SOON_WINDOW) })}
                            value={format.number(closingSoon)}
                            active={soonActive}
                            onSelect={() =>
                                setVision({ deadline: soonActive ? "any" : SOON_WINDOW })
                            }
                        />
                    </ul>
                </header>
                <DiscoveryToolbar
                    catalogue={catalogue}
                    vision={vision}
                    details={home.details}
                    resultCount={visible.length}
                    totalCount={home.programs.length}
                    countVision={countVision}
                    countCatalogue={countCatalogue}
                    onCatalogue={setCatalogue}
                    onVision={setVision}
                    onReset={resetFilters}
                />
            </div>

            {home.programs.length === 0 ? (
                <Notice>
                    <h2 className="font-medium">{t("home.emptyTitle")}</h2>
                    <p className="mt-1">{t("home.emptyBody")}</p>
                </Notice>
            ) : waitingForTracker ? (
                <p role="status" className="text-ink-3 flex items-center gap-2 text-sm">
                    <Loader2 className="size-4 animate-spin motion-reduce:animate-none" />
                    {t("tracker.loading")}
                </p>
            ) : visible.length === 0 ? (
                <Notice>
                    <h2 className="font-medium">{t("discovery.noResultsTitle")}</h2>
                    <p className="mt-1">{t("discovery.noResultsBody")}</p>
                </Notice>
            ) : (
                <>
                    <RecommendedPrograms
                        views={recommended}
                        details={home.details}
                        hrefFor={hrefFor}
                        trackedFor={trackedFor}
                        deadlineFor={deadlineFor}
                        today={today}
                        onLook={openLook}
                    />
                    <section className="space-y-2">
                        <div className="flex min-h-9 items-center justify-between gap-3">
                            {selecting ? (
                                <label className="text-ink-2 -ml-2 flex cursor-pointer items-center text-sm">
                                    <span className="flex size-9 items-center justify-center">
                                        <Checkbox
                                            checked={pageChecked}
                                            disabled={full && pagePicked === 0}
                                            onCheckedChange={() =>
                                                select(shownIds, pageChecked !== true)
                                            }
                                        />
                                    </span>
                                    {t("selection.selectPage")}
                                </label>
                            ) : recommended.length > 0 ? (
                                <h2 className="text-ink text-sm font-semibold">
                                    {t("recommended.allPrograms")}
                                </h2>
                            ) : (
                                <span />
                            )}
                            {home.canEdit && (
                                <Button
                                    type="button"
                                    variant={selecting ? "secondary" : "ghost"}
                                    size="sm"
                                    aria-pressed={selecting}
                                    onClick={() => setSelecting(!selecting)}
                                >
                                    <ListChecks />
                                    {selecting ? t("selection.done") : t("selection.select")}
                                </Button>
                            )}
                        </div>
                        <div ref={rows} className="-mx-2 space-y-0.5">
                            {shown.map(item => (
                                <ProgramRow
                                    key={item.program.id}
                                    view={item}
                                    details={home.details[item.program.id]}
                                    tracked={trackedFor(item.program.id)}
                                    deadline={deadlineFor(item)}
                                    today={today}
                                    href={hrefFor(item.program.id)}
                                    active={item.program.id === lookId}
                                    onLook={openLook}
                                    onCompare={selecting ? undefined : compareRow}
                                    compared={picked.includes(item.program.id)}
                                    compareFull={compareFull}
                                    comparing={picked.length > 0}
                                    onSelect={selecting ? selectRow : undefined}
                                    checked={selected.has(item.program.id)}
                                    selectDisabled={full && !selected.has(item.program.id)}
                                />
                            ))}
                        </div>
                    </section>
                    {/* Never the scroll anchor: rows revealed above it must not push the page. */}
                    <div className="space-y-4 [overflow-anchor:none]">
                        <p className="text-ink-3 text-center text-sm tabular-nums">
                            {t("pagination.range", {
                                from: offset + 1,
                                to: offset + shown.length,
                                total: visible.length,
                            })}
                        </p>
                        {end < pageCount && (
                            <Button
                                type="button"
                                variant="outline"
                                className="w-full"
                                onClick={showMore}
                            >
                                {t("pagination.showMore", {
                                    count: Math.min(PAGE_SIZE, visible.length - end * PAGE_SIZE),
                                })}
                            </Button>
                        )}
                        {pageCount > 1 && (
                            <ProgramsPager
                                start={start}
                                end={end}
                                pageCount={pageCount}
                                hrefFor={pageHref}
                            />
                        )}
                    </div>
                </>
            )}
            {/* Pinned to the bottom of the list, one above the other; while Programs are
                picked to score, the comparison steps aside and keeps its picks. */}
            <div className="sticky bottom-4 z-10 space-y-2 empty:hidden">
                {!selecting && (
                    <CompareTray
                        views={pickedViews}
                        onRemove={id => setPicked(picked.filter(item => item !== id))}
                        onClear={() => setPicked([])}
                        onOpen={() => setComparing(true)}
                    />
                )}
                <SelectionBar />
            </div>
            {/* The whole filtered list, as the Program page's pager steps it: a Recommended
                card can open a Program that is on another page of the list. */}
            <QuickLook
                views={visible}
                current={look}
                details={look ? home.details[look.program.id] : undefined}
                tracked={look ? trackedFor(look.program.id) : undefined}
                deadline={look ? deadlineFor(look) : null}
                today={today}
                href={look ? hrefFor(look.program.id) : ""}
                onMove={moveLook}
                onClose={() => setLookId(null)}
                onCloseAutoFocus={returnFocus}
                compare={
                    look
                        ? {
                              checked: picked.includes(look.program.id),
                              full: compareFull,
                              onChange: (on: boolean) => compareRow(look.program.id, on),
                          }
                        : { checked: false, full: false, onChange: () => undefined }
                }
            />
            <CompareDialog
                open={comparing && pickedViews.length >= 2}
                onOpenChange={setComparing}
                views={pickedViews}
                details={home.details}
                deadlineFor={deadlineFor}
                trackedFor={trackedFor}
                hrefFor={hrefFor}
                today={today}
            />
        </div>
    );
}

/**
 * Previous, the page numbers and Next, as real links: a page is a new visit, so it
 * opens at the top and Back returns to the page before; ⌘-click opens a browser tab.
 * Every page shown (after "Show more") reads as current.
 */
function ProgramsPager({
    start,
    end,
    pageCount,
    hrefFor,
}: {
    start: number;
    end: number;
    pageCount: number;
    hrefFor: (page: number) => string;
}) {
    const t = useTranslations("accelerators");
    const format = useFormatter();
    return (
        <Pagination aria-label={t("pagination.label")}>
            <PaginationContent>
                <PaginationItem>
                    {start > 1 ? (
                        <PaginationPrevious asChild aria-label={t("pagination.previousLabel")}>
                            <ToolLink href={hrefFor(start - 1)}>
                                {t("pagination.previous")}
                            </ToolLink>
                        </PaginationPrevious>
                    ) : (
                        <PaginationPrevious aria-disabled="true">
                            {t("pagination.previous")}
                        </PaginationPrevious>
                    )}
                </PaginationItem>
                {pageWindow(end, pageCount).map((item, index) => (
                    <PaginationItem key={item === "ellipsis" ? `gap-${index}` : item}>
                        {item === "ellipsis" ? (
                            <PaginationEllipsis label={t("pagination.morePages")} />
                        ) : (
                            <PaginationLink
                                asChild
                                isActive={item >= start && item <= end}
                                aria-label={t("pagination.pageLabel", { page: item })}
                            >
                                <ToolLink href={hrefFor(item)}>{format.number(item)}</ToolLink>
                            </PaginationLink>
                        )}
                    </PaginationItem>
                ))}
                <PaginationItem>
                    {end < pageCount ? (
                        <PaginationNext asChild aria-label={t("pagination.nextLabel")}>
                            <ToolLink href={hrefFor(end + 1)}>{t("pagination.next")}</ToolLink>
                        </PaginationNext>
                    ) : (
                        <PaginationNext aria-disabled="true">{t("pagination.next")}</PaginationNext>
                    )}
                </PaginationItem>
            </PaginationContent>
        </Pagination>
    );
}

/** One figure in the header; a figure that is also a filter toggles it. */
function Stat({
    label,
    value,
    tone,
    active = false,
    onSelect,
}: {
    label: string;
    value: string;
    tone?: FitBand;
    active?: boolean;
    onSelect?: () => void;
}) {
    const body = (
        <>
            <span
                className={cn(
                    "font-semibold tabular-nums",
                    tone ? FIT_BAND_TEXT[tone] : "text-ink"
                )}
            >
                {value}
            </span>
            <span className={active ? "text-brand-ink" : "text-ink-3"}>{label}</span>
        </>
    );
    return (
        <li className="flex">
            {onSelect ? (
                <Button
                    type="button"
                    variant="ghost"
                    aria-pressed={active}
                    onClick={onSelect}
                    className={cn(
                        "-mx-2 h-auto items-baseline gap-1.5 px-2 py-0.5 font-normal",
                        active && "bg-brand-soft"
                    )}
                >
                    {body}
                </Button>
            ) : (
                <span className="inline-flex items-baseline gap-1.5 py-0.5">{body}</span>
            )}
        </li>
    );
}
