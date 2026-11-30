/** What the search dialog shows, all of it in the page's language. */
export interface SearchLabels {
    title: string;
    placeholder: string;
    inputLabel: string;
    results: string;
    /** "Nothing matches “{query}”." split around the query. */
    emptyBefore: string;
    emptyAfter: string;
    toMove: string;
    toOpen: string;
    loading: string;
    failed: string;
    close: string;
    /** The Escape key's cap, as the hint beside the input shows it. */
    escKey: string;
}

/** One thing search can find: a page, an app, a job, a section of the guide, or an action. */
export interface SearchItem {
    /** Group label, in the page's language. */
    group: string;
    label: string;
    hint?: string;
    /** Words it is also found by (an app's tagline and journey, a guide section's keywords). */
    keys?: string;
    /** Where it goes, already in the page's language. Absent for an action. */
    href?: string;
    action?: "theme" | "language";
    /** A key into SearchIndex.icons. */
    icon: string;
    /** The Beta tag's label, when the thing is a beta. */
    beta?: string;
}

/** /search.json and /zh-CN/search.json, written by `next build`. */
export interface SearchIndex {
    /** SVG markup by icon name, each drawn once. */
    icons: Record<string, string>;
    items: SearchItem[];
}
