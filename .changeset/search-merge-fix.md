---
"@launchstack/retrieval": minor
---

Search puts a right passage first far more often: the keyword leg matches
whole words, and the ensemble counts each passage once per leg.

- `ChunkBM25Retriever` folds the query and the text the same way (NFKC,
  lowercase), matches whole words only ("tax" no longer matches inside
  "syntax"), drops common English words and one-letter words, and splits
  Chinese, Japanese and Korean into two-character pieces (`lexicalTokens`,
  `queryTerms`). It scores with BM25 (k1 1.2, b 0.75), returns only chunks
  that share a term with the query (no zero-score padding), and breaks equal
  scores by lowest chunk id (`rankChunks`). It no longer ranks as LangChain's
  `BM25Retriever`.
- The document, company and multi-document ensembles are now
  `PassageFusionRetriever`s, replacing LangChain's `EnsembleRetriever`. They
  merge with `fuseRankedLists`: weighted reciprocal-rank fusion in which each
  leg counts a passage (its parent chunk id, or its text for notes and facts)
  once, at its best rank, and further pieces of it earn a small credit.
  Results come back one per passage.
- The graph retrievers name each section as `parentChunkId`, so a graph hit
  on a section merges with the keyword and vector hits on it.
- Removed `mergeSiblingChunks` from `@launchstack/retrieval/algorithms/ensemble`:
  the fusion already returns one entry per passage.
