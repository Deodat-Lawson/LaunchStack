"use client";

import { useCallback, useEffect, useId, useState } from "react";
import { Plus } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { Textarea } from "~/components/ui/textarea";
import { cn } from "~/lib/utils";
import type { PersonalTopic } from "~/server/vantage/weekly-review-personal-topics";

import { useVantageFormat } from "../_lib/format";
import {
    CheckRow,
    ContextSection,
    Field,
    FormCard,
    QuietEmpty,
    checkList,
    ghostSm,
    lines,
    outlineSm,
} from "./context/fields";
import { InlineAlert, Mono, Notice } from "./look/parts";

type TopicInput = Omit<PersonalTopic, "id" | "revision">;
type TopicDocument = { id: string; title: string };
type ListField = "openQuestions" | "decisionChangers" | "keywords" | "people" | "metrics";
type Failure = { kind: "failed" | "conflict"; inForm: boolean };

const endpoint = "/api/vantage/reviews/context/topics";
/** The server's limits (PersonalTopicInput): items per list, characters per item and title. */
const LIMITS: Record<ListField, number> = {
    openQuestions: 8,
    decisionChangers: 8,
    keywords: 16,
    people: 8,
    metrics: 8,
};
const ITEM_LENGTH = 400;
const TITLE_LENGTH = 200;
const WATCH_LIMIT = 50;

/**
 * "Topics you follow": the topics Vantage watches documents for. New topic
 * opens a form above the list; Edit opens it in place of the topic. A
 * topic is closed rather than deleted, and can be reopened.
 */
export function PersonalTopics() {
    const t = useTranslations("vantage.context");
    const [topics, setTopics] = useState<PersonalTopic[] | null>(null);
    const [documents, setDocuments] = useState<TopicDocument[]>([]);
    const [canEdit, setCanEdit] = useState(false);
    const [loadFailed, setLoadFailed] = useState(false);
    const [editing, setEditing] = useState<string | null>(null);
    // The revision a topic was opened at. Saving checks it, so a change made
    // elsewhere since is never overwritten by a form that did not show it.
    const [openedAt, setOpenedAt] = useState(0);
    const [busy, setBusy] = useState(false);
    const [failure, setFailure] = useState<Failure | null>(null);

    const reload = useCallback(async () => {
        const response = await fetch(endpoint);
        if (!response.ok) throw new Error("load");
        const data = (await response.json()) as {
            topics: PersonalTopic[];
            documents: TopicDocument[];
            canEdit: boolean;
        };
        setTopics(data.topics);
        setDocuments(data.documents);
        setCanEdit(data.canEdit);
        setLoadFailed(false);
    }, []);

    const load = useCallback(() => {
        setLoadFailed(false);
        void reload().catch(() => setLoadFailed(true));
    }, [reload]);

    useEffect(load, [load]);

    async function save(value: TopicInput & { id?: string; revision?: number }, inForm: boolean) {
        if (busy) return;
        setBusy(true);
        setFailure(null);
        try {
            const { id, revision, ...input } = value;
            const response = await fetch(endpoint, {
                method: id ? "PATCH" : "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify(id ? { ...input, id, expectedRevision: revision } : input),
            });
            if (!response.ok) {
                const conflict = response.status === 409;
                setFailure({ kind: conflict ? "conflict" : "failed", inForm });
                // Show what changed; an open form keeps your words.
                if (conflict) void reload().catch(() => undefined);
                return;
            }
            setEditing(null);
            // Saved; if reading the list back fails, say so there.
            await reload().catch(() => setLoadFailed(true));
        } catch {
            setFailure({ kind: "failed", inForm });
        } finally {
            setBusy(false);
        }
    }

    const message = failure
        ? t(failure.kind === "conflict" ? "topics.conflict" : "topics.failed")
        : "";
    const open = (topic?: PersonalTopic) => {
        setFailure(null);
        setEditing(topic ? topic.id : "new");
        setOpenedAt(topic?.revision ?? 0);
    };
    const form = (topic?: PersonalTopic) => (
        <TopicForm
            topic={topic}
            documents={documents}
            busy={busy}
            error={failure?.inForm ? message : ""}
            onCancel={() => {
                setFailure(null);
                setEditing(null);
            }}
            onSave={value =>
                save(topic ? { ...value, id: topic.id, revision: openedAt } : value, true)
            }
        />
    );

    return (
        <ContextSection
            id="context-topics"
            title={t("topics.title")}
            sub={t("topics.sub")}
            action={
                canEdit && editing !== "new" ? (
                    <Button
                        type="button"
                        variant="outline"
                        size="sm"
                        className={outlineSm}
                        disabled={busy}
                        onClick={() => open()}
                    >
                        <Plus aria-hidden="true" className="size-3.5" />
                        {t("topics.new")}
                    </Button>
                ) : null
            }
        >
            {failure && !failure.inForm ? (
                <div className="mt-3">
                    <InlineAlert>{message}</InlineAlert>
                </div>
            ) : null}
            {loadFailed ? (
                <Notice
                    tone="bad"
                    className="mt-3"
                    action={
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            className={outlineSm}
                            onClick={load}
                        >
                            {t("tryAgain")}
                        </Button>
                    }
                >
                    {t("topics.loadFailed")}
                </Notice>
            ) : null}
            {topics === null && !loadFailed ? (
                <p role="status" className="text-ink-3 mt-3 text-[14px] leading-[21px]">
                    {t("topics.loading")}
                </p>
            ) : null}
            {canEdit && editing === "new" ? <div className="mt-3">{form()}</div> : null}
            {topics?.length ? (
                <ul className="mt-3 flex flex-col gap-2">
                    {topics.map(topic =>
                        canEdit && editing === topic.id ? (
                            <li key={topic.id}>{form(topic)}</li>
                        ) : (
                            <TopicRow
                                key={topic.id}
                                topic={topic}
                                canEdit={canEdit}
                                busy={busy}
                                onEdit={() => open(topic)}
                                onToggle={() =>
                                    void save(
                                        {
                                            ...topic,
                                            status: topic.status === "active" ? "closed" : "active",
                                        },
                                        false
                                    )
                                }
                            />
                        )
                    )}
                </ul>
            ) : null}
            {topics && !topics.length && editing !== "new" ? (
                <QuietEmpty>
                    <p>{t("topics.empty")}</p>
                </QuietEmpty>
            ) : null}
        </ContextSection>
    );
}

/** A topic: its title, its first open question, how many documents it watches and who. */
function TopicRow({
    topic,
    canEdit,
    busy,
    onEdit,
    onToggle,
}: {
    topic: PersonalTopic;
    canEdit: boolean;
    busy: boolean;
    onEdit: () => void;
    onToggle: () => void;
}) {
    const t = useTranslations("vantage.context");
    const fmt = useVantageFormat();
    const closed = topic.status === "closed";
    const question = topic.openQuestions[0];
    const people = topic.people.length ? fmt.list(topic.people) : "";
    const meta = closed
        ? [t("topics.closed")]
        : [
              topic.watches.length
                  ? t.rich("topics.documents", {
                        count: topic.watches.length,
                        n: chunks => <Mono>{chunks}</Mono>,
                    })
                  : null,
              people || null,
          ].filter(Boolean);

    return (
        <li
            className={cn(
                "@max-sm:grid-cols-1 @max-sm:gap-y-1.5 grid grid-cols-[minmax(0,1fr)_auto] gap-3 rounded-xl border px-4 py-3.5",
                closed ? "border-line-2 bg-transparent" : "border-line bg-panel"
            )}
        >
            <div className="min-w-0">
                <p
                    className={cn(
                        "break-words text-[14px] leading-5",
                        closed ? "text-ink-2 font-medium" : "text-ink font-semibold"
                    )}
                >
                    {topic.title}
                </p>
                {!closed && question ? (
                    <p className="text-ink-2 mt-0.5 break-words text-[14px] leading-[21px]">
                        {question}
                    </p>
                ) : null}
                {meta.length ? (
                    <p className="text-ink-3 mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-[12px] leading-4">
                        {meta.map((item, index) => (
                            <span key={index}>{item}</span>
                        ))}
                    </p>
                ) : null}
            </div>
            {canEdit ? (
                <div className="@max-sm:-mb-1 @max-sm:-ml-3 @max-sm:mr-0 -mr-1.5 flex items-start gap-0.5">
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={ghostSm}
                        aria-label={t("topics.editName", { title: topic.title })}
                        disabled={busy}
                        onClick={onEdit}
                    >
                        {t("topics.edit")}
                    </Button>
                    <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        className={ghostSm}
                        aria-label={t(closed ? "topics.reopenName" : "topics.closeName", {
                            title: topic.title,
                        })}
                        disabled={busy}
                        onClick={onToggle}
                    >
                        {t(closed ? "topics.reopen" : "topics.close")}
                    </Button>
                </div>
            ) : null}
        </li>
    );
}

const FIELDS: ListField[] = ["openQuestions", "decisionChangers", "keywords", "people", "metrics"];

/** New topic or Edit: the title, five one-per-line lists and the documents to watch. */
function TopicForm({
    topic,
    documents,
    busy,
    error,
    onCancel,
    onSave,
}: {
    topic?: PersonalTopic;
    documents: TopicDocument[];
    busy: boolean;
    error: string;
    onCancel: () => void;
    onSave: (value: TopicInput) => Promise<void>;
}) {
    const t = useTranslations("vantage.context");
    const id = useId();
    const [title, setTitle] = useState(topic?.title ?? "");
    const [text, setText] = useState<Record<ListField, string>>(() => ({
        openQuestions: (topic?.openQuestions ?? []).join("\n"),
        decisionChangers: (topic?.decisionChangers ?? []).join("\n"),
        keywords: (topic?.keywords ?? []).join("\n"),
        people: (topic?.people ?? []).join("\n"),
        metrics: (topic?.metrics ?? []).join("\n"),
    }));
    const [watches, setWatches] = useState<string[]>(topic?.watches ?? []);
    const items = Object.fromEntries(FIELDS.map(field => [field, lines(text[field])])) as Record<
        ListField,
        string[]
    >;
    const valid =
        title.trim().length > 0 &&
        title.trim().length <= TITLE_LENGTH &&
        watches.length <= WATCH_LIMIT &&
        FIELDS.every(
            field =>
                items[field].length <= LIMITS[field] &&
                items[field].every(item => item.length <= ITEM_LENGTH)
        );
    const hintId = `${id}-hint`;

    return (
        <FormCard label={topic ? t("topics.editTitle") : t("topics.new")}>
            <Field htmlFor={`${id}-title`} label={t("topics.name")}>
                <Input
                    id={`${id}-title`}
                    // Opened on request: the field it opened is where you type next.
                    autoFocus
                    required
                    maxLength={TITLE_LENGTH}
                    value={title}
                    className="@max-sm:h-10"
                    onChange={event => setTitle(event.target.value)}
                />
            </Field>
            {(["openQuestions", "decisionChangers"] as const).map(field => (
                <Field key={field} htmlFor={`${id}-${field}`} label={t(`topics.${field}`)}>
                    <Textarea
                        id={`${id}-${field}`}
                        value={text[field]}
                        aria-describedby={hintId}
                        className="min-h-[60px] leading-[21px]"
                        onChange={event =>
                            setText(previous => ({ ...previous, [field]: event.target.value }))
                        }
                    />
                </Field>
            ))}
            <div className="@max-sm:grid-cols-1 grid grid-cols-3 gap-x-4 gap-y-3">
                {(["keywords", "people", "metrics"] as const).map(field => (
                    <Field key={field} htmlFor={`${id}-${field}`} label={t(`topics.${field}`)}>
                        <Textarea
                            id={`${id}-${field}`}
                            value={text[field]}
                            aria-describedby={hintId}
                            className="min-h-[60px] leading-[21px]"
                            onChange={event =>
                                setText(previous => ({ ...previous, [field]: event.target.value }))
                            }
                        />
                    </Field>
                ))}
            </div>
            <p id={hintId} className="text-ink-3 text-[12px] leading-[17px]">
                {t("topics.hint")}
            </p>
            <div role="group" aria-labelledby={`${id}-watches`} className="min-w-0">
                <p id={`${id}-watches`} className="text-ink text-[13px] font-medium leading-[18px]">
                    {t("topics.watches")}
                </p>
                {documents.length ? (
                    <div className={cn(checkList, "max-h-48")}>
                        {documents.map(document => (
                            <CheckRow
                                key={document.id}
                                label={document.title}
                                checked={watches.includes(document.id)}
                                onCheckedChange={checked =>
                                    setWatches(previous =>
                                        checked
                                            ? [...previous, document.id]
                                            : previous.filter(watch => watch !== document.id)
                                    )
                                }
                            />
                        ))}
                    </div>
                ) : (
                    <p className="text-ink-3 mt-1 text-[13px] leading-[19px]">
                        {t("topics.noDocuments")}
                    </p>
                )}
            </div>
            {error ? <InlineAlert>{error}</InlineAlert> : null}
            <div className="flex flex-wrap items-center gap-2 pt-0.5">
                <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className={outlineSm}
                    disabled={busy || !valid}
                    onClick={() =>
                        void onSave({
                            title: title.trim(),
                            status: topic?.status ?? "active",
                            openQuestions: items.openQuestions,
                            decisionChangers: items.decisionChangers,
                            keywords: items.keywords,
                            people: items.people,
                            metrics: items.metrics,
                            watches,
                        })
                    }
                >
                    {t("topics.save")}
                </Button>
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className={ghostSm}
                    onClick={onCancel}
                >
                    {t("cancel")}
                </Button>
            </div>
        </FormCard>
    );
}
