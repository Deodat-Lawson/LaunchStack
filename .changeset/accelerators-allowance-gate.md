---
"@launchstack/scheduler": minor
---

Workflows can declare `spendsModel` for code phases that call a model
themselves. The scheduler then resolves a model on the run's behalf before
planning, so a person at their AI allowance is refused there instead of
spending in child phases that run unenforced.
