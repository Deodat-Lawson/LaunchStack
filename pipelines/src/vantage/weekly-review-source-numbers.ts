/** One closed numeric grammar shared by display, source evidence and repairs. */
// Codes are distinct from symbols: USD and $ never imply a currency conversion.
const currencyCodes = (Intl as typeof Intl & { supportedValuesOf(key: "currency"): string[] })
    .supportedValuesOf("currency")
    .join("|");
const insensitiveWords = (words: string[]) =>
    words
        .map(word => word.replace(/[a-z]/g, letter => `[${letter}${letter.toUpperCase()}]`))
        .join("|");
type Unit = string;
type Decimal = { coefficient: bigint; precision: number; unit: Unit; scale?: bigint };
type Fraction = { numerator: bigint; denominator: bigint };
const currency = String.raw`(?:\p{Sc}|(?:${currencyCodes})(?![\p{L}_]))`;
const percentage = String.raw`(?:%|(?:${insensitiveWords(["percent", "pct"])})(?![\p{L}\p{N}_]))`;
const scale = String.raw`(?:${insensitiveWords(["thousand", "million", "billion", "bn", "k", "m"])})(?![\p{L}\p{N}_])`;
const digits = String.raw`(?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+`;
const numericValue = new RegExp(
    String.raw`^(?<open>\()?[ ]*(?<sign>[+\u2212-])?(?<currency>${currency})?[ ]*(?<digits>${digits})(?:[ ]*(?<scale>${scale}))?(?:[ ]*(?<percent>${percentage})|[ ]*(?<trailingCurrency>${currency}))?[ ]*(?<close>\))?$`,
    "u"
);
// A source token spans the entire number, including accounting parentheses and
// affixes. Malformed suffixes and adjacent arithmetic stay in the span so the
// parser cannot mistake a valid-looking fragment for exact evidence.
const sourceDigits = String.raw`(?:\d+(?:(?:[.,+/:\u2044\u2215]|[ ]+)\d+)*|\.\d+)`;
const sourcePrefix = String.raw`(?:[+\u2212\p{Sc}-][ ]*|(?:${currencyCodes})[ ]*)*`;
const rangeWords = insensitiveWords(["to", "through"]);
const conjunction = insensitiveWords(["and"]);
const unsupportedUnits = insensitiveWords([
    "trillion",
    "basis point",
    "basis points",
    "bps",
    "per cent",
    "percentage point",
    "percentage points",
]);
const sourceSuffix = String.raw`(?:[ ]*(?:${scale}|${percentage}|${currency}|(?:${unsupportedUnits})(?![\p{L}\p{N}_]))|(?!(?:${rangeWords}|${conjunction})(?![\p{L}_]))[\p{L}\p{N}_]+)*`;
const sourceNumber = String.raw`(?:\([ ]*)?${sourcePrefix}${sourceDigits}${sourceSuffix}(?:[ ]*\))?`;
const sourceExpression = String.raw`${sourceNumber}(?:[ ]*[/\u2044\u2215\u00d7\u00b7*^][ ]*${sourceNumber})*`;
const sourceValue = new RegExp(
    String.raw`(?<![\p{L}\p{N}_,.+\u2212\p{Sc}(/:\p{Pd}\u2044\u2215])${sourceExpression}`,
    "gu"
);
const followingValue = new RegExp(sourceExpression, "uy");
const rangeConnector = new RegExp(
    String.raw`\s*(?:[\p{Pd}\u2212]|(?:${rangeWords})(?![\p{L}_]))\s*`,
    "uy"
);
const betweenConnector = /\s*and(?![\p{L}_])\s*/iuy;
const betweenPrefix = /(?<![\p{L}\p{N}_])between\s*$/iu;
const unsupportedContinuation = new RegExp(
    String.raw`^(?:[\p{L}\p{N}_%]|[.,+/:\u2044\u2215]\d|[ ]+\d|[ ]*[\u00d7\u00b7*^/\u2044\u2215]|[ ]+(?:thousand|million|billion|trillion|basis points?|bps|per cent|percentage points?))`,
    "iu"
);

function readSourceToken(text: string, pattern: RegExp) {
    const match = pattern.exec(text);
    return (
        match && {
            start: match.index,
            end: pattern.lastIndex,
            number: parseNumber(match[0]),
        }
    );
}

function connectedSourceEnd(
    text: string,
    token: NonNullable<ReturnType<typeof readSourceToken>>
): number {
    let nextEnd = token.end;
    betweenConnector.lastIndex = token.end;
    let conjunction = betweenConnector.exec(text);
    if (conjunction && !betweenPrefix.test(text.slice(0, token.start))) conjunction = null;
    // The connector is scoped to the gap between whole numeric tokens. A
    // malformed endpoint still makes the compound span unsafe as exact evidence.
    while (true) {
        rangeConnector.lastIndex = nextEnd;
        const connector = conjunction ?? rangeConnector.exec(text);
        if (!connector) return nextEnd;
        followingValue.lastIndex = connector.index + connector[0].length;
        const next = readSourceToken(text, followingValue);
        if (!next) return nextEnd;
        nextEnd = next.end;
        conjunction = null;
    }
}

function normalizeSpaces(text: string): string {
    return text.replace(/[\p{Zs}\t\ufeff]/gu, " ");
}

function parseNumber(text: string): Decimal | undefined {
    const match = numericValue.exec(normalizeSpaces(text).trim())?.groups;
    if (
        !match ||
        Boolean(match.open) !== Boolean(match.close) ||
        (match.open && match.sign) ||
        (match.currency && (match.percent || match.trailingCurrency))
    )
        return;
    const [integer = "", fraction = ""] = match.digits!.split(".");
    const magnitude = BigInt(integer.replaceAll(",", "") + fraction);
    const marker = match.scale?.toLowerCase();
    return {
        coefficient:
            match.open || match.sign === "-" || match.sign === "\u2212" ? -magnitude : magnitude,
        precision: fraction.length,
        unit: match.percent ? "%" : (match.currency ?? match.trailingCurrency ?? "").toUpperCase(),
        ...(marker
            ? {
                  scale:
                      marker === "k" || marker === "thousand"
                          ? 1000n
                          : marker === "m" || marker === "million"
                            ? 1000000n
                            : 1000000000n,
              }
            : {}),
    };
}

function decimalFraction(value: Decimal): Fraction {
    return {
        numerator: value.coefficient * (value.scale ?? 1n),
        denominator: 10n ** BigInt(value.precision),
    };
}

function equalFraction(a: Fraction, b: Fraction): boolean {
    return a.numerator * b.denominator === b.numerator * a.denominator;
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

/** Resolve a literal mantissa or expanded amount only when its physical amount and tag agree. */
export function weeklyReviewSourceNumber(text: string, value: number): Decimal | undefined {
    const expected = weeklyReviewDeclaredNumber(value);
    if (!expected) return;
    const declared = decimalFraction(expected);
    const normalized = normalizeSpaces(text);
    const tokens = new RegExp(sourceValue);
    let result: Decimal | undefined;
    for (
        let token = readSourceToken(normalized, tokens);
        token;
        token = readSourceToken(normalized, tokens)
    ) {
        const connectedEnd = connectedSourceEnd(normalized, token);
        if (connectedEnd > token.end) {
            tokens.lastIndex = connectedEnd;
            continue;
        }
        const source = token.number;
        if (!source || unsupportedContinuation.test(normalized.slice(token.end))) continue;
        const actual = decimalFraction(source);
        const absolute = actual.numerator < 0n ? -actual.numerator : actual.numerator;
        if (absolute > BigInt(Number.MAX_SAFE_INTEGER) * actual.denominator) continue;
        const literal = { numerator: source.coefficient, denominator: actual.denominator };
        if (!equalFraction(actual, declared) && !equalFraction(literal, declared)) continue;
        if (
            result &&
            (result.unit !== source.unit || !equalFraction(decimalFraction(result), actual))
        )
            return;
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
    const a = decimalFraction(first);
    // A single cited quantity is an identity operation regardless of the label.
    if (!second) return unit === first.unit ? a : undefined;
    if (op === "count")
        return unit === "" ? { numerator: BigInt(inputs.length), denominator: 1n } : undefined;
    if (op === "sum" || op === "difference") {
        if (unit !== first.unit || inputs.some(value => value.unit !== unit)) return;
        return inputs
            .slice(1)
            .reduce(
                (total, value) => combine(total, decimalFraction(value), op === "sum" ? 1n : -1n),
                a
            );
    }
    if (inputs.length !== 2) return;
    const b = decimalFraction(second);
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
    if (
        rendered.scale &&
        ((op === "count" && inputs.length > 1) ||
            (rendered.coefficient === 0n && result.numerator !== 0n))
    )
        return false;
    // Round half away from zero at the displayed precision, using exact fractions.
    const numerator = result.numerator * 10n ** BigInt(rendered.precision);
    const negative = numerator < 0n !== result.denominator < 0n;
    const absolute = numerator < 0n ? -numerator : numerator;
    const divisor =
        (result.denominator < 0n ? -result.denominator : result.denominator) *
        (rendered.scale ?? 1n);
    const rounded = absolute / divisor + ((absolute % divisor) * 2n >= divisor ? 1n : 0n);
    return (negative ? -rounded : rounded) === rendered.coefficient;
}
