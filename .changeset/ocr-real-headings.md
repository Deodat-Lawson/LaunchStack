---
"@launchstack/conversion": patch
---

OCR'd documents carry their own headings, and an ordinary body line can no
longer pose as one. The Azure Document Intelligence adapter writes a `title`
paragraph as `# ` and a `sectionHeading` as `## `, and keeps page headers,
footers and page numbers out of the text. The Docling adapter puts back the
heading levels its blocks lose. Plain text from a PDF text layer, Azure,
Tesseract or a picture description gets a backslash before a line that opens
like a heading or a code fence (a `# comment` in an unfenced listing), so
`buildDocumentTree` keeps it a paragraph instead of making it a section.

New exports: `escapeBlockMarkers` and `unescapeBlockMarkers`, and
`quotableText` from `./ocr/chunker`, which gives a stored chunk's text as the
document has it (no breadcrumb, no escape) for quoting or finding it. An ATX
heading that ends in a `#` with no space before it ("Programming in C#") now
keeps it.
