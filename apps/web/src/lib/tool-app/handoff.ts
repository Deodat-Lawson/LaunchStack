/**
 * Hand a value from one part of the workspace to a tool tab without putting
 * it in the URL: the sender keeps it here under a fresh key and opens the
 * tool at a location that carries only the key (`/prospects/new?h=<key>`).
 *
 * Kept in memory on purpose. A Chat answer can be long and private, so it
 * never reaches the address bar, localStorage or history; a reload forgets
 * it, and the receiving screen then asks for the text again.
 */

const store = new Map<string, unknown>();

/** Keys held at once; the oldest go first. A handoff is read seconds after it is made. */
const LIMIT = 20;

function freshKey(): string {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
        return crypto.randomUUID();
    }
    return `h-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

/** Keep `value` and return the key to read it back with. */
export function putHandoff<T>(value: T): string {
    const key = freshKey();
    store.set(key, value);
    while (store.size > LIMIT) {
        const oldest = store.keys().next().value;
        if (oldest === undefined) break;
        store.delete(oldest);
    }
    return key;
}

/**
 * Read a handed-off value without removing it: a screen may render twice
 * (React's strict mode, a remount) before it settles.
 */
export function peekHandoff<T>(key: string | null | undefined): T | undefined {
    if (!key) return undefined;
    return store.get(key) as T | undefined;
}

/** Forget a value once the receiver no longer needs it. */
export function dropHandoff(key: string | null | undefined): void {
    if (key) store.delete(key);
}

/** What Chat hands to Growth's "New segments" screen. */
export interface SegmentDraftHandoff {
    kind: "segment-draft";
    /** The answer the person chose to make segments from. */
    text: string;
    /** The question that answer replied to, for the screen's header. */
    question: string | null;
    /** Other answers in the same chat, for "what you sell". */
    context?: string;
    /** Where the text came from, so the screen can say so. */
    from: "chat" | "paste";
}

export function isSegmentDraftHandoff(value: unknown): value is SegmentDraftHandoff {
    return (
        typeof value === "object" &&
        value !== null &&
        (value as { kind?: unknown }).kind === "segment-draft" &&
        typeof (value as { text?: unknown }).text === "string"
    );
}
