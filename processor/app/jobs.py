"""Idempotent execution. The same key runs the work once; failures are never cached so a retry really retries."""
from __future__ import annotations

import threading
from collections import OrderedDict
from typing import Callable


class IdempotentRunner:
    def __init__(self, max_entries: int = 1000):
        self._results: OrderedDict[str, dict] = OrderedDict()
        self._key_locks: dict[str, threading.Lock] = {}
        self._guard = threading.Lock()
        self._max = max_entries

    def run(self, key: str, fn: Callable[[], dict]) -> tuple[dict, bool]:
        """Returns (result, replayed). Concurrent calls with one key wait for the first and reuse its result."""
        with self._guard:
            lock = self._key_locks.setdefault(key, threading.Lock())
        with lock:
            if key in self._results:
                return self._results[key], True
            result = fn()  # exceptions propagate and nothing is stored
            with self._guard:
                self._results[key] = result
                while len(self._results) > self._max:
                    old, _ = self._results.popitem(last=False)
                    self._key_locks.pop(old, None)
            return result, False
