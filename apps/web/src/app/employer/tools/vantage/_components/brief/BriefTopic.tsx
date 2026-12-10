"use client";

import { ArrowRight, Check, LifeBuoy, TriangleAlert } from "lucide-react";
import { useTranslations } from "next-intl";
import { Fragment, type ReactNode } from "react";

import { useVantageFormat } from "../../_lib/format";
import type { WeeklyReviewDto } from "../../api";
import { Missing, Mono, Proposal } from "../look/parts";
import type { BriefCitations } from "./useBriefCitations";

type Topic = WeeklyReviewDto["report"]["topics"][number];
type Decision = WeeklyReviewDto["decisions"][number];

const normal = (text: string) => text.replace(/\s+/g, " ").trim();

/** A line under the suggestion: the next step, help requested, your decision. */
function Line({
    icon,
    children,
    after,
}: {
    icon: ReactNode;
    children: ReactNode;
    after?: ReactNode;
}) {
    return (
        <div>
            <p className="text-ink-2 [&_b]:text-ink flex items-baseline gap-2.5 text-[14px] leading-[21px] [&_b]:font-medium">
                <span className="text-ink-3 inline-flex shrink-0 self-center [&_svg]:size-3.5">
                    {icon}
                </span>
                <span className="min-w-0">{children}</span>
            </p>
            {after}
        </div>
    );
}

/**
 * One decision of the brief, in reading order: the question, the facts with
 * their sources, any conflict, why it matters and the rationale, what is not
 * known, Vantage's suggestion (dashed until you agree to it), and the next
 * step with its owner, due date and any help requested.
 */
export function BriefTopic({
    topic,
    number,
    total,
    decision,
    showWhyNow,
    id,
    cite,
}: {
    topic: Topic;
    number: number;
    total: number;
    /** The topic's latest decision, if it has one. */
    decision: Decision | undefined;
    /** Why now goes here only when the topics do not share one (it is said once, under the title, when they do). */
    showWhyNow: boolean;
    id: string;
    cite: BriefCitations;
}) {
    const t = useTranslations("vantage.weeklyReview");
    const tb = useTranslations("vantage.brief.topic");
    const fmt = useVantageFormat();
    const mono = (chunks: ReactNode) => <Mono>{chunks}</Mono>;
    const at = (part: string) => `${topic.id}:${part}`;
    const headingId = `${id}-heading`;
    const recommendation = topic.recommendation;
    const agreed = Boolean(
        decision && recommendation && normal(decision.decision) === normal(recommendation.call)
    );
    const stop = (text: string) =>
        /[.!?。！？]["”’)）]?$/u.test(cite.plain(text)) ? "" : tb("stop");

    const rows: { key: string; label: string; body: ReactNode }[] = [];
    const row = (key: string, label: string, text: string | null | undefined) => {
        if (!text?.trim()) return;
        rows.push({
            key,
            label,
            body: (
                <>
                    {cite.prose(text, [], at(key))}
                    {cite.passage(at(key))}
                </>
            ),
        });
    };
    if (showWhyNow) row("whyNow", t("founder.whyNow"), topic.whyNow);
    row("whyItMatters", t("founder.whyItMatters"), topic.whyItMatters);
    row("rationale", t("founder.rationale"), topic.rationale);
    if (topic.unknowns.length)
        rows.push({
            key: "unknowns",
            label: tb("notKnown"),
            body: topic.unknowns.map((unknown, index) => (
                <div key={index} className={index ? "mt-1" : undefined}>
                    <Missing>{cite.prose(unknown, [], at(`unknown-${index}`))}</Missing>
                    {cite.passage(at(`unknown-${index}`))}
                </div>
            )),
        });

    const step = topic.proposedNextStep?.trim() ? topic.proposedNextStep : "";
    const owner = topic.proposedOwner?.trim() ? cite.plain(topic.proposedOwner) : null;
    const ownerRefs = topic.proposedOwner ? cite.cited(topic.proposedOwner) : [];
    const due = topic.proposedDue ? fmt.date(topic.proposedDue) : null;
    const dueTag = (chunks: ReactNode) => (
        <time dateTime={topic.proposedDue ?? undefined} className="font-mono tabular-nums">
            {chunks}
        </time>
    );
    const whoAndWhen = step
        ? owner && due
            ? tb.rich("ownerDue", { owner, due, mono: dueTag })
            : owner
              ? tb("owner", { owner })
              : due
                ? tb.rich("due", { due, mono: dueTag })
                : null
        : owner && due
          ? tb.rich("ownerDueAlone", { owner, due, mono: dueTag })
          : owner
            ? tb("ownerAlone", { owner })
            : due
              ? tb.rich("due", { due, mono: dueTag })
              : null;
    const help = topic.helpRequested?.trim() ? topic.helpRequested : "";
    const lines: ReactNode[] = [];
    const strong = (chunks: ReactNode) => <b>{chunks}</b>;
    if (decision && !agreed)
        lines.push(
            <Line key="decision" icon={<Check aria-hidden="true" />}>
                {tb.rich("yourDecision", {
                    b: chunks => <b className="whitespace-pre-line">{chunks}</b>,
                    text: () => (
                        <>
                            {decision.decision}
                            {/[.!?。！？]$/u.test(decision.decision.trim()) ? "" : tb("stop")}
                        </>
                    ),
                })}
            </Line>
        );
    if (step || whoAndWhen)
        lines.push(
            <Line
                key="next"
                icon={<ArrowRight aria-hidden="true" />}
                after={cite.passage(at("next"))}
            >
                {step
                    ? tb.rich(whoAndWhen ? "nextStepWho" : "nextStep", {
                          b: strong,
                          step: () => (
                              <>
                                  {cite.prose(step, [], at("next"))}
                                  {stop(step)}
                              </>
                          ),
                          who: () => whoAndWhen,
                      })
                    : whoAndWhen}
                {ownerRefs.length ? cite.prose("", ownerRefs, at("next")) : null}
            </Line>
        );
    if (help)
        lines.push(
            <Line
                key="help"
                icon={<LifeBuoy aria-hidden="true" />}
                after={cite.passage(at("help"))}
            >
                {tb.rich("help", {
                    b: strong,
                    text: () => (
                        <>
                            {cite.prose(help, [], at("help"))}
                            {stop(help)}
                        </>
                    ),
                })}
            </Line>
        );

    return (
        <section
            id={id}
            aria-labelledby={headingId}
            tabIndex={-1}
            className="border-line @max-sm:mt-7 @max-sm:pt-[22px] mt-10 scroll-mt-6 border-t pt-7 outline-none"
        >
            <p className="text-ink-3 text-[13px] leading-[18px]">
                {tb.rich("kicker", {
                    number,
                    total,
                    state: decision ? "decided" : "open",
                    mono,
                })}
            </p>
            <h2
                id={headingId}
                className="text-ink mt-1.5 text-[20px] font-semibold leading-7 tracking-[-0.01em]"
            >
                {cite.prose(topic.title)}
            </h2>
            {topic.decisionQuestion?.trim() ? (
                <>
                    <p className="text-ink-2 mt-1 text-[16px] leading-[25px]">
                        {cite.prose(topic.decisionQuestion, [], at("question"))}
                    </p>
                    {cite.passage(at("question"))}
                </>
            ) : null}
            {topic.facts.length ? (
                <ul className="mt-4 flex flex-col gap-3">
                    {topic.facts.map((fact, index) => (
                        <li
                            key={index}
                            className="text-ink before:bg-brand relative pl-4 text-[16px] leading-[25px] before:absolute before:left-0 before:top-[10px] before:size-1.5 before:rounded-full before:content-['']"
                        >
                            <span>{cite.prose(fact.text, fact.refs, at(`fact-${index}`))}</span>
                            {cite.passage(at(`fact-${index}`))}
                        </li>
                    ))}
                </ul>
            ) : null}
            {topic.conflicts.map((conflict, index) => (
                <div key={index} className="mt-3">
                    <p className="text-warn-ink flex gap-2 text-[16px] leading-[26px]">
                        <TriangleAlert aria-hidden="true" className="mt-[5px] size-4 shrink-0" />
                        <span className="min-w-0">
                            <span className="sr-only">{tb("conflict")} </span>
                            {cite.prose(conflict.text, conflict.refs, at(`conflict-${index}`))}
                        </span>
                    </p>
                    {cite.passage(at(`conflict-${index}`))}
                </div>
            ))}
            {rows.length ? (
                <dl className="@max-sm:grid-cols-1 @max-sm:gap-y-0.5 mt-4 grid grid-cols-[128px_minmax(0,1fr)] gap-x-4 gap-y-2 text-[16px] leading-6">
                    {rows.map(item => (
                        <Fragment key={item.key}>
                            <dt className="text-ink-3 @max-sm:[&:not(:first-child)]:mt-2 text-[13px] leading-[23px]">
                                {item.label}
                            </dt>
                            <dd className="text-ink min-w-0">{item.body}</dd>
                        </Fragment>
                    ))}
                </dl>
            ) : null}
            {recommendation ? (
                <div data-brief-suggestion className="mt-5">
                    <Proposal
                        agreed={agreed}
                        className="rounded-xl px-[18px] py-4"
                        kicker={tb(agreed ? "agreed" : decision ? "suggested" : "suggests", {
                            level: recommendation.confidence,
                        })}
                    >
                        <p className="text-ink text-[20px] font-semibold leading-7">
                            {cite.prose(recommendation.call, [], at("call"))}
                        </p>
                        {cite.passage(at("call"))}
                        {/* Because, then Would change if on its own line: a source
                            after Because would otherwise split the second label. */}
                        <div className="text-ink-2 [&_b]:text-ink mt-2 space-y-1 text-[14px] leading-[21px] [&_b]:font-medium">
                            {recommendation.because.trim() || recommendation.refs.length ? (
                                <p>
                                    {recommendation.because.trim() ? (
                                        <>
                                            <b>{t("founder.because")}</b>{" "}
                                        </>
                                    ) : null}
                                    {cite.prose(
                                        recommendation.because,
                                        recommendation.refs,
                                        at("reason")
                                    )}
                                </p>
                            ) : null}
                            {recommendation.wouldChangeIf.trim() ? (
                                <p>
                                    <b>{t("founder.wouldChangeIf")}</b>{" "}
                                    {cite.prose(recommendation.wouldChangeIf, [], at("reason"))}
                                </p>
                            ) : null}
                        </div>
                        {cite.passage(at("reason"))}
                    </Proposal>
                </div>
            ) : null}
            {lines.length ? <div className="mt-3 space-y-1.5">{lines}</div> : null}
        </section>
    );
}
