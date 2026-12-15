"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useFormatter, useTranslations } from "next-intl";
import type { Permission } from "~/lib/authz/permissions";
import { usePermissions } from "~/lib/use-permissions";
import {
    UNFILED_FOLDER,
    compareFolderPaths,
    expandFolderPaths,
    folderLeafName,
    isFolderOrDescendant,
    normalizeFolderPath,
} from "~/lib/folders/path";
import type { MindmapSummary } from "../_mindmap/lib/api";
import type { DocumentType } from "../types/document";
import { getDocumentDisplayType } from "../types/document";
import {
    hasTranscriptTitle,
    mediaKindOfMime,
    mediaKindOfName,
    transcriptMarkerOf,
} from "~/lib/media-document";
import { mediaEmbedFor } from "~/lib/media-embed";
import type { SourceProcessingView } from "~/lib/source-progress";
import { isSourceExternalLink } from "~/lib/source-external-link";
import { nextSourcePollDelay, processingActivity } from "./sourcePolling";
import type {
    ItemAccessView,
    ShareRows,
    SourceAddedBy,
    SourceCitability,
    SourceIndexStatus,
    SourceTypeId,
    WorkspaceFolder,
    WorkspaceSource,
    WorkspaceTranslator,
} from "./types";

/** Stable color picker — hashes a category name into the existing design palette. */
const FOLDER_PALETTE = [
    "oklch(0.6 0.17 285)",
    "oklch(0.6 0.14 30)",
    "oklch(0.55 0.14 225)",
    "oklch(0.6 0.15 160)",
    "oklch(0.55 0.14 330)",
    "oklch(0.5 0.02 280)",
];

function hashName(name: string): number {
    let h = 0;
    for (let i = 0; i < name.length; i++) h = (h * 31 + name.charCodeAt(i)) | 0;
    return Math.abs(h);
}

function folderColor(name: string): string {
    const palette = FOLDER_PALETTE;
    return palette[hashName(name) % palette.length]!;
}

function mapDocType(doc: DocumentType): SourceTypeId {
    const t = getDocumentDisplayType(doc);
    if (t === "audio") return "audio";
    if (t === "video") {
        // A YouTube import is labelled as one; any other video is just video.
        const marker = transcriptMarkerOf(doc.ocrMetadata);
        return mediaEmbedFor(marker?.videoUrl)?.provider === "youtube" ? "youtube" : "video";
    }
    if (t === "artifact") return "artifact";
    if (t === "website") return "web";
    return "doc";
}

/**
 * What a source row's words are made with: the `workspace` translator and
 * the formatter, so "2h ago" and "12 shapes" read in the viewer's language.
 * `useWorkspaceData` passes its own; a test passes English ones.
 */
export interface SourceRowLabels {
    t: WorkspaceTranslator;
    format: ReturnType<typeof useFormatter>;
}

function humanDate(raw: unknown, { t, format }: SourceRowLabels): string {
    if (!raw) return "";
    const d =
        raw instanceof Date
            ? raw
            : typeof raw === "string" || typeof raw === "number"
              ? new Date(raw)
              : null;
    if (!d || Number.isNaN(d.getTime())) return "";
    const diffMs = Date.now() - d.getTime();
    const diffHr = Math.floor(diffMs / 3_600_000);
    if (diffHr < 1) return t("relativeTime.justNow");
    if (diffHr < 24) return t("relativeTime.hoursAgo", { count: diffHr });
    const diffDay = Math.floor(diffHr / 24);
    if (diffDay === 1) return t("relativeTime.yesterday");
    if (diffDay < 7) return t("relativeTime.daysAgo", { count: diffDay });
    const diffWk = Math.floor(diffDay / 7);
    if (diffWk === 1) return t("relativeTime.lastWeek");
    if (diffWk < 5) return t("relativeTime.weeksAgo", { count: diffWk });
    return format.dateTime(d);
}

/** Additional fields returned by /api/fetchDocument without changing document previews. */
type IndexedDocument = DocumentType & {
    createdAt?: string;
    creationKey?: string | null;
    ocrEnabled?: boolean | null;
    currentVersionId?: number | null;
    currentVersionOcrProcessed?: boolean | null;
    currentVersionOcrMetadata?: DocumentType["ocrMetadata"];
    /** Where processing stands, while the current version is not ready. */
    processing?: SourceProcessingView | null;
};

/** A row of the documents list: the document, plus what ADR-014 says about it for the caller. */
type DocumentRow = IndexedDocument & {
    access?: ItemAccessView | null;
    addedBy?: SourceAddedBy | null;
};

function documentOcrState(doc: IndexedDocument) {
    // Only unversioned legacy rows use document-level processing state. A
    // missing/queued current version must not inherit an older success or failure.
    return doc.currentVersionId == null
        ? { processed: doc.ocrProcessed, metadata: doc.ocrMetadata }
        : {
              processed: doc.currentVersionOcrProcessed,
              metadata: doc.currentVersionOcrMetadata,
          };
}

function documentIndexStatus(doc: IndexedDocument): SourceIndexStatus {
    const { processed, metadata } = documentOcrState(doc);
    if (processed === true) return "ready";
    return metadata?.error === "processing_failed" ? "failed" : "processing";
}

function documentIndexError(doc: IndexedDocument): string | undefined {
    return documentIndexStatus(doc) === "failed"
        ? documentOcrState(doc).metadata?.errorMessage
        : undefined;
}

export function mapDocument(doc: DocumentRow, labels: SourceRowLabels): WorkspaceSource {
    const type = mapDocType(doc);
    // The recording is stored for playback, never embedded. Its separate
    // transcript is the searchable source, with its own current-version status.
    const mediaOriginal =
        doc.creationKey?.endsWith(":audio-source") === true ||
        (doc.ocrEnabled === false &&
            (mediaKindOfMime(doc.mimeType) ??
                mediaKindOfName(doc.title) ??
                mediaKindOfName(doc.url)) !== null &&
            !transcriptMarkerOf(doc.ocrMetadata) &&
            !hasTranscriptTitle(doc.title));
    return {
        id: `d${doc.id}`,
        documentId: doc.id,
        title: doc.title,
        type,
        size: doc.aiSummary ? "" : "",
        added: humanDate(doc.createdAt, labels) || "",
        // Shared with the caller on its own, from a folder they can't open:
        // it is a loose file to them. Its folder's name is the owner's, and
        // the rail files it under Shared by itself, "from" whoever sent it.
        folder: doc.access?.reachIn ? UNFILED_FOLDER : normalizeFolderPath(doc.category),
        tags: [],
        domain: "General",
        restricted: doc.restricted === true,
        publicLink: doc.publicLink === true,
        access: doc.access ?? undefined,
        addedBy: doc.addedBy ?? null,
        citability: mediaOriginal ? "none" : undefined,
        indexStatus: mediaOriginal ? undefined : documentIndexStatus(doc),
        errorMessage: mediaOriginal ? undefined : documentIndexError(doc),
        processing: mediaOriginal ? undefined : (doc.processing ?? null),
        externalLink: isSourceExternalLink(doc.externalLink) ? doc.externalLink : null,
    };
}

/**
 * A mindmap is citable only through its published copy, and only faithfully
 * when that copy was made from the revision on screen.
 */
export function mindmapCitability(
    map: Pick<MindmapSummary, "publishedDocumentId" | "publishedRevision" | "revision">
): SourceCitability {
    if (map.publishedDocumentId === null) return "none";
    if (map.publishedRevision !== null && map.publishedRevision < map.revision) return "stale";
    return "citable";
}

/**
 * A mindmap row as a source. `documentId` is the published document, when
 * there is one, so the retrieval layer's citations — which name document ids —
 * resolve to the map rather than to a Markdown copy of it.
 */
export function mapMindmap(
    map: MindmapSummary,
    /**
     * The published copy, when the caller can see it: the map is searchable
     * once that file is indexed. Who can see the map itself is the draft's
     * own `access` (its folder's audience); the copy's stands in only for a
     * server that did not describe the draft.
     */
    publishedDocument: DocumentRow | undefined,
    labels: SourceRowLabels
): WorkspaceSource {
    const shapes = labels.t("sourceRows.shapes", { count: map.nodeCount });
    return {
        id: `m${map.id}`,
        mindmapId: map.id,
        documentId: map.publishedDocumentId ?? undefined,
        title: map.title,
        type: "mindmap",
        size: shapes,
        added: humanDate(map.updatedAt, labels) || "",
        // Folders are paths now, and a map is filed like any other source.
        folder: normalizeFolderPath(map.folder),
        tags: [],
        domain: "General",
        searchText: map.searchText ?? undefined,
        thumbnailUrl: map.hasThumbnail ? `/api/mindmaps/${map.id}/thumbnail` : undefined,
        citability: mindmapCitability(map),
        // The draft's own access: it sits in the rail where its folder puts
        // it, and its verbs act on the draft. The published copy's is the
        // fallback for an older server that did not describe the draft.
        access: map.access ?? publishedDocument?.access ?? undefined,
        addedBy: publishedDocument?.addedBy ?? null,
        indexStatus: publishedDocument ? documentIndexStatus(publishedDocument) : undefined,
        errorMessage: publishedDocument ? documentIndexError(publishedDocument) : undefined,
        processing: publishedDocument?.processing ?? undefined,
        // A public link belongs to the published copy (ADR-016).
        publicLink: publishedDocument?.publicLink === true,
    };
}

export interface UseWorkspaceDataResult {
    sources: WorkspaceSource[];
    folders: WorkspaceFolder[];
    loading: boolean;
    error: string | null;
    companyId: number | null;
    /** The active workspace's name — "Everyone at <name>". */
    workspaceName: string | null;
    /**
     * What the signed-in person may do here. `can` answers false until the
     * permissions have loaded, so anything gated on it fails closed.
     */
    permissions: ReadonlySet<Permission>;
    can: (permission: Permission | undefined) => boolean;
    /** True once the permission answer has arrived (even if it was "nothing"). */
    permissionsLoaded: boolean;
    /** Set when that answer was a failure: an empty set then means "unknown", not "none". */
    permissionsError: string | null;
    refresh: () => Promise<void>;
    /** Optimistically insert a row before the backend confirms it. */
    addOptimistic: (source: WorkspaceSource) => void;
    /**
     * Put new access on the rows a share touched — the server's answer, or
     * what the rail expects it to be while the request is out — without
     * reloading any list. Returns a function that puts back what was there.
     */
    patchAccess: (rows: ShareRows) => () => void;
    /**
     * After a folder's sharing changed on the server: a map reads who can see
     * it from the maps list, not from the rows a share answers with, so the
     * maps at or under that folder are read again.
     */
    refreshMindmapsIn: (path: string) => Promise<void>;
}

interface FolderRow {
    path: string;
    documentCount: number;
    persisted: boolean;
    /** Only people, groups, or roles with a grant can see this folder (or an ancestor is restricted). */
    restricted?: boolean;
    /** The `category` row behind a persisted folder; null while the folder is only implied. */
    categoryId?: number | null;
    /** The caller's access (ADR-014); absent from servers that predate it. */
    access?: ItemAccessView;
}

export function useWorkspaceData(userId: string | null | undefined): UseWorkspaceDataResult {
    const [documents, setDocuments] = useState<DocumentRow[]>([]);
    const [mindmaps, setMindmaps] = useState<MindmapSummary[]>([]);
    const [folderRows, setFolderRows] = useState<FolderRow[]>([]);
    const [optimistic, setOptimistic] = useState<WorkspaceSource[]>([]);
    const [loading, setLoading] = useState(true);
    const [error, setError] = useState<string | null>(null);
    const refreshInFlight = useRef<Promise<void> | null>(null);
    /**
     * Numbers maps-list requests in the order they start. An answer is applied
     * unless one from a later request already was: an older read never lands
     * over a newer one, and a newer one that fails doesn't throw away an
     * older one that worked.
     */
    const mapsRequest = useRef(0);
    const mapsApplied = useRef(0);
    const applyMaps = useCallback((seq: number, list: MindmapSummary[]) => {
        if (seq < mapsApplied.current) return;
        mapsApplied.current = seq;
        setMindmaps(list);
    }, []);
    const mindmapsRef = useRef(mindmaps);
    mindmapsRef.current = mindmaps;
    const t = useTranslations("workspace");
    const format = useFormatter();
    const labels = useMemo<SourceRowLabels>(() => ({ t, format }), [t, format]);
    /** For the fetch, which must not be rebuilt (and re-run) by a language switch. */
    const tRef = useRef(t);
    tRef.current = t;
    // What the last response said about processing, read by the poll loop
    // to tell a long job that is moving from one that is stuck.
    const activity = useRef({ signature: "", retryDueAt: 0 });
    // One fetch of /api/fetchUserInfo for the whole app: the workspace id the
    // AskPanel scopes to and the permission set come from the same answer.
    const {
        companyId,
        workspaceName,
        permissions,
        can,
        loaded: permissionsLoaded,
        error: permissionsError,
    } = usePermissions();

    const fetchSources = useCallback(async () => {
        if (!userId) return;
        setError(null);
        const mapsSeq = ++mapsRequest.current;
        try {
            const [docsRes, foldersRes, mapsRes] = await Promise.all([
                fetch("/api/fetchDocument", {
                    method: "POST",
                    headers: { "Content-Type": "application/json" },
                    body: "{}",
                }),
                fetch("/api/folders"),
                // Mindmaps are sources too. A failure here must not take the
                // documents down with it — the list degrades to uploads only.
                fetch("/api/mindmaps?scope=active").catch(() => null),
            ]);
            if (!docsRes.ok)
                throw new Error(tRef.current("sourceRows.fetchFailed", { status: docsRes.status }));
            const docs = (await docsRes.json()) as DocumentRow[];
            activity.current = processingActivity(docs);
            setDocuments(docs);

            // Folders that exist while empty only come from here; the rest are
            // implied by the documents themselves, so a failure degrades to that.
            if (foldersRes.ok) {
                const body = (await foldersRes.json()) as { data?: { folders?: FolderRow[] } };
                setFolderRows(body.data?.folders ?? []);
            }

            if (mapsRes?.ok) {
                const body = (await mapsRes.json()) as { mindmaps: MindmapSummary[] };
                // A maps read started after this one (a share's) may know more.
                applyMaps(mapsSeq, body.mindmaps ?? []);
            } else if (mapsRes) {
                console.warn(`[workspace] mindmaps list failed (${mapsRes.status})`);
            }

            // Prune optimistic rows that now exist in the server response (by title).
            setOptimistic(prev => prev.filter(o => !docs.some(d => d.title === o.title)));
        } catch (err) {
            setError(
                err instanceof Error ? err.message : tRef.current("sourceRows.fetchFailedGeneric")
            );
        } finally {
            setLoading(false);
        }
    }, [userId, applyMaps]);

    // Queue explicit refreshes rather than losing a post-upload refresh to an
    // earlier poll. Poll ticks skip the entire queue while a request is pending.
    const refresh = useCallback(async () => {
        const pending = refreshInFlight.current;
        const request = pending ? pending.then(fetchSources) : fetchSources();
        refreshInFlight.current = request;
        try {
            await request;
        } finally {
            if (refreshInFlight.current === request) refreshInFlight.current = null;
        }
    }, [fetchSources]);

    useEffect(() => {
        if (!userId) return;
        void refresh();
    }, [userId, refresh]);

    const sources = useMemo<WorkspaceSource[]>(() => {
        // A published map's Markdown copy is the map, not a second source: it
        // is hidden here and reached through the map's `documentId`.
        const claimed = new Set<number>();
        const documentsById = new Map<number, DocumentRow>();
        for (const doc of documents) documentsById.set(doc.id, doc);
        for (const map of mindmaps) {
            if (map.publishedDocumentId !== null) claimed.add(map.publishedDocumentId);
        }
        return [
            ...optimistic,
            ...documents.filter(d => !claimed.has(d.id)).map(doc => mapDocument(doc, labels)),
            ...mindmaps.map(map =>
                mapMindmap(
                    map,
                    map.publishedDocumentId === null
                        ? undefined
                        : documentsById.get(map.publishedDocumentId),
                    labels
                )
            ),
        ];
    }, [documents, mindmaps, optimistic, labels]);

    // Which sources are still processing. The poll schedule restarts whenever
    // this changes — something finished or started — and backs off otherwise.
    const processingKey = useMemo(
        () =>
            sources
                .filter(source => source.indexStatus === "processing")
                .map(source => source.id)
                .sort()
                .join("\n"),
        [sources]
    );

    useEffect(() => {
        if (!userId || !processingKey) return;
        let timer: number | undefined;
        let tick = 0;
        let cancelled = false;
        // The poll that last saw the worker move something, and what it saw.
        let movedAtTick = 0;
        let lastSignature = activity.current.signature;

        const stopPolling = () => {
            window.clearTimeout(timer);
            timer = undefined;
        };
        // A poll that lands while another refresh is in flight rides on that
        // one instead of queueing a second round of requests behind it.
        const poll = () => refreshInFlight.current ?? refresh();
        const schedule = () => {
            stopPolling();
            if (cancelled || document.visibilityState !== "visible") return;
            // Progress, or a retry the outbox has scheduled, is not stuck:
            // it refills the give-up budget (but never speeds the pace up).
            const { signature, retryDueAt } = activity.current;
            if (signature !== lastSignature || Date.now() < retryDueAt) {
                movedAtTick = tick;
                lastSignature = signature;
            }
            const delay = nextSourcePollDelay(tick, tick - movedAtTick);
            if (delay === null) return;
            timer = window.setTimeout(() => {
                timer = undefined;
                tick += 1;
                void poll().finally(schedule);
            }, delay);
        };
        // Hidden: no polling at all. Visible again: catch up once now, then
        // carry on with the backoff where it left off (or stay stopped).
        const onVisibilityChange = () => {
            stopPolling();
            if (document.visibilityState !== "visible") return;
            void poll().finally(schedule);
        };

        schedule();
        document.addEventListener("visibilitychange", onVisibilityChange);
        return () => {
            cancelled = true;
            stopPolling();
            document.removeEventListener("visibilitychange", onVisibilityChange);
        };
    }, [userId, processingKey, refresh]);

    const folders = useMemo<WorkspaceFolder[]>(() => {
        // Every folder a source sits in, every folder that exists while empty,
        // and every ancestor either implies — a path is a folder tree.
        const byPath = new Map(folderRows.map(row => [row.path, row] as const));
        const paths = expandFolderPaths([
            ...folderRows.map(row => row.path),
            ...sources.map(src => src.folder),
        ]);
        return paths.sort(compareFolderPaths).map(path => {
            const row = byPath.get(path);
            return {
                id: `f-${path}`,
                name: path,
                color: folderColor(folderLeafName(path)),
                restricted: row?.restricted === true,
                categoryId: row?.categoryId ?? null,
                access: row?.access,
            };
        });
    }, [sources, folderRows]);

    const addOptimistic = useCallback((source: WorkspaceSource) => {
        setOptimistic(prev => [source, ...prev]);
    }, []);

    const patchAccess = useCallback((rows: ShareRows) => {
        const docAccess = new Map(rows.documents.map(d => [d.id, d.access] as const));
        const folderAccess = new Map(
            rows.folders.map(f => [normalizeFolderPath(f.path), f.access] as const)
        );
        // What each patched row held before, for the undo.
        const docsBefore = new Map<number, DocumentRow["access"]>();
        const foldersBefore = new Map<string, FolderRow | null>();
        if (docAccess.size > 0) {
            setDocuments(prev =>
                prev.map(doc => {
                    const access = docAccess.get(doc.id);
                    if (!access) return doc;
                    if (!docsBefore.has(doc.id)) docsBefore.set(doc.id, doc.access);
                    return { ...doc, access };
                })
            );
        }
        if (folderAccess.size > 0) {
            setFolderRows(prev => {
                const seen = new Set<string>();
                const next = prev.map(row => {
                    const access = folderAccess.get(row.path);
                    if (!access) return row;
                    seen.add(row.path);
                    if (!foldersBefore.has(row.path)) foldersBefore.set(row.path, row);
                    return { ...row, access };
                });
                // A folder only implied by its files is stored by a share.
                for (const [path, access] of folderAccess) {
                    if (seen.has(path)) continue;
                    if (!foldersBefore.has(path)) foldersBefore.set(path, null);
                    next.push({ path, documentCount: 0, persisted: true, access });
                }
                return next;
            });
        }
        return () => {
            if (docsBefore.size > 0) {
                setDocuments(prev =>
                    prev.map(doc =>
                        docsBefore.has(doc.id) ? { ...doc, access: docsBefore.get(doc.id) } : doc
                    )
                );
            }
            if (foldersBefore.size > 0) {
                setFolderRows(prev =>
                    prev.flatMap(row => {
                        if (!foldersBefore.has(row.path)) return [row];
                        const before = foldersBefore.get(row.path);
                        return before ? [before] : [];
                    })
                );
            }
        };
    }, []);

    const refreshMindmapsIn = useCallback(
        async (path: string) => {
            const folder = normalizeFolderPath(path);
            const affected = mindmapsRef.current.some(map =>
                isFolderOrDescendant(normalizeFolderPath(map.folder), folder)
            );
            if (!affected) return;
            const seq = ++mapsRequest.current;
            try {
                const res = await fetch("/api/mindmaps?scope=active");
                if (!res.ok) {
                    console.warn(`[workspace] mindmaps list failed (${res.status})`);
                    return;
                }
                const body = (await res.json()) as { mindmaps: MindmapSummary[] };
                applyMaps(seq, body.mindmaps ?? []);
            } catch {
                // The next refresh reads them; the share itself has landed.
            }
        },
        [applyMaps]
    );

    return {
        sources,
        folders,
        loading,
        error,
        companyId,
        workspaceName,
        permissions,
        can,
        permissionsLoaded,
        permissionsError,
        refresh,
        addOptimistic,
        patchAccess,
        refreshMindmapsIn,
    };
}
