---
"@launchstack/llm": minor
---

Structured output no longer re-sends a failed call blindly.

- `invokeStructured` gives each call its own chat with LangChain's retries
  off. The package's provider retry still covers 429 and 503 (at most three
  sends, `Retry-After` honoured).
- A malformed, truncated, refused or schema-invalid reply gets one repair,
  then a `StructuredOutputError` with a `reason`. HTTP errors, timeouts and
  aborts are rethrown as they are.
- Every call has a per-call timeout: 90 s by default, `options.timeoutMs` to
  change it. `options.signal` is passed through to the request.
