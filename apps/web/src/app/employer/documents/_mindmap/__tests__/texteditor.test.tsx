/** @jest-environment jsdom */

import React from "react";
import { act, fireEvent, render } from "@testing-library/react";
import "@testing-library/jest-dom";

import { createDoc, createNode, createPage } from "../model/factory";
import { EditorStore } from "../model/store";
import { TextEditorOverlay } from "../ui/TextEditorOverlay";
import { EditorProvider } from "../ui/EditorContext";

/**
 * The in-place label editor.
 *
 * The focus assertions here pin the property that failed in the field: a
 * mounted-but-unfocused textarea eats every keystroke silently, because
 * commit rides on blur and a field that never had focus never blurs. jsdom
 * implements focus faithfully enough to assert `document.activeElement`.
 */

function mountWith(nodes: ReturnType<typeof createNode>[]) {
    const doc = createDoc("Test map", [{ ...createPage(), nodes, edges: [] }]);
    const store = new EditorStore(doc);
    const view = render(
        <EditorProvider store={store}>
            <TextEditorOverlay />
        </EditorProvider>
    );
    return { store, view };
}

function field(container: HTMLElement): HTMLTextAreaElement {
    const el = container.querySelector("textarea");
    if (!el) throw new Error("label editor not mounted");
    return el;
}

function pageNodes(store: EditorStore) {
    return store.getState().doc.pages[0]!.nodes;
}

describe("focus", () => {
    it("owns the keyboard the moment editing starts", () => {
        const node = createNode({ shape: "mind-branch", x: 10, y: 10, text: "hello" });
        const { store, view } = mountWith([node]);
        act(() => store.setEditing({ kind: "node", id: node.id }));
        expect(document.activeElement).toBe(field(view.container));
    });

    it("re-takes focus when the field remounts within one session", () => {
        // A gesture can clear `editing` and a dblclick restore it for the same
        // node without the effect deps changing — the remount must focus on
        // its own, not rely on the effect having re-run.
        const node = createNode({ shape: "mind-branch", x: 10, y: 10, text: "hello" });
        const { store, view } = mountWith([node]);
        act(() => store.setEditing({ kind: "node", id: node.id }));
        act(() => store.setEditing(null));
        expect(view.container.querySelector("textarea")).toBeNull();
        act(() => store.setEditing({ kind: "node", id: node.id }));
        expect(document.activeElement).toBe(field(view.container));
    });

    it("moves focus when the edit target changes without a remount", () => {
        const a = createNode({ shape: "mind-branch", x: 10, y: 10, text: "a" });
        const b = createNode({ shape: "mind-branch", x: 300, y: 10, text: "b" });
        const { store, view } = mountWith([a, b]);
        act(() => store.setEditing({ kind: "node", id: a.id }));
        const el = field(view.container);
        el.blur();
        act(() => store.setEditing({ kind: "node", id: b.id }));
        expect(field(view.container).value).toBe("b");
        expect(document.activeElement).toBe(field(view.container));
    });
});

describe("opening a label selects its words", () => {
    const selection = (el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd];

    it("so the next keys replace them: a new frame opens on its starter title", () => {
        // What the Frame tool makes: a frame titled "Frame", its label open.
        // The caret used to sit after the word, and typing a name gave
        // "FrameFulfilment".
        const frame = createNode({ shape: "frame", x: 10, y: 10, text: "Frame" });
        const { store, view } = mountWith([frame]);
        act(() => store.setEditing({ kind: "node", id: frame.id }));
        const el = field(view.container);
        expect(el.value).toBe("Frame");
        expect(selection(el)).toEqual([0, 5]);
    });

    it("whatever the field held from the label edited before", () => {
        // The field is reused from one label to the next. It selected what
        // the last one left in it, so only a label reopened straight after
        // being edited came up selected; any other came up with the caret at
        // its end.
        const a = createNode({ shape: "process", x: 10, y: 10, text: "Pick" });
        const b = createNode({ shape: "process", x: 300, y: 10, text: "Send the invoice" });
        const { store, view } = mountWith([a, b]);

        act(() => store.setEditing({ kind: "node", id: a.id }));
        expect(selection(field(view.container))).toEqual([0, 4]);
        fireEvent.change(field(view.container), { target: { value: "Pick and pack" } });
        act(() => store.setEditing(null));

        act(() => store.setEditing({ kind: "node", id: b.id }));
        expect(field(view.container).value).toBe("Send the invoice");
        expect(selection(field(view.container))).toEqual([0, 16]);
        act(() => store.setEditing(null));

        act(() => store.setEditing({ kind: "node", id: a.id }));
        expect(field(view.container).value).toBe("Pick and pack");
        expect(selection(field(view.container))).toEqual([0, 13]);
    });

    it("and typing over them keeps only what was typed", () => {
        const frame = createNode({ shape: "frame", x: 10, y: 10, text: "Frame" });
        const { store, view } = mountWith([frame]);
        act(() => store.setEditing({ kind: "node", id: frame.id }));
        const el = field(view.container);
        // What a browser does with a key pressed on a selection.
        el.setRangeText("Fulfilment", el.selectionStart, el.selectionEnd, "end");
        fireEvent.change(el, { target: { value: el.value } });
        fireEvent.keyDown(el, { key: "Enter" });
        expect(pageNodes(store).find(n => n.id === frame.id)?.text).toBe("Fulfilment");
    });
});

describe("commit", () => {
    it("lands pending text when the session is ended from outside", () => {
        // Clicking the canvas clears `editing` at pointerdown, unmounting the
        // field — and a removed element fires no blur. The typed words must
        // survive that teardown; losing them silently was the bug.
        const node = createNode({ shape: "mind-branch", x: 10, y: 10, text: "old" });
        const { store, view } = mountWith([node]);
        act(() => store.setEditing({ kind: "node", id: node.id }));
        fireEvent.change(field(view.container), { target: { value: "new words" } });
        act(() => store.setEditing(null));
        expect(pageNodes(store).find(n => n.id === node.id)!.text).toBe("new words");
    });

    it("commits on Escape, and does not commit the settled session a second time", () => {
        // Escape means "done", not "throw that away": people reach for it to
        // finish, and losing a label they just typed is the wrong surprise.
        const node = createNode({ shape: "mind-branch", x: 10, y: 10, text: "old" });
        const { store, view } = mountWith([node]);
        act(() => store.setEditing({ kind: "node", id: node.id }));
        fireEvent.change(field(view.container), { target: { value: "kept" } });
        fireEvent.keyDown(field(view.container), { key: "Escape" });
        expect(pageNodes(store).find(n => n.id === node.id)!.text).toBe("kept");
        expect(store.getState().editing).toBeNull();

        // Ending the session from outside must not write it again.
        const commits = store.getState().commitId;
        act(() => store.setEditing(null));
        expect(store.getState().commitId).toBe(commits);
    });
});

describe("text marks", () => {
    it("fits the box to the words on commit", () => {
        const mark = createNode({ shape: "text", x: 10, y: 10, w: 180, h: 44, text: "" });
        const { store, view } = mountWith([mark]);
        act(() => store.setEditing({ kind: "node", id: mark.id }));
        const el = field(view.container);
        fireEvent.change(el, { target: { value: "one\ntwo\nthree\nfour\nfive\nsix" } });
        fireEvent.blur(el);
        const after = pageNodes(store).find(n => n.id === mark.id)!;
        expect(after.text).toBe("one\ntwo\nthree\nfour\nfive\nsix");
        expect(after.h).toBeGreaterThan(44);
    });
});

describe("boxes grow with their words", () => {
    it("grows a box while typing, and keeps the size on commit", () => {
        const box = createNode({ shape: "rectangle", x: 10, y: 10, w: 160, h: 90, text: "" });
        const { store, view } = mountWith([box]);
        act(() => store.setEditing({ kind: "node", id: box.id }));
        const el = field(view.container);
        fireEvent.change(el, { target: { value: "one\ntwo\nthree\nfour\nfive\nsix" } });
        // Already grown before the label is finished: the box is what you see.
        const live = pageNodes(store).find(n => n.id === box.id)!;
        expect(live.h).toBeGreaterThan(90);
        expect(live.w).toBe(160);
        fireEvent.blur(el);
        const after = pageNodes(store).find(n => n.id === box.id)!;
        expect(after.text).toBe("one\ntwo\nthree\nfour\nfive\nsix");
        expect(after.h).toBe(live.h);
        // Centred text grows on both sides, so the box keeps its centre line.
        expect(after.y + after.h / 2).toBeCloseTo(10 + 90 / 2, 5);
    });

    it("gives back the drawn size when the words are deleted", () => {
        const box = createNode({ shape: "rectangle", x: 10, y: 10, w: 160, h: 90, text: "" });
        const { store, view } = mountWith([box]);
        act(() => store.setEditing({ kind: "node", id: box.id }));
        const el = field(view.container);
        fireEvent.change(el, { target: { value: "a long label that runs well past the box" } });
        expect(pageNodes(store).find(n => n.id === box.id)!.w).toBeGreaterThan(160);
        fireEvent.change(el, { target: { value: "ok" } });
        const back = pageNodes(store).find(n => n.id === box.id)!;
        expect([back.x, back.y, back.w, back.h]).toEqual([10, 10, 160, 90]);
        fireEvent.blur(el);
    });

    it("takes the words and the growth back in one undo", () => {
        const box = createNode({ shape: "rectangle", x: 10, y: 10, w: 160, h: 90, text: "" });
        const { store, view } = mountWith([box]);
        act(() => store.setEditing({ kind: "node", id: box.id }));
        const el = field(view.container);
        fireEvent.change(el, { target: { value: "one" } });
        fireEvent.change(el, { target: { value: "one\ntwo\nthree\nfour\nfive\nsix" } });
        fireEvent.blur(el);
        expect(pageNodes(store).find(n => n.id === box.id)!.h).toBeGreaterThan(90);
        act(() => store.undo());
        const undone = pageNodes(store).find(n => n.id === box.id)!;
        expect(undone.text).toBe("");
        expect([undone.x, undone.y, undone.w, undone.h]).toEqual([10, 10, 160, 90]);
    });

    it("leaves the box alone when the label is opened and closed unchanged", () => {
        const box = createNode({
            shape: "rectangle",
            x: 10,
            y: 10,
            w: 60,
            h: 40,
            text: "words that overflow this little box",
        });
        const { store, view } = mountWith([box]);
        act(() => store.setEditing({ kind: "node", id: box.id }));
        fireEvent.blur(field(view.container));
        const after = pageNodes(store).find(n => n.id === box.id)!;
        expect([after.w, after.h]).toEqual([60, 40]);
    });
});

describe("text marks, continued", () => {
    it("evaporates when committed empty", () => {
        // A bare text mark has no fill and no stroke: an empty one can never
        // be seen or selected again, so nothing may leave one behind.
        const mark = createNode({ shape: "text", x: 10, y: 10, text: "" });
        const { store, view } = mountWith([mark]);
        act(() => store.setEditing({ kind: "node", id: mark.id }));
        fireEvent.blur(field(view.container));
        expect(pageNodes(store).find(n => n.id === mark.id)).toBeUndefined();
    });

    it("evaporates when a fresh one is cancelled", () => {
        const mark = createNode({ shape: "text", x: 10, y: 10, text: "" });
        const { store, view } = mountWith([mark]);
        act(() => store.setEditing({ kind: "node", id: mark.id }));
        fireEvent.keyDown(field(view.container), { key: "Escape" });
        expect(pageNodes(store).find(n => n.id === mark.id)).toBeUndefined();
    });

    it("survives cancel once it has words", () => {
        const mark = createNode({ shape: "text", x: 10, y: 10, text: "keep me" });
        const { store, view } = mountWith([mark]);
        act(() => store.setEditing({ kind: "node", id: mark.id }));
        fireEvent.keyDown(field(view.container), { key: "Escape" });
        const after = pageNodes(store).find(n => n.id === mark.id)!;
        expect(after.text).toBe("keep me");
    });
});
