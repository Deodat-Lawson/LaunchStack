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

type JsonContainer = JsonValue[] | Record<string, JsonValue>;

/**
 * Set a key of a plain object as data, whatever the key is called. An
 * assignment would not do for `__proto__`: that names the object's prototype,
 * and the key would be lost.
 */
function setOwn(target: Record<string, JsonValue>, key: string, value: JsonValue): void {
    Object.defineProperty(target, key, {
        value,
        enumerable: true,
        writable: true,
        configurable: true,
    });
}

/**
 * A JSON value with every string in it, keys included, made storable. A copy:
 * the value handed in is not changed.
 *
 * Written as a loop over a list of work, not as a function that calls itself:
 * a value may be nested thousands of levels deep, and a call per level would
 * run out of stack on what the database itself can store.
 */
export function storableJson<T extends JsonValue>(value: T): T {
    if (typeof value === "string") return storableText(value) as T;
    if (value === null || typeof value !== "object") return value;

    const copyOf = (source: JsonContainer): JsonContainer => (Array.isArray(source) ? [] : {});
    const root = copyOf(value);
    const work: { source: JsonContainer; copy: JsonContainer }[] = [{ source: value, copy: root }];
    // In the order met, so that of two keys that clean to the same text the
    // later one stands, as it would if the object had been written out. The
    // list grows as it is walked: each container met adds itself to the end.
    for (const { source, copy } of work) {
        const entries: [string | number, JsonValue][] = Array.isArray(source)
            ? source.map((item, index) => [index, item])
            : Object.entries(source).map(([key, item]) => [storableText(key), item]);
        for (const [key, item] of entries) {
            let cleaned: JsonValue;
            if (typeof item === "string") {
                cleaned = storableText(item);
            } else if (item === null || typeof item !== "object") {
                cleaned = item;
            } else {
                cleaned = copyOf(item);
                work.push({ source: item, copy: cleaned });
            }
            if (Array.isArray(copy)) copy[key as number] = cleaned;
            else setOwn(copy, key as string, cleaned);
        }
    }
    return root as T;
}

/** Why a value was not taken: it is not JSON at all, or it is JSON and too large. */
export type JsonMisfit = "not_json" | "too_large";

/**
 * The value as detached, storable JSON, when it serializes within `maxBytes`.
 * A separate "did not fit" answer, because `null` is itself a JSON value.
 * Never throws, whatever it is handed.
 */
export function jsonWithin(
    value: unknown,
    maxBytes: number
): { fits: true; value: JsonValue } | { fits: false; why: JsonMisfit } {
    try {
        const text = JSON.stringify(value);
        if (text === undefined) return { fits: false, why: "not_json" };
        if (new TextEncoder().encode(text).length > maxBytes) {
            return { fits: false, why: "too_large" };
        }
        return { fits: true, value: storableJson(JSON.parse(text) as JsonValue) };
    } catch {
        // A cycle, a BigInt, a `toJSON` that throws, nesting too deep to write out.
        return { fits: false, why: "not_json" };
    }
}

/** Is this what JSON calls an object: not null, not an array, not text or a number? */
export function isJsonObject(value: unknown): value is Record<string, JsonValue> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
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

/** The SQLSTATE or driver code somewhere in an error's chain of causes that `wanted` accepts. */
function codeInChain(error: unknown, wanted: (code: string) => boolean): boolean {
    let current: unknown = error;
    for (let depth = 0; depth < 6 && current !== null && typeof current === "object"; depth++) {
        const code = (current as { code?: unknown }).code;
        if (typeof code === "string" && wanted(code)) return true;
        current = (current as { cause?: unknown }).cause;
    }
    return false;
}

/** Did the statement give up waiting for a row lock (`lock_timeout`)? */
export function isLockTimeout(error: unknown): boolean {
    return codeInChain(error, code => code === "55P03");
}

// Connection trouble, the server out of resources, the server going away or
// told to stop, a fault of the system under it, a login it refuses.
const TRANSIENT_SQLSTATE_CLASSES = ["08", "28", "53", "57", "58"];
const TRANSIENT_CODES = new Set([
    // Postgres: read-only transaction, serialization failure, a statement
    // whose completion is unknown, deadlock, lock not available, and the
    // idle-in-transaction and whole-transaction timeouts.
    "25006",
    "40001",
    "40003",
    "40P01",
    "55P03",
    "25P03",
    "25P04",
    // The schema and the code out of step, as during a deploy that migrates
    // before or after the worker restarts: a table or column the statement
    // names is not there, a cached plan no longer fits, a grant is missing,
    // the database or schema itself is not there.
    "42P01",
    "42703",
    "0A000",
    "42501",
    "3D000",
    "3F000",
    // A pooler between here and Postgres that lost a prepared statement.
    "26000",
    "42P05",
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
 * shutting down, a deadlock it broke, a schema that is not the one the code
 * expects) rather than of the row it was for? The first kind hits every job
 * at once and says nothing about any one of them.
 *
 * Every error in the chain of causes is looked at: a code on the outer one
 * that means nothing here (a file-system code, say) does not hide the
 * database's own underneath.
 */
export function isDatabaseWideFault(error: unknown): boolean {
    return codeInChain(
        error,
        code =>
            TRANSIENT_CODES.has(code) ||
            (/^[0-9A-Z]{5}$/.test(code) && TRANSIENT_SQLSTATE_CLASSES.includes(code.slice(0, 2)))
    );
}

/**
 * An error's stack without its message. A failed query's message is the
 * statement and every parameter — whatever was being written, up to the size
 * of a whole result — and a stack begins with the message. What is left says
 * where it was thrown, which is what a stack is for; `describeError` gives
 * the reason.
 */
export function stackWithoutMessage(error: unknown): string | undefined {
    if (!(error instanceof Error) || typeof error.stack !== "string") return undefined;
    // A stack is the error's name and message, then one line per frame.
    const header = error.message ? `${error.name}: ${error.message}` : error.name;
    if (error.stack.startsWith(header)) return `${error.name}${error.stack.slice(header.length)}`;
    // The header is not what it was when the stack was taken (the name or
    // the message was set afterwards): keep the frames at the end, which no
    // line of a message comes after.
    const lines = error.stack.split("\n");
    let first = lines.length;
    while (first > 0 && /^\s+at\s/.test(lines[first - 1]!)) first -= 1;
    return [error.name, ...lines.slice(first)].join("\n");
}
