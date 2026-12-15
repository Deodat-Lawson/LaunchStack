/** @jest-environment jsdom */

import {
    citationNeedles,
    countTextMatches,
    findAllTextRanges,
    findTextRange,
    normalizeHaystackText,
    textContainsNeedle,
} from "../find-text-range";

/**
 * The citation locator turns a retrieval snippet into a DOM Range inside a
 * rendered document. Snippets are whitespace-normalized chunk text that may
 * carry markdown syntax the renderer consumed and may be clipped mid-thought,
 * so matching is normalized and falls back to shorter windows.
 */

function root(html: string): HTMLElement {
    const el = document.createElement("div");
    el.innerHTML = html;
    document.body.appendChild(el);
    return el;
}

afterEach(() => {
    document.body.innerHTML = "";
});

describe("citationNeedles", () => {
    it("puts the full snippet first and windows after", () => {
        const long = "alpha bravo charlie ".repeat(20).trim();
        const needles = citationNeedles(long);
        expect(needles[0]).toBe(long);
        expect(needles.length).toBeGreaterThan(1);
        for (const n of needles.slice(1, -1)) {
            expect(long.includes(n)).toBe(true);
        }
    });

    it("appends matchText as the last resort", () => {
        const needles = citationNeedles("some snippet text here", "keyword phrase");
        expect(needles.at(-1)).toBe("keyword phrase");
    });

    it("drops candidates too short to be selective", () => {
        expect(citationNeedles("hey", "ok")).toEqual([]);
    });
});

describe("findTextRange", () => {
    it("finds text spanning nested inline elements", () => {
        const el = root("<p>The <strong>retrieval stack</strong> indexes <em>uploads</em>.</p>");
        const range = findTextRange(el, citationNeedles("the retrieval stack indexes uploads"));
        expect(range).not.toBeNull();
        expect(range!.toString().replace(/\s+/g, " ")).toContain("retrieval stack");
    });

    it("matches despite whitespace and case differences", () => {
        const el = root("<p>Recall   improved\n\n substantially in Q3</p>");
        const range = findTextRange(el, citationNeedles("recall improved substantially IN q3"));
        expect(range).not.toBeNull();
    });

    it("matches snippets that carry markdown markers the renderer consumed", () => {
        const el = root("<p>This is a <strong>fixture document</strong> for the viewer</p>");
        const range = findTextRange(
            el,
            citationNeedles("This is a **fixture document** for the viewer")
        );
        expect(range).not.toBeNull();
    });

    it("matches a quote that carries a Markdown escape the page does not", () => {
        // A chunk stores an OCR'd code comment as "\# SPARQL" so it is not read
        // as a heading; a model quoting the chunk may keep the backslash.
        const el = root("<p># SPARQL SELECT ?s WHERE { ?s ?p ?o }</p>");
        const range = findTextRange(el, citationNeedles("\\# SPARQL SELECT ?s WHERE { ?s ?p ?o }"));
        expect(range).not.toBeNull();
        expect(range!.toString()).toContain("SPARQL SELECT");
    });

    it("falls back to a prefix window when the snippet tail is missing", () => {
        const el = root(
            "<p>Connector rate limits throttle the initial Drive backfill during rollout.</p>"
        );
        const clipped =
            "Connector rate limits throttle the initial Drive backfill during rollout, and the second half of this snippet lives in a chunk the renderer never shows anywhere at all so the full match fails";
        const range = findTextRange(el, citationNeedles(clipped));
        expect(range).not.toBeNull();
        expect(range!.toString()).toContain("Connector rate limits");
    });

    it("skips aria-hidden chrome such as line-number gutters", () => {
        const el = root(
            '<div><span aria-hidden="true">1</span><span>const x = compute();</span></div>' +
                '<div><span aria-hidden="true">2</span><span>return x;</span></div>'
        );
        const range = findTextRange(el, citationNeedles("const x = compute(); return x;"));
        expect(range).not.toBeNull();
    });

    it("returns null when nothing matches", () => {
        const el = root("<p>completely unrelated content</p>");
        expect(findTextRange(el, citationNeedles("the quick brown fox jumps"))).toBeNull();
    });
});

describe("findAllTextRanges", () => {
    it("finds every match in reading order, ignoring case", () => {
        const el = root("<p>Revenue grew. revenue fell.</p><p>REVENUE held.</p>");
        const ranges = findAllTextRanges(el, "revenue");
        expect(ranges.map(r => r.toString())).toEqual(["Revenue", "revenue", "REVENUE"]);
    });

    it("matches a phrase that a PDF text layer splits across spans and lines", () => {
        const el = root("<span>net </span><span>operating</span><br><span>income</span>");
        const ranges = findAllTextRanges(el, "net operating income");
        expect(ranges).toHaveLength(1);
        // From the first span's text to the last's; a <br> carries no text.
        expect(ranges[0]!.startContainer.textContent).toBe("net ");
        expect(ranges[0]!.endContainer.textContent).toBe("income");
        expect(ranges[0]!.toString().replace(/\s+/g, "")).toBe("netoperatingincome");
    });

    it("does not count overlapping matches twice", () => {
        expect(findAllTextRanges(root("<p>aaaa</p>"), "aa")).toHaveLength(2);
    });

    it("stops at the limit, and finds nothing for a blank query", () => {
        const el = root("<p>" + "x ".repeat(50) + "</p>");
        expect(findAllTextRanges(el, "x", 5)).toHaveLength(5);
        expect(findAllTextRanges(el, "   ")).toEqual([]);
    });
});

describe("plain-text matching", () => {
    it("normalizes text the way the DOM haystack is built", () => {
        expect(normalizeHaystackText("Net **Revenue**\n fell")).toBe("netrevenuefell");
    });

    it("counts matches like findAllTextRanges does", () => {
        const text = "Revenue grew. Net revenue fell. revenue, again";
        const el = root(`<p>${text}</p>`);
        expect(countTextMatches(text, "revenue")).toBe(findAllTextRanges(el, "revenue").length);
        expect(countTextMatches(text, "net  REVENUE")).toBe(1);
        expect(countTextMatches(text, "x", 0)).toBe(0);
        expect(countTextMatches("x ".repeat(50), "x", 5)).toBe(5);
        expect(countTextMatches(text, "   ")).toBe(0);
    });

    it("tells whether a page's text holds a citation", () => {
        const needles = citationNeedles("the quick brown fox jumps over the lazy dog");
        expect(textContainsNeedle("The quick\nbrown fox jumps over the lazy dog.", needles)).toBe(
            true
        );
        expect(textContainsNeedle("nothing like it here", needles)).toBe(false);
        expect(textContainsNeedle("anything", [])).toBe(false);
    });
});
