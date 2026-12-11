"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Check, ChevronDown, RotateCcw } from "lucide-react";

import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";

import type { WeeklyReviewContextDto, WeeklyReviewDto } from "../api";
import { useVantageFormat } from "../_lib/format";
import { ReviewCitationChips, type ReviewSource } from "./ReviewCitationChips";
import { InlineAlert, linkClass, Missing, Mono, Proposal } from "./look/parts";
import { useWhen } from "./week/useWhen";

type Topic = WeeklyReviewDto["report"]["topics"][number];

/**
 * One topic to decide, as a slot in the week's run of show: dashed with its
 * number until it is decided, solid with a check after. One topic is open at
 * a time. Open, it asks its question under Vantage's suggestion (Agree, or
 * Write my own, which opens Your decision with the suggestion in it to edit;
 * once the text differs, Reset to suggestion puts the suggestion back). A
 * decided topic shows what was decided and Change, which opens it again
 * with the earlier decisions listed under the text box.
 *
 * Nothing is saved until a button is pressed: Agree records the suggestion
 * exactly as shown, Save decision the text in the box.
 */
export function WeeklyReviewTopicCard({
    topic,
    number,
    open,
    onOpen,
    decisions,
    draft,
    onDraft,
    onReset,
    onRecord,
    onChange,
    saving,
    disabled,
    error,
    sources,
    documents,
    onInspect,
}: {
    topic: Topic;
    number: number;
    open: boolean;
    /** Open this topic (and close the one that was open). */
    onOpen: () => void;
    decisions: WeeklyReviewDto["decisions"];
    /** The text being written; undefined while the suggestion (or the decision) is shown. */
    draft: string | undefined;
    onDraft: (text: string) => void;
    /** Drop the text being written. */
    onReset: () => void;
    /**
     * Record the draft, or the suggestion when nothing is being written.
     * `stillHere` says, once the save lands, whether you are still on this
     * topic: false after you focused or clicked anything outside it.
     */
    onRecord: (stillHere: () => boolean) => void;
    /** Change a decided topic: open it with its latest decision in the box. */
    onChange: () => void;
    saving: boolean;
    disabled: boolean;
    error?: string;
    sources: ReviewSource[];
    documents?: WeeklyReviewContextDto["documents"];
    onInspect: (ref: string) => void;
}) {
    const t = useTranslations("vantage.week");
    const tr = useTranslations("vantage.weeklyReview");
    const tc = useTranslations("common");
    const { when } = useWhen();
    const id = useId();
    const box = useRef<HTMLTextAreaElement>(null);
    const openButton = useRef<HTMLButtonElement>(null);
    const closeButton = useRef<HTMLButtonElement>(null);
    const changeButton = useRef<HTMLButtonElement>(null);
    const writeButton = useRef<HTMLButtonElement>(null);
    const recordButton = useRef<HTMLButtonElement>(null);
    // Set by a button that disappears doing its job, so keyboard focus moves to
    // the control that takes its place instead of falling back to the top of
    // the page. "box" puts the cursor at the end of the text; "record" waits
    // for the save, then lands on Change, or back on the button if it failed.
    const focusNext = useRef<"box" | "open" | "close" | "change" | "write" | "record" | null>(null);
    const root = useRef<HTMLLIElement>(null);
    useEffect(() => {
        const target = focusNext.current;
        if (!target || (target === "record" && saving)) return;
        focusNext.current = null;
        // Only when focus was lost, or is still in this card: someone who has
        // moved on (to another topic, during a save) keeps their place.
        const active = document.activeElement;
        if (active && active !== document.body && !root.current?.contains(active)) return;
        if (target === "box") {
            const field = box.current;
            if (!field) return;
            field.focus();
            field.setSelectionRange(field.value.length, field.value.length);
            return;
        }
        const next =
            target === "record"
                ? (changeButton.current ?? recordButton.current ?? openButton.current)
                : {
                      open: openButton,
                      close: closeButton,
                      change: changeButton,
                      write: writeButton,
                  }[target].current;
        next?.focus();
    });
    // Focusing or clicking anything outside this topic while a hand-off waits
    // (a save is the long one) means you have moved on: drop it, so a save
    // that lands later can't pull you back here.
    useEffect(() => {
        function movedOn(event: Event) {
            if (!focusNext.current) return;
            const target = event.target;
            if (target instanceof Node && root.current && !root.current.contains(target))
                focusNext.current = null;
        }
        document.addEventListener("focusin", movedOn, true);
        document.addEventListener("click", movedOn, true);
        return () => {
            document.removeEventListener("focusin", movedOn, true);
            document.removeEventListener("click", movedOn, true);
        };
    }, []);
    const stillHere = () => focusNext.current === "record";
    const versions = decisions
        .filter(item => item.topicId === topic.id)
        .sort((a, b) => b.version - a.version);
    const latest = versions[0];
    const recommendation = topic.recommendation;
    const writing = draft !== undefined || (!latest && !recommendation);
    // A decided topic opens only to be changed.
    const expanded = open && (!latest || draft !== undefined);
    const label = { number, question: topic.decisionQuestion };
    const text = draft ?? "";
    // Your decision starts from the suggestion; once it differs, it can go back.
    const fromSuggestion = !latest && recommendation ? recommendation.call : null;
    const canReset = fromSuggestion !== null && draft !== undefined && draft !== fromSuggestion;
    const actionClass = "@max-sm:h-10";

    let body: ReactNode;
    let actions: ReactNode = null;
    if (!expanded && latest) {
        body = (
            <>
                <p className="text-ink-3 text-[12px] leading-4">
                    {topic.title}
                    {latest.recordedAt ? (
                        <>
                            {" · "}
                            <Mono>{when(latest.recordedAt)}</Mono>
                        </>
                    ) : null}
                </p>
                <p className="text-ink @max-sm:text-[14px] @max-sm:leading-5 mt-2 line-clamp-3 whitespace-pre-wrap text-[16px] font-medium leading-6">
                    {latest.decision}
                </p>
            </>
        );
        actions = (
            <Button
                ref={changeButton}
                type="button"
                variant="ghost"
                size="sm"
                className={actionClass}
                aria-label={t("decide.changeLabel", label)}
                disabled={disabled}
                onClick={() => {
                    focusNext.current = "box";
                    onChange();
                }}
            >
                {t("decide.change")}
            </Button>
        );
    } else if (!expanded) {
        body = (
            <>
                <p className="text-ink-3 text-[12px] leading-4">{topic.title}</p>
                <p className="text-ink mt-0.5 text-[16px] font-semibold leading-[23px]">
                    {topic.decisionQuestion}
                </p>
            </>
        );
        actions = (
            <Button
                ref={openButton}
                type="button"
                variant="ghost"
                size="sm"
                className={actionClass}
                aria-expanded={false}
                aria-label={t("decide.openLabel", label)}
                onClick={() => {
                    focusNext.current = "close";
                    onOpen();
                }}
            >
                {t("decide.open")}
            </Button>
        );
    } else {
        body = (
            <>
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                        <p className="text-ink-3 text-[12px] leading-4">{topic.title}</p>
                        <h3 className="text-ink mt-0.5 text-[16px] font-semibold leading-[23px]">
                            {topic.decisionQuestion}
                        </h3>
                    </div>
                    {/* An undecided topic folds away again; a decided one leaves by Cancel. */}
                    {latest ? null : (
                        <Button
                            ref={closeButton}
                            type="button"
                            variant="ghost"
                            size="sm"
                            className="text-ink-2 @max-sm:h-10 -mr-2 -mt-1 h-7 shrink-0 px-2 text-[13px]"
                            aria-expanded={true}
                            aria-label={t("decide.closeLabel", label)}
                            onClick={() => {
                                focusNext.current = "open";
                                onOpen();
                            }}
                        >
                            {t("decide.close")}
                        </Button>
                    )}
                </div>
                {recommendation && !latest ? (
                    <Proposal
                        className="mt-3"
                        kicker={t("decide.suggests", { level: recommendation.confidence })}
                    >
                        <p className="text-ink @max-sm:text-[14px] @max-sm:leading-[21px] text-[16px] font-medium leading-6">
                            {recommendation.call}
                        </p>
                        {recommendation.refs.length ? (
                            <div className="mt-2">
                                <ReviewCitationChips
                                    refs={recommendation.refs}
                                    sources={sources}
                                    documents={documents}
                                    onInspect={onInspect}
                                />
                            </div>
                        ) : null}
                    </Proposal>
                ) : null}
                {writing ? (
                    <div className="mt-3 space-y-1.5">
                        {/* The row keeps its height, so Reset appearing never moves the box. */}
                        <div
                            className={cn(
                                "flex flex-wrap items-center justify-between gap-x-3 gap-y-1",
                                fromSuggestion !== null && "@max-sm:min-h-10 min-h-6"
                            )}
                        >
                            <Label htmlFor={id} className="text-ink-2 text-[13px] font-medium">
                                {tr("founder.decisionDraft")}
                            </Label>
                            {canReset ? (
                                <Button
                                    type="button"
                                    variant="link"
                                    disabled={disabled || saving}
                                    onClick={() => {
                                        focusNext.current = "box";
                                        onDraft(fromSuggestion);
                                    }}
                                    className={cn(
                                        linkClass,
                                        "@max-sm:min-h-10 h-auto rounded-sm p-0 has-[>svg]:px-0"
                                    )}
                                >
                                    <RotateCcw aria-hidden="true" />
                                    {tr("founder.resetSuggestion")}
                                </Button>
                            ) : null}
                        </div>
                        <Textarea
                            ref={box}
                            id={id}
                            rows={2}
                            value={text}
                            maxLength={2000}
                            disabled={disabled}
                            placeholder={tr("founder.decisionPlaceholder")}
                            onChange={event => onDraft(event.target.value)}
                            // Grows with the text, so a suggestion opened to edit shows whole.
                            className="max-h-72 min-h-16 text-[14px] leading-[21px] [field-sizing:content]"
                        />
                    </div>
                ) : null}
                {latest ? (
                    <div className="mt-3">
                        <p className="text-ink-2 text-[12px] font-semibold leading-4">
                            {tr("founder.previousDecisions")}
                        </p>
                        <ul className="mt-1">
                            {versions.map(decision => (
                                <li
                                    key={decision.version}
                                    className="border-line-2 text-ink-2 @max-sm:grid-cols-1 @max-sm:gap-0 grid grid-cols-[124px_minmax(0,1fr)] gap-x-2.5 border-b py-1.5 text-[13px] leading-[19px]"
                                >
                                    <Mono className="text-ink-3 whitespace-nowrap text-[12px]">
                                        {when(decision.recordedAt)}
                                    </Mono>
                                    <span className="whitespace-pre-wrap">{decision.decision}</span>
                                </li>
                            ))}
                        </ul>
                    </div>
                ) : null}
                <div className="mt-3.5 flex flex-wrap items-center gap-2">
                    {writing ? (
                        <Button
                            ref={recordButton}
                            type="button"
                            variant="outline"
                            size="sm"
                            className={actionClass}
                            disabled={disabled || saving || !text.trim()}
                            onClick={() => {
                                focusNext.current = "record";
                                onRecord(stillHere);
                            }}
                        >
                            {saving ? tr("founder.savingDecision") : t("decide.save")}
                        </Button>
                    ) : (
                        <>
                            <Button
                                ref={recordButton}
                                type="button"
                                variant="outline"
                                size="sm"
                                className={actionClass}
                                disabled={disabled || saving || !recommendation?.call.trim()}
                                onClick={() => {
                                    focusNext.current = "record";
                                    onRecord(stillHere);
                                }}
                            >
                                {saving ? tr("founder.savingDecision") : t("decide.agree")}
                            </Button>
                            <Button
                                ref={writeButton}
                                type="button"
                                variant="ghost"
                                size="sm"
                                className={actionClass}
                                disabled={disabled || saving}
                                onClick={() => {
                                    focusNext.current = "box";
                                    onDraft(recommendation?.call ?? "");
                                }}
                            >
                                {t("decide.writeOwn")}
                            </Button>
                        </>
                    )}
                    {draft !== undefined && (latest || recommendation) ? (
                        <Button
                            type="button"
                            variant="ghost"
                            size="sm"
                            className={actionClass}
                            disabled={saving}
                            onClick={() => {
                                // A decided topic folds back to its Change; an undecided one keeps
                                // Vantage's suggestion open, with Write my own.
                                focusNext.current = latest ? "change" : "write";
                                onReset();
                            }}
                        >
                            {tc("actions.cancel")}
                        </Button>
                    ) : null}
                </div>
                {error ? (
                    <div className="mt-2.5">
                        <InlineAlert>{error}</InlineAlert>
                    </div>
                ) : null}
                <WhyAndEvidence
                    topic={topic}
                    sources={sources}
                    documents={documents}
                    onInspect={onInspect}
                />
            </>
        );
    }

    return (
        <li
            ref={root}
            data-testid={`review-topic-${topic.id}`}
            data-state={expanded ? "open" : "closed"}
            data-decided={Boolean(latest)}
            className={cn(
                "@max-sm:grid-cols-[28px_minmax(0,1fr)] @max-sm:gap-x-3 @max-sm:p-3.5 grid grid-cols-[32px_minmax(0,1fr)_auto] gap-x-3.5 rounded-xl border px-[18px] py-4",
                latest && !expanded
                    ? "border-line bg-panel"
                    : expanded
                      ? "border-brand bg-transparent"
                      : "border-ink-4 border-dashed bg-transparent"
            )}
        >
            <span
                aria-hidden="true"
                className={cn(
                    "grid size-7 place-items-center rounded-full font-mono text-[13px] tabular-nums",
                    latest && !expanded
                        ? "bg-success-soft text-success-ink"
                        : "border-ink-3 text-ink-2 border border-dashed"
                )}
            >
                {latest && !expanded ? <Check className="size-4" strokeWidth={2} /> : number}
            </span>
            <div className="min-w-0">{body}</div>
            {actions ? (
                <div className="@max-sm:col-start-2 @max-sm:mt-3 @max-sm:min-w-0 @max-sm:flex-row @max-sm:flex-wrap flex min-w-[128px] flex-col items-stretch gap-1.5">
                    {actions}
                </div>
            ) : (
                <span className="@max-sm:hidden" />
            )}
        </li>
    );
}

type Section =
    | "because"
    | "wouldChangeIf"
    | "facts"
    | "conflicts"
    | "whyItMatters"
    | "whyNow"
    | "rationale"
    | "help"
    | "unknowns"
    | "nextStep";

/** Why Vantage suggests what it does: the reasons, the facts and conflicts with their sources, what is not known. */
function WhyAndEvidence({
    topic,
    sources,
    documents,
    onInspect,
}: {
    topic: Topic;
    sources: ReviewSource[];
    documents?: WeeklyReviewContextDto["documents"];
    onInspect: (ref: string) => void;
}) {
    const tr = useTranslations("vantage.weeklyReview");
    const fmt = useVantageFormat();
    const id = useId();
    const [open, setOpen] = useState(false);
    const recommendation = topic.recommendation;
    const caution = topic.conflicts.length || topic.unknowns.length;
    const section = (key: Section, children: ReactNode) => (
        <section key={key}>
            <h4 className="text-ink-3 text-[12px] leading-4">{tr(`founder.${key}`)}</h4>
            <div className="text-ink mt-0.5 text-[14px] leading-[21px]">{children}</div>
        </section>
    );
    const next = [
        topic.proposedNextStep,
        topic.proposedOwner,
        topic.proposedDue ? `${tr("founder.due")} ${fmt.date(topic.proposedDue)}` : null,
    ].filter(Boolean);
    return (
        <div className="mt-2.5">
            <Button
                type="button"
                variant="ghost"
                aria-expanded={open}
                aria-controls={id}
                onClick={() => setOpen(previous => !previous)}
                className="text-ink-2 hover:bg-line-2 hover:text-ink dark:hover:bg-line-2 @max-sm:min-h-10 -ml-1.5 h-auto min-h-7 justify-start gap-1.5 whitespace-normal px-1.5 py-0 text-left text-[13px] font-medium has-[>svg]:px-1.5"
            >
                {tr("founder.whyEvidence")}
                {caution ? (
                    <span className="text-warn-ink font-normal">
                        {tr("founder.cautionCount", {
                            conflicts: topic.conflicts.length,
                            unknowns: topic.unknowns.length,
                        })}
                    </span>
                ) : null}
                <ChevronDown
                    aria-hidden="true"
                    className={cn(
                        "size-3.5 transition-transform motion-reduce:transition-none",
                        open && "rotate-180"
                    )}
                />
            </Button>
            {open ? (
                <div id={id} className="border-line-2 mt-2.5 space-y-2.5 border-t pt-3">
                    {recommendation ? section("because", recommendation.because) : null}
                    {recommendation ? section("wouldChangeIf", recommendation.wouldChangeIf) : null}
                    {(
                        [
                            ["facts", topic.facts],
                            ["conflicts", topic.conflicts],
                        ] as const
                    ).map(([key, items]) =>
                        items.length
                            ? section(
                                  key,
                                  <ul className="space-y-2">
                                      {items.map((fact, index) => (
                                          <li
                                              key={index}
                                              className={cn(key === "conflicts" && "text-warn-ink")}
                                          >
                                              {fact.text}{" "}
                                              <ReviewCitationChips
                                                  refs={fact.refs}
                                                  sources={sources}
                                                  documents={documents}
                                                  onInspect={onInspect}
                                              />
                                          </li>
                                      ))}
                                  </ul>
                              )
                            : null
                    )}
                    {(
                        [
                            ["whyItMatters", topic.whyItMatters],
                            ["whyNow", topic.whyNow],
                            ["rationale", topic.rationale],
                            ["help", topic.helpRequested],
                        ] as const
                    ).map(([key, value]) => (value ? section(key, value) : null))}
                    {topic.unknowns.length
                        ? section(
                              "unknowns",
                              <ul className="space-y-1">
                                  {topic.unknowns.map((unknown, index) => (
                                      <li key={index}>
                                          <Missing>{unknown}</Missing>
                                      </li>
                                  ))}
                              </ul>
                          )
                        : null}
                    {next.length ? section("nextStep", next.join(" · ")) : null}
                </div>
            ) : null}
        </div>
    );
}
