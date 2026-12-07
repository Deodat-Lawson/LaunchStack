"use client";

import React, {
    useCallback,
    useEffect,
    useMemo,
    useRef,
    useState,
    useSyncExternalStore,
} from "react";
import { useTranslations } from "next-intl";
import {
    ChevronLeft,
    ChevronRight,
    History as HistoryIcon,
    Layers,
    MessageSquare,
    Shapes,
    X,
} from "lucide-react";

import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "~/components/ui/resizable";
import { Sheet, SheetContainerProvider, SheetContent, SheetTitle } from "~/components/ui/sheet";
import { TooltipProvider } from "~/components/ui/tooltip";
import { cn } from "~/lib/utils";

import { toast } from "sonner";

import {
    defaultChromeDepth,
    readChromeDepth,
    NARROW_EDITOR,
    narrowWindow,
    readStepsPanel,
    writeChromeDepth,
} from "../lib/preferences";
import {
    docMode,
    onChartHeld,
    pauseAutoArrangeAfterManualMove,
    revealNode,
    revealPage,
    setActivePage,
    setAutoLayout,
    setFlowLayout,
    viewportCentre,
} from "../model/commands";
import { activePage, worksAsFlow } from "../model/doc";
import { dressBox, flowLookOf } from "../model/flowchart/look";
import { createNodeAt } from "../model/factory";
import { getMindmap } from "../lib/api";
import { isImageFile } from "../lib/images";
import { isContainer, shapeHoldsText } from "../model/shapes";
import { containerAt } from "../model/containers";
import { parseDoc } from "../model/serialize";
import { EditorStore, type ChromeDepth, type EditorState } from "../model/store";
import { paintNewTopics } from "../model/topicStyle";
import type { Point, ShapeId } from "../model/types";
import { FlowOverlay, setStepsPanelOpen, StepsPanel } from "../flow";
import { BottomBar } from "./BottomBar";
import { Canvas } from "./Canvas";
import { useContextTarget } from "~/components/context-menu";
import { buildCanvasMenuItems } from "./canvasContextMenu";
import { buildCommands, CommandPalette } from "./CommandPalette";
import { useAiExpand } from "./useAiExpand";
import { CommentsPanel } from "./CommentsPanel";
import { EditorProvider, useCommittedDoc, useEditor } from "./EditorContext";
import { ExportDialog, ImportDialog } from "./ExportDialog";
import { FindBar } from "./FindBar";
import { HistoryPanel, SEED_SNAPSHOT_LABEL } from "./HistoryPanel";
import { Inspector } from "./Inspector";
import { OutlinePanel } from "./OutlinePanel";
import { StaleBanner } from "./PresenceLayer";
import { PublishDialog } from "./PublishDialog";
import { ShapePalette } from "./ShapePalette";
import { ShortcutsDialog } from "./ShortcutsDialog";
import { TextEditorOverlay } from "./TextEditorOverlay";
import { EmptyCanvasHint } from "./EmptyCanvasHint";
import { Presenter } from "./Presenter";
import { SelectionToolbar } from "./SelectionToolbar";
import { Toolbar } from "./Toolbar";
import { TopBar } from "./TopBar";
import { useAutoFit } from "./useAutoFit";
import { useAutosave } from "./useAutosave";
import { importDocumentFile, insertImages, useClipboardPaste } from "./useClipboardPaste";
import { useElementSize } from "./useElementSize";
import { useKeyboard } from "./useKeyboard";
import { usePresence } from "./usePresence";

/**
 * The editor shell.
 *
 * Owns the store, the panel layout and every dialog. Each piece below talks to
 * the store rather than to its siblings, so the shell stays a layout file: no
 * document logic lives here.
 */

const selectDirty = (s: EditorState) => s.dirty;

export interface MindmapEditorProps {
    mindmapId: number;
    initialDoc: unknown;
    initialTitle: string;
    initialRevision: number;
    folder: string;
    publishedDocumentId: number | null;
    /**
     * The document was just built from a template and has never been stored;
     * persist it on mount so the map survives being closed straight away.
     */
    needsInitialSave?: boolean;
    /** Display name used as the author on new comments. */
    author: string;
    /**
     * False while the editor is mounted but off screen. A workspace tab keeps
     * its pane mounted so drafts and undo survive a switch — and the map's
     * preview can cover its parked editor — which means a hidden editor is
     * still listening on `window` unless it is told not to.
     * Defaults to true for the standalone route and the read-only preview.
     */
    active?: boolean;
    /**
     * Prototype of the disclosure plan. `focus` opens with no side panels,
     * five tools and a toolbar on the selection; unset keeps today's editor.
     */
    initialChrome?: ChromeDepth;
    /**
     * Where the top bar's back arrow goes. The workspace mounts the editor
     * in place and hands it "return to the preview"; the standalone route
     * leaves it unset and gets a link to the library.
     */
    onBack?: () => void;
    /**
     * "Ask about this in chat" on a topic. The workspace wires it to the
     * composer; the standalone route leaves it unset and the verb is absent.
     */
    onAskAboutNode?: (text: string) => void;
    /**
     * A save has landed: the row now holds what the editor shows. The
     * workspace reads the map again for a preview on screen beside the
     * editor — the one shown when the back button parks it.
     */
    onSaved?: () => void;
}

type LeftTab = "shapes" | "outline" | "comments" | "history";

export function MindmapEditor(props: MindmapEditorProps) {
    const t = useTranslations("mindmap");
    const tc = useTranslations("common");
    // One store per mounted document. `useState` with an initialiser rather
    // than `useMemo`, because a store is state, not a derived value.
    const [store] = useState(() => {
        const created = new EditorStore(parseDoc(props.initialDoc, props.initialTitle));
        // How much chrome to open with: an explicit request, else what this
        // person last chose for this kind of diagram, else the kind's default.
        const kind = created.getState().doc.settings.kind;
        created.setChromeDepth(
            props.initialChrome ?? readChromeDepth(kind) ?? defaultChromeDepth(kind)
        );
        // A flowchart's Steps panel: as this person last left it, else open
        // (closed on a narrow screen, where it would cover the canvas).
        created.setStepsPanel(readStepsPanel(!narrowWindow()));
        return created;
    });

    const stageRef = useRef<HTMLDivElement | null>(null);
    const stageSize = useElementSize(stageRef);
    // The canvas's whole column (the Steps panel docked in it, and the stage):
    // too narrow, and the panel opens over the stage instead of beside it. The
    // element is state too, because the panel's sheet mounts inside it.
    const regionRef = useRef<HTMLDivElement | null>(null);
    const [region, setRegion] = useState<HTMLDivElement | null>(null);
    const regionSize = useElementSize(regionRef);
    const attachRegion = useCallback((el: HTMLDivElement | null) => {
        regionRef.current = el;
        setRegion(el);
    }, []);
    /**
     * Read by every window-level listener below. A ref, not the prop, because
     * the listeners are installed once and must see the current answer.
     *
     * Two things make an editor inactive: it is not on screen in the focused
     * tab (`props.active`), or the focus sits in the tab strip itself —
     * Delete there closes a tab and must not also delete the selected shapes.
     * The strip marks itself with `data-studio-tab-strip`; a bare
     * `[role="tablist"]` would also match the source rail's own section tabs.
     */
    const activeProp = props.active ?? true;
    const activeRef = useRef(activeProp);
    activeRef.current = activeProp;
    const isActive = useCallback(
        () => activeRef.current && !document.activeElement?.closest("[data-studio-tab-strip]"),
        []
    );

    const [leftOpen, setLeftOpen] = useState(true);
    const [rightOpen, setRightOpen] = useState(true);
    const [leftTab, setLeftTab] = useState<LeftTab>("shapes");
    const [exportOpen, setExportOpen] = useState(false);
    const [importOpen, setImportOpen] = useState(false);
    const [publishOpen, setPublishOpen] = useState(false);
    const [shortcutsOpen, setShortcutsOpen] = useState(false);
    const [paletteOpen, setPaletteOpen] = useState(false);
    const [findOpen, setFindOpen] = useState(false);
    const [presenting, setPresenting] = useState(false);
    // The shell sits above the provider, so it reads the store directly.
    const chromeDepth = useSyncExternalStore(
        useCallback((cb: () => void) => store.subscribe(cb), [store]),
        () => store.getState().chromeDepth,
        () => store.getState().chromeDepth
    );
    const hasSelection = useSyncExternalStore(
        useCallback((cb: () => void) => store.subscribe(cb), [store]),
        () => store.getState().selection.length > 0,
        () => false
    );
    // A flowchart has its key legend and "What goes here?" menu over the
    // stage, and its Steps panel beside it — none of them while presenting.
    const flow = useSyncExternalStore(
        useCallback((cb: () => void) => store.subscribe(cb), [store]),
        () => worksAsFlow(store.getState().doc.settings.kind),
        () => false
    );
    const stepsOpen = useSyncExternalStore(
        useCallback((cb: () => void) => store.subscribe(cb), [store]),
        () => store.getState().stepsPanel,
        () => false
    );
    const showSteps = flow && stepsOpen && !presenting;
    const narrow = regionSize.w > 0 ? regionSize.w < NARROW_EDITOR : narrowWindow();
    const everything = chromeDepth === "everything";
    const leftShown = leftOpen && everything;
    // The inspector is a property sheet. With nothing selected it has no
    // subject, so the panel closes rather than filling with page settings —
    // those live behind the top bar's Appearance control.
    const rightShown = rightOpen && everything && hasSelection;
    const [publishedId, setPublishedId] = useState(props.publishedDocumentId);

    const getSvgElement = useCallback(() => stageRef.current?.querySelector("svg") ?? null, []);

    const autosave = useAutosave(store, props.mindmapId, props.initialRevision, getSvgElement);
    const onSavedRef = useRef(props.onSaved);
    onSavedRef.current = props.onSaved;
    useEffect(() => {
        let savedAt = store.getState().savedAt;
        return store.subscribe(() => {
            const next = store.getState().savedAt;
            if (next === savedAt) return;
            savedAt = next;
            onSavedRef.current?.();
        });
    }, [store]);
    const presence = usePresence(store, props.mindmapId, props.author, autosave.revision);

    // A save made elsewhere — a colleague's, or the chat changing this map —
    // lands here by itself when nothing here is unsaved: the newer version
    // replaces the document as one undo step (⌘Z takes it back, and autosave
    // saves that), so no Reload is needed for a change nothing conflicts
    // with. With unsaved work the stale banner stays: that is a real conflict.
    const staleBy = presence.staleBy;
    const acknowledge = presence.acknowledge;
    useEffect(() => {
        if (staleBy <= 0 || store.getState().dirty) return;
        let cancelled = false;
        void getMindmap(props.mindmapId, { quiet: true })
            .then(detail => {
                if (cancelled || store.getState().dirty) return;
                if (detail.revision <= autosave.revision()) return;
                store.replaceDoc(parseDoc(detail.doc, detail.title), {
                    label: t("editor.updatedElsewhere"),
                });
                store.markSaved();
                autosave.setRevision(detail.revision);
                acknowledge(detail.revision);
                toast(t("editor.updatedElsewhere"), {
                    description: t("editor.updatedElsewhereBody"),
                });
            })
            .catch(() => undefined);
        return () => {
            cancelled = true;
        };
    }, [acknowledge, autosave, props.mindmapId, staleBy, store, t]);

    // Frame the board, and keep framing it until the author moves it. The
    // canvas is not at its final size on mount — the panels are still sliding
    // in — and a template framed against that half-width stage is what opened
    // at 5%.
    const frame = useAutoFit(store, stageSize);

    // Whatever opens a label — Tab, Enter, a port drag, typing on a selection —
    // the field has to be on screen to type into. Auto-arrange can put a new
    // topic past the stage's edge (a third branch lands on the far side of the
    // centre), and typing into a box you cannot see is the "nothing shows up"
    // experience all over again. Pans the least distance, and only when needed.
    const stageSizeRef = useRef(stageSize);
    stageSizeRef.current = stageSize;
    useEffect(() => {
        let shown: string | null = null;
        return store.subscribe(() => {
            const editing = store.getState().editing;
            const id = editing?.kind === "node" ? editing.id : null;
            if (id === shown) return;
            shown = id;
            // After the emit that announced it, not inside it.
            if (id) queueMicrotask(() => revealNode(store, id, stageSizeRef.current));
        });
    }, [store]);

    // A chart that arranged itself and was just placed by hand stays where it
    // was put; say so, with the way back.
    useEffect(
        () =>
            onChartHeld(store, () =>
                toast(t("flow.held"), {
                    description: t("flow.heldBody"),
                    action: {
                        label: t("flow.arrangeAgain"),
                        onClick: () => {
                            setFlowLayout(store, "auto");
                            // Arranged now: keep the chart on screen.
                            revealPage(store, stageSizeRef.current);
                        },
                    },
                })
            ),
        [store, t]
    );

    // Persist a template that was built on open. Runs once.
    const seeded = useRef(false);
    useEffect(() => {
        if (!props.needsInitialSave || seeded.current) return;
        seeded.current = true;
        // Stored in English and shown in the reader's language (HistoryPanel).
        void autosave.saveNow({ snapshot: true, label: SEED_SNAPSHOT_LABEL });
    }, [autosave, props.needsInitialSave]);

    // Leaving is a save first: the preview the workspace returns to reads the
    // row, and it should show what was just drawn.
    const { onBack } = props;
    const leave = useMemo(() => {
        if (!onBack) return undefined;
        return () => {
            void autosave.saveNow().finally(onBack);
        };
    }, [autosave, onBack]);

    // The store is read for the current value rather than through a state
    // updater: an updater may run during render, and notifying the store's
    // subscribers from there is a setState-in-render on every panel.
    const togglePresent = useCallback(() => {
        const next = !store.getState().presenting;
        store.setPresenting(next);
        setPresenting(next);
        if (next) {
            setLeftOpen(false);
            setRightOpen(false);
        }
    }, [store]);

    useEffect(() => {
        if (!presenting) return;
        // Refit whenever presentation starts, so the audience sees everything.
        frame(stageSize);
    }, [presenting, stageSize, frame]);

    /** Step through pages like slides while presenting. */
    const stepPage = useCallback(
        (delta: number) => {
            const doc = store.getState().doc;
            const index = doc.pages.findIndex(p => p.id === doc.activePageId);
            const next = doc.pages[index + delta];
            if (!next) return false;
            setActivePage(store, next.id);
            // The new page has its own content; frame it before it is shown.
            requestAnimationFrame(() => frame(stageSize));
            return true;
        },
        [stageSize, frame, store]
    );

    useEffect(() => {
        if (!presenting) return;
        const onKey = (e: KeyboardEvent) => {
            if (!isActive() || e.defaultPrevented) return;
            // Claim the key only when a page actually turned; on a one-page
            // map there is nothing to turn, and the key is the Presenter's.
            if (e.key === "ArrowRight" || e.key === "PageDown" || e.key === " ") {
                if (stepPage(1)) e.preventDefault();
            } else if (e.key === "ArrowLeft" || e.key === "PageUp") {
                if (stepPage(-1)) e.preventDefault();
            }
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [presenting, stepPage, isActive]);

    const editSelection = useCallback(() => {
        const state = store.getState();
        const node = state.selection.find(s => s.kind === "node");
        if (node) {
            store.setEditing({ kind: "node", id: node.id });
            return;
        }
        const edge = state.selection.find(s => s.kind === "edge");
        if (edge) store.setEditing({ kind: "edge-label", id: edge.id, index: 0 });
    }, [store]);

    useKeyboard(store, {
        isActive,
        onSave: () => void autosave.saveNow({ snapshot: true }),
        onFind: () => setFindOpen(true),
        onCommandPalette: () => setPaletteOpen(true),
        onExport: () => setExportOpen(true),
        onTogglePresent: togglePresent,
        onShowShortcuts: () => setShortcutsOpen(true),
        onEditSelection: editSelection,
        getViewportSize: () => stageSize,
    });

    // The canvas is one right-click target. Its own handler fixes the
    // selection under the cursor first (React's delegated handler runs before
    // the document-level one), so the menu built here always acts on what
    // was clicked. Right-drags pan, and the handler swallows their event.
    const onAskAboutNode = props.onAskAboutNode;
    const aiExpand = useAiExpand(store);
    const onExpandWithAi = useCallback(
        (nodeId: string) => void aiExpand.expand(nodeId),
        [aiExpand]
    );
    const canvasTarget = useContextTarget({
        kind: "mindmap-canvas",
        label: t("contextMenu.label"),
        items: () => buildCanvasMenuItems(store, t, { onAskAboutNode, onExpandWithAi }),
    });

    const canvasCallbacks = useMemo(
        () => ({
            // The shared context-menu layer opens from the same event; the
            // canvas handler's job is only to make sure the right thing is
            // selected, which `useCanvasInteractions` already did before this.
            onContextMenuAt: () => undefined,
            onEditText: (target: { kind: "node" | "edge-label"; id: string; index?: number }) =>
                store.setEditing(target),
            onOpenComments: () => setLeftTab("comments"),
            frameTitle: t("canvas.frameTitle"),
            // A shape placed by hand should stay where it was put, so a Move or
            // Resize ends auto-arrange — with the way back one click away.
            onGestureEnd: (label: string) => {
                if (label !== "Move" && label !== "Resize") return;
                const paused = pauseAutoArrangeAfterManualMove(store);
                if (!paused) return;
                toast(t("editor.autoArrangePaused"), {
                    description: t("editor.autoArrangePausedBody"),
                    action: {
                        label: tc("actions.resume"),
                        onClick: () => setAutoLayout(store, paused),
                    },
                });
            },
        }),
        [store, t, tc]
    );

    const commands = useMemo(
        () =>
            buildCommands(
                store,
                {
                    onSave: () => void autosave.saveNow({ snapshot: true }),
                    onExport: () => setExportOpen(true),
                    onImport: () => setImportOpen(true),
                    onPublish: () => setPublishOpen(true),
                    onPresent: togglePresent,
                    onShortcuts: () => setShortcutsOpen(true),
                    onFit: () => frame(stageSize),
                    onExpandWithAi: () => void aiExpand.expand(),
                },
                t
            ),
        [aiExpand, autosave, frame, stageSize, store, togglePresent, t]
    );

    /** Screen point → world, for drops. Falls back to the viewport centre. */
    const worldPointAt = useCallback(
        (clientX?: number, clientY?: number): Point => {
            const viewport = store.getState().viewport;
            const svg = getSvgElement();
            if (!svg || clientX === undefined || clientY === undefined) {
                return viewportCentre(viewport, stageSize);
            }
            const box = svg.getBoundingClientRect();
            return {
                x: (clientX - box.left) / viewport.zoom + viewport.x,
                y: (clientY - box.top) / viewport.zoom + viewport.y,
            };
        },
        [getSvgElement, stageSize, store]
    );

    useClipboardPaste(store, () => worldPointAt(), isActive, t);

    /**
     * Drops land at the pointer: a shape dragged from the palette, image files
     * from the desktop, or a `.json` mindmap to import.
     */
    const onDrop = useCallback(
        (e: React.DragEvent<HTMLDivElement>) => {
            const shape = e.dataTransfer.getData("application/x-launchstack-shape");
            const files = Array.from(e.dataTransfer.files ?? []);
            if (!shape && files.length === 0) return;
            e.preventDefault();
            const world = worldPointAt(e.clientX, e.clientY);

            if (shape) {
                // Dropped inside a frame, it joins the frame.
                const holder = isContainer(shape as ShapeId)
                    ? null
                    : containerAt(activePage(store.getState().doc), world);
                const dropped = createNodeAt(shape as ShapeId, world, {
                    mode: docMode(store),
                    parentId: holder?.id ?? null,
                });
                const look = flowLookOf(store.getState().doc);
                const node = look ? dressBox(look, dropped, docMode(store)) : dropped;
                store.updatePage(p => ({ ...p, nodes: [...p.nodes, node] }), {
                    label: "Add shape",
                });
                if (shape.startsWith("mind-")) paintNewTopics(store, [node.id]);
                store.selectNodes([node.id]);
                // Same as placing one with the shape tool: land in the label,
                // so a dropped box asks to be named rather than sitting blank.
                if (shapeHoldsText(shape)) store.setEditing({ kind: "node", id: node.id });
                return;
            }

            const images = files.filter(isImageFile);
            if (images.length > 0) void insertImages(store, images, world, t);

            const document = files.find(f => f.name.endsWith(".json"));
            if (document) void importDocumentFile(store, document, t);
        },
        [store, worldPointAt, t]
    );

    return (
        <EditorProvider store={store} isActive={isActive}>
            <TooltipProvider delayDuration={400}>
                <div className="bg-surface flex h-full min-h-0 flex-col">
                    {!presenting && (
                        <TopBar
                            peers={presence.peers}
                            onBack={leave}
                            onSave={() => void autosave.saveNow({ snapshot: true })}
                            onExport={() => setExportOpen(true)}
                            onImport={() => setImportOpen(true)}
                            onPublish={() => setPublishOpen(true)}
                            onPresent={togglePresent}
                            onShortcuts={() => setShortcutsOpen(true)}
                            onCommandPalette={() => setPaletteOpen(true)}
                            leftPanelOpen={leftShown}
                            rightPanelOpen={rightShown}
                            depth={chromeDepth}
                            onToggleDepth={() => {
                                const next = everything ? "focus" : "everything";
                                store.setChromeDepth(next);
                                writeChromeDepth(store.getState().doc.settings.kind, next);
                            }}
                            onHistory={() => {
                                store.setChromeDepth("everything");
                                setLeftOpen(true);
                                setLeftTab("history");
                            }}
                            onCopyPresentLink={() => {
                                const url = `${window.location.origin}/employer/documents?source=m${props.mindmapId}&present=1`;
                                void navigator.clipboard.writeText(url).then(
                                    () =>
                                        toast(t("editor.presentLinkCopied"), {
                                            description: t("editor.presentLinkBody"),
                                        }),
                                    () =>
                                        toast.error(t("editor.copyLinkFailed"), {
                                            description: url,
                                        })
                                );
                            }}
                            onToggleLeft={() => setLeftOpen(v => !v)}
                            onToggleRight={() => setRightOpen(v => !v)}
                            onArranged={() => revealPage(store, stageSizeRef.current)}
                        />
                    )}

                    <div className="flex min-h-0 flex-1">
                        {!presenting && (
                            <Toolbar
                                depth={chromeDepth}
                                onOpenShapes={() => {
                                    setLeftOpen(true);
                                    setLeftTab("shapes");
                                }}
                            />
                        )}

                        {/* The rail stays a fixed strip; only the two panels and
                            the canvas share the remaining width. `autoSaveId`
                            persists the split per browser, and the explicit
                            `id`/`order` are what let a panel be unmounted by its
                            toggle and come back the same size. */}
                        <ResizablePanelGroup
                            direction="horizontal"
                            autoSaveId="mindmap-editor-panels"
                            className="min-h-0 flex-1"
                        >
                            {!presenting && leftShown && (
                                <>
                                    <ResizablePanel
                                        id="left"
                                        order={1}
                                        defaultSize={19}
                                        minSize={13}
                                        maxSize={36}
                                        className="flex min-h-0 flex-col"
                                    >
                                        <aside className="border-line bg-panel flex min-h-0 min-w-0 flex-1 flex-col border-r">
                                            <nav className="border-line flex shrink-0 border-b">
                                                <PanelTab
                                                    active={leftTab === "shapes"}
                                                    onClick={() => setLeftTab("shapes")}
                                                    icon={<Shapes className="size-3.5" />}
                                                    label={t("editor.tabs.shapes")}
                                                />
                                                <PanelTab
                                                    active={leftTab === "outline"}
                                                    onClick={() => setLeftTab("outline")}
                                                    icon={<Layers className="size-3.5" />}
                                                    label={t("editor.tabs.outline")}
                                                />
                                                <PanelTab
                                                    active={leftTab === "comments"}
                                                    onClick={() => setLeftTab("comments")}
                                                    icon={<MessageSquare className="size-3.5" />}
                                                    label={t("editor.tabs.comments")}
                                                />
                                                <PanelTab
                                                    active={leftTab === "history"}
                                                    onClick={() => setLeftTab("history")}
                                                    icon={<HistoryIcon className="size-3.5" />}
                                                    label={t("editor.tabs.history")}
                                                />
                                            </nav>
                                            <div className="min-h-0 flex-1">
                                                {leftTab === "shapes" && <ShapePalette />}
                                                {leftTab === "outline" && (
                                                    <OutlinePanel canvasSize={stageSize} />
                                                )}
                                                {leftTab === "comments" && (
                                                    <CommentsPanel
                                                        author={props.author}
                                                        canvasSize={stageSize}
                                                    />
                                                )}
                                                {leftTab === "history" && (
                                                    <HistoryPanel
                                                        mindmapId={props.mindmapId}
                                                        onRestored={autosave.setRevision}
                                                    />
                                                )}
                                            </div>
                                        </aside>
                                    </ResizablePanel>
                                    <ResizableHandle />
                                </>
                            )}

                            <ResizablePanel
                                id="canvas"
                                order={2}
                                minSize={30}
                                className="flex min-h-0"
                            >
                                <div
                                    ref={attachRegion}
                                    className="relative flex min-h-0 min-w-0 flex-1"
                                >
                                    {showSteps && !narrow && (
                                        <aside
                                            aria-label={t("flow.steps.panel.title")}
                                            className="border-line bg-panel flex min-h-0 w-[300px] shrink-0 flex-col border-r"
                                        >
                                            <StepsPanel canvasSize={stageSize} />
                                        </aside>
                                    )}
                                    {/* Too narrow to sit beside the canvas: over it, as a
                                    sheet scoped to this column — its ✕, Esc or a tap
                                    on the canvas beside it closes it. */}
                                    {flow && !presenting && narrow && (
                                        <SheetContainerProvider container={region}>
                                            <Sheet
                                                open={stepsOpen}
                                                onOpenChange={open =>
                                                    setStepsPanelOpen(store, open)
                                                }
                                            >
                                                <SheetContent
                                                    side="left"
                                                    aria-describedby={undefined}
                                                    onOpenAutoFocus={e => {
                                                        // Into the sheet, so Esc closes it, but not
                                                        // into its lines: no keyboard pops up.
                                                        e.preventDefault();
                                                        region
                                                            ?.querySelector<HTMLElement>(
                                                                "[data-slot='sheet-content']"
                                                            )
                                                            ?.focus();
                                                    }}
                                                    className="bg-panel absolute w-[min(300px,calc(100%-48px))] gap-0 p-0 sm:max-w-none"
                                                >
                                                    <SheetTitle className="sr-only">
                                                        {t("flow.steps.panel.title")}
                                                    </SheetTitle>
                                                    <StepsPanel canvasSize={stageSize} inSheet />
                                                </SheetContent>
                                            </Sheet>
                                        </SheetContainerProvider>
                                    )}
                                    <div
                                        ref={stageRef}
                                        data-mindmap-stage=""
                                        className="relative flex min-h-0 min-w-0 flex-1"
                                        onDragOver={e => {
                                            const types = e.dataTransfer.types;
                                            if (
                                                types.includes("application/x-launchstack-shape") ||
                                                types.includes("Files")
                                            ) {
                                                e.preventDefault();
                                                e.dataTransfer.dropEffect = "copy";
                                            }
                                        }}
                                        onDrop={onDrop}
                                    >
                                        <div
                                            className="flex min-h-0 min-w-0 flex-1"
                                            {...canvasTarget}
                                        >
                                            <Canvas
                                                callbacks={canvasCallbacks}
                                                peers={presence.peers}
                                                onCursorMove={presence.reportCursor}
                                            >
                                                <TextEditorOverlay />
                                            </Canvas>
                                        </div>

                                        <ConnectedStaleBanner staleBy={presence.staleBy} />

                                        <SelectionToolbar
                                            onMore={() => {
                                                store.setChromeDepth("everything");
                                                setRightOpen(true);
                                            }}
                                        />
                                        <EmptyCanvasHint
                                            canvasSize={stageSize}
                                            onPasteOutline={() => setImportOpen(true)}
                                        />
                                        {flow && !presenting && (
                                            <FlowOverlay canvasSize={stageSize} />
                                        )}

                                        <FindBar
                                            open={findOpen}
                                            onClose={() => setFindOpen(false)}
                                            canvasSize={stageSize}
                                        />

                                        {presenting &&
                                            (chromeDepth === "focus" ? (
                                                <Presenter
                                                    canvasSize={stageSize}
                                                    isActive={isActive}
                                                    onExit={togglePresent}
                                                />
                                            ) : (
                                                <PresentationControls
                                                    onExit={togglePresent}
                                                    onStep={stepPage}
                                                />
                                            ))}
                                    </div>
                                </div>
                            </ResizablePanel>

                            {!presenting && rightShown && (
                                <>
                                    <ResizableHandle />
                                    <ResizablePanel
                                        id="right"
                                        order={3}
                                        defaultSize={19}
                                        minSize={13}
                                        maxSize={36}
                                        className="flex min-h-0"
                                    >
                                        <aside className="border-line bg-panel min-h-0 min-w-0 flex-1 border-l">
                                            <Inspector />
                                        </aside>
                                    </ResizablePanel>
                                </>
                            )}
                        </ResizablePanelGroup>
                    </div>

                    {!presenting && <BottomBar canvasSize={stageSize} />}
                </div>

                <ExportDialog
                    open={exportOpen}
                    onOpenChange={setExportOpen}
                    getSvgElement={getSvgElement}
                />
                <ImportDialog open={importOpen} onOpenChange={setImportOpen} />
                <PublishDialog
                    open={publishOpen}
                    onOpenChange={setPublishOpen}
                    mindmapId={props.mindmapId}
                    defaultFolder={props.folder}
                    publishedDocumentId={publishedId}
                    onPublished={setPublishedId}
                />
                <ShortcutsDialog open={shortcutsOpen} onOpenChange={setShortcutsOpen} />
                <CommandPalette
                    open={paletteOpen}
                    onOpenChange={setPaletteOpen}
                    commands={commands}
                />
            </TooltipProvider>
        </EditorProvider>
    );
}

/**
 * The banner needs the dirty flag, which only exists inside the provider — the
 * shell that owns the store cannot read it at its own level.
 */
function ConnectedStaleBanner({ staleBy }: { staleBy: number }) {
    const dirty = useEditor(selectDirty);
    return <StaleBanner staleBy={staleBy} dirty={dirty} />;
}

/**
 * Presentation chrome: page position, prev/next and exit. Rendered only while
 * presenting, so the canvas is otherwise completely bare.
 */
function PresentationControls({
    onExit,
    onStep,
}: {
    onExit: () => void;
    onStep: (delta: number) => void;
}) {
    const t = useTranslations("mindmap.editor");
    const doc = useCommittedDoc();
    const pages = doc.pages;
    const index = pages.findIndex(p => p.id === doc.activePageId);

    return (
        <div className="border-line bg-panel shadow-2 absolute bottom-4 left-1/2 z-20 flex -translate-x-1/2 items-center gap-1 rounded-full border px-2 py-1.5">
            <button
                type="button"
                onClick={() => onStep(-1)}
                disabled={index <= 0}
                aria-label={t("previousPage")}
                className="text-ink-2 hover:bg-panel-2 flex size-7 items-center justify-center rounded-full disabled:opacity-35"
            >
                <ChevronLeft className="size-4" />
            </button>
            <span className="text-ink-3 min-w-16 text-center font-mono text-[12px] tabular-nums">
                {index + 1} / {pages.length}
            </span>
            <button
                type="button"
                onClick={() => onStep(1)}
                disabled={index >= pages.length - 1}
                aria-label={t("nextPage")}
                className="text-ink-2 hover:bg-panel-2 flex size-7 items-center justify-center rounded-full disabled:opacity-35"
            >
                <ChevronRight className="size-4" />
            </button>
            <span className="bg-line mx-1 h-4 w-px" />
            <button
                type="button"
                onClick={onExit}
                className="text-ink-2 hover:bg-panel-2 flex items-center gap-1.5 rounded-full px-2 py-1 text-[12px]"
            >
                <X className="size-3.5" />
                {t("exitPresent")}
            </button>
        </div>
    );
}

function PanelTab({
    active,
    onClick,
    icon,
    label,
}: {
    active: boolean;
    onClick: () => void;
    icon: React.ReactNode;
    label: string;
}) {
    return (
        <button
            type="button"
            onClick={onClick}
            aria-pressed={active}
            className={cn(
                "flex flex-1 flex-col items-center gap-0.5 py-1.5 text-[10px] font-medium transition-colors",
                active
                    ? "border-brand text-brand-ink border-b-2"
                    : "text-ink-3 hover:text-ink-2 border-b-2 border-transparent"
            )}
        >
            {icon}
            {label}
        </button>
    );
}
