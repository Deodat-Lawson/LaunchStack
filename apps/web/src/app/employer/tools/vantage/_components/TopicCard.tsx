"use client";

import { ArrowDown, ArrowUp, Gavel, Lock, Pencil, Trash2, Users, X } from "lucide-react";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";

import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";

import type { TopicDto } from "../api";
import { useVantageFormat } from "../_lib/format";
import { originWords, topicReason, topicSources } from "../_lib/suggestions";
import { MoreMenu, type MoreMenuItem } from "./look/MoreMenu";
import { SourceChips, SuggestionCard } from "./Suggestion";

/**
 * A drafted topic as a suggestion card: what it is about, why, from what,
 * and Add to agenda / Ignore on its face. The six parts the brief requires
 * (observed facts with sources, interpretation, the decision, the next step,
 * help requested, unknowns) are one click away.
 */

type Basis = "observed" | "interpretation" | "suggestion" | "unknown" | "conflict";

/** What a part of a topic rests on: observed, an interpretation, a suggestion… */
function BasisLabel({ basis }: { basis: Basis }) {
    const t = useTranslations("vantage.primitives");
    return (
        <span
            className={cn(
                "border-line text-ink-3 inline-flex h-5 items-center rounded-md border px-1.5 text-[12px] font-medium leading-4",
                basis === "conflict" && "border-warn text-warn-ink",
                basis === "unknown" && "border-dashed"
            )}
        >
            {t(`basis.${basis}`)}
        </span>
    );
}

export function TopicDetails({ topic }: { topic: TopicDto }) {
    const t = useTranslations("vantage.topicCard");
    const fmt = useVantageFormat();
    return (
        <div className="flex flex-col gap-3.5">
            <Part label={t("whatHappened")} basis="observed">
                {topic.facts.length === 0 ? (
                    <p className="text-ink-3 text-[13px] leading-[19px]">{t("noFacts")}</p>
                ) : (
                    <ul className="flex flex-col gap-2">
                        {topic.facts.map((f, i) => (
                            <li
                                key={i}
                                className="text-ink flex flex-col gap-1 text-[13px] leading-[19px]"
                            >
                                <span>{f.text}</span>
                                <SourceChips refs={f.refs} unsupported={f.unsupported} />
                            </li>
                        ))}
                    </ul>
                )}
            </Part>
            {topic.conflicts.length > 0 ? (
                <Part label={t("conflicting")} basis="conflict">
                    <ul className="flex flex-col gap-2">
                        {topic.conflicts.map((c, i) => (
                            <li
                                key={i}
                                className="text-ink flex flex-col gap-1 text-[13px] leading-[19px]"
                            >
                                <span>{c.text}</span>
                                <SourceChips refs={c.refs} />
                            </li>
                        ))}
                    </ul>
                </Part>
            ) : null}
            {topic.whyItMatters ? (
                <Part label={t("whyDiscuss")} basis="interpretation">
                    <p className="text-ink-2 max-w-[70ch] text-[13px] leading-[19px]">
                        {topic.whyItMatters}
                    </p>
                </Part>
            ) : null}
            <Part label={t("decision")}>
                <p className="text-ink max-w-[70ch] text-[13px] font-medium leading-[19px]">
                    {topic.decisionQuestion || (
                        <span className="text-ink-3 font-normal">{t("noDecision")}</span>
                    )}
                </p>
            </Part>
            {topic.proposedNextStep !== "" ||
            topic.proposedOwner !== null ||
            topic.proposedDue !== null ? (
                <Part label={t("proposedNextStep")} basis="suggestion">
                    <p className="text-ink-2 max-w-[70ch] text-[13px] leading-[19px]">
                        {topic.proposedNextStep}
                    </p>
                    <p className="text-ink-3 mt-1 flex flex-wrap gap-x-3 text-[12px] leading-[17px]">
                        <span>
                            {topic.proposedOwner !== null
                                ? t("owner", { owner: topic.proposedOwner })
                                : t.rich("ownerUnassigned", { em: chunks => <em>{chunks}</em> })}
                        </span>
                        <span>
                            {topic.proposedDue
                                ? t("due", { date: fmt.date(topic.proposedDue) })
                                : t.rich("dueNotSet", { em: chunks => <em>{chunks}</em> })}
                        </span>
                    </p>
                </Part>
            ) : null}
            {topic.helpRequested ? (
                <Part label={t("helpRequested")}>
                    <p className="text-ink-2 max-w-[70ch] text-[13px] leading-[19px]">
                        {topic.helpRequested}
                    </p>
                    {!topic.shared ? (
                        <p className="text-ink-3 mt-1 text-[12px] leading-[17px]">
                            {t("shareForHelp")}
                        </p>
                    ) : null}
                </Part>
            ) : null}
            {topic.unknowns.length > 0 ? (
                <Part label={t("unknown")} basis="unknown">
                    <ul className="text-ink-2 list-disc pl-4 text-[13px] leading-[19px]">
                        {topic.unknowns.map((u, i) => (
                            <li key={i}>{u}</li>
                        ))}
                    </ul>
                </Part>
            ) : null}
            {topic.origin !== "founder" ? (
                <Part label={t("whyVantage")}>
                    <p className="text-ink-3 max-w-[70ch] text-[13px] leading-[19px]">
                        {topic.rationale ? `${topic.rationale} ` : ""}
                        {t(`originSentence.${topic.origin}`)}
                    </p>
                </Part>
            ) : null}
        </div>
    );
}

function Part({ label, basis, children }: { label: string; basis?: Basis; children: ReactNode }) {
    return (
        <div>
            <div className="mb-1 flex items-center gap-2">
                <span className="text-ink-3 text-[12px] font-medium leading-4">{label}</span>
                {basis ? <BasisLabel basis={basis} /> : null}
            </div>
            {children}
        </div>
    );
}

interface TopicMenuActions {
    onEdit?: () => void;
    onDecide?: () => void;
    onMove?: (dir: -1 | 1) => void;
    first?: boolean;
    last?: boolean;
    onShare?: (shared: boolean) => void;
    onIgnore?: () => void;
    onDelete?: () => void;
}

/** Everything else a topic can do, behind … — the card's face stays two buttons. */
function TopicMenu({ topic, busy, ...a }: TopicMenuActions & { topic: TopicDto; busy: boolean }) {
    const t = useTranslations("vantage.topicCard");
    const tc = useTranslations("common");
    const items: MoreMenuItem[] = [];
    if (a.onEdit) {
        items.push({
            key: "edit",
            label: tc("actions.edit"),
            icon: <Pencil aria-hidden="true" />,
            onSelect: a.onEdit,
        });
    }
    if (a.onDecide) {
        items.push({
            key: "decide",
            label: topic.decision ? t("changeDecision") : t("recordDecision"),
            icon: <Gavel aria-hidden="true" />,
            onSelect: a.onDecide,
        });
    }
    if (a.onMove) {
        const move = a.onMove;
        items.push(
            {
                key: "up",
                label: t("moveUp"),
                icon: <ArrowUp aria-hidden="true" />,
                onSelect: () => move(-1),
                disabled: a.first,
            },
            {
                key: "down",
                label: t("moveDown"),
                icon: <ArrowDown aria-hidden="true" />,
                onSelect: () => move(1),
                disabled: a.last,
            }
        );
    }
    if (a.onShare) {
        const share = a.onShare;
        items.push({
            key: "share",
            label: topic.shared ? t("makePrivate") : t("share"),
            icon: topic.shared ? <Lock aria-hidden="true" /> : <Users aria-hidden="true" />,
            onSelect: () => share(!topic.shared),
        });
    }
    if (a.onIgnore) {
        items.push({
            key: "ignore",
            label: t("takeOff"),
            icon: <X aria-hidden="true" />,
            onSelect: a.onIgnore,
        });
    }
    if (a.onDelete) {
        items.push({
            key: "delete",
            label: tc("actions.delete"),
            icon: <Trash2 aria-hidden="true" />,
            onSelect: a.onDelete,
            destructive: true,
        });
    }
    return <MoreMenu label={t("moreFor", { title: topic.title })} items={items} disabled={busy} />;
}

/** A drafted topic, waiting for Add to agenda or Ignore. */
export function TopicSuggestion({
    topic,
    busy = false,
    kicker,
    onKeep,
    onIgnore,
    ...menu
}: TopicMenuActions & {
    topic: TopicDto;
    busy?: boolean;
    kicker?: ReactNode;
    onKeep: () => void;
    onIgnore: () => void;
}) {
    const t = useTranslations("vantage.topicCard");
    const fmt = useVantageFormat();
    const { refs, unsupported } = topicSources(topic);
    const hasMenu = Boolean(menu.onEdit ?? menu.onDecide ?? menu.onShare ?? menu.onDelete);
    return (
        <SuggestionCard
            label={topic.title}
            kicker={kicker ?? t("forMeeting")}
            meta={originWords(fmt, topic.origin)}
            title={topic.title}
            reason={topicReason(topic)}
            sources={refs}
            unsupported={unsupported}
            details={<TopicDetails topic={topic} />}
            menu={hasMenu ? <TopicMenu topic={topic} busy={busy} {...menu} /> : undefined}
            actions={
                <>
                    <Button
                        size="sm"
                        variant="outline"
                        onClick={onKeep}
                        disabled={busy}
                        className="@max-sm:h-10"
                    >
                        {t("addToAgenda")}
                    </Button>
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={onIgnore}
                        disabled={busy}
                        className="text-ink-2 @max-sm:h-10"
                    >
                        {t("ignore")}
                    </Button>
                </>
            }
        />
    );
}
