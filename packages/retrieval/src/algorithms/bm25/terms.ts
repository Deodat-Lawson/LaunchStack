/**
 * Words as keyword search sees them.
 *
 * A passage and a question go through the same steps, so a word matches
 * itself whatever its case, the punctuation around it, or where it sits in a
 * sentence:
 *
 * - Compatibility forms are folded (NFKC: full-width "２０２３" is "2023",
 *   the ligature "ﬁ" is "fi") and everything is lowercased.
 * - A word is a run of letters, marks and digits; anything else separates
 *   words. A "." or "," between two digits stays inside the word, so a clause
 *   number "12.3.1" or an amount "1,000" is one word.
 * - Chinese and Japanese are written without spaces, so a run of those
 *   characters becomes overlapping two-character pieces ("合同期限" gives
 *   合同, 同期, 期限); a lone character is its own piece.
 * - Single letters ("s" from "state's") and common English words ("the",
 *   "which", "does") are dropped: they are in nearly every passage and tell
 *   nothing about any of them.
 * - With `stem`, English plurals are folded onto the singular (Harman's
 *   S-stemmer: "policies" → "policy", "licenses" → "license", "laws" →
 *   "law"), for plain lowercase words of four letters or more.
 *
 * `countTerm` finds a term in folded text by scanning for it, the way the
 * lexical leg ranks a corpus without building an index; `lexicalTokens` cuts
 * text into words. The two must agree exactly (a passage's term frequency is
 * how many of its words are the term) — `terms.test.ts` checks that on
 * random text.
 */

export interface TermOptions {
    /** Fold English plurals onto the singular (S-stemmer). */
    stem?: boolean;
}

/** Common English words that say nothing about a passage. */
export const STOP_WORDS: ReadonlySet<string> = new Set(
    `a an and are as at be but by can do does for from had has have how i if in into is it its
me my no not of on or our should so than that the their them then there these they this to
was we were what when where which who whom why will with would you your`.split(/\s+/)
);

const enum Kind {
    Separator = 0,
    Letter = 1,
    Digit = 2,
    /** Han, Hiragana, Katakana: written without spaces. */
    Cjk = 3,
}

const ASCII_KIND = new Uint8Array(128);
for (let c = 97; c <= 122; c++) ASCII_KIND[c] = Kind.Letter;
for (let c = 65; c <= 90; c++) ASCII_KIND[c] = Kind.Letter;
for (let c = 48; c <= 57; c++) ASCII_KIND[c] = Kind.Digit;
ASCII_KIND[95] = Kind.Letter; // "_" joins identifiers, as \w does

const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const DIGIT = /\p{N}/u;
const WORD = /[\p{L}\p{M}]/u;
const kinds = new Map<number, Kind>();

/** The kind of a character in the basic plane (not a surrogate). */
function kindOf(code: number): Kind {
    if (code < 128) return ASCII_KIND[code] as Kind;
    let kind = kinds.get(code);
    if (kind === undefined) {
        const ch = String.fromCharCode(code);
        kind = CJK.test(ch)
            ? Kind.Cjk
            : DIGIT.test(ch)
              ? Kind.Digit
              : WORD.test(ch)
                ? Kind.Letter
                : Kind.Separator;
        kinds.set(code, kind);
    }
    return kind;
}

/**
 * Characters outside the basic plane are two code units. A letter there (a
 * rare ideograph, say) is part of a word, kept whole; anything else (an
 * emoji) separates words. Both halves of the pair get the pair's kind.
 */
const astralKinds = new Map<number, Kind>();
const ASTRAL_WORD = /[\p{L}\p{M}\p{N}]/u;

function astralKind(codePoint: number): Kind {
    let kind = astralKinds.get(codePoint);
    if (kind === undefined) {
        kind = ASTRAL_WORD.test(String.fromCodePoint(codePoint)) ? Kind.Letter : Kind.Separator;
        astralKinds.set(codePoint, kind);
    }
    return kind;
}

/** The kind of the character at `at`, surrogate pairs taken whole. */
function kindAt(s: string, at: number): Kind {
    const code = s.charCodeAt(at);
    if (code < 0xd800 || code > 0xdfff) return kindOf(code);
    if (code <= 0xdbff) {
        const low = s.charCodeAt(at + 1);
        return low >= 0xdc00 && low <= 0xdfff ? astralKind(s.codePointAt(at)!) : Kind.Separator;
    }
    const high = s.charCodeAt(at - 1);
    return at > 0 && high >= 0xd800 && high <= 0xdbff
        ? astralKind(s.codePointAt(at - 1)!)
        : Kind.Separator;
}

const NON_ASCII = /[^\x00-\x7f]/;

/** NFKC (only text outside ASCII can change) and lowercase. */
export function foldText(text: string): string {
    return (NON_ASCII.test(text) ? text.normalize("NFKC") : text).toLowerCase();
}

function isWordKind(kind: Kind): boolean {
    return kind === Kind.Letter || kind === Kind.Digit;
}

/** "." or "," between two digits, which stays inside a number. */
function joinsNumber(s: string, at: number): boolean {
    const c = s.charCodeAt(at);
    return (
        (c === 46 || c === 44) &&
        at > 0 &&
        at + 1 < s.length &&
        kindAt(s, at - 1) === Kind.Digit &&
        kindAt(s, at + 1) === Kind.Digit
    );
}

/** Where the word starting at `start` ends (exclusive). */
function wordEnd(s: string, start: number): number {
    let at = start + 1;
    while (at < s.length) {
        if (isWordKind(kindAt(s, at)) || joinsNumber(s, at)) at++;
        else break;
    }
    return at;
}

/** Whether a word starts at `at`: a word character not continuing the word before it. */
function startsWord(s: string, at: number): boolean {
    if (!isWordKind(kindAt(s, at))) return false;
    if (at === 0) return true;
    return !isWordKind(kindAt(s, at - 1)) && !joinsNumber(s, at - 1);
}

/** Harman's S-stemmer, for plain lowercase words of four letters or more. */
function stemPlural(word: string): string {
    if (word.length < 4 || !/^[a-z]+$/.test(word)) return word;
    if (word.endsWith("ies") && !word.endsWith("eies") && !word.endsWith("aies")) {
        return word.slice(0, -3) + "y";
    }
    if (
        word.endsWith("es") &&
        !word.endsWith("aes") &&
        !word.endsWith("ees") &&
        !word.endsWith("oes")
    ) {
        return word.slice(0, -1);
    }
    if (word.endsWith("s") && !word.endsWith("us") && !word.endsWith("ss")) {
        return word.slice(0, -1);
    }
    return word;
}

/** The term a word stands for, or null when it is dropped. */
function termOf(word: string, options: TermOptions): string | null {
    if (word.length === 1 && kindOf(word.charCodeAt(0)) === Kind.Letter) return null;
    if (STOP_WORDS.has(word)) return null;
    return options.stem ? stemPlural(word) : word;
}

/** The terms of already folded text, in order, repeats included. */
function termsOfFolded(s: string, options: TermOptions, out: string[]): string[] {
    const n = s.length;
    let at = 0;
    while (at < n) {
        const kind = kindAt(s, at);
        if (kind === Kind.Separator) {
            at++;
        } else if (kind === Kind.Cjk) {
            let end = at + 1;
            while (end < n && kindAt(s, end) === Kind.Cjk) end++;
            if (end - at === 1) out.push(s[at]!);
            else for (let p = at; p < end - 1; p++) out.push(s.slice(p, p + 2));
            at = end;
        } else {
            const end = wordEnd(s, at);
            const term = termOf(s.slice(at, end), options);
            if (term !== null) out.push(term);
            at = end;
        }
    }
    return out;
}

/** The terms of `text`, in order, repeats included. */
export function lexicalTokens(text: string, options: TermOptions = {}): string[] {
    return termsOfFolded(foldText(text), options, []);
}

/** How many terms `text` has: its length for BM25. */
export function termCount(text: string, options: TermOptions = {}): number {
    return termsOfFolded(foldText(text), options, []).length;
}

/** A query's distinct terms, in the order they first appear. */
export function queryTerms(query: string, options: TermOptions = {}): string[] {
    return [...new Set(lexicalTokens(query, options))];
}

/** What to look for in folded text to find every word that is `term`: a plural's singular may not be a prefix ("policies"). */
function needleOf(term: string, options: TermOptions): string {
    return options.stem && term.length >= 2 && term.endsWith("y") && /^[a-z]+$/.test(term)
        ? term.slice(0, -1)
        : term;
}

/**
 * How many of the words (or two-character pieces) of folded text `s` are
 * `term`: what counting `lexicalTokens` would give, found by scanning for the
 * term instead of cutting the whole text into words.
 */
export function countTerm(s: string, term: string, options: TermOptions = {}): number {
    if (term.length === 0) return 0;
    const first = kindAt(term, 0);
    let count = 0;
    if (first === Kind.Cjk) {
        // A piece: two characters of a run, or a run of one.
        let at = s.indexOf(term);
        while (at !== -1) {
            if (term.length === 2) count++;
            else if (
                (at === 0 || kindAt(s, at - 1) !== Kind.Cjk) &&
                (at + 1 >= s.length || kindAt(s, at + 1) !== Kind.Cjk)
            ) {
                count++;
            }
            at = s.indexOf(term, at + 1);
        }
        return count;
    }
    const needle = needleOf(term, options);
    let at = s.indexOf(needle);
    while (at !== -1) {
        if (startsWord(s, at)) {
            const end = wordEnd(s, at);
            if (termOf(s.slice(at, end), options) === term) count++;
            at = s.indexOf(needle, end);
        } else {
            at = s.indexOf(needle, at + 1);
        }
    }
    return count;
}
