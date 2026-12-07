/** One closed numeric grammar shared by display, source evidence and repairs. */
type Unit = "" | "$" | "€" | "£" | "¥" | "%";
type Decimal = { coefficient: bigint; precision: number; unit: Unit };
type Fraction = { numerator: bigint; denominator: bigint };
const currency = String.raw`[$€£¥]`;
const percentage = String.raw`(?:%|percent(?![\p{L}\p{N}_])|pct(?![\p{L}\p{N}_]))`;
const digits = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+`;
const numericValue = new RegExp(
    String.raw`^(?<open>\()?(?<sign>[+−-])?(?<currency>${currency})?[\t ]*(?<digits>${digits})(?:[\t ]*(?<percent>${percentage}))?(?<close>\))?$`,
    "iu"
);
// Collect the entire numeric-looking span before parsing. Invalid grouping,
// attached suffixes, double signs and date/range fragments cannot match inside it.
const sourceValue = new RegExp(
    String.raw`(?<![\p{L}\p{N}_,.+−$€£¥(/:-])(?:\([\t ]*)?(?:[+−$€£¥-][\t ]*)*(?:\d+(?:(?:[.,+−/:-]|[\t \u00a0\u202f]+)\d+)*|\.\d+)(?:[\t ]*${percentage}|[\p{L}\p{N}_]+)?\)?`,
    "giu"
);
const unsupportedScale =
    /^[\t ]+(?:thousand|million|billion|trillion|basis points?|bps|per cent|percentage points?)\b/iu;

function parseNumber(text: string): Decimal | undefined {
    const match = numericValue.exec(text.trim())?.groups;
    if (
        !match ||
        Boolean(match.open) !== Boolean(match.close) ||
        (match.open && match.sign) ||
        (match.currency && match.percent)
    )
        return;
    const [integer = "", fraction = ""] = match.digits!.split(".");
    const magnitude = BigInt(integer.replaceAll(",", "") + fraction);
    return {
        coefficient:
            match.open || match.sign === "-" || match.sign === "−" ? -magnitude : magnitude,
        precision: fraction.length,
        unit: match.percent ? "%" : ((match.currency ?? "") as Unit),
    };
}

function decimalFraction(value: Decimal): Fraction {
    return { numerator: value.coefficient, denominator: 10n ** BigInt(value.precision) };
}

export function weeklyReviewDeclaredNumber(value: number): Decimal | undefined {
    if (!Number.isFinite(value) || Math.abs(value) > Number.MAX_SAFE_INTEGER) return;
    const [mantissa, exponent] = value.toString().split("e-");
    if (!exponent) return parseNumber(mantissa!);
    const [whole, fraction = ""] = mantissa!.replace("-", "").split(".");
    return {
        coefficient: BigInt((value < 0 ? "-" : "") + whole + fraction),
        precision: Number(exponent) + fraction.length,
        unit: "",
    };
}

/** Resolve the exact decimal and an unambiguous unit from this operand's frozen ref. */
export function weeklyReviewSourceNumber(text: string, value: number): Decimal | undefined {
    const expected = weeklyReviewDeclaredNumber(value);
    if (!expected) return;
    const declared = decimalFraction(expected);
    let result: Decimal | undefined;
    for (const token of text.matchAll(sourceValue)) {
        const end = token.index + token[0].length;
        if (
            /^(?:[\p{L}\p{N}_%]|[.,+−/:-]\d|[\t \u00a0\u202f]+\d)/u.test(text.slice(end)) ||
            unsupportedScale.test(text.slice(end))
        )
            continue;
        const source = parseNumber(token[0]);
        if (!source) continue;
        const actual = decimalFraction(source);
        if (actual.numerator * declared.denominator !== declared.numerator * actual.denominator)
            continue;
        if (result && result.unit !== source.unit) return;
        result = source;
    }
    return result;
}

export function weeklyReviewSourceContainsNumber(text: string, value: number): boolean {
    return weeklyReviewSourceNumber(text, value) !== undefined;
}

export const WEEKLY_REVIEW_DERIVATION_OPS = [
    "sum",
    "difference",
    "multiply",
    "divide",
    "percent_change",
    "share",
    "ratio",
    "count",
] as const;
type DerivationOperation = (typeof WEEKLY_REVIEW_DERIVATION_OPS)[number];

export function isWeeklyReviewDerivationOperation(value: unknown): value is DerivationOperation {
    return WEEKLY_REVIEW_DERIVATION_OPS.some(op => op === value);
}

function combine(a: Fraction, b: Fraction, sign: 1n | -1n): Fraction {
    return {
        numerator: a.numerator * b.denominator + sign * b.numerator * a.denominator,
        denominator: a.denominator * b.denominator,
    };
}

function divide(a: Fraction, b: Fraction): Fraction {
    return { numerator: a.numerator * b.denominator, denominator: a.denominator * b.numerator };
}

function calculate(
    op: DerivationOperation,
    inputs: readonly Decimal[],
    unit: Unit
): Fraction | undefined {
    const [first, second] = inputs;
    if (!first) return;
    const values = inputs.map(decimalFraction);
    const a = values[0]!;
    if (op === "count")
        return unit === "" ? { numerator: BigInt(inputs.length), denominator: 1n } : undefined;
    if (op === "sum" || op === "difference") {
        if (unit !== first.unit || inputs.some(value => value.unit !== unit)) return;
        return values
            .slice(1)
            .reduce((total, value) => combine(total, value, op === "sum" ? 1n : -1n), a);
    }
    if (!second || inputs.length !== 2) return;
    const b = values[1]!;
    if (op === "multiply") {
        if ((first.unit && second.unit) || unit !== (first.unit || second.unit)) return;
        return { numerator: a.numerator * b.numerator, denominator: a.denominator * b.denominator };
    }
    if (b.numerator === 0n) return;
    if (op === "percent_change" || op === "share") {
        if (unit !== "%" || first.unit !== second.unit) return;
        // Inputs are [new, baseline] for change and [part, whole] for share.
        const result = divide(op === "percent_change" ? combine(a, b, -1n) : a, b);
        return { ...result, numerator: result.numerator * 100n };
    }
    if (first.unit === second.unit) {
        if (unit !== "" && unit !== "%") return;
        const result = divide(a, b);
        return { ...result, numerator: result.numerator * (unit === "%" ? 100n : 1n) };
    }
    return second.unit === "" && unit === first.unit ? divide(a, b) : undefined;
}

export function weeklyReviewDerivationMatches(
    op: DerivationOperation,
    inputs: readonly Decimal[],
    display: string
): boolean {
    const rendered = parseNumber(display);
    if (!rendered) return false;
    const result = calculate(op, inputs, rendered.unit);
    if (!result) return false;
    // Round half away from zero at the displayed precision, using exact fractions.
    const numerator = result.numerator * 10n ** BigInt(rendered.precision);
    const negative = numerator < 0n !== result.denominator < 0n;
    const absolute = numerator < 0n ? -numerator : numerator;
    const divisor = result.denominator < 0n ? -result.denominator : result.denominator;
    const rounded = absolute / divisor + ((absolute % divisor) * 2n >= divisor ? 1n : 0n);
    return (negative ? -rounded : rounded) === rendered.coefficient;
}
