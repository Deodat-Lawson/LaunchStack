import { createNode } from "../model/factory";
import { GROW_MAX_TEXT_WIDTH, growsWithText, sizeForText } from "../model/grow";
import { SHAPES, shapeTextBox } from "../model/shapes";
import { layoutText } from "../model/text";

/**
 * Boxes grow with their text: wider first, up to a cap, then taller; never
 * below the size they were drawn at; anchored by their text alignment.
 * (Under Jest, text is measured with the fallback width table in text.ts.)
 */

const LONG = "Propose RPC to the other zones, which are the followers in this protocol";

describe("sizeForText", () => {
    it("leaves a box alone when its words already fit", () => {
        const box = createNode({ shape: "process", x: 10, y: 20, w: 160, h: 70 });
        expect(sizeForText(box, "Write")).toEqual({ x: 10, y: 20, w: 160, h: 70 });
    });

    it("widens a box for a longer label, then wraps it at the cap and grows taller", () => {
        const box = createNode({ shape: "process", x: 0, y: 0, w: 160, h: 70 });
        const words = `${LONG}. ${LONG}.`;
        const r = sizeForText(box, words);
        const text = shapeTextBox("process", r.w, r.h);
        expect(r.w).toBeGreaterThan(160);
        expect(text.w).toBeLessThanOrEqual(GROW_MAX_TEXT_WIDTH);
        expect(r.h).toBeGreaterThan(70);
        // What is drawn fits: the label laid out in the grown box's text area.
        const laid = layoutText(words, box.textStyle, text.w);
        expect(laid.height).toBeLessThanOrEqual(text.h);
        expect(laid.width).toBeLessThanOrEqual(text.w);
    });

    it("never drops below the size the box started at", () => {
        const big = createNode({ shape: "process", x: 0, y: 0, w: 400, h: 300 });
        expect(sizeForText(big, "Hi")).toMatchObject({ w: 400, h: 300 });
    });

    it("grows centred text on both sides, so a box keeps its place in the flow", () => {
        const box = createNode({ shape: "process", x: 100, y: 100, w: 160, h: 70 });
        const r = sizeForText(box, LONG);
        expect(r.x + r.w / 2).toBeCloseTo(180);
        expect(r.y + r.h / 2).toBeCloseTo(135);
    });

    it("grows left/top-aligned text right and down from where it was put", () => {
        const mark = createNode({ shape: "text", x: 100, y: 100, w: 180, h: 44 });
        const r = sizeForText(mark, `${LONG}\n${LONG}`);
        expect(r.x).toBe(100);
        expect(r.y).toBe(100);
        expect(r.h).toBeGreaterThan(44);
    });

    it("keeps a sticky note's width and grows it down", () => {
        const sticky = createNode({ shape: "sticky", x: 0, y: 0 });
        const r = sizeForText(sticky, `${LONG} ${LONG} ${LONG}`);
        expect(r.w).toBe(sticky.w);
        expect(r.h).toBeGreaterThan(sticky.h);
    });

    it("fits a diamond, whose text area is a fraction of its size", () => {
        const d = createNode({ shape: "decision", x: 0, y: 0 });
        const r = sizeForText(d, LONG);
        const text = shapeTextBox("decision", r.w, r.h);
        const laid = layoutText(LONG, d.textStyle, text.w);
        expect(laid.height).toBeLessThanOrEqual(text.h);
    });

    it("leaves containers and locked shapes to their owners", () => {
        const frame = createNode({ shape: "frame", x: 0, y: 0 });
        expect(growsWithText(frame)).toBe(false);
        expect(sizeForText(frame, LONG)).toMatchObject({ w: frame.w, h: frame.h });
        const locked = { ...createNode({ shape: "process", x: 0, y: 0 }), locked: true };
        expect(growsWithText(locked)).toBe(false);
    });

    // An actor's and an interface's label is a caption under the figure, in a
    // strip 24 px high whatever the figure's size. The first letter typed
    // used to make the figure 15,449,492 px tall: the search for a height
    // whose strip would hold the line never found one.
    it.each(["uml-actor", "uml-interface"] as const)(
        "does not size a %s by the caption under it",
        shape => {
            const figure = createNode({ shape, x: 40, y: 60 });
            expect(growsWithText(figure)).toBe(false);
            const drawn = { x: 40, y: 60, w: figure.w, h: figure.h };
            for (const words of ["C", "Customer", LONG, `${LONG}\n${LONG}`]) {
                expect(sizeForText(figure, words)).toEqual(drawn);
            }
            // In a browser one line of 13 px type is already taller than the
            // strip; a bigger size says the same under Jest's measuring.
            const loud = { ...figure, textStyle: { ...figure.textStyle, size: 28 } };
            expect(sizeForText(loud, "C")).toEqual(drawn);
        }
    );

    // A class's and an entity's title sits in a band at the top that stops
    // growing at 30-odd px. A title long enough to wrap used to make the box
    // millions of px tall for the same reason.
    it.each(["uml-class", "erd-entity"] as const)(
        "widens a %s for a long title and leaves its height, which buys the title no room",
        shape => {
            const box = createNode({ shape, x: 0, y: 0 });
            expect(growsWithText(box)).toBe(true);
            const r = sizeForText(box, `${LONG}. ${LONG}.`);
            expect(r.w).toBeGreaterThan(box.w);
            // The box is sized in whole px, so its text area may be one over.
            expect(shapeTextBox(shape, r.w, r.h).w).toBeLessThanOrEqual(GROW_MAX_TEXT_WIDTH + 1);
            expect(r.h).toBe(box.h);
        }
    );

    // The tallest honest answer here is a 130 px star holding 221 characters
    // of 28 px type at its drawn width: about 5,400 px. The runaway was
    // 9.5 million and up, so the line is drawn well between the two.
    it("never makes any shape in the registry absurdly big, whatever is typed", () => {
        const ABSURD = 20000;
        const labels = [
            "C",
            "Customer",
            LONG,
            `${LONG}. ${LONG}. ${LONG}.`,
            "one\ntwo\nthree\nfour\nfive",
        ];
        for (const def of SHAPES) {
            const drawn = createNode({ shape: def.id, x: 0, y: 0 });
            for (const size of [drawn.textStyle.size, 28]) {
                const node = { ...drawn, textStyle: { ...drawn.textStyle, size } };
                for (const keepWidth of [false, true]) {
                    for (const words of labels) {
                        const r = sizeForText(node, words, { keepWidth });
                        const where = `${def.id}, ${size}px type, "${words.slice(0, 12)}"`;
                        expect([where, Number.isFinite(r.w) && Number.isFinite(r.h)]).toEqual([
                            where,
                            true,
                        ]);
                        expect([where, r.w < ABSURD && r.h < ABSURD]).toEqual([where, true]);
                    }
                }
            }
        }
    });
});
