import { describe, expect, it } from "vitest";

import {
    describeError,
    isDatabaseWideFault,
    jsonWithin,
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
        expect(jsonWithin({ big: "x".repeat(2000) }, 1000)).toEqual({ fits: false });
        expect(jsonWithin(undefined, 1000)).toEqual({ fits: false });
        const circular: Record<string, unknown> = {};
        circular.self = circular;
        expect(jsonWithin(circular, 1000)).toEqual({ fits: false });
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
            "CONNECTION_ENDED",
            "ECONNRESET",
        ]) {
            expect(isDatabaseWideFault(withCode(code))).toBe(true);
            expect(isDatabaseWideFault(new Error("Failed query", { cause: withCode(code) }))).toBe(
                true
            );
        }
    });

    it("does not take a fault of the row or the statement for one", () => {
        for (const code of ["23514", "23505", "22P05", "42703", "P0001"]) {
            expect(isDatabaseWideFault(new Error("Failed query", { cause: withCode(code) }))).toBe(
                false
            );
        }
        expect(isDatabaseWideFault(new Error("no code at all"))).toBe(false);
        expect(isDatabaseWideFault(null)).toBe(false);
    });
});
