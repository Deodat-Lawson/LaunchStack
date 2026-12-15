import type { CatalogueProgram } from "./types";

/**
 * Catalogue text is scraped from Programs' own pages, so it is untrusted: it can carry
 * markup, hidden form fields and text written to steer a grading model. The import keeps
 * it as plain, bounded text; the grading prompt then fences it per Program
 * (apps/web/src/server/accelerators/run.ts).
 */

/** Longest narrative (description, target applicants, location) kept at import. */
export const NARRATIVE_TEXT_LIMIT = 4000;
/** Longest source quote kept at import. */
export const SOURCE_QUOTE_LIMIT = 4000;
/** Longest source title kept at import. */
export const SOURCE_TITLE_LIMIT = 256;
/** Stands in for a quote that held nothing but markup. */
export const MARKUP_ONLY_QUOTE = "[The quoted passage held only page markup.]";

const ENTITIES: Record<string, string> = {
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    nbsp: " ",
};

function decodeEntities(text: string): string {
    return text.replace(/&(#x[0-9a-f]+|#[0-9]+|[a-z]+);/gi, (whole, code: string) => {
        if (code.startsWith("#")) {
            const point =
                code[1] === "x" || code[1] === "X"
                    ? Number.parseInt(code.slice(2), 16)
                    : Number.parseInt(code.slice(1), 10);
            return Number.isFinite(point) && point > 0 && point <= 0x10ffff
                ? String.fromCodePoint(point)
                : " ";
        }
        return ENTITIES[code.toLowerCase()] ?? whole;
    });
}

/**
 * Plain text from scraped text: entities decoded (before tags are removed, so an
 * encoded tag cannot survive), comments, script and style blocks and tags removed,
 * control characters dropped, spaces and blank lines collapsed (paragraph breaks kept), and the result cut to `limit`
 * characters on a word boundary where one is near.
 */
export function plainCatalogueText(raw: string, limit: number): string {
    const text = decodeEntities(raw)
        .replace(/<!--[\s\S]*?(?:-->|$)/g, " ")
        .replace(/<(script|style|noscript|template)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, " ")
        .replace(/<\/?[a-z!][^>]*>/gi, " ")
        .replace(
            /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u200b-\u200f\u2028-\u202e\u2060-\u2064\ufeff]/g,
            ""
        )
        .replace(/[ \t\r]+/g, " ")
        .replace(/ *\n */g, "\n")
        .replace(/\n{3,}/g, "\n\n")
        .trim();
    if (text.length <= limit) return text;
    const cut = text.slice(0, limit - 1);
    const space = cut.lastIndexOf(" ");
    return `${(space > limit * 0.8 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

/**
 * The Program as the catalogue stores it: every scraped text field plain and bounded.
 * IDs, URLs and dates are left alone; the schema validates them.
 */
export function sanitizeCatalogueProgram(program: CatalogueProgram): CatalogueProgram {
    const narrative = <T extends { text: string }>(field: T): T => ({
        ...field,
        text: plainCatalogueText(field.text, NARRATIVE_TEXT_LIMIT),
    });
    return {
        ...program,
        description: narrative(program.description),
        targetApplicants: narrative(program.targetApplicants),
        ...(program.location ? { location: narrative(program.location) } : {}),
        sources: program.sources.map(source => ({
            ...source,
            title: plainCatalogueText(source.title, SOURCE_TITLE_LIMIT) || source.id,
            quote: plainCatalogueText(source.quote, SOURCE_QUOTE_LIMIT) || MARKUP_ONLY_QUOTE,
        })),
    };
}
