---
"@launchstack/llm": patch
---

The agent model port from `createLangchainAgentPort` passes the caller's
`signal` to the model request. An agent told to stop used to wait for the
request in flight to finish, retries included; now that request is aborted.
