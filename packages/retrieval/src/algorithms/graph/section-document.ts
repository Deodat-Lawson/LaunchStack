import { Document } from "@langchain/core/documents";

/** A document section the graph legs read: one context chunk, by id. */
export interface GraphSectionRow {
    id: number;
    content: string;
    pageNumber: number | null;
    documentId: bigint;
    category: string;
}

/**
 * A section the graph traversal reached, as the ensemble sees it. A section
 * is a context chunk, so its id is the parent id the keyword and vector legs
 * name too: the merge then counts a graph hit and a keyword or vector hit on
 * the same section as one passage, with all of their votes.
 */
export function graphSectionDocument(
    row: GraphSectionRow,
    source: "graph_retriever" | "neo4j_graph_retriever"
): Document {
    return new Document({
        pageContent: row.content,
        metadata: {
            chunkId: row.id,
            parentChunkId: row.id,
            page: row.pageNumber,
            documentId: Number(row.documentId),
            category: row.category,
            source,
            searchScope: "multi-document",
            retrievalMethod: "graph_traversal",
        },
    });
}
