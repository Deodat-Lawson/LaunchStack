import { Document } from "@langchain/core/documents";
import { describe, expect, it } from "vitest";

import { RANK_CONSTANT, fuseRankedLists } from "../ensemble/fusion";
import { graphSectionDocument, type GraphSectionRow } from "./section-document";

/** A keyword or vector hit on a section, as those legs return it. */
function hit(parent: number, text: string) {
    return new Document({ pageContent: text, metadata: { parentChunkId: parent } });
}

function section(id: number, content: string): GraphSectionRow {
    return { id, content, pageNumber: 3, documentId: 7n, category: "Contracts" };
}

const rrf = (weight: number, rank: number) => weight / (rank + RANK_CONSTANT);

describe("graphSectionDocument", () => {
    it("names the section as the parent the other legs key by", () => {
        const doc = graphSectionDocument(section(41, "Clause 4.2: renewal"), "graph_retriever");
        expect(doc.pageContent).toBe("Clause 4.2: renewal");
        expect(doc.metadata).toMatchObject({
            chunkId: 41,
            parentChunkId: 41,
            page: 3,
            documentId: 7,
            category: "Contracts",
            source: "graph_retriever",
        });
    });

    it("lets the merge count a graph hit on a section as the same passage", () => {
        // Keyword search put A first, meaning search put B first, and the
        // graph reached A. With the graph vote counted, A leads; filed apart
        // under its text, that vote would be dropped as a duplicate of A.
        const lexical = [hit(1, "A"), hit(2, "B")];
        const vector = [hit(2, "B"), hit(1, "A")];
        const graph = [graphSectionDocument(section(1, "A"), "neo4j_graph_retriever")];
        const fused = fuseRankedLists([lexical, vector, graph], [0.3, 0.5, 0.2]);

        // A: 0.3/61 + 0.5/62 + 0.2/61 beats B: 0.3/62 + 0.5/61; without the
        // graph vote B would lead.
        expect(rrf(0.3, 1) + rrf(0.5, 2) + rrf(0.2, 1)).toBeGreaterThan(rrf(0.3, 2) + rrf(0.5, 1));
        expect(rrf(0.3, 1) + rrf(0.5, 2)).toBeLessThan(rrf(0.3, 2) + rrf(0.5, 1));
        expect(fused.map(doc => doc.pageContent)).toEqual(["A", "B"]);
        expect(fused[0]!.metadata.mergedSiblings).toBe(3);
    });
});
