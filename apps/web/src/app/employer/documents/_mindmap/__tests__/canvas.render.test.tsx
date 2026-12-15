/** @jest-environment jsdom */

import React from "react";
import { act, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import "@testing-library/jest-dom";

import { TooltipProvider } from "~/components/ui/tooltip";

import { createEdge, createNode, createPage } from "../model/factory";
import { createDoc } from "../model/factory";
import { EditorStore } from "../model/store";
import type { MindmapDoc } from "../model/types";
import { Canvas } from "../ui/Canvas";
import { EditorProvider } from "../ui/EditorContext";
import { Inspector, PageSettings } from "../ui/Inspector";
import { OutlinePanel } from "../ui/OutlinePanel";
import { ShapePalette } from "../ui/ShapePalette";
import { Toolbar } from "../ui/Toolbar";

/**
 * Rendering and interaction tests for the editor surface.
 *
 * jsdom has no layout engine, so `getBoundingClientRect` is stubbed to a fixed
 * canvas box — that is what makes screen↔world conversion deterministic and
 * lets pointer gestures be asserted at all. Everything else is the real
 * components against the real store.
 */

const CANVAS_BOX = { x: 0, y: 0, width: 1000, height: 700 };

beforeAll(() => {
    // jsdom reports every element as 0×0; the canvas needs a real box.
    Element.prototype.getBoundingClientRect = function getBoundingClientRect() {
        return {
            x: CANVAS_BOX.x,
            y: CANVAS_BOX.y,
            left: CANVAS_BOX.x,
            top: CANVAS_BOX.y,
            width: CANVAS_BOX.width,
            height: CANVAS_BOX.height,
            right: CANVAS_BOX.x + CANVAS_BOX.width,
            bottom: CANVAS_BOX.y + CANVAS_BOX.height,
            toJSON: () => ({}),
        } as DOMRect;
    };
    global.ResizeObserver = class {
        observe() {
            /* jsdom never resizes */
        }
        unobserve() {
            /* no-op */
        }
        disconnect() {
            /* no-op */
        }
    } as unknown as typeof ResizeObserver;
    // Pointer capture is not implemented in jsdom.
    Element.prototype.setPointerCapture = function setPointerCapture() {
        /* no-op */
    };
    Element.prototype.releasePointerCapture = function releasePointerCapture() {
        /* no-op */
    };
    Element.prototype.hasPointerCapture = function hasPointerCapture() {
        return false;
    };
});

function sampleDoc(): MindmapDoc {
    const root = createNode({
        shape: "mind-root",
        x: 100,
        y: 100,
        w: 200,
        h: 80,
        text: "Central idea",
    });
    const child = createNode({
        shape: "mind-branch",
        x: 400,
        y: 120,
        w: 160,
        h: 56,
        text: "First branch",
    });
    return createDoc("Test map", [
        {
            ...createPage(),
            nodes: [root, child],
            edges: [
                createEdge({
                    from: { nodeId: root.id, port: "auto" },
                    to: { nodeId: child.id, port: "auto" },
                    label: "leads to",
                }),
            ],
        },
    ]);
}

function mount(doc = sampleDoc()) {
    const store = new EditorStore(doc);
    // A 1:1 viewport anchored at the origin makes world coordinates equal
    // client coordinates, so gestures below can be written in world terms.
    store.setViewport({ x: 0, y: 0, zoom: 1 });
    const callbacks = { onContextMenuAt: jest.fn(), onEditText: jest.fn() };

    const view = render(
        <TooltipProvider>
            <EditorProvider store={store}>
                <Canvas callbacks={callbacks} />
                <Inspector />
                <OutlinePanel canvasSize={{ w: 1000, h: 700 }} />
            </EditorProvider>
        </TooltipProvider>
    );
    return { store, view, callbacks, doc };
}

function svgOf(container: HTMLElement): SVGSVGElement {
    const svg = container.querySelector("svg");
    if (!svg) throw new Error("canvas svg not found");
    return svg;
}

/** jsdom's PointerEvent is incomplete; build the fields the handlers read. */
function pointer(type: string, x: number, y: number, init: PointerEventInit = {}) {
    return new MouseEvent(type, {
        bubbles: true,
        cancelable: true,
        clientX: x,
        clientY: y,
        ...init,
    }) as unknown as PointerEvent;
}

/**
 * jsdom does no hit testing: an event dispatched on the `<svg>` always reports
 * the `<svg>` as its target, whatever the coordinates say. The interaction
 * layer identifies what was grabbed from `event.target`, exactly as a browser
 * delivers it — so gestures here must start on the element being grabbed and
 * bubble up, which is what a real pointerdown does.
 */
function pressOn(element: Element, from: [number, number], init: PointerEventInit = {}): void {
    act(() => {
        element.dispatchEvent(
            pointer("pointerdown", from[0], from[1], { button: 0, buttons: 1, ...init })
        );
    });
}

function moveAndRelease(svg: SVGSVGElement, to: [number, number]): void {
    act(() => {
        svg.dispatchEvent(pointer("pointermove", to[0], to[1], { buttons: 1 }));
    });
    act(() => {
        svg.dispatchEvent(pointer("pointerup", to[0], to[1], { buttons: 0 }));
    });
}

function drag(
    svg: SVGSVGElement,
    origin: Element,
    from: [number, number],
    to: [number, number]
): void {
    pressOn(origin, from);
    moveAndRelease(svg, to);
}

/** The rendered hit target for a node, as the canvas emits it. */
function nodeElement(container: HTMLElement, id: string): Element {
    const el = container.querySelector(`[data-node-id="${id}"]`);
    if (!el) throw new Error(`node ${id} is not rendered`);
    return el;
}

describe("canvas rendering", () => {
    it("draws every shape with a hit target carrying its id", () => {
        const { view, doc } = mount();
        const svg = svgOf(view.container);
        for (const node of doc.pages[0]!.nodes) {
            expect(svg.querySelector(`[data-node-id="${node.id}"]`)).not.toBeNull();
        }
    });

    it("draws connectors with their own hit target", () => {
        const { view, doc } = mount();
        const svg = svgOf(view.container);
        const edge = doc.pages[0]!.edges[0]!;
        expect(svg.querySelector(`[data-edge-id="${edge.id}"]`)).not.toBeNull();
    });

    it("renders shape labels as SVG text", () => {
        const { view } = mount();
        expect(within(view.container).getAllByText("Central idea").length).toBeGreaterThan(0);
        expect(within(view.container).getAllByText("First branch").length).toBeGreaterThan(0);
    });

    it("renders connector labels", () => {
        const { view } = mount();
        expect(within(view.container).getAllByText("leads to").length).toBeGreaterThan(0);
    });

    it("emits no NaN into any path", () => {
        const { view } = mount();
        for (const path of Array.from(view.container.querySelectorAll("path"))) {
            expect(path.getAttribute("d") ?? "").not.toMatch(/NaN/);
        }
    });
});

describe("selection", () => {
    it("selects a shape on click and shows its resize handles", () => {
        const { store, view, doc } = mount();
        const svg = svgOf(view.container);
        const root = doc.pages[0]!.nodes[0]!;

        pressOn(nodeElement(view.container, root.id), [root.x + 20, root.y + 20]);
        act(() => {
            svg.dispatchEvent(pointer("pointerup", root.x + 20, root.y + 20, { buttons: 0 }));
        });

        expect(store.selectedNodeIds()).toEqual([root.id]);
        // 8 grips + the rotation grip + 4 invisible edge bands (each side of
        // the outline resizes too, Lucid-style).
        expect(view.container.querySelectorAll("[data-handle]").length).toBe(13);
        expect(
            view.container.querySelectorAll("rect[data-handle='e'][fill='transparent']").length
        ).toBe(1);
    });

    it("adds to the selection with shift-click", () => {
        const { store, view, doc } = mount();
        const svg = svgOf(view.container);
        const [root, child] = doc.pages[0]!.nodes;

        pressOn(nodeElement(view.container, root!.id), [root!.x + 20, root!.y + 20]);
        act(() => {
            svg.dispatchEvent(pointer("pointerup", root!.x + 20, root!.y + 20, { buttons: 0 }));
        });
        pressOn(nodeElement(view.container, child!.id), [child!.x + 20, child!.y + 20], {
            shiftKey: true,
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", child!.x + 20, child!.y + 20, { buttons: 0 }));
        });

        expect(store.selectedNodeIds().sort()).toEqual([root!.id, child!.id].sort());
    });

    it("clears the selection when the canvas background is clicked", () => {
        const { store, view, doc } = mount();
        const svg = svgOf(view.container);
        store.selectNodes([doc.pages[0]!.nodes[0]!.id]);

        act(() => {
            svg.dispatchEvent(pointer("pointerdown", 900, 600, { button: 0, buttons: 1 }));
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", 900, 600, { buttons: 0 }));
        });

        expect(store.selectedNodeIds()).toEqual([]);
    });

    it("marquee-selects everything it covers", () => {
        const { store, view, doc } = mount();
        const svg = svgOf(view.container);

        // Starting on the background is what makes this a marquee.
        drag(svg, svg, [20, 20], [900, 600]);

        expect(store.selectedNodeIds().sort()).toEqual(doc.pages[0]!.nodes.map(n => n.id).sort());
    });
});

describe("dragging", () => {
    it("moves the selected shape and records one undo entry", () => {
        const { store, view, doc } = mount();
        const svg = svgOf(view.container);
        const root = doc.pages[0]!.nodes[0]!;

        drag(
            svg,
            nodeElement(view.container, root.id),
            [root.x + 20, root.y + 20],
            [root.x + 120, root.y + 20]
        );

        const moved = store.getState().doc.pages[0]!.nodes.find(n => n.id === root.id)!;
        expect(moved.x).toBeGreaterThan(root.x);
        expect(store.getState().canUndo).toBe(true);

        store.undo();
        const restored = store.getState().doc.pages[0]!.nodes.find(n => n.id === root.id)!;
        expect(restored.x).toBe(root.x);
    });

    it("snaps a dragged shape to the grid", () => {
        const { store, view, doc } = mount();
        const svg = svgOf(view.container);
        const root = doc.pages[0]!.nodes[0]!;

        drag(
            svg,
            nodeElement(view.container, root.id),
            [root.x + 20, root.y + 20],
            [root.x + 20 + 103, root.y + 20]
        );

        const moved = store.getState().doc.pages[0]!.nodes.find(n => n.id === root.id)!;
        expect(moved.x % store.getState().doc.settings.gridSize).toBe(0);
    });

    it("does not move a locked shape", () => {
        const doc = sampleDoc();
        doc.pages[0]!.nodes[0]!.locked = true;
        const { store, view } = mount(doc);
        const svg = svgOf(view.container);
        const root = doc.pages[0]!.nodes[0]!;

        // A locked shape has pointer events disabled, so the press lands on the
        // canvas — but drive it through the shape's own element anyway to prove
        // the guard, not just the CSS.
        drag(
            svg,
            nodeElement(view.container, root.id),
            [root.x + 20, root.y + 20],
            [root.x + 200, root.y + 20]
        );

        const after = store.getState().doc.pages[0]!.nodes[0]!;
        expect(after.x).toBe(root.x);
        expect(store.selectedNodeIds()).toEqual([]);
    });

    describe("a locked shape's padlock", () => {
        // A locked shape takes no pointer, so it could not be selected, and
        // the lock toggle only acts on the selection: undo was the way back.
        function lockedRoot() {
            const doc = sampleDoc();
            doc.pages[0]!.nodes[0]!.locked = true;
            const mounted = mount(doc);
            const root = doc.pages[0]!.nodes[0]!;
            const at: [number, number] = [root.x + root.w - 9, root.y + 10];
            const padlock = () => mounted.view.container.querySelector("[data-unlock]");
            const locked = () => mounted.store.getState().doc.pages[0]!.nodes[0]!.locked;
            return { ...mounted, svg: svgOf(mounted.view.container), root, at, padlock, locked };
        }

        /** A click: press on the element, release where it was pressed. */
        function release(svg: SVGSVGElement, at: [number, number], init: PointerEventInit = {}) {
            act(() => {
                svg.dispatchEvent(pointer("pointerup", at[0], at[1], { buttons: 0, ...init }));
            });
        }

        it("unlocks the shape on a click, selects it, and takes one undo to lock it again", () => {
            const { store, view, svg, root, at, padlock, locked } = lockedRoot();
            expect(view.container.querySelectorAll("[data-unlock]")).toHaveLength(1);
            expect(padlock()).toHaveAttribute("data-unlock", root.id);
            // Its tooltip, and its name to a screen reader.
            expect(padlock()!.querySelector("title")).toHaveTextContent("Unlock");

            pressOn(padlock()!, at);
            // Decided on release, like any click.
            expect(locked()).toBe(true);
            release(svg, at);

            expect(locked()).toBe(false);
            expect(store.selectedNodeIds()).toEqual([root.id]);
            expect(padlock()).toBeNull();

            act(() => store.undo());
            expect(locked()).toBe(true);
            expect(padlock()).not.toBeNull();
        });

        it("is painted with its shape, so a box drawn over that corner takes the press", () => {
            // Drawn with the rest of the chrome, above every shape, it
            // unlocked a backdrop when the box in front of it was pressed.
            const { view, doc, root, padlock } = lockedRoot();
            const later = doc.pages[0]!.nodes[1]!;
            const before = Node.DOCUMENT_POSITION_FOLLOWING;
            const own = nodeElement(view.container, root.id);
            const over = nodeElement(view.container, later.id);
            expect(own.compareDocumentPosition(padlock()!) & before).toBeTruthy();
            expect(padlock()!.compareDocumentPosition(over) & before).toBeTruthy();
            // Not part of the picture: an export leaves it out.
            expect(padlock()!.closest('[data-export="omit"]')).not.toBeNull();
        });

        it("leaves the lock alone when the press travels, or is a pan or a right-click", () => {
            const { svg, at, padlock, locked, store } = lockedRoot();

            pressOn(padlock()!, at);
            moveAndRelease(svg, [at[0] + 60, at[1] + 30]);
            expect(locked()).toBe(true);

            // The middle button pans.
            pressOn(padlock()!, at, { button: 1, buttons: 4 });
            release(svg, at, { button: 1 });
            expect(locked()).toBe(true);

            // The right button pans, or opens the canvas's menu.
            pressOn(padlock()!, at, { button: 2, buttons: 2 });
            release(svg, at, { button: 2 });
            expect(locked()).toBe(true);

            // Ctrl and a click is the Mac's right-click; Shift and Cmd add to
            // the selection. None of them is a click on the padlock.
            for (const held of [{ ctrlKey: true }, { shiftKey: true }, { metaKey: true }]) {
                pressOn(padlock()!, at, held);
                release(svg, at, held);
                expect(locked()).toBe(true);
            }
            expect(store.selectedNodeIds()).toEqual([]);
            expect(store.getState().canUndo).toBe(false);
        });

        it("ignores the double-click whose second click lands on the shape it just unlocked", () => {
            const { svg, view, root, at, padlock, locked, callbacks } = lockedRoot();
            const shape = () => nodeElement(view.container, root.id);
            const click = (element: Element) => {
                pressOn(element, at);
                release(svg, at);
            };
            const dblclick = () =>
                act(() => {
                    shape().dispatchEvent(
                        new MouseEvent("dblclick", {
                            bubbles: true,
                            cancelable: true,
                            clientX: at[0],
                            clientY: at[1],
                        })
                    );
                });

            // Two clicks on the padlock. The first unlocks; the padlock is
            // gone, so the second lands on the shape. Only the unlock happens,
            // however slow the system lets a double-click be.
            click(padlock()!);
            expect(locked()).toBe(false);
            click(shape());
            dblclick();
            expect(callbacks.onEditText).not.toHaveBeenCalled();

            // A double-click of its own on the very same spot opens the label.
            click(shape());
            click(shape());
            dblclick();
            expect(callbacks.onEditText).toHaveBeenCalledWith({ kind: "node", id: root.id });
        });

        it("does not swallow a double-click on another shape straight after an unlock", () => {
            const { svg, view, doc, at, padlock, locked, callbacks } = lockedRoot();
            const other = doc.pages[0]!.nodes[1]!;
            const there: [number, number] = [other.x + 20, other.y + 20];
            const otherShape = () => nodeElement(view.container, other.id);

            pressOn(padlock()!, at);
            release(svg, at);
            expect(locked()).toBe(false);

            for (let i = 0; i < 2; i++) {
                pressOn(otherShape(), there);
                release(svg, there);
            }
            act(() => {
                otherShape().dispatchEvent(
                    new MouseEvent("dblclick", {
                        bubbles: true,
                        cancelable: true,
                        clientX: there[0],
                        clientY: there[1],
                    })
                );
            });
            expect(callbacks.onEditText).toHaveBeenCalledWith({ kind: "node", id: other.id });
        });

        it("is no target while a tool is armed or the canvas is presenting", () => {
            const { store, padlock } = lockedRoot();
            act(() => store.setTool("shape", "process" as never));
            expect(padlock()).toBeNull();
            act(() => store.setTool("select"));
            expect(padlock()).not.toBeNull();
            act(() => store.setPresenting(true));
            expect(padlock()).toBeNull();
        });
    });

    it("draws a connector when dragged out of a port", () => {
        const { store, view, doc } = mount();
        const svg = svgOf(view.container);
        const root = doc.pages[0]!.nodes[0]!;
        store.selectNodes([root.id]);
        view.rerender(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <Canvas callbacks={{ onContextMenuAt: jest.fn(), onEditText: jest.fn() }} />
                </EditorProvider>
            </TooltipProvider>
        );

        const port = svgOf(view.container).querySelector(
            `[data-node-id="${root.id}"][data-port="e"] circle`
        );
        expect(port).not.toBeNull();

        act(() => {
            port!.dispatchEvent(
                pointer("pointerdown", root.x + root.w, root.y + root.h / 2, {
                    button: 0,
                    buttons: 1,
                })
            );
        });
        act(() => {
            svg.dispatchEvent(pointer("pointermove", 700, 400, { buttons: 1 }));
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", 700, 400, { buttons: 0 }));
        });

        const page = store.getState().doc.pages[0]!;
        // Dragging into empty space creates the target topic and the connector.
        expect(page.nodes).toHaveLength(3);
        expect(page.edges).toHaveLength(2);
    });

    it("leaves the connector dangling from a non-topic shape instead of inventing a box", () => {
        // The mindmap drag-out gesture is wrong for a flowchart: missing the
        // drop target there must not create a node — the arrow stays, with a
        // free endpoint that can be re-dragged onto the intended shape.
        const box = createNode({ shape: "rectangle", x: 100, y: 100, w: 160, h: 90, text: "A" });
        const doc = createDoc("Flow", [{ ...createPage(), nodes: [box], edges: [] }]);
        const { store, view } = mount(doc);
        const svg = svgOf(view.container);
        store.selectNodes([box.id]);
        view.rerender(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <Canvas callbacks={{ onContextMenuAt: jest.fn(), onEditText: jest.fn() }} />
                </EditorProvider>
            </TooltipProvider>
        );

        const port = svgOf(view.container).querySelector(
            `[data-node-id="${box.id}"][data-port="e"] circle`
        );
        expect(port).not.toBeNull();

        act(() => {
            port!.dispatchEvent(
                pointer("pointerdown", box.x + box.w, box.y + box.h / 2, {
                    button: 0,
                    buttons: 1,
                })
            );
        });
        act(() => {
            svg.dispatchEvent(pointer("pointermove", 700, 400, { buttons: 1 }));
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", 700, 400, { buttons: 0 }));
        });

        const page = store.getState().doc.pages[0]!;
        expect(page.nodes).toHaveLength(1);
        expect(page.edges).toHaveLength(1);
        expect(page.edges[0]!.to).toEqual({ point: { x: 700, y: 400 } });
    });

    it("binds the connector to the shape it is dropped on", () => {
        // The regression: the svg holds pointer capture during the drag, so
        // `e.target` was the svg on every move, the hover hit-test never saw
        // the shape underneath, and a drop "onto" a shape landed as a free
        // point sitting on top of it — the arrow then stayed behind when the
        // shape moved.
        const a = createNode({ shape: "rectangle", x: 100, y: 100, w: 160, h: 90, text: "A" });
        const b = createNode({ shape: "rectangle", x: 500, y: 300, w: 160, h: 90, text: "B" });
        const doc = createDoc("Flow", [{ ...createPage(), nodes: [a, b], edges: [] }]);
        const { store, view } = mount(doc);
        const svg = svgOf(view.container);
        store.selectNodes([a.id]);
        view.rerender(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <Canvas callbacks={{ onContextMenuAt: jest.fn(), onEditText: jest.fn() }} />
                </EditorProvider>
            </TooltipProvider>
        );

        const port = svgOf(view.container).querySelector(
            `[data-node-id="${a.id}"][data-port="e"] circle`
        );
        expect(port).not.toBeNull();

        act(() => {
            port!.dispatchEvent(
                pointer("pointerdown", a.x + a.w, a.y + a.h / 2, { button: 0, buttons: 1 })
            );
        });
        act(() => {
            // jsdom has no elementFromPoint, so the handler falls back to the
            // event's own target — dispatching the move on B is the honest
            // stand-in for the pointer being over B.
            nodeElement(view.container, b.id).dispatchEvent(
                pointer("pointermove", b.x + b.w / 2, b.y + b.h / 2, { buttons: 1 })
            );
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", b.x + b.w / 2, b.y + b.h / 2, { buttons: 0 }));
        });

        const page = store.getState().doc.pages[0]!;
        expect(page.nodes).toHaveLength(2);
        expect(page.edges).toHaveLength(1);
        // Dropped on B's body, so joined by the sides facing each other: the
        // dot it left from was only a handle (pinned, a drag from a right-hand
        // dot to a box on the left ran back through its own box).
        expect(page.edges[0]!.from).toEqual({ nodeId: a.id, port: "auto" });
        expect(page.edges[0]!.to).toEqual({ nodeId: b.id, port: "auto" });
        // And the new connector is what is selected, so Delete takes it back.
        expect(store.getState().selection).toEqual([{ kind: "edge", id: page.edges[0]!.id }]);
    });

    it("makes nothing when a dot is clicked without dragging — it selects the box", () => {
        // A plain click on a dot used to mint a connected twin (Lucid's
        // click-a-port). The dots reach a few pixels into the shape, so
        // clicking near a box's edge to select it made a new box nobody
        // asked for. Tab and the toolbar's + add the next step instead.
        const box = createNode({ shape: "rectangle", x: 100, y: 100, w: 160, h: 90, text: "A" });
        const doc = createDoc("Flow", [{ ...createPage(), nodes: [box], edges: [] }]);
        const { store, view } = mount(doc);
        const svg = svgOf(view.container);
        store.selectNodes([box.id]);
        view.rerender(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <Canvas callbacks={{ onContextMenuAt: jest.fn(), onEditText: jest.fn() }} />
                </EditorProvider>
            </TooltipProvider>
        );

        const port = svgOf(view.container).querySelector(
            `[data-node-id="${box.id}"][data-port="e"] circle`
        );
        expect(port).not.toBeNull();

        act(() => {
            port!.dispatchEvent(
                pointer("pointerdown", box.x + box.w, box.y + box.h / 2, {
                    button: 0,
                    buttons: 1,
                })
            );
        });
        act(() => {
            svg.dispatchEvent(
                pointer("pointerup", box.x + box.w, box.y + box.h / 2, { buttons: 0 })
            );
        });

        const page = store.getState().doc.pages[0]!;
        expect(page.nodes).toHaveLength(1);
        expect(page.edges).toHaveLength(0);
        expect(store.selectedNodeIds()).toEqual([box.id]);
        expect(store.getState().canUndo).toBe(false);
    });

    it("treats a press just inside a box's edge as a press on the box", () => {
        const box = createNode({ shape: "rectangle", x: 100, y: 100, w: 160, h: 90, text: "A" });
        const doc = createDoc("Flow", [{ ...createPage(), nodes: [box], edges: [] }]);
        const { store, view } = mount(doc);
        const svg = svgOf(view.container);
        store.selectNodes([box.id]);
        view.rerender(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <Canvas callbacks={{ onContextMenuAt: jest.fn(), onEditText: jest.fn() }} />
                </EditorProvider>
            </TooltipProvider>
        );
        // The dot's hit circle reaches into the box; 7px in is the box.
        const port = svgOf(view.container).querySelector(
            `[data-node-id="${box.id}"][data-port="e"] circle`
        );
        act(() => {
            port!.dispatchEvent(
                pointer("pointerdown", box.x + box.w - 7, box.y + box.h / 2, {
                    button: 0,
                    buttons: 1,
                })
            );
        });
        act(() => {
            svg.dispatchEvent(
                pointer("pointermove", box.x + box.w + 53, box.y + 5, { buttons: 1 })
            );
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", box.x + box.w + 53, box.y + 5, { buttons: 0 }));
        });
        const page = store.getState().doc.pages[0]!;
        // Moved, not connected.
        expect(page.edges).toHaveLength(0);
        expect(page.nodes[0]!.x).not.toBe(box.x);
    });

    it("attaches a connector released just short of a box to that box", () => {
        const a = createNode({ shape: "rectangle", x: 100, y: 100, w: 160, h: 90, text: "A" });
        const b = createNode({ shape: "rectangle", x: 500, y: 100, w: 160, h: 90, text: "B" });
        const doc = createDoc("Flow", [{ ...createPage(), nodes: [a, b], edges: [] }]);
        const { store, view } = mount(doc);
        const svg = svgOf(view.container);
        store.selectNodes([a.id]);
        view.rerender(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <Canvas callbacks={{ onContextMenuAt: jest.fn(), onEditText: jest.fn() }} />
                </EditorProvider>
            </TooltipProvider>
        );
        const port = svgOf(view.container).querySelector(
            `[data-node-id="${a.id}"][data-port="e"] circle`
        );
        act(() => {
            port!.dispatchEvent(
                pointer("pointerdown", a.x + a.w, a.y + a.h / 2, { button: 0, buttons: 1 })
            );
        });
        // 15px short of B's left edge, over empty canvas.
        act(() => {
            svg.dispatchEvent(pointer("pointermove", b.x - 15, b.y + 40, { buttons: 1 }));
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", b.x - 15, b.y + 40, { buttons: 0 }));
        });
        const page = store.getState().doc.pages[0]!;
        expect(page.edges).toHaveLength(1);
        expect(page.edges[0]!.to).toEqual({ nodeId: b.id, port: "auto" });
    });
});

describe("right button", () => {
    it("pans the canvas with a right-drag, no menu", () => {
        const { store, view, callbacks } = mount();
        const svg = svgOf(view.container);
        act(() => {
            svg.dispatchEvent(pointer("pointerdown", 500, 300, { button: 2, buttons: 2 }));
        });
        act(() => {
            svg.dispatchEvent(pointer("pointermove", 560, 340, { buttons: 2 }));
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", 560, 340, { button: 2, buttons: 0 }));
        });
        const viewport = store.getState().viewport;
        expect({ x: viewport.x, y: viewport.y }).not.toEqual({ x: 0, y: 0 });
        expect(callbacks.onContextMenuAt).not.toHaveBeenCalled();
    });

    it("opens the context menu on a right-click that never travelled", () => {
        const { callbacks, view } = mount();
        const svg = svgOf(view.container);
        act(() => {
            svg.dispatchEvent(pointer("pointerdown", 500, 300, { button: 2, buttons: 2 }));
        });
        act(() => {
            svg.dispatchEvent(pointer("pointerup", 500, 300, { button: 2, buttons: 0 }));
        });
        expect(callbacks.onContextMenuAt).toHaveBeenCalledWith(
            { x: 500, y: 300 },
            { kind: "canvas" }
        );
    });
});

describe("double-click", () => {
    /**
     * The browser fires `dblclick` on the nearest common inclusive ancestor of
     * the two clicks' targets. Selecting a shape on the first click re-renders
     * the canvas and swaps the element under the cursor, so the two targets
     * differ and the reported target is the `<svg>` — which is why this used to
     * conclude "empty canvas" and drop a new topic on the shape being renamed.
     */
    function doubleClickReportedOnSvg(
        container: HTMLElement,
        grabbed: Element,
        at: [number, number]
    ) {
        const svg = svgOf(container);
        pressOn(grabbed, at);
        act(() => {
            svg.dispatchEvent(pointer("pointerup", at[0], at[1], { buttons: 0 }));
        });
        act(() => {
            svg.dispatchEvent(
                new MouseEvent("dblclick", {
                    bubbles: true,
                    cancelable: true,
                    clientX: at[0],
                    clientY: at[1],
                })
            );
        });
    }

    it("edits the shape under the pointer, and adds nothing", () => {
        const { view, doc, callbacks, store } = mount();
        const node = doc.pages[0]!.nodes[0]!;
        const before = store.getState().doc.pages[0]!.nodes.length;

        doubleClickReportedOnSvg(view.container, nodeElement(view.container, node.id), [200, 140]);

        expect(callbacks.onEditText).toHaveBeenCalledWith({ kind: "node", id: node.id });
        expect(store.getState().doc.pages[0]!.nodes).toHaveLength(before);
    });

    it("edits a connector's label rather than dropping a topic on it", () => {
        const { view, doc, callbacks, store } = mount();
        const edge = doc.pages[0]!.edges[0]!;
        const edgeEl = view.container.querySelector(`[data-edge-id="${edge.id}"]`)!;
        const before = store.getState().doc.pages[0]!.nodes.length;

        doubleClickReportedOnSvg(view.container, edgeEl, [330, 150]);

        expect(callbacks.onEditText).toHaveBeenCalledWith({
            kind: "edge-label",
            id: edge.id,
            index: 0,
        });
        expect(store.getState().doc.pages[0]!.nodes).toHaveLength(before);
    });

    it("still drops a topic when the canvas really is empty there", () => {
        const { view, callbacks, store } = mount();
        const svg = svgOf(view.container);
        const before = store.getState().doc.pages[0]!.nodes.length;

        doubleClickReportedOnSvg(view.container, svg, [820, 620]);

        const after = store.getState().doc.pages[0]!.nodes;
        expect(after).toHaveLength(before + 1);
        expect(callbacks.onEditText).toHaveBeenCalledWith({ kind: "node", id: after.at(-1)!.id });
    });
});

describe("placing a shape", () => {
    /** Arm a shape tool, then click the canvas once — no drag. */
    function placeAt(shape: string, at: [number, number]) {
        const mounted = mount();
        mounted.store.setTool("shape", shape as never);
        const svg = svgOf(mounted.view.container);
        pressOn(svg, at);
        act(() => {
            svg.dispatchEvent(pointer("pointerup", at[0], at[1], { buttons: 0 }));
        });
        return mounted;
    }

    it("opens the label editor for a shape that holds text", () => {
        // `setTool("select")` clears `editing`, so the order of those two calls
        // is load-bearing: get it wrong and the caret never appears, which is
        // what made a freshly placed box feel like a dead rectangle.
        const { callbacks, store } = placeAt("mind-branch", [500, 400]);
        const added = store.getState().doc.pages[0]!.nodes.at(-1)!;
        expect(added.shape).toBe("mind-branch");
        // The shell wires `onEditText` to `store.setEditing`; asserting the
        // call is what pins the ordering without restating that wiring here.
        expect(callbacks.onEditText).toHaveBeenCalledWith({ kind: "node", id: added.id });
    });

    it("leaves the tool disarmed afterwards", () => {
        const { store } = placeAt("mind-branch", [500, 400]);
        expect(store.getState().tool).toBe("select");
    });

    it("does not open a label editor for a shape with nothing to say", () => {
        const { callbacks, store } = placeAt("image", [500, 400]);
        expect(store.getState().doc.pages[0]!.nodes.at(-1)!.shape).toBe("image");
        expect(callbacks.onEditText).not.toHaveBeenCalled();
    });
});

describe("inspector", () => {
    it("is empty when nothing is selected — a property sheet needs a subject", () => {
        mount();
        expect(screen.queryByText("Canvas")).toBeNull();
        expect(screen.queryByText("Theme")).toBeNull();
    });

    it("keeps theme, canvas and snapping in the page settings the Appearance control shows", () => {
        const store = new EditorStore(sampleDoc());
        render(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <PageSettings />
                </EditorProvider>
            </TooltipProvider>
        );
        expect(screen.getByText("Canvas")).toBeInTheDocument();
        expect(screen.getByText("Theme")).toBeInTheDocument();
        expect(screen.getByText("Snapping")).toBeInTheDocument();
    });

    it("leads with colour once something is selected, and folds the rest", () => {
        const { store, doc } = mount();
        act(() => store.selectNodes([doc.pages[0]!.nodes[0]!.id]));
        expect(screen.getByText("Colour")).toBeInTheDocument();
        expect(screen.getByText("Shape style")).toBeInTheDocument();
        expect(screen.getByText("Position & size")).toBeInTheDocument();
        // Closed by default: the geometry fields are not rendered until opened.
        expect(screen.queryByLabelText("Width")).toBeNull();
    });

    it("reports a multi-selection as a count", () => {
        const { store, doc } = mount();
        act(() => store.selectNodes(doc.pages[0]!.nodes.map(n => n.id)));
        expect(screen.getByText("2 shapes")).toBeInTheDocument();
    });

    it("writes a geometry edit back to the document", async () => {
        const user = userEvent.setup();
        const { store, doc } = mount();
        const root = doc.pages[0]!.nodes[0]!;
        act(() => store.selectNodes([root.id]));

        await user.click(screen.getByRole("button", { name: /Position & size/ }));
        const widthField = screen.getByLabelText("Width");
        await user.clear(widthField);
        await user.type(widthField, "321");
        await user.tab();

        expect(store.getState().doc.pages[0]!.nodes[0]!.w).toBe(321);
    });
});

describe("outline", () => {
    it("lists topics in tree order", () => {
        mount();
        const outlineButtons = screen.getAllByTitle(/Central idea|First branch/);
        expect(outlineButtons.length).toBeGreaterThan(0);
    });

    it("selects and centres a topic when its row is clicked", async () => {
        const user = userEvent.setup();
        const { store, doc } = mount();
        await user.click(screen.getByTitle("First branch"));
        expect(store.selectedNodeIds()).toEqual([doc.pages[0]!.nodes[1]!.id]);
    });
});

describe("shape palette and toolbar", () => {
    function mountChrome() {
        const store = new EditorStore(sampleDoc());
        const view = render(
            <TooltipProvider>
                <EditorProvider store={store}>
                    <Toolbar onOpenShapes={jest.fn()} />
                    <ShapePalette />
                </EditorProvider>
            </TooltipProvider>
        );
        return { store, view };
    }

    it("arms a tool when its button is pressed", async () => {
        const user = userEvent.setup();
        const { store } = mountChrome();
        // "Sticky note" names both the toolbar button and its palette tile; the
        // toolbar renders first.
        await user.click(screen.getAllByLabelText("Sticky note")[0]!);
        expect(store.getState().tool).toBe("sticky");
    });

    it("arms a shape when a palette tile is chosen", async () => {
        const user = userEvent.setup();
        const { store } = mountChrome();
        await user.click(screen.getAllByLabelText("Diamond")[0]!);
        expect(store.getState().tool).toBe("shape");
        expect(store.getState().pendingShape).toBe("diamond");
    });

    it("filters the palette by search", async () => {
        const user = userEvent.setup();
        mountChrome();
        // "cylinder" survives as a keyword on the Database tile.
        await user.type(screen.getByPlaceholderText("Search shapes…"), "cylinder");
        expect(screen.getAllByLabelText("Database").length).toBeGreaterThan(0);
        // "Diamond" would still match the toolbar's quick-shape button, so the
        // absence assertion uses a palette-only tile.
        expect(screen.queryByLabelText("Trapezoid")).toBeNull();
    });

    it("offers no Group tile, which placed nothing; a search for one finds the frame", async () => {
        // A group is made from a selection (⌘G): the store removes an empty
        // one as it is written, so the tile armed a tool that drew nothing.
        const user = userEvent.setup();
        mountChrome();
        expect(screen.queryByLabelText("Group")).toBeNull();
        expect(screen.getAllByLabelText("Swimlane (rows)").length).toBeGreaterThan(0);
        await user.type(screen.getByPlaceholderText("Search shapes…"), "group");
        expect(screen.queryByLabelText("Group")).toBeNull();
        expect(screen.getAllByLabelText("Frame").length).toBeGreaterThan(0);
    });
});
