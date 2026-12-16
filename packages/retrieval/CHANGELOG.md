# @launchstack/retrieval

## 0.2.0

### Minor Changes

- ba11446: Reorganize the engine by feature (ADR-008). The kind-based packages
  (protocol/application/adapters/core) dissolve into feature packages that
  each own their tools, wire contracts, and clients; the product verticals
  move to the top-level pipelines/ tier. Nothing was ever published under
  the old names, so they are deleted rather than deprecated.
- 64bb234: Rename `@launchstack/search` to `@launchstack/retrieval` and consolidate
  every retrieval algorithm and tool into it, organized as one documented
  folder per algorithm: `algorithms/{bm25,vector,fusion,ensemble,rlm,graph,
reranking}` and `tools/{citation-builder,grounded-retrieval,rag-search-tool,
rlm-search}`. The RLM, graph, and ensemble retrievers move in from apps/web;
  the predictive-analysis ANN strategies become named modules behind the
  vector retriever; grounded-retrieval moves over from `@launchstack/tools`
  (a re-export keeps the old path). The `RagPort` contract is unchanged; the
  ensemble's env reads become `configureEnsemble()` injected by the
  composition root; old subpaths (`./retrievers`, `./reranking`,
  `./citation-builder`) survive one release as aliases. The old package name
  is lint-banned alongside the ADR-008 legacy names.
- 5a701e4: Search puts a right passage first far more often: the keyword leg matches
  whole words, and the ensemble counts each passage once per leg.
  - `ChunkBM25Retriever` folds the query and the text the same way (NFKC,
    lowercase), matches whole words only ("tax" no longer matches inside
    "syntax"), drops common English words and one-letter words, and splits
    Chinese and Japanese into two-character pieces (`lexicalTokens`,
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

- f2ac582: Company-scoped retrieval accepts an optional `DocumentScope` (ADR-010):
  `CompanySearchOptions.scope` limits the chunk candidates to the folders and
  documents the caller may read, and `ChunkRow` / result metadata carry the
  document's `category` so callers can re-check scope after retrieval. The brick
  receives folder names and document ids only — never a user, group, or grant.
  Omitting `scope` keeps the previous behaviour.

### Patch Changes

- 108c0d2: Workspace search and the company profile wait less and repeat less work, with
  the same results.
  - Retrieval: `ChunkBM25Retriever` scores without a RegExp per term per chunk.
    The company, multi-document and single-document searches start
    their vector and facts legs before the lexical corpus loads, and company
    search loads its corpus once. The `load*Corpus` loaders keep each corpus
    between searches while its fingerprint (per file: version, title, folder,
    chunk count, highest chunk id, bytes of text) matches; a search with nothing
    kept loads at once and fingerprints the rows it read. `forgetKeptCorpora()`
    drops them.
  - Pipelines: the company profile's rebuild and per-upload refresh find stale
    sources with one query (`listSourceStates`: each source row and its current
    chunk count) and read only those; `listDocumentSources` lists the
    workspace's files with their source rows in one query.

- Updated dependencies [862fabc]
- Updated dependencies [fafd939]
- Updated dependencies [c8750e4]
- Updated dependencies [1237451]
- Updated dependencies [2c09443]
- Updated dependencies [bb64f34]
- Updated dependencies [ee41d64]
- Updated dependencies [ba11446]
- Updated dependencies [fc83cb5]
- Updated dependencies [47f1803]
- Updated dependencies [48a00a6]
- Updated dependencies [b08dc2a]
- Updated dependencies [20b85c7]
- Updated dependencies [47f1803]
- Updated dependencies [bbb6f8b]
- Updated dependencies [52bab9f]
  - @launchstack/llm@0.2.0
  - @launchstack/store@0.2.0
  - @launchstack/runtime@0.2.0
  - @launchstack/evidence@0.1.0
  - @launchstack/indexing@0.2.0
