/**
 * A company index's text about a company, made readable.
 *
 * Exa's company records arrive as markdown that opens with the name as a
 * heading and then the name again ("# DESMI DESMI is a Industrial Machinery
 * Manufacturing company. DESMI specializes in …"), with further headings
 * ("## About …") inside. Shown as is, the first thing a member read about a
 * company was "# DESMI DESMI". Here the headings go, the doubled name goes,
 * and the record's industry sentence becomes a category, so the description
 * starts with what the company does.
 */

/** Markdown heading markers anywhere in the text ("# Acme", "## About Acme"). */
const HEADING = /(^|\s)#{1,6}\s+/g;

function escapeRegExp(s: string): string {
    return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The text without heading markers and without the name written twice at
 * its start. Anything else is left as it was.
 */
export function cleanCompanyText(text: string, name?: string | null): string {
    let out = text.replace(HEADING, "$1").replace(/\s+/g, " ").trim();
    const n = name?.trim();
    if (n) {
        const doubled = new RegExp(`^${escapeRegExp(n)}\\s+(?=${escapeRegExp(n)}\\b)`, "i");
        out = out.replace(doubled, "");
    }
    return out;
}

/** "<Name> is a <Industry> company." as the record's first sentence. */
const INDUSTRY_SENTENCE = /^(.{1,200}?)\s+is an?\s+(.{3,80}?)\s+company\.\s*/i;

export interface CompanyRecordText {
    /** What the company does, its industry sentence taken out when there was more. */
    description: string;
    /** The record's industry ("Industrial Machinery Manufacturing"), when it states one. */
    industry: string | null;
}

/**
 * The cleaned text, with the record's industry sentence read as the
 * industry. The sentence stays in the description when nothing follows it.
 */
export function readCompanyRecord(text: string, name?: string | null): CompanyRecordText {
    const clean = cleanCompanyText(text, name);
    const match = INDUSTRY_SENTENCE.exec(clean);
    if (!match) return { description: clean, industry: null };
    const industry = match[2]!.trim();
    const rest = clean.slice(match[0].length).trim();
    return { description: rest.length >= 20 ? rest : clean, industry };
}
