"use client";

import { useTranslations } from "next-intl";
import {
    useCallback,
    useId,
    useLayoutEffect,
    useRef,
    useState,
    type CSSProperties,
    type ReactNode,
} from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import {
    LABEL_GAP,
    ROW_LABEL_GAP,
    placeLabels,
    rowLabelSide,
    type LabelPlace,
    type PlacedItem,
    type Timeline,
    type TimelineKind,
} from "../../_lib/commitmentTimeline";
import { useVantageFormat } from "../../_lib/format";
import { CheckInPanel } from "./CheckInPanel";

/**
 * The commitments timeline (direction C): a label column, a track and an
 * action column per row, about four weeks around today. Every row repeats
 * the weekly briefs as dashed lines and today as a brand line; a dot sits on
 * each due date (or the day it was settled), a bar on the time it ran. Check
 * in and Change open in place under the row. On a phone the track folds
 * away: each row is a card that says its date in words.
 */

const COLS = {
    actions:
        "grid-cols-[340px_minmax(0,1fr)_112px] @max-lg:grid-cols-[220px_minmax(0,1fr)_104px] @max-sm:grid-cols-[12px_minmax(0,1fr)_auto]",
    plain: "grid-cols-[340px_minmax(0,1fr)] @max-lg:grid-cols-[220px_minmax(0,1fr)] @max-sm:grid-cols-[12px_minmax(0,1fr)]",
};
const LABEL_CELL =
    "border-line-2 flex min-w-0 flex-col justify-center border-r px-[18px] py-2.5 @max-lg:px-4 @max-sm:border-r-0 @max-sm:p-0";
const TRACK = "pointer-events-none relative min-w-0 overflow-hidden @max-sm:hidden";
const ACTION_CELL =
    "border-line-2 flex items-center justify-center border-l px-2 @max-sm:border-l-0 @max-sm:px-0";

/** The dot on the track: filled for a promise, hollow for one that was dropped. */
const DOT: Record<TimelineKind, string> = {
    open: "bg-ink border-panel",
    late: "bg-warn border-panel",
    done: "bg-success border-panel",
    missed: "bg-danger border-panel",
    dropped: "bg-panel border-ink-4",
};

/** The smaller dot in the legend and on a phone's card. */
const KEY_DOT: Record<TimelineKind, string> = {
    open: "bg-ink",
    late: "bg-warn",
    done: "bg-success",
    missed: "bg-danger",
    dropped: "border-2 border-ink-4",
};

const SETTLED: ReadonlySet<TimelineKind> = new Set(["done", "missed", "dropped"]);

/** An element's width, kept current as it resizes. Zero until measured (and in jsdom). */
function useWidth<T extends HTMLElement>(): [(el: T | null) => void, number] {
    const [el, setEl] = useState<T | null>(null);
    const [width, setWidth] = useState(0);
    useLayoutEffect(() => {
        if (!el) return;
        const measure = () => setWidth(el.offsetWidth);
        measure();
        if (typeof ResizeObserver === "undefined") return;
        const observer = new ResizeObserver(measure);
        observer.observe(el);
        return () => observer.disconnect();
    }, [el]);
    return [setEl, width];
}

type When = {
    key: `track.${Exclude<TimelineKind, "open"> | "ahead"}`;
    values: { date: string; days?: number };
};

/** What a row says about its date on the track ("Dec 9, in 2 days", "Done Dec 5"). */
function whenOf(item: PlacedItem, date: string): When {
    switch (item.kind) {
        case "open":
            return { key: "track.ahead", values: { date, days: item.days } };
        case "late":
            return { key: "track.late", values: { date, days: -item.days } };
        default:
            return { key: `track.${item.kind}`, values: { date } };
    }
}

export function CommitmentTimeline({
    timeline,
    canEdit,
    showEarlier,
    onShowEarlier,
    onChanged,
    className,
}: {
    timeline: Timeline;
    /** The viewer may write commitments at all; each row also needs its own `canEdit`. */
    canEdit: boolean;
    showEarlier: boolean;
    onShowEarlier: (show: boolean) => void;
    /** After a check-in, a change or a reopen: re-read. */
    onChanged: () => void;
    className?: string;
}) {
    const t = useTranslations("vantage.capture.commitments");
    const fmt = useVantageFormat();
    const [trackRef, trackWidth] = useWidth<HTMLDivElement>();
    const [openId, setOpenId] = useState<string | null>(null);
    const editable = (item: PlacedItem) => canEdit && item.commitment.canEdit === true;
    const withActions = [...timeline.open, ...timeline.settled].some(editable);
    const cols = withActions ? COLS.actions : COLS.plain;
    const range = { from: fmt.date(timeline.window.start), to: fmt.date(timeline.window.end) };
    const lines = <Lines timeline={timeline} />;
    const row = (item: PlacedItem) => (
        <Row
            key={item.key}
            item={item}
            cols={cols}
            lines={lines}
            trackWidth={trackWidth}
            withActions={withActions}
            editable={editable(item)}
            open={openId === item.key}
            onOpen={open => setOpenId(open ? item.key : null)}
            onSaved={() => {
                setOpenId(null);
                onChanged();
            }}
        />
    );

    return (
        <section aria-label={t("aria", range)} className={className}>
            <div className="border-line bg-panel @max-sm:overflow-visible @max-sm:rounded-none @max-sm:border-0 @max-sm:bg-transparent overflow-hidden rounded-xl border">
                <div
                    aria-hidden="true"
                    className={cn(
                        "bg-surface-2 dark:bg-panel-2 @max-sm:hidden grid min-h-10",
                        cols
                    )}
                >
                    <div className={cn(LABEL_CELL, "text-ink-2 py-0 text-[12px] font-semibold")}>
                        {t("range", range)}
                    </div>
                    <HeaderTrack timeline={timeline} trackRef={trackRef} trackWidth={trackWidth} />
                    {withActions ? <div className={ACTION_CELL} /> : null}
                </div>

                <Group heading={t("group.open")} cols={cols} lines={lines} actions={withActions}>
                    {timeline.open.length === 0 ? (
                        <li
                            className={cn(
                                "border-line-2 @max-sm:block @max-sm:border-0 @max-sm:pt-1 grid min-h-[60px] border-t",
                                cols
                            )}
                        >
                            <p className={cn(LABEL_CELL, "text-ink-3 text-[13px] leading-[19px]")}>
                                {t("nothingOpen")}
                            </p>
                            <div aria-hidden="true" className={TRACK}>
                                {lines}
                            </div>
                            {withActions ? (
                                <div className={cn(ACTION_CELL, "@max-sm:hidden")} />
                            ) : null}
                        </li>
                    ) : (
                        timeline.open.map(row)
                    )}
                </Group>

                {timeline.settled.length > 0 || timeline.earlier > 0 ? (
                    <Group
                        heading={t("group.settled")}
                        cols={cols}
                        lines={lines}
                        actions={withActions}
                        aside={
                            timeline.earlier > 0 ? (
                                <Button
                                    variant="ghost"
                                    size="sm"
                                    aria-expanded={showEarlier}
                                    onClick={() => onShowEarlier(!showEarlier)}
                                    className="text-ink-2 @max-sm:h-10 -my-1 h-7 px-2 text-[13px]"
                                >
                                    {showEarlier
                                        ? t("earlier.hide")
                                        : t("earlier.show", { count: timeline.earlier })}
                                </Button>
                            ) : null
                        }
                    >
                        {timeline.settled.map(row)}
                    </Group>
                ) : null}
            </div>
            <Legend />
        </section>
    );
}

function Group({
    heading,
    aside,
    cols,
    lines,
    actions,
    children,
}: {
    heading: string;
    aside?: ReactNode;
    cols: string;
    lines: ReactNode;
    actions: boolean;
    children: ReactNode;
}) {
    const id = useId();
    return (
        <section aria-labelledby={id}>
            <div
                className={cn(
                    "border-line-2 @max-sm:mt-5 @max-sm:flex @max-sm:min-h-0 @max-sm:border-0 grid min-h-[60px] border-t",
                    cols
                )}
            >
                <div
                    className={cn(
                        LABEL_CELL,
                        "@max-sm:flex-1 flex-row items-center justify-between gap-2"
                    )}
                >
                    <h2 id={id} className="text-ink-2 text-[12px] font-semibold leading-4">
                        {heading}
                    </h2>
                    {aside}
                </div>
                <div aria-hidden="true" className={TRACK}>
                    {lines}
                </div>
                {actions ? <div className={cn(ACTION_CELL, "@max-sm:hidden")} /> : null}
            </div>
            <ul>{children}</ul>
        </section>
    );
}

/** The weekly briefs as dashed lines and today as a brand line, repeated on every row. */
function Lines({ timeline }: { timeline: Timeline }) {
    return (
        <>
            {timeline.briefs.map(brief => (
                <span
                    key={brief.week}
                    className="border-ink-4 absolute inset-y-0 w-0 border-l border-dashed"
                    style={{ left: `${brief.x}%` }}
                />
            ))}
            <span
                className="border-brand absolute inset-y-0 -ml-px w-0 border-l-2"
                style={{ left: `${timeline.todayX}%` }}
            />
        </>
    );
}

const PLACE_TRANSFORM: Record<LabelPlace, string> = {
    center: "translate(-50%, -50%)",
    after: `translate(${LABEL_GAP}px, -50%)`,
    before: `translate(calc(-100% - ${LABEL_GAP}px), -50%)`,
    hidden: "translate(-50%, -50%)",
};

/** "Nov 30 brief", "Today": at their lines, moved aside where they would collide. */
function HeaderTrack({
    timeline,
    trackRef,
    trackWidth,
}: {
    timeline: Timeline;
    trackRef: (el: HTMLDivElement | null) => void;
    trackWidth: number;
}) {
    const t = useTranslations("vantage.capture.commitments");
    const fmt = useVantageFormat();
    const [widths, setWidths] = useState<Record<string, number>>({});
    const onWidth = useCallback(
        (key: string, width: number) =>
            setWidths(w => (w[key] === width ? w : { ...w, [key]: width })),
        []
    );
    const briefToday = timeline.briefs.some(b => b.today);
    // Today first: where it shares a day with a brief, it takes the near side.
    const labels = [
        ...(briefToday
            ? []
            : [{ key: "today", x: timeline.todayX, text: t("today"), brand: true, weight: 1000 }]),
        ...timeline.briefs.map((brief, i) => ({
            key: brief.week,
            x: brief.x,
            text: brief.today ? t("todayBrief") : t("brief", { date: fmt.date(brief.week) }),
            brand: brief.today,
            weight: brief.today ? 1000 : 10 + i,
        })),
    ];
    const places = placeLabels(
        labels.map(l => ({
            x: (l.x / 100) * trackWidth,
            width: widths[l.key] ?? 0,
            weight: l.weight,
        })),
        trackWidth
    );
    return (
        <div ref={trackRef} className="@max-sm:hidden relative min-w-0 overflow-hidden">
            {labels.map((l, i) => (
                <MeasuredLabel
                    key={l.key}
                    id={l.key}
                    onWidth={onWidth}
                    className={cn(
                        "absolute top-1/2 whitespace-nowrap text-[12px] font-medium leading-4",
                        l.brand ? "text-brand-ink" : "text-ink-2"
                    )}
                    style={{
                        left: `${l.x}%`,
                        transform: PLACE_TRANSFORM[places[i]!],
                        visibility: places[i] === "hidden" ? "hidden" : undefined,
                    }}
                >
                    {l.text}
                </MeasuredLabel>
            ))}
        </div>
    );
}

function MeasuredLabel({
    id,
    onWidth,
    className,
    style,
    children,
}: {
    id: string;
    onWidth: (id: string, width: number) => void;
    className: string;
    style: CSSProperties;
    children: ReactNode;
}) {
    const [ref, width] = useWidth<HTMLSpanElement>();
    useLayoutEffect(() => onWidth(id, width), [id, width, onWidth]);
    return (
        <span ref={ref} className={className} style={style}>
            {children}
        </span>
    );
}

function Row({
    item,
    cols,
    lines,
    trackWidth,
    withActions,
    editable,
    open,
    onOpen,
    onSaved,
}: {
    item: PlacedItem;
    cols: string;
    lines: ReactNode;
    trackWidth: number;
    withActions: boolean;
    editable: boolean;
    open: boolean;
    onOpen: (open: boolean) => void;
    onSaved: () => void;
}) {
    const t = useTranslations("vantage.capture.commitments");
    const tc = useTranslations("vantage.checkIn");
    const fmt = useVantageFormat();
    const titleId = useId();
    const panelId = useId();
    const button = useRef<HTMLButtonElement>(null);
    const [labelRef, labelWidth] = useWidth<HTMLSpanElement>();
    const c = item.commitment;
    const late = item.kind === "late";
    const settled = SETTLED.has(item.kind);
    const date = fmt.date(item.on);
    const when = whenOf(item, date);
    const rich = t.rich(when.key, { ...when.values, b: chunks => <b>{chunks}</b> });
    const plain = t.markup(when.key, { ...when.values, b: chunks => chunks });
    const sep = t("separator");

    // The marks' extent: the dot, and the bar when there is one.
    const left = Math.min(item.x, item.span?.left ?? item.x);
    const right = Math.max(item.x, item.span ? item.span.left + item.span.width : item.x);
    const side = rowLabelSide({
        // A settled bar reads "Done Dec 5 ——●"; everything else says its date after the dot.
        prefer: settled && item.span ? "before" : "after",
        left: (left / 100) * trackWidth,
        right: (right / 100) * trackWidth,
        width: labelWidth,
        trackWidth,
    });

    const clip = (text: string | null) => (text ?? "").trim();
    const privacy = c.shared ? [] : [t("meta.private")];
    // When a settled one was due, and the topic it was promised on (when it came from one).
    const wasDue = settled ? [t("meta.wasDue", { date: fmt.date(c.dueOn) })] : [];
    const topic = clip(c.topicTitle) ? [t("meta.from", { topic: clip(c.topicTitle) })] : [];
    const desktopMeta = [
        c.owner,
        ...wasDue,
        ...topic,
        settled
            ? clip(c.outcome)
                ? t("meta.learned", { outcome: clip(c.outcome) })
                : t("meta.noNote")
            : clip(c.test)
              ? t("meta.settledBy", { test: clip(c.test) })
              : t("meta.noTest"),
        ...privacy,
    ].join(sep);
    const phoneMeta = settled
        ? [
              plain,
              ...wasDue,
              ...topic,
              ...(clip(c.outcome) ? [clip(c.outcome)] : []),
              ...privacy,
          ].join(sep)
        : [
              c.owner,
              late
                  ? t("due.late", { date, days: -item.days })
                  : t("due.ahead", { date, days: Math.max(0, item.days) }),
              ...topic,
              ...privacy,
              ...(clip(c.test) ? [] : [t("meta.noTest")]),
          ].join(sep);

    const close = () => {
        onOpen(false);
        button.current?.focus();
    };

    return (
        <li
            className={cn(
                "border-line-2 @max-sm:mt-2 @max-sm:min-h-0 @max-sm:items-start @max-sm:gap-x-3 @max-sm:rounded-[10px] @max-sm:border @max-sm:border-line @max-sm:bg-panel @max-sm:px-3.5 @max-sm:py-3 grid min-h-[60px] border-t",
                cols
            )}
        >
            <span
                aria-hidden="true"
                className={cn(
                    "@max-sm:block mt-1 hidden size-3 shrink-0 rounded-full",
                    KEY_DOT[item.kind]
                )}
            />
            <div className={LABEL_CELL}>
                <p id={titleId} className="text-ink text-[14px] font-medium leading-5">
                    {c.title}
                </p>
                <p className="text-ink-3 @max-sm:hidden mt-0.5 text-[12px] leading-[17px]">
                    {desktopMeta}
                    <span className="sr-only">
                        {sep}
                        {plain}
                    </span>
                </p>
                <p
                    className={cn(
                        "@max-sm:block mt-0.5 hidden text-[13px] leading-[18px]",
                        late ? "text-warn-ink" : "text-ink-2"
                    )}
                >
                    {phoneMeta}
                </p>
            </div>
            <div aria-hidden="true" className={TRACK}>
                {lines}
                {item.span ? (
                    <span
                        className={cn(
                            "absolute top-1/2 -mt-[3px] h-1.5 rounded-[3px]",
                            late ? "bg-warn/35" : "bg-line"
                        )}
                        style={{ left: `${item.span.left}%`, width: `${item.span.width}%` }}
                    />
                ) : null}
                <span
                    className={cn(
                        "absolute top-1/2 -ml-[7px] -mt-[7px] size-3.5 rounded-full border-2",
                        DOT[item.kind]
                    )}
                    style={{ left: `${item.x}%` }}
                />
                <span
                    ref={labelRef}
                    className={cn(
                        "bg-panel absolute top-1/2 whitespace-nowrap rounded px-[5px] py-px text-[12px] leading-4",
                        late
                            ? "text-warn-ink [&_b]:text-warn-ink [&_b]:font-medium"
                            : "text-ink-2 [&_b]:text-ink [&_b]:font-medium"
                    )}
                    style={
                        side === "after"
                            ? {
                                  left: `${right}%`,
                                  transform: `translate(${ROW_LABEL_GAP}px, -50%)`,
                              }
                            : {
                                  left: `${left}%`,
                                  transform: `translate(calc(-100% - ${ROW_LABEL_GAP}px), -50%)`,
                              }
                    }
                >
                    {rich}
                </span>
            </div>
            {withActions ? (
                <div className={ACTION_CELL}>
                    {editable ? (
                        <Button
                            ref={button}
                            variant="ghost"
                            size="sm"
                            aria-expanded={open}
                            aria-controls={open ? panelId : undefined}
                            aria-describedby={titleId}
                            onClick={() => onOpen(!open)}
                            className="text-ink-2 @max-sm:h-10 font-normal"
                        >
                            {settled ? tc("change") : tc("checkIn")}
                        </Button>
                    ) : null}
                </div>
            ) : null}
            {open ? (
                <CheckInPanel id={panelId} commitment={c} onSaved={onSaved} onClose={close} />
            ) : null}
        </li>
    );
}

function Legend() {
    const t = useTranslations("vantage.capture.commitments");
    const kinds = ["open", "done", "missed", "dropped"] as const;
    return (
        <p className="text-ink-3 mt-2.5 flex flex-wrap items-center gap-x-[18px] gap-y-1.5 text-[12px] leading-4">
            {kinds.map(kind => (
                <span key={kind} className="inline-flex items-center gap-1.5">
                    <span
                        aria-hidden="true"
                        className={cn("size-2.5 shrink-0 rounded-full", KEY_DOT[kind])}
                    />
                    {t(`legend.${kind}`)}
                </span>
            ))}
            <span className="@max-sm:hidden inline-flex items-center gap-1.5">
                <span
                    aria-hidden="true"
                    className="border-ink-4 h-2.5 w-4 shrink-0 rounded-[3px] border border-dashed"
                />
                {t("legend.brief")}
            </span>
        </p>
    );
}
