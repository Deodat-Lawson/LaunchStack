"use client";

import React, {
    type ComponentType,
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
} from "react";
import { useFormatter, useTranslations } from "next-intl";
import { folderLeafName, isUnfiledFolder } from "~/lib/folders/path";
import { useRouter } from "next/navigation";
import {
    Check as IconCheck,
    Folder as IconFolder,
    Loader2,
    PenLine,
    X as IconX,
} from "lucide-react";
import { toast } from "sonner";
import { Button } from "~/components/ui/button";
import { Input } from "~/components/ui/input";
import { cn } from "~/lib/utils";
import { AddDestinationBar } from "./AddDestinationBar";
import { planFolderUpload, type AudienceSummary } from "./addDestination";
import { ADD_TABS, SOURCE_META, type AddSourceTab, type ItemAccessView } from "./types";
import {
    DriveFilesButton,
    DriveFolderButton,
    DriveFolderHint,
    DriveFolderLinkForm,
    drivePickShown,
} from "./DriveSource";
import { useDriveSource } from "./useDriveSource";
import { GmailConnectPanel } from "./GmailConnectPanel";
import { Microsoft365SourcePanel } from "./Microsoft365Source";
import { NotionConnectPanel } from "./NotionConnectPanel";
import { OutlookConnectPanel } from "./OutlookConnectPanel";
import { ObsidianImportPanel } from "./ObsidianImportPanel";
import { startFileUploads, startLinkTask } from "./processing/uploadTasks";
import { DOCUMENT_LIMITS } from "~/lib/constants";
import { detectSourceType } from "@launchstack/conversion/types";
import { ArtifactImportPanel } from "./ArtifactImportPanel";
import { GenerateDiagramForm } from "./GenerateDiagramForm";
import { IconGoogleDocs } from "~/components/icons/brand";
import { Label } from "~/components/ui/label";
import { createFile } from "./fileEditing";
// Metadata only: the Create panel posts a `templateId` and the Mindmap editor
// builds the document on open, so the shape library never enters this bundle.
import dynamic from "next/dynamic";

/**
 * Real miniatures of each template, so a person picks by recognising the
 * diagram rather than decoding an emoji. Loaded only when this tab opens: the
 * thumbnail builds the template, which drags the shape library and layout
 * engine along — see template-meta.ts on why the list itself stays light.
 */
const TemplateThumbnail = dynamic(
    () =>
        import("~/app/employer/documents/_mindmap/ui/TemplateThumbnail").then(
            m => m.TemplateThumbnail
        ),
    { ssr: false, loading: () => null }
);

// Only the Coding sessions tab needs it, and it is a list app of its own.
const SessionsBrowser = dynamic(
    () =>
        import("~/app/employer/agent-sessions/_sessions/ui/SessionsBrowser").then(
            m => m.SessionsBrowser
        ),
    { ssr: false, loading: () => null }
);

import { TEMPLATE_META } from "~/app/employer/documents/_mindmap/model/template-meta";
import type { IconProps } from "~/components/icons/types";

/**
 * AddSourceModal — tabbed create/upload/connect modal matching the Launstack
 * design handoff (`modal.jsx`). Sidebar lists Create + Upload + Connect tabs;
 * the right panel hosts the active tab. Above every tab's content sits the
 * destination bar (`AddDestinationBar`): the folder it goes to and who will
 * be able to open it, so neither is a surprise after the upload. Tabs that
 * always file in one place (Coding sessions, Gmail, Outlook) show that place;
 * connectors that add nothing to a folder show no bar.
 *
 * Backend integration is kept unchanged:
 *   - Files / Audio / Video: `/api/storage/upload` → `/api/uploadDocument`
 *   - Folder: same as above, fanned out across the picked files
 *   - Google Drive is not a tab: Files picks Drive files and Folder picks a
 *     Drive folder (DriveSource), posted to `/api/connectors/google-drive/
 *     items` with the destination folder; they land there and stay in sync.
 *     Managing what syncs is Settings → Integrations.
 *   - Paste: wraps the text in a `.md` File and runs the file path
 *   - URL: `/api/upload/website`
 *   - YouTube: `/api/upload/video-url`
 *   - Mindmap: `/api/mindmaps` → the workspace opens the new map's editor in
 *     place; it is a source from the moment it exists and citable once
 *     published.
 *   - File: written one of two ways. "Write it here" posts `/api/files`, which
 *     makes a Markdown file in the folder; the workspace opens it in the
 *     viewer's editor. "Write it in Google Docs" posts `/api/google-docs`,
 *     which creates a native Doc in the workspace's Drive and opens it in a
 *     new tab; the source exists here immediately and the Drive reconciler
 *     folds later edits back in. That option is shown only when
 *     `/api/connectors/google` reports the feature enabled.
 *   - Connectors: Slack/GitHub start the workspace OAuth flow at
 *     `/api/connectors/<provider>/oauth/start`. Notion uses the same route
 *     but the connection is the member's own; it has its own panel
 *     (NotionConnectPanel): the pages picked on Notion's consent screen sync
 *     into `Notion/<workspace>`, private to them. Gmail has its own panel
 *     (GmailConnectPanel): the connection is the member's own, started at
 *     `/api/connectors/google/oauth/start?provider=gmail`, and its mail lands
 *     in a folder only they can see. Outlook is the same, with its own
 *     panel (OutlookConnectPanel) and Microsoft's door,
 *     `/api/connectors/microsoft/oauth/start?provider=outlook`. Dropbox
 *     remains a coming-soon CTA.
 *   - Obsidian: ObsidianImportPanel reads a vault (folder or .zip) in the
 *     browser and posts its notes to `/api/connectors/obsidian/import`; they
 *     land in `Obsidian/<vault>`, private to the importer.
 */

export interface AddSourceModalProps {
    open: boolean;
    onClose: () => void;
    userId: string | null;
    /** Folder to pre-select as the destination (e.g. the rail's active folder). */
    defaultCategory: string;
    /** Folders the caller can add to — the destination picker's list. */
    folders: string[];
    folderIds?: Readonly<Record<string, number | null>>;
    /**
     * Every folder the caller can see, to tell an existing folder from one an
     * upload would create (a new top-level folder is private to its creator).
     * Defaults to `folders`.
     */
    knownFolders?: string[];
    /** The caller's access to each folder, keyed by normalized path — who will see what lands there. */
    folderAccess?: Readonly<Record<string, ItemAccessView>>;
    /** "Everyone at <name>" — until the folder's own answer arrives. */
    workspaceName?: string | null;
    /** Open the Share dialog for a folder; offered to people who manage it. */
    onShareFolder?: (path: string) => void;
    /** Bump after sharing changes so the destination bar reads the audience again. */
    accessVersion?: number;
    /** Called after any successful ingest so the workspace can refresh its list. */
    onUploaded: () => void;
    /**
     * Something was handed to the Processing queue — files whose bytes are
     * still going up, a link the server is fetching, a Drive, Gmail or
     * Obsidian import. The dialog closes; the workspace opens the Processing
     * tab, which shows each one's progress from here on. Not called for what
     * is made rather than added (a mindmap, a new file or Google Doc).
     */
    onQueued?: () => void;
    /** Create a folder; may resolve to the path it really got ("Name (2)"). */
    onCreateFolder?: (
        name: string
    ) => void | Promise<string | { path: string; categoryId: number | null } | null | void>;
    /**
     * Tab to open on. Set when the caller already knows what the user picked —
     * a connector's OAuth return reopens its own tab rather than dropping them
     * on Files first.
     */
    initialTab?: string;
    /** Prefill for the URL tab — "paste to create a source" with a link on the clipboard. */
    initialUrl?: string;
    /** Prefill for the Paste tab — the clipboard's text. */
    initialText?: string;
    /**
     * A mindmap was created. The workspace opens it in place; without a
     * handler the panel navigates to the workspace itself.
     */
    onMindmapCreated?: (mindmapId: number) => void;
    /**
     * A file was made to be written in LaunchStack's editor. The workspace
     * opens it with the editor showing; without a handler the dialog just
     * closes and the list refreshes.
     */
    onFileCreated?: (documentId: number) => void;
    /**
     * What the Coding sessions tab does with a session once it is a source:
     * refresh the library after an import, open one, or continue it in chat.
     * Without these the browser falls back to navigating.
     */
    sessions?: {
        onImported: () => Promise<void>;
        onOpenDocument: (documentId: number) => void;
        onContinue: (documentId: number) => void;
    };
}

/** Shape of GET /api/connectors/google — gates Create → File's Google Docs option. */
interface GoogleConnectionStatus {
    enabled: boolean;
    connected: boolean;
    accountEmail?: string | null;
    connectUrl?: string;
}

type ModalTranslator = ReturnType<typeof useTranslations<"sources.addSourceModal">>;

/** "512 B", "48 KB", "3.2 MB", "1.05 GB" — the number in the reader's format. */
function useFormatSize(): (bytes: number) => string {
    const t = useTranslations("sources.addSourceModal.size");
    const format = useFormatter();
    return useCallback(
        (bytes: number) => {
            const fixed = (value: number, digits: number) =>
                format.number(value, {
                    minimumFractionDigits: digits,
                    maximumFractionDigits: digits,
                });
            if (bytes < 1024) return t("bytes", { size: fixed(bytes, 0) });
            if (bytes < 1024 * 1024) return t("kb", { size: fixed(bytes / 1024, 0) });
            if (bytes < 1024 * 1024 * 1024) {
                return t("mb", { size: fixed(bytes / (1024 * 1024), 1) });
            }
            return t("gb", { size: fixed(bytes / (1024 * 1024 * 1024), 2) });
        },
        [t, format]
    );
}

function extOf(filename: string): string {
    const i = filename.lastIndexOf(".");
    return i >= 0 ? filename.slice(i + 1).toLowerCase() : "";
}

function extColor(ext: string): string {
    const map: Record<string, string> = {
        pdf: "oklch(0.55 0.17 25)",
        pptx: "oklch(0.6 0.15 40)",
        ppt: "oklch(0.6 0.15 40)",
        xlsx: "oklch(0.55 0.15 150)",
        xls: "oklch(0.55 0.15 150)",
        csv: "oklch(0.55 0.15 150)",
        docx: "oklch(0.55 0.14 250)",
        doc: "oklch(0.55 0.14 250)",
        md: "oklch(0.5 0.02 280)",
        txt: "oklch(0.5 0.02 280)",
    };
    return map[ext] ?? "var(--ink-3)";
}

// ---------------------------------------------------------------------------
// Modal shell
// ---------------------------------------------------------------------------

/** Tabs that add to the folder the person picks — the destination bar offers the picker. */
const PICKS_FOLDER = new Set([
    "mindmap",
    "file",
    "paste",
    "files",
    "folder",
    "audio",
    "video",
    "url",
    "youtube",
    "artifact",
    // OneDrive and SharePoint: what is picked lands in the chosen folder.
    "microsoft-365",
]);

/**
 * Tab ids that moved. Google Drive was a Connect tab; a link to it (a
 * bookmark, an old reconnect link) opens Files, where Drive is picked now.
 * Google Doc became File, which writes it here or in Google Docs.
 */
const TAB_ALIASES: Record<string, string> = { drive: "files", "google-doc": "file" };

function openingTab(initialTab: string | undefined): string {
    if (!initialTab) return "files";
    return Object.hasOwn(TAB_ALIASES, initialTab) ? TAB_ALIASES[initialTab]! : initialTab;
}

/** Connectors that file everything in one folder of their own. */
const FIXED_DESTINATIONS: Record<string, string> = {
    // The connector files every session here (AGENT_SESSIONS_CATEGORY).
    "agent-sessions": "Agent Sessions",
};

/**
 * Who sees what the fixed-destination connectors file, known by rule:
 * a Gmail or Outlook folder is per mailbox and its owner's alone (ADR-014); the Notion
 * sync files each connected workspace in `Notion/<workspace>` and an Obsidian
 * vault in `Obsidian/<vault>`, both created private to whoever added them.
 */
function fixedAudience(
    t: ModalTranslator,
    connector: "gmail" | "outlook" | "notion" | "obsidian"
): AudienceSummary {
    return {
        tone: "private",
        headline: t(`fixedAudience.${connector}.headline`),
        detail: t(`fixedAudience.${connector}.detail`),
    };
}

/** Each Add a source tab's key in `sources.addSourceModal.tabs`. */
const TAB_KEYS = {
    mindmap: "mindmap",
    file: "file",
    paste: "paste",
    files: "files",
    folder: "folder",
    audio: "audio",
    video: "video",
    url: "url",
    youtube: "youtube",
    artifact: "artifact",
    "microsoft-365": "microsoft365",
    gmail: "gmail",
    outlook: "outlook",
    notion: "notion",
    obsidian: "obsidian",
    slack: "slack",
    github: "github",
    "agent-sessions": "agentSessions",
    dropbox: "dropbox",
} as const;

/** Each tab group's key in `sources.addSourceModal.groups`. */
const GROUP_KEYS = { Create: "create", Upload: "upload", Connect: "connect" } as const;

function tabKey(tab: AddSourceTab): (typeof TAB_KEYS)[keyof typeof TAB_KEYS] | null {
    return Object.hasOwn(TAB_KEYS, tab.id) ? TAB_KEYS[tab.id as keyof typeof TAB_KEYS] : null;
}

/** A tab's name in the reader's language; its own label for a tab added since. */
function tabLabel(t: ModalTranslator, tab: AddSourceTab): string {
    const key = tabKey(tab);
    return key ? t(`tabs.${key}.label`) : tab.label;
}

function tabDesc(t: ModalTranslator, tab: AddSourceTab): string {
    const key = tabKey(tab);
    return key ? t(`tabs.${key}.desc`) : tab.desc;
}

function groupLabel(t: ModalTranslator, group: string): string {
    return Object.hasOwn(GROUP_KEYS, group)
        ? t(`groups.${GROUP_KEYS[group as keyof typeof GROUP_KEYS]}`)
        : group;
}

export function AddSourceModal({
    open,
    onClose,
    userId,
    defaultCategory,
    folders,
    knownFolders,
    folderIds,
    folderAccess = NO_ACCESS,
    workspaceName = null,
    onShareFolder,
    accessVersion = 0,
    onUploaded,
    onQueued,
    onCreateFolder,
    initialTab,
    initialUrl,
    initialText,
    onMindmapCreated,
    onFileCreated,
    sessions,
}: AddSourceModalProps) {
    const t = useTranslations("sources.addSourceModal");
    const tc = useTranslations("common");
    const [tab, setTab] = useState<string>(openingTab(initialTab));
    const [folder, setFolder] = useState<string>(defaultCategory || "Unfiled");
    const [folderIdentity, setFolderIdentity] = useState(() => ({
        expectedFolderId: folderIds?.[defaultCategory] ?? undefined,
        expectExistingFolder: !isUnfiledFolder(defaultCategory),
        expectedFolderPath: isUnfiledFolder(defaultCategory) ? undefined : defaultCategory,
    }));
    const createdIds = useRef(new Map<string, number>());
    const selectFolder = (path: string) => {
        const createdId = createdIds.current.get(path);
        createdIds.current.delete(path);
        setFolder(path);
        setFolderIdentity({
            expectedFolderId: createdId ?? folderIds?.[path] ?? undefined,
            expectExistingFolder: !isUnfiledFolder(path),
            expectedFolderPath: isUnfiledFolder(path) ? undefined : path,
        });
    };
    /** The Folder tab's new folder, made inside `folder`; null until one is picked. */
    const [folderChild, setFolderChild] = useState<string | null>(null);
    const [googleStatus, setGoogleStatus] = useState<GoogleConnectionStatus | null>(null);
    const shellRef = useRef<HTMLDivElement>(null);
    const selectionOpen = useRef(false);
    const folderIdsRef = useRef(folderIds);
    folderIdsRef.current = folderIds;
    const known = useMemo(() => knownFolders ?? folders, [knownFolders, folders]);
    useEffect(() => {
        if (!open) {
            selectionOpen.current = false;
            createdIds.current.clear();
            return;
        }
        if (selectionOpen.current) return;
        selectionOpen.current = true;
        const path = defaultCategory || "Unfiled";
        setFolder(path);
        setFolderIdentity({
            expectedFolderId: folderIdsRef.current?.[path] ?? undefined,
            expectExistingFolder: !isUnfiledFolder(path),
            expectedFolderPath: isUnfiledFolder(path) ? undefined : path,
        });
        setTab(openingTab(initialTab));
    }, [open, defaultCategory, initialTab]);

    useEffect(() => {
        if (!open) return;
        const onEsc = (e: KeyboardEvent) => {
            if (e.key !== "Escape" || e.defaultPrevented) return;
            // Escape in something layered over this dialog — the folder
            // picker, the Share dialog — closes that, not this.
            const focused = document.activeElement;
            if (focused && focused !== document.body && !shellRef.current?.contains(focused)) {
                return;
            }
            onClose();
        };
        window.addEventListener("keydown", onEsc);
        return () => window.removeEventListener("keydown", onEsc);
    }, [open, onClose]);

    // Drive-linked files are dark by default. Rather than show a permanently
    // greyed option on every deployment that has not enabled them, ask once
    // per opening and leave File's Google Docs option out until we know it is
    // available.
    useEffect(() => {
        if (!open) return;
        let cancelled = false;
        void (async () => {
            try {
                const res = await fetch("/api/connectors/google");
                if (!res.ok) return;
                const body = (await res.json()) as GoogleConnectionStatus;
                if (!cancelled) setGoogleStatus(body);
            } catch {
                // Leave it unknown; the tab stays hidden.
            }
        })();
        return () => {
            cancelled = true;
        };
    }, [open]);

    if (!open) return null;

    const groups = ADD_TABS;
    const allTabs: AddSourceTab[] = groups.flatMap(g => g.items);
    const active = allTabs.find(item => item.id === tab) ?? allTabs[0]!;

    /** Added: it is on its way in, and Knowledge’s In progress section follows it. */
    const handleUploaded = () => {
        onUploaded();
        onQueued?.();
        onClose();
    };
    /** Made, not added: a new Google Doc opens as a source, not as a queue entry. */
    const handleCreated = () => {
        onUploaded();
        onClose();
    };
    /** A file to write here: the workspace opens it in the editor. */
    const handleFileCreated = (documentId: number) => {
        if (onFileCreated) {
            onFileCreated(documentId);
            return;
        }
        onUploaded();
        onClose();
    };

    let panel: React.ReactNode = null;
    if (tab === "mindmap") {
        panel = <MindmapPanel folder={folder} onCreated={onMindmapCreated} />;
    } else if (tab === "file") {
        panel = (
            <FilePanel
                folder={folder}
                googleStatus={googleStatus}
                onFileCreated={handleFileCreated}
                onGoogleDocCreated={handleCreated}
            />
        );
    } else if (tab === "files") {
        panel = (
            <FilesPanel
                identity={folderIdentity}
                kind="files"
                userId={userId}
                category={folder}
                onUploaded={handleUploaded}
                onSynced={onUploaded}
            />
        );
    } else if (tab === "folder") {
        panel = (
            <FolderPanel
                userId={userId}
                destination={folder}
                identity={folderIdentity}
                onNameChange={setFolderChild}
                onUploaded={handleUploaded}
                onSynced={onUploaded}
            />
        );
    } else if (tab === "audio" || tab === "video") {
        panel = (
            <FilesPanel
                identity={folderIdentity}
                kind={tab}
                userId={userId}
                category={folder}
                onUploaded={handleUploaded}
            />
        );
    } else if (tab === "paste") {
        panel = (
            <PastePanel
                identity={folderIdentity}
                userId={userId}
                category={folder}
                onUploaded={handleUploaded}
                initialText={initialText}
            />
        );
    } else if (tab === "url") {
        panel = (
            <UrlPanel
                userId={userId}
                category={folder}
                onUploaded={handleUploaded}
                initialUrl={initialUrl}
            />
        );
    } else if (tab === "youtube") {
        panel = <YouTubePanel userId={userId} category={folder} onUploaded={handleUploaded} />;
    } else if (tab === "microsoft-365") {
        panel = (
            <Microsoft365SourcePanel
                destination={folder}
                onAdded={handleUploaded}
                onSynced={onUploaded}
            />
        );
    } else if (tab === "gmail") {
        panel = <GmailConnectPanel tab={active} onImported={handleUploaded} />;
    } else if (tab === "outlook") {
        panel = <OutlookConnectPanel tab={active} onImported={handleUploaded} />;
    } else if (tab === "notion") {
        panel = <NotionConnectPanel tab={active} />;
    } else if (tab === "obsidian") {
        panel = <ObsidianImportPanel onImported={handleUploaded} />;
    } else if (tab === "artifact") {
        panel = (
            <ArtifactImportPanel userId={userId} category={folder} onUploaded={handleUploaded} />
        );
    } else if (tab === "agent-sessions") {
        // The whole browser, here: import, rescan, open, continue in chat.
        // Opening or continuing one leaves this dialog for the workspace.
        panel = (
            <SessionsBrowser
                embedded
                onImported={sessions?.onImported}
                onOpenDocument={
                    sessions
                        ? id => {
                              onClose();
                              sessions.onOpenDocument(id);
                          }
                        : undefined
                }
                onContinue={
                    sessions
                        ? id => {
                              onClose();
                              sessions.onContinue(id);
                          }
                        : undefined
                }
            />
        );
    } else {
        panel = <ConnectPanel tab={active} />;
    }

    // Where it goes and who will see it, before anything is added. Slack,
    // GitHub and Dropbox add nothing to a folder here, so no bar.
    const barProps = {
        folders,
        knownFolders: known,
        folderAccess,
        workspaceName,
        selfAuthId: userId,
        onShareFolder,
        accessVersion,
    };
    let destination: React.ReactNode = null;
    if (PICKS_FOLDER.has(active.id)) {
        destination = (
            <AddDestinationBar
                mode="pick"
                value={folder}
                onChange={selectFolder}
                onCreate={
                    onCreateFolder
                        ? async path => {
                              const made = await onCreateFolder(path);
                              if (made && typeof made === "object") {
                                  const id = made.categoryId ?? folderIds?.[made.path];
                                  if (!id) return null;
                                  createdIds.current.set(made.path, id);
                                  return made.path;
                              }
                              return made;
                          }
                        : undefined
                }
                pendingChild={active.id === "folder" ? folderChild : null}
                audienceNote={active.id === "mindmap" ? t("mindmapAudienceNote") : undefined}
                {...barProps}
            />
        );
    } else if (FIXED_DESTINATIONS[active.id]) {
        destination = (
            <AddDestinationBar mode="fixed" value={FIXED_DESTINATIONS[active.id]!} {...barProps} />
        );
    } else if (active.id === "gmail") {
        destination = (
            <AddDestinationBar
                mode="fixed"
                value={t("fixedDestination.gmail")}
                fixedAudience={fixedAudience(t, "gmail")}
                {...barProps}
            />
        );
    } else if (active.id === "outlook") {
        destination = (
            <AddDestinationBar
                mode="fixed"
                value={t("fixedDestination.outlook")}
                fixedAudience={fixedAudience(t, "outlook")}
                {...barProps}
            />
        );
    } else if (active.id === "notion") {
        destination = (
            <AddDestinationBar
                mode="fixed"
                value={t("fixedDestination.notion")}
                fixedAudience={fixedAudience(t, "notion")}
                {...barProps}
            />
        );
    } else if (active.id === "obsidian") {
        destination = (
            <AddDestinationBar
                mode="fixed"
                value={t("fixedDestination.obsidian")}
                fixedAudience={fixedAudience(t, "obsidian")}
                {...barProps}
            />
        );
    }

    return (
        // Not the kit Dialog on purpose: Files and Folder open Google's Picker, an
        // iframe Google appends to <body>, and a Radix modal would make it
        // unclickable (pointer-events: none outside the content) and pull
        // focus back out of it.
        <div
            onClick={onClose}
            className="fixed inset-0 z-[100] flex items-center justify-center bg-[var(--scrim)] p-6 backdrop-blur-[6px] [animation:lsw-fadeIn_160ms_ease-out] max-sm:p-2"
        >
            <div
                ref={shellRef}
                role="dialog"
                aria-modal="true"
                aria-labelledby="add-source-title"
                aria-describedby="add-source-desc"
                onClick={e => e.stopPropagation()}
                className={cn(
                    "bg-panel flex max-h-[86vh] max-w-[92vw] overflow-hidden rounded-2xl shadow-[0_30px_80px_var(--scrim-shadow),0_0_0_1px_var(--line)] [animation:lsw-modalIn_180ms_ease-out] max-sm:max-w-full",
                    // The sessions browser is a list with filters, not a form;
                    // at the form width its rows truncated to nothing.
                    active.id === "agent-sessions" ? "w-[1040px]" : "w-[780px]"
                )}
                data-testid="add-source-dialog"
            >
                {/* Sidebar */}
                <nav
                    aria-label={t("waysToAdd")}
                    className="border-line bg-line-2 flex w-[220px] shrink-0 flex-col gap-4 overflow-y-auto border-r px-3 py-[18px] max-sm:w-[132px] max-sm:px-1.5"
                >
                    <h2 id="add-source-title" className="text-ink px-2 text-[15px] font-bold">
                        {t("title")}
                    </h2>
                    {groups.map(g => (
                        <div key={g.group}>
                            <div className="mono text-ink-3 px-2 pb-1.5 text-[10px] font-semibold uppercase tracking-[0.08em]">
                                {groupLabel(t, g.group)}
                            </div>
                            <div className="flex flex-col gap-px">
                                {g.items.map(item => {
                                    const isActive = active.id === item.id;
                                    const Icon = item.Icon;
                                    return (
                                        <button
                                            key={item.id}
                                            type="button"
                                            onClick={() => setTab(item.id)}
                                            aria-current={isActive ? "page" : undefined}
                                            className={cn(
                                                "flex items-center gap-2.5 rounded-[7px] px-2 py-[7px] text-left text-[13px]",
                                                isActive
                                                    ? "bg-brand-soft text-brand-ink font-semibold"
                                                    : "text-ink-2 hover:bg-panel font-medium"
                                            )}
                                        >
                                            <Icon size={14} />
                                            {tabLabel(t, item)}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    ))}
                </nav>
                {/* Panel */}
                <div className="flex min-w-0 flex-1 flex-col overflow-hidden px-[26px] py-[22px] max-sm:px-3 max-sm:py-4">
                    <div className="mb-3.5 flex items-start justify-between gap-3">
                        <div className="min-w-0">
                            <div className="text-ink text-lg font-bold">{tabLabel(t, active)}</div>
                            <p id="add-source-desc" className="text-ink-3 mt-0.5 text-[13px]">
                                {tabDesc(t, active)}
                            </p>
                        </div>
                        <Button
                            type="button"
                            variant="ghost"
                            size="icon"
                            onClick={onClose}
                            className="text-ink-3 size-8 shrink-0"
                            aria-label={tc("actions.close")}
                            title={tc("actions.close")}
                        >
                            <IconX size={16} />
                        </Button>
                    </div>
                    {destination && <div className="mb-4 shrink-0">{destination}</div>}
                    <div className="min-h-0 flex-1 overflow-y-auto">{panel}</div>
                </div>
            </div>
        </div>
    );
}

const NO_ACCESS: Readonly<Record<string, ItemAccessView>> = {};

// ---------------------------------------------------------------------------
// Create → Mindmap
// ---------------------------------------------------------------------------

/** `busy` while the AI is drawing rather than a template opening. */
const AI_BUSY = "\u0000ai";

/**
 * Creating a mindmap does not ingest anything: it makes the row and opens the
 * editor in place. Only the template id is posted — the editor owns the
 * template registry and builds the document on open, so a new template never
 * needs a server change.
 */
function MindmapPanel({
    folder,
    onCreated,
}: {
    folder: string;
    onCreated?: (mindmapId: number) => void;
}) {
    const t = useTranslations("sources.addSourceModal.mindmap");
    const tTemplates = useTranslations("mindmap.templates");
    const router = useRouter();
    const [busy, setBusy] = useState<string | null>(null);

    const create = async (templateId: string, title: string) => {
        setBusy(templateId);
        try {
            const res = await fetch("/api/mindmaps", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title, templateId, folder }),
            });
            if (!res.ok) {
                const body = (await res.json().catch(() => ({}))) as { error?: string };
                throw new Error(body.error ?? `HTTP ${res.status}`);
            }
            const body = (await res.json()) as { mindmap: { id: number } };
            if (onCreated) onCreated(body.mindmap.id);
            else router.push(`/employer/documents?source=m${body.mindmap.id}&edit=1`);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t("createFailed"));
            setBusy(null);
        }
    };

    return (
        <div>
            <GenerateDiagramForm
                folder={folder}
                disabled={busy !== null && busy !== AI_BUSY}
                onBusyChange={generating => setBusy(generating ? AI_BUSY : null)}
                onCreated={id => {
                    if (onCreated) onCreated(id);
                    else router.push(`/employer/documents?source=m${id}&edit=1`);
                }}
            />
            <p style={{ fontSize: 13, color: "var(--ink-3)", marginBottom: 14, lineHeight: 1.55 }}>
                {t("intro")}
            </p>

            <div
                style={{
                    display: "grid",
                    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
                    gap: 8,
                }}
            >
                {TEMPLATE_META.map(template => {
                    const isBusy = busy === template.id;
                    return (
                        <button
                            key={template.id}
                            disabled={busy !== null}
                            onClick={() => {
                                void create(
                                    template.id,
                                    template.id === "blank"
                                        ? t("untitled")
                                        : tTemplates(`${template.id}.name`)
                                );
                            }}
                            style={{
                                display: "flex",
                                alignItems: "flex-start",
                                gap: 10,
                                padding: "10px 12px",
                                borderRadius: 10,
                                border: "1px solid var(--line)",
                                background: isBusy ? "var(--accent-soft)" : "var(--panel)",
                                textAlign: "left",
                                cursor: busy !== null ? "wait" : "pointer",
                                opacity: busy !== null && !isBusy ? 0.55 : 1,
                            }}
                        >
                            <span
                                aria-hidden
                                style={{
                                    width: 64,
                                    height: 44,
                                    flex: "none",
                                    borderRadius: 6,
                                    overflow: "hidden",
                                    border: "1px solid var(--line)",
                                    background: "var(--panel-2)",
                                }}
                            >
                                <TemplateThumbnail templateId={template.id} />
                            </span>
                            <span style={{ minWidth: 0 }}>
                                <span
                                    style={{
                                        display: "block",
                                        fontSize: 13,
                                        fontWeight: 600,
                                        color: "var(--ink)",
                                    }}
                                >
                                    {tTemplates(`${template.id}.name`)}
                                </span>
                                <span
                                    style={{
                                        display: "block",
                                        fontSize: 11.5,
                                        color: "var(--ink-3)",
                                        lineHeight: 1.4,
                                    }}
                                >
                                    {isBusy
                                        ? t("openingEditor")
                                        : tTemplates(`${template.id}.description`)}
                                </span>
                            </span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Create → File
// ---------------------------------------------------------------------------

/**
 * A file to write, two ways. "Write it here" makes a Markdown file in the
 * folder and hands it to the workspace, which opens it in the viewer's editor
 * — the source exists, and becomes citable, from the start. "Write it in
 * Google Docs" makes a native Doc in the workspace's Drive and opens it in a
 * new tab; the Drive reconciler folds later edits back in as new versions, so
 * we stay put rather than navigating away. That option needs the deployment to
 * have Drive-linked files on, and a Google account connected for the
 * workspace — without one it offers the connection instead.
 */
function FilePanel({
    folder,
    googleStatus,
    onFileCreated,
    onGoogleDocCreated,
}: {
    folder: string;
    googleStatus: GoogleConnectionStatus | null;
    onFileCreated: (documentId: number) => void;
    onGoogleDocCreated: () => void;
}) {
    const t = useTranslations("sources.addSourceModal.file");
    const [title, setTitle] = useState("");
    const [busy, setBusy] = useState<null | "here" | "google">(null);
    const google = googleStatus?.enabled ? googleStatus : null;

    const writeHere = async () => {
        if (busy) return;
        setBusy("here");
        try {
            const made = await createFile(
                { title: title.trim() || undefined, folder },
                t("here.createFailed")
            );
            onFileCreated(made.documentId);
        } catch (err) {
            toast.error(err instanceof Error ? err.message : t("here.createFailed"));
            setBusy(null);
        }
    };

    const writeInGoogleDocs = async () => {
        if (busy || !google) return;
        if (!google.connected) {
            window.location.href = google.connectUrl ?? "/api/connectors/google/oauth/start";
            return;
        }
        // Open the tab synchronously so popup blockers allow it, then point it.
        const newTab = window.open("", "_blank");
        setBusy("google");
        try {
            const res = await fetch("/api/google-docs", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ title: title.trim() || undefined, folder }),
            });
            const body = (await res.json()) as { url?: string | null; message?: string };
            if (!res.ok) throw new Error(body.message ?? `HTTP ${res.status}`);
            if (body.url && newTab) newTab.location.href = body.url;
            else newTab?.close();
            toast.success(t("google.created"));
            onGoogleDocCreated();
        } catch (err) {
            newTab?.close();
            toast.error(err instanceof Error ? err.message : t("google.createFailed"));
            setBusy(null);
        }
    };

    return (
        <div className="flex flex-col gap-3">
            <p className="text-ink-3 text-[13px] leading-relaxed">{t("intro")}</p>

            <div className="flex flex-col gap-1.5">
                <Label htmlFor="add-file-title" className="text-ink-2 text-xs font-semibold">
                    {t("titleLabel")}
                </Label>
                <Input
                    id="add-file-title"
                    value={title}
                    onChange={e => setTitle(e.target.value)}
                    placeholder={t("untitled")}
                    maxLength={200}
                    disabled={busy !== null}
                    onKeyDown={e => {
                        if (e.key === "Enter") void writeHere();
                    }}
                    className="text-[13px]"
                />
            </div>

            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <FileOption
                    icon={<PenLine className="text-brand-ink size-[18px]" />}
                    title={t("here.title")}
                    desc={busy === "here" ? t("here.creating") : t("here.desc")}
                    busy={busy === "here"}
                    disabled={busy !== null}
                    onClick={() => void writeHere()}
                    testId="add-file-here"
                />
                {google && (
                    <FileOption
                        icon={<IconGoogleDocs size={18} />}
                        title={t("google.title")}
                        desc={
                            busy === "google"
                                ? t("google.creating")
                                : !google.connected
                                  ? t.rich("google.connectDesc", {
                                        b: chunks => (
                                            <strong className="text-ink-2">{chunks}</strong>
                                        ),
                                    })
                                  : google.accountEmail
                                    ? t("google.descAs", { email: google.accountEmail })
                                    : t("google.desc")
                        }
                        busy={busy === "google"}
                        disabled={busy !== null}
                        onClick={() => void writeInGoogleDocs()}
                        footer={
                            !google.connected ? (
                                <span className="text-brand-ink mt-1.5 block text-xs font-semibold">
                                    {t("google.connectGoogle")}
                                </span>
                            ) : null
                        }
                        testId="add-file-google"
                    />
                )}
            </div>
        </div>
    );
}

function FileOption({
    icon,
    title,
    desc,
    busy,
    disabled,
    onClick,
    footer,
    testId,
}: {
    icon: React.ReactNode;
    title: string;
    desc: React.ReactNode;
    busy: boolean;
    disabled: boolean;
    onClick: () => void;
    footer?: React.ReactNode;
    testId: string;
}) {
    return (
        <Button
            type="button"
            variant="outline"
            disabled={disabled}
            onClick={onClick}
            data-testid={testId}
            aria-busy={busy || undefined}
            className={cn(
                // A card, not a pill: two lines of text that wrap, aligned left.
                // min-w-0 lets the card shrink to its grid column instead of
                // spilling out of it when the Google account's address is long.
                "border-line h-auto min-w-0 items-start justify-start gap-3 whitespace-normal rounded-[10px] p-3 text-left font-normal",
                "hover:border-brand hover:bg-brand-soft/40",
                busy ? "bg-brand-soft cursor-wait disabled:opacity-100" : "bg-panel",
                disabled && !busy && "opacity-60"
            )}
        >
            <span className="bg-panel-2 flex size-8 shrink-0 items-center justify-center rounded-lg">
                {busy ? <Loader2 className="text-brand-ink size-4 animate-spin" /> : icon}
            </span>
            <span className="min-w-0">
                <span className="text-ink block text-[13px] font-semibold">{title}</span>
                <span className="text-ink-3 block text-[11.5px] leading-snug [overflow-wrap:anywhere]">
                    {desc}
                </span>
                {footer}
            </span>
        </Button>
    );
}

// ---------------------------------------------------------------------------
// Files / Audio / Video panel
// ---------------------------------------------------------------------------

interface FolderIdentity {
    expectedFolderId?: number;
    expectExistingFolder?: boolean;
    expectedFolderPath?: string;
}

interface FilesPanelProps {
    identity?: FolderIdentity;
    kind: "files" | "audio" | "video";
    userId: string | null;
    category: string;
    onUploaded: () => void;
    /** Files from Google Drive land seconds after the dialog closes: refresh the list then. */
    onSynced?: () => void;
}

/** The server's per-file cap (upload-local), checked before the bytes leave. */
const MAX_UPLOAD_BYTES = DOCUMENT_LIMITS.MAX_FILE_SIZE_MB * 1024 * 1024;

const FILE_ACCEPT: Record<FilesPanelProps["kind"], string> = {
    files: "",
    // The formats ingestion transcribes (shouldTranscribeFile) — don't let the
    // picker offer ones that fail.
    audio: "audio/mpeg,audio/mp4,audio/x-m4a,audio/wav,audio/aac,audio/flac,audio/ogg,.mp3,.m4a,.wav,.aac,.flac,.ogg",
    // Ingestion only accepts MP4 — don't let the picker offer formats that fail.
    video: "video/mp4,.mp4",
};

/** Each kind's icon; its words are `sources.addSourceModal.files.<kind>`. */
const KIND_ICON: Record<FilesPanelProps["kind"], ComponentType<IconProps>> = {
    files: SOURCE_META.doc.Icon,
    audio: SOURCE_META.audio.Icon,
    video: SOURCE_META.video.Icon,
};

/**
 * "Browse files", and beside it Google Drive (DriveSource): picked Drive
 * files go to the same folder and stay in sync. Its own component so the
 * Drive status is only asked for on the Files tab.
 */
function BrowseOrDrive({
    busy,
    onBrowse,
    destination,
    onDriveAdded,
    onDriveSynced,
}: {
    busy: boolean;
    onBrowse: () => void;
    destination: string;
    onDriveAdded: () => void;
    onDriveSynced?: () => void;
}) {
    const t = useTranslations("sources.addSourceModal");
    const td = useTranslations("sources.driveSource");
    const drive = useDriveSource({ onSynced: onDriveSynced });
    return (
        <>
            <div className="flex flex-wrap items-center justify-center gap-2">
                <Button type="button" onClick={onBrowse} disabled={busy}>
                    {t("files.files.browse")}
                </Button>
                <DriveFilesButton drive={drive} destination={destination} onAdded={onDriveAdded} />
            </div>
            {drivePickShown(drive.state) && (
                <p className="text-ink-3 mt-3 text-xs">{td("filesSync")}</p>
            )}
        </>
    );
}

function FilesPanel({ identity, kind, userId, category, onUploaded, onSynced }: FilesPanelProps) {
    const t = useTranslations("sources.addSourceModal");
    const tc = useTranslations("common");
    const formatSize = useFormatSize();
    const max = DOCUMENT_LIMITS.MAX_FILE_SIZE_MB;
    const [dragging, setDragging] = useState(false);
    const [staged, setStaged] = useState<File[]>([]);
    const inputRef = useRef<HTMLInputElement>(null);
    const IconEl = KIND_ICON[kind];

    const addFiles = (incoming: FileList | File[] | null) => {
        if (!incoming) return;
        const arr = Array.from(incoming);
        if (arr.length === 0) return;
        // The server refuses anything over the limit only after the whole body
        // has crossed the network; say so before the wait, not after it.
        const tooBig = arr.filter(f => f.size > MAX_UPLOAD_BYTES);
        if (tooBig.length > 0) {
            toast.error(
                tooBig.length === 1
                    ? t("tooBigOne", { name: tooBig[0]!.name, max })
                    : t("tooBigMany", { count: tooBig.length, max }),
                {
                    description:
                        tooBig.length === 1
                            ? t("tooBigOneDetail", { size: formatSize(tooBig[0]!.size) })
                            : tooBig
                                  .map(f =>
                                      t("tooBigItem", { name: f.name, size: formatSize(f.size) })
                                  )
                                  .join(" · "),
                }
            );
        }
        const ok = arr.filter(f => f.size <= MAX_UPLOAD_BYTES);
        if (ok.length > 0) setStaged(prev => [...prev, ...ok]);
    };

    const removeStaged = (i: number) => setStaged(prev => prev.filter((_, idx) => idx !== i));

    // The bytes go up after the dialog has closed: Knowledge’s In progress section shows
    // each file's upload, then its processing, stage by stage.
    const submit = () => {
        if (!userId) {
            toast.error(t("signInUpload"));
            return;
        }
        if (staged.length === 0) return;
        startFileUploads(staged.map(file => ({ file, category, ...identity })));
        setStaged([]);
        onUploaded();
    };

    const hasRecording = staged.some(
        file => detectSourceType(file.type || undefined, file.name) === "audio"
    );

    return (
        <div>
            <div
                onDragOver={e => {
                    e.preventDefault();
                    setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={e => {
                    e.preventDefault();
                    setDragging(false);
                    addFiles(e.dataTransfer.files);
                }}
                style={{
                    border: `1.5px dashed ${dragging ? "var(--accent)" : "var(--line)"}`,
                    background: dragging ? "var(--accent-soft)" : "var(--line-2)",
                    borderRadius: 12,
                    padding: "40px 24px",
                    textAlign: "center",
                    transition: "all 140ms",
                }}
            >
                <div
                    style={{
                        width: 44,
                        height: 44,
                        borderRadius: 12,
                        background: "var(--panel)",
                        border: "1px solid var(--line)",
                        display: "inline-flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color: "var(--accent)",
                        marginBottom: 12,
                    }}
                >
                    <IconEl size={20} />
                </div>
                <div style={{ fontSize: 15, fontWeight: 600, marginBottom: 4 }}>
                    {t(`files.${kind}.title`)}
                </div>
                <div style={{ fontSize: 13, color: "var(--ink-3)", marginBottom: 16 }}>
                    {t(`files.${kind}.hint`, { max })}
                </div>
                {kind === "files" ? (
                    <BrowseOrDrive
                        busy={false}
                        onBrowse={() => inputRef.current?.click()}
                        destination={category}
                        onDriveAdded={onUploaded}
                        onDriveSynced={onSynced}
                    />
                ) : (
                    <Button type="button" onClick={() => inputRef.current?.click()}>
                        {t(`files.${kind}.browse`)}
                    </Button>
                )}
                <input
                    ref={inputRef}
                    type="file"
                    multiple
                    accept={FILE_ACCEPT[kind] || undefined}
                    style={{ display: "none" }}
                    onChange={e => addFiles(e.target.files)}
                />
            </div>

            {staged.length > 0 && (
                <div style={{ marginTop: 16 }}>
                    <div
                        style={{
                            border: "1px solid var(--line)",
                            borderRadius: 8,
                            background: "var(--panel)",
                            overflow: "hidden",
                        }}
                    >
                        {staged.map((f, i) => {
                            const ext = extOf(f.name);
                            return (
                                <div
                                    key={`${f.name}-${i}`}
                                    style={{
                                        display: "flex",
                                        alignItems: "center",
                                        gap: 10,
                                        padding: "7px 12px",
                                        borderBottom:
                                            i < staged.length - 1
                                                ? "1px solid var(--line)"
                                                : "none",
                                    }}
                                >
                                    <div
                                        className="mono"
                                        style={{
                                            width: 40,
                                            padding: "1px 5px",
                                            borderRadius: 3,
                                            fontSize: 9,
                                            fontWeight: 700,
                                            textTransform: "uppercase",
                                            color: extColor(ext),
                                            background: `color-mix(in oklch, ${extColor(ext)} 12%, transparent)`,
                                            textAlign: "center",
                                            flexShrink: 0,
                                        }}
                                    >
                                        {ext || t("fileBadge")}
                                    </div>
                                    <div
                                        style={{
                                            flex: 1,
                                            fontSize: 13,
                                            whiteSpace: "nowrap",
                                            overflow: "hidden",
                                            textOverflow: "ellipsis",
                                        }}
                                    >
                                        {f.name}
                                    </div>
                                    <div
                                        className="mono"
                                        style={{ fontSize: 11, color: "var(--ink-3)" }}
                                    >
                                        {formatSize(f.size)}
                                    </div>
                                    <button
                                        onClick={() => removeStaged(i)}
                                        title={tc("actions.remove")}
                                        style={{
                                            color: "var(--ink-3)",
                                            padding: 4,
                                            display: "flex",
                                            alignItems: "center",
                                        }}
                                    >
                                        <IconX size={12} />
                                    </button>
                                </div>
                            );
                        })}
                    </div>
                    <div className="mt-3 flex items-center justify-between gap-3">
                        <div className="text-ink-3 min-w-0 flex-1 text-[11px]" aria-live="polite">
                            {t("readyToUpload", { count: staged.length })}
                            {" — "}
                            {hasRecording
                                ? t("handoff.followAlongRecording")
                                : t("handoff.followAlong")}
                        </div>
                        <Button
                            className="shrink-0"
                            onClick={submit}
                            disabled={staged.length === 0}
                        >
                            {isUnfiledFolder(category)
                                ? t("uploadButton", { count: staged.length })
                                : t("uploadButtonTo", {
                                      count: staged.length,
                                      folder: folderLeafName(category),
                                  })}
                        </Button>
                    </div>
                </div>
            )}
        </div>
    );
}

// ---------------------------------------------------------------------------
// Folder panel
// ---------------------------------------------------------------------------

interface FolderPanelProps {
    identity?: FolderIdentity;
    userId: string | null;
    /** Where the picked folder goes: it is created inside this one (or at the top for Unfiled). */
    destination: string;
    /** The new folder's name as it stands, or null — the destination bar shows it after `destination`. */
    onNameChange: (name: string | null) => void;
    onUploaded: () => void;
    /** A Drive folder lands seconds after the dialog closes: refresh the list then. */
    onSynced?: () => void;
}

interface PickedFolder {
    /** Best-effort root name extracted from webkitRelativePath. */
    rootName: string;
    files: File[];
}

/** "Q3 data/raw/a.csv" for a picked folder's file; the bare name for anything else. */
function relativePathOf(file: File): string {
    return (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
}

function FolderPanel({
    identity,
    userId,
    destination,
    onNameChange,
    onUploaded,
    onSynced,
}: FolderPanelProps) {
    const t = useTranslations("sources.addSourceModal");
    const ts = useTranslations("sources");
    const tc = useTranslations("common");
    const formatSize = useFormatSize();
    const [picked, setPicked] = useState<PickedFolder | null>(null);
    const [name, setName] = useState("");
    const [excluded, setExcluded] = useState<Set<string>>(new Set());
    const inputRef = useRef<HTMLInputElement>(null);
    const drive = useDriveSource({ onSynced });

    // The bar above shows "<destination> › <name>  New folder" while a folder is picked.
    useEffect(() => {
        onNameChange(picked ? name : null);
    }, [picked, name, onNameChange]);
    useEffect(() => () => onNameChange(null), [onNameChange]);

    const onFolderPicked = (fl: FileList | null) => {
        if (!fl || fl.length === 0) return;
        const files = Array.from(fl).filter(
            // Skip hidden / system files and anything under a .git/node_modules
            f =>
                !relativePathOf(f)
                    .split("/")
                    .some(seg => seg.startsWith(".") || seg === "node_modules")
        );
        const first = files[0];
        const root = first ? (relativePathOf(first).split("/")[0] ?? "Folder") : "Folder";
        setPicked({ rootName: root, files });
        setName(root);
        setExcluded(new Set());
    };

    const toggle = (key: string) =>
        setExcluded(prev => {
            const next = new Set(prev);
            if (next.has(key)) next.delete(key);
            else next.add(key);
            return next;
        });

    const included = picked ? picked.files.filter((f, i) => !excluded.has(`${i}-${f.name}`)) : [];
    // Every file keeps the subfolder it had on disk, under the new folder.
    const plan = planFolderUpload(ts, destination, name, included.map(relativePathOf));
    const blocked = plan.problems.length > 0;

    const submit = () => {
        if (!userId) {
            toast.error(t("signInUpload"));
            return;
        }
        if (included.length === 0 || blocked) return;
        // Every file keeps the subfolder it had on disk; Knowledge’s In progress section
        // follows them up and through processing.
        startFileUploads(
            included.map((file, i) => ({ file, category: plan.paths[i]!, ...identity }))
        );
        setPicked(null);
        onUploaded();
    };

    if (!picked) {
        return (
            <div>
                <div className="border-line bg-line-2 rounded-xl border-[1.5px] border-dashed px-6 py-10 text-center">
                    <div className="border-line bg-panel text-brand mb-3 inline-flex size-11 items-center justify-center rounded-xl border">
                        <IconFolder size={20} />
                    </div>
                    <div className="text-ink mb-1 text-[15px] font-semibold">
                        {t("folder.pickTitle")}
                    </div>
                    <p className="text-ink-3 mx-auto mb-4 max-w-[360px] text-[13px]">
                        {t("folder.pickIntro")}
                    </p>
                    <div className="flex flex-wrap items-center justify-center gap-2">
                        <Button type="button" onClick={() => inputRef.current?.click()}>
                            {t("folder.choose")}
                        </Button>
                        <DriveFolderButton
                            drive={drive}
                            destination={destination}
                            onAdded={onUploaded}
                        />
                    </div>
                    <DriveFolderHint drive={drive} />
                    <input
                        ref={inputRef}
                        type="file"
                        // @ts-expect-error — `webkitdirectory` is a non-standard HTMLInputElement attribute
                        webkitdirectory=""
                        directory=""
                        multiple
                        className="hidden"
                        onChange={e => onFolderPicked(e.target.files)}
                    />
                </div>
                <DriveFolderLinkForm drive={drive} destination={destination} onAdded={onUploaded} />
            </div>
        );
    }

    return (
        <div>
            {/* What was picked, and how it will be filed */}
            <div className="bg-line-2 mb-3 flex items-center gap-2.5 rounded-lg px-3 py-2.5">
                <IconFolder size={15} className="text-brand shrink-0" />
                <div className="min-w-0 flex-1">
                    <div className="mono text-ink-3 truncate text-xs">{picked.rootName}</div>
                    <div className="text-ink mt-0.5 text-[13px] font-semibold">
                        {t("folder.filesIntoFolders", {
                            files: included.length,
                            folders: plan.folderCount,
                        })}
                    </div>
                </div>
                <Button type="button" variant="outline" size="sm" onClick={() => setPicked(null)}>
                    {tc("actions.change")}
                </Button>
            </div>

            {/* The new folder's name — editable */}
            <label className="mb-2.5 flex items-center gap-2.5">
                <span className="mono text-ink-3 shrink-0 text-[10px] font-semibold uppercase tracking-[0.08em]">
                    {t("folder.name")}
                </span>
                <Input
                    value={name}
                    onChange={e => setName(e.target.value)}
                    aria-invalid={blocked || undefined}
                    className="h-8 flex-1 text-[13px]"
                />
            </label>
            {blocked && <p className="text-danger mb-2.5 text-xs">{plan.problems[0]}</p>}

            {/* File list */}
            <div
                style={{
                    border: "1px solid var(--line)",
                    borderRadius: 8,
                    background: "var(--panel)",
                    overflow: "hidden",
                    maxHeight: 280,
                    overflowY: "auto",
                }}
            >
                {picked.files.map((f, i) => {
                    const ext = extOf(f.name);
                    const key = `${i}-${f.name}`;
                    const included_ = !excluded.has(key);
                    return (
                        <label
                            key={key}
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 10,
                                padding: "7px 12px",
                                borderBottom:
                                    i < picked.files.length - 1 ? "1px solid var(--line)" : "none",
                                cursor: "pointer",
                                opacity: included_ ? 1 : 0.5,
                                background: included_ ? "transparent" : "var(--line-2)",
                            }}
                        >
                            <input
                                type="checkbox"
                                checked={included_}
                                onChange={() => toggle(key)}
                                style={{ accentColor: "var(--accent)" }}
                            />
                            <div
                                className="mono"
                                style={{
                                    width: 40,
                                    padding: "1px 5px",
                                    borderRadius: 3,
                                    fontSize: 9,
                                    fontWeight: 700,
                                    textTransform: "uppercase",
                                    color: extColor(ext),
                                    background: `color-mix(in oklch, ${extColor(ext)} 12%, transparent)`,
                                    textAlign: "center",
                                    flexShrink: 0,
                                }}
                            >
                                {ext || t("fileBadge")}
                            </div>
                            <div
                                style={{
                                    flex: 1,
                                    fontSize: 13,
                                    whiteSpace: "nowrap",
                                    overflow: "hidden",
                                    textOverflow: "ellipsis",
                                }}
                            >
                                {relativePathOf(f)}
                            </div>
                            <div className="mono" style={{ fontSize: 11, color: "var(--ink-3)" }}>
                                {formatSize(f.size)}
                            </div>
                        </label>
                    );
                })}
            </div>

            <div className="mt-3 flex items-center justify-between gap-3">
                <div className="text-ink-3 text-[11px]">{t("folder.hiddenExcluded")}</div>
                <Button type="button" disabled={included.length === 0 || blocked} onClick={submit}>
                    {name.trim()
                        ? t("folder.addFilesTo", { count: included.length, folder: name.trim() })
                        : t("folder.addFiles", { count: included.length })}
                </Button>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Paste panel — creates a `.md` File and runs the normal upload flow
// ---------------------------------------------------------------------------

interface TextPanelProps {
    identity?: FolderIdentity;
    userId: string | null;
    category: string;
    onUploaded: () => void;
    initialText?: string;
    initialUrl?: string;
}

function PastePanel({ identity, userId, category, onUploaded, initialText }: TextPanelProps) {
    const t = useTranslations("sources.addSourceModal");
    const [title, setTitle] = useState("");
    const [text, setText] = useState(initialText ?? "");
    useEffect(() => {
        if (initialText) setText(initialText);
    }, [initialText]);
    const submit = () => {
        if (!userId) {
            toast.error(t("paste.signIn"));
            return;
        }
        const trimmed = text.trim();
        if (!trimmed) return;
        const safeTitle = title.trim() || t("paste.defaultTitle");
        const sanitized = safeTitle
            .replace(/[^a-zA-Z0-9\s\-_]/g, "")
            .replace(/\s+/g, "-")
            .slice(0, 100);
        const filename = `${sanitized || "note"}.md`;
        const file = new File([trimmed], filename, { type: "text/markdown" });
        startFileUploads([{ file, category, ...identity }]);
        setTitle("");
        setText("");
        onUploaded();
    };

    return (
        <div>
            <input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder={t("paste.titlePlaceholder")}
                style={{
                    width: "100%",
                    padding: "10px 14px",
                    borderRadius: 8,
                    border: "1px solid var(--line)",
                    background: "var(--panel)",
                    fontSize: 14,
                    color: "var(--ink)",
                    outline: "none",
                    marginBottom: 10,
                }}
                onFocus={e => (e.target.style.borderColor = "var(--accent)")}
                onBlur={e => (e.target.style.borderColor = "var(--line)")}
            />
            <textarea
                value={text}
                onChange={e => setText(e.target.value)}
                placeholder={t("paste.textPlaceholder")}
                style={{
                    width: "100%",
                    minHeight: 200,
                    padding: 14,
                    borderRadius: 10,
                    border: "1px solid var(--line)",
                    background: "var(--panel)",
                    fontSize: 14,
                    lineHeight: 1.55,
                    resize: "vertical",
                    color: "var(--ink)",
                    outline: "none",
                }}
                onFocus={e => (e.target.style.borderColor = "var(--accent)")}
                onBlur={e => (e.target.style.borderColor = "var(--line)")}
            />
            <div
                style={{
                    marginTop: 12,
                    display: "flex",
                    justifyContent: "space-between",
                    alignItems: "center",
                }}
            >
                <div className="mono" style={{ fontSize: 12, color: "var(--ink-3)" }}>
                    {t("chars", { count: text.length })}
                </div>
                <button
                    disabled={!text.trim()}
                    onClick={submit}
                    style={{
                        background: !text.trim() ? "var(--line)" : "var(--accent)",
                        color: !text.trim() ? "var(--ink-3)" : "white",
                        padding: "8px 16px",
                        borderRadius: 8,
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: !text.trim() ? "not-allowed" : "pointer",
                    }}
                >
                    {t("paste.add")}
                </button>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// URL panel → /api/upload/website
// ---------------------------------------------------------------------------

function UrlPanel({ userId, category, onUploaded, initialUrl }: TextPanelProps) {
    const t = useTranslations("sources.addSourceModal.url");
    const [url, setUrl] = useState(initialUrl ?? "");
    useEffect(() => {
        if (initialUrl) setUrl(initialUrl);
    }, [initialUrl]);
    // The page is fetched after the dialog closes; Knowledge’s In progress section shows
    // the fetch, then the page's processing. A crawl (`/**`) queues its
    // pages as it finds them.
    const submit = () => {
        if (!userId) {
            toast.error(t("signIn"));
            return;
        }
        const trimmed = url.trim();
        if (!trimmed) return;
        if (!/^https?:\/\/\S+\.\S+/i.test(trimmed)) {
            toast.error(t("notAWebAddress"), { description: t("notAWebAddressHint") });
            return;
        }
        const crawl = trimmed.endsWith("/**");
        startLinkTask({
            name: trimmed,
            category,
            work: crawl ? "startingCrawl" : "fetchingPage",
            run: async () => {
                const res = await fetch("/api/upload/website", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({ url: trimmed, category }),
                });
                const data = (await res.json().catch(() => ({}))) as {
                    error?: string;
                    message?: string;
                    jobId?: string;
                };
                if (!res.ok) throw new Error(data.error ?? t("indexFailed"));
                return {
                    jobIds: data.jobId ? [data.jobId] : [],
                    note: data.jobId ? null : (data.message ?? t("queued")),
                };
            },
        });
        setUrl("");
        onUploaded();
    };

    return (
        <div>
            <div style={{ fontSize: 13, color: "var(--ink-3)", marginBottom: 10 }}>
                {t("intro")}
            </div>
            <div style={{ display: "flex", gap: 8 }}>
                <input
                    value={url}
                    onChange={e => setUrl(e.target.value)}
                    placeholder="https://example.com/article"
                    style={{
                        flex: 1,
                        padding: "10px 14px",
                        borderRadius: 8,
                        border: "1px solid var(--line)",
                        background: "var(--panel)",
                        fontSize: 14,
                        color: "var(--ink)",
                        outline: "none",
                    }}
                    onFocus={e => (e.target.style.borderColor = "var(--accent)")}
                    onBlur={e => (e.target.style.borderColor = "var(--line)")}
                />
                <button
                    disabled={!url.trim()}
                    onClick={submit}
                    style={{
                        background: !url.trim() ? "var(--line)" : "var(--accent)",
                        color: !url.trim() ? "var(--ink-3)" : "white",
                        padding: "10px 18px",
                        borderRadius: 8,
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: !url.trim() ? "not-allowed" : "pointer",
                    }}
                >
                    {t("fetch")}
                </button>
            </div>
            <div
                style={{
                    marginTop: 12,
                    padding: "10px 14px",
                    background: "var(--line-2)",
                    borderRadius: 8,
                    fontSize: 12,
                    color: "var(--ink-3)",
                }}
            >
                {t.rich("tip", {
                    code: chunks => (
                        <span className="mono" style={{ color: "var(--ink-2)" }}>
                            {chunks}
                        </span>
                    ),
                })}
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// YouTube panel → /api/upload/video-url
// ---------------------------------------------------------------------------

function YouTubePanel({ userId, category, onUploaded }: TextPanelProps) {
    const t = useTranslations("sources.addSourceModal.youtube");
    const [videoUrl, setVideoUrl] = useState("");
    const [title, setTitle] = useState("");
    // Downloading and transcribing happen after the dialog closes; the
    // Knowledge tab shows them, then the transcript's processing.
    const submit = () => {
        if (!userId) {
            toast.error(t("signIn"));
            return;
        }
        const trimmed = videoUrl.trim();
        if (!trimmed) return;
        if (!/^https?:\/\/\S+\.\S+/i.test(trimmed)) {
            toast.error(t("notAVideoLink"), { description: t("notAVideoLinkHint") });
            return;
        }
        startLinkTask({
            name: title.trim() || trimmed,
            category,
            work: "downloadingVideo",
            run: async () => {
                const res = await fetch("/api/upload/video-url", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: JSON.stringify({
                        videoUrl: trimmed,
                        category,
                        title: title.trim() || undefined,
                    }),
                });
                const data = (await res.json().catch(() => ({}))) as {
                    error?: string;
                    details?: string;
                    jobId?: string;
                };
                if (!res.ok) throw new Error(data.details ?? data.error ?? t("processFailed"));
                return { jobIds: data.jobId ? [data.jobId] : [] };
            },
        });
        setVideoUrl("");
        setTitle("");
        onUploaded();
    };

    return (
        <div>
            <div style={{ fontSize: 13, color: "var(--ink-3)", marginBottom: 10 }}>
                {t("intro")}
            </div>
            <div style={{ display: "flex", gap: 8, marginBottom: 10 }}>
                <input
                    value={videoUrl}
                    onChange={e => setVideoUrl(e.target.value)}
                    placeholder="https://youtube.com/watch?v=…"
                    style={{
                        flex: 1,
                        padding: "10px 14px",
                        borderRadius: 8,
                        border: "1px solid var(--line)",
                        background: "var(--panel)",
                        fontSize: 14,
                        color: "var(--ink)",
                        outline: "none",
                    }}
                    onFocus={e => (e.target.style.borderColor = "var(--accent)")}
                    onBlur={e => (e.target.style.borderColor = "var(--line)")}
                />
            </div>
            <input
                value={title}
                onChange={e => setTitle(e.target.value)}
                placeholder={t("titlePlaceholder")}
                style={{
                    width: "100%",
                    padding: "10px 14px",
                    borderRadius: 8,
                    border: "1px solid var(--line)",
                    background: "var(--panel)",
                    fontSize: 14,
                    color: "var(--ink)",
                    outline: "none",
                    marginBottom: 12,
                }}
                onFocus={e => (e.target.style.borderColor = "var(--accent)")}
                onBlur={e => (e.target.style.borderColor = "var(--line)")}
            />
            <div style={{ display: "flex", justifyContent: "flex-end" }}>
                <button
                    disabled={!videoUrl.trim()}
                    onClick={submit}
                    style={{
                        background: !videoUrl.trim() ? "var(--line)" : "var(--accent)",
                        color: !videoUrl.trim() ? "var(--ink-3)" : "white",
                        padding: "10px 18px",
                        borderRadius: 8,
                        fontSize: 13,
                        fontWeight: 600,
                        cursor: !videoUrl.trim() ? "not-allowed" : "pointer",
                    }}
                >
                    {t("transcribe")}
                </button>
            </div>
        </div>
    );
}

// ---------------------------------------------------------------------------
// Connect panel. Slack / GitHub connect via workspace OAuth (management role
// required, tokens live server-side only); the rest are coming-soon CTAs.
// Gmail, Outlook and Notion have panels of their own; Drive is picked from Files.
// ---------------------------------------------------------------------------

interface ConnectPanelProps {
    tab: AddSourceTab;
}

/**
 * Tab id → connector provider for the providers this generic panel serves.
 * Notion has its own panel (NotionConnectPanel) with sync controls, and
 * Drive is picked from the Files and Folder tabs, so both are absent.
 */
const CONNECTABLE_PROVIDERS: Record<string, string> = {
    slack: "slack",
    github: "github",
};

interface ConnectorsOverview {
    providers: Record<string, { configured: boolean }>;
    connections: Array<{
        id: string;
        provider: string;
        displayName: string | null;
        status: string;
        statusDetail: string | null;
        grantedBy: string | null;
        createdAt: string;
    }>;
}

function useConnectorsOverview(enabled: boolean) {
    const [data, setData] = useState<ConnectorsOverview | null>(null);
    const [loading, setLoading] = useState(enabled);

    const refresh = React.useCallback(async () => {
        setLoading(true);
        try {
            const res = await fetch("/api/connectors");
            if (res.ok) {
                const payload = (await res.json()) as { data?: ConnectorsOverview };
                setData(payload.data ?? null);
            }
        } catch {
            // The panel degrades to the coming-soon state; nothing to surface.
        } finally {
            setLoading(false);
        }
    }, []);

    useEffect(() => {
        if (enabled) void refresh();
    }, [enabled, refresh]);

    return { data, loading, refresh };
}

/** What each connector gives, as keys in `sources.addSourceModal.connect.perks`. */
const PROVIDER_PERKS = {
    gmail: ["gmailLabels", "gmailPrivate", "gmailResync", "gmailAttachments"],
    outlook: ["outlookFolders", "outlookPrivate", "outlookResync", "outlookAttachments"],
    slack: ["slackMirror", "slackNotAdded", "slackExport"],
    github: ["githubRepoExplainer", "githubNotSynced", "githubZip"],
    dropbox: ["dropboxFolders", "dropboxAllTypes", "dropboxShared"],
} as const;

function perksOf(t: ModalTranslator, id: string): string[] {
    if (!Object.hasOwn(PROVIDER_PERKS, id)) return [];
    const perks: readonly (typeof PROVIDER_PERKS)[keyof typeof PROVIDER_PERKS][number][] =
        PROVIDER_PERKS[id as keyof typeof PROVIDER_PERKS];
    return perks.map(perk => t(`connect.perks.${perk}`));
}

function ConnectPanel({ tab }: ConnectPanelProps) {
    const t = useTranslations("sources.addSourceModal");
    const tc = useTranslations("common");
    const label = tabLabel(t, tab);
    const meta = SOURCE_META[tab.id as keyof typeof SOURCE_META];
    const Icon = meta?.Icon ?? tab.Icon;
    const color = meta?.color ?? "var(--accent)";
    const perks = perksOf(t, tab.id);
    const provider = CONNECTABLE_PROVIDERS[tab.id];
    const overview = useConnectorsOverview(Boolean(provider));
    const [disconnecting, setDisconnecting] = useState<string | null>(null);

    const configured = provider ? (overview.data?.providers[provider]?.configured ?? false) : false;
    const connections = provider
        ? (overview.data?.connections ?? []).filter(row => row.provider === provider)
        : [];

    const disconnect = async (connectionId: string) => {
        setDisconnecting(connectionId);
        try {
            const res = await fetch(`/api/connectors/connections/${connectionId}`, {
                method: "DELETE",
            });
            if (res.ok) {
                toast.success(t("connect.disconnected", { name: label }));
                await overview.refresh();
            } else {
                toast.error(t("connect.disconnectFailed", { name: label }));
            }
        } finally {
            setDisconnecting(null);
        }
    };
    return (
        <div>
            <div
                style={{
                    display: "flex",
                    alignItems: "center",
                    gap: 14,
                    padding: "16px 18px",
                    background: "var(--line-2)",
                    borderRadius: 12,
                    marginBottom: 16,
                }}
            >
                <div
                    style={{
                        width: 44,
                        height: 44,
                        borderRadius: 10,
                        background: "var(--panel)",
                        border: "1px solid var(--line)",
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        color,
                    }}
                >
                    <Icon size={22} />
                </div>
                <div style={{ flex: 1 }}>
                    <div style={{ fontSize: 15, fontWeight: 600 }}>
                        {t("connect.title", { name: label })}
                    </div>
                    <div style={{ fontSize: 13, color: "var(--ink-3)" }}>
                        {t("connect.oneClick")}
                    </div>
                </div>
            </div>
            <ul
                style={{
                    margin: 0,
                    padding: 0,
                    listStyle: "none",
                    display: "flex",
                    flexDirection: "column",
                    gap: 10,
                    marginBottom: 18,
                }}
            >
                {perks.map(p => (
                    <li
                        key={p}
                        style={{
                            display: "flex",
                            alignItems: "center",
                            gap: 10,
                            fontSize: 13,
                            color: "var(--ink-2)",
                        }}
                    >
                        <span style={{ color: "var(--accent)" }}>
                            <IconCheck size={14} />
                        </span>
                        {p}
                    </li>
                ))}
            </ul>
            {provider && connections.length > 0 && (
                <ul
                    style={{
                        margin: 0,
                        padding: 0,
                        listStyle: "none",
                        display: "flex",
                        flexDirection: "column",
                        gap: 8,
                        marginBottom: 14,
                    }}
                >
                    {connections.map(row => (
                        <li
                            key={row.id}
                            style={{
                                display: "flex",
                                alignItems: "center",
                                gap: 10,
                                padding: "10px 12px",
                                border: "1px solid var(--line)",
                                borderRadius: 10,
                                fontSize: 13,
                            }}
                        >
                            <span
                                style={{
                                    color:
                                        row.status === "active"
                                            ? "var(--accent)"
                                            : "var(--danger, var(--ink-3))",
                                }}
                            >
                                <IconCheck size={14} />
                            </span>
                            <span style={{ flex: 1, minWidth: 0 }}>
                                <span style={{ fontWeight: 600 }}>{row.displayName ?? label}</span>
                                <span style={{ color: "var(--ink-3)" }}>
                                    {row.status !== "active"
                                        ? ` · ${t("connect.statusReconnect", { status: row.status })}`
                                        : row.grantedBy
                                          ? ` · ${t("connect.connectedBy", { name: row.grantedBy })}`
                                          : ""}
                                </span>
                            </span>
                            <button
                                onClick={() => void disconnect(row.id)}
                                disabled={disconnecting === row.id}
                                style={{
                                    fontSize: 12,
                                    fontWeight: 600,
                                    color: "var(--ink-2)",
                                    padding: "4px 10px",
                                    borderRadius: 8,
                                    border: "1px solid var(--line)",
                                    cursor: disconnecting === row.id ? "wait" : "pointer",
                                }}
                            >
                                {disconnecting === row.id
                                    ? t("connect.removing")
                                    : tc("actions.disconnect")}
                            </button>
                        </li>
                    ))}
                </ul>
            )}
            {provider && configured ? (
                <a
                    href={`/api/connectors/${provider}/oauth/start`}
                    style={{
                        width: "100%",
                        padding: 12,
                        borderRadius: 10,
                        background: "var(--accent)",
                        color: "white",
                        fontSize: 14,
                        fontWeight: 600,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 8,
                        textDecoration: "none",
                    }}
                >
                    <Icon size={16} />
                    {connections.length > 0
                        ? t("connect.another", { name: label })
                        : t("connect.title", { name: label })}
                </a>
            ) : (
                <button
                    disabled
                    style={{
                        width: "100%",
                        padding: 12,
                        borderRadius: 10,
                        background: "var(--line)",
                        color: "var(--ink-3)",
                        fontSize: 14,
                        fontWeight: 600,
                        display: "flex",
                        alignItems: "center",
                        justifyContent: "center",
                        gap: 8,
                        cursor: "not-allowed",
                    }}
                    title={provider ? t("connect.askAdmin") : t("connect.comingSoon")}
                >
                    <Icon size={16} />
                    {overview.loading && provider
                        ? t("connect.checking")
                        : provider
                          ? t("connect.notConfigured", { name: label })
                          : t("connect.comingSoonButton", { name: label })}
                </button>
            )}
        </div>
    );
}
