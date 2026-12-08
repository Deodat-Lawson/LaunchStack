import { describe, expect, it } from "vitest";

import {
    buildDocumentTree,
    escapeBlockMarkers,
    unescapeBlockMarkers,
    walkTree,
    type DocumentNode,
} from "./document-tree";

/**
 * The tree is built from Markdown, but OCR engines and PDF text layers hand
 * back plain text. A plain line that opens like a heading (a code comment,
 * `# SPARQL`) used to become an H1 that every later chunk named as its
 * section. Escaping such lines keeps them text; unescaping gives back the
 * words exactly, for showing a chunk or finding it in the document.
 */

function headings(text: string): string[] {
    const found: string[] = [];
    walkTree(buildDocumentTree(text).root, (node: DocumentNode) => {
        if (node.kind === "heading") found.push(node.text);
    });
    return found;
}

describe("escapeBlockMarkers", () => {
    it.each([
        ["# SPARQL", "\\# SPARQL"],
        ["## Results", "\\## Results"],
        ["#", "\\#"],
        ["   # three spaces in", "   \\# three spaces in"],
        ["```sparql", "\\```sparql"],
        ["~~~", "\\~~~"],
        ["    ```", "    \\```"],
    ])("escapes a line that opens a heading or a fence: %j", (line, escaped) => {
        expect(escapeBlockMarkers(line)).toBe(escaped);
    });

    it.each([
        "#hashtag",
        "####### seven is not a heading",
        "    # four spaces in is code, not a heading",
        "Issue #4 is open",
        "- # a list item",
        "> # a quote",
        "C# and F# are languages",
    ])("leaves a line that opens neither alone: %j", line => {
        expect(escapeBlockMarkers(line)).toBe(line);
    });

    it("escapes every such line in a block, not only the first", () => {
        const listing = "PREFIX ex: <http://example.test/>\n# SPARQL\nSELECT ?s\n# end";
        expect(escapeBlockMarkers(listing)).toBe(
            "PREFIX ex: <http://example.test/>\n\\# SPARQL\nSELECT ?s\n\\# end"
        );
    });

    it("gives back exactly what came in, backslashes already there included", () => {
        const lines = [
            "# SPARQL",
            "\\# already escaped in the source",
            "\\\\# two backslashes",
            "```",
            "\\```",
            "  ~~~ indented",
            "Issue #4 is open",
            "plain text",
            "",
        ];
        const text = lines.join("\n");
        expect(unescapeBlockMarkers(escapeBlockMarkers(text))).toBe(text);
    });

    it("keeps an escaped line a paragraph when the tree is built", () => {
        const text = escapeBlockMarkers("# SPARQL\nSELECT ?s WHERE { ?s ?p ?o }\n```");
        const tree = buildDocumentTree(text);
        expect(headings(text)).toEqual([]);
        expect(tree.structured).toBe(false);
        expect(tree.root.children.map(child => child.kind)).toEqual(["paragraph"]);
    });
});

describe("buildDocumentTree headings", () => {
    it("keeps a heading's own trailing #", () => {
        expect(headings("## Programming in C#\n\nBody.")).toEqual(["Programming in C#"]);
    });

    it("still drops a closing sequence set apart by a space", () => {
        expect(headings("## Results ##\n\nBody.")).toEqual(["Results"]);
    });
});
