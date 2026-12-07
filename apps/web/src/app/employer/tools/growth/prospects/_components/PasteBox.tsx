"use client";

import { MessageSquare } from "lucide-react";
import { useTranslations } from "next-intl";
import { useId, useRef, useState } from "react";

import { Button } from "~/components/ui/button";
import { Label } from "~/components/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "~/components/ui/popover";
import { Skeleton } from "~/components/ui/skeleton";
import { Textarea } from "~/components/ui/textarea";
import type { SegmentDraftHandoff } from "~/lib/tool-app/handoff";
import { useErrorText } from "~/lib/tools/errorText";
import { useToolFormat } from "~/lib/tools/format";
import { cn } from "~/lib/utils";

import { prospectsApi, type RecentChatAnswer } from "../api";

/** What the draft route takes; longer text is refused there too. */
export const PASTE_LIMIT = 20_000;

/** The count shows from this share of the limit on. */
const COUNT_FROM = 0.8;

/**
 * Where segments start: one box for whatever says who buys (a Chat answer,
 * a page of a plan, an email). "Read it" hands the text to the New segments
 * review; "Use a Chat answer" fills the box from one of the reader's own
 * recent answers; "Fill in the fields yourself" is the old three-field form,
 * for someone who would rather type.
 */
export function PasteBox({
    onRead,
    onFillYourself,
    autoFocus = false,
    initial = null,
}: {
    onRead: (handoff: SegmentDraftHandoff) => void;
    /**
     * Gets what is in the box, and where it came from, so "Paste text
     * instead" can put back both: a Chat answer still reads as one.
     */
    onFillYourself?: (kept: SegmentDraftHandoff) => void;
    autoFocus?: boolean;
    /** What the box starts with: the text kept from before the fields. */
    initial?: SegmentDraftHandoff | null;
}) {
    const t = useTranslations("growth.prospects.newSegments");
    const id = useId();
    const [text, setText] = useState(initial?.text ?? "");
    const box = useRef<HTMLTextAreaElement>(null);
    // The Chat answer the text came from (its question, the chat's other
    // answers), until the reader edits it.
    const [origin, setOrigin] = useState<SegmentDraftHandoff | null>(
        initial?.from === "chat" ? initial : null
    );
    const trimmed = text.trim();
    const tooLong = trimmed.length > PASTE_LIMIT;
    const showCount = trimmed.length >= PASTE_LIMIT * COUNT_FROM;

    const current = (): SegmentDraftHandoff =>
        origin && origin.text.trim() === trimmed
            ? { ...origin, text: trimmed }
            : { kind: "segment-draft", text: trimmed, question: null, from: "paste" };

    const read = () => {
        if (!trimmed || tooLong) return;
        onRead(current());
    };
    const pick = (answer: RecentChatAnswer) => {
        setOrigin({
            kind: "segment-draft",
            text: answer.text,
            question: answer.question,
            from: "chat",
        });
        setText(answer.text);
    };

    return (
        <div className="grid gap-3">
            <div className="grid gap-1.5">
                <Label htmlFor={`${id}-text`} className="text-[13px] font-medium">
                    {t("pasteLabel")}
                </Label>
                <Textarea
                    ref={box}
                    id={`${id}-text`}
                    rows={8}
                    value={text}
                    onChange={e => setText(e.target.value)}
                    placeholder={t("pastePlaceholder")}
                    autoFocus={autoFocus}
                    aria-invalid={tooLong ? true : undefined}
                    aria-describedby={showCount ? `${id}-count` : undefined}
                    className="min-h-40 text-[13px] leading-relaxed"
                    onKeyDown={e => {
                        if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
                            e.preventDefault();
                            read();
                        }
                    }}
                />
                {showCount && (
                    <p
                        id={`${id}-count`}
                        role={tooLong ? "alert" : undefined}
                        className={cn(
                            "text-xs tabular-nums",
                            tooLong ? "text-danger" : "text-ink-3"
                        )}
                    >
                        {tooLong
                            ? t("tooLong", { count: trimmed.length, max: PASTE_LIMIT })
                            : t("count", { count: trimmed.length, max: PASTE_LIMIT })}
                    </p>
                )}
            </div>
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
                <ChatAnswerPicker
                    onPick={pick}
                    // Back to the box with the answer in it, ready to read.
                    onClosed={picked => {
                        if (picked) box.current?.focus();
                    }}
                />
                {onFillYourself && (
                    <Button
                        type="button"
                        variant="link"
                        size="sm"
                        className="text-ink-2 h-auto px-0 text-[13px] font-normal"
                        onClick={() => onFillYourself(current())}
                    >
                        {t("fillYourself")}
                    </Button>
                )}
                <Button
                    type="button"
                    size="sm"
                    className="ml-auto"
                    disabled={!trimmed || tooLong}
                    onClick={read}
                >
                    {t("readIt")}
                </Button>
            </div>
        </div>
    );
}

/** The reader's own recent Chat answers, newest first; loaded when the list opens. */
function ChatAnswerPicker({
    onPick,
    onClosed,
}: {
    onPick: (answer: RecentChatAnswer) => void;
    /** After the list closes; `picked` says whether an answer was chosen. */
    onClosed: (picked: boolean) => void;
}) {
    const t = useTranslations("growth.prospects.newSegments");
    const { relativeTime } = useToolFormat();
    const errorText = useErrorText();
    const [open, setOpen] = useState(false);
    const [answers, setAnswers] = useState<RecentChatAnswer[] | null>(null);
    const [failed, setFailed] = useState<string | null>(null);
    const pickedNow = useRef(false);

    const load = async () => {
        setFailed(null);
        try {
            const { answers } = await prospectsApi.recentChatAnswers();
            setAnswers(answers);
        } catch (e) {
            setFailed(errorText(e, t("chatAnswersFailed")));
        }
    };

    return (
        <Popover
            open={open}
            onOpenChange={next => {
                setOpen(next);
                if (next && answers === null) void load();
            }}
        >
            <PopoverTrigger asChild>
                <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="text-brand-ink h-auto gap-1.5 px-0 text-[13px] font-normal"
                >
                    <MessageSquare className="size-3.5" aria-hidden />
                    {t("useChatAnswer")}
                </Button>
            </PopoverTrigger>
            <PopoverContent
                align="start"
                className="w-[min(30rem,calc(100vw-2rem))] p-1"
                onCloseAutoFocus={e => {
                    // A pick sends focus to the text box instead of the trigger.
                    if (pickedNow.current) e.preventDefault();
                    onClosed(pickedNow.current);
                    pickedNow.current = false;
                }}
            >
                <p className="text-ink-3 px-2 pb-1 pt-1.5 text-xs">{t("chatAnswersTitle")}</p>
                {failed ? (
                    <div className="flex items-center gap-3 px-2 py-2 text-[13px]">
                        <span className="text-danger">{failed}</span>
                        <Button
                            type="button"
                            variant="outline"
                            size="sm"
                            onClick={() => void load()}
                        >
                            {t("retry")}
                        </Button>
                    </div>
                ) : answers === null ? (
                    <div className="grid gap-1.5 p-2" aria-busy="true">
                        <Skeleton className="h-9 w-full" />
                        <Skeleton className="h-9 w-full" />
                    </div>
                ) : answers.length === 0 ? (
                    <p className="text-ink-2 px-2 py-2 text-[13px]">{t("chatAnswersEmpty")}</p>
                ) : (
                    <ul
                        className="grid max-h-80 gap-0.5 overflow-y-auto"
                        aria-label={t("chatAnswersTitle")}
                    >
                        {answers.map(answer => (
                            <li key={`${answer.sessionId}:${answer.messageId}`}>
                                <button
                                    type="button"
                                    onClick={() => {
                                        pickedNow.current = true;
                                        onPick(answer);
                                        setOpen(false);
                                    }}
                                    className="hover:bg-panel-2 focus-visible:ring-brand/50 grid w-full gap-0.5 rounded-md px-2 py-2 text-left outline-none focus-visible:ring-2"
                                >
                                    <span className="text-ink line-clamp-1 text-[13px]">
                                        {answer.question ?? firstLine(answer.text)}
                                    </span>
                                    <span className="text-ink-3 line-clamp-1 text-xs">
                                        {relativeTime(answer.createdAt)}
                                        {" · "}
                                        {firstLine(answer.text)}
                                    </span>
                                </button>
                            </li>
                        ))}
                    </ul>
                )}
            </PopoverContent>
        </Popover>
    );
}

function firstLine(text: string): string {
    return (
        text
            .split("\n")
            .map(line => line.replace(/^[#>*\-\s]+/, "").trim())
            .find(Boolean) ?? ""
    );
}
