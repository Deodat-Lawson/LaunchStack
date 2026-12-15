import {
    buildReferences,
    extractRecommendedPages,
} from "~/app/api/agents/documentQ&A/services/references";
import type { SearchResult } from "@launchstack/retrieval/search-types";

describe("references service", () => {
    it("extracts sorted unique recommended pages and ignores invalid values", () => {
        const docs: SearchResult[] = [
            { pageContent: "A", metadata: { searchScope: "document", page: 3 } },
            { pageContent: "B", metadata: { searchScope: "document", page: 1 } },
            { pageContent: "C", metadata: { searchScope: "document", page: 3 } },
            { pageContent: "D", metadata: { searchScope: "document", page: 0 } },
            { pageContent: "E", metadata: { searchScope: "document" } },
        ];

        expect(extractRecommendedPages(docs)).toEqual([1, 3]);
    });

    it("builds query-aware snippets using childContent when available", () => {
        const docs: SearchResult[] = [
            {
                pageContent: "General parent content that does not include the key phrase.",
                metadata: {
                    searchScope: "document",
                    chunkId: 11,
                    page: 4,
                    documentId: 99,
                    documentTitle: "Policy Handbook",
                    source: "vector_ann",
                    childContent:
                        "Vacation policy states employees receive 15 days paid time off annually.",
                } as SearchResult["metadata"] & { childContent: string },
            },
        ];

        const refs = buildReferences("How many vacation days do employees receive?", docs);
        expect(refs).toHaveLength(1);
        expect(refs[0]?.page).toBe(4);
        expect(refs[0]?.documentTitle).toBe("Policy Handbook");
        expect(refs[0]?.snippet.toLowerCase()).toContain("vacation");
    });

    it("quotes the document's own words, without the breadcrumb or a line's escape", () => {
        // How the chunker stores an OCR'd code comment: escaped, so it is not
        // read as a heading. The document itself says "# SPARQL".
        const docs: SearchResult[] = [
            {
                pageContent:
                    "Example guide › Chapter One\n\n\\# SPARQL\nSELECT ?s WHERE { ?s ?p ?o }",
                metadata: { searchScope: "document", page: 2, documentId: 7 },
            },
        ];

        const refs = buildReferences("Which SPARQL query lists the subjects?", docs);
        expect(refs[0]?.snippet).toContain("# SPARQL");
        expect(refs[0]?.snippet).not.toContain("\\");
        expect(refs[0]?.snippet).not.toContain("Chapter One");
    });

    it("falls back to prefix snippet and omits invalid page numbers", () => {
        const docs: SearchResult[] = [
            {
                pageContent:
                    "This section explains onboarding procedures and account setup for new hires in detail.",
                metadata: {
                    searchScope: "document",
                    page: 0,
                    documentId: 10,
                },
            },
        ];

        const refs = buildReferences("What is covered here?", docs);
        expect(refs).toHaveLength(1);
        expect(refs[0]?.page).toBeUndefined();
        expect(refs[0]?.snippet.length).toBeGreaterThan(20);
    });
});
