"""Per-invocation bounds for Grants graphs that share workspace model routing."""

import time
from dataclasses import dataclass

from .provider import structured

CALL_SECONDS = 30


@dataclass(frozen=True)
class Invocation:
    actor: dict
    deadline: float

    def check_time(self, reserve=0):
        if time.monotonic() + reserve >= self.deadline:
            raise TimeoutError("The Grants investigation reached its time limit.")

    def model(self, name, instructions, prompt, deps, key, token_limit, input_bytes):
        self.check_time(CALL_SECONDS)
        if len((instructions + prompt).encode()) > input_bytes:
            raise ValueError("The Grants investigation reached its model input limit.")
        value = structured(
            self.actor,
            name,
            instructions,
            prompt,
            deps,
            call_key=key,
            max_tokens=token_limit,
            timeout_ms=CALL_SECONDS * 1000,
        )
        self.check_time()
        return value
