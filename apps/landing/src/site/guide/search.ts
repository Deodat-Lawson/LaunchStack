/**
 * The deployment guide's own search, as pure functions with no content in
 * them, so the browser gets only these few lines and each section's text
 * (built on the server by guideSearchText in ./content.ts).
 *
 * A query matches a section when every word of it appears somewhere in the
 * section's text, inside a word or whole ("oauth" finds GOOGLE_OAUTH_CLIENT_ID),
 * ignoring case.
 */

/**
 * A section's search text: each whitespace-separated word once, lower-cased.
 * A query word never holds whitespace, so it is found in this text exactly
 * when it is found in the section's full text, and the text is about half as
 * long.
 */
export function searchText(parts: string[]): string {
    const words = parts.join(" ").toLowerCase().split(/\s+/).filter(Boolean);
    return [...new Set(words)].join(" ");
}

/** The words of a query, lower-cased. An empty query has none, and matches everything. */
export function queryWords(query: string): string[] {
    return query.trim().toLowerCase().split(/\s+/).filter(Boolean);
}

/** Whether a section's search text holds every word of the query. */
export function matchesQuery(text: string, query: string): boolean {
    return queryWords(query).every(word => text.includes(word));
}
