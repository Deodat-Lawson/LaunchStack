import type * as HandoffModule from "../handoff";

/** Each test gets an empty store: the module keeps one for the page's life. */
let handoff: typeof HandoffModule;
beforeEach(() => {
    jest.resetModules();
    handoff = jest.requireActual<typeof HandoffModule>("../handoff");
});

const DRAFT: HandoffModule.SegmentDraftHandoff = {
    kind: "segment-draft",
    text: "Parcel carriers and cold-chain warehouses.",
    question: "Who do I sell to?",
    from: "chat",
};

describe("putHandoff / peekHandoff / dropHandoff", () => {
    it("keeps a value under a fresh key and reads it back, more than once", () => {
        const key = handoff.putHandoff(DRAFT);
        expect(key).toEqual(expect.any(String));
        expect(key.length).toBeGreaterThan(0);
        expect(handoff.peekHandoff(key)).toBe(DRAFT);
        // A screen may render twice before it settles.
        expect(handoff.peekHandoff(key)).toBe(DRAFT);
    });

    it("gives every value its own key", () => {
        const a = handoff.putHandoff({ n: 1 });
        const b = handoff.putHandoff({ n: 2 });
        expect(a).not.toBe(b);
        expect(handoff.peekHandoff(a)).toEqual({ n: 1 });
        expect(handoff.peekHandoff(b)).toEqual({ n: 2 });
    });

    it("forgets a dropped value and leaves the others", () => {
        const a = handoff.putHandoff("first");
        const b = handoff.putHandoff("second");
        handoff.dropHandoff(a);
        expect(handoff.peekHandoff(a)).toBeUndefined();
        expect(handoff.peekHandoff(b)).toBe("second");
    });

    it("reads nothing for a missing, empty or unknown key", () => {
        expect(handoff.peekHandoff(null)).toBeUndefined();
        expect(handoff.peekHandoff(undefined)).toBeUndefined();
        expect(handoff.peekHandoff("")).toBeUndefined();
        expect(handoff.peekHandoff("never-made")).toBeUndefined();
        expect(() => handoff.dropHandoff(null)).not.toThrow();
        expect(() => handoff.dropHandoff("never-made")).not.toThrow();
    });

    it("holds 20 at once and lets the oldest go first", () => {
        const keys = Array.from({ length: 20 }, (_, i) => handoff.putHandoff(i));
        expect(keys.every((key, i) => handoff.peekHandoff(key) === i)).toBe(true);

        const newest = handoff.putHandoff(20);
        expect(handoff.peekHandoff(keys[0])).toBeUndefined();
        expect(handoff.peekHandoff(keys[1])).toBe(1);
        expect(handoff.peekHandoff(newest)).toBe(20);

        const another = handoff.putHandoff(21);
        expect(handoff.peekHandoff(keys[1])).toBeUndefined();
        expect(handoff.peekHandoff(keys[2])).toBe(2);
        expect(handoff.peekHandoff(another)).toBe(21);
    });

    it("still makes distinct keys without crypto.randomUUID", () => {
        const original = Object.getOwnPropertyDescriptor(globalThis, "crypto");
        Object.defineProperty(globalThis, "crypto", { value: {}, configurable: true });
        try {
            const a = handoff.putHandoff("a");
            const b = handoff.putHandoff("b");
            expect(a).toMatch(/^h-/);
            expect(a).not.toBe(b);
            expect(handoff.peekHandoff(a)).toBe("a");
        } finally {
            if (original) Object.defineProperty(globalThis, "crypto", original);
        }
    });
});

describe("isSegmentDraftHandoff", () => {
    it("accepts a segment draft", () => {
        expect(handoff.isSegmentDraftHandoff(DRAFT)).toBe(true);
        expect(handoff.isSegmentDraftHandoff({ ...DRAFT, question: null, context: "More." })).toBe(
            true
        );
    });

    it("rejects anything else", () => {
        expect(handoff.isSegmentDraftHandoff(undefined)).toBe(false);
        expect(handoff.isSegmentDraftHandoff(null)).toBe(false);
        expect(handoff.isSegmentDraftHandoff("text")).toBe(false);
        expect(handoff.isSegmentDraftHandoff({ kind: "other", text: "x" })).toBe(false);
        expect(handoff.isSegmentDraftHandoff({ kind: "segment-draft" })).toBe(false);
        expect(handoff.isSegmentDraftHandoff({ kind: "segment-draft", text: 3 })).toBe(false);
    });
});
