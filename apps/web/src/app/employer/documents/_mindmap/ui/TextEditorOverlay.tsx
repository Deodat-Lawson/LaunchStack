"use client";

import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

import {
    addConnected,
    commitNodeText,
    outdentTopic,
    previewTextGrowth,
    setEdgeLabel,
} from "../model/commands";
import { activePage, nodeById, nodeLookup, removeNodes, worksAsFlow } from "../model/doc";
import { worldToScreen } from "../model/geometry";
import { labelAnchor, routeEdge, routeOptionsFor } from "../model/routing";
import { shapeTextBox } from "../model/shapes";
import { fontFamilyCss, layoutText } from "../model/text";
import type { EditorState } from "../model/store";
import type { DiagramNode } from "../model/types";
import { flowUiFor } from "../flow";
import { registerEditorField, useCommittedDoc, useEditor, useStore } from "./EditorContext";

/**
 * In-place text editing.
 *
 * A real `<textarea>` is positioned over the shape rather than making the SVG
 * text editable: that buys IME support, spellcheck, native selection and
 * undo-in-field for free, all of which a `contenteditable` on SVG text gets
 * wrong. It is styled to match the shape's own typography so the swap is
 * invisible.
 *
 * A label opens with its words selected, so typing replaces them and an arrow
 * key first adds to them.
 *
 * Enter finishes the label and does nothing else, on every shape: the topic
 * stays selected, and a second Enter (handled by `useKeyboard`) makes the next
 * one. XMind, MindNode and MindMeister all work this way, and it means Enter
 * can never hand anyone a box they did not ask for. Tab commits and adds a
 * child; ⇧Tab commits and outdents. ⇧Enter and ⌥Enter insert a newline.
 * Escape commits too.
 */

const selectEditing = (s: EditorState) => s.editing;
const selectViewport = (s: EditorState) => s.viewport;

export function TextEditorOverlay() {
    const store = useStore();
    const editing = useEditor(selectEditing);
    const viewport = useEditor(selectViewport);
    const doc = useCommittedDoc();
    const ref = useRef<HTMLTextAreaElement | null>(null);
    const [value, setValue] = useState("");
    /** Set when a keystroke already decided what happens after committing. */
    const followUp = useRef<"child" | "outdent" | null>(null);
    /** Where to put the caret after the next render (⌥Enter's newline). */
    const caretAfterRender = useRef<number | null>(null);
    /**
     * Whether this editing session has been settled (committed or cancelled).
     * Clicking the canvas clears `editing` at pointerdown, which unmounts the
     * field — and a removed element fires no blur, so `onBlur` alone silently
     * dropped everything typed. The teardown effect below settles any session
     * the DOM never got to.
     */
    const settled = useRef(true);
    const settleRef = useRef<() => void>(() => undefined);
    /**
     * The shape as it was when this session began. The box grows from it as
     * the words come in, and never drops below it (`sizeForText`).
     */
    const startNode = useRef<DiagramNode | null>(null);

    const page = activePage(doc);
    const node = editing?.kind === "node" ? nodeById(page, editing.id) : undefined;
    const edge =
        editing?.kind === "edge-label" ? page.edges.find(e => e.id === editing.id) : undefined;

    // Focus the field the moment it exists. A callback ref rather than an
    // effect, because the field can be unmounted and remounted within one
    // editing session (a gesture clears `editing` and the dblclick restores
    // it) without the effect's deps ever changing — that gap is exactly the
    // "typed into a mounted-but-unfocused field, everything vanished" bug.
    // `preventScroll` is what keeps the browser from scrolling to a field
    // whose position hasn't painted yet.
    const takeFocus = () => {
        const el = ref.current;
        if (el && document.activeElement !== el) {
            el.focus({ preventScroll: true });
            el.select();
        }
    };
    const attachRef = useCallback(
        (el: HTMLTextAreaElement | null) => {
            ref.current = el;
            // How `useKeyboard` hands a stray keystroke back to the field if
            // focus ever slips out of it mid-edit.
            registerEditorField(store, el);
            if (el && document.activeElement !== el) {
                el.focus({ preventScroll: true });
                el.select();
            }
        },
        [store]
    );

    useLayoutEffect(() => {
        if (!editing) return;
        const seed = node ? editing.seed : undefined;
        const initial =
            seed ?? (node ? node.text : edge ? (edge.labels[editing.index ?? 0]?.text ?? "") : "");
        setValue(initial);
        settled.current = false;
        startNode.current = node ? { ...node } : null;
        if (node && seed !== undefined) previewTextGrowth(store, node, seed);
        // The element is reused when the edit target changes, so the callback
        // ref won't re-fire — focus here too, and re-assert a frame later in
        // case something in the same gesture pulled focus away.
        takeFocus();
        // Opening a label selects its words, so typing replaces them: a frame
        // drawn with the Frame tool opens on "Frame", and the next keys are
        // its name. The field is on screen before React has written this
        // session's words into it (it still holds the last session's, or
        // nothing), so selecting it as it stood selected those, and the
        // write that followed left the caret after the new ones: "Frame",
        // then "FrameFulfilment". Write the words in here, then select them.
        //
        // A seed is the same case. Typing on a selected shape opens the
        // session with that keystroke as the whole label. Its keydown was
        // left to run, so the browser is about to type the same character
        // into this field: selected, the seed is replaced by it instead of
        // doubled. If nothing is delivered (jsdom, or a browser that had
        // already moved on), the seed is the keystroke.
        const el = ref.current;
        if (el) {
            el.value = initial;
            el.select();
        }
        const id = requestAnimationFrame(() => {
            takeFocus();
            // Nothing landed on the seed: put the caret after it, so the next
            // key adds to the word rather than replacing it.
            const field = ref.current;
            if (
                seed !== undefined &&
                field?.value === seed &&
                field.selectionStart === 0 &&
                field.selectionEnd === seed.length
            ) {
                field.setSelectionRange(seed.length, seed.length);
            }
        });
        return () => {
            cancelAnimationFrame(id);
            // The session is ending from outside (canvas click, target
            // switch, editor unmount) — commit what was typed before the
            // field disappears with it.
            if (!settled.current) settleRef.current();
        };
        // Re-running on every node mutation would clobber what is being typed;
        // the identity of the edit target is the only trigger that matters.
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [editing?.kind, editing?.id, editing?.index]);

    useEffect(() => {
        if (!editing) followUp.current = null;
    }, [editing]);

    // Grow the field with its content. The box has no scrollbar (`overflow:
    // hidden`), so without this, text past the shape's height is being typed
    // blind. Runs after every render; only ever grows — the commit fit is
    // what settles the final size.
    useLayoutEffect(() => {
        const el = ref.current;
        if (el && el.scrollHeight > el.clientHeight) {
            el.style.height = `${el.scrollHeight}px`;
        }
        if (el && caretAfterRender.current !== null) {
            el.setSelectionRange(caretAfterRender.current, caretAfterRender.current);
            caretAfterRender.current = null;
        }
    });

    if (!editing) return null;

    // A bare text mark is invisible on the canvas — no fill, no stroke — so an
    // empty one left behind can never be found or selected again. Editing one
    // down to nothing (or abandoning a fresh one) removes it instead.
    const removeEmptyText = () => {
        if (!node) return;
        store.updatePage(page => removeNodes(page, [node.id]), { label: "Remove empty text" });
    };

    /** Type, and the box grows to hold what was typed (see model/grow.ts). */
    const change = (next: string) => {
        setValue(next);
        if (node) previewTextGrowth(store, startNode.current ?? node, next);
    };

    const commit = () => {
        settled.current = true;
        if (editing.kind === "node" && node) {
            if (node.shape === "text" && value.trim() === "") {
                removeEmptyText();
            } else {
                commitNodeText(store, startNode.current ?? node, value);
            }
        } else if (editing.kind === "edge-label" && edge) {
            setEdgeLabel(store, edge.id, editing.index ?? 0, value);
        }
        const next = followUp.current;
        followUp.current = null;
        store.setEditing(null);
        if (next && node) {
            // Tab: a child topic on a mindmap, the next step on a flowchart.
            if (next === "child") addConnected(store, node.id);
            else if (!worksAsFlow(store.getState().doc.settings.kind)) outdentTopic(store, node.id);
        }
    };

    const cancel = () => {
        settled.current = true;
        followUp.current = null;
        if (editing.kind === "node" && node?.shape === "text" && node.text.trim() === "") {
            removeEmptyText();
        } else if (node) {
            // Whatever was typed is dropped, and with it any growth it caused.
            commitNodeText(store, startNode.current ?? node, node.text);
        }
        store.setEditing(null);
    };
    // The teardown effect reaches commit through a ref because it must run
    // the *last* render's commit — the one that saw the final keystroke.
    settleRef.current = commit;

    // -- geometry ----------------------------------------------------------

    let left = 0;
    let top = 0;
    let width = 160;
    let height = 40;
    const style = node?.textStyle ?? edge?.textStyle;
    let rotation = 0;

    if (node) {
        const box = shapeTextBox(node.shape, node.w, node.h);
        const topLeft = worldToScreen(viewport, { x: node.x + box.x, y: node.y + box.y });
        left = topLeft.x;
        width = Math.max(box.w * viewport.zoom, 40);
        rotation = node.rotation;
        // The field *is* the label while it's open — the SVG text hides, so
        // the field must sit exactly where the committed lines sit, valign
        // included, or the words visibly jump when editing starts.
        const laid = layoutText(value.length ? value : " ", node.textStyle, Math.max(box.w, 40));
        const boxH = Math.max(box.h * viewport.zoom, 24);
        const blockH = laid.height * viewport.zoom;
        const offset =
            node.textStyle.valign === "middle"
                ? (boxH - blockH) / 2
                : node.textStyle.valign === "bottom"
                  ? boxH - blockH
                  : 0;
        top = topLeft.y + offset;
        height = Math.max(blockH, node.textStyle.size * viewport.zoom * 1.2);
    } else if (edge) {
        const routed = routeEdge(
            edge,
            nodeLookup(page),
            page.nodes,
            page.edges,
            routeOptionsFor(doc.settings)
        );
        const label = edge.labels[editing.index ?? 0];
        const at = labelAnchor(routed, label?.t ?? 0.5, label?.offset ?? 0);
        const screen = worldToScreen(viewport, at);
        width = 180;
        height = 30;
        left = screen.x - width / 2;
        top = screen.y - height / 2;
    }

    if (!style) return null;
    const fontSize = style.size * viewport.zoom;

    return (
        <textarea
            ref={attachRef}
            value={value}
            onChange={e => change(e.target.value)}
            onBlur={commit}
            onKeyDown={e => {
                // Nothing typed here may reach the canvas's window shortcuts.
                // The Enter that commits is default-prevented as well, which
                // `useKeyboard` also checks: it must never go on to make a
                // sibling too.
                e.stopPropagation();
                // An IME composing a word owns Enter: it confirms the word.
                if (e.nativeEvent.isComposing) return;
                // A flowchart's own keys (`flow/keys`) get first say.
                if (
                    node &&
                    flowUiFor(store)?.onFieldKeyDown(e, { store, nodeId: node.id, commit })
                ) {
                    return;
                }
                if (e.key === "Escape") {
                    e.preventDefault();
                    // Escape means "I'm done", not "throw that away": people
                    // reach for it to finish, and losing the label they just
                    // typed is the wrong surprise. A text shape left empty is
                    // still removed, since an invisible box helps nobody.
                    followUp.current = null;
                    if (editing.kind === "node" && node?.shape === "text" && value.trim() === "") {
                        cancel();
                    } else {
                        commit();
                    }
                    return;
                }
                if (e.key === "Enter") {
                    // ⇧Enter: the textarea's own newline.
                    if (e.shiftKey) return;
                    e.preventDefault();
                    if (e.altKey) {
                        // ⌥Enter is a newline too, for hands trained on Word
                        // and Slack. The browser types nothing for it, so
                        // splice one in at the caret.
                        const el = e.currentTarget;
                        const at = el.selectionStart;
                        change(value.slice(0, at) + "\n" + value.slice(el.selectionEnd));
                        caretAfterRender.current = at + 1;
                        return;
                    }
                    // Enter (or ⌘Enter) finishes the label, and only that.
                    // The shape stays selected, so the next Enter — outside
                    // the field now — is the one that makes a sibling.
                    followUp.current = null;
                    commit();
                    if (node && !store.isSelected("node", node.id)) store.selectNodes([node.id]);
                    return;
                }
                if (e.key === "Tab") {
                    e.preventDefault();
                    followUp.current = node ? (e.shiftKey ? "outdent" : "child") : null;
                    commit();
                }
            }}
            data-mindmap-editor=""
            spellCheck
            style={{
                position: "absolute",
                left,
                top,
                width,
                height,
                transform: rotation ? `rotate(${rotation}deg)` : undefined,
                transformOrigin: "center",
                margin: 0,
                padding: 0,
                border: "none",
                outline: "none",
                resize: "none",
                overflow: "hidden",
                // In-place editing, not a floating field: the real shape shows
                // through (its own SVG label hides while this is open), so the
                // only thing this element paints is the live text and a caret.
                // A connector's label is the exception — there is a line under
                // it, which struck through the words being typed — so it gets
                // the label pill's backing, in the board's own paper colour.
                background: edge ? page.background.color : "transparent",
                borderRadius: edge ? 4 : undefined,
                caretColor: style.color,
                color: style.color,
                fontSize,
                fontFamily: fontFamilyCss(style.family),
                fontWeight: style.bold ? 700 : 400,
                fontStyle: style.italic ? "italic" : "normal",
                lineHeight: style.lineHeight,
                textAlign: style.align,
                zIndex: 20,
            }}
        />
    );
}
