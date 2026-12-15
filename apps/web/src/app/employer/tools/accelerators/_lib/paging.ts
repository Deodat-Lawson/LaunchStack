/**
 * Paging for the Programs list, kept in the address so Back from a Program
 * shows the same rows (and the frame can put the scroll back on them).
 *
 * `page` is the first page shown (1-based) and `pages` how many consecutive
 * pages are shown from there: "Show more" grows `pages`, a page number sets
 * `page` and starts over at one. Both are left out of the address at 1.
 */

/** Programs per page. */
export const PAGE_SIZE = 25;

/** The pages shown, 1-based and inclusive, out of `pageCount` (at least 1). */
export interface Paging {
    start: number;
    end: number;
    pageCount: number;
}

export interface PagingPatch {
    page?: number;
    pages?: number;
}

/** Back to the first page alone: what every filter or sort change does. */
export const FIRST_PAGE: PagingPatch = { page: 1, pages: 1 };

function positiveInteger(value: string | null): number {
    const n = Number(value);
    return Number.isSafeInteger(n) && n >= 1 ? n : 1;
}

/**
 * The pages to show of a list of `total` rows. Values past the end — the list
 * shrank since the address was written — fall back to the last page.
 */
export function readPaging(params: URLSearchParams, total: number): Paging {
    const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
    const start = Math.min(positiveInteger(params.get("page")), pageCount);
    const end = Math.min(start + positiveInteger(params.get("pages")) - 1, pageCount);
    return { start, end, pageCount };
}

export function updatePagingParams(params: URLSearchParams, patch: PagingPatch): URLSearchParams {
    const next = new URLSearchParams(params);
    for (const key of ["page", "pages"] as const) {
        const value = patch[key];
        if (value === undefined) continue;
        if (value <= 1) next.delete(key);
        else next.set(key, String(value));
    }
    return next;
}

/** A page number, or a run of pages left out. */
export type PageItem = number | "ellipsis";

/** At most this many items: every page up to it, then first, last and a window. */
const WINDOW = 7;

/**
 * The page numbers a pager shows around `current`: every page when there are
 * at most seven, otherwise the first and last pages, the current one and its
 * neighbours, with an ellipsis for each gap (1 … 4 5 6 … 10). The pager keeps
 * the same width wherever `current` is.
 */
export function pageWindow(current: number, pageCount: number): PageItem[] {
    const pages = (from: number, to: number) =>
        Array.from({ length: to - from + 1 }, (_, i) => from + i);
    if (pageCount <= WINDOW) return pages(1, Math.max(pageCount, 1));
    const page = Math.min(Math.max(current, 1), pageCount);
    if (page <= 4) return [...pages(1, 5), "ellipsis", pageCount];
    if (page >= pageCount - 3) return [1, "ellipsis", ...pages(pageCount - 4, pageCount)];
    return [1, "ellipsis", page - 1, page, page + 1, "ellipsis", pageCount];
}
