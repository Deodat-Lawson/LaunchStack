---
"@launchstack/retrieval": patch
"@launchstack/pipelines": patch
---

Workspace search and the company profile wait less and repeat less work, with
the same results.

- Retrieval: `ChunkBM25Retriever` ranks exactly as LangChain's `BM25Retriever`
  (same scores bit for bit, same order and padding) without a RegExp per term
  per chunk. The company, multi-document and single-document searches start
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
