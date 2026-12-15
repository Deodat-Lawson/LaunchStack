"use client";

/**
 * Agents — the roster as a first-class app.
 *
 * One list, one agent at a time. Reading an agent means seeing what it is
 * (handle, role, when to use it), what it may use (tools, route, autonomy),
 * and — the part the settings card never had — *trying it*: a scratch chat
 * held with that agent over the workspace's sources, the same route the main
 * chat uses, so what you test is what you get. The definition-file tab is the
 * same agent as text, for review, export and import.
 *
 * In a pane narrower than 640px — a phone, or a slim split — the roster and
 * the agent take turns: the roster fills the pane, picking an agent opens it
 * full width, and "All agents" goes back.
 *
 * Everyone reads, tries and exports. Anyone who edits documents may change
 * what an agent says; adding, importing, duplicating, retiring and restoring
 * are the roster managers' (`lib/agents/roster-access.ts`). Buttons the API
 * would refuse are not drawn.
 */

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import {
    ArrowLeft,
    Bot,
    Copy,
    Download,
    FileText,
    MessageSquare,
    Play,
    Plus,
    RotateCcw,
    Search,
    SendHorizontal,
    Trash2,
    Upload,
    Users,
} from "lucide-react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { ConfirmDialog } from "~/components/ui/confirm-dialog";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "~/components/ui/tabs";
import { Textarea } from "~/components/ui/textarea";
import { DEFAULT_AGENT_AUTONOMY, effectiveAutonomy, isAgentAutonomy } from "~/lib/agents/autonomy";
import { agentFileName, serializeAgentFile } from "~/lib/agents/agent-file";
import {
    AGENT_TOOLS,
    agentAllows,
    coerceAgentDefinition,
    type AgentDefinition,
} from "~/lib/agents/definition";
import { useAgentCopy } from "~/lib/agents/i18n";
import { agentRosterAccess } from "~/lib/agents/roster-access";
import { starterAgent } from "~/lib/agents/starter-agents";
import { usePermissions } from "~/lib/use-permissions";
import { cn } from "~/lib/utils";

import type { AIChatResponse } from "../../hooks/useAIChat";
import { AgentAvatar } from "./AgentAvatar";
import { AgentEditor } from "./AgentEditor";
import { useAgents } from "./useMeetings";
import { type AgentPersonaRecord } from "./types";

export interface AgentsPaneProps {
    /** Picks the agent in the chat composer and switches to the chat tab. */
    onUseInChat?: (agentKey: string) => void;
    /** Opens the new-meeting dialog with this agent seated. */
    onStartMeeting?: (agentKey: string) => void;
    /** Selects an agent by handle — the palette's "Open X in Agents". */
    selectRequest?: { key: string; nonce: number } | null;
}

function toDefinition(persona: AgentPersonaRecord): AgentDefinition {
    return coerceAgentDefinition({
        key: persona.id,
        displayName: persona.displayName,
        role: persona.role,
        description: persona.description,
        systemPrompt: persona.systemPrompt,
        mode: persona.mode,
        tools: persona.tools,
        style: persona.style,
        route: persona.route,
        temperature: persona.temperature,
        maxTurnChars: persona.maxTurnChars,
        accent: persona.accent,
        avatarUrl: persona.avatarUrl,
        autonomy: persona.autonomy,
        nodeId: persona.nodeId,
    });
}

export function AgentsPane({ onUseInChat, onStartMeeting, selectRequest }: AgentsPaneProps) {
    const t = useTranslations("collab.agentsPane");
    const ts = useTranslations("collab.shared");
    const tc = useTranslations("common");
    const { data, loading, error, refresh } = useAgents({ includeArchived: true });
    const { can } = usePermissions();
    const access = agentRosterAccess(can);
    const [selectedId, setSelectedId] = useState<string | null>(null);
    /**
     * Whether a narrow pane shows the agent rather than the roster. Only a
     * deliberate pick opens it, so a phone lands on the list, not on whichever
     * agent the wide layout pre-selects.
     */
    const [detailOpen, setDetailOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [editing, setEditing] = useState<{
        persona: AgentPersonaRecord | null;
        seed?: Partial<AgentDefinition>;
    } | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    /** An imported file whose handle is taken, held until Replace or Cancel. */
    const [conflict, setConflict] = useState<{
        text: string;
        fileName: string;
        displayName: string;
    } | null>(null);
    const importInput = useRef<HTMLInputElement>(null);

    const personas = useMemo(() => data?.personas ?? [], [data]);
    const active = useMemo(() => personas.filter(p => !p.archived), [personas]);
    const retired = useMemo(() => personas.filter(p => p.archived), [personas]);
    const selected = personas.find(p => p.dbId === selectedId) ?? null;
    const defaultAutonomy = isAgentAutonomy(data?.defaults?.autonomy)
        ? data.defaults.autonomy
        : DEFAULT_AGENT_AUTONOMY;

    // Land on the first agent so the pane opens on something to read.
    useEffect(() => {
        if (!selectedId && active.length > 0) setSelectedId(active[0]!.dbId);
    }, [active, selectedId]);

    // A request from the palette wins over the landing choice, once per nonce.
    useEffect(() => {
        if (!selectRequest) return;
        const match = personas.find(p => p.id === selectRequest.key);
        if (match) {
            setSelectedId(match.dbId);
            setDetailOpen(true);
        }
    }, [selectRequest, personas]);

    const openAgent = (dbId: string) => {
        setSelectedId(dbId);
        setDetailOpen(true);
    };

    const filtered = useMemo(() => {
        const needle = query.trim().toLowerCase();
        if (!needle) return { active, retired };
        const match = (p: AgentPersonaRecord) =>
            [p.displayName, p.id, p.role, p.description].some(v =>
                v.toLowerCase().includes(needle)
            );
        return { active: active.filter(match), retired: retired.filter(match) };
    }, [query, active, retired]);

    const request = useCallback(
        async (path: string, init: RequestInit, done: string) => {
            const response = await fetch(path, init);
            const body = (await response.json().catch(() => ({}))) as {
                error?: string;
                persona?: AgentPersonaRecord;
            };
            if (!response.ok) {
                setNotice(body.error ?? t("failed"));
                return null;
            }
            setNotice(done);
            await refresh();
            return body.persona ?? null;
        },
        [refresh, t]
    );

    const retire = (persona: AgentPersonaRecord) =>
        request(
            `/api/collab/agents/${persona.dbId}`,
            { method: "DELETE" },
            t("retiredNotice", { name: persona.displayName })
        );
    const restore = (persona: AgentPersonaRecord) =>
        request(
            `/api/collab/agents/${persona.dbId}`,
            {
                method: "PATCH",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({}),
            },
            ""
        ).then(() =>
            // PATCH cannot unarchive; reset does for starters, and for a custom
            // agent we re-import its own file with replace, which un-retires it.
            persona.builtin
                ? request(
                      `/api/collab/agents/${persona.dbId}/reset`,
                      { method: "POST" },
                      t("backNotice", { name: persona.displayName })
                  )
                : request(
                      "/api/collab/agents/import",
                      {
                          method: "POST",
                          headers: { "Content-Type": "application/json" },
                          body: JSON.stringify({
                              file: serializeAgentFile(toDefinition(persona)),
                              replace: true,
                          }),
                      },
                      t("backNotice", { name: persona.displayName })
                  )
        );
    const reset = (persona: AgentPersonaRecord) =>
        request(
            `/api/collab/agents/${persona.dbId}/reset`,
            { method: "POST" },
            ts("restoredNotice", { name: persona.displayName })
        );

    const importFile = async (file: File) => {
        const text = await file.text();
        const response = await fetch("/api/collab/agents/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ file: text }),
        });
        const body = (await response.json().catch(() => ({}))) as {
            error?: string;
            persona?: AgentPersonaRecord;
            conflict?: { displayName: string };
        };
        if (response.status === 409 && body.conflict) {
            setConflict({ text, fileName: file.name, displayName: body.conflict.displayName });
            return;
        }
        if (!response.ok) {
            setNotice(body.error ?? t("importFailed"));
            return;
        }
        setNotice(
            t("importedNotice", {
                name: body.persona?.displayName ?? t("agentFallback"),
                file: file.name,
            })
        );
        await refresh();
        if (body.persona) openAgent(body.persona.dbId);
    };

    const replaceFromFile = async (text: string, fileName: string) => {
        const response = await fetch("/api/collab/agents/import", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ file: text, replace: true }),
        });
        const replaced = (await response.json().catch(() => ({}))) as {
            error?: string;
            persona?: AgentPersonaRecord;
        };
        if (!response.ok) {
            setNotice(replaced.error ?? t("importFailed"));
            return;
        }
        setNotice(
            t("replacedNotice", {
                name: replaced.persona?.displayName ?? t("agentFallback"),
                file: fileName,
            })
        );
        await refresh();
        if (replaced.persona) openAgent(replaced.persona.dbId);
    };

    const narrowDetail = detailOpen && selected !== null;
    // With no agents there is nothing to pick, so a narrow pane shows the
    // roster's header (its New agent button) above the empty state.
    const rosterEmpty = !loading && personas.length === 0;

    return (
        <div className="bg-surface @max-md:flex-col flex h-full min-h-0">
            <aside
                className={cn(
                    "border-line bg-panel @max-md:w-full @max-md:border-r-0 flex w-[280px] shrink-0 flex-col border-r",
                    narrowDetail && "@max-md:hidden",
                    rosterEmpty ? "@max-md:border-b" : "@max-md:min-h-0 @max-md:flex-1"
                )}
            >
                <div className="border-line flex items-center gap-2 border-b px-4 py-3">
                    <div className="min-w-0 flex-1">
                        <div className="mono text-ink-3 text-[10px] font-bold uppercase tracking-[0.1em]">
                            {t("heading")}
                        </div>
                        <div className="text-ink-2 mt-0.5 text-[12.5px]">
                            {t("rosterCount", { active: active.length, retired: retired.length })}
                        </div>
                    </div>
                    <input
                        ref={importInput}
                        type="file"
                        accept=".md,.markdown,text/markdown,text/plain"
                        className="hidden"
                        onChange={async event => {
                            const file = event.target.files?.[0];
                            if (file) await importFile(file);
                            event.target.value = "";
                        }}
                    />
                    {access.manageRoster && (
                        <>
                            <Button
                                variant="ghost"
                                size="icon"
                                className="size-7"
                                title={t("importFile")}
                                aria-label={t("importFile")}
                                onClick={() => importInput.current?.click()}
                            >
                                <Upload className="size-3.5" />
                            </Button>
                            <Button
                                size="icon"
                                className="size-7"
                                title={ts("newAgent")}
                                aria-label={ts("newAgent")}
                                onClick={() => setEditing({ persona: null })}
                            >
                                <Plus className="size-3.5" />
                            </Button>
                        </>
                    )}
                </div>
                <div className="px-3 pt-3">
                    <label className="border-line bg-panel-2 text-ink-3 flex items-center gap-2 rounded-lg border px-2.5 py-1.5">
                        <Search className="size-3.5" />
                        <input
                            value={query}
                            onChange={e => setQuery(e.target.value)}
                            placeholder={t("search")}
                            className="text-ink placeholder:text-ink-3 w-full bg-transparent text-[12.5px] outline-none"
                        />
                    </label>
                </div>
                <div className="min-h-0 flex-1 overflow-y-auto px-2 pb-4 pt-2">
                    {loading && personas.length === 0 && (
                        <div className="text-ink-3 px-2 py-3 text-[12.5px]">
                            {ts("loadingAgents")}
                        </div>
                    )}
                    {error && <div className="text-danger px-2 py-3 text-[12.5px]">{error}</div>}
                    {filtered.active.map(persona => (
                        <RosterRow
                            key={persona.dbId}
                            persona={persona}
                            active={persona.dbId === selectedId}
                            onClick={() => openAgent(persona.dbId)}
                        />
                    ))}
                    {filtered.retired.length > 0 && (
                        <>
                            <div className="mono text-ink-3 px-2 pb-1 pt-4 text-[9.5px] font-bold uppercase tracking-[0.1em]">
                                {t("retiredHeading")}
                            </div>
                            {filtered.retired.map(persona => (
                                <RosterRow
                                    key={persona.dbId}
                                    persona={persona}
                                    active={persona.dbId === selectedId}
                                    onClick={() => openAgent(persona.dbId)}
                                    muted
                                />
                            ))}
                        </>
                    )}
                </div>
            </aside>

            <main
                className={cn(
                    "flex min-h-0 min-w-0 flex-1 flex-col",
                    !narrowDetail && !rosterEmpty && "@max-md:hidden"
                )}
            >
                {selected && (
                    <div className="border-line bg-panel @max-md:flex hidden border-b px-2 py-1.5">
                        <Button
                            variant="ghost"
                            size="sm"
                            className="text-ink-2 gap-1.5"
                            onClick={() => setDetailOpen(false)}
                        >
                            <ArrowLeft className="size-4" />
                            {t("allAgents")}
                        </Button>
                    </div>
                )}
                {notice && (
                    <div className="bg-brand-soft text-brand-ink border-line flex items-center gap-3 border-b px-5 py-2 text-[12.5px]">
                        <span className="flex-1">{notice}</span>
                        <button
                            className="opacity-70 hover:opacity-100"
                            onClick={() => setNotice(null)}
                            aria-label={tc("actions.dismiss")}
                        >
                            ×
                        </button>
                    </div>
                )}
                {selected ? (
                    <AgentDetail
                        key={selected.dbId}
                        persona={selected}
                        defaultAutonomy={defaultAutonomy}
                        canImport={access.manageRoster}
                        onEdit={
                            access.editContent ? () => setEditing({ persona: selected }) : undefined
                        }
                        onDuplicate={
                            access.manageRoster
                                ? () =>
                                      setEditing({
                                          persona: null,
                                          seed: {
                                              ...toDefinition(selected),
                                              key: `${selected.id}-copy`,
                                              displayName: t("copyName", {
                                                  name: selected.displayName,
                                              }),
                                          },
                                      })
                                : undefined
                        }
                        onRetire={access.manageRoster ? () => void retire(selected) : undefined}
                        onRestore={access.manageRoster ? () => void restore(selected) : undefined}
                        onReset={
                            access.manageRoster && selected.builtin
                                ? () => void reset(selected)
                                : undefined
                        }
                        onUseInChat={onUseInChat ? () => onUseInChat(selected.id) : undefined}
                        onStartMeeting={
                            onStartMeeting ? () => onStartMeeting(selected.id) : undefined
                        }
                    />
                ) : (
                    <div className="text-ink-3 flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
                        <Bot className="size-8 opacity-50" />
                        <div className="text-ink text-[15px] font-medium">
                            {access.manageRoster ? t("emptyTitleManager") : t("emptyTitle")}
                        </div>
                        <p className="max-w-sm text-[12.5px] leading-relaxed">{t("emptyBody")}</p>
                    </div>
                )}
            </main>

            <AgentEditor
                open={editing !== null}
                persona={editing?.persona ?? null}
                seed={editing?.seed ?? null}
                contentOnly={!access.manageRoster}
                nodeIds={(data?.nodes ?? []).map(node => node.nodeId)}
                onClose={() => setEditing(null)}
                onSaved={async persona => {
                    setEditing(null);
                    setNotice(t("savedNotice", { name: persona.displayName }));
                    await refresh();
                    openAgent(persona.dbId);
                }}
            />
            <ConfirmDialog
                open={conflict !== null}
                onOpenChange={next => {
                    if (!next) setConflict(null);
                }}
                title={t("conflictTitle", {
                    name: conflict?.displayName ?? t("conflictFallback"),
                })}
                description={
                    conflict
                        ? t("conflictBody", { name: conflict.displayName, file: conflict.fileName })
                        : undefined
                }
                confirmLabel={tc("actions.replace")}
                onConfirm={() => {
                    const asked = conflict;
                    setConflict(null);
                    if (asked) void replaceFromFile(asked.text, asked.fileName);
                }}
            />
        </div>
    );
}

function RosterRow({
    persona,
    active,
    onClick,
    muted,
}: {
    persona: AgentPersonaRecord;
    active: boolean;
    onClick: () => void;
    muted?: boolean;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-current={active ? "true" : undefined}
            className={cn(
                "mb-0.5 flex w-full items-center gap-2.5 rounded-lg px-2 py-2 text-left transition-colors",
                active ? "bg-brand-soft text-brand-ink" : "text-ink-2 hover:bg-line-2",
                muted && "opacity-60"
            )}
        >
            <AgentAvatar agent={persona} size={28} />
            <span className="min-w-0 flex-1">
                <span className="flex items-baseline gap-1.5">
                    <span
                        className={cn(
                            "truncate text-[12.5px]",
                            active ? "font-semibold" : "font-medium"
                        )}
                    >
                        {persona.displayName}
                    </span>
                    <span
                        className={cn(
                            "mono truncate text-[10.5px]",
                            active ? "text-brand-ink/70" : "text-ink-3"
                        )}
                    >
                        @{persona.id}
                    </span>
                </span>
                <span
                    className={cn(
                        "block truncate text-[11px]",
                        active ? "text-brand-ink/80" : "text-ink-3"
                    )}
                >
                    {persona.role}
                </span>
            </span>
        </button>
    );
}

// ---------------------------------------------------------------------------
// Detail
// ---------------------------------------------------------------------------

function AgentDetail({
    persona,
    defaultAutonomy,
    canImport,
    onEdit,
    onDuplicate,
    onRetire,
    onRestore,
    onReset,
    onUseInChat,
    onStartMeeting,
}: {
    persona: AgentPersonaRecord;
    defaultAutonomy: ReturnType<typeof effectiveAutonomy>;
    /** Whether the definition-file tab may point at the import button. */
    canImport: boolean;
    /** Each action is passed only to someone the API would let do it. */
    onEdit?: () => void;
    onDuplicate?: () => void;
    onRetire?: () => void;
    onRestore?: () => void;
    onReset?: () => void;
    onUseInChat?: () => void;
    onStartMeeting?: () => void;
}) {
    const t = useTranslations("collab.agentsPane");
    const ts = useTranslations("collab.shared");
    const tc = useTranslations("common");
    const copy = useAgentCopy();
    const [tab, setTab] = useState("try");
    const definition = useMemo(() => toDefinition(persona), [persona]);
    const autonomy = effectiveAutonomy(persona.autonomy, defaultAutonomy);
    const starter = persona.builtin ? starterAgent(persona.id) : undefined;

    return (
        <div className="flex min-h-0 flex-1 flex-col">
            <header className="border-line bg-panel @max-md:px-4 @max-md:pt-4 border-b px-6 pb-4 pt-5">
                <div className="flex flex-wrap items-start gap-4">
                    <AgentAvatar agent={persona} size={56} />
                    <div className="@max-md:min-w-[180px] min-w-[260px] flex-1">
                        <div className="flex flex-wrap items-baseline gap-x-2">
                            <h1 className="display text-ink m-0 text-[24px] leading-tight">
                                {persona.displayName}
                            </h1>
                            <span className="mono text-ink-3 text-[12px]">@{persona.id}</span>
                            {persona.archived && <Badge variant="warn">{t("retiredBadge")}</Badge>}
                            {persona.builtin && (
                                <Badge variant="secondary">{t("starterBadge")}</Badge>
                            )}
                        </div>
                        <div className="text-ink-2 mt-0.5 text-[13.5px] font-medium">
                            {persona.role}
                        </div>
                        {persona.description && (
                            <p className="text-ink-3 m-0 mt-1.5 max-w-[640px] text-[13px] leading-relaxed">
                                {persona.description}
                            </p>
                        )}
                    </div>
                    <div className="ml-auto flex flex-wrap items-center justify-end gap-2">
                        {persona.archived ? (
                            onRestore && (
                                <Button variant="outline" size="sm" onClick={onRestore}>
                                    <RotateCcw className="size-3.5" /> {t("bringBack")}
                                </Button>
                            )
                        ) : (
                            <>
                                {onUseInChat && (
                                    <Button size="sm" onClick={onUseInChat}>
                                        <MessageSquare className="size-3.5" /> {t("useInChat")}
                                    </Button>
                                )}
                                {onStartMeeting && (
                                    <Button
                                        variant="outline"
                                        size="sm"
                                        onClick={onStartMeeting}
                                        title={t("putInMeetingTitle")}
                                    >
                                        <Users className="size-3.5" /> {t("putInMeeting")}
                                    </Button>
                                )}
                                {onEdit && (
                                    <Button variant="outline" size="sm" onClick={onEdit}>
                                        {tc("actions.edit")}
                                    </Button>
                                )}
                                {onDuplicate && (
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="size-8"
                                        title={tc("actions.duplicate")}
                                        aria-label={tc("actions.duplicate")}
                                        onClick={onDuplicate}
                                    >
                                        <Copy className="size-3.5" />
                                    </Button>
                                )}
                                {onReset && (
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="size-8"
                                        title={ts("restoreShipped")}
                                        aria-label={ts("restoreShipped")}
                                        onClick={onReset}
                                    >
                                        <RotateCcw className="size-3.5" />
                                    </Button>
                                )}
                                {onRetire && (
                                    <Button
                                        variant="ghost"
                                        size="icon"
                                        className="text-ink-3 hover:text-danger size-8"
                                        title={t("retire")}
                                        aria-label={t("retire")}
                                        onClick={onRetire}
                                    >
                                        <Trash2 className="size-3.5" />
                                    </Button>
                                )}
                            </>
                        )}
                    </div>
                </div>

                <div className="mt-4 flex flex-wrap items-center gap-1.5">
                    <Badge variant="info" title={copy.modeDescription(persona.mode)}>
                        {copy.modeLabel(persona.mode)}
                    </Badge>
                    <Badge
                        variant={autonomy === "full" ? "secondary" : "warn"}
                        title={copy.autonomyDescription(autonomy)}
                    >
                        {isAgentAutonomy(persona.autonomy)
                            ? copy.autonomyLabel(autonomy)
                            : ts("autonomyDefault", { level: copy.autonomyLabel(autonomy) })}
                    </Badge>
                    <Badge variant="secondary">
                        {persona.route
                            ? t("routeBadge", { route: persona.route })
                            : t("defaultRoute")}
                    </Badge>
                    {persona.style && (
                        <Badge variant="secondary">
                            {t("styleBadge", { style: persona.style })}
                        </Badge>
                    )}
                    {persona.temperature !== undefined && (
                        <Badge variant="outline">
                            {t("temperatureBadge", { value: persona.temperature })}
                        </Badge>
                    )}
                    {persona.nodeId && (
                        <Badge variant="outline">{t("nodeBadge", { node: persona.nodeId })}</Badge>
                    )}
                    <span className="text-ink-4 mx-1">·</span>
                    {AGENT_TOOLS.map(tool => {
                        const on = agentAllows(persona.tools, tool.id);
                        return (
                            <span
                                key={tool.id}
                                title={
                                    on
                                        ? copy.toolDescription(tool.id)
                                        : t("toolOffTitle", {
                                              description: copy.toolDescription(tool.id),
                                          })
                                }
                                className={cn(
                                    "inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[11px]",
                                    on
                                        ? "bg-success-soft text-success-ink"
                                        : "bg-line-2 text-ink-3 line-through"
                                )}
                            >
                                {copy.toolLabel(tool.id)}
                            </span>
                        );
                    })}
                    {persona.tools === null && (
                        <span className="text-ink-3 text-[11px]">{t("everyTool")}</span>
                    )}
                </div>
            </header>

            <Tabs value={tab} onValueChange={setTab} className="flex min-h-0 flex-1 flex-col">
                <div className="border-line bg-panel @max-md:px-4 border-b px-6 py-2">
                    <TabsList>
                        <TabsTrigger value="try">
                            <Play className="size-3.5" /> {t("tabTry")}
                        </TabsTrigger>
                        <TabsTrigger value="instructions">{t("tabInstructions")}</TabsTrigger>
                        <TabsTrigger value="file">
                            <FileText className="size-3.5" /> {t("tabFile")}
                        </TabsTrigger>
                    </TabsList>
                </div>
                <TabsContent value="try" className="min-h-0 flex-1">
                    <Playground persona={persona} />
                </TabsContent>
                <TabsContent
                    value="instructions"
                    className="@max-md:px-4 min-h-0 flex-1 overflow-y-auto px-6 py-5"
                >
                    <div className="text-ink-3 mb-2 text-[11.5px] uppercase tracking-[0.08em]">
                        {t("standingInstructions")}
                    </div>
                    <pre className="text-ink-2 border-line bg-panel m-0 max-w-[760px] whitespace-pre-wrap rounded-xl border px-5 py-4 font-sans text-[13.5px] leading-relaxed">
                        {persona.systemPrompt}
                    </pre>
                    {starter && (
                        <div className="border-line bg-panel-2 mt-5 max-w-[760px] rounded-xl border px-5 py-4">
                            <div className="mono text-ink-3 mb-1.5 text-[10px] font-bold uppercase tracking-[0.1em]">
                                {t("promptSource")}
                            </div>
                            <p className="text-ink-2 m-0 text-[13px] leading-relaxed">
                                {t.rich("takenFrom", {
                                    name: starter.source.name,
                                    file: starter.source.file,
                                    license: starter.source.license,
                                    adaptation: starter.source.adaptation,
                                    link: chunks => (
                                        <a
                                            href={starter.source.url}
                                            target="_blank"
                                            rel="noreferrer"
                                            className="text-brand-ink underline-offset-2 hover:underline"
                                        >
                                            {chunks}
                                        </a>
                                    ),
                                    mono: chunks => (
                                        <span className="mono text-[12px]">{chunks}</span>
                                    ),
                                })}
                            </p>
                        </div>
                    )}
                </TabsContent>
                <TabsContent
                    value="file"
                    className="@max-md:px-4 min-h-0 flex-1 overflow-y-auto px-6 py-5"
                >
                    <DefinitionFile
                        definition={definition}
                        personaDbId={persona.dbId}
                        canImport={canImport}
                    />
                </TabsContent>
            </Tabs>
        </div>
    );
}

function DefinitionFile({
    definition,
    personaDbId,
    canImport,
}: {
    definition: AgentDefinition;
    personaDbId: string;
    canImport: boolean;
}) {
    const t = useTranslations("collab.agentsPane");
    const tc = useTranslations("common");
    const text = useMemo(() => serializeAgentFile(definition), [definition]);
    const [copied, setCopied] = useState(false);
    return (
        <div className="max-w-[760px]">
            <div className="text-ink-3 mb-3 text-[12.5px] leading-relaxed">
                {t("fileIntro")}
                {canImport ? ` ${t("fileIntroImport")}` : ""}
            </div>
            <div className="border-line bg-panel overflow-hidden rounded-xl border">
                <div className="border-line flex items-center gap-2 border-b px-3 py-2">
                    <span className="mono text-ink-3 flex-1 text-[11px]">
                        {agentFileName(definition)}
                    </span>
                    <Button
                        variant="ghost"
                        size="sm"
                        onClick={async () => {
                            try {
                                await navigator.clipboard.writeText(text);
                                setCopied(true);
                                setTimeout(() => setCopied(false), 1500);
                            } catch {
                                /* clipboard refused — the download still works */
                            }
                        }}
                    >
                        <Copy className="size-3.5" />{" "}
                        {copied ? tc("actions.copied") : tc("actions.copy")}
                    </Button>
                    <Button variant="ghost" size="sm" asChild>
                        <a href={`/api/collab/agents/${personaDbId}/file?download=1`}>
                            <Download className="size-3.5" /> {tc("actions.download")}
                        </a>
                    </Button>
                </div>
                <pre className="mono text-ink-2 m-0 whitespace-pre-wrap px-4 py-3 text-[12px] leading-relaxed">
                    {text}
                </pre>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Playground — a scratch chat with one agent, through the real chat route
// ---------------------------------------------------------------------------

interface PlayTurn {
    role: "user" | "assistant";
    text: string;
    citations?: number;
    notes?: string[];
    error?: boolean;
}

function Playground({ persona }: { persona: AgentPersonaRecord }) {
    const t = useTranslations("collab.agentsPane");
    const ts = useTranslations("collab.shared");
    const te = useTranslations("collab.errors");
    const copy = useAgentCopy();
    const { companyId } = usePermissions();
    const [turns, setTurns] = useState<PlayTurn[]>([]);
    const [draft, setDraft] = useState("");
    const [busy, setBusy] = useState(false);
    const scroller = useRef<HTMLDivElement>(null);

    useEffect(() => {
        const el = scroller.current;
        if (el) el.scrollTop = el.scrollHeight;
    }, [turns, busy]);

    const send = async (text: string) => {
        const question = text.trim();
        if (!question || busy) return;
        setDraft("");
        const history = turns
            .slice(-6)
            .map(
                turn =>
                    `${turn.role === "user" ? "User" : persona.displayName}: ${turn.text.slice(0, 800)}`
            )
            .join("\n\n");
        setTurns(prev => [...prev, { role: "user", text: question }]);
        setBusy(true);
        try {
            const response = await fetch("/api/agents/documentQ&A/AIChat/query", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                    question,
                    searchScope: companyId ? "company" : "document",
                    companyId: companyId ?? undefined,
                    agentKey: persona.id,
                    conversationHistory: history || undefined,
                }),
            });
            const data = (await response.json().catch(() => ({}))) as AIChatResponse;
            if (!response.ok || !data.success) {
                setTurns(prev => [
                    ...prev,
                    {
                        role: "assistant",
                        text:
                            data.message ??
                            data.error ??
                            te("requestFailed", { status: response.status }),
                        error: true,
                    },
                ]);
                return;
            }
            setTurns(prev => [
                ...prev,
                {
                    role: "assistant",
                    text: data.summarizedAnswer ?? t("noAnswer"),
                    citations: data.references?.length ?? 0,
                    notes: data.agent?.notes,
                },
            ]);
        } catch (err) {
            setTurns(prev => [
                ...prev,
                {
                    role: "assistant",
                    text: err instanceof Error ? err.message : t("unreachable"),
                    error: true,
                },
            ]);
        } finally {
            setBusy(false);
        }
    };

    const suggestions = [
        t("suggestionAsk", { name: persona.displayName }),
        t("suggestionRisk"),
        t("suggestionPushBack"),
    ];

    return (
        <div className="flex h-full min-h-0 flex-col">
            <div ref={scroller} className="@max-md:px-4 min-h-0 flex-1 overflow-y-auto px-6 py-5">
                <div className="mx-auto max-w-[760px]">
                    {turns.length === 0 ? (
                        <div className="text-ink-3 flex flex-col gap-3 pt-6">
                            <div className="text-ink text-[14px] font-medium">
                                {t("tryTitle", { name: persona.displayName })}
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {suggestions.map(s => (
                                    <button
                                        key={s}
                                        type="button"
                                        onClick={() => void send(s)}
                                        className="border-line bg-panel text-ink-2 hover:border-brand rounded-full border px-3 py-1.5 text-left text-[12px] transition-colors"
                                    >
                                        {s}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : (
                        turns.map((turn, index) => (
                            <div key={index} className="mb-5">
                                <div className="mb-1.5 flex items-center gap-2">
                                    {turn.role === "user" ? (
                                        <span className="bg-ink text-panel inline-flex size-5 items-center justify-center rounded-full text-[9px] font-bold">
                                            {ts("you")}
                                        </span>
                                    ) : (
                                        <AgentAvatar agent={persona} size={20} />
                                    )}
                                    <span className="text-ink text-[12.5px] font-semibold">
                                        {turn.role === "user" ? ts("you") : persona.displayName}
                                    </span>
                                    {turn.citations !== undefined && turn.citations > 0 && (
                                        <span className="text-ink-3 text-[10.5px]">
                                            {t("passages", { count: turn.citations })}
                                        </span>
                                    )}
                                </div>
                                <div
                                    className={cn(
                                        "whitespace-pre-wrap text-[13.5px] leading-relaxed",
                                        turn.error ? "text-danger" : "text-ink-2"
                                    )}
                                >
                                    {turn.text}
                                </div>
                                {turn.notes && turn.notes.length > 0 && (
                                    <div className="text-ink-3 mt-1 text-[11px]">
                                        {t("policy", {
                                            notes: turn.notes
                                                .map(note => copy.turnNote(note))
                                                .join(t("noteSeparator")),
                                        })}
                                    </div>
                                )}
                            </div>
                        ))
                    )}
                    {busy && (
                        <div className="text-ink-3 flex items-center gap-2 text-[12px] italic">
                            <span className="bg-brand size-1.5 animate-pulse rounded-full" />
                            {t("thinking", { name: persona.displayName })}
                        </div>
                    )}
                </div>
            </div>
            <div className="border-line bg-panel @max-md:px-4 border-t px-6 py-3">
                <div className="border-line bg-panel-2 mx-auto flex max-w-[760px] items-end gap-2 rounded-xl border px-3 py-2">
                    <Textarea
                        value={draft}
                        onChange={e => setDraft(e.target.value)}
                        onKeyDown={e => {
                            if (e.key === "Enter" && !e.shiftKey) {
                                e.preventDefault();
                                void send(draft);
                            }
                        }}
                        rows={1}
                        placeholder={t("askPlaceholder", { name: persona.displayName })}
                        className="min-h-0 flex-1 resize-none border-0 bg-transparent p-0 text-[13.5px] shadow-none focus-visible:ring-0 dark:bg-transparent"
                    />
                    <Button
                        size="sm"
                        onClick={() => void send(draft)}
                        disabled={busy || !draft.trim()}
                    >
                        <SendHorizontal className="size-3.5" />
                    </Button>
                </div>
                <div className="text-ink-3 mx-auto mt-1.5 max-w-[760px] text-[11px]">
                    {t("footer")}
                </div>
            </div>
        </div>
    );
}
