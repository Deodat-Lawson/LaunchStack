# bm25 — lexical ranking

**What it is.** Keyword relevance over document chunks. Three layers share
this folder: SQL-side candidate fetch (current-version chunks scoped to a
document, a company, or a document set), kept corpora (`corpus-cache.ts`)
so a search does not re-fetch text that has not changed, and in-memory BM25
ranking over those candidates (`chunk-retriever.ts`).

**How it works.** BM25 scores a chunk by how often the query terms appear in
it (term frequency, saturating), how rare those terms are across the corpus
(inverse document frequency), and how long the chunk is (length
normalization). It needs no embeddings, no model call, and no index beyond
the chunk rows themselves — the fetch joins through `document` so only the
current version's chunks are ever ranked.

**When it wins.** Exact identifiers, names, codes, and rare terms — the
queries where semantic similarity is too fuzzy. It is also the ensemble's
fallback when vector search fails, because it cannot lose the query's own
words. It loses on paraphrase and synonymy; that is what the vector leg is
for.

**Exactly LangChain's ranking, faster.** `ChunkBM25Retriever` replaced
LangChain's `BM25Retriever` and ranks exactly as it did: the same scores to
the last bit, the same order, ties and zero-score padding included (padding
follows the corpus's row order). Terms are the query lowercased and split on
whitespace, matched case-sensitively as literal substrings; a chunk's length
is its count of `\w+` runs. The speed comes from counting each distinct term
once per chunk with `indexOf`, keeping word counts by chunk id, and building
Documents only for the k it returns. `chunk-retriever.test.ts` holds it to
LangChain's output on tricky and random corpora; keep that test passing if
you change the scorer.

**Kept corpora.** The `load*Corpus` loaders keep each fetched corpus and reuse
it while its fingerprint still matches: per document, its current version,
title and folder, its chunk count, highest chunk id and bytes of chunk text.
Chunks are only inserted or deleted and ids only grow, so any change moves
one of those (and an edit in place that changed a chunk's length moves the
bytes). With a corpus kept, a search reads the fingerprint (one small grouped
query) and re-fetches only when it differs. With nothing kept, it fetches at
once and takes the fingerprint from the rows it read, so a first search costs
the one query it always did. Either way, the rows are what a fresh fetch
returns, in the order the fetch that kept them returned them. An LRU budget
of 16 M counts each row's text, title and folder plus a fixed allowance per
row, and each entry's key and fingerprint. The raw `get*Chunks` fetchers stay
uncached for other callers and the fallback. `forgetKeptCorpora()` drops
every kept corpus and word count, for benchmarks that measure a freshly
started process.

**Knobs.** `topK` per creator. The ensemble hands each leg
`topK × RERANK_CANDIDATE_MULTIPLIER` candidates and fuses ranks downstream.

**Surface.** `create{Document,Company,MultiDoc}BM25Retriever`,
`ChunkBM25Retriever`, the kept-corpus loaders (`load*Corpus`), plus the raw
chunk fetchers (`get*Chunks`, `chunksToDocuments`) the fallback path reuses.

**FTS variant.** `fts.ts` is the SQL-side sibling: `to_tsquery` OR-matching
ranked by `ts_rank`, returning a plain ranked list instead of LangChain
Documents. The fusion folder's hybrid search uses it when it needs page-level
ranks without retriever machinery. Different scoring model than BM25 (no
term-frequency saturation), same job: literal-term relevance.
