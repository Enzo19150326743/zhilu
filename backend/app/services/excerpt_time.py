"""Keep source positions distinct from generated or untimed text."""

import math


def source_range(start: object, end: object) -> tuple[float, float] | None:
    if not all(
        type(value) in (int, float) and 0 <= value < 1_000_000_000 and math.isfinite(value)
        for value in (start, end)
    ):
        return None
    if end <= start:  # includes synthetic 0/0 on old shownotes
        return None
    return start, end


def manual_range(highlight: dict) -> tuple[float, float] | None:
    if highlight.get("source") != "manual" or highlight.get("source_type") == "shownotes":
        return None
    return source_range(highlight.get("start"), highlight.get("end"))


def timestamp(seconds: float) -> str:
    # A pair of short excerpts in the same second must still be distinguishable.
    total, millis = divmod(round(seconds * 1000), 1000)
    hours, remainder = divmod(total, 3600)
    minutes, seconds_part = divmod(remainder, 60)
    prefix = f"{hours:02d}:" if hours else ""
    suffix = f".{millis:03d}".rstrip("0") if millis else ""
    return f"{prefix}{minutes:02d}:{seconds_part:02d}{suffix}"
