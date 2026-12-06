"use client";

import React, {
    type Dispatch,
    type SetStateAction,
    useCallback,
    useEffect,
    useLayoutEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useEmployerWorkspaceSwitcher } from "../../_chrome/EmployerWorkspaceSwitcherContext";
import {
    SOURCE_META,
    type ComposerSend,
    type EphemeralAttachment,
    type ThreadMessage,
    type ThreadReference,
    type WorkspaceSource,
} from "./types";
import {
    Plus,
    Copy,
    Quote,
    Pencil,
    RotateCcw,
    GitBranch,
    Bookmark,
    ArrowDown,
    ChevronUp,
    ChevronDown,
    Lock,
    Target,
    Users,
    Plus as IconPlus,
    Shield as IconShield,
    X as IconX,
} from "lucide-react";
import { toast } from "sonner";
import { LaunchstackMark } from "~/app/_components/LaunchstackLogo";
import { ProfileAvatar } from "~/components/ProfileAvatar";
import { Button } from "~/components/ui/button";
import { cn } from "~/lib/utils";
import { isChatPassage, QUOTED_CONTEXT_MARKER, type ChatPassage } from "~/lib/chat-passages";
import { usePeople } from "~/lib/profile/use-people";
import type { EffectiveProfile } from "~/lib/profile/resolve";
import { workspaceHref } from "~/lib/settings/surfaces";
import type { ChatSendResult } from "~/lib/chat-turns";
import { stripStreamingSourceLabels } from "~/lib/source-labels";
import { HIDDEN_MENTION_LABEL, mentionedSourceRefs, parseMentions } from "~/lib/source-mentions";
import { AgentAvatar } from "./collab/AgentAvatar";
import { type ChatAgentOption } from "./collab/types";
import { useContextTarget } from "~/components/context-menu";
import { copyText } from "~/lib/context-menu";
import {
    buildAnswerMenuItems,
    buildChatPaneMenuItems,
    buildCitationMenuItems,
    buildContextChipMenuItems,
    buildQuestionMenuItems,
} from "./chatContextMenu";
import {
    downloadTextFile,
    parseQuotedMessage,
    passagesMarkdown,
    quoteBlock,
    transcriptFilename,
    transcriptLabels,
    transcriptMarkdown,
    plainTextOfAnswer,
} from "./transcript";
import type { AskStarter } from "~/lib/ask-starters/contract";
import { AskStarters } from "./AskStarters";
import { WORKSPACE_HEADER_HEIGHT_PX } from "./workspaceHeader";
import { Composer } from "./ChatComposer";
import { ChatAttachmentChip as AttachmentChip } from "./ChatAttachmentChip";
import { ChatMarkdown } from "./ChatMarkdown";
import { PassageCard } from "./PassageCard";
import { closeOpenMarkdown, useSmoothText } from "./smoothText";
import { PendingTrace, ThinkingTrace } from "./ThinkingTrace";
import { ProposedPlan } from "./ProposedPlan";
import { messageAnchor, useChatTimeline } from "./useChatTimeline";
import { WebSources } from "./WebSources";
import { CreatedSources } from "./CreatedSources";
import { ChatAllowanceNotice } from "./ChatAllowanceNotice";
import { useAiAllowance } from "./settings/aiAllowance";
import { canMakeSegmentsFrom } from "./segmentDraft";

/** Chat transcript column and composer share this width. */
const CHAT_COLUMN_MAX_PX = 760;
/** Horizontal gutter: main-area header bar, scroll column, and composer share this inset. */
const CHAT_GUTTER_X_PX = 24;

/** Shared chrome for AskPanel and ExpandedFeatureView top bars (padding aligns with chat body). */
export function workspaceMainHeaderBarStyle(leadingChromeInsetPx = 0): React.CSSProperties {
    return {
        flexShrink: 0,
        // Fixed, so the rule under it lines up with the next column's.
        height: WORKSPACE_HEADER_HEIGHT_PX,
        boxSizing: "border-box",
        borderBottom: "1px solid var(--line)",
        background: "var(--panel)",
        paddingTop: 10,
        paddingBottom: 10,
        paddingRight: CHAT_GUTTER_X_PX,
        paddingLeft: CHAT_GUTTER_X_PX + leadingChromeInsetPx,
        display: "flex",
        alignItems: "center",
        gap: 12,
    };
}

/** Text to put in the composer: a quote to reply around, or a question to edit. */
export interface ComposerSeed {
    /** The conversation that requested this edit or quote. */
    draftKey?: string;
    webSearch?: boolean;
    thinking?: boolean;
    agentKey?: string | null;
    text: string;
    mode: "append" | "replace";
    /** Distinguishes repeat seeds with the same text. */
    nonce: number;
    attachments?: EphemeralAttachment[];
    refs?: string[];
    modelRoute?: ComposerSend["modelRoute"];
    /** An offered workspace model, by key (`~/lib/ai/model-picks`). */
    modelKey?: string;
    modelRoutes?: ComposerSend["modelRoutes"];
    threadRefs?: string[];
    /** Passages to ask about; appended alongside any typed text, never into it. */
    passages?: ChatPassage[];
    reasoningEffort?: string;
    chatMode?: ComposerSend["chatMode"];
}

/** Copy to the clipboard and say how it went. */
function useCopyWithToast(): (text: string) => Promise<void> {
    const t = useTranslations("chat.askPanel");
    const tc = useTranslations("common");
    return useCallback(
        async (text: string) => {
            if (await copyText(text)) toast.success(tc("actions.copied"));
            else toast.error(t("copyFailed"));
        },
        [t, tc]
    );
}

/** A passage as a citation, so showing it in its document reuses the citation jump. */
function passageCitation(passage: ChatPassage): ThreadReference {
    return { sourceId: passage.sourceId, snippet: passage.text, page: passage.page };
}

interface SourceChipProps {
    source: WorkspaceSource;
    onRemove?: () => void;
    onOpen?: () => void;
    size?: "sm" | "md";
}

export function SourceChip({ source, onRemove, onOpen, size = "md" }: SourceChipProps) {
    const t = useTranslations("chat.sourceChip");
    const tMenu = useTranslations("chat.contextMenu");
    const meta = SOURCE_META[source.type] ?? SOURCE_META.doc;
    const Icon = meta.Icon;
    const small = size === "sm";
    const ctxTarget = useContextTarget(
        onOpen || onRemove
            ? {
                  kind: "context-chip",
                  id: source.id,
                  label: t("actionsFor", { title: source.title }),
                  data: source,
                  items: () => buildContextChipMenuItems(source, { onOpen, onRemove }, tMenu),
              }
            : null
    );
    return (
        <span
            {...ctxTarget}
            style={{
                display: "inline-flex",
                alignItems: "center",
                gap: 6,
                padding: small ? "2px 8px" : "4px 10px",
                background: "var(--accent-soft)",
                border: "1px solid transparent",
                borderRadius: 999,
                fontSize: small ? 11 : 12,
                fontWeight: 500,
                color: "var(--accent-ink)",
                maxWidth: 260,
            }}
        >
            <span style={{ color: meta.color, flexShrink: 0 }}>
                <Icon size={small ? 11 : 12} />
            </span>
            {onOpen ? (
                <button
                    type="button"
                    aria-label={t("open", { title: source.title })}
                    onClick={onOpen}
                    style={{
                        whiteSpace: "nowrap",
                        overflow: "hidden",
                        textOverflow: "ellipsis",
                        textAlign: "left",
                    }}
                >
                    {source.title}
                </button>
            ) : (
                <span
                    style={{ whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}
                >
                    {source.title}
                </span>
            )}
            {onRemove && (
                <button
                    type="button"
                    aria-label={t("remove", { title: source.title })}
                    onClick={onRemove}
                    style={{ color: "var(--ink-3)", display: "flex", alignItems: "center" }}
                >
                    <IconX size={10} />
                </button>
            )}
        </span>
    );
}

/**
 * A layout-neutral wrapper that gives one citation its own right-click
 * target; the button inside keeps its markup and its click.
 */
function CitationTarget({
    cite,
    source,
    inContext,
    onOpen,
    onToggleContext,
    children,
}: {
    cite: ThreadReference;
    source: WorkspaceSource;
    inContext: boolean;
    onOpen?: (cite: ThreadReference) => void;
    onToggleContext: (source: WorkspaceSource) => void;
    children: React.ReactNode;
}) {
    const t = useTranslations("chat.message");
    const tMenu = useTranslations("chat.contextMenu");
    const copyWithToast = useCopyWithToast();
    const ctxTarget = useContextTarget({
        kind: "citation",
        id: `${source.id}:${cite.page ?? ""}`,
        label: t("citationMenu", { title: source.title }),
        data: { cite, source },
        items: () =>
            buildCitationMenuItems(
                cite,
                source,
                {
                    onOpen,
                    onCopy: text => void copyWithToast(text),
                    inContext,
                    onToggleContext,
                },
                tMenu
            ),
    });
    return (
        <div {...ctxTarget} style={{ display: "contents" }}>
            {children}
        </div>
    );
}

interface MessageProps {
    msg: ThreadMessage;
    userProfile?: Pick<EffectiveProfile, "displayName" | "email" | "avatarUrl">;
    /** The live roster, so a stored handle renders with its current name. */
    agents?: ChatAgentOption[];
    /** Position in the thread — what session-level verbs (branch, ask again) act on. */
    index: number;
    sources: WorkspaceSource[];
    selected: string[];
    setSelected: Dispatch<SetStateAction<string[]>>;
    /** Opens the cited document scrolled to (and highlighting) the cited passage. */
    onOpenCitation?: (cite: ThreadReference) => void;
    onOpenSource?: (source: WorkspaceSource) => void;
    /** Opens the composer's sources picker: the scope this chat is over. */
    onChangeScope?: () => void;
    /** Puts a quote of this text in the composer. */
    onQuote: (text: string) => void;
    /** Puts this text in the composer to change and resend. */
    onEdit: (text: string, passages?: ChatPassage[]) => void;
    onCite?: (text: string) => void;
    onEditMessage?: (index: number) => void;
    onRetryMessage?: (index: number) => void;
    onForkMessage?: (index: number) => void;
    onSaveMessage?: (index: number) => void;
    /** Hands this answer to Growth's New segments screen, opened beside the chat. */
    onMakeSegments?: (index: number) => void;
    /**
     * The chat's last answer, the one being read: its "Make segments" is
     * always shown; older answers show it on hover or keyboard focus.
     */
    latestAnswer?: boolean;
    onImplementPlan?: (text: string) => void;
    isPlan?: boolean;
    active?: boolean;
    /** Someone else's chat: no verbs that write into a composer that isn't there. */
    readOnly?: boolean;
    /** Who asked the questions, when it isn't you (a chat shared with you). */
    asker?: { name: string; email?: string; avatarUrl?: string | null };
}

/**
 * A question, with any quoted passage drawn as one.
 *
 * Quoting writes a Markdown blockquote into the message, but this turn is
 * rendered as plain text — so the `>` markers were visible and, under
 * `white-space: normal`, a multi-line passage collapsed onto a single line
 * indistinguishable from the question. Both halves are now drawn for what they
 * are, and `pre-wrap` keeps the line breaks in either.
 */
interface ProseSourcesProps {
    /** The roster, so a source chip in the words can open its source. */
    sources?: WorkspaceSource[];
    onOpenSource?: (source: WorkspaceSource) => void;
}

function QuestionProse({ text, sources = [], onOpenSource }: { text: string } & ProseSourcesProps) {
    const t = useTranslations("chat.message");
    const parts = text.split(
        /(\[Source message\]\(#chat-message-[\w-]+\)|\[(?:Source|Conversation|Folder): (?:\\.|[^\]\\\n]){1,300}\]\(#launchstack-(?:source|thread|folder)-[^)\s]+\))/g
    );
    return (
        <>
            {parts.map((part, i) => {
                const source = /^\[Source message\]\((#chat-message-[\w-]+)\)$/.exec(part);
                if (source)
                    return (
                        <a key={i} href={source[1]} className="text-[var(--accent)] underline">
                            {t("sourceMessage")}
                        </a>
                    );
                // The composer writes its chips into the message as machine
                // links. A source reads as its chip, which opens it; one the
                // reader cannot open (gone, or hidden from a reader of a
                // shared chat) as an unavailable chip; a folder or a
                // conversation as the name it stands for.
                const [mention] = parseMentions(part);
                if (mention?.kind === "source") {
                    const found = sources.find(item => item.id === mention.ref);
                    return found ? (
                        <SourceChip
                            key={i}
                            source={found}
                            size="sm"
                            onOpen={onOpenSource ? () => onOpenSource(found) : undefined}
                        />
                    ) : (
                        <span
                            key={i}
                            className="border-line text-ink-3 inline-flex items-center rounded-full border border-dashed px-2 align-baseline text-xs"
                            title={t("unavailableSource")}
                        >
                            {mention.label === HIDDEN_MENTION_LABEL
                                ? t("unavailableSource")
                                : mention.label}
                        </span>
                    );
                }
                if (mention)
                    return (
                        <span key={i} className="text-brand font-medium">
                            {mention.label}
                        </span>
                    );
                return <React.Fragment key={i}>{part}</React.Fragment>;
            })}
        </>
    );
}

function QuestionBody({ text: raw, sources, onOpenSource }: { text: string } & ProseSourcesProps) {
    const t = useTranslations("chat.message");
    const tc = useTranslations("common");
    const [expanded, setExpanded] = useState(false);
    // Older turns pasted a passage in as a quote followed by a machine link
    // that only marked where it came from; the link is never shown.
    const text = useMemo(() => raw.replace(QUOTED_CONTEXT_MARKER, "").trim(), [raw]);
    const long = text.length > 900 || text.split("\n").length > 12;
    const { lead, quote, trail } = useMemo(() => parseQuotedMessage(text), [text]);
    const prose: React.CSSProperties = {
        fontSize: 17,
        lineHeight: 1.55,
        color: "var(--ink)",
        fontWeight: 400,
        whiteSpace: "pre-wrap",
    };

    if (!quote) {
        return (
            <div>
                <div
                    style={{
                        ...prose,
                        maxHeight: long && !expanded ? 230 : undefined,
                        overflow: "hidden",
                        maskImage:
                            long && !expanded
                                ? "linear-gradient(black 80%, transparent)"
                                : undefined,
                    }}
                >
                    <QuestionProse text={text} sources={sources} onOpenSource={onOpenSource} />
                </div>
                {long && (
                    <button
                        type="button"
                        className="mt-2 rounded py-1 text-xs text-[var(--accent)]"
                        aria-expanded={expanded}
                        onClick={() => setExpanded(v => !v)}
                    >
                        {expanded ? tc("actions.showLess") : t("showFull")}
                    </button>
                )}
            </div>
        );
    }

    return (
        <div>
            <div
                style={{
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    maxHeight: long && !expanded ? 230 : undefined,
                    overflow: "hidden",
                    maskImage:
                        long && !expanded ? "linear-gradient(black 80%, transparent)" : undefined,
                }}
            >
                {lead && (
                    <div style={prose}>
                        <QuestionProse text={lead} sources={sources} onOpenSource={onOpenSource} />
                    </div>
                )}
                <blockquote
                    data-testid="question-quote"
                    style={{
                        margin: 0,
                        paddingLeft: 12,
                        borderLeft: "2px solid var(--line-2)",
                        color: "var(--ink-2)",
                        fontSize: 14.5,
                        lineHeight: 1.6,
                        whiteSpace: "pre-wrap",
                    }}
                >
                    {quote}
                </blockquote>
                {trail && (
                    <div style={prose}>
                        <QuestionProse text={trail} sources={sources} onOpenSource={onOpenSource} />
                    </div>
                )}
            </div>
            {long && (
                <button
                    type="button"
                    className="mt-2 rounded py-1 text-xs text-[var(--accent)]"
                    aria-expanded={expanded}
                    onClick={() => setExpanded(v => !v)}
                >
                    {expanded ? tc("actions.showLess") : t("showFull")}
                </button>
            )}
        </div>
    );
}

const Message = React.memo(function Message({
    msg,
    index,
    sources,
    selected,
    setSelected,
    onOpenCitation,
    onOpenSource,
    onChangeScope,
    onQuote,
    onEdit,
    agents,
    onEditMessage,
    onRetryMessage,
    onForkMessage,
    onSaveMessage,
    onMakeSegments,
    latestAnswer = false,
    onImplementPlan,
    onCite,
    isPlan,
    active,
    readOnly = false,
    asker,
    userProfile,
}: MessageProps) {
    const t = useTranslations("chat.message");
    const tc = useTranslations("common");
    const tMenu = useTranslations("chat.contextMenu");
    const tAllowance = useTranslations("chat.aiAllowance");
    const format = useFormatter();
    const copyWithToast = useCopyWithToast();
    const isUser = msg.role === "user";
    const live = !isUser && msg.status === "streaming";
    // Refused at an AI limit: asking again cannot succeed until it is raised or resets.
    const atAllowance = msg.failureCode === "ai_allowance_reached";
    const onRetry = atAllowance ? undefined : onRetryMessage;
    // Source labels the model is still writing ([d12…) stay hidden until complete.
    const reveal = useSmoothText(
        isUser ? "" : live ? stripStreamingSourceLabels(msg.text) : msg.text,
        live
    );
    // Sources and actions arrive with the finished answer, not ahead of its text.
    const arriving = live || (msg.status === "complete" && reveal.revealing);
    const bodyRef = useRef<HTMLDivElement>(null);
    const [selectedPassage, setSelectedPassage] = useState("");
    const [quoteComment, setQuoteComment] = useState("");
    const [dismissedError, setDismissedError] = useState(false);
    const anchor = messageAnchor(msg, index);
    const created = msg.createdAt ? new Date(msg.createdAt) : null;
    const timestamp =
        created && Number.isFinite(created.getTime()) ? (
            <time
                dateTime={created.toISOString()}
                title={format.dateTime(created, { dateStyle: "medium", timeStyle: "medium" })}
                className="ml-auto shrink-0 text-[10px] font-normal text-[var(--ink-3)]"
            >
                {format.dateTime(created, { hour: "numeric", minute: "2-digit" })}
            </time>
        ) : null;
    const captureSelection = () => {
        const selection = window.getSelection();
        const text = selection?.toString().trim() ?? "";
        if (
            selection?.anchorNode &&
            selection.focusNode &&
            bodyRef.current?.contains(selection.anchorNode) &&
            bodyRef.current.contains(selection.focusNode)
        )
            setSelectedPassage(text);
    };
    const actions = (
        <div
            role="toolbar"
            aria-label={isUser ? t("questionActions") : t("answerActions")}
            className="mt-3 flex flex-wrap items-center gap-1 text-[var(--ink-3)]"
        >
            <button
                type="button"
                title={t("copy")}
                aria-label={t("copy")}
                className="rounded p-1.5 hover:bg-[var(--line-2)] focus-visible:outline"
                onClick={() => void copyWithToast(`${passagesMarkdown(msg)}${msg.text}`)}
            >
                <Copy size={14} />
            </button>
            {!readOnly && (
                <button
                    type="button"
                    title={t("quote")}
                    aria-label={t("quote")}
                    className="rounded p-1.5 hover:bg-[var(--line-2)] focus-visible:outline"
                    onClick={() => onQuote(isUser ? msg.text : plainTextOfAnswer(msg.text))}
                >
                    <Quote size={14} />
                </button>
            )}
            {isUser && !readOnly && (
                <button
                    type="button"
                    title={onEditMessage ? t("editFromHere") : t("editAndAskAgain")}
                    aria-label={onEditMessage ? t("editFromHere") : t("editAndAskAgain")}
                    disabled={active}
                    className="rounded p-1.5 hover:bg-[var(--line-2)] focus-visible:outline disabled:opacity-50"
                    onClick={() => (onEditMessage ? onEditMessage(index) : onEdit(msg.text))}
                >
                    <Pencil size={14} />
                </button>
            )}
            {!isUser && onRetry && (
                <button
                    type="button"
                    title={t("retry")}
                    aria-label={t("retry")}
                    disabled={active}
                    className="rounded p-1.5 hover:bg-[var(--line-2)] focus-visible:outline disabled:opacity-50"
                    onClick={() => onRetry(index)}
                >
                    <RotateCcw size={14} />
                </button>
            )}
            {onForkMessage && (
                <button
                    type="button"
                    title={t("fork")}
                    aria-label={t("fork")}
                    disabled={active}
                    className="rounded p-1.5 hover:bg-[var(--line-2)] focus-visible:outline disabled:opacity-50"
                    onClick={() => onForkMessage(index)}
                >
                    <GitBranch size={14} />
                </button>
            )}
            {!isUser && onSaveMessage && (
                <button
                    type="button"
                    title={t("saveAsNote")}
                    aria-label={t("saveAsNote")}
                    className="rounded p-1.5 hover:bg-[var(--line-2)] focus-visible:outline"
                    onClick={() => onSaveMessage(index)}
                >
                    <Bookmark size={14} />
                </button>
            )}
            {!isUser && onMakeSegments && canMakeSegmentsFrom(msg) && (
                <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    title={t("makeSegmentsHint")}
                    data-testid="make-segments"
                    className={cn(
                        "text-ink-3 ml-1 h-[26px] gap-1.5 rounded px-2 text-[12px] font-medium has-[>svg]:px-2",
                        // On every answer it would be a row of the same
                        // button; older answers show it when pointed at or
                        // reached by keyboard, and always on a touch screen.
                        !latestAnswer &&
                            "opacity-0 focus-visible:opacity-100 group-focus-within/answer:opacity-100 group-hover/answer:opacity-100 [@media(hover:none)]:opacity-100"
                    )}
                    onClick={() => onMakeSegments(index)}
                >
                    <Target className="size-3.5" aria-hidden />
                    {t("makeSegments")}
                </Button>
            )}
        </div>
    );
    // Stored turns carry only the handle; the live roster supplies the name
    // and colour, and a retired agent still shows under its handle.
    const agent = msg.agent
        ? (() => {
              const live = agents?.find(a => a.id === msg.agent!.key);
              return live
                  ? {
                        ...msg.agent,
                        displayName: live.displayName,
                        role: live.role,
                        accent: live.accent ?? null,
                        avatarUrl: live.avatarUrl ?? null,
                    }
                  : { ...msg.agent, displayName: msg.agent.displayName || `@${msg.agent.key}` };
          })()
        : null;
    const passages = msg.role === "user" ? (msg.send?.passages ?? []).filter(isChatPassage) : [];
    const refs = (msg.refs ?? [])
        .map(id => sources.find(s => s.id === id))
        .filter((s): s is WorkspaceSource => Boolean(s));
    // A source the words mention is its chip there; the rest of the scope —
    // carried from earlier turns — is shown under the words.
    const mentioned = mentionedSourceRefs(msg.text);
    const carried = refs.filter(source => !mentioned.includes(source.id));
    const cites = msg.citations ?? [];
    // The model cites sources by id ("[d12]"); the finished answer arrives
    // with them taken out, so hide them while it streams too.
    const shownText = msg.status === "streaming" ? stripStreamingSourceLabels(msg.text) : msg.text;
    const ctxTarget = useContextTarget(
        isUser
            ? {
                  kind: "chat-user-message",
                  id: String(index),
                  label: t("questionActions"),
                  data: { msg, index },
                  items: () =>
                      buildQuestionMenuItems(
                          msg,
                          {
                              onCopy: text => void copyWithToast(text),
                              onQuote,
                              // Refills the composer and changes nothing in the
                              // chat; the passages come back with the text.
                              onEdit: text => onEdit(text, passages),
                          },
                          tMenu
                      ),
              }
            : {
                  kind: "chat-message",
                  id: String(index),
                  label: t("answerActions"),
                  data: { msg, index },
                  items: () =>
                      buildAnswerMenuItems(
                          msg,
                          {
                              onCopy: text => void copyWithToast(text),
                              onQuote,
                          },
                          tMenu
                      ),
              }
    );
    const toggleContext = (source: WorkspaceSource) =>
        setSelected(prev =>
            prev.includes(source.id) ? prev.filter(id => id !== source.id) : [...prev, source.id]
        );

    if (isUser) {
        return (
            <div
                {...ctxTarget}
                id={anchor}
                data-chat-message={index}
                className="border-line bg-panel rounded-2xl border p-4 sm:p-5"
                style={{
                    marginBottom: 28,
                    contentVisibility: "auto",
                    containIntrinsicSize: "auto 220px",
                }}
            >
                <div
                    style={{
                        display: "flex",
                        alignItems: "center",
                        flexWrap: "wrap",
                        gap: 10,
                        marginBottom: 12,
                    }}
                >
                    <ProfileAvatar
                        name={asker ? asker.name : userProfile?.displayName}
                        email={asker ? asker.email : userProfile?.email}
                        src={asker ? asker.avatarUrl : userProfile?.avatarUrl}
                        className="ring-line size-8 ring-1"
                        fallbackClassName="text-[11px]"
                    />
                    <span className="text-sm font-semibold">{asker?.name ?? t("you")}</span>
                    {msg.intent && (
                        <span className="border-line bg-panel text-ink-3 rounded border px-1.5 py-0.5 text-[10px] font-normal">
                            {msg.intent === "interrupt" ? t("intentInterrupt") : t("intentQueued")}
                        </span>
                    )}
                    {timestamp}
                    {agent && (
                        <span
                            title={
                                agent.role
                                    ? t("askedAgentWithRole", {
                                          name: agent.displayName,
                                          role: agent.role,
                                      })
                                    : t("askedAgent", { name: agent.displayName })
                            }
                            className="mono"
                            style={{ fontSize: 10, color: "var(--ink-3)" }}
                        >
                            {t("toAgent", { handle: agent.key })}
                        </span>
                    )}
                    {refs.length > 0 &&
                        (onChangeScope && !readOnly ? (
                            <button
                                type="button"
                                className="mono hover:text-ink-2 rounded px-0.5"
                                style={{ fontSize: 10, color: "var(--ink-3)" }}
                                title={t("askingOverTitle")}
                                onClick={onChangeScope}
                            >
                                {t("askingOver", { count: refs.length })}
                            </button>
                        ) : (
                            <span className="mono" style={{ fontSize: 10, color: "var(--ink-3)" }}>
                                {t("askingOver", { count: refs.length })}
                            </span>
                        ))}
                </div>
                {passages.length > 0 && (
                    <div className="mb-3 flex flex-col gap-1.5" data-testid="question-passages">
                        {passages.map((passage, i) => (
                            <PassageCard
                                key={`${i}:${passage.sourceId}`}
                                passage={passage}
                                onOpen={
                                    onOpenCitation &&
                                    sources.some(source => source.id === passage.sourceId)
                                        ? () => onOpenCitation(passageCitation(passage))
                                        : undefined
                                }
                            />
                        ))}
                    </div>
                )}
                <QuestionBody text={msg.text} sources={sources} onOpenSource={onOpenSource} />
                {carried.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 12 }}>
                        {carried.map(s => (
                            <SourceChip
                                key={s.id}
                                source={s}
                                size="sm"
                                onOpen={onOpenSource ? () => onOpenSource(s) : undefined}
                            />
                        ))}
                    </div>
                )}
                {msg.attachments && msg.attachments.length > 0 && (
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap", marginTop: 10 }}>
                        {msg.attachments.map(a => (
                            <AttachmentChip
                                key={a.id}
                                attachment={a}
                                galleryItems={msg.attachments}
                            />
                        ))}
                    </div>
                )}
                {actions}
            </div>
        );
    }

    return (
        <div
            {...ctxTarget}
            id={anchor}
            data-chat-message={index}
            className="group/answer"
            style={{
                marginBottom: 28,
                contentVisibility: "auto",
                containIntrinsicSize: "auto 220px",
            }}
        >
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    flexWrap: "wrap",
                    gap: 10,
                    marginBottom: 12,
                }}
            >
                {agent ? (
                    <AgentAvatar
                        agent={{
                            id: agent.key,
                            displayName: agent.displayName,
                            accent: agent.accent,
                            avatarUrl: agent.avatarUrl ?? null,
                        }}
                        size={32}
                        title={`${agent.displayName}${agent.role ? ` — ${agent.role}` : ""}`}
                    />
                ) : (
                    <LaunchstackMark size={32} />
                )}
                <span className="text-sm font-semibold">
                    {agent ? agent.displayName : tc("brand.name")}
                </span>
                {timestamp}
                {agent?.role && (
                    <span style={{ fontSize: 11, color: "var(--ink-3)" }}>{agent.role}</span>
                )}
                {msg.gapCheck && (
                    <span
                        title={t("gapCheckTitle", { domain: msg.gapCheck.domain })}
                        style={{
                            display: "inline-flex",
                            alignItems: "center",
                            gap: 4,
                            marginLeft: 4,
                            fontSize: 10,
                            fontWeight: 600,
                            padding: "2px 7px",
                            borderRadius: 999,
                            color: "oklch(0.5 0.16 40)",
                            background: "oklch(0.95 0.06 70)",
                            border: "1px solid oklch(0.86 0.11 75)",
                        }}
                    >
                        <IconShield size={9} />
                        {t("gapCheck", {
                            missing: msg.gapCheck.missing,
                            conflicts: msg.gapCheck.conflicts,
                        })}
                    </span>
                )}
            </div>
            <ThinkingTrace msg={msg} />
            {msg.status === "error" && !dismissedError && (
                <div
                    role="alert"
                    data-failure={msg.failureCode}
                    className="border-danger bg-danger-soft text-danger-ink mb-3 flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs"
                >
                    <span>{atAllowance ? tAllowance("answerBlocked") : t("answerFailed")}</span>
                    {onRetry && (
                        <button
                            type="button"
                            disabled={active}
                            className="font-semibold underline"
                            onClick={() => onRetry(index)}
                        >
                            {tc("actions.retry")}
                        </button>
                    )}
                    <button
                        type="button"
                        aria-label={t("dismissError")}
                        className="ml-auto p-1"
                        onClick={() => setDismissedError(true)}
                    >
                        <IconX size={12} />
                    </button>
                </div>
            )}
            <div
                ref={bodyRef}
                onMouseUp={captureSelection}
                onKeyUp={captureSelection}
                className="text-ink"
            >
                {isPlan ? (
                    <ProposedPlan
                        text={shownText}
                        webSources={msg.webSources}
                        onRefine={onEdit}
                        onImplement={onImplementPlan}
                        active={active}
                    />
                ) : (
                    <AnswerProse msg={msg} shown={reveal.text} arriving={arriving} />
                )}
            </div>
            {msg.createdSources && (
                <CreatedSources
                    created={msg.createdSources}
                    sources={sources}
                    onOpen={onOpenSource}
                />
            )}
            {selectedPassage && (
                <div
                    role="group"
                    aria-label={t("selectedPassage")}
                    className="my-3 rounded-lg border border-[var(--line)] bg-[var(--panel)] p-3 text-xs"
                >
                    <div className="mb-2 flex items-center gap-2">
                        <span className="font-semibold">{t("citeSelected")}</span>
                        <a href={`#${anchor}`} className="text-[var(--accent)] underline">
                            {t("sourceMessage")}
                        </a>
                        <button
                            type="button"
                            aria-label={t("dismissSelected")}
                            className="ml-auto p-1"
                            onClick={() => setSelectedPassage("")}
                        >
                            <IconX size={12} />
                        </button>
                    </div>
                    <label className="block">
                        {t("commentOptional")}
                        <input
                            aria-label={t("commentLabel")}
                            value={quoteComment}
                            onChange={e => setQuoteComment(e.target.value)}
                            className="mt-1 block w-full rounded border border-[var(--line)] bg-[var(--bg)] p-2"
                        />
                    </label>
                    <button
                        type="button"
                        className="mt-2 rounded bg-[var(--accent-soft)] px-2 py-1 font-semibold text-[var(--accent)]"
                        onClick={() => {
                            (onCite ?? onEdit)(
                                `${quoteBlock(selectedPassage)}[Source message](#${anchor})${quoteComment.trim() ? `\n\nComment: ${quoteComment.trim()}` : ""}\n\n`
                            );
                            setSelectedPassage("");
                            setQuoteComment("");
                        }}
                    >
                        {t("citeInComposer")}
                    </button>
                </div>
            )}
            {cites.length > 0 && !arriving && (
                <div
                    className="mt-3 flex flex-wrap items-center gap-1.5"
                    role="group"
                    aria-label={t("sources")}
                    data-testid="answer-sources"
                >
                    <span className="text-ink-3 mr-0.5 text-[12px]">{t("sources")}</span>
                    {cites.map((c, i) => {
                        const s = sources.find(x => x.id === c.sourceId);
                        if (!s) return null;
                        // One chip per source; it opens the first passage cited from it.
                        // No page is claimed: every chunk is indexed as page 1.
                        if (cites.findIndex(other => other.sourceId === c.sourceId) !== i)
                            return null;
                        const meta = SOURCE_META[s.type];
                        const Icon = meta.Icon;
                        return (
                            <CitationTarget
                                key={c.sourceId}
                                cite={c}
                                source={s}
                                inContext={selected.includes(s.id)}
                                onOpen={onOpenCitation}
                                onToggleContext={toggleContext}
                            >
                                <Button
                                    type="button"
                                    variant="outline"
                                    size="sm"
                                    onClick={() => onOpenCitation?.(c)}
                                    aria-label={t("openSourceAtPassage", { title: s.title })}
                                    title={c.snippet ? `“${c.snippet}”` : undefined}
                                    className="text-ink-2 h-auto max-w-[260px] gap-1.5 rounded-full px-2 py-0.5 text-[12px] font-normal"
                                >
                                    <Icon size={12} className="text-ink-3 shrink-0" />
                                    <span className="truncate">{s.title}</span>
                                </Button>
                            </CitationTarget>
                        );
                    })}
                </div>
            )}
            {msg.webSources && !arriving && <WebSources sources={msg.webSources} />}
            {(msg.hiddenCitations ?? 0) > 0 && (
                <p
                    className="text-ink-3 m-0 mt-2 flex items-center gap-1.5 text-[11px]"
                    data-testid="hidden-citations"
                >
                    <Lock className="size-3 shrink-0" aria-hidden />
                    {t("hiddenCitations", { count: msg.hiddenCitations ?? 0 })}
                </p>
            )}
            {!arriving && actions}
        </div>
    );
});

/** One reading size for answers: larger and darker than the chrome around them. */
const ANSWER_PROSE =
    "text-[15px] leading-[1.7] [&_p]:my-3 [&_li]:my-1.5 [&_h1]:mt-6 [&_h1]:mb-3 [&_h2]:mt-5 [&_h2]:mb-2 [&_h3]:mt-4 [&_h3]:mb-2";

/**
 * The answer as it arrives: revealed at a steady pace even when the model
 * sends it in one burst (`shown`, from useSmoothText), with a caret until it's
 * done. A stopped or failed turn shows what it has at once.
 */
function AnswerProse({
    msg,
    shown,
    arriving,
}: {
    msg: ThreadMessage;
    shown: string;
    arriving: boolean;
}) {
    if (msg.status === "error" || msg.status === "stopped")
        return (
            <ChatMarkdown text={msg.text} webSources={msg.webSources} className={ANSWER_PROSE} />
        );
    if (!shown && arriving) return null;
    return (
        <ChatMarkdown
            text={arriving ? closeOpenMarkdown(shown) : shown}
            webSources={msg.webSources}
            streaming={arriving}
            className={ANSWER_PROSE}
        />
    );
}

export { Composer } from "./ChatComposer";

interface EmptyStateProps {
    onOpenAdd: () => void;
    sources: WorkspaceSource[];
    /** Names the evidence behind the starter questions; a change refetches them. */
    startersRevisionKey: string;
    /** True while a message is in flight. */
    disabled: boolean;
    onAsk: (starter: AskStarter, refs: string[]) => void;
    onOpenProfile: () => void;
    /** Knowledge, whose "In progress" section says where each processing or failed source is. */
    onOpenKnowledge: () => void;
}

function EmptyState({
    onOpenAdd,
    sources,
    startersRevisionKey,
    disabled,
    onAsk,
    onOpenProfile,
    onOpenKnowledge,
}: EmptyStateProps) {
    const t = useTranslations("chat.emptyState");
    let sourceCount = 0;
    let processingCount = 0;
    let failedCount = 0;
    for (const source of sources) {
        if (source.indexStatus === "ready") sourceCount++;
        else if (source.indexStatus === "processing") processingCount++;
        else if (source.indexStatus === "failed") failedCount++;
    }
    return (
        <div className="pt-10" style={{ animation: "lsw-fadeIn 300ms" }}>
            <div className="mb-10 text-center">
                <div className="display text-ink @max-md:text-[34px] @max-sm:text-[28px] mb-2.5 text-[42px] leading-[1.15] tracking-[-0.02em]">
                    {t.rich("title", {
                        em: chunks => <em className="text-brand">{chunks}</em>,
                    })}
                </div>
                <div className="text-ink-3 text-sm">
                    {t("indexed", { count: sourceCount })}
                    {processingCount > 0 || failedCount > 0 ? (
                        <>
                            {" · "}
                            {/* Where each of those is, stage by stage. */}
                            <button
                                type="button"
                                className="hover:text-brand-ink underline decoration-dotted underline-offset-2"
                                onClick={onOpenKnowledge}
                            >
                                {[
                                    ...(processingCount > 0
                                        ? [t("processing", { count: processingCount })]
                                        : []),
                                    ...(failedCount > 0
                                        ? [t("failed", { count: failedCount })]
                                        : []),
                                ].join(" · ")}
                            </button>
                        </>
                    ) : (
                        ` · ${t("ready")}`
                    )}
                </div>
            </div>
            <AskStarters
                sources={sources}
                revisionKey={startersRevisionKey}
                disabled={disabled}
                onAsk={onAsk}
                onOpenProfile={onOpenProfile}
            />
            <div className="bg-line-2 border-line text-ink-3 flex items-center justify-center gap-2.5 rounded-xl border border-dashed px-[18px] py-3.5 text-[13px]">
                <span>{t("needNew")}</span>
                <Button
                    type="button"
                    variant="link"
                    size="sm"
                    className="text-brand h-auto gap-1.5 p-0 text-[13px] font-semibold"
                    onClick={onOpenAdd}
                >
                    <Plus className="size-3" aria-hidden /> {t("addSource")}
                </Button>
            </div>
        </div>
    );
}

/** Public README — same destination as the public site's footer "Documentation"
 *  link (apps/landing, MarketingShell). */
export interface AskPanelProps {
    /** The active workspace's profile, shared with the account menu and settings. */
    userProfile?: MessageProps["userProfile"];
    sources: WorkspaceSource[];
    selected: string[];
    setSelected: Dispatch<SetStateAction<string[]>>;
    /** The editor the composer starts in until the person picks one. Rich: chips live in the words. */
    composerEditor?: "plain" | "rich";
    thread: ThreadMessage[];
    sendMessage: (
        send: ComposerSend
    ) => void | boolean | ChatSendResult | Promise<boolean | ChatSendResult>;
    isSending: boolean;
    /** Opens the cited document scrolled to (and highlighting) the cited passage. */
    onOpenCitation?: (cite: ThreadReference) => void;
    /** Opens a source from a context chip. */
    onOpenSource?: (source: WorkspaceSource) => void;
    /** Text the shell wants in the composer — a passage to ask about. */
    composerSeed?: ComposerSeed | null;
    onOpenAdd: () => void;
    onNewChat: () => void;
    openPalette: () => void;
    onStudioNavigate: (href: string) => void;
    /** The roster, for the agent picker, `@handle` completion and attribution. */
    agents?: ChatAgentOption[];
    /** The agent the chat is held with; null = the default assistant. */
    agentKey?: string | null;
    onChangeAgent?: (key: string | null) => void;
    /** Extra pixels added to header `padding-left` when an overlay chrome control (e.g. show sidebar) sits at the viewport edge — see WorkspaceShell. */
    leadingChromeInsetPx?: number;
    /** Durable session identity scopes drafts and remembered reading position. */
    draftKey?: string;
    promptHistory?: string[];
    onStop?: () => void;
    queuedCount?: number;
    onQueueEditLatest?: () => void;
    onQueueSendOldest?: () => void;
    threadContextOptions?: { id: string; title: string }[];
    folderContextOptions?: { id: string; name: string }[];
    onOpenThreadContext?: (id: string) => void;
    editingQueued?: boolean;
    queuedEditUnavailable?: boolean;
    onCancelQueueEdit?: () => void;
    queueContent?: React.ReactNode;
    title?: string;
    onRename?: (title: string) => void;
    onRetryMessage?: (index: number) => void;
    onOpenParentChat?: () => void;
    onForkMessage?: (index: number) => void;
    onEditMessage?: (index: number) => void;
    onSaveMessage?: (index: number) => void;
    /** Hands an answer to Growth's New segments screen; absent when Growth can't be opened. */
    onMakeSegments?: (index: number) => void;
    onImplementPlan?: (text: string) => void;
    disabled?: boolean;
    /**
     * Someone else's chat, shared with you to read (ADR-014 §4). The header
     * says whose it is, and the composer gives way to "Continue in a new chat".
     */
    readOnly?: {
        ownerAuthUserId: string;
        /** Citations removed across the transcript because you can't open their source. */
        hiddenCitations?: number;
        onContinue: () => Promise<unknown> | void;
    };
    /** Open the Share dialog for this chat — yours, and saved. */
    onShare?: () => void;
}

/** The composer's place when you're reading someone else's chat. */
function ReadOnlyBar({ onContinue }: { onContinue: () => Promise<unknown> | void }) {
    const t = useTranslations("chat.askPanel.readOnly");
    const [continuing, setContinuing] = useState(false);
    return (
        <div
            data-testid="read-only-bar"
            className="border-line bg-panel mx-auto flex flex-wrap items-center gap-3 rounded-xl border px-4 py-3"
            style={{ maxWidth: CHAT_COLUMN_MAX_PX }}
        >
            <span className="text-ink-2 min-w-0 flex-1 text-[13px]">
                {t("canRead")}
                <span className="text-ink-3"> {t("continueHint")}</span>
            </span>
            <Button
                size="sm"
                disabled={continuing}
                onClick={() => {
                    setContinuing(true);
                    void Promise.resolve(onContinue()).finally(() => setContinuing(false));
                }}
            >
                <GitBranch className="size-3.5" />
                {continuing ? t("continuing") : t("continue")}
            </Button>
        </div>
    );
}

/** "Shared by Ada" under the title of a chat shared with you. */
function SharedByLine({ ownerAuthUserId }: { ownerAuthUserId: string }) {
    const t = useTranslations("chat.askPanel");
    const people = usePeople([ownerAuthUserId]);
    const owner = people[ownerAuthUserId];
    return (
        <span className="inline-flex min-w-0 items-center gap-1.5" data-testid="shared-by">
            <ProfileAvatar
                name={owner?.displayName}
                email={owner?.email}
                src={owner?.avatarUrl}
                className="size-4"
                fallbackClassName="text-[8px]"
            />
            <span className="truncate">
                {owner?.displayName
                    ? t("sharedBy", { name: owner.displayName })
                    : t("sharedByTeammate")}
            </span>
        </span>
    );
}

export function AskPanel({
    userProfile,
    sources,
    selected,
    setSelected,
    composerEditor = "rich",
    thread,
    sendMessage,
    isSending,
    onOpenCitation,
    onOpenSource,
    composerSeed,
    onOpenAdd,
    onNewChat,
    openPalette,
    onStudioNavigate,
    agents = [],
    agentKey = null,
    onChangeAgent,
    leadingChromeInsetPx = 0,
    draftKey: suppliedDraftKey,
    promptHistory = [],
    onStop,
    queuedCount = 0,
    onQueueEditLatest,
    onQueueSendOldest,
    threadContextOptions,
    folderContextOptions,
    onOpenThreadContext,
    editingQueued,
    queuedEditUnavailable,
    onCancelQueueEdit,
    queueContent,
    title,
    onRename,
    onRetryMessage,
    onOpenParentChat,
    onForkMessage,
    onEditMessage,
    onSaveMessage,
    onMakeSegments,
    onImplementPlan,
    disabled = false,
    readOnly,
    onShare,
}: AskPanelProps) {
    const t = useTranslations("chat.askPanel");
    const tMessage = useTranslations("chat.message");
    const tc = useTranslations("common");
    const tMenu = useTranslations("chat.contextMenu");
    const tTranscript = useTranslations("chat.transcript");
    const draftKey = suppliedDraftKey ?? "new-chat";
    const { scrollRef, contentRef, following, currentIndex, onScroll, latest, navigate } =
        useChatTimeline(thread, draftKey, isSending);
    const [visibleCounts, setVisibleCounts] = useState<Record<string, number>>({});
    // Bumped by a turn's "asking over N sources" to open the composer's picker.
    const [scopeSignal, setScopeSignal] = useState(0);
    const visibleCount = visibleCounts[draftKey] ?? 100;
    // The sources this chat is already over: what earlier turns were asked
    // over. The composer keeps them in scope without chips for them.
    const carriedRefs = useMemo(
        () => [...new Set(thread.filter(m => m.role === "user").flatMap(m => m.refs ?? []))],
        [thread]
    );
    const setVisibleCount = useCallback(
        (value: number | ((previous: number) => number)) =>
            setVisibleCounts(previous => ({
                ...previous,
                [draftKey]: typeof value === "function" ? value(previous[draftKey] ?? 100) : value,
            })),
        [draftKey]
    );
    const previousLengths = useRef(new Map<string, number>());
    useLayoutEffect(() => {
        const previous = previousLengths.current.get(draftKey);
        previousLengths.current.set(draftKey, thread.length);
        if (previous !== undefined && previous > 0 && thread.length > previous)
            setVisibleCount(count => count + thread.length - previous);
    }, [draftKey, thread.length, setVisibleCount]);
    const firstVisible = Math.max(0, thread.length - visibleCount);
    const [pendingNavigate, setPendingNavigate] = useState<number | null>(null);
    const goToMessage = (index: number) => {
        if (index < firstVisible) {
            setVisibleCount(thread.length - index);
            setPendingNavigate(index);
        } else navigate(index);
    };
    useEffect(() => {
        if (pendingNavigate !== null && pendingNavigate >= firstVisible) {
            navigate(pendingNavigate);
            setPendingNavigate(null);
        }
    }, [pendingNavigate, firstVisible, navigate]);
    const [renaming, setRenaming] = useState(false);
    const [renameValue, setRenameValue] = useState("");
    useEffect(() => {
        setRenaming(false);
    }, [draftKey]);
    const rename = () => {
        const next = renameValue.trim();
        if (next && next !== title) onRename?.(next);
        setRenaming(false);
    };

    const isEmpty = thread.length === 0;

    // One seed channel for the composer: the shell's seed and the panel's own
    // quote / edit verbs both land here, latest wins.
    const [seed, setSeed] = useState<ComposerSeed | null>(null);
    const seedScope = useRef(suppliedDraftKey);
    seedScope.current = suppliedDraftKey;
    useEffect(() => {
        if (composerSeed && (!composerSeed.draftKey || composerSeed.draftKey === suppliedDraftKey))
            setSeed({ ...composerSeed, draftKey: suppliedDraftKey });
    }, [composerSeed, suppliedDraftKey]);
    /** Reading someone else's chat: there is no composer here to put text into. */
    const ownerId = readOnly?.ownerAuthUserId ?? null;
    const ownerLook = usePeople(ownerId ? [ownerId] : [])[ownerId ?? ""];
    const asker = useMemo(
        () =>
            ownerId
                ? {
                      name: ownerLook?.displayName ?? t("teammate"),
                      email: ownerLook?.email,
                      avatarUrl: ownerLook?.avatarUrl ?? null,
                  }
                : undefined,
        [ownerId, ownerLook, t]
    );
    // In a chat you continued from someone else's, their questions keep
    // their name ("Continue in a new chat" stamps `askedBy`).
    const carriedAskerIds = useMemo(
        () => [...new Set(thread.map(m => m.askedBy).filter((id): id is string => Boolean(id)))],
        [thread]
    );
    const carriedLooks = usePeople(carriedAskerIds);
    const askerFor = useCallback(
        (m: ThreadMessage) => {
            if (!m.askedBy) return asker;
            const look = carriedLooks[m.askedBy];
            return {
                name: look?.displayName ?? t("teammate"),
                email: look?.email,
                avatarUrl: look?.avatarUrl ?? null,
            };
        },
        [asker, carriedLooks, t]
    );
    const readOnlyRef = useRef(Boolean(readOnly));
    readOnlyRef.current = Boolean(readOnly);
    const noComposer = useCallback(() => {
        if (!readOnlyRef.current) return false;
        toast.info(t("readOnlyReply"));
        return true;
    }, [t]);
    const cite = useCallback(
        (text: string) => {
            if (noComposer()) return;
            setSeed({ text, mode: "append", nonce: Date.now(), draftKey: seedScope.current });
        },
        [noComposer]
    );
    const messageActions = useRef({
        onEditMessage,
        onRetryMessage,
        onForkMessage,
        onSaveMessage,
        onMakeSegments,
        onImplementPlan,
    });
    messageActions.current = {
        onEditMessage,
        onRetryMessage,
        onForkMessage,
        onSaveMessage,
        onMakeSegments,
        onImplementPlan,
    };
    const editMessage = useCallback(
        (index: number) => messageActions.current.onEditMessage?.(index),
        []
    );
    const retryMessage = useCallback(
        (index: number) => messageActions.current.onRetryMessage?.(index),
        []
    );
    const forkMessage = useCallback(
        (index: number) => messageActions.current.onForkMessage?.(index),
        []
    );
    const saveMessage = useCallback(
        (index: number) => messageActions.current.onSaveMessage?.(index),
        []
    );
    const makeSegments = useCallback(
        (index: number) => messageActions.current.onMakeSegments?.(index),
        []
    );
    const implementPlan = useCallback(
        (text: string) => messageActions.current.onImplementPlan?.(text),
        []
    );
    // The answer the chat ends on: its "Make segments" stays in view.
    const lastAnswerIndex = useMemo(() => {
        for (let i = thread.length - 1; i >= 0; i--) {
            if (thread[i]?.role === "assistant") return i;
        }
        return -1;
    }, [thread]);
    const planModes = useMemo(() => {
        let planning = false;
        return thread.map(msg => {
            if (msg.role === "user") planning = msg.send?.chatMode === "plan";
            return msg.role === "assistant" && planning && msg.status !== "error";
        });
    }, [thread]);
    const quoteThread = useRef(thread);
    quoteThread.current = thread;
    const quote = useCallback(
        (text: string) => {
            if (noComposer()) return;
            // A user turn is quoted as typed, an answer as plain text. Matching
            // both keeps the reply's link on "Source message": the "Quoted
            // context" marker is Ask AI's, and the server reads it as a passage.
            const index = quoteThread.current.findIndex(
                message => message.text === text || plainTextOfAnswer(message.text) === text
            );
            const anchor =
                index >= 0
                    ? `[Source message](#chat-message-${quoteThread.current[index]?.id ?? index})`
                    : "[Quoted context](#launchstack-quoted-context)";
            setSeed({
                text: `${quoteBlock(text)}${anchor}\n\n`,
                mode: "append",
                nonce: Date.now(),
                draftKey: seedScope.current,
            });
        },
        [noComposer]
    );
    const edit = useCallback(
        (text: string, passages?: ChatPassage[]) => {
            if (noComposer()) return;
            setSeed({
                text,
                mode: "replace",
                nonce: Date.now(),
                draftKey: seedScope.current,
                ...(passages?.length ? { passages } : {}),
            });
        },
        [noComposer]
    );

    const paneTarget = useContextTarget({
        kind: "chat",
        label: t("chatActions"),
        data: { thread, sources },
        items: () =>
            buildChatPaneMenuItems(
                {
                    isEmpty,
                    hasContext: selected.length > 0,
                    onNewChat,
                    onClearContext: () => setSelected([]),
                    onExportMarkdown: () =>
                        downloadTextFile(
                            transcriptFilename(thread),
                            transcriptMarkdown(thread, sources, transcriptLabels(tTranscript))
                        ),
                    onOpenPalette: openPalette,
                },
                tMenu
            ),
    });

    const [dismissedErrors, setDismissedErrors] = useState<Record<string, string>>({});
    const latestError = [...thread].reverse().find(message => message.status === "error");
    const errorIdentity = latestError
        ? `${latestError.id ?? thread.indexOf(latestError)}:${latestError.text}`
        : undefined;
    const showError = errorIdentity && dismissedErrors[draftKey] !== errorIdentity;
    const latestRole = thread.at(-1)?.role;
    const showTyping = isSending && latestRole === "user";

    // Your AI allowance: read on mount and again after each answer, so the
    // notice above the composer keeps up, and sending stops at the limit.
    const { allowance, refresh: refreshAllowance } = useAiAllowance();
    const wasSending = useRef(isSending);
    useEffect(() => {
        if (wasSending.current && !isSending) void refreshAllowance();
        wasSending.current = isSending;
    }, [isSending, refreshAllowance]);
    const allowanceBlocked = allowance?.blocked === true;
    // An admin may raise the limit meanwhile: look again on coming back to the tab.
    useEffect(() => {
        if (!allowanceBlocked) return;
        const onFocus = () => void refreshAllowance();
        window.addEventListener("focus", onFocus);
        return () => window.removeEventListener("focus", onFocus);
    }, [allowanceBlocked, refreshAllowance]);
    // At the limit no answer can run, so nothing offers to ask again.
    const canRetry = allowanceBlocked ? undefined : onRetryMessage;

    const titleText = title?.trim() ? title : isEmpty ? t("newConversation") : t("defaultTitle");
    const subText = isEmpty
        ? t("emptySubtitle")
        : isSending
          ? t("messageCountWorking", { count: thread.length })
          : t("messageCount", { count: thread.length });

    const handleSend = useCallback((send: ComposerSend) => sendMessage(send), [sendMessage]);

    // A starter question is a send with the question as its text. When the
    // starter is about specific documents they become the pinned sources —
    // visible in the composer, and the scope of any follow-up — otherwise
    // whatever the user already pinned stays in force.
    const switcher = useEmployerWorkspaceSwitcher();
    const startersRevisionKey = `${switcher?.name ?? "workspace"}:${sources.length}`;
    const handleAskStarter = useCallback(
        (starter: AskStarter, refs: string[]) => {
            if (refs.length > 0) setSelected(refs);
            void sendMessage({
                text: starter.question,
                refs: refs.length > 0 ? refs : selected,
                attachments: [],
                webSearch: true,
                thinking: true,
                agentKey,
            });
        },
        [selected, setSelected, sendMessage, agentKey]
    );

    return (
        <main
            {...paneTarget}
            style={{
                flex: 1,
                display: "flex",
                flexDirection: "column",
                height: "100%",
                overflow: "hidden",
                background: "var(--bg)",
            }}
        >
            <div style={workspaceMainHeaderBarStyle(leadingChromeInsetPx)}>
                {/* One line each, cut short rather than wrapped: the bar is a
                    fixed height so its rule meets the next column's, and a
                    wrapped subtitle ran out of the top of it. */}
                <div style={{ flex: 1, minWidth: 0 }}>
                    {renaming ? (
                        <input
                            autoFocus
                            aria-label={t("titleInput")}
                            value={renameValue}
                            maxLength={200}
                            onChange={e => setRenameValue(e.target.value)}
                            onBlur={rename}
                            onKeyDown={e => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    rename();
                                }
                                if (e.key === "Escape") {
                                    e.preventDefault();
                                    setRenaming(false);
                                }
                            }}
                            className="w-full rounded border border-[var(--line)] bg-[var(--bg)] px-2 py-1 text-sm"
                        />
                    ) : (
                        <div
                            className="flex min-w-0 items-center gap-1"
                            onDoubleClick={() => {
                                if (onRename) {
                                    setRenameValue(titleText);
                                    setRenaming(true);
                                }
                            }}
                        >
                            <span className="truncate text-[13px] font-semibold">{titleText}</span>
                            {onRename && (
                                <button
                                    type="button"
                                    aria-label={t("rename")}
                                    title={t("rename")}
                                    className="shrink-0 rounded p-1 text-[var(--ink-3)]"
                                    onClick={() => {
                                        setRenameValue(titleText);
                                        setRenaming(true);
                                    }}
                                >
                                    <Pencil size={11} />
                                </button>
                            )}
                        </div>
                    )}
                    <div className="text-ink-3 flex min-w-0 items-center gap-1 truncate text-[11px]">
                        {readOnly ? (
                            <>
                                <SharedByLine ownerAuthUserId={readOnly.ownerAuthUserId} />
                                <span className="shrink-0">· {subText}</span>
                                {(readOnly.hiddenCitations ?? 0) > 0 && (
                                    <span className="shrink-0" title={t("hiddenTitle")}>
                                        {t("hiddenCount", { count: readOnly.hiddenCitations ?? 0 })}
                                    </span>
                                )}
                            </>
                        ) : (
                            subText
                        )}
                    </div>
                </div>

                {onShare && (
                    <Button
                        variant="outline"
                        size="sm"
                        className="h-[30px] gap-1.5 px-2.5 text-xs"
                        title={t("shareTitle")}
                        onClick={onShare}
                        data-testid="chat-share"
                    >
                        <Users className="size-3.5" />
                        <span className="hidden sm:inline">{tc("actions.share")}</span>
                    </Button>
                )}
                {onOpenParentChat && (
                    <Button
                        variant="ghost"
                        size="sm"
                        aria-label={t("openOriginal")}
                        title={t("openOriginalTitle")}
                        onClick={onOpenParentChat}
                    >
                        <GitBranch size={14} />
                        <span className="hidden sm:inline">{t("originalChat")}</span>
                    </Button>
                )}
                <button
                    onClick={onNewChat}
                    title={t("newChat")}
                    disabled={isEmpty}
                    style={{
                        display: "flex",
                        alignItems: "center",
                        gap: 6,
                        padding: "5px 10px",
                        borderRadius: 7,
                        border: "1px solid var(--line)",
                        background: "var(--panel)",
                        fontSize: 12,
                        fontWeight: 500,
                        color: isEmpty ? "var(--ink-4)" : "var(--ink-2)",
                        cursor: isEmpty ? "not-allowed" : "pointer",
                        opacity: isEmpty ? 0.6 : 1,
                    }}
                    onMouseEnter={e => {
                        if (!isEmpty) {
                            e.currentTarget.style.borderColor = "var(--accent)";
                            e.currentTarget.style.color = "var(--accent)";
                        }
                    }}
                    onMouseLeave={e => {
                        e.currentTarget.style.borderColor = "var(--line)";
                        e.currentTarget.style.color = "var(--ink-2)";
                    }}
                >
                    <IconPlus size={12} />
                    {t("newChat")}
                </button>
            </div>

            {/* At the limit the notice above the composer already says it. */}
            {showError &&
                !(allowanceBlocked && latestError!.failureCode === "ai_allowance_reached") && (
                    <div
                        role="alert"
                        className="border-line bg-panel text-ink-2 flex flex-wrap items-center gap-2 border-b px-4 py-2 text-xs"
                    >
                        <span className="min-w-0 flex-1">{latestError!.text}</span>
                        {canRetry && latestError!.failureCode !== "ai_allowance_reached" && (
                            <Button
                                variant="ghost"
                                size="sm"
                                disabled={isSending}
                                onClick={() => canRetry(thread.indexOf(latestError!))}
                            >
                                {tc("actions.retry")}
                            </Button>
                        )}
                        <Button
                            variant="ghost"
                            size="icon"
                            className="size-7"
                            aria-label={t("dismissError")}
                            onClick={() =>
                                setDismissedErrors(previous => ({
                                    ...previous,
                                    [draftKey]: errorIdentity,
                                }))
                            }
                        >
                            <IconX size={14} />
                        </Button>
                    </div>
                )}
            <div
                ref={scrollRef}
                aria-label={t("messagesLabel")}
                tabIndex={0}
                onScroll={onScroll}
                onClickCapture={event => {
                    const link = (event.target as HTMLElement).closest<HTMLAnchorElement>(
                        'a[href^="#chat-message-"]'
                    );
                    const hash = link?.getAttribute("href");
                    const index = hash
                        ? thread.findIndex((message, i) => `#${messageAnchor(message, i)}` === hash)
                        : -1;
                    if (hash) {
                        event.preventDefault();
                        if (index >= 0) goToMessage(index);
                        else
                            toast.info(t("sourceUnavailable"), {
                                description: t("sourceUnavailableHint"),
                            });
                    }
                }}
                style={{
                    flex: isEmpty ? "0 1 auto" : 1,
                    overflowY: "auto",
                    paddingTop: 28,
                    paddingBottom: 20,
                    paddingLeft: CHAT_GUTTER_X_PX + leadingChromeInsetPx,
                    paddingRight: CHAT_GUTTER_X_PX,
                }}
            >
                <div ref={contentRef} style={{ maxWidth: CHAT_COLUMN_MAX_PX, margin: "0 auto" }}>
                    {isEmpty ? (
                        <EmptyState
                            onOpenAdd={onOpenAdd}
                            sources={sources}
                            startersRevisionKey={startersRevisionKey}
                            disabled={isSending}
                            onAsk={handleAskStarter}
                            onOpenProfile={() => onStudioNavigate(workspaceHref("company"))}
                            onOpenKnowledge={() =>
                                onStudioNavigate("/employer/documents?feature=knowledge")
                            }
                        />
                    ) : (
                        <>
                            {firstVisible > 0 && (
                                <button
                                    type="button"
                                    className="mb-5 w-full rounded-lg border border-[var(--line)] py-2 text-xs text-[var(--ink-3)]"
                                    onClick={() => setVisibleCount(n => n + 100)}
                                >
                                    {t("showEarlier", {
                                        count: Math.min(100, firstVisible),
                                        total: firstVisible,
                                    })}
                                </button>
                            )}
                            {thread.slice(firstVisible).map((m, visibleIndex) => {
                                const i = firstVisible + visibleIndex;
                                return (
                                    <Message
                                        key={m.id ?? i}
                                        msg={m}
                                        userProfile={userProfile}
                                        index={i}
                                        sources={sources}
                                        selected={selected}
                                        setSelected={setSelected}
                                        onOpenCitation={onOpenCitation}
                                        onOpenSource={onOpenSource}
                                        onChangeScope={
                                            readOnly ? undefined : () => setScopeSignal(n => n + 1)
                                        }
                                        onQuote={quote}
                                        onEdit={edit}
                                        onCite={cite}
                                        onEditMessage={onEditMessage ? editMessage : undefined}
                                        onRetryMessage={canRetry ? retryMessage : undefined}
                                        onForkMessage={onForkMessage ? forkMessage : undefined}
                                        onSaveMessage={onSaveMessage ? saveMessage : undefined}
                                        onMakeSegments={onMakeSegments ? makeSegments : undefined}
                                        latestAnswer={i === lastAnswerIndex}
                                        onImplementPlan={
                                            onImplementPlan ? implementPlan : undefined
                                        }
                                        isPlan={planModes[i]}
                                        active={isSending}
                                        agents={agents}
                                        readOnly={Boolean(readOnly)}
                                        asker={askerFor(m)}
                                    />
                                );
                            })}
                            {showTyping && <PendingTrace />}
                        </>
                    )}
                </div>
            </div>

            {!isEmpty && (
                <div className="flex items-center gap-2 border-t border-[var(--line)] px-4 py-1.5 text-[var(--ink-3)]">
                    <button
                        type="button"
                        aria-label={t("previousMessage")}
                        disabled={currentIndex <= 0}
                        className="rounded p-1 disabled:opacity-30"
                        onClick={() => {
                            const index = Math.max(0, currentIndex - 1);
                            goToMessage(index);
                        }}
                    >
                        <ChevronUp size={14} />
                    </button>
                    <nav
                        aria-label={t("minimap")}
                        className="flex min-w-0 flex-1 gap-1 overflow-x-auto"
                        onKeyDown={e => {
                            const keys = ["ArrowUp", "ArrowDown", "Home", "End"];
                            if (!keys.includes(e.key)) return;
                            e.preventDefault();
                            const index =
                                e.key === "Home"
                                    ? 0
                                    : e.key === "End"
                                      ? thread.length - 1
                                      : Math.min(
                                            thread.length - 1,
                                            Math.max(
                                                0,
                                                currentIndex + (e.key === "ArrowUp" ? -1 : 1)
                                            )
                                        );
                            goToMessage(index);
                        }}
                    >
                        {thread.map((msg, i) => (
                            <button
                                type="button"
                                key={msg.id ?? i}
                                aria-label={t("minimapItem", {
                                    number: i + 1,
                                    who:
                                        msg.role === "user"
                                            ? (askerFor(msg)?.name ?? tMessage("you"))
                                            : t("assistant"),
                                    text: msg.text.slice(0, 80),
                                })}
                                aria-current={i === currentIndex ? "true" : undefined}
                                title={msg.text.slice(0, 160)}
                                className="my-1 h-2 min-w-2 rounded-full focus-visible:outline"
                                style={{
                                    background:
                                        i === currentIndex
                                            ? "var(--accent)"
                                            : msg.role === "user"
                                              ? "var(--ink-3)"
                                              : "var(--line-2)",
                                }}
                                onClick={() => {
                                    goToMessage(i);
                                }}
                            />
                        ))}
                    </nav>
                    <button
                        type="button"
                        aria-label={t("nextMessage")}
                        disabled={currentIndex >= thread.length - 1}
                        className="rounded p-1 disabled:opacity-30"
                        onClick={() => goToMessage(Math.min(thread.length - 1, currentIndex + 1))}
                    >
                        <ChevronDown size={14} />
                    </button>
                    {!following && (
                        <button
                            type="button"
                            className="flex shrink-0 items-center gap-1 rounded bg-[var(--accent-soft)] px-2 py-1 text-xs text-[var(--accent)]"
                            onClick={latest}
                        >
                            <ArrowDown size={12} />
                            {t("jumpToLatest")}
                        </button>
                    )}
                </div>
            )}

            <div
                style={{
                    paddingTop: 12,
                    paddingBottom: 20,
                    paddingLeft: CHAT_GUTTER_X_PX + leadingChromeInsetPx,
                    paddingRight: CHAT_GUTTER_X_PX,
                    flexShrink: 0,
                }}
            >
                {readOnly ? (
                    <ReadOnlyBar onContinue={readOnly.onContinue} />
                ) : (
                    <>
                        <ChatAllowanceNotice
                            allowance={allowance}
                            onOpenDetails={() => onStudioNavigate("/employer/settings#account")}
                            className="mx-auto mb-2"
                            style={{ maxWidth: CHAT_COLUMN_MAX_PX }}
                        />
                        {queueContent && (
                            <div className="mx-auto mb-2" style={{ maxWidth: CHAT_COLUMN_MAX_PX }}>
                                {queueContent}
                            </div>
                        )}
                        <Composer
                            sources={sources}
                            selected={selected}
                            setSelected={setSelected}
                            carriedRefs={carriedRefs}
                            defaultEditorMode={composerEditor}
                            openSourcesSignal={scopeSignal}
                            onSend={handleSend}
                            disabled={disabled || allowanceBlocked}
                            draftKey={suppliedDraftKey}
                            promptHistory={promptHistory}
                            active={isSending}
                            onStop={onStop}
                            onNewChat={onNewChat}
                            queuedCount={queuedCount}
                            onQueueEditLatest={onQueueEditLatest}
                            onQueueSendOldest={onQueueSendOldest}
                            threadContextOptions={threadContextOptions}
                            folderContextOptions={folderContextOptions}
                            onOpenThreadContext={onOpenThreadContext}
                            editingQueued={editingQueued}
                            queuedEditUnavailable={queuedEditUnavailable}
                            onCancelQueueEdit={onCancelQueueEdit}
                            onOpenSource={onOpenSource}
                            onOpenPassage={
                                onOpenCitation
                                    ? passage => onOpenCitation(passageCitation(passage))
                                    : undefined
                            }
                            seed={seed?.draftKey === suppliedDraftKey ? seed : null}
                            agents={agents}
                            agentKey={agentKey}
                            onChangeAgent={onChangeAgent ?? (() => undefined)}
                        />
                        <div
                            style={{
                                maxWidth: CHAT_COLUMN_MAX_PX,
                                margin: "8px auto 0",
                                textAlign: "center",
                                fontSize: 11,
                                color: "var(--ink-3)",
                            }}
                        >
                            {agentKey && agents.find(a => a.id === agentKey)
                                ? t("answeringAs", {
                                      name: agents.find(a => a.id === agentKey)!.displayName,
                                  })
                                : selected.length
                                  ? t("footerSelected")
                                  : t("footerEmpty")}
                        </div>
                    </>
                )}
            </div>
        </main>
    );
}
