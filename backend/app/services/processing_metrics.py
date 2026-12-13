"""进程内计数与近期耗时。不收集媒体、地址、任务 ID、凭据或模型正文。"""

import os
from collections import Counter, deque
from contextlib import contextmanager
from threading import Lock
from time import monotonic

_lock = Lock()
_counts = Counter()
_intervals = deque(maxlen=512)
_enabled = os.getenv("PROCESSING_METRICS", "1") != "0"


def count(key: str, value: int = 1) -> None:
    if _enabled:
        with _lock:
            _counts[key] += value


def record_interval(stage: str, start: float) -> None:
    if _enabled:
        end = monotonic()
        with _lock:
            _counts[stage + ".calls"] += 1
            _intervals.append((stage, start, end))


@contextmanager
def measure(stage: str):
    if not _enabled:
        yield
        return
    start = monotonic()
    try:
        yield
    except BaseException:
        count(stage + ".error")
        raise
    finally:
        record_interval(stage, start)


def snapshot() -> dict:
    with _lock:
        recent = list(_intervals)
        counters = dict(_counts)
    wall = 0.0
    latest = 0.0
    for _, start, end in sorted(recent, key=lambda item: item[1]):
        wall += max(0, end - max(start, latest))
        latest = max(latest, end)
    return {"counts": counters, "recent": recent, "busy_seconds": wall}
