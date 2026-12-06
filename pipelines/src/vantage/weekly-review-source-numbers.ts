/** Shared exact numeric-token semantics for fitting, validation and repair. */
export function weeklyReviewSourceContainsNumber(text: string, value: number): boolean {
    return [
        ...text.matchAll(
            /(?<![\p{L}\p{N}_,.+\-−])([+\-−]?(?:[$€£¥]\s*)?(?:\d+(?:,\d{3})*(?:\.\d+)?|\.\d+))(?![\p{L}\p{N}_]|[.,]\d|[-−+]\d)/gu
        ),
    ].some(match => Number(match[1]!.replace(/[,\s$€£¥]/g, "").replace("−", "-")) === value);
}

export const WEEKLY_REVIEW_DERIVATION_OPS = ["sum", "difference", "ratio", "count"] as const;
type DerivationOperation = (typeof WEEKLY_REVIEW_DERIVATION_OPS)[number];

export function isWeeklyReviewDerivationOperation(value: unknown): value is DerivationOperation {
    return WEEKLY_REVIEW_DERIVATION_OPS.some(op => op === value);
}

export function weeklyReviewDerivationMatches(
    op: DerivationOperation,
    values: readonly number[],
    display: string
): boolean {
    if (!values.length || values.some(value => !Number.isFinite(value))) return false;
    const rendered = parseDisplay(display);
    if (!rendered) return false;
    let result = decimal(values[0]!.toString());
    if (op === "count") result = { numerator: BigInt(values.length), denominator: 1n };
    else if (op === "ratio") {
        if (values.length !== 2 || values[1] === 0) return false;
        const divisor = decimal(values[1]!.toString());
        result = {
            numerator: result.numerator * divisor.denominator,
            denominator: result.denominator * divisor.numerator,
        };
    } else {
        for (const value of values.slice(1)) {
            const next = decimal(value.toString());
            result = {
                numerator:
                    result.numerator * next.denominator +
                    (op === "difference" ? -1n : 1n) * next.numerator * result.denominator,
                denominator: result.denominator * next.denominator,
            };
        }
    }
    // Compare exact decimal arithmetic rounded half away from zero at the
    // precision the reader sees. Percentages express the ratio times 100.
    const numerator =
        result.numerator *
        (op === "ratio" ? rendered.factor : 1n) *
        10n ** BigInt(rendered.precision);
    const denominator = result.denominator * rendered.scale;
    const negative = numerator < 0n !== denominator < 0n;
    const absolute = numerator < 0n ? -numerator : numerator;
    const divisor = denominator < 0n ? -denominator : denominator;
    const rounded = absolute / divisor + ((absolute % divisor) * 2n >= divisor ? 1n : 0n);
    return (negative ? -rounded : rounded) === rendered.coefficient;
}

function decimal(text: string): { numerator: bigint; denominator: bigint } {
    const [mantissa, exponent = "0"] = text.toLowerCase().split("e");
    const precision = (mantissa!.split(".")[1] ?? "").length - Number(exponent);
    const numerator = BigInt(mantissa!.replace(".", ""));
    return precision >= 0
        ? { numerator, denominator: 10n ** BigInt(precision) }
        : { numerator: numerator * 10n ** BigInt(-precision), denominator: 1n };
}

function parseDisplay(display: string) {
    // Exactly one numeric value, with optional currency and a nonnumeric unit.
    // Anchoring prevents concatenating multiple numbers or accepting prose.
    const match =
        /^\s*(\()?([+\-−]?)(?:[$€£¥]\s*|[A-Z]{3}\s+)?([+\-−]?)((?:\d{1,3}(?:,\d{3})+|\d+)(?:\.\d+)?|\.\d+)\s*(%|[\p{L}]+(?:[ /-][\p{L}]+)*)?(\))?\s*$/u.exec(
            display
        );
    if (!match) return undefined;
    const [, open, before = "", after = "", number, unit = "", close] = match;
    if (Boolean(open) !== Boolean(close) || (before && after) || (open && (before || after)))
        return undefined;
    const sign = open ? "-" : before || after;
    const [integer = "0", fraction = ""] = number!.split(".");
    const magnitude = /^(thousand|million|billion)(?:\s|$)/i.exec(unit)?.[1]?.toLowerCase();
    const scale =
        magnitude === "thousand"
            ? 1000n
            : magnitude === "million"
              ? 1000000n
              : magnitude === "billion"
                ? 1000000000n
                : 1n;
    return {
        coefficient: BigInt((sign === "−" ? "-" : sign) + integer.replace(/,/g, "") + fraction),
        precision: fraction.length,
        factor: unit === "%" ? 100n : 1n,
        scale,
    };
}
