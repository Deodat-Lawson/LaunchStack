/**
 * Text and JSON as Postgres can store them.
 *
 * Two things a JavaScript string may hold cannot go into a `text` or `jsonb`
 * column: the NUL character (U+0000) and half of a surrogate pair on its own.
 * Both turn up in practice — text lifted from a PDF, a string cut in the
 * middle of an emoji — and a write that carries one fails. That failure would
 * look like a passing database fault, so the step would be retried with its
 * model calls and fail the same way each time. Everything the service stores
 * therefore goes through here first: NUL is dropped and a lone surrogate
 * becomes U+FFFD, the replacement character.
 */
import type { JsonValue } from "./types";

// A high surrogate with no low one after it, or a low one with no high one before it.
const LONE_SURROGATE = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g;
const NUL = /\u0000/g;
const UNSTORABLE = /\u0000|[\uD800-\uDFFF]/;

/** `text` without what Postgres cannot store. The same string when it was clean. */
export function storableText(text: string): string {
    if (!UNSTORABLE.test(text)) return text;
    return text.replace(NUL, "").replace(LONE_SURROGATE, "�");
}

/** As `storableText`, for a value that may be absent, cut to `maxLength` characters. */
export function storableTextOrNull(
    text: string | null | undefined,
    maxLength: number
): string | null {
    if (text === null || text === undefined) return null;
    return storableText(text).slice(0, maxLength);
}

/** A JSON value with every string in it, keys included, made storable. */
export function storableJson<T extends JsonValue>(value: T): T {
    if (typeof value === "string") return storableText(value) as T;
    if (value === null || typeof value !== "object") return value;
    if (Array.isArray(value)) return value.map(item => storableJson(item)) as T;
    const cleaned: Record<string, JsonValue> = {};
    for (const [key, item] of Object.entries(value)) {
        cleaned[storableText(key)] = storableJson(item);
    }
    return cleaned as T;
}

/**
 * The value as detached, storable JSON, when it serializes within `maxBytes`.
 * A separate "did not fit" answer, because `null` is itself a JSON value.
 */
export function jsonWithin(
    value: unknown,
    maxBytes: number
): { fits: true; value: JsonValue } | { fits: false } {
    let text: string | undefined;
    try {
        text = JSON.stringify(value);
    } catch {
        return { fits: false };
    }
    if (text === undefined) return { fits: false };
    if (new TextEncoder().encode(text).length > maxBytes) return { fits: false };
    return { fits: true, value: storableJson(JSON.parse(text) as JsonValue) };
}

function messageOf(error: unknown): string {
    return error instanceof Error && error.message ? error.message : String(error);
}

/**
 * What went wrong, for a row a person will read. A failed query's own message
 * is the statement and its parameters — long, and it repeats whatever was
 * being written — so for those the database's reason is given instead.
 */
export function describeError(error: unknown): string {
    const message = messageOf(error);
    const cause = error instanceof Error ? (error as { cause?: unknown }).cause : undefined;
    const reason = cause === undefined || cause === null ? "" : messageOf(cause);
    if (message.startsWith("Failed query")) {
        return reason
            ? `The database refused a statement: ${reason}`
            : "A database statement failed";
    }
    const head = message.length > 1500 ? `${message.slice(0, 1500)}…` : message;
    return reason && reason !== message ? `${head} (${reason.slice(0, 500)})` : head;
}

const TRANSIENT_SQLSTATE_CLASSES = ["08", "53", "57", "58"];
const TRANSIENT_CODES = new Set([
    // Postgres: read-only transaction, serialization failure, deadlock,
    // lock not available, idle-in-transaction timeout.
    "25006",
    "40001",
    "40P01",
    "55P03",
    "25P03",
    // The driver's own names for a connection it lost or could not make.
    "CONNECTION_CLOSED",
    "CONNECTION_ENDED",
    "CONNECTION_DESTROYED",
    "CONNECT_TIMEOUT",
    // The network's.
    "ECONNRESET",
    "ECONNREFUSED",
    "EPIPE",
    "ETIMEDOUT",
    "ENOTFOUND",
    "EAI_AGAIN",
    "EHOSTUNREACH",
    "ENETUNREACH",
]);

/**
 * Is this a fault of the database as a whole (unreachable, read-only,
 * shutting down, a deadlock it broke) rather than of the statement or the row
 * it was for? The first kind passes for every job at once and says nothing
 * about any one of them.
 */
export function isDatabaseWideFault(error: unknown): boolean {
    let current: unknown = error;
    for (let depth = 0; depth < 5 && current !== null && typeof current === "object"; depth++) {
        const code = (current as { code?: unknown }).code;
        if (typeof code === "string") {
            if (TRANSIENT_CODES.has(code)) return true;
            if (/^[0-9A-Z]{5}$/.test(code)) {
                return TRANSIENT_SQLSTATE_CLASSES.includes(code.slice(0, 2));
            }
        }
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}
