"use client";

import { CircleDashed, Clock, ListChecks } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import type { TopicDto } from "../api";
import {
    ignoreTopic,
    keepTopic,
    markReady,
    setAside,
    SET_ASIDE_DAYS,
    type Outcome,
} from "../_lib/actions";
import { useVantageFormat } from "../_lib/format";
import type { SuggestionGroup, WeekSuggestion } from "../_lib/suggestions";
import { DueCheckIn } from "./commitments/DueCheckIn";
import { SectionHeading } from "./look/parts";
import { SuggestionCard, SuggestionNudge } from "./Suggestion";
import { TopicDetails, TopicSuggestion } from "./TopicCard";

type Act = (id: string, work: () => Promise<Outcome>) => Promise<void>;

/**
 * This week's suggestions, in the groups `weekSuggestions` made, each card
 * answered in one click through `act` (see `useOneClick`). The screen owns
 * the dialogs and navigation a few answers lead to. `bare` leaves out the
 * group headings, for a screen that shows one kind of suggestion above its
 * own content.
 */
export function WeekSuggestions({
    groups,
    act,
    gone,
    meetingWeek,
    onDecide,
    onLogEvidence,
    onRecordNumbers,
    onOpenTopic,
    bare = false,
    className,
}: {
    groups: SuggestionGroup[];
    act: Act;
    gone: ReadonlySet<string>;
    /** The next meeting's week, for the group heading. */
    meetingWeek?: { start: string; end: string };
    /** Open the decision dialog: a next step without an owner, or a different decision. */
    onDecide?: (topic: TopicDto) => void;
    /** For the "log a conversation" nudge; screens without that group leave it out. */
    onLogEvidence?: () => void;
    /** For the "record this week's numbers" nudge. */
    onRecordNumbers?: () => void;
    onOpenTopic?: (topic: TopicDto) => void;
    bare?: boolean;
    className?: string;
}) {
    const t = useTranslations("vantage.weekSuggestions");
    const fmt = useVantageFormat();
    const shown = groups
        .map(g => ({ ...g, items: g.items.filter(s => !gone.has(s.id)) }))
        .filter(g => g.items.length > 0);
    if (shown.length === 0) return null;
    const aside = (g: SuggestionGroup) => {
        switch (g.id) {
            case "meeting": {
                const n = g.items.filter(s => s.kind === "topic").length;
                return n > 0 ? t("aside.topics", { count: n }) : t("aside.ready");
            }
            case "follow-through":
                return t("aside.toSettle", { count: g.items.length });
            case "record":
                return t("aside.record");
        }
    };
    return (
        <div className={cn("flex flex-col", bare ? "gap-2.5" : "gap-6", className)}>
            {shown.map(g => (
                <section key={g.id} aria-label={t(`group.${GROUP_KEY[g.id]}`)}>
                    {bare ? null : (
                        <SectionHeading aside={aside(g)}>
                            {g.id === "meeting" && meetingWeek
                                ? t("meetingWithWeek", {
                                      range: fmt.weekRange(meetingWeek.start, meetingWeek.end),
                                  })
                                : t(`group.${GROUP_KEY[g.id]}`)}
                        </SectionHeading>
                    )}
                    <div className="flex flex-col gap-2.5">
                        {g.items.map(s => (
                            <Suggestion
                                key={s.id}
                                s={s}
                                act={act}
                                onDecide={onDecide}
                                onLogEvidence={onLogEvidence}
                                onRecordNumbers={onRecordNumbers}
                                onOpenTopic={onOpenTopic}
                            />
                        ))}
                    </div>
                </section>
            ))}
        </div>
    );
}

const GROUP_KEY: Record<SuggestionGroup["id"], "meeting" | "followThrough" | "record"> = {
    meeting: "meeting",
    "follow-through": "followThrough",
    record: "record",
};

/** The quiet second answer on a nudge: set it aside for a while. */
function IgnoreButton({ onClick, label }: { onClick: () => void; label: string }) {
    return (
        <Button size="sm" variant="ghost" onClick={onClick} className="text-ink-2 @max-sm:h-10">
            {label}
        </Button>
    );
}

function Suggestion({
    s,
    act,
    onDecide,
    onLogEvidence,
    onRecordNumbers,
    onOpenTopic,
}: {
    s: WeekSuggestion;
    act: Act;
    onDecide?: (topic: TopicDto) => void;
    onLogEvidence?: () => void;
    onRecordNumbers?: () => void;
    onOpenTopic?: (topic: TopicDto) => void;
}) {
    const t = useTranslations("vantage.weekSuggestions");
    const fmt = useVantageFormat();
    switch (s.kind) {
        case "topic":
            return (
                <TopicSuggestion
                    topic={s.topic}
                    kicker={t("suggestedForAgenda")}
                    onKeep={() => void act(s.id, () => keepTopic(fmt, s.topic))}
                    onIgnore={() => void act(s.id, () => ignoreTopic(fmt, s.topic))}
                    onEdit={onOpenTopic ? () => onOpenTopic(s.topic) : undefined}
                />
            );
        case "mark-ready":
            return (
                <SuggestionNudge
                    label={t("markReadyLabel")}
                    icon={<ListChecks />}
                    title={t("markReadyTitle", { count: s.kept })}
                    actions={
                        <>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => void act(s.id, () => markReady(fmt, s.agenda))}
                                className="@max-sm:h-10"
                            >
                                {t("markReady")}
                            </Button>
                            <IgnoreButton
                                label={t("notYet")}
                                onClick={() =>
                                    void act(s.id, () =>
                                        setAside(s.id, SET_ASIDE_DAYS.snooze, t("hiddenTomorrow"))
                                    )
                                }
                            />
                        </>
                    }
                />
            );
        case "check-in":
            return <DueCheckIn commitment={s.commitment} late={s.late} />;
        case "commit":
            return onDecide ? (
                <CommitSuggestion
                    id={s.id}
                    topic={s.topic}
                    weekStart={s.agenda.weekStart}
                    act={act}
                    onDecide={onDecide}
                />
            ) : null;
        case "record-numbers": {
            const names = s.metrics.map(m => m.name);
            const listed =
                names.length <= 2
                    ? fmt.list(names)
                    : t("namesMore", {
                          names: names.slice(0, 2).join(fmt.t("format.list.separator")),
                          count: names.length - 2,
                      });
            return (
                <SuggestionNudge
                    label={t("recordNumbersLabel")}
                    icon={<CircleDashed />}
                    title={t("noNumbers", { names: listed })}
                    actions={
                        <>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => onRecordNumbers?.()}
                                className="@max-sm:h-10"
                            >
                                {t("enterNumbers")}
                            </Button>
                            <IgnoreButton
                                label={t("ignore")}
                                onClick={() =>
                                    void act(s.id, () =>
                                        setAside(s.id, SET_ASIDE_DAYS.nudge, t("hiddenWeek"))
                                    )
                                }
                            />
                        </>
                    }
                />
            );
        }
        case "log-evidence":
            return (
                <SuggestionNudge
                    label={t("logConversation")}
                    icon={<Clock />}
                    title={
                        s.days === null
                            ? t("nothingLogged")
                            : t("nothingLoggedFor", { count: s.days })
                    }
                    actions={
                        <>
                            <Button
                                size="sm"
                                variant="outline"
                                onClick={() => onLogEvidence?.()}
                                className="@max-sm:h-10"
                            >
                                {t("logConversation")}
                            </Button>
                            <IgnoreButton
                                label={t("ignore")}
                                onClick={() =>
                                    void act(s.id, () =>
                                        setAside(s.id, SET_ASIDE_DAYS.nudge, t("hiddenWeek"))
                                    )
                                }
                            />
                        </>
                    }
                />
            );
    }
}

/** A held meeting's undecided topic: decide on Vantage's proposed next step, in the decision dialog. */
export function CommitSuggestion({
    id,
    topic,
    weekStart,
    act,
    onDecide,
}: {
    id: string;
    topic: TopicDto;
    weekStart: string;
    act: Act;
    onDecide: (topic: TopicDto) => void;
}) {
    const t = useTranslations("vantage.weekSuggestions");
    const tt = useTranslations("vantage.topicCard");
    const fmt = useVantageFormat();
    const owner = topic.proposedOwner ?? tt("noOwner");
    return (
        <SuggestionCard
            label={t("commitLabel", { step: topic.proposedNextStep })}
            kicker={tt("suggestedNextStep")}
            meta={t("fromMeeting", { date: fmt.date(weekStart) })}
            title={topic.proposedNextStep}
            reason={
                topic.proposedDue
                    ? t("commitReasonDue", {
                          owner,
                          date: fmt.date(topic.proposedDue),
                          title: topic.title,
                      })
                    : t("commitReason", { owner, title: topic.title })
            }
            details={
                <div className="flex flex-col gap-3">
                    <TopicDetails topic={topic} />
                    <div>
                        <Button
                            size="sm"
                            variant="outline"
                            onClick={() => onDecide(topic)}
                            className="@max-sm:h-10"
                        >
                            {tt("decideElse")}
                        </Button>
                    </div>
                </div>
            }
            actions={
                <>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={() => onDecide(topic)}
                        className="@max-sm:h-10"
                    >
                        {tt("commitAsk")}
                    </Button>
                    <IgnoreButton
                        label={t("ignore")}
                        onClick={() =>
                            void act(id, () =>
                                setAside(id, SET_ASIDE_DAYS.nextStep, t("ignoredStays"))
                            )
                        }
                    />
                </>
            }
        />
    );
}
