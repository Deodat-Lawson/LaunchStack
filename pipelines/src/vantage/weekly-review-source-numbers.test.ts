import { describe, expect, it } from "vitest";
import {
    type WEEKLY_REVIEW_DERIVATION_OPS,
    weeklyReviewDerivationMatches as matches,
    weeklyReviewSourceContainsNumber as contains,
    weeklyReviewSourceNumber as parseSource,
} from "./weekly-review-source-numbers";

type Operation = (typeof WEEKLY_REVIEW_DERIVATION_OPS)[number];
type Operand = readonly [text: string, value: number];
function check(op: Operation, operands: readonly Operand[], display: string) {
    const parsed = operands.map(([text, value]) => parseSource(text, value));
    if (parsed.some(value => value === undefined)) return false;
    return matches(op, parsed as NonNullable<(typeof parsed)[number]>[], display);
}
const plain = (values: readonly number[]): Operand[] => values.map(value => [String(value), value]);

describe("closed numeric grammar and arithmetic", () => {
    const cases: [Operation, readonly number[], string, boolean][] = [
        ["sum", [6, 3], "9", true],
        ["difference", [6, 3], "3", true],
        ["multiply", [6, 3], "18", true],
        ["divide", [6, 3], "2", true],
        ["percent_change", [6, 3], "100%", true],
        ["share", [6, 3], "200%", true],
        ["ratio", [12, 3], "4", true],
        ["count", [6, 3], "2", true],
        ["difference", [6, 3], "−3", false],
        ["difference", [5, 5], "TBD", false],
        ["sum", [120, 3], "12 of 3 accounts", false],
        ["divide", [12, 3], "4 percent", false],
        ["ratio", [12, 3], "4 pct", false],
        ["sum", [0.1, 0.2], "0.30", true],
        ["sum", [1.005], "1.01", true],
        ["sum", [-1.005], "-1.01", true],
        ["sum", [123], "1,23", false],
        ["sum", [1500000], "1.50 million", false],
        ["ratio", [1, 2], "0.5 basis points", false],
        ["sum", [0], "zero", false],
    ];
    it.each(cases)("%s %j displayed as %s returns %s", (op, values, display, valid) => {
        expect(check(op, plain(values), display)).toBe(valid);
    });

    const matrix: [Operation, readonly number[], string, readonly number[], string][] = [
        ["sum", [6, 3], "9", [-6, 3], "-3"],
        ["difference", [6, 3], "3", [3, 6], "-3"],
        ["multiply", [6, 3], "18", [-6, 3], "-18"],
        ["divide", [6, 3], "2", [-6, 3], "-2"],
        ["percent_change", [6, 3], "100%", [3, 6], "-50%"],
        ["share", [6, 3], "200%", [-6, 3], "-200%"],
    ];
    it.each(matrix)(
        "covers signs, accounting output and nonnumeric %s",
        (op, positive, display, negative, negativeDisplay) => {
            expect(check(op, plain(positive), display)).toBe(true);
            expect(check(op, plain(negative), negativeDisplay)).toBe(true);
            expect(check(op, plain(negative), "(" + negativeDisplay.slice(1) + ")")).toBe(true);
            expect(check(op, plain(negative), "−" + negativeDisplay.slice(1))).toBe(true);
            expect(check(op, plain(negative), negativeDisplay.slice(1))).toBe(false);
            const accounting: Operand[] = negative.map(value => [
                value < 0 ? "(" + Math.abs(value) + ")" : String(value),
                value,
            ]);
            expect(check(op, accounting, negativeDisplay)).toBe(true);
            expect(check(op, plain(positive), "TBD")).toBe(false);
        }
    );

    it.each(["%", " percent", " pct"])("uses the same percent scale for %s", marker => {
        for (const op of ["divide", "ratio", "share"] as const) {
            expect(check(op, plain([12, 3]), "400" + marker)).toBe(true);
            expect(check(op, plain([12, 3]), "4" + marker)).toBe(false);
        }
        expect(check("percent_change", plain([12, 3]), "300" + marker)).toBe(true);
        for (const op of ["sum", "difference", "multiply"] as const) {
            const operands: Operand[] =
                op === "multiply"
                    ? [
                          ["12" + marker, 12],
                          ["3", 3],
                      ]
                    : [
                          ["12" + marker, 12],
                          ["3" + marker, 3],
                      ];
            const result = op === "sum" ? 15 : op === "difference" ? 9 : 36;
            expect(check(op, operands, result + marker)).toBe(true);
            expect(check(op, operands, String(result))).toBe(false);
            expect(check(op, plain([12, 3]), result + marker)).toBe(false);
        }
    });

    it.each([
        ["sum", [0, 0], "0"],
        ["difference", [3, 3], "0"],
        ["multiply", [0, 3], "0"],
        ["divide", [0, 3], "0"],
        ["percent_change", [3, 3], "0%"],
        ["share", [0, 3], "0%"],
    ] as const)("covers zero for %s", (op, values, display) => {
        expect(check(op, plain(values), display)).toBe(true);
    });
    it.each(["divide", "ratio", "percent_change", "share"] as const)(
        "rejects a zero denominator for %s",
        op => {
            expect(check(op, plain([1, 0]), "0%")).toBe(false);
        }
    );

    it.each([
        ["sum", [1.005, 1], "2.01", "2.00"],
        ["difference", [2.005, 1], "1.01", "1.00"],
        ["multiply", [1.005, 3], "3.02", "3.01"],
        ["divide", [1, 8], "0.13", "0.12"],
        ["percent_change", [9, 8], "13%", "12%"],
        ["share", [1, 8], "13%", "12%"],
    ] as const)("rounds %s half away from zero at display precision", (op, values, good, bad) => {
        expect(check(op, plain(values), good)).toBe(true);
        expect(check(op, plain(values), bad)).toBe(false);
    });

    it.each(["$", "€", "£", "¥"])("derives currency units for %s", currency => {
        const tagged = (value: number): Operand => [currency + value, value];
        expect(check("sum", [tagged(6), tagged(3)], currency + "9")).toBe(true);
        expect(check("difference", [tagged(6), tagged(3)], currency + "3")).toBe(true);
        expect(check("multiply", [tagged(6), ["3", 3]], currency + "18")).toBe(true);
        expect(check("divide", [tagged(6), ["3", 3]], currency + "2")).toBe(true);
        expect(check("divide", [tagged(6), tagged(3)], "2")).toBe(true);
        expect(check("percent_change", [tagged(6), tagged(3)], "100%")).toBe(true);
        expect(check("share", [tagged(6), tagged(3)], "200%")).toBe(true);
        for (const op of [
            "sum",
            "difference",
            "multiply",
            "divide",
            "percent_change",
            "share",
        ] as const)
            expect(check(op, [tagged(6), [currency === "€" ? "$3" : "€3", 3]], "2")).toBe(false);
    });

    it("binds the accounting sign to both source and display", () => {
        const loss: Operand = ["The balance is ($3).", -3];
        expect(check("sum", [loss], "$3")).toBe(false);
        expect(check("sum", [loss], "-$3")).toBe(true);
        expect(check("sum", [loss], "($3)")).toBe(true);
        expect(contains("The balance is ($3).", 3)).toBe(false);
        expect(
            check(
                "sum",
                [
                    ["$1,200.00", 1200],
                    ["$34.56", 34.56],
                ],
                "$1,234.56"
            )
        ).toBe(true);
    });

    it.each([
        ["−3", 3],
        ["2026-12-06", -12],
        ["2026-12-06", 12],
        ["1,23", 123],
        ["12M", 12],
        ["3.5x", 3.5],
        ["10k", 10],
        ["3 million", 3],
        ["3 basis points", 3],
        ["3 per cent", 3],
        ["--3", -3],
        ["$-3", -3],
        ["(-3)", -3],
        ["9,007,199,254,740,993", 9007199254740992],
    ] as const)("rejects unsupported source span %s as %s", (text, value) => {
        expect(contains(text, value)).toBe(false);
    });
    it("rejects ambiguous operand units rather than choosing an occurrence", () => {
        expect(parseSource("Recorded $3 and 3%.", 3)).toBeUndefined();
    });
    it.each(["1e3", "3 million", "12 accounts", "$3%", "3 per cent", "−-3", "(+3)", "3 4", "3."])(
        "rejects out-of-grammar display %s",
        display => {
            expect(check("sum", plain([3]), display)).toBe(false);
        }
    );

    it("checks 4000 seeded operations at displayed precision", () => {
        let seed = 0x4592ab;
        const random = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed;
        };
        const ops = ["sum", "difference", "multiply", "divide", "percent_change", "share"] as const;
        for (let i = 0; i < 4000; i++) {
            const op = ops[i % ops.length]!;
            const a = (random() % 20001) - 10000;
            const b = 10 ** (random() % 3);
            const precision = random() % 4;
            const percent = op === "percent_change" || op === "share";
            const result =
                op === "sum"
                    ? a + b
                    : op === "difference"
                      ? a - b
                      : op === "multiply"
                        ? a * b
                        : op === "percent_change"
                          ? ((a - b) / b) * 100
                          : op === "share"
                            ? (a / b) * 100
                            : a / b;
            const factor = 10 ** precision;
            const rounded =
                (Math.sign(result) * Math.floor(Math.abs(result) * factor + 0.50000001)) / factor;
            const suffix = percent ? "%" : "";
            expect(check(op, plain([a, b]), rounded.toFixed(precision) + suffix)).toBe(true);
            expect(
                check(op, plain([a, b]), (rounded + 1 / factor).toFixed(precision) + suffix)
            ).toBe(false);
        }
    });
});
