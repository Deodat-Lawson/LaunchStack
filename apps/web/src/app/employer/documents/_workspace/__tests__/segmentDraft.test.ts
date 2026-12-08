import {
    SEGMENT_CONTEXT_LIMIT,
    canMakeSegmentsFrom,
    segmentContext,
    segmentDraftFromThread,
    segmentDraftLocation,
} from "../segmentDraft";
import type { ThreadMessage } from "../types";

const ask = (text: string): ThreadMessage => ({ role: "user", text });
const answer = (text: string, status: ThreadMessage["status"] = "complete"): ThreadMessage => ({
    role: "assistant",
    text,
    status,
});

describe("canMakeSegmentsFrom", () => {
    it("takes a finished answer, stored ones (no status) included", () => {
        expect(canMakeSegmentsFrom(answer("3PL providers."))).toBe(true);
        expect(canMakeSegmentsFrom(answer("3PL providers.", undefined))).toBe(true);
    });

    it("refuses questions, answers still arriving, failed, stopped or empty", () => {
        expect(canMakeSegmentsFrom(ask("Who buys?"))).toBe(false);
        expect(canMakeSegmentsFrom(answer("3PL", "streaming"))).toBe(false);
        expect(canMakeSegmentsFrom(answer("Ship", "error"))).toBe(false);
        expect(canMakeSegmentsFrom(answer("Ship", "stopped"))).toBe(false);
        expect(canMakeSegmentsFrom(answer("  \n "))).toBe(false);
        expect(canMakeSegmentsFrom(undefined)).toBe(false);
    });
});

describe("segmentDraftFromThread", () => {
    it("hands over the answer, its question and the rest of the chat", () => {
        const thread = [
            ask("What do we sell?"),
            answer("Picking robots for warehouses."),
            ask("Who do I sell to?"),
            answer("Mid-sized 3PL providers and returns processors."),
        ];
        expect(segmentDraftFromThread(thread, 3)).toEqual({
            kind: "segment-draft",
            text: "Mid-sized 3PL providers and returns processors.",
            question: "Who do I sell to?",
            context: "Question: What do we sell?\n\nAnswer: Picking robots for warehouses.",
            from: "chat",
        });
    });

    it("takes the nearest earlier question, past other answers", () => {
        const thread = [ask("Who buys?"), answer("First take."), answer("Second take.")];
        const draft = segmentDraftFromThread(thread, 2);
        expect(draft?.question).toBe("Who buys?");
        expect(draft?.context).toBe("Question: Who buys?\n\nAnswer: First take.");
    });

    it("shows a question's source chips as their names, without machine links", () => {
        const thread = [
            ask(
                "Using [Source: Plan v3.pdf](#launchstack-source-d12), who buys?\n\n[Source message](#chat-message-a1)"
            ),
            answer("3PL providers."),
        ];
        expect(segmentDraftFromThread(thread, 1)?.question).toBe("Using Plan v3.pdf, who buys?");
    });

    it("has no question when none comes before, and no context when it is the only answer", () => {
        const draft = segmentDraftFromThread([answer("3PL providers.")], 0);
        expect(draft).toEqual({
            kind: "segment-draft",
            text: "3PL providers.",
            question: null,
            from: "chat",
        });
        expect(draft).not.toHaveProperty("context");
    });

    it("is null for anything but a finished answer", () => {
        const thread = [ask("Who buys?"), answer("3PL", "streaming"), answer("x", "error")];
        expect(segmentDraftFromThread(thread, 0)).toBeNull();
        expect(segmentDraftFromThread(thread, 1)).toBeNull();
        expect(segmentDraftFromThread(thread, 2)).toBeNull();
        expect(segmentDraftFromThread(thread, 9)).toBeNull();
    });
});

describe("segmentContext", () => {
    it("lists the other finished answers newest first, each after its question", () => {
        const thread = [
            ask("Q1"),
            answer("A1"),
            ask("Q2"),
            answer("A2 failed", "error"),
            ask("Q3"),
            answer("A3"),
            ask("Q4"),
            answer("A4"),
        ];
        expect(segmentContext(thread, 5)).toBe(
            "Question: Q4\n\nAnswer: A4\n\n---\n\nQuestion: Q1\n\nAnswer: A1"
        );
    });

    it("never runs past the cap: whole entries newest first, then the next one cut", () => {
        const long = "x".repeat(3_000);
        const thread = [
            ask("Oldest"),
            answer(`old ${long}`),
            ask("Middle"),
            answer(`mid ${long}`),
            ask("Newest"),
            answer(`new ${long}`),
            ask("Chosen"),
            answer("The chosen answer."),
        ];
        const context = segmentContext(thread, 7)!;
        expect(context.length).toBeLessThanOrEqual(SEGMENT_CONTEXT_LIMIT);
        expect(context.length).toBeGreaterThan(SEGMENT_CONTEXT_LIMIT - 10);
        expect(context.indexOf("Newest")).toBeLessThan(context.indexOf("Middle"));
        expect(context.indexOf("Middle")).toBeLessThan(context.indexOf("Oldest"));
        expect(context.endsWith("…")).toBe(true);
        expect(context).not.toContain("The chosen answer.");
    });

    it("cuts a single answer longer than the cap", () => {
        const thread = [ask("Q"), answer("y".repeat(20_000)), ask("Chosen"), answer("Pick")];
        const context = segmentContext(thread, 3)!;
        expect(context.length).toBe(SEGMENT_CONTEXT_LIMIT);
        expect(context.startsWith("Question: Q\n\nAnswer: yyy")).toBe(true);
    });

    it("drops an entry it could only keep a sliver of, and nothing older follows", () => {
        const thread = [
            ask("Oldest"),
            answer("tiny"),
            ask("Old"),
            answer("s".repeat(100)),
            ask("Q"),
            answer("z".repeat(80)),
            ask("Chosen"),
            answer("Pick"),
        ];
        // Room for the newest entry and less than a useful part of the next;
        // "tiny" would fit in what is left but is older than the cut.
        const context = segmentContext(thread, 7, 150);
        expect(context).toBe(`Question: Q\n\nAnswer: ${"z".repeat(80)}`);
    });

    it("is undefined when the chat has no other answer", () => {
        expect(segmentContext([ask("Q"), answer("Pick")], 1)).toBeUndefined();
    });
});

describe("segmentDraftLocation", () => {
    it("is Growth's New segments screen carrying only the key", () => {
        expect(segmentDraftLocation("3f2a-key")).toBe("/prospects/new?h=3f2a-key");
        expect(segmentDraftLocation("a b&c")).toBe("/prospects/new?h=a%20b%26c");
    });
});
