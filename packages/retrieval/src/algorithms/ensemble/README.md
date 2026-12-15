# ensemble — leg orchestration and fusion

**What it is.** The composition layer: it assembles the retrieval legs
(BM25 + vector always; knowledge-graph, user-notes and company-facts when
configured), fuses their rankings, and hands the fused list to the reranker.

**How it works.** Each leg returns `topK × 4` candidates;
`PassageFusionRetriever` (`fusion.ts`) fuses them with weighted Reciprocal
Rank Fusion — a passage's score is the weighted sum of `1/(rank + 60)`
across the legs that returned it, so agreement between legs beats a high
rank in any single leg. Defaults: `[0.4, 0.6]` (bm25, vector),
`[0.3, 0.5, 0.2]` with the graph leg, `+0.15` for the notes leg, `+0.2` for
the company-facts leg. After fusion, the optional second-pass reranker
reorders the pool and the top `topK` survive. Every search logs a per-leg
breakdown (`Leg breakdown: chunk=…, note=…`) so a silently dead leg is
visible in the logs, not just a smaller total.

**One entry per passage, counted in full once.** The vector leg ranks pieces
of passages, so one passage can come back several times. Each leg counts a
passage in full once, at its best rank; a passage is its parent chunk id
(the keyword, vector and graph legs all name it), or its text for notes and
facts. LangChain's `EnsembleRetriever`,
which this replaced, keyed by text and added up every piece in full, so long
passages that matched loosely in many pieces beat the short one that
answered. Further pieces still earn a small share (`PieceCredit`): a
twentieth across files (`WORKSPACE_PIECE_SHARE`), a tenth inside one file of
50 passages or more (`LONG_FILE_PIECE_SHARE`, `LONG_FILE_PASSAGES`), nothing
inside a shorter file, and less for a passage longer than the searched
passages' average (the lexical leg knows it: `meanPassageChars`). That keeps
the page with the asked-about clause ahead of a contract's title page in a
binder, without letting a passage win on length. The entry kept for a passage
is the first one the legs returned; `mergedSiblings` says how many entries
fell into it. The shares were set on the accuracy tests below.

**Measured (2026-12-08).** The app's own search code before and after this
merge, on the same data and the same recorded question vectors
(`legacy-openai-1536`): the percent of questions with a right passage first,
in the top 5, and anywhere in what the search returns (16 passages for Chat).
`*` marks a change a paired sign test puts beyond chance (p < 0.05).

| Test                                     | Questions |         First |         Top 5 |         Found |
| ---------------------------------------- | --------: | ------------: | ------------: | ------------: |
| Finance posts, 2,000 (Chat)              |       648 | 25.9 → 64.5\* | 55.4 → 84.0\* | 88.3 → 92.4\* |
| Finance posts, 5,000 (Chat)              |       648 | 24.4 → 59.3\* | 57.9 → 80.6\* | 87.7 → 91.0\* |
| Finance posts, 20,000 (Chat)             |       216 | 27.8 → 52.8\* | 60.2 → 73.1\* |   87.0 → 88.0 |
| Finance posts, 57,600 (Chat)             |       216 | 20.4 → 45.4\* | 52.8 → 66.2\* |   84.7 → 82.9 |
| 510 contracts in one workspace (Chat)    |       300 | 36.0 → 45.3\* | 78.7 → 84.0\* |   95.7 → 96.0 |
| Contract binders, whole workspace (Chat) |       300 |   31.0 → 34.3 | 67.7 → 72.7\* |   85.7 → 88.3 |
| Local files (Chat)                       |       200 | 38.5 → 64.0\* | 68.0 → 92.0\* | 91.0 → 95.5\* |
| One contract at a time (5 passages)      |       600 | 47.8 → 68.8\* | 91.7 → 94.2\* |             — |
| One binder at a time (5 passages)        |       300 |   40.7 → 40.3 |   84.7 → 82.3 |             — |

No test or search path got worse beyond chance. Moving weight toward the
vector leg helps the public finance and contract sets and costs the
local-files set beyond chance, so the weights stayed at `[0.4, 0.6]`.

**Order of work.** Only the lexical leg needs a corpus loaded before it can
score; every other leg works from the query alone. So the search functions
build and start those legs first (`started-legs.ts`), load the lexical corpus
while they run, then fuse — the same legs, order and weights as the exported
`create*EnsembleRetriever` builders, so the ranking is the same and only the
waiting overlaps. A started leg still reports inside the search's one trace.
Company search loads its corpus once, for both the emptiness check and the
lexical leg.

**Configuration.** Nothing here reads `process.env`. The composition root
calls `configureEnsemble({ graphRetrieval, notesLegs, factsLegs })` (see
`config.ts`): the graph flag turns that leg on (backend picked per call —
Neo4j when configured, Postgres fallback otherwise); `notesLegs` and
`factsLegs` inject the app-owned notes and company-facts retrievers, which
live in product schema this package cannot see. The facts leg is where
entity questions ("who owns X", "which contract names Y") are meant to land:
the company-metadata projection is already a typed, cited graph of the
company, so the leg reads it instead of a co-occurrence graph (ADR-011).

**Failure.** A failing ensemble degrades to BM25-only over the same scope —
retrieval never throws to the caller; it narrows.

**When to touch it.** Weight changes shift relevance for every consumer at
once. Change them against pinned golden queries, not by eye.
