import { describe, expect, it } from "vitest";
import {
    weeklyReviewDerivationMatches as matches,
    weeklyReviewSourceContainsNumber as contains,
} from "./weekly-review-source-numbers";

describe("exact displayed arithmetic", () => {
    it.each([
        ["difference", [6, 3], "−3"],
        ["difference", [5, 5], "TBD"],
        ["sum", [120, 3], "12 of 3 accounts"],
        ["ratio", [12, 3], "4%"],
        ["sum", [0], "n/a"],
        ["sum", [0], "zero"],
        ["sum", [123], "1,23"],
        ["ratio", [1, 0], "0"],
    ] as const)("rejects %s with %j displayed as %s", (op, values, display) => {
        expect(matches(op, values, display)).toBe(false);
    });
    it.each([
        ["sum", [1200, 34.56], "$1,234.56"],
        ["sum", [-1234.5], "-$1,234.50"],
        ["sum", [-1234.5], "($1,234.50)"],
        ["sum", [0.5], ".5"],
        ["sum", [-0.5], "−.5"],
        ["sum", [12], "12 m"],
        ["difference", [3, 6], "−3 accounts"],
        ["sum", [0.1, 0.2], "0.30"],
        ["ratio", [12, 3], "400%"],
        ["ratio", [1, 8], "12.5%"],
        ["ratio", [1, 3], "0.33"],
        ["sum", [-1.005], "-1.01"],
        ["sum", [1.005], "1.01"],
        ["sum", [1500000], "1.50 million accounts"],
        ["sum", [15], "15%"],
    ] as const)("checks %s with %j displayed as %s", (op, values, display) => {
        // Numeric operands written as percentage points retain that scale.
        expect(matches(op, values, display)).toBe(true);
    });
    it("respects the sign and excludes partial date tokens in source operands", () => {
        expect(contains("Profit −3, debt -12, zero 0, revenue 1,234.5.", -3)).toBe(true);
        expect(contains("Profit −3", 3)).toBe(false);
        expect(contains("2026-12-06", -12)).toBe(false);
        expect(contains("2026-12-06", 12)).toBe(false);
        expect(contains("Delta −.5 and price -$1,234.50.", -0.5)).toBe(true);
        expect(contains("Delta −.5 and price -$1,234.50.", -1234.5)).toBe(true);
    });
    it("checks 4000 seeded random operations at their displayed precision", () => {
        let seed = 0x4592ab;
        const random = () => {
            seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
            return seed;
        };
        const ops = ["sum", "difference", "ratio", "count"] as const;
        for (let index = 0; index < 4000; index++) {
            const op = ops[index % ops.length]!;
            const a = (random() % 20001) - 10000;
            const b = op === "ratio" ? 10 ** (random() % 3) : (random() % 20001) - 10000;
            const precision = random() % 4;
            const percentage = index % 3 === 0;
            const result =
                op === "sum" ? a + b : op === "difference" ? a - b : op === "ratio" ? a / b : 2;
            const factor = 10 ** precision;
            const scaled = result * (percentage && op === "ratio" ? 100 : 1);
            const rounded =
                (Math.sign(scaled) * Math.floor(Math.abs(scaled) * factor + 0.50000001)) / factor;
            const display = rounded.toFixed(precision) + (percentage ? "%" : " accounts");
            expect(matches(op, [a, b], display), `${op} ${a},${b}: ${display}`).toBe(true);
            const wrong =
                (rounded + 1 / factor).toFixed(precision) + (percentage ? "%" : " accounts");
            expect(matches(op, [a, b], wrong)).toBe(false);
        }
    });
});
