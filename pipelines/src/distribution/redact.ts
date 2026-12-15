/**
 * Text without the contact details in it: email addresses and phone numbers
 * give way to a placeholder, and everything else stays as written. For text
 * that goes to a model provider when the answer does not turn on how to reach
 * anyone. What is stored and shown never passes through here.
 *
 * An email address is plain to see. A phone number is not, because years,
 * prices, postcodes, dates and registration numbers are digits too. Digits
 * count as a phone number when the text says so (a "+" country code, or
 * "tel", "mobil", "fax" in front of them), or when there are eight or more of
 * them, written the way phone numbers are, and they do not read as something
 * else: a date, opening hours, a run of years, an amount, a street number
 * beside a postcode, or a number the text calls a registration, VAT or
 * customs number. A number that could be either is taken for a phone number:
 * an unlabelled reference number is little loss to a reader, and a phone
 * number is what this is here to keep back.
 *
 * What it does not catch: a local number of fewer than eight digits with no
 * label and no country code, digits glued to letters ("tlf12345678"), and an
 * address or a number spelled out in words ("someone at example dot com").
 */

export const EMAIL_PLACEHOLDER = "[email]";
export const PHONE_PLACEHOLDER = "[phone]";

/** A space as it is typed inside a number: plain, non-breaking or thin. */
const SPACE = String.raw`[    ]`;

// "someone [at] example [dot] com", "someone(a)example.com": addresses written
// so that a harvester misses them are addresses all the same.
const AT = String.raw`(?:@|\s?[\[({]\s?at\s?[\])}]\s?|[\[({][a@][\])}])`;
const DOT = String.raw`(?:\.|\s?[\[({]\s?(?:dot|punktum)\s?[\])}]\s?)`;
const EMAIL = new RegExp(
    String.raw`(?<![\p{L}\p{N}._%+-])(?:mailto:)?[\p{L}\p{N}][\p{L}\p{N}._%+-]*${AT}` +
        String.raw`[\p{L}\p{N}-]+(?:${DOT}[\p{L}\p{N}-]+)*${DOT}\p{L}{2,}`,
    "giu"
);

/**
 * Digits written the way phone numbers are: groups joined by a space, a dot,
 * a hyphen or a slash. Never the tail of a word or of a code with letters in
 * it (NL123456789B01).
 */
const DIGIT_RUN = new RegExp(
    String.raw`(?<![\p{L}\p{N}])(?:` +
        // +47 12 34 56 78, (+47) 12 34 56 78, +44 (0)20 7946 0000, +49 30 - 1234567
        String.raw`(?:\(\+\d{1,3}\)${SPACE}?|\+${SPACE}?)\d` +
        String.raw`(?:(?:${SPACE}?[-‑/]${SPACE}?|${SPACE}|\.)?(?:\d|\(\d{1,5}\)${SPACE}?(?=\d)))+` +
        // 12 34 56 78, (555) 010-0100, 030 / 1234567
        String.raw`|(?:\(\d{1,5}\)${SPACE}?|0\d{1,4}${SPACE}[-‑/]${SPACE})?\d` +
        String.raw`(?:(?:${SPACE}|[.\-‑/])?\d)+` +
        String.raw`)(?![\p{L}\p{N}])`,
    "gu"
);

/**
 * Digits with dots, hyphens or spaces in them that are not a phone number
 * whatever stands around them. They are held aside while phone numbers are
 * looked for, so that a number beside one is still found.
 */
const NEVER_A_PHONE = new RegExp(
    [
        // 27.11.2024, 11/27/2024, 2024-11-27
        String.raw`(?<!\d)(?:\d{1,2}([.\-/])\d{1,2}\1(?:19|20)\d{2}|(?:19|20)\d{2}([.\-/])\d{1,2}\2\d{1,2})(?!\d)`,
        // 08.00-16.00
        String.raw`(?<!\d\.?)(?:[01]?\d|2[0-4])[.:][0-5]\d\s?[-–]\s?(?:[01]?\d|2[0-4])[.:][0-5]\d(?!\d|\.\d)`,
        // 0800-1600: opening hours start and end on the quarter hour
        String.raw`(?<!\d[ .\-/]?)(?:[01]\d|2[0-4])(?:00|15|30|45)\s?[-–]\s?(?:[01]\d|2[0-4])(?:00|15|30|45)(?![ .\-/]?\d)`,
        // 1998-2024, 2019/2020, 2021 2022 2023
        String.raw`(?<!\d[ .\-/]?)(?:1[5-9]|20)\d{2}(?:(?:\s?[-–/]\s?|\s)(?:1[5-9]|20)\d{2})+(?![ .\-/]?\d)`,
        // MD 21201-1234
        String.raw`(?<=\b[A-Z]{2} )\d{5}-\d{4}(?!\d)`,
    ].join("|"),
    "g"
);
/** Stands where a date, opening hours, years or a ZIP+4 code was held aside. */
const HELD = "";

/** Words that say the digits after them are a phone number. */
const SAYS_PHONE = new RegExp(
    String.raw`(?<!\p{L})(?:tel|tlf|tfn|telefon\p{L}*|telefoon\p{L}*|telephone|téléphone|tél|teléfono|telefono|telefax` +
        String.raw`|phone|mob|mobil\p{L}*|mobiel|móvil|handy|cell|cellphone|cellulare|fax|faks|whatsapp)` +
        String.raw`(?:[\s.]{0,2}(?:nr|no|num\p{L}*))?[^\p{L}\p{N}]{0,4}$`,
    "iu"
);

/**
 * Words that say the digits after them are a registration, VAT or customs
 * number: "Org.nr.", "Company No.", "KvK-nummer:", "VAT Reg No.", "HS code",
 * with a country code or "is" between them and the number ("MVA-nr: NO",
 * "org.nr. er"). Only words that are not also names: "HS AS 12 34 56 78" is
 * a company and its phone number.
 */
const SAYS_REGISTER = new RegExp(
    String.raw`(?<!\p{L})(?:` +
        String.raw`(?:org\p{L}*|company|registration|registered|reg|tax|business)[\s.-]{0,2}(?:nr|nummer|no|number|id)` +
        String.raw`|registered in[^\p{N}]{0,30}?[\s.](?:no|number)` +
        String.raw`|foretaks(?:nr|nummer)|steuer(?:nummer|[\s.-]{0,2}nr)` +
        String.raw`|(?:vat|mva|moms|btw|tva|ust|kvk|cvr|hs|hts|taric)(?:[\s.-]{0,2}(?:nr|nummer|no|number|reg\p{L}*|id\p{L}*|code|kode))*` +
        String.raw`|siret|siren|cif|nif|nip|regon|che(?=-)` +
        String.raw`)\p{L}{0,3}[^\p{L}\p{N}]{0,4}` +
        String.raw`(?:(?:no|se|dk|fi|nl|be|de|at|ch|fr|gb|uk|ie|es|pt|it|pl|cz|eu|er|is|ist|est|lautet)[\s-]?)?$`,
    "iu"
);

/** A currency straight before the digits: an amount. */
const MONEY_BEFORE = /(?:[€$£¥]|(?<!\p{L})(?:kr|nok|sek|dkk|eur|usd|gbp|chf|pln|czk)\.?)\s?$/iu;

/**
 * Straight after the digits: a decimal part, a currency, a percent sign or
 * "million" (an amount), or "MVA" (a Norwegian organisation number).
 */
const NOT_A_PHONE_AFTER =
    /^(?:[.,]\d{1,2}(?!\s?\d)|\s?(?:[€$£¥%‰]|,-|(?:kr|kroner|kronor|nok|sek|dkk|eur|euros?|usd|dollars?|gbp|chf|pln|czk|percent|prosent|procent|prozent|mill\p{L}*|mrd|mva)(?!\p{L})))/iu;

/** 12 500 000 or 12.500.000: threes after the first group, the way amounts are written. */
const IN_THREES = new RegExp(String.raw`^[1-9]\d{0,2}(?:(?:${SPACE}|\.)\d{3})+$`);
const ONE_SPACE = new RegExp(`^${SPACE}$`);
const A_YEAR = /^(?:19|20)\d{2}$/;

/** How much text on either side of a number is read for what it is. */
const BEFORE = 48;
const AFTER = 16;

/** Eight or more digits, grouped like a phone number, that read as something else. */
function readsAsAnotherNumber(run: string): boolean {
    const groups = run.match(/\d+/g) ?? [];
    const [first = "", second = ""] = groups;
    // An amount, unless it is nine digits in threes that are not round: Spanish,
    // Portuguese, Polish and Czech phone numbers are written exactly like that.
    if (IN_THREES.test(run)) return first.length < 3 || groups.slice(1).every(g => g === "000");
    // 10 000-12 000: a range of amounts.
    const sides = run.split("-");
    if (sides.length === 2 && sides.every(side => IN_THREES.test(side))) return true;
    // 2023 12 500 000: a year and an amount.
    if (
        run.startsWith(first) &&
        A_YEAR.test(first) &&
        ONE_SPACE.test(run.charAt(first.length)) &&
        IN_THREES.test(run.slice(first.length + 1))
    )
        return true;
    if (groups.length !== 2) return false;
    const join = run.slice(run.search(/\d/) + first.length, run.length - second.length);
    // 59.913868 and 0.12345678: a decimal.
    if (join === "." && (first === "0" || !first.startsWith("0"))) return true;
    // 030 1234567: an area code and a number.
    if (first.startsWith("0")) return false;
    // 1169/2011: a reference or a ratio; 333/1234567 is a phone number.
    if (join === "/") return second.length <= 4;
    // 123 10115: a street number and a postcode.
    return ONE_SPACE.test(join) && first.length <= 4 && second.length === 5;
}

function isPhoneNumber(run: string, before: string, after: string): boolean {
    const digits = run.replace(/\D/g, "").length;
    if (SAYS_PHONE.test(before)) return digits >= 5;
    if (digits < 8) return false;
    if (MONEY_BEFORE.test(before) || NOT_A_PHONE_AFTER.test(after)) return false;
    if (/^\(?\+/.test(run)) return true;
    return !SAYS_REGISTER.test(before) && !readsAsAnotherNumber(run);
}

/** The text with every email address and phone number replaced by a placeholder. */
export function withoutContactDetails(text: string): string {
    const held: string[] = [];
    const searched = text
        .replaceAll(HELD, "")
        .replace(EMAIL, EMAIL_PLACEHOLDER)
        .replace(NEVER_A_PHONE, match => {
            held.push(match);
            return HELD;
        });
    return searched
        .replace(DIGIT_RUN, (run: string, at: number) =>
            isPhoneNumber(
                run,
                searched.slice(Math.max(0, at - BEFORE), at),
                searched.slice(at + run.length, at + run.length + AFTER)
            )
                ? PHONE_PLACEHOLDER
                : run
        )
        .replaceAll(HELD, () => held.shift() ?? "");
}
