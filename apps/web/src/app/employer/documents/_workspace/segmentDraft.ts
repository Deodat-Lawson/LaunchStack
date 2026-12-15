import { QUOTE_MARKER } from "~/lib/chat-passages";
import { mentionsAsLabels } from "~/lib/source-mentions";
import type { SegmentDraftHandoff } from "~/lib/tool-app/handoff";
import type { ThreadMessage } from "./types";

/**
 * "Make segments" on a Chat answer: what is handed to Growth's New segments
 * screen. Pure, so the shell's handler and the answer's toolbar share one
 * rule for which answers qualify and the payload can be tested on its own.
 */

/** The tool the answer is handed to, and where in it. */
export const SEGMENT_DRAFT_TOOL_ID = "growth";

/** The most of the rest of the chat that travels with the answer. */
export const SEGMENT_CONTEXT_LIMIT = 8_000;

/** A cut entry shorter than this is noise, not context. */
const MIN_CUT_ENTRY = 200;

const ENTRY_SEPARATOR = "\n\n---\n\n";

/** Growth's New segments screen, reading the handoff under `key`. */
export function segmentDraftLocation(key: string): string {
    return `/prospects/new?h=${encodeURIComponent(key)}`;
}

/**
 * An answer that is done and says something: not still arriving, not
 * failed, not stopped part-way.
 */
export function canMakeSegmentsFrom(message: ThreadMessage | undefined): boolean {
    if (!message || message.role !== "assistant") return false;
    if (message.status === "streaming" || message.status === "error") return false;
    if (message.status === "stopped") return false;
    return message.text.trim().length > 0;
}

/** A question as the person read it: chips as their names, no machine links. */
function plainQuestion(text: string): string {
    return mentionsAsLabels(text).replace(QUOTE_MARKER, "").trim();
}

/** The question the answer at `index` replied to: the nearest earlier one. */
function questionBefore(thread: readonly ThreadMessage[], index: number): string | null {
    for (let i = index - 1; i >= 0; i--) {
        const message = thread[i];
        if (message?.role !== "user") continue;
        const question = plainQuestion(message.text);
        return question || null;
    }
    return null;
}

/**
 * The chat's other answers, newest first, each after its question, up to
 * `limit` characters. The entry that would run over is cut to the room left
 * (or dropped when that room is too small to say anything), and nothing
 * older follows it. Model input, not screen text.
 */
export function segmentContext(
    thread: readonly ThreadMessage[],
    index: number,
    limit = SEGMENT_CONTEXT_LIMIT
): string | undefined {
    let out = "";
    for (let i = thread.length - 1; i >= 0; i--) {
        if (i === index || !canMakeSegmentsFrom(thread[i])) continue;
        const question = questionBefore(thread, i);
        const answer = thread[i]!.text.trim();
        const entry = question ? `Question: ${question}\n\nAnswer: ${answer}` : `Answer: ${answer}`;
        const separator = out ? ENTRY_SEPARATOR : "";
        const room = limit - out.length - separator.length;
        if (entry.length <= room) {
            out += separator + entry;
            continue;
        }
        if (room >= MIN_CUT_ENTRY) out += `${separator}${entry.slice(0, room - 1).trimEnd()}…`;
        break;
    }
    return out || undefined;
}

/** The handoff for the answer at `index`, or null when it does not qualify. */
export function segmentDraftFromThread(
    thread: readonly ThreadMessage[],
    index: number
): SegmentDraftHandoff | null {
    const message = thread[index];
    if (!canMakeSegmentsFrom(message)) return null;
    const context = segmentContext(thread, index);
    return {
        kind: "segment-draft",
        text: message!.text,
        question: questionBefore(thread, index),
        ...(context ? { context } : {}),
        from: "chat",
    };
}
