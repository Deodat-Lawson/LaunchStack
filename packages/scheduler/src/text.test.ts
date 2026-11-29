import { describe, expect, it } from "vitest";

import {
    describeError,
    isDatabaseWideFault,
    isLockTimeout,
    jsonWithin,
    stackWithoutMessage,
    storableJson,
    storableText,
    storableTextOrNull,
} from "./text";

describe("storableText", () => {
    it("returns clean text as it is", () => {
        const text = "Revenue rose 4% in Q3 — 価格 😀";
        expect(storableText(text)).toBe(text);
    });

    it("drops NUL and replaces half a surrogate pair, and leaves whole pairs alone", () => {
        expect(storableText("total\u0000 due")).toBe("total due");
        expect(storableText("cut \uD83D")).toBe("cut �");
        expect(storableText("\uDE00 tail")).toBe("� tail");
        expect(storableText("ok 😀 \u0000and\uD83D")).toBe("ok 😀 and�");
    });

    it("cuts to the length asked for after cleaning, and passes absence through", () => {
        expect(storableTextOrNull("a\u0000bcdef", 3)).toBe("abc");
        expect(storableTextOrNull(null, 3)).toBeNull();
        expect(storableTextOrNull(undefined, 3)).toBeNull();
    });
});

describe("storableJson", () => {
    it("cleans every string, keys included, and nothing else", () => {
        const value = {
            "ke\u0000y": ["a\u0000", 1, true, null, { nested: "x\uD800" }],
            n: 2,
        };
        expect(storableJson(value)).toEqual({
            key: ["a", 1, true, null, { nested: "x�" }],
            n: 2,
        });
    });
});

describe("jsonWithin", () => {
    it("returns a detached copy when the value fits", () => {
        const value = { a: [1, 2, { b: "c" }] };
        const fitted = jsonWithin(value, 1000);
        expect(fitted).toEqual({ fits: true, value });
        expect(fitted.fits && fitted.value).not.toBe(value);
    });

    it("says so when the value does not fit or is not JSON", () => {
        expect(jsonWithin({ big: "x".repeat(2000) }, 1000)).toEqual({
            fits: false,
            why: "too_large",
        });
        expect(jsonWithin(undefined, 1000)).toEqual({ fits: false, why: "not_json" });
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        expect(jsonWithin(circular, 1000)).toEqual({ fits: false, why: "not_json" });
        expect(jsonWithin({ count: 10n }, 1000)).toEqual({ fits: false, why: "not_json" });
    });

    it("takes a value nested thousands of levels deep without running out of stack", () => {
        // What a parse tree or a linked structure looks like as JSON. Deeper
        // than a function that called itself once per level could go.
        let nested: unknown = `leaf\u0000`;
        for (let level = 0; level < 3000; level++)
            nested = level % 2 === 0 ? [nested] : { in: nested };
        const fitted = jsonWithin({ tree: nested }, 64_000);
        expect(fitted.fits).toBe(true);
        let found: unknown = fitted.fits ? (fitted.value as { tree: unknown }).tree : undefined;
        for (let level = 2999; level >= 0; level--) {
            found = level % 2 === 0 ? (found as unknown[])[0] : (found as { in: unknown }).in;
        }
        expect(found).toBe("leaf");
    });

    it("never throws, however deep the value: one too deep to write out does not fit", () => {
        let nested: unknown = "leaf";
        for (let level = 0; level < 200_000; level++) nested = [nested];
        expect(jsonWithin(nested, 10_000_000)).toEqual({ fits: false, why: "not_json" });
    });

    it("keeps a key named __proto__ as a key, and leaves the copy's prototype alone", () => {
        const given = JSON.parse('{"keep": 1, "__proto__": {"limit": 9999}}') as unknown;
        const fitted = jsonWithin(given, 1000);
        expect(fitted.fits).toBe(true);
        const copy = (fitted.fits ? fitted.value : null) as Record<string, unknown>;
        expect(Object.keys(copy)).toEqual(["keep", "__proto__"]);
        expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
        expect(JSON.stringify(copy)).toBe('{"keep":1,"__proto__":{"limit":9999}}');
        expect((copy as { limit?: number }).limit).toBeUndefined();
    });

    it("keeps the order of keys, and of two keys that clean to the same text the later stands", () => {
        const fitted = jsonWithin({ b: 1, a: 2, "x\u0000": "first", x: "second" }, 1000);
        expect(fitted.fits && JSON.stringify(fitted.value)).toBe('{"b":1,"a":2,"x":"second"}');
    });

    it("tells the value null from a value that does not fit", () => {
        expect(jsonWithin(null, 1000)).toEqual({ fits: true, value: null });
        expect(jsonWithin(0, 1000)).toEqual({ fits: true, value: 0 });
    });

    it("hands back what Postgres can store", () => {
        expect(jsonWithin({ summary: "total\u0000 due" }, 1000)).toEqual({
            fits: true,
            value: { summary: "total due" },
        });
    });
});

describe("describeError", () => {
    it("gives the database's reason for a failed query, not the statement", () => {
        const error = new Error(
            'Failed query: update "runs" set "result" = $1\nparams: {"secret":1}',
            {
                cause: new Error("unsupported Unicode escape sequence"),
            }
        );
        expect(describeError(error)).toBe(
            "The database refused a statement: unsupported Unicode escape sequence"
        );
    });

    it("adds a cause that says more than the message, and copes with what is not an Error", () => {
        expect(describeError(new Error("fetch failed", { cause: new Error("ECONNRESET") }))).toBe(
            "fetch failed (ECONNRESET)"
        );
        expect(describeError(new Error("plain"))).toBe("plain");
        expect(describeError("a string")).toBe("a string");
    });
});

describe("isDatabaseWideFault", () => {
    const withCode = (code: string) => Object.assign(new Error("x"), { code });

    it("recognises a database that is unreachable, read-only or shutting down, at any depth", () => {
        for (const code of [
            "08006",
            "57P01",
            "53300",
            "25006",
            "40P01",
            "28P01",
            "25P04",
            "CONNECTION_ENDED",
            "ECONNRESET",
        ]) {
            expect(isDatabaseWideFault(withCode(code))).toBe(true);
            expect(isDatabaseWideFault(new Error("Failed query", { cause: withCode(code) }))).toBe(
                true
            );
        }
    });

    it("recognises a schema that is not the one the code expects: every job fails alike, and none is at fault", () => {
        // A table or column that is not there, a cached plan that no longer
        // fits, a missing grant, a pooler that lost a prepared statement.
        for (const code of ["42P01", "42703", "0A000", "42501", "3F000", "26000", "42P05"]) {
            expect(isDatabaseWideFault(new Error("Failed query", { cause: withCode(code) }))).toBe(
                true
            );
        }
    });

    it("does not take a fault of the row or the statement for one", () => {
        for (const code of ["23514", "23505", "22P05", "22001", "P0001"]) {
            expect(isDatabaseWideFault(new Error("Failed query", { cause: withCode(code) }))).toBe(
                false
            );
        }
        expect(isDatabaseWideFault(new Error("no code at all"))).toBe(false);
        expect(isDatabaseWideFault(null)).toBe(false);
    });

    it("looks past a code on the outer error that means nothing to it", () => {
        // A five-character code that is not the database's does not end the look.
        const wrapped = Object.assign(new Error("could not write"), {
            code: "EPERM",
            cause: withCode("40P01"),
        });
        expect(isDatabaseWideFault(wrapped)).toBe(true);
        expect(isDatabaseWideFault(withCode("EPERM"))).toBe(false);
    });
});

describe("isLockTimeout", () => {
    const withCode = (code: string) => Object.assign(new Error("x"), { code });

    it("knows a lock that was not to be had, at any depth, from anything else", () => {
        expect(isLockTimeout(new Error("Failed query", { cause: withCode("55P03") }))).toBe(true);
        expect(isLockTimeout(withCode("55P03"))).toBe(true);
        expect(isLockTimeout(new Error("Failed query", { cause: withCode("40P01") }))).toBe(false);
        expect(isLockTimeout(new Error("plain"))).toBe(false);
    });
});

describe("stackWithoutMessage", () => {
    it("says what was thrown and where, and none of what the message says", () => {
        const error = new TypeError("the whole result, in confidence");
        const stack = stackWithoutMessage(error)!;
        expect(stack.startsWith("TypeError\n")).toBe(true);
        expect(stack).toContain("    at ");
        expect(stack).not.toContain("in confidence");
    });

    it("drops a message of several lines whole, as a failed statement's is", () => {
        const error = new Error(
            'Failed query: update "runs" set "result" = $1\nparams: a secret\n    at first sight'
        );
        const stack = stackWithoutMessage(error)!;
        expect(stack).not.toContain("a secret");
        expect(stack).not.toContain("Failed query");
        expect(stack).not.toContain("first sight");
        expect(stack).toContain("    at ");
    });

    it("still leaves the message out when it was changed after the stack was taken", () => {
        const error = new Error("as first written, in confidence");
        error.message = "as rewritten";
        const stack = stackWithoutMessage(error)!;
        expect(stack.startsWith("Error\n    at ")).toBe(true);
        expect(stack).not.toContain("in confidence");
    });

    it("has nothing to say of what is not an error", () => {
        expect(stackWithoutMessage("a string")).toBeUndefined();
        expect(stackWithoutMessage(null)).toBeUndefined();
    });
});
