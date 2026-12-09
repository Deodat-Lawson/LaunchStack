---
"@launchstack/conversion": patch
---

Follow-ups to the OCR heading change.

- **Heading labels.** A heading's label keeps every character that is not
  emphasis, so breadcrumbs and section titles read as the heading does. That
  covers:
  - an `_` inside a word (`snake_case_names`);
  - a `*` with a space on its inner side (`A * B * C`);
  - any backslash-escaped character (Docling escapes the underscores it
    writes).
- **Docling code lines.** A `#` line that Docling wrote as code, inside a
  fenced block or indented four columns, stays code instead of becoming a
  section.
- **Code in Markdown sources.** `unescapeBlockMarkers`, and so
  `quotableText`, leaves lines inside fenced code alone. A Markdown source's
  own `\#` in code is quoted as written.
- **Picture descriptions.** A page's picture description is escaped after its
  label is put in front, so its first line no longer keeps a stray backslash.
  New export: `visualDescriptionBlock`.
