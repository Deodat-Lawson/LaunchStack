"use client";

import { CircleAlert, Pencil, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { useEffect, useId, useMemo, useRef, useState } from "react";
import { toast } from "sonner";

import { EmptyState, InlineError } from "~/components/tools/EmptyState";
import { PageHeader } from "~/components/tools/PageHeader";
import { SkeletonRows } from "~/components/tools/SkeletonRows";
import { useToolRouter, useToolSearchParams } from "~/components/tool-app/nav";
import { Button } from "~/components/ui/button";
import { Checkbox } from "~/components/ui/checkbox";
import { Input } from "~/components/ui/input";
import { Label } from "~/components/ui/label";
import { Spinner } from "~/components/ui/spinner";
import { Textarea } from "~/components/ui/textarea";
import { SEGMENT_LIMITS } from "~/lib/prospects/segment-limits";
import {
    isSegmentDraftHandoff,
    peekHandoff,
    type SegmentDraftHandoff,
} from "~/lib/tool-app/handoff";
import { useErrorText } from "~/lib/tools/errorText";
import { useResource } from "~/lib/tools/useResource";
import { cn } from "~/lib/utils";

import { prospectsApi, type CheckedPlace, type SegmentDraft, type SegmentDto } from "../api";
import { PasteBox } from "../_components/PasteBox";
import { useProspects } from "../_lib/context";
import { newSegmentsHref } from "../_lib/newSegments";

/** Segments one Create makes (the batch route's limit). */
const MAX_BATCH = 12;

/** Places are typed the way people write them, several separated by ";" or a new line. */
const PLACE_SPLIT = /[;\n]+/;

interface DraftRow {
    id: string;
    name: string;
    kinds: string[];
    on: boolean;
}

type Stage =
    | { at: "paste"; gone: boolean }
    | { at: "reading"; source: SegmentDraftHandoff }
    | { at: "failed"; source: SegmentDraftHandoff; message: string }
    | { at: "noBuyers"; source: SegmentDraftHandoff }
    | { at: "review"; source: SegmentDraftHandoff; draft: SegmentDraft }
    | { at: "created"; made: Made[] };

/** A segment just created, with the kinds of buyer the reader settled on for it. */
interface Made {
    segment: SegmentDto;
    kinds: string[];
}

/**
 * Several segments at once, from what someone already wrote down: a Chat
 * answer handed over by its "Make segments" button (`?h=<key>`, see
 * ~/lib/tool-app/handoff) or text pasted into New segment. One model call
 * drafts a segment per kind of buyer; the reader checks them here, adds
 * where to look once for all of them, and creates them together.
 */
export function NewSegmentsScreen() {
    const t = useTranslations("growth.prospects.newSegments");
    const errorText = useErrorText();
    const params = useToolSearchParams();
    const router = useToolRouter();
    const key = params.get("h");
    const [stage, setStage] = useState<Stage>(() => initialStage(key));

    // "Make segments" pressed again while this screen is open: same path,
    // new key. Start over with the new answer.
    const seenKey = useRef(key);
    useEffect(() => {
        if (key === seenKey.current) return;
        seenKey.current = key;
        setStage(initialStage(key));
    }, [key]);

    // One draft call per text read.
    const source = stage.at === "reading" ? stage.source : null;
    useEffect(() => {
        if (!source) return;
        let live = true;
        readDraft(source)
            .then(draft => {
                if (!live) return;
                setStage(
                    draft.segments.length === 0
                        ? { at: "noBuyers", source }
                        : { at: "review", source, draft }
                );
            })
            .catch((e: unknown) => {
                if (!live) return;
                setStage({ at: "failed", source, message: errorText(e, t("draftFailed")) });
            });
        return () => {
            live = false;
        };
        // errorText and t are stable enough; the read is per source.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [source]);

    // Text pasted here goes through the same handoff as Chat's, so the
    // review survives leaving the tab and coming back.
    const read = (handoff: SegmentDraftHandoff) => router.replace(newSegmentsHref(handoff));
    const pasteAgain = () => {
        setStage({ at: "paste", gone: false });
        if (key) router.replace("/prospects/new");
    };

    switch (stage.at) {
        case "paste":
            return (
                <div className="flex flex-col gap-6">
                    <PageHeader title={t("title")} sub={t("pasteSub")} />
                    {stage.gone && (
                        <p className="text-ink-2 max-w-[70ch] text-[13px]" role="status">
                            {t("handoffGone")}
                        </p>
                    )}
                    <section className="border-line bg-panel max-w-[720px] rounded-lg border p-5">
                        <PasteBox onRead={read} autoFocus />
                    </section>
                </div>
            );
        case "reading":
            return (
                <div className="flex flex-col gap-6" aria-busy="true">
                    <PageHeader
                        title={t("title")}
                        sub={<SourceLine source={stage.source} reading />}
                    />
                    <SkeletonRows rows={6} height={44} />
                </div>
            );
        case "failed":
            return (
                <div className="flex flex-col gap-6">
                    <PageHeader title={t("title")} sub={<SourceLine source={stage.source} />} />
                    <InlineError
                        message={stage.message}
                        // A failed read is not cached, so this asks the model again.
                        onRetry={() => setStage({ at: "reading", source: stage.source })}
                    />
                    <div>
                        <Button type="button" variant="outline" size="sm" onClick={pasteAgain}>
                            {t("pasteDifferent")}
                        </Button>
                    </div>
                </div>
            );
        case "noBuyers":
            return (
                <div className="flex flex-col gap-6">
                    <PageHeader title={t("title")} sub={<SourceLine source={stage.source} />} />
                    <EmptyState
                        title={t("noBuyersTitle")}
                        body={t("noBuyersBody")}
                        action={
                            <Button type="button" size="sm" onClick={pasteAgain}>
                                {t("pasteDifferent")}
                            </Button>
                        }
                    />
                </div>
            );
        case "review":
            return (
                <DraftReview
                    source={stage.source}
                    draft={stage.draft}
                    onCreated={made => {
                        created.set(stage.source, made);
                        setStage({ at: "created", made });
                    }}
                />
            );
        case "created":
            return <CreatedList made={stage.made} />;
    }
}

/**
 * One draft call per text read. React runs a screen's effects twice in
 * development, and a tool tab remounts its screen when the reader leaves and
 * comes back; both reuse the first call instead of paying for the model
 * again. Kept for the page's life, like the handoff itself.
 */
const reads = new WeakMap<SegmentDraftHandoff, Promise<SegmentDraft>>();
function readDraft(source: SegmentDraftHandoff): Promise<SegmentDraft> {
    let read = reads.get(source);
    if (!read) {
        read = prospectsApi
            .draftSegments({ text: source.text, context: source.context })
            .then(res => res.draft);
        reads.set(source, read);
        read.catch(() => reads.delete(source));
    }
    return read;
}

/** Drafts already created, so coming back to one shows what was made, not the review again. */
const created = new WeakMap<SegmentDraftHandoff, Made[]>();

function initialStage(key: string | null): Stage {
    const handed = peekHandoff(key);
    if (isSegmentDraftHandoff(handed)) {
        const made = created.get(handed);
        return made ? { at: "created", made } : { at: "reading", source: handed };
    }
    // A key that no longer reads back: the page was reloaded since.
    return { at: "paste", gone: Boolean(key) };
}

/** Where the text came from, under the screen's title. */
function SourceLine({
    source,
    reading = false,
}: {
    source: SegmentDraftHandoff;
    reading?: boolean;
}) {
    const t = useTranslations("growth.prospects.newSegments");
    const from =
        source.from === "chat"
            ? source.question
                ? t("fromChatQuestion", { question: clip(source.question, 90) })
                : t("fromChat")
            : t("fromPaste");
    return <span>{reading ? joinSentences(from, t("reading")) : from}</span>;
}

// ─── Review ──────────────────────────────────────────────────────────────────

function DraftReview({
    source,
    draft,
    onCreated,
}: {
    source: SegmentDraftHandoff;
    draft: SegmentDraft;
    onCreated: (made: Made[]) => void;
}) {
    const t = useTranslations("growth.prospects.newSegments");
    const errorText = useErrorText();
    const { reloadSegments, setSegmentId } = useProspects();
    const router = useToolRouter();
    const id = useId();

    const [rows, setRows] = useState<DraftRow[]>(() =>
        draft.segments.map((segment, i) => ({
            id: `row-${i}`,
            name: segment.name,
            kinds: segment.kinds,
            on: true,
        }))
    );
    const [editing, setEditing] = useState<string | null>(null);
    const usedBy = draft.usedBy ? t("usedBy", { who: draft.usedBy }) : "";
    const [offering, setOffering] = useState(() => {
        const said = draft.offering?.trim() ?? "";
        return said && usedBy ? joinSentences(said, usedBy) : said || usedBy;
    });
    const [notFit, setNotFit] = useState(draft.notFit ?? "");
    const places = usePlaces(draft.places);
    const [busy, setBusy] = useState(false);

    const ticked = rows.filter(r => r.on);
    const emptyRow = ticked.some(r => r.kinds.length === 0 || !r.name.trim());
    const offeringTrimmed = offering.trim();
    // Nothing said what you sell: who uses it is kept, but is not by itself an offering.
    const onlyUsedBy = !draft.offering?.trim() && offeringTrimmed === usedBy.trim();
    const blocker = !places.typed
        ? t("hintPlaces")
        : !places.checked
          ? t("hintCheck")
          : places.unsettled
            ? t("hintSettle")
            : places.territories.length === 0
              ? t("hintPlaces")
              : ticked.length === 0
                ? t("hintNone")
                : ticked.length > MAX_BATCH
                  ? t("hintTooMany", { max: MAX_BATCH })
                  : emptyRow
                    ? t("hintKinds")
                    : !offeringTrimmed || onlyUsedBy
                      ? t("hintOffering")
                      : offeringTrimmed.length > SEGMENT_LIMITS.offering
                        ? t("hintOfferingLong", { max: SEGMENT_LIMITS.offering })
                        : null;

    const create = async () => {
        if (blocker || busy) return;
        setBusy(true);
        try {
            const asked = ticked.map(r => ({ name: r.name.trim(), kinds: r.kinds }));
            const { segments } = await prospectsApi.createSegments({
                offering: offeringTrimmed,
                notFit: notFit.trim() || undefined,
                territories: places.territories,
                segments: asked,
            });
            await reloadSegments();
            if (segments[0]) setSegmentId(segments[0].id);
            toast.success(t("createdToast", { count: segments.length }));
            // The server answers in the order it was asked.
            onCreated(
                segments.map((segment, i) => ({
                    segment,
                    kinds: segments.length === asked.length ? asked[i]!.kinds : [],
                }))
            );
        } catch (e) {
            toast.error(errorText(e, t("createFailed")));
        } finally {
            setBusy(false);
        }
    };

    const offeringNote =
        draft.offeringSource === "text"
            ? t("offeringFromText")
            : draft.offeringSource === "context"
              ? t("offeringFromContext")
              : draft.offeringSource === "profile"
                ? t("offeringFromProfile")
                : t("offeringMissing");

    return (
        <div className="flex flex-col gap-6">
            <PageHeader
                title={t("drafted", { count: rows.length })}
                accent={source.from === "chat" ? t("draftedAccentChat") : t("draftedAccentText")}
                sub={
                    source.question
                        ? joinSentences(
                              t("answerTo", { question: clip(source.question, 90) }),
                              t("reviewSub")
                          )
                        : t("reviewSub")
                }
            />

            <section
                aria-labelledby={`${id}-shared`}
                className="border-line bg-panel rounded-lg border"
            >
                <h2
                    id={`${id}-shared`}
                    className="text-ink-3 border-line-2 border-b px-4 py-2.5 text-xs"
                >
                    {t("sameForAll", { count: rows.length })}
                </h2>
                <div className="@max-md:grid-cols-1 @max-md:gap-y-1.5 grid grid-cols-[120px_minmax(0,1fr)] gap-x-4 gap-y-4 px-4 py-4 text-[13px]">
                    <Label
                        htmlFor={`${id}-places`}
                        className="text-ink-3 @max-md:pt-0 self-start pt-2 font-normal"
                    >
                        {t("where")}
                    </Label>
                    <PlacesField id={`${id}-places`} places={places} segments={rows.length} />

                    <Label
                        htmlFor={`${id}-offering`}
                        className="text-ink-3 @max-md:mt-3 @max-md:pt-0 self-start pt-2 font-normal"
                    >
                        {t("whatYouSell")}
                    </Label>
                    <div className="grid gap-1.5">
                        <Textarea
                            id={`${id}-offering`}
                            rows={3}
                            value={offering}
                            onChange={e => setOffering(e.target.value)}
                            className="text-[13px]"
                            aria-describedby={`${id}-offering-note`}
                        />
                        <p id={`${id}-offering-note`} className="text-ink-3 text-xs">
                            {offeringNote}
                        </p>
                    </div>

                    <Label
                        htmlFor={`${id}-notfit`}
                        className="text-ink-3 @max-md:mt-3 @max-md:pt-0 self-start pt-2 font-normal"
                    >
                        {t("notFit")}
                    </Label>
                    <div className="grid gap-1.5">
                        <Textarea
                            id={`${id}-notfit`}
                            rows={2}
                            value={notFit}
                            onChange={e => setNotFit(e.target.value)}
                            placeholder={t("notFitPlaceholder")}
                            className="text-[13px]"
                        />
                        {draft.notFit && (
                            <p className="text-ink-3 text-xs">{t("notFitFromText")}</p>
                        )}
                    </div>
                </div>
            </section>

            <section aria-label={t("rowsAria")}>
                <ul className="border-line bg-panel divide-line-2 divide-y rounded-lg border">
                    {rows.map(row => (
                        <SegmentRow
                            key={row.id}
                            row={row}
                            editing={editing === row.id}
                            onEdit={() => setEditing(editing === row.id ? null : row.id)}
                            onChange={next =>
                                setRows(rs => rs.map(r => (r.id === row.id ? next : r)))
                            }
                        />
                    ))}
                </ul>
                {draft.notKept.length > 0 && (
                    <p className="text-ink-3 mt-2 max-w-[70ch] text-xs">
                        {t("notKept", { items: draft.notKept.join("; ") })}
                    </p>
                )}
            </section>

            <div className="border-line flex flex-wrap items-center justify-end gap-3 border-t pt-4">
                {blocker && (
                    <p className="text-ink-3 mr-auto text-[13px]" role="status">
                        {blocker}
                    </p>
                )}
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={() => router.push("/prospects")}
                >
                    {t("cancel")}
                </Button>
                <Button
                    type="button"
                    size="sm"
                    disabled={Boolean(blocker) || busy}
                    aria-disabled={Boolean(blocker) || busy}
                    onClick={() => void create()}
                >
                    {busy && <Spinner className="size-3.5" />}
                    {t("create", { count: ticked.length })}
                </Button>
            </div>
        </div>
    );
}

function SegmentRow({
    row,
    editing,
    onEdit,
    onChange,
}: {
    row: DraftRow;
    editing: boolean;
    onEdit: () => void;
    onChange: (row: DraftRow) => void;
}) {
    const t = useTranslations("growth.prospects.newSegments");
    const id = useId();
    const [adding, setAdding] = useState("");
    const add = () => {
        const kind = adding.trim().toLowerCase().slice(0, 128);
        if (!kind) return;
        if (!row.kinds.includes(kind) && row.kinds.length < SEGMENT_LIMITS.buyers) {
            onChange({ ...row, kinds: [...row.kinds, kind] });
        }
        setAdding("");
    };
    const noKinds = row.kinds.length === 0;
    return (
        <li className={cn(editing && "bg-panel-2")}>
            <div className="flex min-h-11 items-center gap-3 py-1.5 pl-4 pr-2">
                <Checkbox
                    id={`${id}-on`}
                    checked={row.on}
                    onCheckedChange={v => onChange({ ...row, on: v === true })}
                    aria-label={t("include", { name: row.name })}
                />
                <div className="min-w-0 flex-1">
                    <div
                        className={cn(
                            "text-[13px] font-medium",
                            row.on ? "text-ink" : "text-ink-3"
                        )}
                    >
                        {row.name}
                    </div>
                    <div
                        className={cn(
                            "truncate text-xs",
                            row.on && noKinds ? "text-danger" : "text-ink-3"
                        )}
                    >
                        {noKinds ? t("noKinds") : row.kinds.join(" · ")}
                    </div>
                </div>
                <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="text-ink-3 size-8"
                    aria-label={t("edit", { name: row.name })}
                    aria-expanded={editing}
                    onClick={onEdit}
                >
                    <Pencil className="size-3.5" aria-hidden />
                </Button>
            </div>
            {editing && (
                <div className="grid gap-3 pb-4 pl-11 pr-4">
                    <div className="grid gap-1.5">
                        <Label htmlFor={`${id}-name`} className="text-ink-3 text-xs font-normal">
                            {t("name")}
                        </Label>
                        <Input
                            id={`${id}-name`}
                            value={row.name}
                            maxLength={SEGMENT_LIMITS.name}
                            onChange={e => onChange({ ...row, name: e.target.value })}
                            className="h-8 max-w-sm text-[13px]"
                        />
                    </div>
                    <div className="grid gap-1.5">
                        <span className="text-ink-3 text-xs">{t("kinds")}</span>
                        <div className="flex flex-wrap items-center gap-1.5">
                            {row.kinds.map(kind => (
                                <span
                                    key={kind}
                                    className="border-line bg-panel inline-flex h-6 items-center gap-1 rounded-md border pl-2 pr-1 text-xs"
                                >
                                    {kind}
                                    <button
                                        type="button"
                                        onClick={() =>
                                            onChange({
                                                ...row,
                                                kinds: row.kinds.filter(k => k !== kind),
                                            })
                                        }
                                        aria-label={t("removeKind", { kind })}
                                        className="text-ink-3 hover:text-ink focus-visible:ring-brand/50 grid size-4 place-items-center rounded outline-none focus-visible:ring-2"
                                    >
                                        <X className="size-3" aria-hidden />
                                    </button>
                                </span>
                            ))}
                            <Input
                                value={adding}
                                onChange={e => setAdding(e.target.value)}
                                onKeyDown={e => {
                                    if (e.key === "Enter") {
                                        e.preventDefault();
                                        add();
                                    }
                                }}
                                onBlur={add}
                                placeholder={t("addKindPlaceholder")}
                                aria-label={t("addKind")}
                                className="h-6 w-48 text-xs"
                            />
                        </div>
                    </div>
                    <div>
                        <Button type="button" variant="outline" size="sm" onClick={onEdit}>
                            {t("done")}
                        </Button>
                    </div>
                </div>
            )}
        </li>
    );
}

// ─── Places ──────────────────────────────────────────────────────────────────

/** What /places/check takes for one place. */
const PLACE_MAX = 128;

interface PlacesState {
    text: string;
    setText: (text: string) => void;
    typed: boolean;
    checking: boolean;
    checked: CheckedPlace[] | null;
    failed: string | null;
    /** Places the reader still has to answer for: a weak match not yet accepted, or one not found. */
    unsettled: boolean;
    territories: Array<{ country: string; region?: string }>;
    isAccepted: (input: string) => boolean;
    check: () => void;
    accept: (input: string) => void;
    remove: (input: string) => void;
    edit: () => void;
}

function usePlaces(initial: string[]): PlacesState {
    const t = useTranslations("growth.prospects.newSegments");
    const errorText = useErrorText();
    const [text, setTextRaw] = useState(initial.join("; "));
    const [checked, setChecked] = useState<CheckedPlace[] | null>(null);
    const [accepted, setAccepted] = useState<Set<string>>(new Set());
    const [checking, setChecking] = useState(false);
    const [failed, setFailed] = useState<string | null>(null);
    const list = useMemo(() => splitPlaces(text), [text]);

    const check = async (places = list) => {
        if (places.length === 0) return;
        if (places.length > SEGMENT_LIMITS.places) {
            setFailed(t("tooManyPlaces", { count: places.length, max: SEGMENT_LIMITS.places }));
            return;
        }
        const long = places.find(p => p.length > PLACE_MAX);
        if (long) {
            setFailed(t("placeTooLong", { max: PLACE_MAX }));
            return;
        }
        setChecking(true);
        setFailed(null);
        try {
            const res = await prospectsApi.checkPlaces({ places });
            setChecked(res.places);
            setAccepted(new Set());
        } catch (e) {
            setFailed(errorText(e, t("checkFailed")));
        } finally {
            setChecking(false);
        }
    };

    // Places the text itself named are checked straight away.
    const autoChecked = useRef(false);
    useEffect(() => {
        if (autoChecked.current || initial.length === 0) return;
        autoChecked.current = true;
        void check(splitPlaces(initial.join(";")));
        // Once, for the draft's own places.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, []);

    const isAccepted = (input: string) => accepted.has(input);
    const unsettled = (checked ?? []).some(
        p => p.status === "notFound" || (p.status === "weak" && !accepted.has(p.input))
    );
    const territories = dedupe(
        (checked ?? []).flatMap(p =>
            p.territory && (p.status === "ok" || accepted.has(p.input)) ? [p.territory] : []
        )
    );

    return {
        text,
        setText: next => {
            setTextRaw(next);
            setChecked(null);
            setFailed(null);
        },
        typed: list.length > 0,
        checking,
        checked,
        failed,
        unsettled,
        territories,
        isAccepted,
        check: () => void check(),
        accept: input => setAccepted(a => new Set(a).add(input)),
        remove: input => {
            const rest = (checked ?? []).filter(p => p.input !== input);
            setTextRaw(rest.map(p => p.input).join("; "));
            // Nothing left to show as chips: back to the box.
            setChecked(rest.length > 0 ? rest : null);
        },
        edit: () => setChecked(null),
    };
}

function splitPlaces(text: string): string[] {
    return text
        .split(PLACE_SPLIT)
        .map(s => s.trim())
        .filter(Boolean);
}

function dedupe(territories: Array<{ country: string; region?: string }>) {
    const seen = new Set<string>();
    return territories.filter(tr => {
        const k = `${tr.country}:${tr.region ?? ""}`;
        if (seen.has(k)) return false;
        seen.add(k);
        return true;
    });
}

function PlacesField({
    id,
    places,
    segments,
}: {
    id: string;
    places: PlacesState;
    segments: number;
}) {
    const t = useTranslations("growth.prospects.newSegments");
    const suggestion = useResource("segment-suggestion", () => prospectsApi.segmentSuggestion());
    const here = suggestion.data?.suggestion.place ?? null;

    if (places.checked) {
        const problems = places.checked.filter(
            p => p.status === "notFound" || (p.status === "weak" && !places.isAccepted(p.input))
        );
        return (
            <div className="grid gap-2">
                <div
                    className="flex flex-wrap items-center gap-1.5"
                    aria-label={t("placesChecked")}
                >
                    {places.checked.map(p => (
                        <PlaceChip key={p.input} place={p} accepted={places.isAccepted(p.input)} />
                    ))}
                    <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="text-brand-ink h-auto px-1 text-[13px] font-normal"
                        onClick={places.edit}
                    >
                        {t("placesChange")}
                    </Button>
                </div>
                {problems.map(p => (
                    <PlaceProblem key={p.input} place={p} places={places} />
                ))}
            </div>
        );
    }

    return (
        <div className="grid gap-2">
            {!places.typed && (
                <p className="text-ink-2 pt-2">{t("whereMissing", { count: segments })}</p>
            )}
            <div className="flex flex-wrap gap-2">
                <Input
                    id={id}
                    value={places.text}
                    onChange={e => places.setText(e.target.value)}
                    onKeyDown={e => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            places.check();
                        }
                    }}
                    placeholder={t("wherePlaceholder")}
                    className="h-8 min-w-0 flex-[1_1_16rem] text-[13px]"
                />
                {here && !places.typed && (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        onClick={() => places.setText(here)}
                    >
                        {t("whereYouAre", { place: here })}
                    </Button>
                )}
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    disabled={!places.typed || places.checking}
                    onClick={places.check}
                >
                    {places.checking && <Spinner className="size-3.5" />}
                    {places.checking ? t("checkingPlaces") : t("checkPlaces")}
                </Button>
            </div>
            {places.failed && (
                <p className="text-danger text-xs" role="alert">
                    {places.failed}
                </p>
            )}
        </div>
    );
}

function PlaceChip({ place, accepted }: { place: CheckedPlace; accepted: boolean }) {
    const t = useTranslations("growth.prospects.newSegments");
    if (place.status === "ok" || (place.status === "weak" && accepted)) {
        return (
            <span
                title={place.input}
                className="border-line bg-panel text-ink inline-flex h-6 items-center rounded-md border px-2 text-xs"
            >
                {place.label ?? place.input}
            </span>
        );
    }
    return (
        <span className="border-warn bg-warn-soft text-warn-ink inline-flex h-6 items-center gap-1 rounded-md border px-2 text-xs font-medium">
            <CircleAlert className="size-3" aria-hidden />
            {place.status === "weak"
                ? t("placeWeak", { input: place.input, label: place.label ?? "" })
                : t("placeNotFound", { input: place.input })}
        </span>
    );
}

function PlaceProblem({ place, places }: { place: CheckedPlace; places: PlacesState }) {
    const t = useTranslations("growth.prospects.newSegments");
    return (
        <div className="border-warn bg-warn-soft flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md border px-3 py-2">
            <p className="text-warn-ink min-w-0 flex-[1_1_18rem] text-[13px]">
                {place.status === "weak"
                    ? t("placeWeakHelp", { input: place.input, label: place.label ?? "" })
                    : t("placeNotFoundHelp", { input: place.input })}
            </p>
            <div className="flex gap-2">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    onClick={() => places.remove(place.input)}
                >
                    {t("placeRemove", { input: place.input })}
                </Button>
                {place.status === "weak" && place.label && (
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        onClick={() => places.accept(place.input)}
                    >
                        {t("placeUse", { label: place.label })}
                    </Button>
                )}
            </div>
        </div>
    );
}

// ─── Created ─────────────────────────────────────────────────────────────────

function CreatedList({ made }: { made: Made[] }) {
    const t = useTranslations("growth.prospects.newSegments");
    const { setSegmentId, startRun } = useProspects();
    const [starting, setStarting] = useState<string | null>(null);
    const find = async (segmentId: string) => {
        setStarting(segmentId);
        try {
            setSegmentId(segmentId);
            await startRun({ segmentId });
        } finally {
            setStarting(null);
        }
    };
    return (
        <div className="flex flex-col gap-6">
            <PageHeader title={t("createdTitle", { count: made.length })} sub={t("createdSub")} />
            <ul className="border-line bg-panel divide-line-2 max-w-[760px] divide-y rounded-lg border">
                {made.map(({ segment, kinds }) => (
                    <li
                        key={segment.id}
                        className="flex min-h-12 items-center gap-3 py-2 pl-4 pr-3"
                    >
                        <div className="min-w-0 flex-1">
                            <div className="text-ink text-[13px] font-medium">{segment.name}</div>
                            <div className="text-ink-3 truncate text-xs">
                                {/* The kinds just chosen, not the segment's generic partner kinds. */}
                                {kinds.length
                                    ? [
                                          (segment.words?.countries ?? []).join(", "),
                                          kinds.join(", "),
                                      ]
                                          .filter(Boolean)
                                          .join(" · ")
                                    : segment.subtitle}
                            </div>
                        </div>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            disabled={starting !== null}
                            onClick={() => void find(segment.id)}
                        >
                            {starting === segment.id && <Spinner className="size-3.5" />}
                            {t("findCompanies")}
                        </Button>
                    </li>
                ))}
            </ul>
        </div>
    );
}

/** Two sentences in a row: Chinese sets no space after its full stop. */
function joinSentences(first: string, second: string): string {
    return /[\u3000-\u303f\uff00-\uffef]$/.test(first) ? first + second : `${first} ${second}`;
}

function clip(text: string, max: number): string {
    const flat = text.replace(/\s+/g, " ").trim();
    return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}
