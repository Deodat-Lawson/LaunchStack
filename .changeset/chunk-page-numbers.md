---
"@launchstack/conversion": patch
---

Every chunk is stored with the page its own text starts on. The tree chunker
stamped each chunk with the page its section started on, and a document with no
headings (what an OCR engine or a PDF text layer returns) is one section, so
every text chunk of a long PDF was stored as page 1. A fenced code block that
runs across pages now records where each later page starts
(`DocumentNode.pageBreaks`), so a piece cut from it gets its own page too.
Chunk text is unchanged.
