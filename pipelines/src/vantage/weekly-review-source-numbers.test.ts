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
        ["sum", [1500000], "1.50 million", true],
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
        ["1_000", 1],
        ["1_000", 0],
        ["3.5x", 3.5],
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

    it.each(["\u00a0", "\u202f", "\u2009", "\u2007", "\u2002", "\u3000", "\ufeff"])(
        "normalizes Unicode space %j without losing the quantity or tag",
        space => {
            expect(check("sum", [[`3${space}million`, 3]], "3")).toBe(false);
            expect(check("sum", [[`3${space}million`, 3]], `3${space}million`)).toBe(true);
            expect(check("sum", [[`3${space}%`, 3]], "3")).toBe(false);
            expect(check("sum", [[`3${space}%`, 3]], `3${space}%`)).toBe(true);
            expect(check("sum", [[`$${space}3`, 3]], "3")).toBe(false);
            expect(check("sum", [[`$${space}3`, 3]], `$${space}3`)).toBe(true);
        }
    );
    it.each(["\u2013", "\u2014", "\u2011", "-", " to ", " - ", " / ", "\u2044", " \u2212 "])(
        "rejects both ends of a range or fraction separated by %s",
        separator => {
            for (const text of [
                `3${separator}4`,
                `3 million${separator}4 million`,
                `$3${separator}$4`,
            ]) {
                expect(contains(text, 3)).toBe(false);
                expect(contains(text, 4)).toBe(false);
                expect(contains(text, 3000000)).toBe(false);
            }
        }
    );
    const rangeEndpointPairs = [
        [
            ["3", [3]],
            ["4", [4]],
        ],
        [
            ["($4)", [-4]],
            ["($3)", [-3]],
        ],
        [
            ["($4)", [-4]],
            ["3 USD", [3]],
        ],
        [
            ["( $4\u00a0)", [-4]],
            ["3 USD", [3]],
        ],
        [
            ["USD 3", [3]],
            ["($4)", [-4]],
        ],
        [
            ["3 million EUR", [3, 3000000]],
            ["4\u202fk USD", [4, 4000]],
        ],
        [
            ["1.5\u00a0%", [1.5]],
            ["2.5 percent", [2.5]],
        ],
        [
            ["\u22123.5", [-3.5]],
            ["-.5", [-0.5]],
        ],
    ] as const;
    const rangeConnectors = [
        ["en dash", "", "\u2013"],
        ["em dash", "", " \u2014 "],
        ["nonbreaking hyphen", "", "\u2011"],
        ["hyphen", "", "-"],
        ["spaced hyphen", "", " - "],
        ["minus connector", "", " \u2212 "],
        ["to", "", " to "],
        ["through", "", "\u00a0Through\u202f"],
        ["between and", "Between ", " and "],
        ["fraction slash", "", "/"],
        ["fraction solidus", "", "\u2044"],
        ["division solidus", "", "\u2215"],
    ] as const;
    const boundaryPunctuation = [
        ...Array.from({ length: 94 }, (_, index) => String.fromCharCode(index + 33)).filter(
            character => !/[\p{L}\p{N}]/u.test(character)
        ),
        "\u2013",
        "\u2014",
        "\u2011",
        "\u2212",
        "\u2018",
        "\u2019",
        "\u201c",
        "\u201d",
        "\u3001",
        "\u3002",
        "\uff1a",
        "\uff1b",
        "\u3010",
        "\u3011",
    ];
    it.each(rangeConnectors)(
        "excludes endpoints with punctuation boundaries around %s ranges",
        (_name, prefix, join) => {
            const orientations = rangeEndpointPairs.flatMap(pair => [pair, [...pair].reverse()]);
            for (const [[left, leftValues], [right, rightValues]] of orientations) {
                for (const mark of boundaryPunctuation) {
                    for (const [leftPrefix, leftSuffix, rightPrefix, rightSuffix] of [
                        [mark, "", "", ""],
                        ["", mark, "", ""],
                        [mark, mark, "", ""],
                        ["", "", mark, ""],
                        ["", "", "", mark],
                        ["", "", mark, mark],
                        [mark, mark, mark, mark],
                    ]) {
                        const source = `Forecast:${prefix}${leftPrefix}${left}${leftSuffix}${join}${rightPrefix}${right}${rightSuffix}.`;
                        for (const value of [...leftValues, ...rightValues]) {
                            expect(contains(source, value), `${source} supplies ${value}`).toBe(
                                false
                            );
                        }
                    }
                }
            }
        }
    );
    it("excludes an accounting range immediately after a colon", () => {
        expect(contains("Forecast:($4) to ($3).", -4)).toBe(false);
        expect(contains("Forecast:($4) to ($3).", -3)).toBe(false);
    });
    it.each([":", ";", ",", "[", "]", "{", "}", '"', "'", "|", "_", "!", "?", "\u2013", "\uff1a"])(
        "recognizes an independent exact quantity at punctuation boundary %j",
        mark => {
            for (const text of [`Count${mark}3`, `Count ${mark}3`, `Count${mark}3${mark}`]) {
                expect(contains(text, 3), text).toBe(true);
            }
        }
    );
    it.each(rangeConnectors)(
        "excludes both parsed endpoints joined by %s",
        (_name, prefix, join) => {
            for (const [[left, leftValues], [right, rightValues]] of rangeEndpointPairs) {
                for (const value of leftValues) expect(contains(left, value)).toBe(true);
                for (const value of rightValues) expect(contains(right, value)).toBe(true);
                const source = `${prefix}${left}${join}${right}.`;
                for (const value of [...leftValues, ...rightValues]) {
                    expect(contains(source, value), `${source} supplies ${value}`).toBe(false);
                }
            }
        }
    );
    it("does not use a range endpoint to poison an independent exact operand", () => {
        expect(
            check("sum", [["The target is $3 through $4. The exact cost is EUR 3.", 3]], "3 EUR")
        ).toBe(true);
        expect(contains("The reported quantities were 3 and 4.", 3)).toBe(true);
        expect(contains("The reported quantities were 3 and 4.", 4)).toBe(true);
    });
    it("rejects every operand of a connected numeric span", () => {
        for (const value of [3, 4, 5]) {
            expect(contains("Between 3 and 4 through 5.", value)).toBe(false);
        }
        expect(contains("Inventory code A-3.", 3)).toBe(false);
        expect(contains("The amount is 3 through 4 trillion.", 3)).toBe(false);
        expect(contains("The amount is 3 trillion to 4.", 4)).toBe(false);
        expect(contains("The published range is 3through($4).", 3)).toBe(false);
        expect(contains("The published range is 3through($4).", -4)).toBe(false);
    });
    it.each([
        "3\u00d710^6",
        "3 \u00d7 10^6",
        "3e6",
        "3e+6",
        "3/4",
        "3 trillion",
        "3millions",
        "3 millionx",
        "3 million%extra",
    ])("does not admit a prefix of unsupported notation %s", text =>
        expect(contains(text, 3)).toBe(false)
    );
    it.each(["3\u00d710^6", "3 \u00d7 10^6", "3 * 10^6", "3\u00b710^6"])(
        "does not extract later fragments of unsupported expression %s",
        text => {
            for (const value of [3, 10, 6]) expect(contains(text, value)).toBe(false);
        }
    );
    it.each([
        ["3 thousand", 3, "3000"],
        ["3k", 3000, "3 thousand"],
        ["3 million", 3, "3m"],
        ["3M", 3000000, "3000000"],
        ["3 billion", 3, "3bn"],
        ["3bn", 3000000000, "3000 million"],
        ["USD 3 million", 3, "3m USD"],
        ["3 million EUR", 3000000, "EUR 3000000"],
        ["3 million%", 3, "3000000 percent"],
    ] as const)("resolves %s as the exact expanded amount", (text, value, display) => {
        expect(check("sum", [[text, value]], display)).toBe(true);
        expect(check("sum", [[text, value]], "3")).toBe(false);
    });
    it("supports scaled operands on both sides with exact display rounding", () => {
        expect(
            check(
                "sum",
                [
                    ["1.005 million", 1.005],
                    ["1 million", 1],
                ],
                "2.01 million"
            )
        ).toBe(true);
        expect(
            check(
                "sum",
                [
                    ["1.005 million", 1.005],
                    ["1 million", 1],
                ],
                "2.00 million"
            )
        ).toBe(false);
        expect(
            check(
                "divide",
                [
                    ["1 million USD", 1],
                    ["8 thousand USD", 8],
                ],
                "125"
            )
        ).toBe(true);
        expect(
            check(
                "share",
                [
                    ["1 thousand", 1],
                    ["8 thousand", 8],
                ],
                "13%"
            )
        ).toBe(true);
        expect(check("sum", [["(1.005 million)", -1.005]], "(1.01m)")).toBe(true);
    });
    it("keeps currency codes and symbols exact without conversions", () => {
        expect(check("sum", [["USD 3", 3]], "USD 3")).toBe(true);
        expect(check("sum", [["USD 3", 3]], "$3")).toBe(false);
        expect(check("sum", [["EUR 3", 3]], "USD 3")).toBe(false);
        expect(
            check(
                "sum",
                [
                    ["USD 3", 3],
                    ["$3", 3],
                ],
                "USD 6"
            )
        ).toBe(false);
    });
    it("rejects ambiguous amount or unit matches but accepts equivalent amounts", () => {
        for (const text of [
            "3 and 3 million",
            "3 million and 3 billion",
            "USD 3 and $3",
            "3 million and 3%",
        ])
            expect(parseSource(text, 3)).toBeUndefined();
        expect(parseSource("3 million and 3000000", 3000000)).toBeDefined();
        expect(parseSource("3 million and 3000 thousand", 3000000)).toBeDefined();
    });
    it("retains the safe integer bound for expanded source amounts", () => {
        expect(contains("9007199.254740991 billion", 9007199254740991)).toBe(true);
        expect(contains("9007199.254740992 billion", 9007199.254740992)).toBe(false);
        expect(contains("9007199254740992", 9007199254740992)).toBe(false);
    });

    it("recognizes Unicode currency symbols and runtime ISO currency codes exactly", () => {
        expect(check("sum", [["\u20b93 million", 3]], "\u20b93000000")).toBe(true);
        expect(check("sum", [["PLN 3 million", 3]], "3000000 PLN")).toBe(true);
        expect(check("sum", [["PLN 3", 3]], "EUR 3")).toBe(false);
        expect(check("sum", [["Try 3 accounts", 3]], "3")).toBe(true);
        expect(check("sum", [["try 3 accounts", 3]], "3")).toBe(true);
        expect(check("sum", [["ALL 3", 3]], "3 ALL")).toBe(true);
        expect(check("sum", [["all 3 accounts", 3]], "3")).toBe(true);
    });
    it("keeps line breaks as evidence boundaries", () => {
        expect(check("sum", [["3\nmillion", 3]], "3")).toBe(true);
        expect(check("sum", [["3", 3]], "3\nmillion")).toBe(false);
    });
    it("keeps count plain and prevents larger scales from erasing nonzero results", () => {
        expect(check("count", plain([3, 4]), "0 million")).toBe(false);
        expect(check("count", plain([3, 4]), "0.002 thousand")).toBe(false);
        expect(check("count", plain([3, 4]), "2")).toBe(true);
        expect(check("sum", plain([3]), "0 million")).toBe(false);
        expect(check("sum", plain([-3]), "0.00 million")).toBe(false);
        expect(check("sum", plain([3]), "0.000003 million")).toBe(true);
        expect(check("sum", plain([0]), "0 million")).toBe(true);
        expect(check("divide", plain([1, 3]), "0")).toBe(true);
    });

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

it.each([
    "sum",
    "difference",
    "multiply",
    "divide",
    "ratio",
    "percent_change",
    "share",
    "count",
] as const)("treats one cited amount as a direct quantity for %s", op => {
    expect(check(op, [["Funding was $3 million.", 3]], "$3M")).toBe(true);
    expect(check(op, [["Loss was ($3.125).", -3.125]], "($3.13)")).toBe(true);
    expect(check(op, [["Share was 3%.", 3]], "3 percent")).toBe(true);
    expect(check(op, [["Funding was $3 million.", 3]], "$3")).toBe(false);
    expect(check(op, [["Funding was $3 million.", 3]], "3 million EUR")).toBe(false);
    expect(check(op, [["Loss was ($3.125).", -3.125]], "$3.13")).toBe(false);
    expect(check(op, [["Share was 3%.", 3]], "300%")).toBe(false);
    expect(check(op, [["Total was 24 events.", 24]], "1")).toBe(false);
});
