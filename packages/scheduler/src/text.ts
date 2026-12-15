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
 * How deep a stored value may be nested. Far deeper than any real document,
 * and far enough under what `JSON.stringify` can write out (about 6,500
 * levels) that the database driver, which writes the value out again from
 * further down the stack, never runs out of it.
 */
export const MAX_JSON_DEPTH = 4000;

/** Marks a value nested deeper than it may be: see `MAX_JSON_DEPTH`. */
const TOO_DEEP = Symbol("too deep");

/**
 * The cleaning itself, with a limit on depth. Written as a loop over a list
 * of work, not as a function that calls itself: a value may be nested
 * thousands of levels deep, and a call per level would run out of stack on
 * what the database itself can store.
 */
function clean<T extends JsonValue>(value: T, maxDepth: number): T | typeof TOO_DEEP {
    if (typeof value === "string") return storableText(value) as T;
    if (value === null || typeof value !== "object") return value;

    const copyOf = (source: JsonContainer): JsonContainer => (Array.isArray(source) ? [] : {});
    const root = copyOf(value);
    const work: { source: JsonContainer; copy: JsonContainer; depth: number }[] = [
        { source: value, copy: root, depth: 1 },
    ];
    // In the order met, so that of two keys that clean to the same text the
    // later one stands, as it would if the object had been written out. The
    // list grows as it is walked: each container met adds itself to the end.
    for (const { source, copy, depth } of work) {
        const entries: [string | number, JsonValue][] = [];
        if (Array.isArray(source)) {
            // A hole, or `undefined`, is what JSON writes as null.
            for (let index = 0; index < source.length; index++) {
                entries.push([index, (source[index] as JsonValue | undefined) ?? null]);
            }
        } else {
            for (const [key, item] of Object.entries(source)) {
                // A key whose value JSON would leave out is left out.
                if (item === undefined) continue;
                entries.push([storableText(key), item]);
            }
        }
        for (const [key, item] of entries) {
            let cleaned: JsonValue;
            if (typeof item === "string") {
                cleaned = storableText(item);
            } else if (item === null || typeof item !== "object") {
                cleaned = item;
            } else {
                if (depth + 1 > maxDepth) return TOO_DEEP;
                cleaned = copyOf(item);
                work.push({ source: item, copy: cleaned, depth: depth + 1 });
            }
            if (Array.isArray(copy)) copy[key as number] = cleaned;
            else setOwn(copy, key as string, cleaned);
        }
    }
    return root as T;
}

/**
 * A JSON value with every string in it, keys included, made storable. A copy:
 * the value handed in is not changed. Nothing else about the value changes:
 * a key keeps its name, a key named `__proto__` included.
 */
export function storableJson<T extends JsonValue>(value: T): T {
    const cleaned = clean(value, Number.POSITIVE_INFINITY);
    // Not reached: there is no limit on depth here.
    if (cleaned === TOO_DEEP) throw new RangeError("unreachable");
    return cleaned;
}

/**
 * Why a value was not taken: it is not JSON at all, it is JSON and too large,
 * or it is nested deeper than `MAX_JSON_DEPTH`.
 */
export type JsonMisfit = "not_json" | "too_large" | "too_deep";

/**
 * The value as detached, storable JSON, when it serializes within `maxBytes`
 * and is nested no deeper than `MAX_JSON_DEPTH`. A separate "did not fit"
 * answer, because `null` is itself a JSON value. Never throws, whatever it is
 * handed.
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
        const cleaned = clean(JSON.parse(text) as JsonValue, MAX_JSON_DEPTH);
        if (cleaned === TOO_DEEP) return { fits: false, why: "too_deep" };
        return { fits: true, value: cleaned };
    } catch {
        // A cycle, a BigInt, a `toJSON` that throws, nesting too deep to write out.
        return { fits: false, why: "not_json" };
    }
}

/** Why `jsonWithin` refused a value, in words: `what` is "input", "The result" and the like. */
export function misfitText(what: string, why: JsonMisfit, maxBytes: number): string {
    switch (why) {
        case "too_large":
            return `${what} is larger than ${maxBytes} bytes`;
        case "too_deep":
            return `${what} is nested more than ${MAX_JSON_DEPTH} levels deep`;
        case "not_json":
            return `${what} must be JSON-serializable`;
    }
}

/** Is this what JSON calls an object: not null, not an array, not text or a number? */
export function isJsonObject(value: unknown): value is Record<string, JsonValue> {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** How the database driver's message for a failed statement begins: the statement, then its parameters. */
const FAILED_QUERY = "Failed query";

function clip(text: string, length: number): string {
    return text.length > length ? `${text.slice(0, length)}…` : text;
}

/**
 * Something thrown, as text. Never throws itself, and never answers with the
 * name of a class alone when the error says more: an AggregateError (what
 * Node gives when every address of a host refused a connection) has no
 * message of its own, its errors do; a code is better than nothing; and a
 * plain object thrown with a `message` has that message.
 */
/** Any value as text: a primitive as itself, anything else as JSON where it can be. */
function textOf(value: unknown): string {
    switch (typeof value) {
        case "string":
            return value;
        case "number":
        case "boolean":
        case "bigint":
            return String(value);
        case "symbol":
            return value.toString();
        case "undefined":
            return "undefined";
        case "function":
            return `[function ${value.name || "anonymous"}]`;
        default:
            if (value === null) return "null";
            try {
                const written = JSON.stringify(value);
                if (written !== undefined) return clip(written, 1500);
            } catch {
                // A cycle, or a `toJSON` that throws: say what kind of thing it is.
            }
            return Object.prototype.toString.call(value);
    }
}

function messageOf(error: unknown, depth = 0): string {
    if (error === null || typeof error !== "object") return textOf(error);
    const raw = (error as { message?: unknown }).message;
    const own = raw === undefined || raw === null ? "" : textOf(raw);
    if (own) return own;
    const inner = (error as { errors?: unknown }).errors;
    if (Array.isArray(inner) && inner.length > 0 && depth < 2) {
        return inner
            .slice(0, 3)
            .map(item => messageOf(item, depth + 1))
            .join("; ");
    }
    const code = (error as { code?: unknown }).code;
    if (typeof code === "string" && code) return code;
    if (error instanceof Error) return error.name || "Error";
    return textOf(error);
}

function causeOf(error: unknown): unknown {
    return error !== null && typeof error === "object"
        ? (error as { cause?: unknown }).cause
        : undefined;
}

/**
 * What went wrong, for a row a person will read. A failed statement's own
 * message is the statement and its parameters — long, and it repeats whatever
 * was being written — so for one the database's reason is given instead,
 * wherever it is in the chain of causes: also when the workflow's own code
 * caught it and threw an error of its own with it as the cause.
 */
export function describeError(error: unknown): string {
    return reasonOf(error, 0);
}

function reasonOf(error: unknown, depth: number): string {
    const message = messageOf(error);
    const cause = depth < 4 ? causeOf(error) : undefined;
    const hasCause = cause !== undefined && cause !== null && cause !== error;
    if (message.startsWith(FAILED_QUERY)) {
        return hasCause
            ? `The database refused a statement: ${clip(reasonOf(cause, depth + 1), 500)}`
            : "A database statement failed";
    }
    const head = clip(message, 1500);
    if (!hasCause) return head;
    const reason = reasonOf(cause, depth + 1);
    return reason && reason !== message ? `${head} (${clip(reason, 500)})` : head;
}

/** Does a failed statement's message appear anywhere in the error's chain? */
function carriesStatement(error: unknown): boolean {
    let current: unknown = error;
    for (let depth = 0; depth < 6 && current !== null && current !== undefined; depth++) {
        if (messageOf(current).startsWith(FAILED_QUERY)) return true;
        current = causeOf(current);
    }
    return false;
}

/**
 * The error to hand on as the cause of the one a step throws. Inngest keeps a
 * step's error, cause and all, in its record of the run, and its logger
 * prints it; a failed statement there would put whatever was being written
 * into both. So an error that carries a statement is handed on as its reason
 * in words, keeping the database's code; any other is handed on as it is.
 */
export function withoutStatements(error: unknown): unknown {
    if (!carriesStatement(error)) return error;
    const replacement = new Error(describeError(error));
    replacement.name = "DatabaseError";
    let current: unknown = error;
    for (let depth = 0; depth < 6 && current !== null && typeof current === "object"; depth++) {
        const code = (current as { code?: unknown }).code;
        if (typeof code === "string" && code) {
            Object.assign(replacement, { code });
            break;
        }
        current = causeOf(current);
    }
    return replacement;
}

/**
 * A failure as text a person may be shown, from a host that passed it on as
 * text: Inngest's words for a function that gave up, which may be a failed
 * statement's message, statement and parameters and all. What comes before
 * the statement is kept.
 */
export function readableFailure(text: string): string {
    const at = text.indexOf(FAILED_QUERY);
    if (at === -1) return text;
    const before = text
        .slice(0, at)
        .replace(/[\s(:,;-]+$/, "")
        .trim();
    return before ? `${before} (a database statement failed)` : "A database statement failed";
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
